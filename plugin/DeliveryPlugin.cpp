// Delivery plugin: reports departures of HOME_AIRPORT to the backend over WebSocket and executes its commands in ES.
// Protocol: one JSON object per text frame, see backend/src/gateway/protocol.ts.
//   plugin -> server: hello, sids (sector file SIDs, once per connection), snapshot (every 5 s and after commands), result
//   server -> plugin: {"type":"cmd","id":..,"action":"setRoute|setSquawk|setClearedAlt|setCleared","callsign":..,"value":..}
#include <windows.h>
#include <winhttp.h>
#include <charconv>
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

static const wchar_t* WS_HOST = L"localhost";
static const INTERNET_PORT WS_PORT = 8080; // shortcut: plain ws, switch to WSS with the hosted backend
static const char* HOME_AIRPORT = "EDDF";
static const char* VERSION = "0.8";
// Departures beyond this are no longer sent to the backend (see StillOnGround).
static const int MAX_GROUND_SPEED_KT = 50;
static const double MAX_DISTANCE_NM = 5.0;

// Squawk assignment is delegated to CCAMS or TopSky through their tag functions (IDs as used by the DelHel plugin).
static const char* CCAMS_PLUGIN = "CCAMS";
static const int CCAMS_ASSIGN_SQUAWK = 871;
static const int CCAMS_ASSIGN_SQUAWK_VFR = 873;
static const char* TOPSKY_PLUGIN = "TopSky plugin";
static const int TOPSKY_ASSIGN_SQUAWK = 667;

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
    bool forceReadOnly = false; // ".delivery readonly on"

    void Log(const std::string& s) { DisplayUserMessage("Delivery", "Delivery", s.c_str(), true, true, true, false, false); }

    // Why the plugin must not write right now, or "" if it may. Checked before every command, so an observer
    // session on the live network never touches flight plans, the clearance flag or CCAMS/TopSky.
    std::string WriteBlocked() {
        if (forceReadOnly) return "read-only (.delivery readonly on)";
        if (GetConnectionType() == CONNECTION_TYPE_NO) return "read-only: not connected";
        if (GetConnectionType() == CONNECTION_TYPE_PLAYBACK) return "read-only: playback";
        CController me = ControllerMyself();
        if (!me.IsValid() || !me.IsController()) return "read-only: not connected as controller (observer)";
        return "";
    }

    bool Connect() {
        if (!hSession) hSession = WinHttpOpen(L"DeliveryPlugin", WINHTTP_ACCESS_TYPE_NO_PROXY, 0, 0, 0);
        if (!hSession) { Log("WinHttpOpen error " + std::to_string(GetLastError())); return false; }
        if (!hConn) hConn = WinHttpConnect(hSession, WS_HOST, WS_PORT, 0);
        HINTERNET req = WinHttpOpenRequest(hConn, L"GET", L"/plugin", 0, 0, 0, 0);
        WinHttpSetOption(req, WINHTTP_OPTION_UPGRADE_TO_WEB_SOCKET, 0, 0);
        if (!WinHttpSendRequest(req, 0, 0, 0, 0, 0, 0) || !WinHttpReceiveResponse(req, 0)) {
            Log("connect error " + std::to_string(GetLastError()) + " (is the backend running?)");
            WinHttpCloseHandle(req); return false;
        }
        DWORD status = 0, len = sizeof status;
        WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, 0, &status, &len, 0);
        hWs = status == 101 ? WinHttpWebSocketCompleteUpgrade(req, 0) : 0;
        WinHttpCloseHandle(req);
        if (!hWs) { Log("upgrade failed, HTTP " + std::to_string(status)); return false; }
        alive = true;
        sidsSent = false;
        rx = std::thread([this] { RxLoop(); });
        Log("connected");
        std::string providers;
        if (GetModuleHandleA("CCAMS.dll")) providers += JStr("ccams");
        if (GetModuleHandleA("TopSky.dll")) providers += std::string(providers.empty() ? "" : ",") + JStr("topsky");
        Send(std::string("{\"type\":\"hello\",\"airport\":") + JStr(HOME_AIRPORT) + ",\"version\":" + JStr(VERSION)
            + ",\"squawkProviders\":[" + providers + "]}");
        return true;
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
        std::string error = WriteBlocked();
        if (!error.empty()) {
            Log(cs + " " + action + " refused, " + error);
            SendResult(id, false, error);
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
        else error = "unknown action " + action;
        Log(cs + " " + action + " " + value + (error.empty() ? " -> ok" : " -> " + error));
        SendResult(id, error.empty(), error);
    }

    // SIDs and STARs share one element type; the backend keeps what matches its config.
    void SendSids() {
        std::string list; int n = 0;
        for (CSectorElement e = SectorFileElementSelectFirst(SECTOR_ELEMENT_SIDS_STARS); e.IsValid();
             e = SectorFileElementSelectNext(e, SECTOR_ELEMENT_SIDS_STARS)) {
            if (_strnicmp(e.GetAirportName(), HOME_AIRPORT, 4) != 0) continue;
            list += std::string(n++ ? "," : "") + "{\"name\":" + JStr(e.GetName()) + ",\"rwy\":" + JStr(e.GetRunwayName(0)) + "}";
        }
        if (n == 0) return; // sector file not loaded yet, retry on the next tick
        Send(std::string("{\"type\":\"sids\",\"airport\":") + JStr(HOME_AIRPORT) + ",\"sids\":[" + list + "]}");
        sidsSent = true;
        Log("sent " + std::to_string(n) + " SIDs/STARs of " + HOME_AIRPORT);
    }

    std::string ActiveRunways() {
        std::string dep, arr;
        for (CSectorElement e = SectorFileElementSelectFirst(SECTOR_ELEMENT_RUNWAY); e.IsValid();
             e = SectorFileElementSelectNext(e, SECTOR_ELEMENT_RUNWAY)) {
            if (_strnicmp(e.GetAirportName(), HOME_AIRPORT, 4) != 0) continue;
            for (int i = 0; i < 2; i++) {
                std::string name = JStr(e.GetRunwayName(i));
                if (e.IsElementActive(true, i)) dep += (dep.empty() ? "" : ",") + name;
                if (e.IsElementActive(false, i)) arr += (arr.empty() ? "" : ",") + name;
            }
        }
        return "{\"dep\":[" + dep + "],\"arr\":[" + arr + "]}";
    }

    std::string FlightJson(CFlightPlan& fp) {
        CFlightPlanData d = fp.GetFlightPlanData();
        CFlightPlanControllerAssignedData a = fp.GetControllerAssignedData();
        std::string j = "{\"callsign\":" + JStr(fp.GetCallsign()) + ",\"planType\":" + JStr(d.GetPlanType())
            + ",\"origin\":" + JStr(d.GetOrigin()) + ",\"dest\":" + JStr(d.GetDestination())
            + ",\"acftType\":" + JStr(d.GetAircraftFPType()) + ",\"wtc\":" + JStr(d.GetAircraftWtc())
            + ",\"engineCount\":" + std::to_string(d.GetEngineNumber()) + ",\"engineType\":" + JStr(d.GetEngineType())
            + ",\"capabilities\":" + JStr(d.GetCapibilities()) + ",\"acftInfo\":" + JStr(d.GetAircraftInfo())
            + ",\"route\":" + JStr(d.GetRoute()) + ",\"sid\":" + JStr(d.GetSidName()) + ",\"rwy\":" + JStr(d.GetDepartureRwy())
            + ",\"squawk\":" + JStr(a.GetSquawk()) + ",\"clearedAlt\":" + std::to_string(a.GetClearedAltitude())
            + ",\"rfl\":" + std::to_string(d.GetFinalAltitude()) + ",\"cleared\":" + (fp.GetClearenceFlag() ? "true" : "false")
            + ",\"groundState\":" + JStr(fp.GetGroundState()) + ",\"eobt\":" + JStr(d.GetEstimatedDepartureTime())
            // the CDM plugin (rpuig2001) keeps ASRT/TSAC/TOBT/TSAT/TTOT/... slash-separated in annotation 0
            + ",\"cdm\":" + JStr(a.GetFlightStripAnnotation(0));
        CRadarTarget rt = fp.GetCorrelatedRadarTarget();
        CRadarTargetPositionData pos = rt.IsValid() ? rt.GetPosition() : fp.GetFPTrackPosition();
        if (pos.IsValid()) {
            CPosition p = pos.GetPosition();
            j += ",\"position\":{\"lat\":" + JNum(p.m_Latitude) + ",\"lon\":" + JNum(p.m_Longitude) + "}";
        }
        return j + "}";
    }

    // Delivery only cares about departures still on the ground at HOME_AIRPORT. Flights without a radar
    // target (filed, pilot not connected yet) stay in.
    static bool StillOnGround(CFlightPlan& fp) {
        if (_stricmp(fp.GetGroundState(), "DEPA") == 0) return false;
        CRadarTarget rt = fp.GetCorrelatedRadarTarget();
        if (!rt.IsValid() || !rt.GetPosition().IsValid()) return true;
        if (rt.GetPosition().GetReportedGS() >= MAX_GROUND_SPEED_KT) return false; // take-off roll or airborne
        if (fp.GetDistanceFromOrigin() > MAX_DISTANCE_NM) return false;          // gone, or connected elsewhere
        return true;
    }

    void SendSnapshot() {
        std::string flights; int n = 0;
        for (CFlightPlan fp = FlightPlanSelectFirst(); fp.IsValid(); fp = FlightPlanSelectNext(fp)) {
            if (_stricmp(fp.GetFlightPlanData().GetOrigin(), HOME_AIRPORT) != 0) continue;
            if (!StillOnGround(fp)) continue;
            flights += (n++ ? "," : "") + FlightJson(fp);
        }
        std::string blocked = WriteBlocked();
        Send(std::string("{\"type\":\"snapshot\",\"airport\":") + JStr(HOME_AIRPORT) + ",\"runways\":" + ActiveRunways()
            + ",\"readOnly\":" + (blocked.empty() ? "false" : "true") + ",\"readOnlyReason\":" + JStr(blocked)
            + ",\"flights\":[" + flights + "]}");
    }

