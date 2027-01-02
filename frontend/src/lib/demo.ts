import { hhmm } from './cdm-pending';
import { minutesUntil } from './flight-status';
import type { Candidate, CmdResult, FlightView, StateMessage, UiRequest } from './protocol';

/**
 * Simulated airport for the tutorial: a few EDDF departures and what the backend and EuroScope would make of each
 * request. SID choices are recorded, not computed: there is no rule engine in the browser.
 */

// "SID/RWY prio initial" per departure fix, best first
const SIDS: Record<string, string[]> = {
  MARUN: ['MARUN9M/25C 11 7000', 'MARUN1S/18 22 4000', 'MARUN1G/25C 99 5000'],
  TOBAK: ['TOBAK9M/25C 11 7000', 'TOBAK1S/18 22 4000', 'TOBAK1G/25C 99 5000'],
  ANEKI: ['ANEKI3L/18 10 4000', 'ANEKI1F/25C 20 5000'],
  SOBRA: ['SOBRA3L/18 10 4000', 'SOBRA1F/25C 20 5000'],
  CINDY: ['CINDY8S/18 10 4000', 'CINDY1F/25C 20 5000'],
  SULUS: ['SULUS7S/18 20 4000', 'SULUS1F/25C 30 5000'],
};

function candidates(fix: string): Candidate[] {
  return (SIDS[fix] ?? []).map((line) => {
    const [, sid, rwy, prio, initial] = /^(\w+)\/(\w+) (\d+) (\d+)$/.exec(line)!;
    const designator = sid.slice(-1);
    return {
      sid,
      base: fix,
      designator,
      rwy,
      prio: Number(prio),
      initial: Number(initial),
      climbVia: true,
      sidHighlight: false,
      clmbHighlight: false,
      equipOk: true,
      variantId: `${fix} ${designator} 1`,
    };
  });
}

const APRON = { name: 'East', frequency: '121.855' };

