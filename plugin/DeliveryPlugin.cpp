// vDEL plugin: reports departures of its airport (see DetectAirport) to the backend over WebSocket and executes its commands in ES.
// Protocol: one JSON object per text frame, see backend/src/gateway/protocol.ts.
//   plugin -> server: hello, sids (sector file SIDs, once per connection), vsid, stands, dcl, cdmConfig, vfpc, icao, snapshot (every 5 s and after commands), result
//   server -> plugin: {"type":"cmd","id":..,"action":"setRoute|setSquawk|setClearedAlt|setCleared|assignSquawk|setGroundState|setScratchpad|hoppieSend|cdm|dclAllowed|dcl|hoppieLogon|setFlightPlan","callsign":..,"value":..}
//   plugin -> server: hoppie (raw answer of a Hoppie poll); the DCL logic itself lives in the backend.
#include <windows.h>
#include <winhttp.h>
#include <charconv>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <sstream>
#include <map>
#include <string>
#include <vector>
#include <thread>
#include <mutex>
#include <atomic>
#include "EuroScopePlugIn.h"
#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "EuroScopePlugInDll.lib")

using namespace EuroScopePlugIn;

// Backend URL, changed with ".vdel server <url>" (saved in the ES settings).
static const char* DEFAULT_SERVER = "ws://localhost:8080";
static const char* VERSION = "0.32";
// Departures beyond this are no longer sent to the backend (see GoneReason).
static const int MAX_GROUND_SPEED_KT = 50;
static const double MAX_DISTANCE_NM = 5.0;

// Squawk assignment is delegated to CCAMS or TopSky through their tag functions (IDs as used by the DelHel plugin).
static const char* CCAMS_PLUGIN = "CCAMS";
static const int CCAMS_ASSIGN_SQUAWK = 871;
static const int CCAMS_ASSIGN_SQUAWK_VFR = 873;
static const char* TOPSKY_PLUGIN = "TopSky plugin";
static const int TOPSKY_ASSIGN_SQUAWK = 667;

// CDM actions run the CDM plugin's own tag functions (rpuig2001/CDM, src/models/Constant.hpp), so its master logic,
// strip annotation and vIFF server sync stay in charge. It acts on the ASEL flight and only for "AtcMe" positions.
static const char* CDM_PLUGIN = "CDM Plugin";
// The set* functions are the receivers of the CDM plugin's edit popups and take the time (HHMM) as ItemString.
// Keep CDM_INTERFACE.md (the note for the CDM developer) and CDM_OLDEST/CDM_NEWEST in the backend in step with this list.
static const std::map<std::string, int> CDM_FUNCTIONS = {
    { "readyTobt", 114 }, { "asrtRea", 155 }, { "setRea", 139 }, { "removeRea", 138 }, { "setTobt", 116 },
    { "toggleAsrt", 107 }, // same as "Toggle Ready Start-up" (106) in the CDM plugin
    { "readyEobt", 163 }, { "setEobt", 101 }, { "eobtToTobt", 117 },
    { "addTsac", 103 }, { "setTsac", 105 }, { "removeTsac", 156 },
    { "deiceNone", 142 }, { "deiceStand", 143 },
    { "deiceRemote1", 146 }, { "deiceRemote2", 147 }, { "deiceRemote3", 148 }, { "deiceRemote4", 149 }, { "deiceRemote5", 150 },
    { "removeCtot", 109 }, { "disableCtot", 135 }, { "enableCtot", 136 },
    { "setManualCtot", 131 }, { "removeManualCtot", 124 },
    { "evSlotToTobt", 157 }, { "evSlotToCtot", 129 },
    { "addCtoc", 158 }, { "setCtoc", 162 }, { "removeCtoc", 159 },
    { "setCdt", 132 },
    // answers a silent start-up request (vIFF VDGS) with a frequency of the CDMconfig.xml <StartupFrequencies> (CDM 2.32)
    { "startupClear", 166 },
};

// Ground states travel as scratchpad broadcasts (set the code, then restore the old text), see the Ground Radar
// plugin developer guide, chapter 4.1. ES keeps ST-UP/PUSH/TAXI/DEPA itself; the GRP-only states ONFREQ, DE-ICE
// and LINEUP exist only in those broadcasts, so the plugin remembers them per callsign.
// Broadcast code -> state as reported to the backend ("" = no state).
static const std::map<std::string, std::string> GROUND_STATE_CODES = {
    { "NSTS", "" }, { "NOSTATE", "" }, { "ONFREQ", "ONFREQ" }, { "DE-ICE", "DE-ICE" }, { "STUP", "ST-UP" },
    { "ST-UP", "ST-UP" }, { "PUSH", "PUSH" }, { "TAXI", "TAXI" }, { "LINEUP", "LINEUP" }, { "DEPA", "DEPA" },
    { "TXIN", "TXIN" }, { "PARK", "PARK" },
};
static bool IsGrpOnlyState(const std::string& s) { return s == "ONFREQ" || s == "DE-ICE" || s == "LINEUP"; }
// The scratchpad without a vSID request broadcast (".vsid_req_<type>/<n>", any case). vSID and the CDM plugin's vSID
// mode leave theirs in the scratchpad for a moment; restoring it after our own broadcast would send it again.
static std::string WithoutVsidReq(std::string sp) {
    std::string low = sp;
    for (char& ch : low) ch = (char)tolower((unsigned char)ch);
    for (size_t p; (p = low.find(".vsid_req_")) != std::string::npos;) {
        size_t end = low.find('/', p);
        end = end == std::string::npos ? low.size() : end + 1;
        while (end < low.size() && isdigit((unsigned char)low[end])) end++;
        sp.erase(p, end - p); low.erase(p, end - p);
    }
    size_t a = sp.find_first_not_of(' '), b = sp.find_last_not_of(' ');
    return a == std::string::npos ? "" : sp.substr(a, b - a + 1);
}
// GRP sets a matching ES state along with its own (e.g. DE-ICE -> TAXI); that echo must not end the GRP state.
static const DWORD GRP_ECHO_MS = 3000;

// Hoppie ACARS (DCL). The plugin only carries messages, so the personal logon code never leaves this PC.
// Polling rules from hoppie.nl/acars/system/tech.html: every 45-75 s at random, once after 20 s when a reply
// is expected, 15 s timeout, a failed poll waits for the next slot.
static const wchar_t* HOPPIE_HOST = L"www.hoppie.nl";
static const wchar_t* HOPPIE_PATH = L"/acars/system/connect.html";
static const DWORD HOPPIE_POLL_MIN_MS = 45000, HOPPIE_POLL_SPREAD_MS = 30000, HOPPIE_FAST_POLL_MS = 20000;
static const int HOPPIE_TIMEOUT_MS = 15000;
// while DCL is off: a ping (does not log the station on) every minute shows whether someone else uses the station
static const DWORD HOPPIE_PING_MS = 60000;

// a Hoppie ping answer ("ok {EDDF ...}") lists the asked call signs that are online
static bool HoppieListsStation(const std::string& answer, const std::string& station) {
    if (answer.compare(0, 2, "ok") != 0 || station.empty()) return false;
    std::string a = answer, s = station;
    for (auto& c : a) c = (char)toupper((unsigned char)c);
    for (auto& c : s) c = (char)toupper((unsigned char)c);
    for (size_t p = a.find(s, 2); p != std::string::npos; p = a.find(s, p + 1)) {
        auto edge = [](char c) { return !isalnum((unsigned char)c) && c != '_'; };
        if (edge(a[p - 1]) && (p + s.size() == a.size() || edge(a[p + s.size()]))) return true;
    }
    return false;
}

static std::string UrlEncode(const std::string& s) {
    std::string o;
    for (unsigned char c : s) {
        if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') o += (char)c;
        else { char b[4]; snprintf(b, sizeof b, "%%%02X", c); o += b; }
    }
    return o;
}

// One POST to Hoppie; returns the answer body ("ok ...", "error {...}") or "" with err set.
static std::string HoppieRequest(const std::string& body, std::string& err) {
    std::string out;
    HINTERNET s = WinHttpOpen(L"vDEL", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, 0, 0, 0);
    HINTERNET c = s ? WinHttpConnect(s, HOPPIE_HOST, INTERNET_DEFAULT_HTTPS_PORT, 0) : 0;
    HINTERNET r = c ? WinHttpOpenRequest(c, L"POST", HOPPIE_PATH, 0, 0, 0, WINHTTP_FLAG_SECURE) : 0;
    if (r) WinHttpSetTimeouts(r, HOPPIE_TIMEOUT_MS, HOPPIE_TIMEOUT_MS, HOPPIE_TIMEOUT_MS, HOPPIE_TIMEOUT_MS);
    const wchar_t* hdr = L"Content-Type: application/x-www-form-urlencoded\r\n";
    if (!r || !WinHttpSendRequest(r, hdr, (DWORD)-1, (LPVOID)body.data(), (DWORD)body.size(), (DWORD)body.size(), 0)
        || !WinHttpReceiveResponse(r, 0)) err = "Hoppie not reachable, error " + std::to_string(GetLastError());
    else {
        char buf[4096]; DWORD n = 0;
        while (WinHttpReadData(r, buf, sizeof buf, &n) && n > 0) out.append(buf, n);
        if (out.empty()) err = "empty answer from Hoppie";
    }
    if (r) WinHttpCloseHandle(r);
    if (c) WinHttpCloseHandle(c);
    if (s) WinHttpCloseHandle(s);
    return out;
}

