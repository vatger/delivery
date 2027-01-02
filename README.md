# vDEL

A departure list in the browser for VATSIM clearance delivery. For every flight plan it suggests SID, initial climb
and squawk, based on the airport's vSID rules, and writes them into EuroScope with one click. Clearance, start-up,
datalink clearances (DCL via Hoppie) and CDM work from the same list, with mouse or keyboard.

Built for EDDF first, but nothing in it is tied to one airport: any airport with a vSID config works.

![The flight list: cleared flights awaiting start-up, open clearances, the detail panel of the selected flight](frontend/src/manual/img/flight-list.png)

The full manual, for controllers and admins, is at `/docs` on every running instance (no login needed). Its source
is in [`frontend/src/manual/`](frontend/src/manual/).

## What it does

- **SID, climb and squawk on their own.** The rule engine reads the vSID config (runway, route, destination, aircraft
  type, equipment, areas, LVP) and writes the best SID, runway and initial climb into EuroScope for every open IFR
  flight. New flights get a squawk from CCAMS or TopSky. Flights no rule matches are marked **no SID**; the SID
  picker shows the likely ones first.
- **Clearance in two keys.** Select a flight, <kbd>C</kbd>, <kbd>Enter</kbd>: the dialog lists everything that goes
  into the clearance and warns about a missing squawk or a SID that does not fit the equipment.
- **Start-up**, also through the vIFF VDGS (silent start-up requests).
- **DCL** over Hoppie, with PDC texts maintained on the admin page.
- **CDM**: TOBT, TSAT, ASRT, CTOT and every CDM plugin function, routed to the CDM master's EuroScope.
- **vSID requests** (clearance, start-up, pushback, taxi, runway) in both directions, with queue position.
- **Apron frequencies** from the Ground Radar plugin stand, with fallbacks when an apron is not staffed.
- **Only the airport's controllers act**: its own stations, plus approach and centre of the same country; everybody else, and observers, see the same list read-only.
- **Audit log** of everything done in the UI, sent to EuroScope or exchanged by DCL.

| Clearance dialog | SID picker |
|---|---|
| ![Clearance dialog](frontend/src/manual/img/clearance-dialog.png) | ![SID picker](frontend/src/manual/img/sid-picker.png) |
| **DCL request** | **CDM menu** |
| ![Clearance dialog with a DCL request](frontend/src/manual/img/dcl-dialog.png) | ![CDM menu](frontend/src/manual/img/cdm-menu.png) |

## How it fits together

```
EuroScope + plugin/ (C++ DLL)  <-WebSocket->  backend/ (NestJS)  <-WebSocket->  browser (frontend/, React)
```

- **Plugin** (`plugin/`): a small EuroScope DLL. It only transports: every 5 s it sends flights, runways, CDM data,
  stands and the vSID configs, and it runs the commands the backend sends (set route/SID, squawk, cleared altitude,
  clearance flag, ground state, CDM functions) plus the Hoppie DCL client. It decides nothing.
- **Backend** (`backend/`): all the logic. Rule engine, per-airport state, DCL, CDM feed, login (VATGER OAuth or
  VATSIM Connect), plugin tokens, admin configs. Data lives in one SQLite file (`delivery.db`).
- **Frontend** (`frontend/`): the flight list, the admin page and the manual. In production the backend serves it.

## For controllers: getting started

You need access to a running vDEL instance and EuroScope with your sector package.