export function demoState(now: Date): StateMessage {
  const at = (min: number) => hhmm(new Date(now.getTime() + min * 60_000));

  /** tsat: minutes from now; the SID is already written, as the backend does for every new flight */
  const flight = (
    callsign: string,
    dest: string,
    acftType: string,
    wtc: string,
    route: string,
    tsat: number,
    extra: Partial<FlightView>,
  ) => {
    const list = candidates(route.split(' ')[0]);
    const best = list[0];
    const f: FlightView = {
      callsign,
      planType: 'I',
      origin: 'EDDF',
      dest,
      acftType,
      wtc,
      engineCount: acftType.startsWith('B74') ? 4 : 2,
      engineType: 'J',
      capabilities: '',
      acftInfo: `${acftType}/${wtc}-SDE2E3FGILORWXY/HB1`,
      route: best ? `${best.sid}/${best.rwy} ${route}` : route,
      sid: best?.sid ?? '',
      rwy: best?.rwy ?? '',
      squawk: '',
      clearedAlt: best?.initial ?? 0,
      rfl: 35000,
      cleared: false,
      groundState: '',
      commType: 'V',
      remarks: 'PBN/A1B1C1D1 /V/',
      tas: 450,
      enroute: '0130',
      endurance: '0300',
      alternate: '',
      apron: APRON,
      eobt: at(tsat - 2),
      cdm: { tobt: at(tsat - 2), tsat: at(tsat), ttot: at(tsat + 15), tobtSetBy: 'P' },
      rnav: true,
      suggestion: { best, candidates: list, rejected: [] },
      ...extra,
    };
    return f;
  };
  const dlh = { telephony: 'LUFTHANSA', name: 'Lufthansa' };

  return derive(
    {
      type: 'state',
      airport: 'EDDF',
      airportInfo: { elevation: 364, transAlt: 5000, maxInitialClimb: 7000, runways: ['25C', '25L', '07C', '07R', '18'] },
      pluginConnected: true,
      plugin: { version: 'demo', required: 'demo' },
      controllers: [{ cid: '0', callsign: 'EDDF_DEL', master: true }],
      readOnly: null,
      settings: { depRwys: ['25C', '18'], arrRwys: ['25R', '25L'], lvp: false },
      toggles: { areas: { south: false }, customRules: { allnorth: false } },
      squawk: { providers: ['ccams'] },
      config: { source: 'vsid', detail: 'tutorial', problem: null },
      datalink: { station: 'EDDF', enabled: true, status: 'online', logon: true, busy: false },
      dcl: { source: 'server', problem: null },
      stands: { count: 10, problem: null, aprons: true },
      aprons: [{ ...APRON, online: true, on: true }],
      cdmMaster: { stations: ['EDDF_DEL'], via: 'EDDF_DEL', problem: null },
      vsid: { version: '0.16.0', problem: null },
      vfpc: { problem: null },
      startupFrequencies: { list: [APRON.frequency], own: '121.900', problem: null },
      atis: [
        { callsign: 'EDDF_D_ATIS', code: 'L', kind: 'DEP', text: ['DEP-ATIS EDDF L', 'RWY 25C 18', 'TRL 70'] },
        { callsign: 'EDDF_A_ATIS', code: 'L', kind: 'ARR', text: ['ARR-ATIS EDDF L', 'RWY 25R 25L', 'TRL 70'] },
      ],
      allSids: Object.keys(SIDS).flatMap((fix) =>
        candidates(fix).map(({ sid, rwy, initial, climbVia, sidHighlight, clmbHighlight }) => ({
          sid,
          rwys: [rwy],
          initial,
          climbVia,
          sidHighlight,
          clmbHighlight,
        })),
      ),
      flights: [
        flight('DLH900', 'EGLL', 'A21N', 'M', 'SOBRA Y180 BITBU Y181 DEMUL DENUT L608 LOGAN', 2, {
          squawk: '2501',
          cleared: true,
          stand: 'A22',
          airline: dlh,
          destName: 'London Heathrow',
        }),
        flight('ITY407', 'LIRF', 'A320', 'M', 'ANEKI Y163 NATOR TRA RIPUS GERSA SOSON', 26, {
          squawk: '2502',
          cleared: true,
          stand: 'B24',
        }),
        flight('KAL530', 'RKSI', 'B748', 'H', 'CINDY Z74 LAMPU NOMBO Y161 RIDAR UZ98', 14, {
          squawk: '2503',
          stand: 'F232',
          airline: { telephony: 'KOREANAIR', name: 'Korean Air' },
          dcl: {
            status: 'RCD',
            atis: 'K',
            stand: 'F232',
            receivedAt: new Date(now.getTime() - 60_000).toISOString(),
            preview: {
              noStartup: 'CLD KAL530 CLRD TO RKSI OFF 18 VIA CINDY8S CLIMB 4000 FT SQUAWK 2503 ATIS L. EXPECT START-UP AT TSAT',
              startup: 'CLD KAL530 CLRD TO RKSI OFF 18 VIA CINDY8S CLIMB 4000 FT SQUAWK 2503 ATIS L. START-UP APPROVED',
            },
          },
        }),
        flight('DLH5MV', 'ESGG', 'A320', 'M', 'MARUN Y150 TOLGI ELKIM MAKEL N851 GESKA', 18, {
          squawk: '2504',
          stand: 'A15',
          airline: dlh,
        }),
        flight('LOT3CG', 'EPWA', 'E190', 'M', 'TOBAK N858 FEDZA Y172 MAG L986 KOSIX', 20, {
          // suggestion not written yet (amber)
          route: 'TOBAK N858 FEDZA Y172 MAG L986 KOSIX',
          sid: '',
          clearedAlt: 0,
          squawk: '2505',
          stand: 'D5',
        }),
        flight('DLH33A', 'LEVC', 'A320', 'M', 'ANEKI Y163 HERBI Y164 MOPAN LUTIX BENOT', 24, {
          squawk: '2506',
          stand: 'A30',
          airline: dlh,
        }),
        flight('DLH760', 'VIDP', 'B744', 'H', 'DCT VEMUT PEPIK PATAK ADUKU DINRO', 30, {
          squawk: '2507',
          stand: 'B46',
          airline: dlh,
          suggestion: {
            candidates: [],
            rejected: [
              { variantId: 'SULUS S 1', reasons: ['route.allow'] },
              { variantId: 'SULUS F 1', reasons: ['route.allow'] },
            ],
          },
        }),
        flight('DEFRA', 'ZZZZ', 'C172', 'L', 'VFR', 35, { planType: 'V', squawk: '7000', rfl: 1500, cdm: undefined, apron: undefined }),
        flight('DLH216', 'EDDC', 'A319', 'M', 'SULUS L984 KULOK Z715 ABKIS Q240 DRN', -6, {
          squawk: '2510',
          cleared: true,
          groundState: 'PUSH',
          stand: 'A54',
          airline: dlh,
        }),
      ],
    },
    now,
  );
}