// ---- files ---------------------------------------------------------------------------------------

extern "C" IMAGE_DOS_HEADER __ImageBase; // this DLL

static std::string ReadFile(const std::string& path) {
    std::ifstream f(path, std::ios::binary);
    std::ostringstream ss;
    ss << f.rdbuf();
    return ss.str();
}
static bool IsDir(const std::string& p) { DWORD a = GetFileAttributesA(p.c_str()); return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY); }
static bool IsFile(const std::string& p) { DWORD a = GetFileAttributesA(p.c_str()); return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY); }
static std::string DirOf(HMODULE m) {
    char p[MAX_PATH] = { 0 };
    GetModuleFileNameA(m, p, MAX_PATH);
    std::string s(p);
    return s.substr(0, s.find_last_of("\\/"));
}
// CDM.dll and vSID.dll have no version resource. Their CPlugIn arguments (name, version, author, licence) lie next to
// each other in the DLL, in an order that differs between builds, so the version is the neighbour of the author that
// looks like one. CDM keeps them as zero-padded C strings: "GPL v3\0\0Roger Puig\0\02.32b\0" (2.30.3, 2.32b). vSID
// keeps them as 32-bit std::string objects of 24 bytes (16-byte buffer, size, capacity): "0.15.0.1" one slot before
// "Gameagle" (0.15.0.1), "0.16.0" one slot after it (0.16.0). "" when not found.
static bool LooksLikeVersion(const std::string& v) {
    return !v.empty() && v.size() <= 15 && isdigit((unsigned char)v[0]) && v.find('.') != std::string::npos
        && v.find_first_not_of("0123456789.abcdefghijklmnopqrstuvwxyz") == std::string::npos;
}
static std::string PluginVersionNextTo(HMODULE m, const char* author) {
    char p[MAX_PATH] = { 0 };
    GetModuleFileNameA(m, p, MAX_PATH);
    std::string dll = ReadFile(p);
    const std::string key = std::string(1, '\0') + author + std::string(1, '\0');
    // up to 16 bytes from q, to the first zero
    auto at = [&](size_t q) { return q < dll.size() ? dll.substr(q, (std::min)(dll.find('\0', q), q + 16) - q) : std::string(); };
    for (size_t k = dll.find(key); k != std::string::npos; k = dll.find(key, k + 1)) {
        size_t a = k + 1, len = key.size() - 2;
        std::vector<std::string> cands;
        size_t s = dll.find_first_not_of('\0', a + len); // next C string
        if (s != std::string::npos && s <= a + len + 8) cands.push_back(at(s));
        size_t e = dll.find_last_not_of('\0', k); // previous C string
        if (e != std::string::npos && e + 8 >= k) {
            size_t b = dll.find_last_of('\0', e);
            cands.push_back(dll.substr(b + 1, e - b));
        }
        if (a >= 24) cands.push_back(at(a - 24)); // std::string slots
        cands.push_back(at(a + 24));
        for (const std::string& v : cands) if (LooksLikeVersion(v)) return v;
    }
    return "";
}
static std::string FullPath(const std::string& p) {
    char out[MAX_PATH] = { 0 };
    return GetFullPathNameA(p.c_str(), MAX_PATH, out, nullptr) ? out : p;
}
// value of "key": "..." in a JSON text; vSidConfig.json is nested, but only this one string is needed
static std::string JsonStringValue(const std::string& text, const std::string& key) {
    size_t k = text.find("\"" + key + "\"");
    if (k == std::string::npos) return "";
    size_t colon = text.find(':', k), q1 = text.find('"', colon), q2 = text.find('"', q1 + 1);
    if (colon == std::string::npos || q1 == std::string::npos || q2 == std::string::npos) return "";
    return text.substr(q1 + 1, q2 - q1 - 1);
}

// "PBN/A1B1C1D1" in the remarks -> "A1B1C1D1" (vSID getPbn), "" if none.
static std::string Pbn(const char* remarks) {
    std::string r(remarks ? remarks : "");
    size_t i = r.find("PBN/");
    if (i == std::string::npos) return "";
    size_t end = r.find(' ', i);
    return r.substr(i + 4, end == std::string::npos ? std::string::npos : end - i - 4);
}

// A vSID plugin folder (with vSidConfig.json) -> its airport config folder and ICAO_Aircraft.json, as vSID loads them.
static bool VsidFromPluginDir(const std::string& dir, std::string& configDir, std::string& aircraftFile) {
    std::string rel = JsonStringValue(ReadFile(dir + "\\vSidConfig.json"), "airportConfigs");
    if (rel.empty() || !IsDir(dir + "\\" + rel)) return false;
    configDir = FullPath(dir + "\\" + rel);
    aircraftFile = dir + "\\ICAO_Aircraft.json";
    return true;
}

// ---- minimal JSON ----------------------------------------------------------------------------

// ES strings are ANSI (Latin-1 in practice); escaping every non-ASCII byte as \u00XX keeps the frame valid UTF-8.
static std::string JStr(const char* s) {
    std::string o = "\"";
    for (const unsigned char* p = (const unsigned char*)(s ? s : ""); *p; ++p) {
        if (*p == '"' || *p == '\\') { o += '\\'; o += (char)*p; }
        else if (*p < 0x20 || *p >= 0x80) { char b[8]; snprintf(b, sizeof b, "\\u%04x", *p); o += b; }
        else o += (char)*p;
    }
    return o + "\"";
}
static std::string JStr(const std::string& s) { return JStr(s.c_str()); }
static std::string JStr(char c) { char s[2] = { c, 0 }; return JStr(s); }

// to_chars is locale independent; ES may run with a locale that writes decimal commas.
static std::string JNum(double v) {
    char b[32]; auto r = std::to_chars(b, b + sizeof b, v);
    return std::string(b, r.ptr);
}

// Parses a flat object of string/number/bool values into strings. Enough for the server's commands.
static bool ParseFlat(const std::string& s, std::map<std::string, std::string>& out) {
    size_t i = 0;
    auto ws = [&] { while (i < s.size() && isspace((unsigned char)s[i])) i++; };
    auto str = [&](std::string& v) {
        if (s[i] != '"') return false;
        for (i++; i < s.size() && s[i] != '"'; i++) {
            if (s[i] != '\\') { v += s[i]; continue; }
            if (++i >= s.size()) return false;
            char c = s[i];
            if (c == 'u' && i + 4 < s.size()) { v += (char)strtol(s.substr(i + 1, 4).c_str(), 0, 16); i += 4; }
            else v += c == 'n' ? '\n' : c == 't' ? '\t' : c;
        }
        return i++ < s.size();
    };
    ws(); if (i >= s.size() || s[i++] != '{') return false;
    for (;;) {
        ws(); if (i < s.size() && s[i] == '}') return true;
        std::string k, v;
        if (!str(k)) return false;
        ws(); if (i >= s.size() || s[i++] != ':') return false;
        ws(); if (i >= s.size()) return false;
        if (s[i] == '"') { if (!str(v)) return false; }
        else { size_t j = s.find_first_of(",}", i); if (j == std::string::npos) return false; v = s.substr(i, j - i); i = j; }
        out[k] = v;
        ws(); if (i < s.size() && s[i] == ',') { i++; continue; }
        return i < s.size() && s[i] == '}';
    }
}

// ---- plugin ----------------------------------------------------------------------------------

class CScreen : public CRadarScreen {
public:
    CScreen(CRadarScreen** slot) : slot(slot) { *slot = this; }
    ~CScreen() { if (*slot == this) *slot = nullptr; }
    void OnAsrContentLoaded(bool) {}
    void OnAsrContentToBeClosed() override { delete this; }
    CRadarScreen** slot;
};

class CDeliveryPlugin : public CPlugIn {
    CRadarScreen* screen = nullptr;
    std::mutex mu;
    std::vector<std::string> inbox;
    std::atomic<bool> run{ true };
    std::atomic<bool> alive{ false }; // cleared by the rx thread when the socket dies
    std::atomic<DWORD> rxErr{ 0 };
    std::thread rx;
    HINTERNET hSession = 0, hConn = 0, hWs = 0;
    bool sidsSent = false; // per connection; the sector file may not be loaded yet when we connect
    std::string token;          // plugin token from the web UI (".vdel token <token>"), sent as Bearer
    std::string server;         // backend URL, ws:// or wss://
    std::string helloCallsign;  // callsign sent with the last hello; a new one (after logging in) re-sends hello
    std::string vsidFolder;     // ".vdel vsid <folder>": vSID airport config folder, overrides the search
    std::string grpStandsFile;  // ".vdel grp <file>": GRP's GRpluginStands.txt, overrides the search
    std::string airport;        // the airport served, "" until known (see DetectAirport)
    std::string airportSetting; // ".vdel airport <ICAO>": fixed airport, overrides the detection
    bool authFailed = false;    // backend refused the token: no reconnects until a new token is entered
    bool replaced = false;      // another EuroScope with our token took over: no reconnects, or the two throw each other out forever
    DWORD nextConnect = GetTickCount(); // of the next automatic connect; not 0, which counts as future after 24 days of uptime
    bool forceReadOnly = false; // ".vdel readonly on"
    bool gndDebug = false;      // ".vdel gnd"
    struct GrpState { std::string state; DWORD at; };
    std::map<std::string, GrpState> grpStates; // callsign -> last GRP-only state seen in a broadcast
    struct VsidReq { std::string type; long long since; };
    std::map<std::string, VsidReq> vsidReqs;   // callsign -> last vSID request seen in a broadcast
    // ES notifies plugins in load order, and vSID restores the scratchpad inside its own notification: loaded
    // before us, it has wiped its request broadcast by the time we read it
    bool vsidLoadedFirst = GetModuleHandleA("vSID.dll") != nullptr;
    bool vsidPresent = vsidLoadedFirst; // vSID loaded right now, checked every second (OnTimer)
    bool cdmPresent = GetModuleHandleA("CDM.dll") != nullptr;