1. Download `vDEL.dll` from the [latest release](https://github.com/vatger/delivery/releases/latest) and put it into a folder `vDEL` next to the vSID and GRP folders of your sector package
   (`Plugins\vDEL`), so vSID configs and GRP stands are found on their own.
2. Load it in EuroScope (OTHER SET → Plug-ins) **before** opening the ground radar ASR and **before** vSID, and allow
   it to draw on the *Ground Radar display*. Clearance flag, squawks and CDM functions need that.
3. Log in on the vDEL page, click the key icon in the top bar, create a token and type the shown
   `.vdel connect …` command into the EuroScope command line. Save the EuroScope settings so it stays.
4. The top bar shows EuroScope connected, and the departures of your airport appear.

![Plugin token dialog](frontend/src/manual/img/token-dialog.png)

Optional, but used when present: **vSID** (SID rules, requests), **Ground Radar plugin** (ground states, stands),
**CDM plugin** (2.29.1–2.32.x), **CCAMS or TopSky** (squawks), **Hoppie** logon code (DCL), **TopSkyCPDLC.txt**
(fallback PDC text). Details, all `.vdel` commands, shortcuts and troubleshooting: `/docs` → Setup.

![Top bar: airport, connection state, runways, departures per runway and the switches](frontend/src/manual/img/top-bar.png)

## For admins

Admins open `/admin` (gear in the top bar). There they maintain, per airport:

- **SID versions** in vSID format, each valid from a WEF date, so the next AIRAC can be prepared ahead. While the
  working controller's plugin sends a live vSID config, that one applies instead.
- **Apron rules**: GRP stands → apron frequency, optionally per runway direction and with fallbacks.
- **PDC texts** for DCL, with placeholders and a live preview.
- **Admins** and the **log**.

There is no built-in airport config: configs come live from the controller's vSID folder or from versions saved here.

![SID versions on the admin page](frontend/src/manual/img/admin-sid.png)

## Running a server

The Docker image `ghcr.io/vatger/delivery` contains backend and frontend (`:latest` = released, `:dev` = testing).
Start from [`docker-compose.yml`](docker-compose.yml):

```bash
docker compose up -d
```

Settings (all as environment variables, see `docker-compose.yml` and [`backend/.env.example`](backend/.env.example)):

| Variable | Meaning |
|---|---|
| `SESSION_SECRET` | Long random string (`openssl rand -hex 32`); without it every restart logs everyone out. Under 16 characters is refused. |
| `ADMIN_CIDS` | CIDs of the first admins; only used while the admin list is empty, then edit on `/admin`. |
| `AUTH_PROVIDER` | `vatger` (default) or `vatsim`; `AUTH_DEV=1` uses auth-dev.vatsim.net. |
| `CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URI` | OAuth client registered at the login provider (`…/auth/callback`). |
| `VATSIM_FEED_CHECK` | `on` in production; `off` for sweatbox, otherwise everything stays read-only. |
| `LOG_RETENTION_DAYS` | Days the audit log is kept (default 30). |
| `DATA_DIR` | Folder of `delivery.db`; keep it on a volume (`/data` in the image). |

`LOCAL_CID` and `DEV_LOGIN` are for local development only; production refuses them.

## Development

Requirements: Node 24. For the plugin: MSVC 2019 Build Tools and the EuroScope SDK (not part of this repository).

```bash
cp backend/.env.example backend/.env      # set LOCAL_CID to log in without OAuth
npm --prefix backend ci && npm --prefix frontend ci
npm --prefix backend run start:local      # backend on 8080
npm --prefix frontend run dev             # frontend on 5173, proxies to the backend
```

| What | Command |
|---|---|
| Tests | `npm --prefix backend test`, `npm --prefix frontend test` |
| Lint / format | `npm --prefix backend run lint`, `npm --prefix frontend run lint` (`run format` fixes) |
| Frontend typecheck + build | `npm --prefix frontend run build` |
| Backend + fake EuroScope plugin | `npm --prefix backend run test-env -- 8090` |
| Plugin compile check | `.\plugin\build.ps1` |

The fake plugin (`backend/scripts/fake-plugin.js`) plays EuroScope with scenario flights, so most of the app can be
tested without a simulator. Architecture, rule engine semantics and project rules are in [CLAUDE.md](CLAUDE.md).

**Contributing:** the backlog is in [GitHub Issues](https://github.com/vatger/delivery/issues). One branch per issue,
cut from `dev` (`feat/<issue>-<slug>`, `fix/<issue>-<slug>`), pull request against `dev`. `main` is the released
state.

## License

GPL-3.0-only. The rule engine (`backend/src/rules/engine.ts`) is a port of the GPL-3.0 vSID plugin.