const beforeStartup = (f: FlightView) => ['', 'ONFREQ', 'DE-ICE', 'PARK'].includes(f.groundState);

/** What the backend works out on every update: request queue places, finished requests, the start-up default. */
function derive(s: StateMessage, now: Date): StateMessage {
  const flights = s.flights.map((f) => {
    const over = (f.request?.type === 'clearance' && f.cleared) || (f.request?.type === 'startup' && !beforeStartup(f));
    const tsatIn = minutesUntil(f.cdm?.tsat, now);
    const startup =
      tsatIn === undefined
        ? { approved: false, reason: 'no TSAT' }
        : {
            approved: Math.abs(tsatIn) <= 5,
            reason: `TSAT ${f.cdm!.tsat}Z${tsatIn < -5 ? ' expired' : tsatIn > 5 ? ` in ${tsatIn} min` : ''}`,
          };
    return { ...f, request: over ? undefined : f.request, startup: beforeStartup(f) ? startup : undefined };
  });
  const place = (f: FlightView) =>
    flights.filter((g) => g.request?.type === f.request!.type && g.request.since < f.request!.since).length + 1;
  return {
    ...s,
    flights: flights.map((f) =>
      f.request ? { ...f, request: { ...f.request, label: `${f.request.type[0].toUpperCase()}${place(f)}` } } : f,
    ),
  };
}

const ok: CmdResult = { type: 'cmdResult', ok: true };
const fail = (error: string): CmdResult => ({ type: 'cmdResult', ok: false, error });

