# Delivery Tool (VATSIM EDDF) – Plan

## Context
Controller (Clearance Delivery) braucht eine Departure-Flightlist im Browser. SID, Initial Climb, Squawk und Clearance-Flag werden pro Flugplan automatisch vorbelegt und per Klick in Euroscope (ES) geschrieben. Ein bestehendes Plugin macht das für EDDF bereits; seine Config `docs/eddf.json` ist die Regelvorlage.

## Entscheidungen
- **Bridge:** C++ ES-Plugin (`docs/EuroScopePlugIn.h` + `.lib`). ES-Proxy (Port 6810) ist nur ein FSD-Relay, kein Schreibzugriff auf Flugplanfelder → nicht nutzbar.
- **Backend:** NestJS, zentral gehostet. Plugin baut ausgehend eine WebSocket-Verbindung auf (kein Port am Lotsen-PC offen).
- **Frontend:** React + shadcn, Vite. Flightlist per WebSocket live.
- **Scope v1:** ein Airport (EDDF), Kern-Felder: SID, Initial Climb, Squawk, Clearance-Flag. Config-Format ist airport-agnostisch (`{ICAO: {...}}`).

## API-Grenzen des Plugins (aus Header)
- Setzbar: `SetRoute` (SID nur über Route), `SetSquawk`, `SetClearedAltitude`, `SetFinalAltitude`, `SetScratchPadString`, `SetRemarks`.
- Nur lesbar: `GetSidName`, `GetClearenceFlag`, `GetGroundState`. Setzen via `StartTagFunction` (ES-eigene Funktion auslösen) – im Prototyp zuerst verifizieren.

## Architektur
```
ES-Plugin (DLL) <-WSS-> NestJS (Gateway + Config + Rules) <-WS-> React/shadcn
```
- Plugin: sendet Departure-Flightplans (Callsign, Typ, WTC, Route, Origin/Dest, RFL, Squawk, SID, Rwy, Equip, Flags) bei `OnFlightPlanFlightPlanDataUpdate`/Polling; führt Kommandos aus (`setRoute`, `setSquawk`, `setClearedAlt`, `toggleClearance`).
- NestJS: hält Airport-Config, wertet Regeln aus, schickt Vorschlag (SID+Initial) an UI, leitet Bestätigung ans Plugin. Regeln laufen im Backend, nicht im Plugin (leichter änderbar, testbar).
- UI: Tabelle (Callsign, Dest, Rwy, SID-Vorschlag, Initial, Squawk, Status), Inline-Overrides, Button „Clearance erteilen“, Airport-Einstellungen (aktive Runways, `customRules`, `areas`).

## Regel-Engine (`rules` Modul)
Config-Vokabular aus `docs/eddf.json` übernehmen: je SID und Suffix-Variante Felder `rwy, prio, wtc, area, dest, route.allow/deny, acftType, engineType, engineCount, equip, pilotfiled, customRule, lvp, timeFrom/timeTo, arrAsDep, initial`. Auswahl: alle Kandidaten filtern, höchste `prio`-Zahl-Semantik aus der Vorlage prüfen (Beispiel: `area` mit `prio 1` vs. `prio 20`). Initial Climb = Variante → SID → `maxInitialClimb`, `climbvia` beachten. Rohdaten werden 1:1 geladen, nur Schema-Validierung (zod).

## Schritte
1. Prototyp Plugin: Verbindung, Flightplans lesen, `SetRoute/SetSquawk/SetClearedAltitude` testen, `StartTagFunction` für Clearance-Flag ausprobieren.
2. NestJS: WS-Gateway (Plugin + UI), Config-Loader (`eddf.json`), Regel-Engine mit Unit-Tests gegen echte EDDF-Fälle.
3. React/shadcn: Flightlist, Detail-/Override-Panel, Airport-Settings.
4. Auth (VATSIM Connect OAuth) + Pairing Plugin↔Session, Deployment.

## Offene Risiken
- Gleichzeitiges Schreiben (anderes Plugin läuft parallel) → nicht gleichzeitig laden.
- Header ist von 2019, aktuelle ES-Version prüfen (`.lib` 2020).
- Zentral gehostet: Plugin-Auth und Datenschutz (Flugplandaten sind öffentlich über VATSIM, trotzdem Session-Bindung nötig).

## Verifikation
- Unit-Tests Regel-Engine: je ein Fall pro SID/Rwy/Area aus `eddf.json`, Ergebnis gegen das Bestandsplugin vergleichen.
- Plugin: Sweatbox-Session mit Test-Flugplänen, Felder in ES prüfen.
- E2E: Browser klicken → Wert in ES sichtbar.

## Stand (2026-10-24)
- Plan freigegeben. Workspace liegt jetzt auf Windows (`G:\workspace\delivery`).
- Prototyp vorhanden: `plugin/DeliveryPlugin.cpp` (WinHTTP-WebSocket, Pipe-Protokoll) + `devserver/server.js` (ws-Stub, Port 8080).
- Plugin baut mit VS 2019 Build Tools (MSVC 19.29, Win32): `cmake -G "Visual Studio 16 2019" -A Win32 -B build && cmake --build build --config Release` → `plugin/build/Release/DeliveryPlugin.dll`. CMake liegt gebündelt unter `BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake`.
- EuroScope installiert unter `C:\Program Files (x86)\EuroScope`.
- Prototyp in ES getestet (Scenario, 17 EDDF-Abflüge):
  - Verbindung Plugin → Server steht, Reconnect alle 10 s, Flugpläne kommen alle 5 s.
  - `SetSquawk` funktioniert (Wert kommt im nächsten Dump an).
  - `SetClearedAltitude` meldet ok; Anzeige in ES noch zu bestätigen.
  - Clearance-Flag: `StartTagFunction(cs, nullptr, TAG_ITEM_TYPE_CALLSIGN, cs, nullptr, TAG_ITEM_FUNCTION_SET_CLEARED_FLAG (27), …)` setzt es (0 → 1). `StartTagFunction` gibt es nur an `CRadarScreen`, das Plugin braucht also ein Radarbild-Objekt. Voraussetzung: Plugin unter „Allowed to draw on types“ für den Anzeigetyp freigeben, auf dem gearbeitet wird (getestet: nur „Ground Radar display“ reicht, „Standard ES radar screen“ nicht nötig), und Plugin vor dem Öffnen der ASR laden. Gehört in die Installationsanleitung.
  - ES vergibt SID + Runway selbst (z.B. CINDY8S/18), sie stehen nicht in der Route.
  - `SetRoute` mit `SID/RWY` vorn: Route wird geschrieben; mit einer nicht existierenden SID (CINDY7S) ändert sich `GetSidName` nicht. Test mit gültiger SID offen.
