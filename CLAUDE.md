# Delivery

Browser departure list for VATSIM clearance delivery (EDDF first, airport-agnostic). The backend suggests SID,
initial climb and squawk per flight plan from vSID-style rules; one click writes them into EuroScope (ES).
License: GPL-3.0-only (`backend/src/rules/engine.ts` ports GPL-3.0 vSID).

```
EuroScope + plugin/ (C++ DLL)  <-WS /plugin->  backend/ (NestJS)  <-WS /ui->  frontend/ (React, Vite)
```

- `plugin/DeliveryPlugin.cpp` – transport only: sends snapshots (flights, runways, CDM, stands, vSID configs) every
  5 s, runs commands (`setRoute`, `setSquawk`, `setClearedAlt`, `setCleared`, `setGroundState`, `cdm`, …) and the
  Hoppie DCL client. It never decides anything; all logic lives in the backend.
- `backend/src/gateway/protocol.ts` – zod schemas for both sockets. The single source of truth for the wire format;
  `frontend/src/lib/protocol.ts` mirrors it by hand, so change both together.
- `backend/src/rules/` – rule engine (SID choice, initial climb). `backend/src/config/` – airport/apron/DCL config
  schemas and versioned storage. `backend/src/db/` + `backend/prisma/schema.prisma`: SQLite via Prisma (`delivery.db` in
  DATA_DIR). `Db` keeps an in-memory copy so services stay synchronous and writes through in order; migrations are
  applied at start by the prisma CLI. After a schema change: `npx prisma migrate dev --name <x>` (the generated client in
  `src/db/generated` is not committed; `npm test`/`build` regenerate it). `backend/src/state/` – per-airport state, auto SID/squawk, DCL, CDM feed.
  `backend/src/auth/` – VATGER OAuth, sessions, plugin tokens.
- `frontend/src/components/` – UI; `shortcuts.ts` lists every key binding, `frontend/src/lib/help.ts` every
  `.delivery` command (keep it in sync with the plugin), setup steps and the status legend.
- `frontend/src/manual/` – the public docs at `/docs` (MDX, no login). They import the lists above through
  `components/help-content.tsx`; update the pages when a feature changes.

- `frontend/src/tutorial/` – the guided tutorial at `/tutorial` (no login): the real `App` on a simulated airport
  (`frontend/src/lib/demo.ts`), cards and their "done" checks in `frontend/src/lib/tutorial.ts`. Update them when a
  workflow, a dialog text they look for or the UI protocol changes.

## Commands

| What | Command |
|---|---|
| Backend tests | `npm --prefix backend test` (jest, specs next to the code) |
| Frontend tests | `npm --prefix frontend test` (vitest, `src/**/*.spec.ts`, pure logic in `src/lib` only) |
| Lint/format | `npm --prefix backend run lint`, `npm --prefix frontend run lint` (`run format` fixes) |
| Frontend typecheck + build | `npm --prefix frontend run build` |
| Test environment | `npm --prefix backend run test-env [-- <port>]` (see below) |
| Plugin compile check | `.\plugin\build.ps1` (see "Plugin" below) |

CI (`.github/workflows/docker.yml`) runs lint + tests of both packages and the frontend build, then builds the
Docker image. A PostToolUse hook runs Biome on every edited file in `backend/` and `frontend/`.

## Hard rules

- **Never touch port 8080 / 5173.** That is the user's own backend and frontend, often attached to live EuroScope.
  Test on backend 8090 + frontend 5174 (`.claude/launch.json` → `frontend-test`), or 8091/5175 (`frontend-cdm`).
  Never build into `backend/dist`; use `backend/dist-test`.
- **Plugin DLL is locked while ES has it loaded.** Compile-check into `%TEMP%\delivery-plugin-check`; build the real
  DLL in `plugin/build` only after the user says the plugin is unloaded.
- **Plugin version bump:** `VERSION` in `plugin/DeliveryPlugin.cpp` and `PLUGIN_VERSION` in
  `backend/src/gateway/protocol.ts` must match (a test checks it). A mismatched plugin is treated as read-only.
- **UI text is English.** Conversation with the user is German.
- **Never commit** `docs/` (EuroScope SDK, not redistributable), `devserver/`, `PLAN.md`, `FINDINGS.md`,
  `OBSERVATIONS.md`, `backend/.env`, `backend/data/`. There is no seed airport config: configs come live from the
  controller's vSID folder or as versions saved on the admin page; `backend/fixtures/eddf.json` is test-only.
- `DEV_LOGIN` and `LOCAL_CID` are local-only switches; production must refuse them.
- Everything that comes from ES, VATSIM/vIFF feeds, Hoppie or pilots is untrusted input: validate at the gateway.

## Testing against a fake EuroScope

