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
- Plugin 0.8 (gebaut, in ES noch nicht getestet): schickt nur noch Abflüge, die am Boden sind. Raus fliegen Ground State `DEPA`, Radar-Target mit GS ≥ 50 kt und Radar-Target mit `GetDistanceFromOrigin()` > 5 NM. Flüge ohne Radar-Target (vorab gefiled) bleiben drin. In ES zu prüfen: was `GetDistanceFromOrigin` bei Flugzeugen am Boden liefert (laut Header „full calculated distance from the origin airport“).
- CDM-Zeiten vom CDM-Server (2026-10-24): Live als Observer waren alle CDM-Felder leer, auch die zwei CTOTs (AUA214P, QTR2G). Grund: Das CDM-Plugin von Roger Puig (rpuig2001/CDM) führt TOBT/TSAT/TTOT/CTOT intern und synchronisiert sie mit seinem „VIFF system“-Server; in Annotation 0 landen nur einzelne lokal gesetzte Felder (ASRT, TSAC, manuelle CTOT …). Das Backend fragt jetzt denselben Server ab: `GET https://viffsys.up.railway.app/ifps/depAirport?airport=EDDF` (öffentlich, alle 20 s, `CDM_SERVER_URL` überschreibt, `off` schaltet ab). Server-Werte zuerst, Annotation-Werte gewinnen. Daten älter als 5 min werden verworfen. CTOT mit Regulation (Tooltip/Detailleiste). Gegen den Live-Server geprüft: beide CTOTs + TOBT/TSAT/TTOT/ASRT kommen an. Kein neues Plugin nötig.
- Nächstes: Plugin 0.8 + UI mit echtem ES testen (prüfen: kommen CCAMS-Codes, setzt Funktion 27 das Flag wirklich zurück, zeigt der Observer-Login READ-ONLY); danach Schritt 4 (Auth, Deployment, Backend liefert das UI-Build aus).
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