- Schritt 2 begonnen: `backend/` (NestJS 11, zod 3, jest). `npm test` → 45 Tests grün, `npx nest build` + Start ok.
  - `src/config/`: zod-Schema für `eddf.json` (strict, unbekannte Felder → Fehler mit Pfad), Normalisierung zu flachen Varianten mit vererbten Bedingungen, Loader (`AIRPORT_CONFIGS`, Default `docs/eddf.json`).
  - `src/rules/engine.ts`: `suggest(airport, flight, situation)` → beste Variante + alle Treffer + Ablehnungsgründe je Variante; `allSids()` für die manuelle Auswahl. `RulesService` hält die Airport-Settings (Runways, LVP, Areas, customRules) im Speicher.
  - Tests: Scenario-Flüge aus dem ES-Dump + je ein Fall pro Regel.
- WS-Gateway fertig (Backend Port 8080, ersetzt `devserver/`):
  - `/plugin`: Plugin meldet sich mit `hello` an, schickt einmal die Sektorfile-SIDs/STARs (`sids`) und alle 5 s bzw. nach Kommandos einen `snapshot` (Flüge + aktive Runways aus ES). Kommandos `setRoute`, `setSquawk`, `setClearedAlt`, `setCleared` mit `result`-Antwort.
  - `/ui?airport=EDDF`: bekommt bei jeder Änderung den kompletten Zustand (Flüge + Vorschläge + Settings + alle SIDs); schickt `assign` (SID+Rwy+Initial → `SID/RWY` vor die Route, dann Cleared Alt), `setSquawk`, `setClearedAlt`, `setCleared`, `settings` (LVP, Areas, customRules).
  - Protokoll mit zod-Schemas: `backend/src/gateway/protocol.ts`. RNAV entscheidet das Backend aus ICAO-Equipment (PBN `R`) bzw. FAA-Capability.
  - 60 Tests grün; End-to-End mit Fake-Plugin + Fake-UI gegen das laufende Backend geprüft.
- Plugin 0.2 auf JSON umgebaut (eigener Mini-JSON-Code, keine Abhängigkeit), liefert alle Engine-Daten. Kompiliert und linkt sauber; **in ES noch nicht getestet**. `setCleared` löst Funktion 27 nur aus, wenn das Flag noch nicht gesetzt ist.
- Plugin 0.2 in ES getestet: alle Daten kommen an, SID-Nummern aus dem Sektorfile werden aufgelöst, 12 von 17 Vorschlägen = ES, Rest gewollt laut Config. Fehler: VFR-Flug bekam FKS → Plugin 0.3 schickt `planType` (I/V), VFR bekommt keine SID (gebaut, in ES noch zu prüfen).
- Schritt 3 UI gebaut: `frontend/` (Vite 6, React 19, Tailwind 4, shadcn new-york/zinc, dunkel). Dev: `npm --prefix frontend run dev` → http://localhost:5173, Proxy `/ui` → Backend 8080 (`BACKEND=ws://…` für andere Instanz).
  - Eine Zeile pro Flug, Statusstreifen + Zähler oben: rot keine SID, gelb Vorschlag offen, blau bereit (SID+CFL gesetzt), grün freigegeben (rutscht nach unten), grau VFR. Gelb markiert nur das, was „Übernehmen“ ändern würde; durchgestrichen daneben, was ES gerade hat; „manuell“ bei bewusst abweichender SID.
  - Tastatur: ↑↓/J K, Pos1/Ende, ⏎ = nächster Schritt (Übernehmen → Freigabe, bei roter Zeile SID-Auswahl), S SID-Auswahl (Filter tippen), A Höhe, Q Squawk, C Freigabe, L LVP, / Callsign-Suche, ? Hilfe. Alles auch per Maus (Klick auf SID/CFL/Squawk, Button „nächster Schritt“, Schalter oben).
  - Kopfleiste: Backend/ES-Verbindung, DEP/ARR-Runways aus ES, LVP, Areas, Custom Rules. Detailleiste unten: Route, Equipment, passende Varianten, Ablehnungsgründe.
  - Nach Freigabe springt die Auswahl zum nächsten offenen Flug.
  - Getestet im Browser gegen `backend/scripts/fake-plugin.js` (Scenario-Flüge, führt Kommandos aus): Übernehmen, Freigabe, manueller Override, Squawk-Validierung, LVP-Umschaltung, Hilfe, Suche.
- UI-Runde 2 nach Feedback (2026-10-24):
  - UI komplett auf Englisch.
  - ⏎ öffnet ein Clearance-Modal (Destination, SID, Runway, Initial Climb, Squawk, EOBT + Readback-Text + Warnungen: kein Squawk, weicht vom Vorschlag ab, Equipment). ⏎ im Modal bestätigt und schreibt, was fehlt (Route, CFL), dann das Clearance-Flag; Esc bricht ab. Gehaltenes Enter löst nicht doppelt aus.
  - Liste zweigeteilt: oben offene Flüge nach EOBT (überfällige EOBT orange), unten „Cleared (n)“ einklappbar (X, Zustand pro Browser gemerkt). Sortierung nur nach EOBT, da TOBT/TSAT nicht über die ES-API kommen (CDM-Plugin/vACDM wäre eigene Quelle).
  - Feldnavigation: ←/→ wählt RWY, SID, CFL, SQK; ⏎ bearbeitet das Feld; bei CFL/SQK startet Tippen direkt die Inline-Eingabe; Esc zurück zur Zeile. Klick auf ein Feld = auswählen + bearbeiten.
  - RWY-Auswahl: aktive Dep-Runways oben mit der jeweils besten SID, danach SID-Auswahl nur für diese Runway (gleicher Abflugpunkt zuerst). Tab in der SID-Auswahl wechselt zur Runway.
  - Initial Climb: „5000 ft“ bis Transition Altitude (aus Config, EDDF 5000), darüber „FL70“. Eingabe 5000 / A50 / FL70; Altitude über TA bzw. FL unter TA wird abgelehnt.
  - Plugin 0.4 schickt `eobt` (gebaut, in ES noch nicht getestet). Backend liefert `airportInfo` (TA, Elevation, Runways).
  - Getestet gegen Fake-Plugin im Browser; dabei zwei Bugs gefunden und behoben: schnelle Tasten gingen verloren (Refs + `flushSync`), bestätigtes Modal öffnete sich durch dasselbe Enter neu (`defaultPrevented`).