    // Hoppie worker: all fields below hmu are shared between ES' thread and the worker.
    struct HoppieSend { std::string id, to, type, packet; };
    std::mutex hmu;
    std::condition_variable hcv;
    std::deque<HoppieSend> hoppieQueue;
    std::vector<std::string> hoppieOutbox; // frames for the backend, sent from ES' thread
    std::string hoppieLogon, hoppieStation, hoppieStatus = "off";
    bool hoppieOn = false, hoppieMayPoll = false;
    bool hoppieStationBusy = false; // the station is online at Hoppie while our DCL is off
    DWORD hoppieNextPing = 0;
    // set by the backend (dclAllowed): why DCL may not run, "" when it may; blocked until the backend said so
    std::string dclBlocked = "no answer from the backend yet";
    DWORD hoppieNextPoll = 0;
    std::thread hoppieThread;

    void Log(const std::string& s) { DisplayUserMessage("vDEL", "vDEL", s.c_str(), true, true, true, false, false); }

    // Why the plugin must not write right now, or "" if it may. Checked before every command, so an observer
    // session on the live network never touches flight plans, the clearance flag or CCAMS/TopSky.
    std::string WriteBlocked() {
        if (forceReadOnly) return "read-only (.vdel readonly on)";
        if (GetConnectionType() == CONNECTION_TYPE_NO) return "read-only: not connected";
        if (GetConnectionType() == CONNECTION_TYPE_PLAYBACK) return "read-only: playback";
        CController me = ControllerMyself();
        if (!me.IsValid() || !me.IsController()) return "read-only: not connected as controller (observer)";
        return "";
    }