public:
    CDeliveryPlugin() : CPlugIn(COMPATIBILITY_CODE, "Delivery prototype", VERSION, "delivery", "Delivery Tool (VATSIM EDDF), prototype") {
        Connect();
    }
    ~CDeliveryPlugin() {
        run = false;
        Disconnect();
        if (hConn) WinHttpCloseHandle(hConn);
        if (hSession) WinHttpCloseHandle(hSession);
    }
    CRadarScreen* OnRadarScreenCreated(const char*, bool, bool, bool, bool) override { return new CScreen(&screen); }
    // ".delivery readonly on|off": blocks all writes regardless of the controller state.
    bool OnCompileCommand(const char* line) override {
        std::string s(line);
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
            Log(e >= 100000 ? "closed by server " + std::to_string(e - 100000) : "connection lost, error " + std::to_string(e));
            Disconnect();
        }
        if (!hWs && counter % 10 == 0) Connect();
        if (!alive) return;
        if (!sidsSent) SendSids();
        if (!cmds.empty() || counter % 5 == 0) SendSnapshot();
    }
};

static CDeliveryPlugin* g_plugin;
void __declspec(dllexport) EuroScopePlugInInit(CPlugIn** pp) { *pp = g_plugin = new CDeliveryPlugin; }
void __declspec(dllexport) EuroScopePlugInExit() { delete g_plugin; }