- UI-Runde 3 nach Feedback (2026-10-24):
  - Squawk: Vergabe über CCAMS bzw. TopSky per `StartTagFunction` (wie DelHel: CCAMS „CCAMS“ 871 IFR / 873 VFR, TopSky „TopSky plugin“ 667; Erkennung über geladene `CCAMS.dll`/`TopSky.dll`, CCAMS bevorzugt; VFR ohne CCAMS → 7000). Backend fordert für jeden offenen Flug ohne Code (leer/0000/2000) einmal automatisch einen an (Schalter „Auto squawk“ oben). Eigener Code per Q/SQK-Feld; Enter auf leerem Feld = neuer Code.
  - Clearance zurücknehmen: ⏎/C auf geclearter Zeile → rotes Revoke-Modal → Flag aus (Funktion 27 togglet; Plugin prüft danach, ob sich das Flag geändert hat, und meldet sonst einen Fehler). Route/CFL/Squawk bleiben.
  - Find auch mit F. „prio“ aus der SID-Auswahl entfernt. Readback-Text aus dem Modal entfernt.
  - Tab in der SID-Auswahl: brauchte zwei Anschläge, weil der Dialog zuerst den „change runway“-Button fokussierte; jetzt Fokus direkt im Filterfeld.
  - Plugin 0.5 (CCAMS/TopSky, Revoke) gebaut und in ES getestet: manuelle Vergabe über CCAMS klappt. Automatische Vergabe ging zunächst kaum: das Backend schickte 2 s nach dem Verbinden 14 Anfragen auf einmal, CCAMS setzte fast keine davon um, und die Flüge wurden nie erneut angefragt. Jetzt: eine Anfrage nach der anderen (1,5 s Abstand), Flüge ohne Code nach 20 s erneut, max. 3 Versuche; manuell angefragte Flüge werden nicht automatisch wiederholt. In ES noch zu bestätigen.
- Auto-SID (2026-10-24): Das Backend schreibt für jeden offenen IFR-Flug die beste SID als `SID/RWY` in die Route plus Initial Climb als CFL – kein gelber Vorschlag, keine durchgestrichene FPL-SID mehr. Eine Zuweisung nach der anderen (300 ms Abstand); dieselbe SID wird erst nach 15 s erneut geschrieben, max. 2 Versuche. Ändern sich die Regeln (Runway, LVP, Area, Custom Rule), werden automatisch gesetzte SIDs nachgeführt; von Hand gesetzte SIDs („manual“) und geclearte Flüge bleiben. Schalter „Auto SID“ oben. Nur Backend – kein neues Plugin nötig. Gegen Fake-Plugin geprüft (13 Flüge je einmal, LVP stellt die Heavy Twins auf M um).
- Read-only für Observer-Tests im Live-Netz (Plugin 0.7, gebaut, in ES noch nicht getestet): Das Plugin schreibt nur, wenn `ControllerMyself().IsController()` (vom Server als Controller akzeptiert), nicht bei Playback, nicht bei `.delivery readonly on`. Sonst lehnt es jeden Befehl ab, bevor ES, CCAMS oder TopSky berührt werden, und meldet `readOnly` + Grund im Snapshot. Das Backend schickt dann gar keine Befehle (auch kein Auto-SID/Auto-Squawk), die UI zeigt „READ-ONLY“. `.delivery readonly off` hebt nur die manuelle Sperre auf; als Observer bleibt es read-only. Getestet mit Fake-Plugin (`READONLY=1`): kein Befehl kam an, manuelle Clearance wird mit Grund abgelehnt.
- UI: ASRT und CTOT als eigene Spalten neben TOBT/TSAT (ASRT blau, CTOT magenta, solange der Flug offen ist); vorher nur als Hinweis in „Notes“.
- Plugin 0.8 (gebaut, in ES noch nicht getestet): schickt nur noch Abflüge, die am Boden sind. Raus fliegen Ground State `DEPA`, Radar-Target mit GS ≥ 50 kt und Radar-Target mit `GetDistanceFromOrigin()` > 5 NM. Flüge ohne Radar-Target (vorab gefiled) bleiben drin (seit 0.17 nicht mehr). In ES zu prüfen: was `GetDistanceFromOrigin` bei Flugzeugen am Boden liefert (laut Header „full calculated distance from the origin airport“).
- CDM-Zeiten vom CDM-Server (2026-10-24): Live als Observer waren alle CDM-Felder leer, auch die zwei CTOTs (AUA214P, QTR2G). Grund: Das CDM-Plugin von Roger Puig (rpuig2001/CDM) führt TOBT/TSAT/TTOT/CTOT intern und synchronisiert sie mit seinem „VIFF system“-Server; in Annotation 0 landen nur einzelne lokal gesetzte Felder (ASRT, TSAC, manuelle CTOT …). Das Backend fragt jetzt denselben Server ab: `GET https://viffsys.up.railway.app/ifps/depAirport?airport=EDDF` (öffentlich, alle 20 s, `CDM_SERVER_URL` überschreibt, `off` schaltet ab). Server-Werte zuerst, Annotation-Werte gewinnen. Daten älter als 5 min werden verworfen. CTOT mit Regulation (Tooltip/Detailleiste). Gegen den Live-Server geprüft: beide CTOTs + TOBT/TSAT/TTOT/ASRT kommen an. Kein neues Plugin nötig.
- CDM-Aktionen aus dem Frontend (2026-10-25, Plugin 0.11 nur als Compile-Check gebaut, in ES noch nicht getestet): Das Plugin startet die Tag-Funktionen des CDM-Plugins selbst (`StartTagFunction`, Plugin-Name „CDM Plugin“, DLL `CDM.dll`, IDs aus rpuig2001/CDM `src/models/Constant.hpp`): Ready TOBT 114, Toggle ASRT+REA 155, Set REA 139, Remove REA 138, NEWTOBT 116 (Zeit als ItemString, leer = TOBT löschen). So bleiben Master-Logik, Annotation und vIFF-Sync (`POST /ifps/dpi value=REA/1|REQTOBT/...`) beim CDM-Plugin. Befehl `cdm` mit `readyTobt|asrtRea|setRea|removeRea|setTobt:HHMM`. Tasten: T = TOBT now, B = TOBT editieren, E = ASRT+REA, N / Shift+N = REA setzen/entfernen. CDM gibt keine Rückmeldung: „ok“ heißt nur gestartet. CDM handelt nur auf dem ASEL-Flug und nur, wenn die eigene Position _DEL/_GND/… ist und der Flug ungetrackt oder von mir getrackt ist (als Observer passiert nichts). Offen in ES prüfen: kommt der ItemString bei 116 an, setzt StartTagFunction den ASEL.
- Ground State Sync + Start-up mit Clearance (2026-10-25, Plugin 0.9 gebaut als Compile-Check, in ES noch nicht getestet):
  - Ground Radar plugin (GRP, Doku im EDGG-Paket `Plugins/Documentation/Groundradar Plugin`, Developer Guide Kap. 4.1) überträgt States als Scratchpad-Broadcast (Code setzen, sofort alten Text zurück): `NSTS ONFREQ DE-ICE STUP LINEUP TXIN NOSTATE PARK`; ES-States ST-UP/PUSH/TAXI/DEPA laufen genauso.
  - Plugin liest Broadcasts in `OnFlightPlanControllerAssignedDataUpdate` (Scratchpad). GRP-eigene States (ONFREQ, DE-ICE, LINEUP) merkt es sich pro Callsign, weil ES sie nicht kennt; jeder andere State beendet sie, außer als Echo innerhalb von 3 s (GRP setzt bei DE-ICE zusätzlich TAXI). `groundState` im Snapshot = GRP-State, sonst `GetGroundState()`. Neuer Befehl `setGroundState <Code>` schreibt den Broadcast.
  - UI: Spalte GND mit GRP-Texten (ON FREQ, DEICE, START UP, PUSH, TAXI, LINE UP). Clearance-Modal: Schalter „Start-up approved“ (U); bei an schreibt das Backend nach dem Clearance-Flag `ST-UP`. Nur angeboten, solange der Flug noch nicht weiter ist als ONFREQ/DE-ICE (PUSH/TAXI werden nie zurückgesetzt).
  - Vorgabe des Schalters (`startupDefault` in `backend/src/state/flight.ts`): **Platzhalter**, nur TSAT: kein TSAT → approved, TSAT ≤ 5 min entfernt oder vorbei → approved, sonst hold. Weitere Faktoren (Stand, De-Icing, Verkehr, CTOT …) noch festzulegen.
  - In ES zu prüfen: kommen GRP-Broadcasts im Callback an (auch eigene und fremde)? Setzt `ST-UP` per Scratchpad den ES-State, und zeigt GRP ihn? Bleibt der Scratchpad-Text erhalten?