    bool Connect() {
        if (!hSession) hSession = WinHttpOpen(L"vDEL", WINHTTP_ACCESS_TYPE_NO_PROXY, 0, 0, 0);
        if (!hSession) { Log("WinHttpOpen error " + std::to_string(GetLastError())); return false; }
        if (token.empty()) { Log("no plugin token: create one in the web UI, then .vdel token <token>"); authFailed = true; return false; }
        bool secure = _strnicmp(server.c_str(), "wss://", 6) == 0;
        size_t scheme = server.find("://");
        std::string hostPort = server.substr(scheme == std::string::npos ? 0 : scheme + 3);
        hostPort = hostPort.substr(0, hostPort.find('/'));
        size_t colon = hostPort.find(':');
        std::wstring host(hostPort.begin(), colon == std::string::npos ? hostPort.end() : hostPort.begin() + colon);
        INTERNET_PORT port = colon == std::string::npos ? (secure ? 443 : 80) : (INTERNET_PORT)atoi(hostPort.c_str() + colon + 1);
        if (!hConn) hConn = WinHttpConnect(hSession, host.c_str(), port, 0);
        HINTERNET req = WinHttpOpenRequest(hConn, L"GET", L"/plugin", 0, 0, 0, secure ? WINHTTP_FLAG_SECURE : 0);
        WinHttpSetOption(req, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, 0, 0);
        // this runs on ES' thread: an unreachable server must not freeze ES for WinHTTP's default of up to a minute
        WinHttpSetTimeouts(req, 3000, 3000, 3000, 3000);
        std::wstring auth = L"Authorization: Bearer " + std::wstring(token.begin(), token.end());
        if (!WinHttpSendRequest(req, auth.c_str(), (DWORD)-1L, 0, 0, 0, 0) || !WinHttpReceiveResponse(req, 0)) {
            Log("connect error " + std::to_string(GetLastError()) + " (is the backend running?)");
            WinHttpCloseHandle(req); return false;
        }
        DWORD status = 0, len = sizeof status;
        WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, 0, &status, &len, 0);
        WinHttpSetTimeouts(req, 0, 60000, 30000, 30000); // the WebSocket keeps WinHTTP's defaults
        hWs = status == 101 ? WinHttpWebSocketCompleteUpgrade(req, 0) : 0;
        WinHttpCloseHandle(req);
        if (!hWs) { Log("upgrade failed, HTTP " + std::to_string(status)); return false; }
        alive = true;
        sidsSent = false;
        { std::lock_guard<std::mutex> l(hmu); dclBlocked = "no answer from the backend yet"; } // this backend decides anew
        rx = std::thread([this] { RxLoop(); });
        Log("connected to " + server);
        if (vsidLoadedFirst)
            Log("vSID was loaded before this plugin, so vSID requests do not reach the REQ column: unload vSID and load it again");
        SendHello();
        SendVsid();
        SendStands();
        SendDclTexts();
        SendCdmConfig();
        SendVfpc();
        SendIcaoNames();
        return true;
    }

    // vSID's airport config folder: the one set with ".vdel vsid <folder>"; else the vSID folder next to this
    // plugin's folder (package layout Plugins\vSID next to Plugins\vDEL), itself or one subfolder holding
    // vSidConfig.json; else a loaded vSID.dll. Returns "" with the reason in error.
    std::string FindVsid(std::string& aircraftFile, std::string& error) {
        std::string configDir;
        aircraftFile.clear();
        if (!vsidFolder.empty()) {
            if (IsDir(vsidFolder)) return FullPath(vsidFolder);
            error = "folder " + vsidFolder + " not found (.vdel vsid <folder>)";
            return "";
        }
        std::string root = FullPath(DirOf((HMODULE)&__ImageBase) + "\\..\\vSID");
        if (VsidFromPluginDir(root, configDir, aircraftFile)) return configDir;
        WIN32_FIND_DATAA fd;
        HANDLE h = FindFirstFileA((root + "\\*").c_str(), &fd);
        if (h != INVALID_HANDLE_VALUE) {
            do {
                if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && fd.cFileName[0] != '.'
                    && VsidFromPluginDir(root + "\\" + fd.cFileName, configDir, aircraftFile)) break;
            } while (FindNextFileA(h, &fd));
            FindClose(h);
        }
        if (!configDir.empty()) return configDir;
        if (HMODULE v = GetModuleHandleA("vSID.dll"); v && VsidFromPluginDir(DirOf(v), configDir, aircraftFile)) return configDir;
        error = "no vSID next to this plugin (" + root + ") and vSID not loaded; set the folder with .vdel vsid <folder>";
        return "";
    }

    // The controller's vSID airport configs go to the backend, which uses them for this airport while connected.
    void SendVsid() {
        std::string aircraft, error, files;
        std::string dir = FindVsid(aircraft, error);
        int n = 0;
        if (!dir.empty()) {
            WIN32_FIND_DATAA fd;
            HANDLE h = FindFirstFileA((dir + "\\*.json").c_str(), &fd);
            if (h != INVALID_HANDLE_VALUE) {
                do {
                    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
                    files += std::string(n++ ? "," : "") + "{\"name\":" + JStr(fd.cFileName) + ",\"content\":" + JStr(ReadFile(dir + "\\" + fd.cFileName)) + "}";
                } while (FindNextFileA(h, &fd));
                FindClose(h);
            }
            if (n == 0) error = "no .json files in " + dir;
        }
        if (n == 0) dir.clear();
        std::string acft = n > 0 && IsFile(aircraft) ? ReadFile(aircraft) : "";
        // RNAV_List.json sits next to ICAO_Aircraft.json in the vSID plugin folder
        std::string rnavFile = aircraft.substr(0, aircraft.find_last_of("\\/") + 1) + "RNAV_List.json";
        std::string rnav = n > 0 && !aircraft.empty() && IsFile(rnavFile) ? ReadFile(rnavFile) : "";
        // the loaded vSID itself: its version (request types) and whether it was loaded first (its broadcasts never reach us)
        HMODULE v = GetModuleHandleA("vSID.dll");
        std::string version = v ? PluginVersionNextTo(v, "Gameagle") : "";
        Send(std::string("{\"type\":\"vsid\",\"path\":") + JStr(dir) + ",\"files\":[" + files + "],\"aircraft\":" + JStr(acft) + ",\"rnavList\":" + JStr(rnav)
            + ",\"error\":" + JStr(error) + ",\"loaded\":" + (v ? "true" : "false") + ",\"version\":" + JStr(version)
            + ",\"loadedFirst\":" + (vsidLoadedFirst ? "true" : "false") + "}");
        if (v) Log("vSID plugin " + (version.empty() ? std::string("version unknown") : version) + (vsidLoadedFirst ? ", loaded before this plugin" : ""));
        Log(n > 0 ? "sent " + std::to_string(n) + " vSID configs from " + dir + (acft.empty() ? " (no ICAO_Aircraft.json, mtow rules never match)" : "")
                  : "vSID configs: " + error + " - the server config applies");
    }

    // GRP's GRpluginStands.txt: the file set with ".vdel grp <file>"; else next to a loaded GRplugin.dll; else
    // the first profile folder in the GRP folder next to this plugin's folder (package layout Plugins\GRP\<profile>).
    std::string FindGrpStands(std::string& error) {
        if (!grpStandsFile.empty()) {
            if (IsFile(grpStandsFile)) return grpStandsFile;
            error = "file " + grpStandsFile + " not found (.vdel grp <file>)";
            return "";
        }
        if (HMODULE g = GetModuleHandleA("GRplugin.dll"); g && IsFile(DirOf(g) + "\\GRpluginStands.txt")) return DirOf(g) + "\\GRpluginStands.txt";
        std::string root = FullPath(DirOf((HMODULE)&__ImageBase) + "\\..\\GRP");
        if (IsFile(root + "\\GRpluginStands.txt")) return root + "\\GRpluginStands.txt";
        WIN32_FIND_DATAA fd;
        HANDLE h = FindFirstFileA((root + "\\*").c_str(), &fd);
        std::string found;
        if (h != INVALID_HANDLE_VALUE) {
            do {
                std::string f = root + "\\" + fd.cFileName + "\\GRpluginStands.txt";
                if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && fd.cFileName[0] != '.' && IsFile(f)) { found = f; break; }
            } while (FindNextFileA(h, &fd));
            FindClose(h);
        }
        if (found.empty()) error = "no GRpluginStands.txt (GRP not loaded, nothing in " + root + "); set it with .vdel grp <file>";
        return found;
    }

    // The stands of this airport (STAND lines, plus COORD lines of polygon stands) go to the backend, which finds
    // each aircraft's stand from its position.
    void SendStands() {
        std::string error;
        std::string file = FindGrpStands(error);
        std::string lines, prefix = std::string("STAND:") + airport + ":";
        int n = 0;
        if (!file.empty()) {
            std::istringstream in(ReadFile(file));
            bool own = false; // inside a stand of this airport: its COORD lines (polygon stands) go along
            for (std::string line; std::getline(in, line);) {
                bool stand = _strnicmp(line.c_str(), "STAND:", 6) == 0;
                if (stand) own = _strnicmp(line.c_str(), prefix.c_str(), prefix.size()) == 0;
                if (!own || (!stand && _strnicmp(line.c_str(), "COORD:", 6) != 0)) continue;
                lines += line + "\n";
                if (stand) n++;
            }
            if (n == 0) error = "no " + prefix + " lines in " + file;
        }
        Send(std::string("{\"type\":\"stands\",\"path\":") + JStr(file) + ",\"content\":" + JStr(lines) + ",\"error\":" + JStr(error) + "}");
        Log(n > 0 ? "sent " + std::to_string(n) + " stands from " + file : "stands: " + error);
    }

    // The DCL lines of the TopSkyCPDLC.txt next to the loaded TopSky.dll (the package's own clearance texts); the
    // backend picks the one for its airport.
    void SendDclTexts() {
        std::string file, lines, error;
        HMODULE t = GetModuleHandleA("TopSky.dll");
        if (!t) error = "TopSky not loaded";
        else if (!IsFile(file = DirOf(t) + "\\TopSkyCPDLC.txt")) { error = "no " + file; file.clear(); }
        int n = 0;
        if (!file.empty()) {
            std::istringstream in(ReadFile(file));
            for (std::string line; std::getline(in, line);)
                if (_strnicmp(line.c_str(), "DCL:", 4) == 0) { lines += line + "\n"; n++; }
            if (n == 0) error = "no DCL lines in " + file;
        }
        Send(std::string("{\"type\":\"dcl\",\"path\":") + JStr(file) + ",\"content\":" + JStr(lines) + ",\"error\":" + JStr(error) + "}");
        Log(n > 0 ? "sent " + std::to_string(n) + " DCL texts from " + file : "DCL texts: " + error);
    }

    // VFPC's Sid.json: Plugins\VFPC next to this plugin's folder, else next to a loaded VFPC.dll. The backend checks
    // the flight plans against it.
    void SendVfpc() {
        std::string file = FullPath(DirOf((HMODULE)&__ImageBase) + "\\..\\VFPC\\Sid.json"), content, error;
        if (HMODULE v = GetModuleHandleA("VFPC.dll"); !IsFile(file) && v) file = DirOf(v) + "\\Sid.json";
        if (IsFile(file)) content = ReadFile(file);
        else { error = "no " + file; file.clear(); }
        Send(std::string("{\"type\":\"vfpc\",\"path\":") + JStr(file) + ",\"content\":" + JStr(content) + ",\"error\":" + JStr(error) + "}");
        Log(error.empty() ? "sent " + file : "VFPC: " + error);
    }

    // The CDMconfig.xml next to the loaded CDM.dll; the backend takes the airport's <StartupFrequencies> from it.
    // Also the CDM plugin's version: the backend runs only the CDM functions that version has.
    void SendCdmConfig() {
        std::string file, content, error, version;
        HMODULE c = GetModuleHandleA("CDM.dll");
        if (!c) error = "the CDM plugin is not loaded";
        else {
            version = PluginVersionNextTo(c, "Roger Puig");
            if (!IsFile(file = DirOf(c) + "\\CDMconfig.xml")) { error = "no " + file; file.clear(); }
            else content = ReadFile(file);
        }
        Send(std::string("{\"type\":\"cdmConfig\",\"path\":") + JStr(file) + ",\"content\":" + JStr(content) + ",\"error\":" + JStr(error)
            + ",\"version\":" + JStr(version) + "}");
        Log((error.empty() ? "sent " + file : "CDM config: " + error) + (c ? ", CDM plugin " + (version.empty() ? std::string("version unknown") : version) : ""));
    }

    // ES's ICAO_Airlines.txt and ICAO_Airports.txt: the package's ICAO folder (Plugins\<this plugin>\..\..\ICAO), else
    // ES's own DataFiles. The backend shows the airline's radiotelephony name and the destination's name from them.
    void SendIcaoNames() {
        std::string dir = FullPath(DirOf((HMODULE)&__ImageBase) + "\\..\\..\\ICAO"), error;
        if (!IsFile(dir + "\\ICAO_Airlines.txt")) {
            char appdata[MAX_PATH];
            DWORD n = GetEnvironmentVariableA("APPDATA", appdata, MAX_PATH);
            std::string es = n > 0 && n < MAX_PATH ? std::string(appdata) + "\\EuroScope\\DataFiles" : "";
            if (!es.empty() && IsFile(es + "\\ICAO_Airlines.txt")) dir = es;
            else { error = "no ICAO_Airlines.txt in " + dir + (es.empty() ? "" : " or " + es); dir.clear(); }
        }
        std::string airlines = dir.empty() ? "" : ReadFile(dir + "\\ICAO_Airlines.txt");
        std::string airports = dir.empty() || !IsFile(dir + "\\ICAO_Airports.txt") ? "" : ReadFile(dir + "\\ICAO_Airports.txt");
        Send(std::string("{\"type\":\"icao\",\"path\":") + JStr(dir) + ",\"airlines\":" + JStr(airlines) + ",\"airports\":" + JStr(airports)
            + ",\"error\":" + JStr(error) + "}");
        Log(error.empty() ? "sent ICAO airlines and airports from " + dir : "ICAO names: " + error);
    }

    // The airport to serve: the one set with ".vdel airport <ICAO>"; else the callsign's prefix if it is an airport
    // of the sector file (EDDK_DEL -> EDDK, but not EDGG_CTR); else the first airport with an active departure runway
    // in ES' runway dialog; else the one served so far.
    std::string DetectAirport() {
        if (!airportSetting.empty()) return airportSetting;
        std::string cs = MyCallsign();
        if (cs.size() > 5 && cs[4] == '_') {
            std::string prefix = cs.substr(0, 4);
            for (CSectorElement e = SectorFileElementSelectFirst(SECTOR_ELEMENT_AIRPORT); e.IsValid();
                 e = SectorFileElementSelectNext(e, SECTOR_ELEMENT_AIRPORT)) {
                if (_strnicmp(e.GetName(), prefix.c_str(), 4) == 0) return Upper(prefix);
            }
        }
        for (CSectorElement e = SectorFileElementSelectFirst(SECTOR_ELEMENT_RUNWAY); e.IsValid();
             e = SectorFileElementSelectNext(e, SECTOR_ELEMENT_RUNWAY)) {
            if ((e.IsElementActive(true, 0) || e.IsElementActive(true, 1)) && strlen(e.GetAirportName()) >= 4)
                return Upper(std::string(e.GetAirportName()).substr(0, 4));
        }
        return airport;
    }

    static std::string Upper(std::string s) {
        for (auto& c : s) c = (char)toupper((unsigned char)c);
        return s;
    }

    // A new airport: the backend gets a new hello and everything that belongs to the airport again.
    void CheckAirport() {
        std::string a = DetectAirport();
        if (a.empty() || a == airport) return;
        Log("airport " + (airport.empty() ? std::string("") : airport + " -> ") + a);
        airport = a;
        HoppieLoadSettings(); // the DCL station defaults to the airport
        if (!alive) return;
        SendHello();
        SendVsid();
        SendStands();
        SendDclTexts();
        SendCdmConfig();
        SendVfpc();
        SendIcaoNames();
        sidsSent = false;
    }

    std::string MyCallsign() {
        CController me = ControllerMyself();
        return me.IsValid() ? me.GetCallsign() : "";
    }

    // Sent again when the ES callsign changes: the backend checks it against the VATSIM data feed.
    void SendHello() {
        std::string providers;
        if (GetModuleHandleA("CCAMS.dll")) providers += JStr("ccams");
        if (GetModuleHandleA("TopSky.dll")) providers += std::string(providers.empty() ? "" : ",") + JStr("topsky");
        helloCallsign = MyCallsign();
        Send(std::string("{\"type\":\"hello\",\"airport\":") + JStr(airport) + ",\"version\":" + JStr(VERSION)
            + ",\"squawkProviders\":[" + providers + "],\"callsign\":" + JStr(helloCallsign) + "}");
    }

    // Runs on ES' thread only; the rx thread must have exited (alive == false) or be about to.
    void Disconnect() {
        if (hWs) WinHttpWebSocketClose(hWs, WINHTTP_WEB_SOCKET_SUCCESS_CLOSE_STATUS, 0, 0);
        if (rx.joinable()) rx.join();
        if (hWs) { WinHttpCloseHandle(hWs); hWs = 0; }
        alive = false;
    }

    void RxLoop() {
        char buf[4096]; std::string msg;
        while (run) {
            DWORD n = 0; WINHTTP_WEB_SOCKET_BUFFER_TYPE t;
            DWORD e = WinHttpWebSocketReceive(hWs, buf, sizeof buf, &n, &t);
            if (e != NO_ERROR) { rxErr = e; break; }
            if (t == WINHTTP_WEB_SOCKET_CLOSE_BUFFER_TYPE) {
                USHORT code = 0; DWORD rl = 0;
                WinHttpWebSocketQueryCloseStatus(hWs, &code, 0, 0, &rl);
                rxErr = 100000 + code; // logged as "closed by server <code>"
                break;
            }
            msg.append(buf, n);
            if (t == WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE) { std::lock_guard<std::mutex> l(mu); inbox.push_back(msg); msg.clear(); }
        }
        alive = false;
    }

    void Send(const std::string& s) {
        if (!alive) return;
        DWORD e = WinHttpWebSocketSend(hWs, WINHTTP_WEB_SOCKET_UTF8_MESSAGE_BUFFER_TYPE, (PVOID)s.data(), (DWORD)s.size());
        if (e != NO_ERROR) { Log("send error " + std::to_string(e)); alive = false; }
    }

    void SendResult(const std::string& id, bool ok, const std::string& error) {
        std::string m = "{\"type\":\"result\",\"id\":" + JStr(id) + ",\"ok\":" + (ok ? "true" : "false");
        if (!ok) m += ",\"error\":" + JStr(error);
        Send(m + "}");
    }

    void Exec(const std::string& frame) {
        std::map<std::string, std::string> c;
        if (!ParseFlat(frame, c) || c["type"] != "cmd") { Log("unreadable command: " + frame.substr(0, 120)); return; }
        const std::string &id = c["id"], &action = c["action"], &cs = c["callsign"], &value = c["value"];
        if (action == "dclAllowed") { // no result: the backend does not wait for one
            std::lock_guard<std::mutex> l(hmu);
            bool changed = dclBlocked != value;
            dclBlocked = value;
            if (!value.empty() && hoppieOn) { hoppieOn = false; Log("DCL off: " + value); }
            else if (changed) Log(value.empty() ? "DCL available (.vdel dcl on)" : "DCL not available: " + value);
            return;
        }
        if (action == "dcl" || action == "hoppieLogon") { // settings of this plugin from the web UI, nothing written to ES
            std::string err;
            if (action == "hoppieLogon") { StoreHoppieLogon(value); Log("Hoppie logon code stored from the web UI (save the settings to keep it)"); }
            else {
                std::lock_guard<std::mutex> l(hmu);
                err = SwitchDcl(value == "on");
                Log(err.empty() ? "DCL " + value + " from the web UI, station " + hoppieStation : err);
            }
            SendResult(id, err.empty(), err); // the logon code is never logged
            return;
        }
        std::string error = WriteBlocked();
        if (!error.empty()) {
            Log(cs + " " + action + " refused, " + error);
            SendResult(id, false, error);
            return;
        }
        if (action == "hoppieSend") {
            // answered by the worker once Hoppie replied; the recipient may have no flight plan (rejections)
            std::lock_guard<std::mutex> l(hmu);
            if (!hoppieOn || hoppieLogon.empty()) { SendResult(id, false, "DCL is off (.vdel dcl on)"); return; }
            hoppieQueue.push_back({ id, cs, c["msgType"], value });
            hcv.notify_one();
            return;
        }
        CFlightPlan fp = FlightPlanSelect(cs.c_str());
        if (!fp.IsValid()) error = "unknown callsign";
        else if (action == "setRoute") {
            CFlightPlanData d = fp.GetFlightPlanData();
            if (!d.SetRoute(value.c_str()) || !d.AmendFlightPlan()) error = "SetRoute failed";
        }
        else if (action == "setSquawk") { if (!fp.GetControllerAssignedData().SetSquawk(value.c_str())) error = "SetSquawk failed"; }
        else if (action == "setClearedAlt") { if (!fp.GetControllerAssignedData().SetClearedAltitude(atoi(value.c_str()))) error = "SetClearedAltitude failed"; }
        else if (action == "setCleared") {
            // ES offers no setter; the built-in tag function toggles, so only trigger it when the flag differs.
            bool want = value != "0";
            if (fp.GetClearenceFlag() != want) {
                if (!screen) error = "no radar screen (allow the plugin on the display type, reopen the ASR)";
                else {
                    POINT pt{ 0, 0 }; RECT r{ 0, 0, 0, 0 };
                    screen->StartTagFunction(cs.c_str(), nullptr, TAG_ITEM_TYPE_CALLSIGN, cs.c_str(), nullptr,
                        TAG_ITEM_FUNCTION_SET_CLEARED_FLAG, pt, r);
                    if (fp.GetClearenceFlag() != want) error = want ? "ES did not set the clearance flag" : "ES did not reset the clearance flag";
                }
            }
        }
        else if (action == "setGroundState") {
            // value is a broadcast code (see GROUND_STATE_CODES); ES and GRP on every client pick it up
            if (!GROUND_STATE_CODES.count(value)) error = "unknown ground state " + value;
            else {
                CFlightPlanControllerAssignedData a = fp.GetControllerAssignedData();
                std::string old = WithoutVsidReq(a.GetScratchPadString());
                if (!a.SetScratchPadString(value.c_str()) || !a.SetScratchPadString(old.c_str())) error = "SetScratchPadString failed";
                else NoteGroundState(cs, value);
            }
        }
        // TopSky shows the scratchpad as OP-TEXT2 (tag item List_OP2), the "RMK" of the departure list
        else if (action == "setScratchpad") { if (!fp.GetControllerAssignedData().SetScratchPadString(value.c_str())) error = "SetScratchPadString failed"; }
        else if (action == "setFlightPlan") error = SetFlightPlanField(fp, value); // "<field>:<value>", checked by the backend
        else if (action == "assignSquawk") {
            // value "vfr" asks CCAMS for a VFR code; TopSky has none, VFR then gets 7000 directly.
            bool vfr = value == "vfr";
            POINT pt{ 0, 0 }; RECT r{ 0, 0, 0, 0 };
            if (!screen) error = "no radar screen (allow the plugin on the display type, reopen the ASR)";
            else if (GetModuleHandleA("CCAMS.dll"))
                screen->StartTagFunction(cs.c_str(), nullptr, 0, cs.c_str(), CCAMS_PLUGIN, vfr ? CCAMS_ASSIGN_SQUAWK_VFR : CCAMS_ASSIGN_SQUAWK, pt, r);
            else if (vfr) { if (!fp.GetControllerAssignedData().SetSquawk("7000")) error = "SetSquawk failed"; }
            else if (GetModuleHandleA("TopSky.dll"))
                screen->StartTagFunction(cs.c_str(), nullptr, 0, cs.c_str(), TOPSKY_PLUGIN, TOPSKY_ASSIGN_SQUAWK, pt, r);
            else error = "neither CCAMS nor TopSky is loaded";
        }
        else if (action == "cdm") {
            // value "<function>" or "<function>:HHMM" (CDM_FUNCTIONS); for setTobt an empty HHMM removes the TOBT
            size_t colon = value.find(':');
            std::string fn = value.substr(0, colon);
            std::string arg = colon == std::string::npos ? cs : value.substr(colon + 1);
            auto it = CDM_FUNCTIONS.find(fn);
            POINT pt{ 0, 0 }; RECT r{ 0, 0, 0, 0 };
            if (it == CDM_FUNCTIONS.end()) error = "unknown CDM function " + fn;
            else if (!GetModuleHandleA("CDM.dll")) error = "the CDM plugin is not loaded";
            else if (!screen) error = "no radar screen (allow the plugin on the display type, reopen the ASR)";
            else screen->StartTagFunction(cs.c_str(), nullptr, 0, arg.c_str(), CDM_PLUGIN, it->second, pt, r);
        }
        else error = "unknown action " + action;
        Log(cs + " " + action + " " + value + (error.empty() ? " -> ok" : " -> " + error));
        SendResult(id, error.empty(), error);
    }

    // SIDs and STARs share one element type; the backend keeps what matches its config.
    void SendSids() {
        std::string list; int n = 0;
        for (CSectorElement e = SectorFileElementSelectFirst(SECTOR_ELEMENT_SIDS_STARS); e.IsValid();
             e = SectorFileElementSelectNext(e, SECTOR_ELEMENT_SIDS_STARS)) {
            if (_strnicmp(e.GetAirportName(), airport.c_str(), 4) != 0) continue;
            list += std::string(n++ ? "," : "") + "{\"name\":" + JStr(e.GetName()) + ",\"rwy\":" + JStr(e.GetRunwayName(0)) + "}";
        }
        if (n == 0) return; // sector file not loaded yet, retry on the next tick
        Send(std::string("{\"type\":\"sids\",\"airport\":") + JStr(airport) + ",\"sids\":[" + list + "]}");
        sidsSent = true;
        Log("sent " + std::to_string(n) + " SIDs/STARs of " + airport);
    }

    std::string ActiveRunways() {
        std::string dep, arr;
        for (CSectorElement e = SectorFileElementSelectFirst(SECTOR_ELEMENT_RUNWAY); e.IsValid();
             e = SectorFileElementSelectNext(e, SECTOR_ELEMENT_RUNWAY)) {
            if (_strnicmp(e.GetAirportName(), airport.c_str(), 4) != 0) continue;
            for (int i = 0; i < 2; i++) {
                std::string name = JStr(e.GetRunwayName(i));
                if (e.IsElementActive(true, i)) dep += (dep.empty() ? "" : ",") + name;
                if (e.IsElementActive(false, i)) arr += (arr.empty() ? "" : ",") + name;
            }
        }
        return "{\"dep\":[" + dep + "],\"arr\":[" + arr + "]}";
    }

    // One field of the flight plan dialog ("rfl:35000", "eobt:0945", ...) into ES; "" when done, else the error.
    static std::string SetFlightPlanField(CFlightPlan& fp, const std::string& fieldValue) {
        size_t c = fieldValue.find(':');
        if (c == std::string::npos) return "no field";
        std::string f = fieldValue.substr(0, c), v = fieldValue.substr(c + 1);
        const char* s = v.c_str();
        CFlightPlanData d = fp.GetFlightPlanData();
        bool ok;
        if (f == "planType") ok = d.SetPlanType(s);
        else if (f == "acftInfo") ok = d.SetAircraftInfo(s);
        else if (f == "tas") ok = d.SetTrueAirspeed(atoi(s));
        else if (f == "origin") ok = d.SetOrigin(s);
        else if (f == "dest") ok = d.SetDestination(s);
        else if (f == "alternate") ok = d.SetAlternate(s);
        else if (f == "rfl") ok = d.SetFinalAltitude(atoi(s));
        else if (f == "eobt") ok = d.SetEstimatedDepartureTime(s);
        else if (f == "route") ok = d.SetRoute(s);
        else if (f == "remarks") ok = d.SetRemarks(s);
        else if ((f == "enroute" || f == "endurance") && v.size() == 4) {
            std::string h = v.substr(0, 2), m = v.substr(2);
            ok = f == "enroute" ? d.SetEnrouteHours(h.c_str()) && d.SetEnrouteMinutes(m.c_str())
                                : d.SetFuelHours(h.c_str()) && d.SetFuelMinutes(m.c_str());
        }
        else return "unknown field " + f;
        if (!ok) return "setting " + f + " failed";
        return d.AmendFlightPlan() ? "" : "AmendFlightPlan failed";
    }

    // ES keeps hours and minutes apart, unpadded ("1", "5"); "" when neither is filed
    static std::string Hhmm(const char* h, const char* m) {
        if (!*h && !*m) return "";
        char out[8];
        snprintf(out, sizeof out, "%02d%02d", atoi(h) % 100, atoi(m) % 60);
        return out;
    }

    std::string FlightJson(CFlightPlan& fp) {
        CFlightPlanData d = fp.GetFlightPlanData();
        CFlightPlanControllerAssignedData a = fp.GetControllerAssignedData();
        std::string j = "{\"callsign\":" + JStr(fp.GetCallsign()) + ",\"planType\":" + JStr(d.GetPlanType())
            + ",\"origin\":" + JStr(d.GetOrigin()) + ",\"dest\":" + JStr(d.GetDestination())
            + ",\"acftType\":" + JStr(d.GetAircraftFPType()) + ",\"wtc\":" + JStr(d.GetAircraftWtc())
            + ",\"engineCount\":" + std::to_string(d.GetEngineNumber()) + ",\"engineType\":" + JStr(d.GetEngineType())
            + ",\"capabilities\":" + JStr(d.GetCapibilities()) + ",\"acftInfo\":" + JStr(d.GetAircraftInfo()) + ",\"pbn\":" + JStr(Pbn(d.GetRemarks()))
            + ",\"route\":" + JStr(d.GetRoute()) + ",\"sid\":" + JStr(d.GetSidName()) + ",\"rwy\":" + JStr(d.GetDepartureRwy())
            + ",\"squawk\":" + JStr(a.GetSquawk()) + ",\"clearedAlt\":" + std::to_string(a.GetClearedAltitude())
            + ",\"rfl\":" + std::to_string(d.GetFinalAltitude()) + ",\"cleared\":" + (fp.GetClearenceFlag() ? "true" : "false")
            + ",\"groundState\":" + JStr(GroundState(fp)) + ",\"eobt\":" + JStr(d.GetEstimatedDepartureTime())
            // the CDM plugin (rpuig2001) keeps ASRT/TSAC/TOBT/TSAT/TTOT/... slash-separated in annotation 0
            + ",\"cdm\":" + JStr(a.GetFlightStripAnnotation(0)) + ",\"scratchpad\":" + JStr(a.GetScratchPadString())
            // controller-set type wins over the filed one (?/V/R/T), as in the ES tag item; anything but V/R/T is unassigned
            + ",\"commType\":" + JStr(std::string(1, strchr("VRTvrt", a.GetCommunicationType()) && a.GetCommunicationType() ? a.GetCommunicationType() : d.GetCommunicationType()))
            // for the flight plan dialog
            + ",\"alternate\":" + JStr(d.GetAlternate()) + ",\"remarks\":" + JStr(d.GetRemarks())
            + ",\"tas\":" + std::to_string(d.GetTrueAirspeed())
            + ",\"enroute\":" + JStr(Hhmm(d.GetEnrouteHours(), d.GetEnrouteMinutes()))
            + ",\"endurance\":" + JStr(Hhmm(d.GetFuelHours(), d.GetFuelMinutes()));
        CRadarTarget rt = fp.GetCorrelatedRadarTarget();
        CRadarTargetPositionData pos = rt.IsValid() ? rt.GetPosition() : fp.GetFPTrackPosition();
        // code the pilot squawks; only a radar target knows it
        if (rt.IsValid()) j += ",\"transponder\":" + JStr(rt.GetPosition().GetSquawk());
        auto req = vsidReqs.find(fp.GetCallsign());
        if (req != vsidReqs.end())
            j += ",\"vsidReq\":{\"type\":" + JStr(req->second.type) + ",\"since\":" + std::to_string(req->second.since) + "}";
        if (pos.IsValid()) {
            CPosition p = pos.GetPosition();
            j += ",\"position\":{\"lat\":" + JNum(p.m_Latitude) + ",\"lon\":" + JNum(p.m_Longitude) + "}";
        }
        return j + "}";
    }

    // Hoppie worker: sends queued messages right away, polls on the Hoppie schedule while ES may write.
    // Network calls block up to 15 s, so they never run on ES' thread.
    void HoppieLoop() {
        std::unique_lock<std::mutex> l(hmu);
        while (run) {
            hcv.wait_for(l, std::chrono::seconds(1), [&] { return !run || !hoppieQueue.empty(); });
            if (!run) break;
            std::string logon = hoppieLogon, station = hoppieStation, err;
            if (!hoppieQueue.empty()) {
                HoppieSend m = hoppieQueue.front();
                hoppieQueue.pop_front();
                l.unlock();
                std::string body = "logon=" + UrlEncode(logon) + "&from=" + UrlEncode(station) + "&to=" + UrlEncode(m.to)
                    + "&type=" + UrlEncode(m.type) + "&packet=" + UrlEncode(m.packet);
                std::string answer = HoppieRequest(body, err);
                if (err.empty() && answer.compare(0, 2, "ok") != 0) err = "Hoppie: " + answer.substr(0, 120);
                l.lock();
                std::string frame = "{\"type\":\"result\",\"id\":" + JStr(m.id) + ",\"ok\":" + (err.empty() ? "true" : "false");
                hoppieOutbox.push_back(frame + (err.empty() ? "" : ",\"error\":" + JStr(err)) + "}");
                DWORD fast = GetTickCount() + HOPPIE_FAST_POLL_MS; // a reply is likely on its way
                if ((int)(hoppieNextPoll - fast) > 0) hoppieNextPoll = fast;
                continue;
            }
            if (!hoppieOn || logon.empty()) {
                hoppieStatus = logon.empty() ? "no logon code (.vdel hoppie <code>)" : "off";
                if (logon.empty() || (int)(GetTickCount() - hoppieNextPing) < 0) continue;
                hoppieNextPing = GetTickCount() + HOPPIE_PING_MS;
                l.unlock();
                std::string answer = HoppieRequest("logon=" + UrlEncode(logon) + "&from=" + UrlEncode(station)
                    + "&to=SERVER&type=ping&packet=" + UrlEncode(station), err);
                l.lock();
                if (err.empty() && !hoppieOn) hoppieStationBusy = HoppieListsStation(answer, station);
                continue;
            }
            hoppieStationBusy = false;
            if (!hoppieMayPoll) { hoppieStatus = "paused (read-only or backend offline)"; continue; }
            if ((int)(GetTickCount() - hoppieNextPoll) < 0) continue;
            l.unlock();
            std::string answer = HoppieRequest("logon=" + UrlEncode(logon) + "&from=" + UrlEncode(station) + "&to=SERVER&type=poll", err);
            l.lock();
            hoppieNextPoll = GetTickCount() + HOPPIE_POLL_MIN_MS + (DWORD)(rand() % HOPPIE_POLL_SPREAD_MS);
            if (!err.empty()) hoppieStatus = err;
            else if (answer.compare(0, 2, "ok") != 0) hoppieStatus = "Hoppie: " + answer.substr(0, 120); // e.g. callsign already in use
            else {
                hoppieStatus = "online";
                if (answer.find('{') != std::string::npos) hoppieOutbox.push_back("{\"type\":\"hoppie\",\"raw\":" + JStr(answer) + "}");
            }
        }
    }

    // ".vdel dcl on|off" and the web UI's DCL switch: "" when done, else why not. The caller holds hmu.
    std::string SwitchDcl(bool on) {
        if (on && !dclBlocked.empty()) return "DCL not available: " + dclBlocked;
        hoppieOn = on;
        if (on) hoppieNextPoll = GetTickCount();
        else hoppieNextPing = GetTickCount(); // the station may be taken over by someone else right away
        return "";
    }

    // ".vdel hoppie <code>" and the web UI's logon field; on ES' thread (settings)
    void StoreHoppieLogon(const std::string& code) {
        SaveDataToSettings("HoppieLogon", "vDEL: Hoppie logon code", code.c_str());
        std::lock_guard<std::mutex> l(hmu);
        hoppieLogon = code;
    }

    void HoppieLoadSettings() {
        const char* logon = GetDataFromSettings("HoppieLogon");
        const char* station = GetDataFromSettings("HoppieStation");
        std::lock_guard<std::mutex> l(hmu);
        hoppieLogon = logon ? logon : "";
        hoppieStation = station && *station ? station : airport;
    }

    // A broadcast code arrived (or was sent by us): GRP-only states are remembered, any other state ends them.
    void NoteGroundState(const std::string& cs, const std::string& code) {
        auto c = GROUND_STATE_CODES.find(code);
        if (c == GROUND_STATE_CODES.end()) return;
        DWORD now = GetTickCount();
        if (IsGrpOnlyState(c->second)) grpStates[cs] = { c->second, now };
        else {
            auto g = grpStates.find(cs);
            if (g != grpStates.end() && now - g->second.at > GRP_ECHO_MS) grpStates.erase(g);
        }
    }

    // vSID shares requests as a short scratchpad broadcast ".vsid_req_<type>/<unix seconds>"; "No Req" ends one.
    void NoteVsidReq(const std::string& cs, std::string sp) {
        for (char& ch : sp) ch = (char)tolower((unsigned char)ch);
        size_t p = sp.find(".vsid_req_");
        if (p == std::string::npos) return;
        std::string rest = sp.substr(p + 10);
        size_t slash = rest.find('/');
        std::string type = rest.substr(0, slash);
        long long since = slash == std::string::npos ? 0 : _atoi64(rest.c_str() + slash + 1);
        if (type == "no req" || since <= 0) vsidReqs.erase(cs);
        else vsidReqs[cs] = { type, since };
    }

    // The GRP-only state while one is active and ES has not reached take-off; otherwise ES' own state.
    std::string GroundState(CFlightPlan& fp) {
        std::string es = fp.GetGroundState();
        auto m = GROUND_STATE_CODES.find(es); // ES itself reports start-up as "STUP", not "ST-UP"
        if (m != GROUND_STATE_CODES.end()) es = m->second;
        auto g = grpStates.find(fp.GetCallsign());
        if (g == grpStates.end() || es == "DEPA") return es;
        return g->second.state;
    }

    // Why a flight is not a departure waiting on the ground, "" if it is. Like ES' departure list: the pilot is
    // connected (radar target) and on the ground at the airport. Flight plans without a radar target (prefiles, or
    // flights long gone that ES knows from the statistics data) stay out.
    static std::string GoneReason(CFlightPlan& fp) {
        CRadarTarget rt = fp.GetCorrelatedRadarTarget();
        if (!rt.IsValid() || !rt.GetPosition().IsValid()) return "no radar target";
        if (_stricmp(fp.GetGroundState(), "DEPA") == 0) return "DEPA";
        if (rt.GetPosition().GetReportedGS() >= MAX_GROUND_SPEED_KT) return "airborne"; // or take-off roll
        if (fp.GetDistanceFromOrigin() > MAX_DISTANCE_NM) return "away from origin";     // gone, or connected elsewhere
        return "";
    }

    void SendSnapshot() {
        std::string flights; int n = 0;
        for (CFlightPlan fp = FlightPlanSelectFirst(); fp.IsValid(); fp = FlightPlanSelectNext(fp)) {
            if (_stricmp(fp.GetFlightPlanData().GetOrigin(), airport.c_str()) != 0) continue;
            // like vSID: a request ends when the flight leaves (take-off, disconnect)
            if (!GoneReason(fp).empty()) { vsidReqs.erase(fp.GetCallsign()); continue; }
            flights += (n++ ? "," : "") + FlightJson(fp);
        }
        std::string blocked = WriteBlocked();
        std::string datalink;
        {
            std::lock_guard<std::mutex> l(hmu);
            datalink = "{\"station\":" + JStr(hoppieStation) + ",\"enabled\":" + (hoppieOn ? "true" : "false")
                + ",\"status\":" + JStr(hoppieStatus) + ",\"logon\":" + (hoppieLogon.empty() ? "false" : "true")
                + ",\"busy\":" + (hoppieStationBusy ? "true" : "false") + "}";
        }
        CController me = ControllerMyself();
        double freq = me.IsValid() ? me.GetPrimaryFrequency() : 0;
        char freqStr[16] = "";
        if (freq > 100 && freq < 200) snprintf(freqStr, sizeof freqStr, "%.3f", freq);
        // primary frequencies of all controllers ES sees, so the backend knows which aprons are staffed
        std::string online; int nOnline = 0;
        for (CController c = ControllerSelectFirst(); c.IsValid(); c = ControllerSelectNext(c)) {
            double f = c.GetPrimaryFrequency();
            if (!c.IsController() || f <= 100 || f >= 200) continue;
            char fs[16];
            snprintf(fs, sizeof fs, "%.3f", f);
            online += (nOnline++ ? "," : "") + JStr(fs);
        }
        Send(std::string("{\"type\":\"snapshot\",\"airport\":") + JStr(airport) + ",\"runways\":" + ActiveRunways()
            + ",\"readOnly\":" + (blocked.empty() ? "false" : "true") + ",\"readOnlyReason\":" + JStr(blocked)
            + ",\"frequency\":" + JStr(freqStr) + ",\"online\":[" + online + "],\"datalink\":" + datalink
            + ",\"flights\":[" + flights + "]}");
    }