/** The state after one request of the app, and the answer the backend would give. */
export function demoRequest(s: StateMessage, req: UiRequest, now: Date): { state: StateMessage; result: CmdResult } {
  const done = (state: StateMessage) => ({ state: derive(state, now), result: ok });
  const refuse = (error: string) => ({ state: s, result: fail(error) });

  if (req.type === 'settings') {
    const { lvp, areas, customRules, aprons } = req;
    return done({
      ...s,
      settings: { ...s.settings, lvp: lvp ?? s.settings.lvp },
      toggles: { areas: { ...s.toggles.areas, ...areas }, customRules: { ...s.toggles.customRules, ...customRules } },
      aprons: s.aprons.map((a) => ({ ...a, on: aprons && a.frequency in aprons ? (aprons[a.frequency] ?? a.online) : a.on })),
    });
  }
  if (req.type === 'setDcl') return done({ ...s, datalink: { ...s.datalink!, enabled: req.on, status: req.on ? 'online' : 'off' } });
  if (req.type === 'setHoppieLogon') return refuse('not part of the tutorial');

  const f = s.flights.find((x) => x.callsign === req.callsign);
  if (!f) return refuse('unknown callsign');
  const set = (patch: Partial<FlightView>) =>
    done({ ...s, flights: s.flights.map((x) => (x.callsign === f.callsign ? { ...x, ...patch } : x)) });

  switch (req.type) {
    case 'assign': {
      const route = f.route.replace(/^[A-Z]{2,5}\d[A-Z]\/\d{2}[LCR]? /, '');
      return set({ route: `${req.sid}/${req.rwy} ${route}`, sid: req.sid, rwy: req.rwy, clearedAlt: req.initial ?? f.clearedAlt });
    }
    case 'setSquawk':
      return set({ squawk: req.squawk });
    case 'assignSquawk': {
      let code = 0o2520;
      while (s.flights.some((x) => x.squawk === code.toString(8))) code++;
      return set({ squawk: code.toString(8) });
    }
    case 'setClearedAlt':
      return set({ clearedAlt: req.altitude });
    case 'setCleared':
      if (!req.cleared) return set({ cleared: false, groundState: f.groundState === 'ST-UP' ? '' : f.groundState });
      return set({ cleared: true, groundState: req.startup && beforeStartup(f) ? 'ST-UP' : f.groundState });
    case 'startup':
      if (!f.cleared) return refuse('no clearance yet');
      if (!beforeStartup(f)) return refuse(`already ${f.groundState}`);
      return set({ groundState: 'ST-UP' });
    case 'setGroundState':
      return set({ groundState: req.state === 'NSTS' ? '' : req.state });
    case 'setScratchpad':
      return set({ scratchpad: req.text });
    case 'setNote':
      return set({ note: req.text ? { text: req.text, by: 'you', at: now.getTime() } : undefined });
    case 'vsidRequest': {
      if (req.request === 'No Req') return set({ request: undefined });
      const type = req.request.toLowerCase();
      const since = f.request?.type === type ? f.request.since : Math.floor(now.getTime() / 1000);
      return set({ request: { label: '', type, since } });
    }
    case 'setFlightPlan':
      return set({ [req.field]: req.field === 'rfl' || req.field === 'tas' ? Number(req.value) : req.value });
    case 'sendDcl':
      if (f.dcl?.status !== 'RCD') return refuse('no open DCL request');
      return set({
        dcl: { ...f.dcl, status: 'SENT', text: f.dcl.preview?.[req.startup ? 'startup' : 'noStartup'] },
        groundState: req.startup && beforeStartup(f) ? 'ST-UP' : f.groundState,
      });
    case 'rejectDcl':
      if (f.dcl?.status !== 'RCD') return refuse('no open DCL request');
      return set({ dcl: { ...f.dcl, status: 'VOICE' } });
    case 'cdm': {
      const cdm = f.cdm ?? {};
      const withTobt = (tobt: string) => set({ cdm: { ...cdm, tobt, tsat: tobt, tobtSetBy: 'A' } });
      switch (req.action) {
        case 'readyTobt':
          return withTobt(hhmm(now));
        case 'setTobt':
          return req.time ? withTobt(req.time) : set({ cdm: { ...cdm, tobt: undefined, tsat: undefined, tobtSetBy: undefined } });
        case 'toggleAsrt':
          return set({ cdm: { ...cdm, asrt: cdm.asrt ? undefined : hhmm(now) } });
        case 'asrtRea':
          return set({ cdm: { ...cdm, ...(cdm.asrt ? { asrt: undefined, status: undefined } : { asrt: hhmm(now), status: 'REA' }) } });
        case 'setRea':
          return set({ cdm: { ...cdm, status: 'REA' } });
        case 'removeRea':
          return set({ cdm: { ...cdm, status: undefined } });
        default:
          return refuse('not part of the tutorial');
      }
    }
  }
}

/** The pilot accepts the datalink clearance: the backend then sets the clearance flag. */
export function pilotWilco(s: StateMessage, callsign: string, now: Date): StateMessage {
  const flights = s.flights.map((f) =>
    f.callsign === callsign && f.dcl?.status === 'SENT'
      ? { ...f, cleared: true, dcl: { ...f.dcl, status: 'DONE' as const, answer: 'WILCO' } }
      : f,
  );
  return derive({ ...s, flights }, now);
}