- DCL über Hoppie (2026-10-25, Plugin 0.10 compile-geprüft, in ES/Hoppie noch nicht getestet). TopSky lässt DCL von außen weder lesen noch senden (Developer Guide Kap. 5: nur Squawk 667), daher eigener Hoppie-Client; ersetzt TopSkys DCL auf der Delivery-Position.
  - Plugin = nur Transport, Logon-Code bleibt lokal: `.delivery hoppie <code>` (ES-Settings, „save settings“), `.delivery dcl on|off`, `.delivery dcl station <ICAO>` (Default EDDF). Eigener Worker-Thread: Poll alle 45–75 s, nach einem Senden einmal nach 20 s, Timeout 15 s; pollt nur, wenn das Plugin schreiben darf (Poll verbraucht Nachrichten). Schickt Poll-Antworten roh als `hoppie`, sendet `hoppieSend` (telex/cpdlc). Snapshot hat `frequency` (Primärfrequenz) und `datalink` (Station, an/aus, Status).
  - Backend (`backend/src/state/dcl.ts` + `AirportStateService`): Anfrage klassisch (`REQUEST PREDEP CLEARANCE …`) → CPDLC-Antworten, WILCO/UNABLE über MRN; ARINC 623 (`RCD …`) oder klassisch mit `@@@` → Telex, Readback `CDA`. Automatisch FSM „RCD RECEIVED“ bzw. „FLIGHT PLAN NOT HELD“. Text aus der EDGG-TopSky-Vorlage für EDDF (`DCL_TEMPLATES`), Header `CLD hhmm yymmdd EDDF PDC nnn CALLSIGN`. Nach WILCO/CDA: FSM „CLEARANCE CONFIRMED“, Clearance-Flag, ggf. ST-UP. Timeouts wie TopSky: Anfrage 10 min, Readback 5 min → „REVERT TO VOICE“.
  - UI: Spalte DCL (RCD/SENT/DONE/FAIL/R/T/T/O, • = Remarks), Kopfleiste „DCL EDDF“ + Status. Clearance-Modal bei RCD: Anfrage (ATIS, Stand, Remarks), Textvorschau, ⏎ = Send DCL, V = Voice (R/T). Flag erst nach WILCO.
  - Fake-Plugin simuliert drei Piloten (klassisch WILCO, ARINC CDA, UAL961 UNABLE). Im Browser geprüft.
  - Nicht drin: CPDLC-DCL (US, „REQUEST CLEARANCE“), PDC-Typ, Hervorhebung mit `@`, Remarks-Eingabe für den Lotsen, QNH. Entladen des Plugins kann bis 15 s dauern, wenn gerade ein Hoppie-Request läuft.
  - In ES/Hoppie zu prüfen: Verbindung (Status „online“), echte Pilot-Clients (Telex vs. CPDLC, Format der WILCO-Antwort), keine Doppel-Station mit TopSky („callsign already in use“).