public:
    CDeliveryPlugin() : CPlugIn(COMPATIBILITY_CODE, "vDEL", VERSION, "delivery", "Clearance delivery for VATSIM, GPL-3.0-only") {
        const char* t = GetDataFromSettings("PluginToken");
        const char* srv = GetDataFromSettings("Server");
        const char* vf = GetDataFromSettings("VsidFolder");
        vsidFolder = vf ? vf : "";
        const char* gs = GetDataFromSettings("GrpStands");
        grpStandsFile = gs ? gs : "";
        const char* ap = GetDataFromSettings("Airport");
        airportSetting = ap ? ap : "";
        airport = DetectAirport();
        token = t ? t : "";
        server = srv && *srv ? srv : DEFAULT_SERVER;
        if (!airport.empty()) Connect();
        HoppieLoadSettings();
        hoppieThread = std::thread([this] { HoppieLoop(); });
    }
    ~CDeliveryPlugin() {
        run = false;
        hcv.notify_one();
        if (hoppieThread.joinable()) hoppieThread.join();
        Disconnect();
        if (hConn) WinHttpCloseHandle(hConn);
        if (hSession) WinHttpCloseHandle(hSession);
    }
    void OnFlightPlanControllerAssignedDataUpdate(CFlightPlan fp, int type) override {
        if (type != CTR_DATA_TYPE_SCRATCH_PAD_STRING) return;
        if (gndDebug) Log(std::string("scratchpad ") + fp.GetCallsign() + ": '" + fp.GetControllerAssignedData().GetScratchPadString() + "'");
        NoteGroundState(fp.GetCallsign(), fp.GetControllerAssignedData().GetScratchPadString());
        NoteVsidReq(fp.GetCallsign(), fp.GetControllerAssignedData().GetScratchPadString());
    }
    void OnFlightPlanDisconnect(CFlightPlan fp) override {
        grpStates.erase(fp.GetCallsign());
        vsidReqs.erase(fp.GetCallsign());
    }
    CRadarScreen* OnRadarScreenCreated(const char*, bool, bool, bool, bool) override { return new CScreen(&screen); }
    // ".vdel readonly on|off": blocks all writes regardless of the controller state.
    // ".vdel hoppie <logon>": stores the Hoppie logon code in the ES settings (saved with the profile).
    // ".vdel dcl on|off|station <ICAO>": connects the DCL station; must not run next to TopSky's DCL on the same station.
    // ".vdel gnd": lists each flight from the airport with ground state, position and whether it is in the list
    // (and why not), and toggles logging of scratchpad broadcasts (diagnosis).
    // ".vdel token <token>": plugin token from the web UI, ties this plugin to the logged-in controller.
    // ".vdel server <ws(s)://host[:port]>": backend to connect to.
    // ".vdel connect <ws(s)://host[:port]> <token>": both at once, as the web UI's key icon shows it.
    // ".vdel vsid [<folder>|auto]": sends the vSID configs again; with a folder uses that one, "auto" searches again.
    // ".vdel grp [<file>|auto]": same for GRP's GRpluginStands.txt.
    // ".vdel airport [<ICAO>|auto]": serves that airport; "auto" detects it again (callsign, active runways).
    bool OnCompileCommand(const char* line) override {
        std::string s(line);
        // ".delivery" is the name before 0.31 and still works; the checks below count its characters
        if (_strnicmp(s.c_str(), ".vdel ", 6) == 0) s = ".delivery " + s.substr(6);
        if (_strnicmp(s.c_str(), ".delivery vsid", 14) == 0 && (s.size() == 14 || s[14] == ' ')) {
            std::string arg = s.size() > 15 ? s.substr(15) : "";
            if (!arg.empty()) {
                vsidFolder = _stricmp(arg.c_str(), "auto") == 0 ? "" : arg;
                SaveDataToSettings("VsidFolder", "vDEL: vSID airport config folder", vsidFolder.c_str());
            }
            if (alive) { SendVsid(); SendVfpc(); }
            else Log("not connected; the vSID configs and VFPC Sid.json are sent when the backend connection is up");
            return true;
        }
        if (_strnicmp(s.c_str(), ".delivery airport", 17) == 0 && (s.size() == 17 || s[17] == ' ')) {
            std::string arg = s.size() > 18 ? Upper(s.substr(18)) : "";
            if (!arg.empty()) {
                airportSetting = arg == "AUTO" ? "" : arg.substr(0, 4);
                SaveDataToSettings("Airport", "vDEL: airport", airportSetting.c_str());
            }
            CheckAirport();
            Log("airport " + (airport.empty() ? std::string("unknown") : airport) + (airportSetting.empty() ? " (detected)" : " (set)"));
            return true;
        }
        if (_strnicmp(s.c_str(), ".delivery grp", 13) == 0 && (s.size() == 13 || s[13] == ' ')) {
            std::string arg = s.size() > 14 ? s.substr(14) : "";
            if (!arg.empty()) {
                grpStandsFile = _stricmp(arg.c_str(), "auto") == 0 ? "" : arg;
                SaveDataToSettings("GrpStands", "vDEL: GRP stands file", grpStandsFile.c_str());
            }
            if (alive) SendStands();
            else Log("not connected; the stands are sent when the backend connection is up");
            return true;
        }
        if (_stricmp(s.c_str(), ".delivery connect") == 0) {
            Disconnect();
            authFailed = replaced = false;
            Connect();
            return true;
        }
        bool isToken = _strnicmp(s.c_str(), ".delivery token ", 16) == 0;
        bool isConnect = _strnicmp(s.c_str(), ".delivery connect ", 18) == 0;
        if (isToken || isConnect || _strnicmp(s.c_str(), ".delivery server ", 17) == 0) {
            std::string arg = s.substr(isToken ? 16 : isConnect ? 18 : 17), newServer, newToken;
            if (isToken) newToken = arg;
            else if (!isConnect) newServer = arg;
            else {
                size_t sp = arg.find(' ');
                size_t tok = sp == std::string::npos ? sp : arg.find_first_not_of(' ', sp);
                if (tok == std::string::npos) { Log("usage: .vdel connect <ws(s)://host[:port]> <token>"); return true; }
                newServer = arg.substr(0, sp);
                newToken = arg.substr(tok);
            }
            if (!newToken.empty()) { token = newToken; SaveDataToSettings("PluginToken", "vDEL: plugin token", token.c_str()); }
            if (!newServer.empty()) { server = newServer; SaveDataToSettings("Server", "vDEL: backend URL", server.c_str()); }
            Log(std::string(newServer.empty() ? "token" : "server " + newServer + (newToken.empty() ? "" : " and token"))
                + " stored (save the settings to keep it), reconnecting");
            Disconnect();
            if (hConn) { WinHttpCloseHandle(hConn); hConn = 0; }
            authFailed = replaced = false;
            Connect();
            return true;
        }
        if (_stricmp(s.c_str(), ".delivery gnd") == 0) {
            for (CFlightPlan fp = FlightPlanSelectFirst(); fp.IsValid(); fp = FlightPlanSelectNext(fp)) {
                if (_stricmp(fp.GetFlightPlanData().GetOrigin(), airport.c_str()) != 0) continue;
                CRadarTarget rt = fp.GetCorrelatedRadarTarget();
                bool seen = rt.IsValid() && rt.GetPosition().IsValid();
                std::string gone = GoneReason(fp);
                char pos[64] = "no radar target";
                if (seen) snprintf(pos, sizeof pos, "GS %d kt, %.1f NM from origin", rt.GetPosition().GetReportedGS(), fp.GetDistanceFromOrigin());
                Log(std::string(fp.GetCallsign()) + ": ES '" + fp.GetGroundState() + "', reported '" + GroundState(fp) + "', " + pos
                    + (gone.empty() ? " -> in the list" : " -> left out: " + gone));
            }
            gndDebug = !gndDebug;
            Log(std::string("scratchpad logging ") + (gndDebug ? "on" : "off"));
            return true;
        }
        if (_strnicmp(s.c_str(), ".delivery hoppie ", 17) == 0) {
            StoreHoppieLogon(s.substr(17));
            Log("Hoppie logon code stored (save the settings to keep it)");
            return true;
        }
        if (_strnicmp(s.c_str(), ".delivery dcl ", 14) == 0) {
            std::string arg = s.substr(14);
            std::lock_guard<std::mutex> l(hmu);
            if (arg == "on" || arg == "off") {
                std::string err = SwitchDcl(arg == "on");
                if (!err.empty()) { Log(err); return true; }
            }
            else if (_strnicmp(arg.c_str(), "station ", 8) == 0 && arg.size() > 8) {
                hoppieStation = arg.substr(8);
                SaveDataToSettings("HoppieStation", "vDEL: Hoppie station", hoppieStation.c_str());
            }
            Log("DCL " + std::string(hoppieOn ? "on" : "off") + ", station " + hoppieStation);
            return true;
        }
        if (_strnicmp(s.c_str(), ".delivery readonly", 18) != 0) return false;
        std::string arg = s.size() > 19 ? s.substr(19) : "";
        if (arg == "on") forceReadOnly = true;
        else if (arg == "off") forceReadOnly = false;
        std::string blocked = WriteBlocked();
        Log(blocked.empty() ? "writes allowed" : blocked);
        if (alive) SendSnapshot(); // the UI shows the new mode right away
        return true;
    }
    // OnTimer runs on ES' thread, so all ES calls stay there; the rx thread only queues.
    void OnTimer(int counter) override {
        std::vector<std::string> cmds;
        { std::lock_guard<std::mutex> l(mu); cmds.swap(inbox); }
        for (auto& c : cmds) Exec(c);
        if (hWs && !alive) {
            DWORD e = rxErr;
            if (e == 100000 + 4401) { Log("backend refused the plugin token: create a new one in the web UI, then .vdel token <token>"); authFailed = true; }
            else if (e == 100000 + 4410) { Log("another EuroScope with your token took over, this one stays disconnected: .vdel connect takes it back"); replaced = true; }
            else if (e == 100000 + 4409) Log("backend closed the connection: another controller took over the airport");
            else Log(e >= 100000 ? "closed by server " + std::to_string(e - 100000) : "connection lost, error " + std::to_string(e));
            Disconnect();
            nextConnect = GetTickCount() + 5000;
        }
        CheckAirport();
        // vSID unloaded or loaded since: once unloaded, a vSID loaded again comes after us; the backend hears it
        if (bool present = GetModuleHandleA("vSID.dll") != nullptr; present != vsidPresent) {
            vsidPresent = present;
            if (!present) vsidLoadedFirst = false;
            if (alive) SendVsid();
        }
        // likewise CDM: its version decides which CDM functions the backend runs
        if (bool present = GetModuleHandleA("CDM.dll") != nullptr; present != cdmPresent) {
            cdmPresent = present;
            if (alive) SendCdmConfig();
        }
        if (!hWs && !authFailed && !replaced && !airport.empty() && (int)(GetTickCount() - nextConnect) >= 0) {
            DWORD start = GetTickCount();
            bool ok = Connect();
            // a server that does not answer blocks ES until the timeout: try that only once a minute
            nextConnect = GetTickCount() + (!ok && GetTickCount() - start > 1000 ? 60000 : 10000);
        }
        if (alive && MyCallsign() != helloCallsign) SendHello();
        std::vector<std::string> hoppieFrames;
        {
            std::lock_guard<std::mutex> l(hmu);
            hoppieMayPoll = alive && WriteBlocked().empty(); // a poll consumes messages: only when we can act on them
            hoppieFrames.swap(hoppieOutbox);
        }
        for (auto& f : hoppieFrames) Send(f);
        if (!alive) return;
        if (!sidsSent) SendSids();
        if (!cmds.empty() || counter % 5 == 0) SendSnapshot();
    }
};

static CDeliveryPlugin* g_plugin;
void __declspec(dllexport) EuroScopePlugInInit(CPlugIn** pp) { *pp = g_plugin = new CDeliveryPlugin; }
void __declspec(dllexport) EuroScopePlugInExit() { delete g_plugin; }