```bash
cd backend && node scripts/test-env.js 8090   # run in the background; --no-build skips the dist-test build
```

`backend/scripts/test-env.js` builds `backend/dist-test`, starts the backend (`LOCAL_CID=1000001`, `DEV_LOGIN=1`,
feed check off, fresh `%TEMP%/delivery-app-test-<port>`) and the fake plugin, which prints every command it gets as
`[plugin] <cs> <action> <value> -> ok`. Killing it stops both. Then `preview_start` `frontend-test` (8090) or
`frontend-cdm` (8091). Fake-plugin switches are passed through the environment: read the header of
`backend/scripts/fake-plugin.js` for its scenario flights and switches (`READONLY=1`, `ONLINE=…`, `GRP_STANDS=…`,
`VERSION=…`).
`backend/scripts/hoppie-pilot.js` plays a DCL pilot over real Hoppie (station `DLVT`).
Full end-to-end regression: the `app-tester` agent (`.claude/agents/app-tester.md`), reports only.

Browser tool quirks: `type` inserts text without key events, and Tab, `/`, `?` are unreliable. The app listens on
`window`, so dispatch `new KeyboardEvent('keydown', {key, shiftKey, bubbles: true})` via `javascript_tool`.
Vite HMR on drive G: sometimes misses changes: reload the page or restart the dev server.

Things only real ES can show (ES setters, CCAMS/TopSky/CDM/GRP reactions, Hoppie network) cannot be verified here:
say so instead of claiming it works.

## Plugin

Win32 DLL, MSVC 2019 Build Tools with their bundled CMake. `.\plugin\build.ps1` compile-checks into
`%TEMP%\delivery-plugin-check` (safe while ES has the DLL loaded); `.\plugin\build.ps1 -Real` builds
`plugin/build/Release/DeliveryPlugin.dll` and is only allowed once the user says the plugin is unloaded. The SDK header
and lib live in the local-only `docs/`, so CI cannot build the plugin. ES API limits worth knowing: SID only via `SetRoute` (`SID/RWY` in front of the route); the
clearance flag, squawk via CCAMS/TopSky and CDM functions only via `StartTagFunction`, which needs a radar screen
(the plugin must be allowed to draw on the Ground Radar display and loaded before the ASR opens).

## Rule engine semantics (vSID-compatible)

- Lower `prio` wins; missing `prio` = 99 = never automatic, picker only; a matching `prio 0` = no automatic SID;
  equal prio → the later variant wins.
- SID detection by waypoint (`wpt`, `XXX` = any route): the ES SID's waypoint if in the route, else the first route
  point that is a SID waypoint. Numbers come from the sector file SIDs the plugin sends.
- Route allow/deny: waypoints must follow each other directly (DCT ignored), `...` allows gaps.
- `dest`/`acftType` maps: `false` excludes; once any entry is `true` the map is an allow list.
- `wtc: "HJ"`, `engineCount: 34`, `engineType: "PT"`: character containment.
- RNAV as vSID: type on the RNAV list, else A/B/G/R/I in item 10a or PBN; NON-RNAV needs known equipment without
  G/R/I and without PBN.
- `arrAsDep` works through areas/custom rules; `area` needs the aircraft inside the polygon and the area active.
- Initial climb: variant > letter > SID > `maxInitialClimb`.
- Deliberate differences from vSID are commented in `engine.ts`; keep them unless the user decides otherwise.

## Workflow

- **Backlog = GitHub Issues** of `vatger/delivery` (template `.github/ISSUE_TEMPLATE/observation.yml`: type, where,
  expected, prio must/should/nice). New items go straight into issues. `OBSERVATIONS.md` and `FINDINGS.md` (local)
  are history from before the switch: do not migrate them.
- **Branches:** `main` = released (every push publishes the image as `:latest` and `:main`), `dev` = integration and
  GitHub default branch (every push publishes `:dev` for testing before a release). One branch
  per issue, cut from `dev`: `feat/<issue>-<slug>`, `fix/<issue>-<slug>` or `chore/<slug>`. Never commit to `main`
  or `dev` directly. Open the PR against `dev` with `Closes #<issue>`, fill the PR template (what was tested, what
  still needs real ES) and leave merging to the user (squash). `dev` → `main` only when the user releases.
  Do not push or open a PR unless the user asks.
- `dev` is the default branch, so `Closes #<issue>` closes the issue when its PR is merged into `dev`.
- Before the PR: backend + frontend lint and tests, frontend build, plugin compile check if `plugin/` changed. CI must
  be green.
- Commit only when asked. Commit messages: short imperative English summary of the user-visible change.
- **No attribution:** no `Co-Authored-By: Claude …` trailer and no "Generated with Claude Code" line in commits or PRs.