- Hoppie-Test mit Dummy-Pilot: `backend/scripts/hoppie-pilot.js` spielt einen Piloten über das echte Hoppie (eigener Logon-Code per `HOPPIE_LOGON`, Station `DLVT` statt EDDF, damit ein echter EDDF-Delivery online keine Nachrichten verliert). Schickt die DCL-Anfrage (klassisch oder ARINC), beantwortet die CLD mit WILCO/UNABLE bzw. CDA. Gegen einen lokalen Mock geprüft, gegen echtes Hoppie noch nicht.
- Auth + Config-Verwaltung (2026-10-25, Plugin 0.12 compile-geprüft, in ES noch nicht getestet):
  - Browser-Login über VATSIM Connect (`/auth/login` → `/auth/callback`), Session als HMAC-signiertes Cookie (12 h, `SESSION_SECRET`). `/ui` ohne Session → Close 4401, UI zeigt „Login with VATSIM“.
  - Plugin-Token statt Shared Secret: Nutzer erzeugt ihn in der UI (Schlüssel-Symbol oben rechts), gibt einmal `.delivery token <token>` in ES ein (ES-Settings). Gespeichert nur als SHA-256-Hash in `DATA_DIR/tokens.json`; neuer Token ersetzt den alten. Plugin schickt ihn als `Authorization: Bearer`, falscher Token → 4401 (Plugin verbindet dann nicht mehr neu, bis ein neuer Token kommt).
  - Owner = CID des verbundenen Plugins. Nur die Browser-Session mit dieser CID darf schreiben (auch Settings), alle anderen sehen READ-ONLY. Ein Plugin einer anderen CID wird mit 4409 abgewiesen, solange der Owner schreiben darf; neue Verbindung derselben CID löst die alte ab (alte wird geschlossen).
  - VATSIM-Feed-Check (`data.vatsim.net/v3`, alle 30 s): der Owner muss mit genau dem ES-Callsign (Plugin 0.12 schickt `callsign` im hello, erneut bei Änderung) als Controller online sein, sonst read-only. Feed älter als 5 min → durchlassen (shortcut). Sweatbox/Scenario: `VATSIM_FEED_CHECK=off`.
  - Plugin 0.12: `.delivery server <ws(s)://host[:port]>` (Default `ws://localhost:8080`, WSS möglich).
  - Configs versioniert unter `DATA_DIR/configs/<ICAO>/<YYYYMMDDTHHmmZ>.json` (`{wef, updatedBy, updatedAt, comment, config}`), Kopie in `history/` vor jedem Überschreiben/Löschen. Erster Start importiert `docs/eddf.json` mit WEF 2000-01-01. Aktiv = größtes WEF ≤ jetzt, Prüfung alle 30 s; beim Wechsel rechnen Vorschläge/Auto-SID neu, Overrides für nicht mehr vorhandene Areas/Rules fallen weg.
  - Admin (`ADMIN_CIDS`, kommagetrennt): `/admin` im Frontend – Versionen je Airport (active/AIRAC), JSON-Editor, Validate (Fehler mit Pfad), Save, „New version from this“ mit AIRAC-Buttons (nächste 6 Zyklen), Delete (nicht die aktive). API `/api/admin/configs`.
  - Env: `VATSIM_CLIENT_ID`, `VATSIM_CLIENT_SECRET`, `VATSIM_REDIRECT_URI` (z.B. `http://localhost:5173/auth/callback` im Dev über den Vite-Proxy), `VATSIM_AUTH_URL` (Default Prod, Sandbox `https://auth-dev.vatsim.net`), `APP_URL`, `SESSION_SECRET`, `ADMIN_CIDS`, `DATA_DIR` (Default `backend/data`), `VATSIM_FEED_CHECK`. Nur für Tests: `DEV_LOGIN=1` (`/auth/dev?cid=…`, Plugin-Token `dev-<cid>`; nie öffentlich).
  - Fake-Plugin: `TOKEN=…` (Default `dev-1000001`), `CALLSIGN=…`.
  - Nicht drin: Formular-Editor pro SID, Diff, Draft gegen Live-Flüge testen, WEF einer Version verschieben (= neue speichern + alte löschen).
- Lokal: `backend/.env` (Vorlage `backend/.env.example`), Start mit `npm --prefix backend run start:local` (Node 20.6 lädt `--env-file` nur mit relativem Pfad).
- Docker (2026-10-25): `Dockerfile` im Repo-Root baut Frontend + Backend in ein Image (node:20-alpine). Das Backend liefert mit `STATIC_DIR` den Frontend-Build aus (unbekannte GET-Pfade → `index.html`, außer `/auth /api /ui /plugin`). Daten unter `/data` (Volume). Workflow `.github/workflows/docker.yml`: Backend-Tests, Build, Push nach `ghcr.io/frenkii/delivery` bei Push auf `main` (`latest`, `main`, `sha-…`) und Tags `v*`; bei PRs nur Build. Image noch nicht gebaut (lokal kein Docker), Auslieferung ohne Docker gegen den Frontend-Build geprüft.
- vSID-Configs aus ES (2026-10-25, Plugin 0.13 compile-geprüft, in ES noch nicht getestet). Das Bestandsplugin ist vSID (github.com/Gameagle/vSID); das EDGG-Paket bringt Configs für 29 Airports in `Plugins\vSID\vSID Airportconfig`.
  - Plugin 0.13 sucht den Ordner: `.delivery vsid <Ordner>` (ES-Settings), sonst `..\vSID` neben dem Delivery-Ordner (dort oder in einem Unterordner `vSidConfig.json` → `airportConfigs`), sonst eine geladene `vSID.dll`. Schickt nach `hello` alle `*.json` plus `ICAO_Aircraft.json` (MTOW) und `RNAV_List.json` als `vsid`; `.delivery vsid` schickt neu, `.delivery vsid auto` sucht wieder selbst. Pro Flug zusätzlich `pbn` aus den Remarks.
  - Backend: Die vSID-Config des Owners gilt live für seinen Airport, solange sein Plugin verbunden ist; nichts wird gespeichert. Lädt sie nicht oder fehlt sie, gilt die Server-Version, die UI zeigt „CFG server !“ mit Grund. Kopfleiste: „CFG vSID“ / „CFG server“, Tooltip mit Pfad bzw. Version.
  - Schema/Engine an vSID angeglichen (Quelle: `configparser.cpp`, `VSIDPlugin::processSid`, `fplnManager.cpp`), alle 29 Paket-Airports laden (`backend/scripts/check-vsid-configs.ts`):
    - Vier Ebenen (sids → Wegpunkt → Designator → ID), Bedingungen auf jeder Ebene. Neu: `wpt` (Erkennungs-Wegpunkt, `XXX` = jede Route), feste Nummern (`NG81` = NG8 + 1 ohne Buchstabe), `climbvia`/`initial` auf jeder Ebene, `mtow` (kg, aus `ICAO_Aircraft.json`; unbekannter Typ passt nicht), `actDepRwy`.
    - SID-Erkennung über Wegpunkt: Wegpunkt der ES-SID, falls in der Route, sonst erster Routenpunkt, der Wegpunkt einer SID ist.
    - **Geändert gegenüber bisher:** gleiche Prio → die spätere Variante gewinnt; `prio` fehlt = 99 = nie automatisch, nur Auswahl (z.B. FKS: Non-RNAV bekommt keine automatische SID, wie vSID „EQUIP“); passende `prio 0` = keine automatische SID. Route allow/deny: Wegpunkte müssen direkt aufeinander folgen (DCT ignoriert), `...` erlaubt Lücken. `arrAsDep` wirkt über Areas (Flugzeug in aktiver Area mit arrAsDep, bzw. bei aktiver Custom Rule), auf SID-Ebene ignoriert wie in vSID. Zeit-SIDs nur bei `timeMode`. RNAV wie vSID: Typ auf RNAV-Liste, sonst A/B/G/R/I in 10a oder PBN; NON-RNAV braucht bekanntes Equipment ohne G/R/I und ohne PBN. `pilotfiled` vergleicht mit ES' SID-Feld.
    - Bewusst anders als vSID: ein nicht passender deny-Eintrag beendet die Prüfung weiterer deny-Einträge nicht; ein Routen-Eintrag passt nur, wenn alle Wegpunkte gefunden werden. Bedingungen gelten für alle Kinder einer Ebene, nicht nur die in der Datei folgenden (keine EDGG-Config nutzt die Reihenfolge).
  - Gegen Fake-Plugin mit dem echten EDGG-Ordner geprüft (`VSID_DIR`, `VSID_AIRCRAFT`): alle 17 IFR-Szenario-Flüge bekommen eine SID.
- Liste dreigeteilt (2026-10-25): oben „Cleared, awaiting start-up“ (Clearance-Flag gesetzt, Ground State leer/ONFREQ/DE-ICE), dann „Clearance“ (offen), unten einklappbar „Cleared“ (mit Start-up oder weiter: ST-UP, PUSH, TAXI …). Jede Gruppe nach TOBT/EOBT. Die Kopfzeilen der oberen zwei erscheinen nur, wenn die obere Gruppe nicht leer ist. Start-up nachträglich: ⏎ (auf der Zeile, kein Feld gewählt), Taste U oder Button „Start-up“; Revoke dort mit C → UI-Befehl `startup` → Backend schreibt `ST-UP` (nur geclearte Flüge vor dem Start-up).
- Apron-Frequenz je Flug (2026-10-25, Plugin 0.14 compile-geprüft, in ES noch nicht getestet):
  - Plugin 0.14 schickt nach `hello` die Stands des Airports aus GRPs `GRpluginStands.txt` (`STAND:`-Zeilen plus `COORD:`-Zeilen der Polygon-Stands). Suche: `.delivery grp <Datei>` (ES-Settings), sonst neben einer geladenen `GRplugin.dll`, sonst erstes Profil in `..\GRP\` neben dem Delivery-Ordner. `.delivery grp` schickt neu, `.delivery grp auto` sucht wieder.
  - Backend: Stand = Polygon, in dem das Flugzeug steht, sonst nächster Punkt-Stand innerhalb seines Radius (Meter). EDDF: 263 Stands, davon 76 Polygone, alle erkannt. Ohne Position (vorab gefiled) kein Stand.
  - Apron-Config pro Airport, getrennt von der SID-Config: `DATA_DIR/apron/<ICAO>.json`, Admin-Seite „Apron frequencies“ (JSON, Validate, Save, Kopie in `apron/history/`). Format `{ "rules": [ { "name", "frequency": "121.855", "stands": "A*,B1-B20,V107" } ] }`, erste passende Regel gewinnt. Kein Online-Fallback, DCL unverändert (Entscheidung 2026-10-25).
  - UI: Spalte „Apron“ mit Frequenz (Tooltip: Name, Stand), dazu im Clearance-Modal das Feld „Next: <Apron-Name>“ mit der Frequenz; ohne Regel der Stand-Name, ohne Stand „–“. Kopfleiste „Stands !“, wenn das Plugin keine Stands gefunden hat.
  - Fake-Plugin: `GRP_STANDS=<Datei>` schickt die Stands und parkt die Szenario-Flüge darauf.
  - Noch offen: echte EDDF-Apron-Zuordnung (Stands → Frequenzen) eintragen.
- UTC-Uhr in der Kopfleiste (sekündlich). TSAT im Start-up-Fenster (−5…+5 min) als grüner Kasten, in den letzten 2 Minuten des Fensters pulsierend (nicht bei „reduzierte Bewegung“); gilt auch für geclearte Flüge ohne Start-up (2026-10-26). Ebenso bleiben dort TOBT (überfällig orange), ASRT (blau) und CTOT (magenta) farbig; erst ab Start-up neutral.
- CDM-Menü (2026-10-26, Plugin 0.15 compile-geprüft, in ES noch nicht getestet): Taste M öffnet alle Tag-Funktionen des CDM-Plugins (Popup wie die SID-Auswahl, Tippen filtert, ⏎ führt aus; Funktionen mit Zeit fragen HHMM ab, vorbelegt mit dem aktuellen Wert, Esc zurück). Neu: ASRT an/aus (107; im CDM-Code identisch mit „Ready Start-up“ 106), Ready EOBT 163, EOBT setzen 101, EOBT→TOBT 117, TSAT als TSAC 103 / TSAC setzen 105 / entfernen 156, De-Icing keins 142 / Stand 143 / Remote 1–5 146–150 (Namen kommen aus der CDM-Config, hier nur „Remote n“), CTOT entfernen 109, CDM-Netz aus/an 135/136, manueller CTOT setzen 131 / entfernen 124, Event-Slot als TOBT 157 / als CTOT 129, CTOT als CTOC 158 / CTOC setzen 162 / entfernen 159, CDT setzen 132. Wertfunktionen rufen direkt den Empfänger des CDM-Eingabefelds mit dem Wert als ItemString auf. UI-Feld `tobt` heißt jetzt `time`. Direkttasten T/B/E/N bleiben. Nicht drin: Options-Menüs, Master-Airport, Filter, FM-Text, VDGS-PM, REA-Message-Toggle.
- Airport-Erkennung (2026-10-26, Plugin 0.16 compile-geprüft, in ES noch nicht getestet): `HOME_AIRPORT` ist weg. Das Plugin bestimmt den Airport: `.delivery airport <ICAO>` (ES-Settings, `auto` = wieder erkennen), sonst Callsign-Präfix, wenn es ein Airport im Sektorfile ist (EDDK_DEL → EDDK, EDGG_CTR nicht), sonst erster Airport mit aktiver Abflugbahn im Runway-Dialog, sonst der bisherige. Prüft jede Sekunde; bei Wechsel neues `hello` plus vSID-Configs, Stands und Sektorfile-SIDs für den neuen Airport, Hoppie-Station folgt (falls nicht fest gesetzt). Verbindet erst, wenn ein Airport bekannt ist.
  - Backend: Wechselt dieselbe Verbindung den Airport, wird der alte freigegeben. `/ui` ohne `?airport=` folgt dem Airport des eigenen Plugins (gleiche CID), auch beim Wechsel; ohne Plugin Nachricht `noAirport` mit Grund. Mit `?airport=` fest wie bisher.
  - Fehler behoben: Ein Airport ganz ohne Config (keine Server-Version, keine vSID-Config) ließ das Backend abstürzen (ungefangene Exception in der Regel-Engine). Jetzt: kein Auto-SID ohne Config, UI zeigt „no config for …“, Plugin-Nachrichten werden einzeln abgefangen.
  - Frontend: ohne `?airport=` Airport des eigenen Plugins, Fenstertitel „Delivery <ICAO>“, ohne Plugin ein Hinweis statt der Liste.
  - Einschränkung: ein Airport pro Plugin-Verbindung.
- Datenpflege im Admin (2026-10-26):
  - Airport-Liste = alle Airports mit Server-SID-Versionen, Apron-Config oder gerade live gesendeter vSID-Config; Status je Airport („server config“ / „live vSID only“ / „no SID config“).
  - „Add airport“ (ICAO) → „New SID config“ (minimale gültige Vorlage, oder ganze vSID-Datei einfügen; `{ "EDDK": {…} }` wird beim Speichern ausgepackt) und „Apron frequencies“.
  - „Take over live vSID config“: übernimmt die vSID-Config, die ein verbundenes Plugin gerade schickt, in den Editor (API `GET /api/admin/configs/live/:icao`); WEF-Vorschlag: jetzt bei Airports ohne Version, sonst nächster AIRAC.
  - Vorrang bleibt: live vSID des Owners > aktive Server-Version. Server-Versionen sind die Basis für alle ohne vSID-Ordner und für Read-only-Zuschauer ohne Plugin.
  - Nicht drin: Airport löschen, Kopieren aus anderem Airport (geht per Einfügen), Diff.
- Plugin-Doku im Frontend: Button „Plugin“ in der Kopfleiste → Setup-Schritte und alle `.delivery`-Befehle (Liste in `frontend/src/components/plugin-dialog.tsx`, mit dem Plugin synchron halten).
- Abflug-Filter wie ES' Departure List (2026-10-27, Plugin 0.17 compile-geprüft, in ES noch nicht getestet). Live-Test: gelandete und veraltete Flüge (aus ES' Statistikdaten, weit außer Reichweite) standen in der Liste, weil „ohne Radar-Target = gefiled, drin lassen“ galt. Jetzt (`GoneReason`) nur Flüge mit Radar-Target, nicht DEPA, < 50 kt und ≤ 5 NM vom Origin. Keine Prefiles mehr (Entscheidung: nicht gebraucht, Clearance erst mit verbundenem Piloten). Ein Zwischenstand mit gemerkten Abflügen, FP-State und „simuliert“ ist wieder raus. `.delivery gnd` zeigt pro Flug Ground State, GS, Abstand und warum (nicht) in der Liste.
- GND, RMK, Stand (2026-11-01, Plugin 0.18 compile-geprüft, in ES noch nicht getestet): Apron-Spalte zeigt Frequenz und Stand. GND-Feld (Taste G, ⏎ oder Klick) öffnet ein Menü mit allen Ground States inkl. „No state“ (NSTS), gesendet als GRP-Broadcast wie bisher. Neue Spalte RMK = ES-Scratchpad; das ist TopSkys OP-TEXT2 (Tag Item List_OP2, laut TopSky-Doku derselbe Text, den der Listen-Filter als „scratchpad (OP-TEXT2)“ durchsucht). Plugin schickt `scratchpad` im Snapshot, neuer Befehl `setScratchpad`. Bearbeiten mit P/⏎, leer löscht; nur ASCII (ES speichert ANSI). Gegen Fake-Plugin im Browser geprüft. Offen in ES: zeigt TopSky den gesetzten Text in List_OP2, überlebt er einen GRP-Broadcast (Plugin setzt danach den alten Text zurück).
- Plugin-Versionsprüfung (2026-11-01, nur Backend/Frontend): `PLUGIN_VERSION` in `backend/src/gateway/protocol.ts` muss gleich `VERSION` in `DeliveryPlugin.cpp` sein (Test prüft das, bei jedem Plugin-Bump beide ändern). Meldet das Plugin im hello eine andere Version, schreibt das Backend nichts nach ES (wie READ-ONLY, Grund „plugin X does not match this server, install plugin Y“); oben erscheint rot „UPDATE PLUGIN X → Y“. Unten links steht die Version (`v0.18`, bei Abweichung rot mit der Plugin-Version). Fake-Plugin meldet die Version aus der .cpp, `VERSION=…` überschreibt.
- Nächstes: VATSIM-Connect-Client registrieren, Plugin 0.12 bauen und mit echtem ES testen (Token, Callsign, Feed-Check live/Observer); danach Plugin 0.10 + UI mit echtem ES testen (prüfen: kommen CCAMS-Codes, setzt Funktion 27 das Flag wirklich zurück, zeigt der Observer-Login READ-ONLY); danach Schritt 4 (Auth, Deployment, Backend liefert das UI-Build aus).
- Erledigt: Plugin in ES testen (prüfen: kommen SIDs aus dem Sektorfile an, stimmen aktive Runways, Position, Equipment). Danach Schritt 3 (React/shadcn-UI).
- Vorlage: `docs/eddf.json` (Config des Bestandsplugins), `docs/EuroScopePlugIn.h`, `EuroScopePlugInDll.lib`, `EuroScopePlugInDevelopment.doc`.

## Regel-Semantik (geklärt 2026-10-24)
- `prio`: niedrigere Zahl gewinnt (1 = Spezialfall mit area/customRule, 20 = Standard, 99 = Fallback wie ANEKI X/Y).
- `arrAsDep: true`: Variante passt auch, wenn ihre Runway in ES nur als Arrival aktiv ist (z.B. Süd-Vorfeld startet von 25L/07R, obwohl die Bahn als Landebahn läuft). Ohne Flag zählt nur, ob die Runway als Departure aktiv ist.
- `area`: passt, wenn das Flugzeug im Polygon steht (Position aus ES) UND die Area in den Airport-Settings `active` ist.
- `timeMode: true`: `timeFrom`/`timeTo` werden in Ortszeit (`timezone`) geprüft, Spanne darf über Mitternacht gehen (22→7).
- `lvp: 0`: Variante gilt nur, wenn LVP aus ist. LVP wird ein Schalter in den Airport-Settings.
- `appSI`/`autoHandoff`: Approach-Sektoren fürs Handoff, für die SID-Auswahl irrelevant → nicht in v1.
- Feldformate: `wtc: "HJ"` = H oder J, `engineCount: 34` = 3 oder 4, `acftType: {B752:false}` = Typ ausgeschlossen.
- Mehrere Treffer: beste Variante wird vorbelegt. Die UI erlaubt trotzdem jede SID des Airports (alle SIDs/Varianten wählbar, passende oben/markiert).

## Engine-Semantik (mit dir durchgegangen 2026-10-24)
- SID-Basis = erster Routenpunkt, der eine konfigurierte SID ist (auch `MARUN7F/25C` wird erkannt). Die Config kennt nur Basis + Buchstabe; die Ziffer kommt aus den Sektorfile-SIDs, die das Plugin schickt (`knownSids`), sonst Anzeige `MARUN?F`.
- `equip`: SIDs ohne equip-Regel brauchen RNAV. Non-RNAV-Flieger bekommen eine FKS-SID (`{"NON-RNAV": true}`) vorgeschlagen; die passenden RNAV-SIDs bleiben als Option in der Liste (`equipOk: false`, hinter allen passenden), werden aber nie vorgeschlagen.
- `dest`/`acftType`: `false` schließt aus; sobald ein Eintrag `true` ist, wird die Map zur Allow-Liste.
- `route.allow`/`deny`: ein Eintrag wie `NOGRA,VEMUT` trifft, wenn alle Punkte in dieser Reihenfolge in der Route vorkommen.
- `wtc: "HJ"`, `engineCount: 34`, `engineType: "PT"`: Zeichen-Enthaltensein.
- `actArrRwy.allow.any`: mindestens eine der Bahnen ist als Arrival aktiv (`all`/`deny` analog).
- `pilotfiled`: gefilte SID (Feld oder `SID/RWY`-Token in der Route) hat gleiche Basis und gleichen Buchstaben. Sonst spielt die gefilte SID keine Rolle.
- Varianten ohne `prio` → 100. Gleiche prio → Reihenfolge in der Config.
- Initial: Variante > Buchstabe > SID > `maxInitialClimb`.
- Abweichungen zu ES im Scenario (gewollt laut Config): BOX412 (B77F, heavy twin) bekommt OBOKA?G statt OBOKA4M; DLH6LY → EDDN bekommt keine CINDY (`dest EDDN false`); DLH760 via Z650 keine SULUS (`route.deny`).

## Offene Punkte aus der UI
- CDM (Plugin von Roger Puig, rpuig2001/CDM): Daten kommen aus Flight-Strip-Annotation 0 (`ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy`). Plugin 0.6 schickt sie als `cdm`, Backend parst (`parseCdm`, HHMM), UI zeigt TOBT/TSAT-Spalten (TSAT grün im Fenster ±5 min, rot überfällig), CTOT und ASRT als Hinweis, sortiert nach TSAT → TOBT → EOBT. CTOT vom vIFF-Server steht nicht in der Annotation (nur manueller CTOT/CTOC); bei Bedarf über die vIFF-API `/ifps/depAirport` (braucht API-Key). Annotation-Format ist nicht offiziell – bei CDM-Updates prüfen. Plugin 0.6 kompiliert, in ES noch nicht getestet.
- Vite-HMR hat auf G: Änderungen nicht immer erkannt (Seite neu laden bzw. Dev-Server neu starten). Falls störend: `server.watch.usePolling`.

## Offene Punkte aus dem Gateway
- Aktive Runways kommen aus ES (Runway-Dialog), nicht aus der UI. Soll die UI sie überschreiben können?
- Nach einer Zuweisung steht `SID/RWY` in der Route; die Engine liest das wie eine gefilte SID (relevant nur für `pilotfiled`-Varianten).
- Squawk wird nicht automatisch vergeben (nur manuell über die UI). Automatik (z.B. Code-Bereiche je Ziel) wäre eigenes Thema.
- Mehrere Lotsen/Plugins pro Airport: zurzeit gewinnt die letzte Plugin-Verbindung. Kommt mit Auth/Pairing (Schritt 4).

## Noch offen
- Gleichstand bei gleicher `prio` → Annahme: Reihenfolge in der Config.
