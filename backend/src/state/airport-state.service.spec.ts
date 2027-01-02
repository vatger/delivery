import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AuditEntry, AuditLogService, actorContext } from '../audit/audit-log.service';
import { parseAtis, VatsimFeedService } from '../auth/vatsim-feed.service';
import { AirportConfigService, mtowTable } from '../config/airport-config.service';
import { ApronConfigService } from '../config/apron-config.service';
import { ConfigStore } from '../config/config-store';
import { DclConfigService } from '../config/dcl-config.service';
import { Db } from '../db/db';
import { PLUGIN_VERSION, PluginCommand, PluginFlight, pluginFlightSchema, uiMessageSchema } from '../gateway/protocol';
import { RulesService } from '../rules/rules.service';
import { AirportStateService, PluginLink } from './airport-state.service';
import { CdmServerService } from './cdm-server.service';

const DLH8EE: PluginFlight = {
  callsign: 'DLH8EE',
  origin: 'EDDF',
  dest: 'EDDM',
  acftType: 'A320',
  wtc: 'M',
  engineCount: 2,
  engineType: 'J',
  capabilities: '?',
  acftInfo: 'A320/M-SDE2E3FGHIJ1RWXY/LB1',
  route: 'CINDY Z74 HAREM T104 ROKIL ROKI1B',
  sid: 'CINDY8S',
  rwy: '18',
  squawk: '',
  clearedAlt: 0,
  rfl: 23000,
  cleared: false,
  groundState: '',
};

/** Fake plugin: records commands and answers them with the given result. */
/** vsid message fields of a plugin without vSID loaded */
const NO_VSID_PLUGIN = { loaded: false, version: '', loadedFirst: false };

function fakePlugin(state: AirportStateService, answer: (cmd: PluginCommand) => { ok: boolean; error?: string } = () => ({ ok: true })) {
  const sent: PluginCommand[] = [];
  /** values of the dclAllowed commands, kept apart so the other tests can count their commands */
  const dclAllowed: string[] = [];
  const link: PluginLink = {
    send: (cmd) => {
      if (cmd.action === 'dclAllowed') return void dclAllowed.push(cmd.value);
      sent.push(cmd);
      queueMicrotask(() => state.handlePluginMessage('EDDF', { type: 'result', id: cmd.id, ...answer(cmd) }));
    },
  };
  return { link, sent, dclAllowed };
}

describe('AirportStateService', () => {
  let state: AirportStateService;
  let cdm: CdmServerService;

  beforeEach(() => {
    cdm = new CdmServerService(); // not started: no polling, no network
    state = new AirportStateService(new RulesService(testConfigs()), cdm);
    // Most tests count the commands sent for one action; automatic SIDs are covered in their own block.
    state.setAutomation('EDDF', { sid: false });
  });

  function connect(answer?: Parameters<typeof fakePlugin>[1]) {
    const plugin = fakePlugin(state, answer);
    state.pluginConnected('EDDF', plugin.link);
    state.handlePluginMessage('EDDF', {
      type: 'sids',
      airport: 'EDDF',
      sids: [
        { name: 'CINDY8S', rwy: '18' },
        { name: 'MARUN9M', rwy: '25C' },
      ],
    });
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
      flights: [DLH8EE],
    });
    return plugin;
  }

  it('puts the suggestion with the sector file SID name into the view', () => {
    connect();
    const v = state.view('EDDF');
    expect(v.pluginConnected).toBe(true);
    expect(v.airportInfo).toEqual({ elevation: 357, transAlt: 5000, maxInitialClimb: 7000, runways: ['25C', '25L', '07C', '07R', '18'] });
    expect(v.settings.depRwys).toEqual(['25C', '18']);
    expect(v.flights[0].rnav).toBe(true);
    expect(v.flights[0].suggestion.best).toMatchObject({ sid: 'CINDY8S', rwy: '18', initial: 4000 });
    expect(v.allSids.find((s) => s.sid === 'MARUN9M')).toBeDefined();
  });

  it('assign sends the route with SID/RWY and then the initial climb', async () => {
    const plugin = connect();
    const r = await state.handleUiMessage('EDDF', { type: 'assign', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', initial: 4000 });
    expect(r).toEqual({ ok: true });
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['setRoute', 'CINDY8S/18 CINDY Z74 HAREM T104 ROKIL ROKI1B'],
      ['setClearedAlt', '4000'],
    ]);
  });

  it('stops after a failed route and reports the plugin error', async () => {
    const plugin = connect((cmd) => (cmd.action === 'setRoute' ? { ok: false, error: 'SetRoute failed' } : { ok: true }));
    const r = await state.handleUiMessage('EDDF', { type: 'assign', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', initial: 4000 });
    expect(r).toEqual({ ok: false, error: 'SetRoute failed' });
    expect(plugin.sent).toHaveLength(1);
  });

  it('refuses unresolved SIDs, unknown callsigns and a missing plugin', async () => {
    connect();
    expect((await state.handleUiMessage('EDDF', { type: 'assign', callsign: 'DLH8EE', sid: 'CINDY?S', rwy: '18' })).ok).toBe(false);
    // only SIDs of the config on their runways, only altitudes from 1000 ft to FL600 (the UI's limits)
    expect((await state.handleUiMessage('EDDF', { type: 'assign', callsign: 'DLH8EE', sid: 'FOO1X', rwy: '99' })).error).toBe(
      'FOO1X/99 is not a SID of EDDF',
    );
    expect((await state.handleUiMessage('EDDF', { type: 'assign', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '25C' })).ok).toBe(false);
    for (const altitude of [1, 999, 60100])
      expect(uiMessageSchema.safeParse({ type: 'setClearedAlt', callsign: 'DLH8EE', altitude }).success).toBe(false);
    expect(uiMessageSchema.safeParse({ type: 'setClearedAlt', callsign: 'DLH8EE', altitude: 5000 }).success).toBe(true);
    expect((await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'NOPE', cleared: true })).error).toMatch(/unknown/);
    state.pluginDisconnected('EDDF', (state as any).airports.get('EDDF').plugin);
    expect((await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true })).error).toMatch(/not connected/);
  });

  it('settings merge areas and custom rules and change the suggestion', async () => {
    connect();
    await state.handleUiMessage('EDDF', { type: 'settings', customRules: { allnorth: true } });
    await state.handleUiMessage('EDDF', { type: 'settings', areas: { east25: true }, lvp: true });
    const s = state.view('EDDF').settings;
    expect(s).toMatchObject({ lvp: true, customRules: { allnorth: true }, areas: { east25: true }, depRwys: ['25C', '18'] });
    expect(state.view('EDDF').toggles).toEqual({
      areas: { west18: false, east25: true, south: false, gat18: false },
      customRules: { allnorth: true, sulus18: false },
    });
  });

  it('emits a change per plugin update', () => {
    const seen: string[] = [];
    state.changes.subscribe((icao) => seen.push(icao));
    connect();
    expect(seen).toEqual(['EDDF', 'EDDF', 'EDDF']); // connect, sids, snapshot
  });

  it('hides a vSID request ES ended without a broadcast until a new one comes', () => {
    connect();
    const snap = (groundState: string, since: number) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
        flights: [{ ...DLH8EE, groundState, vsidReq: { type: 'pushback', since } }],
      });
    const request = () => state.view('EDDF').flights.find((f) => f.callsign === 'DLH8EE')?.request;
    snap('ST-UP', 100);
    expect(request()).toMatchObject({ label: 'P1', since: 100 });
    snap('PUSH', 100);
    expect(request()).toBeUndefined();
    snap('TAXI', 100); // the plugin still reports the old request
    expect(request()).toBeUndefined();
    snap('TAXI', 200);
    expect(request()).toMatchObject({ label: 'P1', since: 200 });
  });

  describe('squawks', () => {
    const snapshot = (flights: PluginFlight[]) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
        flights,
      });
    const DEFRA: PluginFlight = { ...DLH8EE, callsign: 'DEFRA', planType: 'V', route: 'VFR', squawk: '' };
    const done: PluginFlight = { ...DLH8EE, callsign: 'DLH900', cleared: true };

    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] }); // the fake plugin answers via microtask
      state.squawkGapMs = 1000;
      state.squawkRetryMs = 20_000;
    });
    afterEach(() => jest.useRealTimers());

    function withProviders(providers: string[]) {
      const plugin = connect();
      state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION, squawkProviders: providers });
      plugin.sent.length = 0;
      return plugin;
    }
    const asked = (plugin: ReturnType<typeof withProviders>) => plugin.sent.map((c) => [c.callsign, c.value]);

    it('asks CCAMS/TopSky for open flights without a code, one at a time', async () => {
      const plugin = withProviders(['ccams']);
      snapshot([DLH8EE, { ...DLH8EE, callsign: 'DLH2', squawk: '2000' }, { ...DLH8EE, callsign: 'DLH3', squawk: '2514' }, done]);
      expect(asked(plugin)).toEqual([['DLH8EE', 'ifr']]);
      await jest.advanceTimersByTimeAsync(999);
      expect(plugin.sent).toHaveLength(1); // still waiting for the gap
      await jest.advanceTimersByTimeAsync(1);
      expect(asked(plugin)).toEqual([
        ['DLH8EE', 'ifr'],
        ['DLH2', 'ifr'],
      ]);
      await jest.advanceTimersByTimeAsync(5000);
      expect(plugin.sent).toHaveLength(2); // DLH3 has a code, DLH900 is cleared
    });

    it('replaces the add-on default 1234 and a code another flight already has', async () => {
      const plugin = withProviders(['ccams']);
      state.squawkGapMs = 0;
      snapshot([
        { ...DLH8EE, squawk: '1234' },
        { ...DLH8EE, callsign: 'DLH2', squawk: '2514', cleared: true },
        { ...DLH8EE, callsign: 'DLH3', squawk: '2514' },
        { ...DLH8EE, callsign: 'DLH4', squawk: '2515' },
        { ...DLH8EE, callsign: 'DLH5', squawk: '2515' },
        { ...DEFRA, squawk: '7000' },
        { ...DEFRA, callsign: 'DEFRB', squawk: '7000' },
      ]);
      await jest.advanceTimersByTimeAsync(100);
      expect(asked(plugin)).toEqual([
        ['DLH8EE', 'ifr'],
        ['DLH3', 'ifr'],
        ['DLH5', 'ifr'],
      ]);
    });

    it('asks again when no code arrived, at most three times', async () => {
      const plugin = withProviders(['ccams']); // the fake answers ok but the squawk stays empty, like CCAMS dropping it
      for (let i = 0; i < 5; i++) {
        snapshot([DLH8EE]);
        await jest.advanceTimersByTimeAsync(20_000);
      }
      expect(asked(plugin)).toEqual([
        ['DLH8EE', 'ifr'],
        ['DLH8EE', 'ifr'],
        ['DLH8EE', 'ifr'],
      ]);
    });

    it('does not ask again before the retry time', async () => {
      const plugin = withProviders(['ccams']);
      snapshot([DLH8EE]);
      await jest.advanceTimersByTimeAsync(10_000);
      snapshot([DLH8EE]);
      expect(plugin.sent).toHaveLength(1);
    });

    it('without a provider only VFR flights get a code (7000 or CCAMS VFR)', async () => {
      const plugin = withProviders([]);
      snapshot([DLH8EE, DEFRA]);
      await jest.advanceTimersByTimeAsync(5000);
      expect(asked(plugin)).toEqual([['DEFRA', 'vfr']]);
    });

    it('manual new code goes to the provider, refused when there is none', async () => {
      const plugin = withProviders(['ccams']);
      state.setAutomation('EDDF', { squawk: false });
      expect(await state.handleUiMessage('EDDF', { type: 'assignSquawk', callsign: 'DLH8EE' })).toEqual({ ok: true });
      expect(plugin.sent.map((c) => c.action)).toEqual(['assignSquawk']);
      // a manual request is not repeated automatically later
      state.setAutomation('EDDF', { squawk: true });
      snapshot([DLH8EE]);
      await jest.advanceTimersByTimeAsync(60_000);
      snapshot([DLH8EE]);
      expect(plugin.sent).toHaveLength(1);
      state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION, squawkProviders: [] });
      expect((await state.handleUiMessage('EDDF', { type: 'assignSquawk', callsign: 'DLH8EE' })).error).toMatch(/CCAMS nor TopSky/);
    });
  });

  it('CDM functions go to the plugin, setTobt with the time', async () => {
    const plugin = connect();
    state.pluginConnected('EDDF', plugin.link, { cid: '111', callsign: 'EDDF_DEL' });
    cdm.setMasters(new Map([['EDDF', ['EDDF_DEL']]]));
    state.handlePluginMessage('EDDF', { type: 'cdmConfig', path: '', content: '', error: '', version: '2.32b' });
    await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'readyTobt' });
    await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setTobt', time: '1435' });
    await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setTobt', time: '' });
    expect((await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setTobt' })).ok).toBe(false);
    await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setRea' });
    await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'deiceRemote2' });
    await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setCtoc', time: '1510' });
    expect((await state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setTsac', time: '' })).error).toMatch(
      /needs a time/,
    );
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['cdm', 'readyTobt'],
      ['cdm', 'setTobt:1435'],
      ['cdm', 'setTobt:'],
      ['cdm', 'setRea'],
      ['cdm', 'deiceRemote2'],
      ['cdm', 'setCtoc:1510'],
    ]);
  });

  describe('automatic SIDs', () => {
    const snapshot = (flights: PluginFlight[], dep = ['25C', '18']) =>
      state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep, arr: ['25R', '25L'] }, flights });
    const routes = (plugin: ReturnType<typeof connect>) =>
      plugin.sent.filter((c) => c.action === 'setRoute').map((c) => `${c.callsign} ${c.value.split(' ')[0]}`);
    /** what ES would report after our setRoute */
    const withSid = (f: PluginFlight, sidRwy: string) => ({ ...f, route: `${sidRwy} ${f.route}` });

    beforeEach(async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      state.sidGapMs = 100;
    });
    afterEach(() => jest.useRealTimers());

    async function start(flights: PluginFlight[]) {
      const plugin = connect();
      state.handlePluginMessage('EDDF', {
        type: 'sids',
        airport: 'EDDF',
        sids: ['CINDY8S/18', 'CINDY1F/25C', 'CINDY5L/18', 'SULUS7S/18'].map((x) => ({ name: x.split('/')[0], rwy: x.split('/')[1] })),
      });
      snapshot(flights);
      plugin.sent.length = 0;
      state.setAutomation('EDDF', { sid: true });
      await jest.advanceTimersByTimeAsync(1000);
      return plugin;
    }

    it('writes the best SID and initial climb for each open IFR flight, one after another', async () => {
      const DLH216 = { ...DLH8EE, callsign: 'DLH216', dest: 'EDDC', route: 'SULUS L984 KULOK' };
      const DEFRA = { ...DLH8EE, callsign: 'DEFRA', planType: 'V', route: 'VFR' };
      const plugin = await start([DLH8EE, DLH216, DEFRA, { ...DLH8EE, callsign: 'DONE', cleared: true }]);
      expect(plugin.sent.map((c) => [c.callsign, c.action, c.value.split(' ')[0]])).toEqual([
        ['DLH8EE', 'setRoute', 'CINDY8S/18'],
        ['DLH8EE', 'setClearedAlt', '4000'],
        ['DLH216', 'setRoute', 'SULUS7S/18'],
        ['DLH216', 'setClearedAlt', '4000'],
      ]);
    });

    it('leaves a flight alone once its SID is in the route', async () => {
      const plugin = await start([withSid(DLH8EE, 'CINDY8S/18')]);
      expect(plugin.sent).toHaveLength(0);
    });

    it('never overrides a SID set by hand', async () => {
      const plugin = await start([withSid(DLH8EE, 'CINDY5L/18')]);
      expect(plugin.sent).toHaveLength(0);
    });

    it('follows a runway change for SIDs it set itself', async () => {
      const plugin = await start([DLH8EE]);
      snapshot([withSid(DLH8EE, 'CINDY8S/18')], ['25C']); // 18 closed: CINDY now goes from 25C
      await jest.advanceTimersByTimeAsync(1000);
      expect(routes(plugin)).toEqual(['DLH8EE CINDY8S/18', 'DLH8EE CINDY1F/25C']);
    });

    it('waits for ES to report the route before writing again, gives up after two attempts', async () => {
      const plugin = await start([DLH8EE]);
      snapshot([DLH8EE]); // ES has not caught up yet
      await jest.advanceTimersByTimeAsync(1000);
      expect(routes(plugin)).toHaveLength(1);
      for (let i = 0; i < 4; i++) {
        await jest.advanceTimersByTimeAsync(15_000);
        snapshot([DLH8EE]); // route still without SID
      }
      await jest.advanceTimersByTimeAsync(1000);
      expect(routes(plugin)).toEqual(['DLH8EE CINDY8S/18', 'DLH8EE CINDY8S/18']);
    });

    it('starts over for a callsign that left and comes back (reconnect, next day)', async () => {
      const plugin = await start([DLH8EE]);
      for (let day = 0; day < 3; day++) {
        snapshot([withSid(DLH8EE, 'CINDY8S/18')]);
        snapshot([]); // gone
        await jest.advanceTimersByTimeAsync(20_000);
        snapshot([DLH8EE]); // back with a fresh flight plan
        await jest.advanceTimersByTimeAsync(1000);
      }
      expect(routes(plugin)).toHaveLength(4);
    });
  });

  describe('read-only plugin (observer on the live network)', () => {
    const snapshot = (readOnly: boolean) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
        readOnly,
        readOnlyReason: readOnly ? 'read-only: not connected as controller (observer)' : '',
        flights: [DLH8EE],
      });

    beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask'] }));
    afterEach(() => jest.useRealTimers());

    it('sends nothing at all, neither automatic nor manual', async () => {
      const plugin = connect();
      state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION, squawkProviders: ['ccams'] });
      snapshot(true);
      plugin.sent.length = 0;
      state.setAutomation('EDDF', { sid: true });
      await jest.advanceTimersByTimeAsync(60_000);
      snapshot(true);
      const r = await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true });
      expect(r).toEqual({ ok: false, error: 'read-only: not connected as controller (observer)' });
      expect(plugin.sent).toHaveLength(0);
      expect(state.view('EDDF').readOnly).toBe('read-only: not connected as controller (observer)');
    });

    it('resumes when the plugin reports writes allowed again', async () => {
      const plugin = connect();
      snapshot(true);
      plugin.sent.length = 0;
      snapshot(false);
      expect(state.view('EDDF').readOnly).toBeNull();
      expect(await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true })).toEqual({ ok: true });
      expect(plugin.sent).toHaveLength(1);
    });
  });

  it('leaves out flights the CDM server reports airborne', () => {
    connect();
    cdm.set('EDDF', new Map([['DLH8EE', { status: 'AIRB' }]]));
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['25C', '18'], arr: [] }, flights: [DLH8EE] });
    expect(state.view('EDDF').flights).toEqual([]);
  });

  it('checks the ES SID against the owner VFPC Sid.json until the plugin leaves', () => {
    const plugin = connect();
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [DLH8EE] });
    expect(state.view('EDDF').flights[0].vfpc).toBeUndefined();
    const sidJson = '[{"icao":"EDDF","sids":{"CINDY":[{"direction":"ANY","max_fl":220,"airways":["T104"]}]}}]';
    state.handlePluginMessage('EDDF', { type: 'vfpc', path: 'Sid.json', content: sidJson, error: '' });
    expect(state.view('EDDF').flights[0].vfpc).toEqual({ sid: 'CINDY', fails: ['MAX'], reasons: ['FL230 above maximum FL220'] });
    state.handlePluginMessage('EDDF', { type: 'vfpc', path: 'Sid.json', content: '[', error: '' });
    expect(state.view('EDDF').vfpc.problem).toMatch(/not valid JSON/);
    state.pluginDisconnected('EDDF', plugin.link);
    expect(state.view('EDDF').vfpc.problem).toBeNull();
  });

  it('shows CDM server times, with locally set annotation values taking precedence', () => {
    connect();
    cdm.set(
      'EDDF',
      new Map([['DLH8EE', { tobt: '1505', tsat: '1505', ttot: '1526', ctot: '1526', regulation: 'LB-VARNA-O', asrt: '1500' }]]),
    );
    expect(state.view('EDDF').flights[0].cdm).toEqual({
      tobt: '1505',
      tsat: '1505',
      ttot: '1526',
      ctot: '1526',
      regulation: 'LB-VARNA-O',
      asrt: '1500',
    });
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
      flights: [{ ...DLH8EE, cdm: '1502//////////' }],
    });
    expect(state.view('EDDF').flights[0].cdm).toMatchObject({ asrt: '1502', ctot: '1526' });
  });

  it('marks the CDM status pending and fetches early while the strip TOBT is newer than the server', () => {
    connect();
    cdm.track('EDDF'); // not started: tracking alone fetches nothing
    const fetched = jest.spyOn(global, 'fetch').mockReturnValue(new Promise(() => {})); // never answers
    cdm.set('EDDF', new Map([['DLH8EE', { tobt: '1505', status: 'FLS-CDM' }]]));
    const snapshot = (tobt: string) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
        flights: [{ ...DLH8EE, cdm: `//${tobt}////////` }],
      });
    snapshot('1505');
    expect(state.view('EDDF').flights[0].cdm?.statusPending).toBeUndefined();
    expect(fetched).not.toHaveBeenCalled();

    snapshot('1450'); // TOBT now
    expect(state.view('EDDF').flights[0].cdm).toMatchObject({ tobt: '1450', status: 'FLS-CDM', statusPending: true });
    expect(fetched).toHaveBeenCalledTimes(1);
    snapshot('1450'); // throttled: the last fetch was just now
    expect(fetched).toHaveBeenCalledTimes(1);

    cdm.set('EDDF', new Map([['DLH8EE', { tobt: '1450', status: 'REA' }]]));
    expect(state.view('EDDF').flights[0].cdm?.statusPending).toBeUndefined();
    fetched.mockRestore();
  });

  it('pushes new CDM data to the UI', () => {
    const seen: string[] = [];
    state.changes.subscribe((icao) => seen.push(icao));
    cdm.set('EDDF', new Map());
    expect(seen).toEqual(['EDDF']);
  });

  it('revokes a clearance with value 0', async () => {
    const plugin = connect();
    await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: false });
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([['setCleared', '0']]);
  });

  it('approves start-up with the clearance, but never sets a later ground state back', async () => {
    const plugin = connect();
    await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true, startup: true });
    await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true, startup: false });
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C', '18'], arr: [] },
      flights: [{ ...DLH8EE, groundState: 'PUSH' }],
    });
    await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true, startup: true });
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['setCleared', '1'],
      ['setGroundState', 'ST-UP'],
      ['setCleared', '1'],
      ['setCleared', '1'],
    ]);
  });

  it('expects the plugin version of plugin/DeliveryPlugin.cpp', () => {
    const cpp = readFileSync(join(__dirname, '../../../plugin/DeliveryPlugin.cpp'), 'utf8');
    expect(/VERSION = "([^"]+)"/.exec(cpp)?.[1]).toBe(PLUGIN_VERSION);
  });

  it('writes nothing to ES while the plugin has another version', async () => {
    const plugin = connect();
    state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: '0.1', squawkProviders: [] });
    const r = await state.handleUiMessage('EDDF', { type: 'setSquawk', callsign: 'DLH8EE', squawk: '1000' });
    expect(r).toEqual({ ok: false, error: `plugin 0.1 does not match this server, install plugin ${PLUGIN_VERSION}` });
    expect(state.view('EDDF')).toMatchObject({
      plugin: { version: '0.1', required: PLUGIN_VERSION },
      readOnly: expect.stringMatching(/^plugin 0.1/),
    });
    state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION, squawkProviders: [] });
    expect((await state.handleUiMessage('EDDF', { type: 'setSquawk', callsign: 'DLH8EE', squawk: '1000' })).ok).toBe(true);
    expect(plugin.sent).toHaveLength(1);
  });

  it('writes one flight plan field at a time, checked against its format', async () => {
    const plugin = connect();
    const set = (field: 'alternate' | 'rfl' | 'eobt', value: string) =>
      state.handleUiMessage('EDDF', { type: 'setFlightPlan', callsign: 'DLH8EE', field, value });
    expect(await set('rfl', 'FL350')).toEqual({ ok: false, error: 'rfl: feet, e.g. 35000' });
    expect(await set('eobt', '2460')).toEqual({ ok: false, error: 'eobt: HHMM' });
    expect(await set('alternate', 'EDDN')).toEqual({ ok: true });
    expect(await set('alternate', '')).toEqual({ ok: true });
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['setFlightPlan', 'alternate:EDDN'],
      ['setFlightPlan', 'alternate:'],
    ]);
  });

  it('takes back the start-up with a revoked clearance, but not a later ground state', async () => {
    const plugin = connect();
    const snapshot = (groundState: string) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['18'], arr: [] },
        flights: [{ ...DLH8EE, cleared: true, groundState }],
      });
    snapshot('ST-UP');
    await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: false });
    snapshot('PUSH');
    await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: false });
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['setCleared', '0'],
      ['setGroundState', 'NSTS'],
      ['setCleared', '0'],
    ]);
  });

  it('sets any ground state and the scratchpad (TopSky RMK) by hand; RMK only in ASCII', async () => {
    const plugin = connect();
    await state.handleUiMessage('EDDF', { type: 'setGroundState', callsign: 'DLH8EE', state: 'NSTS' });
    await state.handleUiMessage('EDDF', { type: 'setScratchpad', callsign: 'DLH8EE', text: 'WAIT FOR TUG' });
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['setGroundState', 'NSTS'],
      ['setScratchpad', 'WAIT FOR TUG'],
    ]);
    expect(uiMessageSchema.safeParse({ type: 'setScratchpad', callsign: 'DLH8EE', text: 'Grüße' }).success).toBe(false);
    expect(uiMessageSchema.safeParse({ type: 'setGroundState', callsign: 'DLH8EE', state: 'TXIN' }).success).toBe(false);
    // EOBT as filed ("945") gets its leading zero
    expect(['945', '45', '1505', ''].map((eobt) => pluginFlightSchema.parse({ ...DLH8EE, eobt }).eobt)).toEqual([
      '0945',
      '0045',
      '1505',
      '',
    ]);
  });

  it('keeps internal notes in vDEL only, with the author, and removes them with an empty text', async () => {
    const plugin = connect();
    const r = await actorContext.run({ cid: '1', name: 'Anna' }, () =>
      state.handleUiMessage('EDDF', { type: 'setNote', callsign: 'DLH8EE', text: ' Grüße: tug late ' }),
    );
    expect(r).toEqual({ ok: true });
    expect(plugin.sent).toEqual([]);
    expect(state.view('EDDF').flights[0].note).toMatchObject({ text: 'Grüße: tug late', by: 'Anna' });
    expect((await state.handleUiMessage('EDDF', { type: 'setNote', callsign: 'XXX1', text: 'x' })).ok).toBe(false);
    await state.handleUiMessage('EDDF', { type: 'setNote', callsign: 'DLH8EE', text: '' });
    expect(state.view('EDDF').flights[0].note).toBeUndefined();
    expect(uiMessageSchema.safeParse({ type: 'setNote', callsign: 'DLH8EE', text: 'a\nb' }).success).toBe(false);
  });

  it('drops a note 30 minutes after its flight left the list, not while it is back in time', async () => {
    connect();
    await state.handleUiMessage('EDDF', { type: 'setNote', callsign: 'DLH8EE', text: 'tug' });
    const snapshot = (flights: PluginFlight[]) =>
      state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['25C', '18'], arr: [] }, flights });
    let now = Date.now() + 3600_000; // an old note is not dropped at once
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      snapshot([]);
      now += 29 * 60_000;
      snapshot([]);
      snapshot([DLH8EE]); // back: the clock starts over
      expect(state.view('EDDF').flights[0].note?.text).toBe('tug');
      snapshot([]);
      now += 31 * 60_000;
      snapshot([]);
      snapshot([DLH8EE]);
      expect(state.view('EDDF').flights[0].note).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('sets a vSID request through its scratchpad broadcast and restores the RMK', async () => {
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link);
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C'], arr: ['25L'] },
      flights: [{ ...DLH8EE, scratchpad: 'TUG', vsidReq: { type: 'startup', since: 1000 } }],
    });
    await state.handleUiMessage('EDDF', { type: 'vsidRequest', callsign: 'DLH8EE', request: 'Startup' });
    expect(plugin.sent.map((c) => c.value)).toEqual(['.vsid_req_Startup/1000', 'TUG']);
    expect(state.view('EDDF').flights[0].request).toEqual({ label: 'S1', type: 'startup', since: 1000 });
  });

  it("follows the owner's vSID version: RWY Departure only from 0.16, a wrong load order shown", async () => {
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link);
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C'], arr: ['25L'] },
      flights: [{ ...DLH8EE, rwy: '25C' }],
    });
    const vsid = (version: string, loadedFirst = false) =>
      state.handlePluginMessage('EDDF', {
        type: 'vsid',
        path: '',
        files: [],
        aircraft: '',
        rnavList: '',
        error: 'none',
        loaded: true,
        version,
        loadedFirst,
      });
    vsid('0.15.0.1');
    expect(state.view('EDDF').vsid).toEqual({ version: '0.15.0.1', problem: null });
    expect(await state.handleUiMessage('EDDF', { type: 'vsidRequest', callsign: 'DLH8EE', request: 'RWY Departure' })).toEqual({
      ok: false,
      error: 'RWY Departure needs vSID 0.16 or newer, 0.15.0.1 is loaded',
    });
    expect(plugin.sent).toEqual([]);
    vsid('0.16.0', true);
    expect(state.view('EDDF').vsid.problem).toMatch(/loaded before vDEL/);
    expect((await state.handleUiMessage('EDDF', { type: 'vsidRequest', callsign: 'DLH8EE', request: 'RWY Departure' })).ok).toBe(true);
  });

  it('does not write back a request broadcast the snapshot caught in the scratchpad (vSID, CDM vSID mode)', async () => {
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link);
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C'], arr: ['25L'] },
      flights: [{ ...DLH8EE, cleared: true, scratchpad: '.VSID_REQ_CLEARANCE/1000', vsidReq: { type: 'clearance', since: 1000 } }],
    });
    await new Promise((r) => setTimeout(r, 0));
    // the automatic "No Req" for the cleared flight, then an empty scratchpad, not the clearance request again
    expect(plugin.sent.map((c) => c.value)).toEqual([expect.stringMatching(/^\.vsid_req_No Req\/\d+$/), '']);
  });

  it('ends a clearance request once cleared and a start-up request once started, once each', async () => {
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link);
    const snapshot = () =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['25C'], arr: ['25L'] },
        flights: [
          { ...DLH8EE, cleared: true, scratchpad: 'TUG', vsidReq: { type: 'clearance', since: 1000 } },
          { ...DLH8EE, callsign: 'BAW1', groundState: 'ST-UP', vsidReq: { type: 'startup', since: 1100 } },
          { ...DLH8EE, callsign: 'AFR2', cleared: true, vsidReq: { type: 'pushback', since: 1200 } },
        ],
      });
    snapshot();
    await new Promise((r) => setTimeout(r, 0));
    snapshot(); // the broadcast is not in the snapshot yet: nothing sent again
    await new Promise((r) => setTimeout(r, 0));
    expect(plugin.sent.map((c) => `${c.callsign} ${c.value.replace(/\/\d+$/, '')}`)).toEqual([
      'DLH8EE .vsid_req_No Req',
      'BAW1 .vsid_req_No Req',
      'DLH8EE TUG',
      'BAW1 ',
    ]);
  });

  describe('DCL', () => {
    const request = (packet: string, from = 'DLH8EE') =>
      state.handlePluginMessage('EDDF', { type: 'hoppie', raw: `ok {${from} telex {${packet}}}` });
    const flush = () => new Promise((r) => setTimeout(r, 0));

    // DCL lines as the plugin sends them from TopSkyCPDLC.txt (EDGG package)
    const TOPSKY_DCL =
      'DCL:EDDF,EDDL:SID:CLRD TO <ades> OFF <drwy> VIA <sid> SQUAWK <assr> NEXT FREQ <freq_own> <atis> REPORT TOBT AT VATS.IM/VDGS <startup_own> ACC TSAT <rmk>\r\n';

    function online(flight = { ...DLH8EE, squawk: '2514' }, dcl = TOPSKY_DCL) {
      const plugin = connect();
      state.handlePluginMessage('EDDF', { type: 'dcl', path: 'F:\\TopSky\\TopSkyCPDLC.txt', content: dcl, error: '' });
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['25C', '18'], arr: [] },
        frequency: '121.900',
        flights: [flight],
      });
      return plugin;
    }

    it('acknowledges a request, sends the clearance and sets flag + start-up on WILCO', async () => {
      const plugin = online();
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      await flush();
      expect(plugin.sent[0]).toMatchObject({ action: 'hoppieSend', callsign: 'DLH8EE', msgType: 'cpdlc' });
      expect(plugin.sent[0].value).toMatch(/^\/data2\/1\/\/NE\/FSM \d{4} \d{6} EDDF DLH8EE RCD RECEIVED/);
      expect(state.view('EDDF').flights[0].dcl).toMatchObject({ status: 'RCD', atis: 'K', stand: 'V155' });
      expect(state.view('EDDF').flights[0].dcl?.preview?.startup).toContain('VIA CINDY8S SQUAWK 2514 NEXT FREQ 121.900 ATIS K');

      expect(
        await state.handleUiMessage('EDDF', { type: 'sendDcl', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', startup: true }),
      ).toEqual({ ok: true });
      expect(plugin.sent[1].value).toMatch(/^\/data2\/2\/\/WU\/CLD \d{4} \d{6} EDDF PDC 001 DLH8EE CLRD TO EDDM OFF 18 VIA CINDY8S/);
      expect(state.view('EDDF').flights[0].dcl?.status).toBe('SENT');

      state.handlePluginMessage('EDDF', { type: 'hoppie', raw: 'ok {DLH8EE cpdlc {/data2/7/1/N/WILCO}}' }); // wrong reference
      expect(state.view('EDDF').flights[0].dcl?.status).toBe('SENT');
      state.handlePluginMessage('EDDF', { type: 'hoppie', raw: 'ok {DLH8EE cpdlc {/data2/8/2/N/WILCO}}' });
      for (let i = 0; i < 5; i++) await flush();
      expect(state.view('EDDF').flights[0].dcl?.status).toBe('DONE');
      expect(
        plugin.sent.slice(2).map((c) => [c.action, c.action === 'hoppieSend' ? c.value.split(' ').slice(-2).join(' ') : c.value]),
      ).toEqual([
        ['hoppieSend', 'CLEARANCE CONFIRMED'],
        ['setCleared', '1'],
        ['setGroundState', 'ST-UP'],
      ]);
      expect(state.view('EDDF').flights[0].dcl?.answer).toBe('WILCO');
    });

    it('shows the answer as sent: STANDBY waits again, UNABLE sends the pilot to voice', async () => {
      const plugin = online();
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      await state.handleUiMessage('EDDF', { type: 'sendDcl', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', startup: false });
      const min = /^\/data2\/(\d+)\//.exec(plugin.sent[1].value)![1];
      state.handlePluginMessage('EDDF', { type: 'hoppie', raw: `ok {DLH8EE cpdlc {/data2/9/${min}/N/STANDBY}}` });
      expect(state.view('EDDF').flights[0].dcl).toMatchObject({ status: 'SENT', answer: 'STANDBY' });
      state.handlePluginMessage('EDDF', { type: 'hoppie', raw: `ok {DLH8EE cpdlc {/data2/10/${min}/N/UNABLE}}` });
      await flush();
      expect(state.view('EDDF').flights[0].dcl).toMatchObject({ status: 'VOICE', answer: 'UNABLE' });
      // the clearance was sent, so it is cancelled – not "RCD REJECTED" as for a refused request
      expect(plugin.sent.at(-1)!.value).toContain('CLEARANCE CANCELLED REVERT TO VOICE PROCEDURES');
      expect(plugin.sent.at(-1)!.value).not.toContain('RCD REJECTED');
      expect(plugin.sent.some((c) => c.action === 'setCleared')).toBe(false);
    });

    it('clears with the current DEP ATIS from the feed, not the letter the pilot reported', async () => {
      const feed = new VatsimFeedService(); // not started
      feed.setAtis(
        parseAtis({
          atis: [
            { callsign: 'EDDF_D_ATIS', atis_code: 'L' },
            { callsign: 'EDDF_A_ATIS', atis_code: 'M' },
          ],
        }),
      );
      state = new AirportStateService(new RulesService(testConfigs()), cdm, feed);
      state.setAutomation('EDDF', { sid: false });
      const pushed: string[] = [];
      state.changes.subscribe((icao) => pushed.push(icao));
      const plugin = online();
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      expect(state.view('EDDF').atis.map((a) => a.code)).toEqual(['L', 'M']);
      expect(state.view('EDDF').flights[0].dcl).toMatchObject({ atis: 'K' });
      expect(state.view('EDDF').flights[0].dcl?.preview?.startup).toContain('ATIS L');
      await state.handleUiMessage('EDDF', { type: 'sendDcl', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', startup: false });
      expect(plugin.sent[1].value).toContain('NEXT FREQ 121.900 ATIS L REPORT');

      pushed.length = 0;
      feed.setAtis(parseAtis({ atis: [{ callsign: 'EDDF_D_ATIS', atis_code: 'N' }] }));
      expect(pushed).toEqual(['EDDF']);
    });

    it('answers ARINC requests by telex and takes a CDA as readback', async () => {
      const plugin = online();
      request('RCD 000\nDLH8EE-EDDF-GATE V155-EDDM\nATIS K');
      await state.handleUiMessage('EDDF', { type: 'sendDcl', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', startup: false });
      expect(plugin.sent[1]).toMatchObject({ msgType: 'telex' });
      expect(plugin.sent[1].value).toContain(
        '\r\nCLRD TO EDDM OFF 18 VIA CINDY8S SQUAWK 2514 NEXT FREQ 121.900 ATIS K REPORT TOBT AT VATS.IM/VDGS REPORT READY ON 121.900',
      );
      request('CDA 1314 261025 EDDF PDC 001 DLH8EE');
      for (let i = 0; i < 5; i++) await flush();
      expect(plugin.sent.slice(2).map((c) => c.action)).toEqual(['hoppieSend', 'setCleared']);
    });

    it('rejects unknown flights, sends voice fallback and refuses a clearance without squawk', async () => {
      const plugin = online({ ...DLH8EE, squawk: '' });
      request('REQUEST PREDEP CLEARANCE XYZ1 A320 TO EDDM AT EDDF STAND 1 ATIS K', 'XYZ1');
      await flush();
      expect(plugin.sent[0].value).toContain('FLIGHT PLAN NOT HELD');
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      expect(
        (await state.handleUiMessage('EDDF', { type: 'sendDcl', callsign: 'DLH8EE', sid: 'CINDY8S', rwy: '18', startup: true })).error,
      ).toMatch(/squawk/);
      expect(await state.handleUiMessage('EDDF', { type: 'rejectDcl', callsign: 'DLH8EE' })).toEqual({ ok: true });
      expect(plugin.sent.at(-1)!.value).toContain('REVERT TO VOICE PROCEDURES');
      expect(state.view('EDDF').flights[0].dcl?.status).toBe('VOICE');
    });

    it('without any PDC text keeps DCL off and sends requests to voice', async () => {
      const plugin = online(undefined, 'DCL:EDDM,EDDP:SID:CLRD TO <ades>\r\n');
      expect(plugin.dclAllowed.at(-1)).toBe(
        'no PDC text for EDDF in the admin area, and none from TopSky (no DCL line for EDDF in F:\\TopSky\\TopSkyCPDLC.txt)',
      );
      expect(state.view('EDDF').dcl).toMatchObject({ source: null });
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      await flush();
      expect(plugin.sent[0].value).toContain('REVERT TO VOICE PROCEDURES');
      expect(state.view('EDDF').flights[0].dcl).toBeUndefined();
    });

    it('prefers the admin text over the TopSky line and tells the plugin when it changes', async () => {
      const texts = new DclConfigService(new Db());
      state = new AirportStateService(new RulesService(testConfigs()), cdm, undefined, undefined, texts);
      state.setAutomation('EDDF', { sid: false });
      const plugin = online(undefined, '');
      expect(plugin.dclAllowed.at(-1)).not.toBe('');

      texts.save(
        {
          texts: [{ name: 'Test', airports: ['EDDF'], text: 'CLRD TO <ades> VIA <sid> <vdgs> <startup_own>' }],
          constants: { vdgs: 'SEE VDGS' },
        },
        '111',
      );
      expect(plugin.dclAllowed.at(-1)).toBe('');
      expect(state.view('EDDF').dcl).toEqual({ source: 'server', problem: null });
      state.handlePluginMessage('EDDF', { type: 'dcl', path: 'x', content: TOPSKY_DCL, error: '' });
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      expect(state.view('EDDF').flights[0].dcl?.preview?.startup).toBe('CLRD TO EDDM VIA CINDY8S SEE VDGS START-UP APPROVED');

      texts.save({ texts: [], constants: {} }, '111');
      expect(state.view('EDDF').dcl.source).toBe('topsky');
      expect(state.view('EDDF').flights[0].dcl?.preview?.startup).toContain('REPORT TOBT AT VATS.IM/VDGS');
    });

    it('takes the TopSky line as first server text and fills the own start-up wording', () => {
      const texts = new DclConfigService(new Db());
      state = new AirportStateService(new RulesService(testConfigs()), cdm, undefined, undefined, texts);
      state.setAutomation('EDDF', { sid: false });
      online();
      expect(state.view('EDDF').dcl.source).toBe('server');
      const [adopted] = texts.meta().config.texts;
      expect(adopted).toMatchObject({ name: 'EDDF (TopSky)', airports: ['EDDF'] });
      expect(texts.meta().updatedBy).toBe('topsky');

      texts.save(
        { ...texts.meta().config, texts: [{ ...adopted, startup: 'START-UP OK', noStartup: 'CALL <freq_own> FOR START' }] },
        '111',
      );
      request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
      const preview = state.view('EDDF').flights[0].dcl?.preview;
      expect(preview?.startup).toContain('START-UP OK');
      expect(preview?.noStartup).toContain('CALL 121.900 FOR START');
      // the TopSky line again does not overwrite the admin's text
      state.handlePluginMessage('EDDF', { type: 'dcl', path: 'x', content: TOPSKY_DCL, error: '' });
      expect(texts.meta().updatedBy).toBe('111');
    });

    it('falls back to voice when a request stays unanswered', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
      try {
        const plugin = online();
        request('REQUEST PREDEP CLEARANCE DLH8EE A320 TO EDDM AT EDDF STAND V155 ATIS K');
        jest.setSystemTime(Date.now() + 11 * 60_000);
        online();
        expect(state.view('EDDF').flights[0].dcl?.status).toBe('TIMEOUT');
        expect(plugin.sent.at(-1)).toMatchObject({ action: 'hoppieSend' });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it('ignores a disconnect of a connection that was already replaced', () => {
    const first = connect();
    connect();
    state.pluginDisconnected('EDDF', first.link);
    expect(state.view('EDDF').pluginConnected).toBe(true);
  });
});

/** Config service with the EDDF fixture on a fresh temp dir, so tests never touch the real data dir. */
export function testConfigs() {
  const store = new ConfigStore(new Db());
  const config = JSON.parse(readFileSync(join(__dirname, '../../fixtures/eddf.json'), 'utf8')).EDDF;
  store.save('EDDF', { wef: '2000-01-01T00:00:00.000Z', updatedBy: 'test', updatedAt: '2000-01-01T00:00:00.000Z', comment: '', config });
  return new AirportConfigService(store);
}

describe('AirportStateService owner', () => {
  let state: AirportStateService;
  let feed: VatsimFeedService;

  beforeEach(() => {
    feed = new VatsimFeedService(); // not started: controllers set by hand
    feed.setControllers(new Map([['111', 'EDDF_DEL']]));
    state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), feed);
    state.setAutomation('EDDF', { sid: false });
  });

  const link = (sent: PluginCommand[] = []): PluginLink => ({ send: (cmd) => sent.push(cmd) });

  it('knows which airport the plugin of a controller serves', () => {
    const l = link();
    state.pluginConnected('EDDF', l, { cid: '111', callsign: 'EDDF_DEL' });
    expect(state.airportOf('111')).toBe('EDDF');
    expect(state.airportOf('222')).toBeUndefined();
    state.pluginDisconnected('EDDF', l);
    expect(state.airportOf('111')).toBeUndefined();
  });

  it('lets only the owner act, others see read-only', () => {
    expect(state.pluginConnected('EDDF', link(), { cid: '111', callsign: 'EDDF_DEL' })).toBeUndefined();
    expect(state.viewerBlocked('EDDF', '111')).toBeUndefined();
    expect(state.view('EDDF', '111').readOnly).toBeNull();
    expect(state.view('EDDF', '222').readOnly).toBe('read-only: EDDF_DEL works EDDF');
  });

  it('lets a second controller join as co-controller whose writes go through the master', async () => {
    feed.setControllers(
      new Map([
        ['111', 'EDDF_DEL'],
        ['222', 'EDDF_N_DEL'],
      ]),
    );
    const master: PluginCommand[] = [];
    const co: PluginCommand[] = [];
    state.pluginConnected('EDDF', link(master), { cid: '111', callsign: 'EDDF_DEL' });
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [DLH8EE] });
    const coLink = link(co);
    expect(state.pluginConnected('EDDF', coLink, { cid: '222', callsign: 'EDDF_N_DEL' })).toBeUndefined();
    expect(co).toEqual([expect.objectContaining({ action: 'dclAllowed', value: 'DCL runs at EDDF_DEL' })]);
    expect(state.airportOf('222')).toBe('EDDF');
    expect(state.view('EDDF', '222').readOnly).toBeNull();
    expect(state.view('EDDF', '333').readOnly).toBe('read-only: EDDF_DEL works EDDF');
    expect(state.view('EDDF').controllers).toEqual([
      { cid: '111', callsign: 'EDDF_DEL', master: true },
      { cid: '222', callsign: 'EDDF_N_DEL', master: false },
    ]);
    // the co-controller's snapshot does not replace the master's list, but its read-only state blocks them
    state.handlePluginMessage(
      'EDDF',
      { type: 'snapshot', airport: 'EDDF', runways: { dep: ['25C'], arr: [] }, flights: [], readOnly: true, readOnlyReason: 'observer' },
      coLink,
    );
    expect(state.view('EDDF').flights).toHaveLength(1);
    expect(state.view('EDDF', '222').readOnly).toBe('observer');
    expect(state.view('EDDF', '111').readOnly).toBeNull();
    const done = state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true });
    const cmd = master.find((c) => c.action === 'setCleared')!;
    expect(co.some((c) => c.action === 'setCleared')).toBe(false);
    state.handlePluginMessage('EDDF', { type: 'result', id: cmd.id, ok: true });
    expect((await done).ok).toBe(true);
    state.pluginDisconnected('EDDF', coLink);
    expect(state.view('EDDF').controllers).toHaveLength(1);
  });

  it('runs CDM functions only in the plugin of the CDM master, a co-controller included', async () => {
    feed.setControllers(
      new Map([
        ['111', 'EDDF_DEL'],
        ['222', 'EDDF__GND'],
      ]),
    );
    const cdm = new CdmServerService();
    state = new AirportStateService(new RulesService(testConfigs()), cdm, feed);
    state.setAutomation('EDDF', { sid: false, squawk: false });
    const master: PluginCommand[] = [];
    const co: PluginCommand[] = [];
    state.pluginConnected('EDDF', link(master), { cid: '111', callsign: 'EDDF_DEL' });
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [DLH8EE] });
    const coLink = link(co);
    state.pluginConnected('EDDF', coLink, { cid: '222', callsign: 'EDDF__GND' });
    const tobt = () => state.handleUiMessage('EDDF', { type: 'cdm', callsign: 'DLH8EE', action: 'setTobt', time: '1435' });

    expect(await tobt()).toEqual({ ok: false, error: 'CDM master unknown (CDM server not reachable)' });
    cdm.setMasters(new Map());
    expect(await tobt()).toEqual({ ok: false, error: 'no CDM master for EDDF' });
    cdm.setMasters(new Map([['EDDF', ['EDDF_TWR']]]));
    expect(await tobt()).toEqual({ ok: false, error: 'CDM master EDDF_TWR is not connected to vDEL' });
    expect(state.view('EDDF').cdmMaster).toEqual({
      stations: ['EDDF_TWR'],
      via: null,
      problem: 'CDM master EDDF_TWR is not connected to vDEL',
    });

    // the relief login of the co-controller is CDM master: the command goes to its plugin, its result counts
    cdm.setMasters(new Map([['EDDF', ['EDDF__GND']]]));
    expect(await tobt()).toEqual({ ok: false, error: 'CDM master EDDF__GND: CDM plugin not loaded or its version not recognised' });
    const cdmConfig = (version: string) =>
      state.handlePluginMessage('EDDF', { type: 'cdmConfig', path: '', content: '', error: '', version }, coLink);
    cdmConfig('2.28');
    expect(await tobt()).toEqual({ ok: false, error: 'CDM master EDDF__GND: CDM plugin 2.28 is too old, vDEL needs 2.29.1 or newer' });
    cdmConfig('2.32b');
    expect(state.view('EDDF').cdmMaster).toEqual({ stations: ['EDDF__GND'], via: 'EDDF__GND', problem: null });
    expect(state.viewerBlocked('EDDF', '222')).toMatch(/only EDDF delivery/); // runs delivery's commands, gives none
    const done = tobt();
    const cmd = co.find((c) => c.action === 'cdm')!;
    expect(cmd.value).toBe('setTobt:1435');
    expect(master.some((c) => c.action === 'cdm')).toBe(false);
    state.handlePluginMessage('EDDF', { type: 'result', id: cmd.id, ok: true }, coLink);
    expect(await done).toEqual({ ok: true });

    // a read-only CDM master gets nothing
    state.handlePluginMessage(
      'EDDF',
      { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [], readOnly: true, readOnlyReason: 'observer' },
      coLink,
    );
    expect(await tobt()).toEqual({ ok: false, error: 'CDM master EDDF__GND: observer' });
  });

  it('keeps other stations read-only and hands over as soon as delivery connects', async () => {
    feed.setControllers(
      new Map([
        ['111', 'EDDF_DEL'],
        ['222', 'EDDF_TWR'],
      ]),
    );
    const snapshot = { type: 'snapshot' as const, airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [DLH8EE] };
    const sent: PluginCommand[] = [];
    const tower = link(sent);
    const reason = 'read-only: only EDDF delivery may write, not EDDF_TWR';
    state.pluginConnected('EDDF', tower, { cid: '222', callsign: 'EDDF_TWR' });
    state.handlePluginMessage('EDDF', snapshot, tower);
    expect(state.view('EDDF', '222').readOnly).toBe(reason);
    expect(await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true })).toEqual({
      ok: false,
      error: reason,
    });
    // only told that it may not run DCL either
    expect(sent.every((c) => c.action === 'dclAllowed' && c.value === reason)).toBe(true);

    const delivery = link();
    state.pluginConnected('EDDF', delivery, { cid: '111', callsign: 'EDDF_DEL' });
    state.handlePluginMessage('EDDF', snapshot, delivery);
    expect(state.view('EDDF').owner?.callsign).toBe('EDDF_DEL');
    expect(state.viewerBlocked('EDDF', '111')).toBeUndefined();
  });

  it('gives the master role to a new controller when the master may not write', () => {
    let closed = '';
    state.pluginConnected('EDDF', { send: () => undefined, close: (r) => (closed = r) }, { cid: '111', callsign: 'EDDF_DEL' });
    feed.setControllers(new Map([['222', 'EDDF_N_DEL']])); // 111 went offline
    const newcomer = link();
    expect(state.pluginConnected('EDDF', newcomer, { cid: '222', callsign: 'EDDF_N_DEL' })).toBeUndefined();
    // decided by the newcomer's own snapshot, which says whether it may write
    expect(state.view('EDDF').owner).toEqual({ cid: '111', callsign: 'EDDF_DEL' });
    state.handlePluginMessage(
      'EDDF',
      { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [DLH8EE] },
      newcomer,
    );
    expect(state.view('EDDF').owner).toEqual({ cid: '222', callsign: 'EDDF_N_DEL' });
    expect(state.view('EDDF').flights).toHaveLength(1); // its snapshot applies at once
    expect(closed).toMatch(/replaced/); // its plugin reconnects and joins as co-controller
  });

  it('tells a replaced connection whether the newer one is the same controller (no reconnect then)', () => {
    const closed: boolean[] = [];
    const first: PluginLink = { send: () => undefined, close: (_, same) => closed.push(same) };
    state.pluginConnected('EDDF', first, { cid: '111', callsign: 'EDDF_DEL' });
    const second: PluginLink = { send: () => undefined, close: (_, same) => closed.push(same) };
    state.pluginConnected('EDDF', second, { cid: '111', callsign: 'EDDF_DEL' });
    expect(closed).toEqual([true]);
    feed.setControllers(new Map([['222', 'EDDF_N_DEL']])); // 111 went offline
    const other = link();
    state.pluginConnected('EDDF', other, { cid: '222', callsign: 'EDDF_N_DEL' });
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: [], arr: [] }, flights: [] }, other);
    expect(closed).toEqual([true, false]);
  });

  it('lets nobody change an airport without a plugin, and forgets one that only its plugin knew', () => {
    expect(state.viewerBlocked('EDDF', '999')).toBe('read-only: no plugin is connected for EDDF');
    const airports = (state as unknown as { airports: Map<string, unknown> }).airports;
    expect(() => state.view('XXXX')).toThrow('no config');
    expect(airports.has('XXXX')).toBe(false);
    const cdm = (state as unknown as { cdm: { airports: Set<string> } }).cdm;
    const l = link();
    state.pluginConnected('XXXX', l, { cid: '111', callsign: 'EDDF_DEL' });
    expect(cdm.airports.has('XXXX')).toBe(true);
    state.pluginDisconnected('XXXX', l);
    expect(airports.has('XXXX')).toBe(false);
    expect(cdm.airports.size).toBe(0);
  });

  it('stores a TopSky text only from a plugin that may write', () => {
    const texts = new DclConfigService(new Db());
    state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), feed, undefined, texts);
    state.setAutomation('EDDF', { sid: false });
    const dcl = { type: 'dcl' as const, path: 'x', content: 'DCL:EDDF:x:CLRD TO <ades> VIA <sid>', error: '' };
    const snapshot = { type: 'snapshot' as const, airport: 'EDDF', runways: { dep: [], arr: [] }, flights: [] };
    const stranger = link();
    state.pluginConnected('EDDF', stranger, { cid: '999', callsign: 'EDDF_DEL' }); // not online on VATSIM
    for (const m of [dcl, snapshot, dcl]) state.handlePluginMessage('EDDF', m, stranger);
    expect(state.view('EDDF').dcl.source).toBe('topsky'); // proves the line was read
    expect(texts.meta().config.texts).toEqual([]);
    state.pluginDisconnected('EDDF', stranger);

    const own = link();
    state.pluginConnected('EDDF', own, { cid: '111', callsign: 'EDDF_DEL' });
    state.handlePluginMessage('EDDF', dcl, own);
    expect(texts.meta().config.texts).toEqual([]); // not before its snapshot says that it may write
    state.handlePluginMessage('EDDF', snapshot, own);
    expect(texts.meta().config.texts).toHaveLength(1);
  });

  it('keeps the master when the newcomer may not write either (two observers do not take turns)', () => {
    let closed = '';
    feed.setControllers(new Map());
    const observer = (readOnly: boolean) => ({
      type: 'snapshot' as const,
      airport: 'EDDF',
      runways: { dep: ['18'], arr: [] },
      flights: [],
      readOnly,
      readOnlyReason: 'observer',
    });
    const first: PluginLink = { send: () => undefined, close: (r) => (closed = r) };
    state.pluginConnected('EDDF', first, { cid: '111', callsign: 'EDDF_OBS' });
    state.handlePluginMessage('EDDF', observer(true), first);
    const second = link();
    state.pluginConnected('EDDF', second, { cid: '222', callsign: 'EDDF_OBS' });
    state.handlePluginMessage('EDDF', observer(true), second);
    expect(state.view('EDDF').owner?.cid).toBe('111');
    expect(closed).toBe('');
  });

  it('sends nothing while the feed does not confirm the owner', async () => {
    const sent: PluginCommand[] = [];
    state.pluginConnected('EDDF', link(sent), { cid: '333', callsign: 'EDDF_DEL' });
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights: [DLH8EE] });
    expect(state.view('EDDF', '333').readOnly).toBe('read-only: CID 333 is not online as controller EDDF_DEL on VATSIM');
    expect((await state.handleUiMessage('EDDF', { type: 'setCleared', callsign: 'DLH8EE', cleared: true })).ok).toBe(false);
    expect(sent.filter((c) => c.action !== 'dclAllowed')).toHaveLength(0); // dclAllowed writes nothing to ES
  });
});

describe('AirportStateService vSID config from the plugin', () => {
  const eddf = JSON.parse(readFileSync(join(__dirname, '../../fixtures/eddf.json'), 'utf8')).EDDF;
  // the plugin escapes non-ASCII bytes one by one, so a UTF-8 BOM arrives as three latin1 characters
  const asPlugin = (json: unknown) => Buffer.from(`\uFEFF${JSON.stringify(json)}`, 'utf8').toString('latin1');
  let state: AirportStateService;
  const link: PluginLink = { send: () => undefined };

  beforeEach(() => {
    state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService());
    state.pluginConnected('EDDF', link, { cid: '111', callsign: 'EDDF_DEL' });
  });

  const vsid = (files: { name: string; content: string }[], aircraft = '') =>
    state.handlePluginMessage('EDDF', {
      type: 'vsid',
      ...NO_VSID_PLUGIN,
      path: 'F:/vSID/vSID Airportconfig',
      files,
      aircraft,
      rnavList: '',
      error: '',
    });

  it("hands over to a co-controller with their own vSID config when the master's plugin leaves", () => {
    const co: PluginLink = { send: () => undefined };
    state.pluginConnected('EDDF', co, { cid: '222', callsign: 'EDDF_N_DEL' });
    state.handlePluginMessage(
      'EDDF',
      {
        type: 'vsid',
        ...NO_VSID_PLUGIN,
        path: 'G:/vSID',
        files: [{ name: 'eddf.json', content: asPlugin({ EDDF: { ...eddf, transAlt: 7000 } }) }],
        aircraft: '',
        rnavList: '',
        error: '',
      },
      co,
    );
    expect(state.view('EDDF').airportInfo.transAlt).toBe(5000); // only the master's files count
    state.pluginDisconnected('EDDF', link);
    const v = state.view('EDDF');
    expect(v.owner).toEqual({ cid: '222', callsign: 'EDDF_N_DEL' });
    expect(v.controllers).toEqual([{ cid: '222', callsign: 'EDDF_N_DEL', master: true }]);
    expect(v.airportInfo.transAlt).toBe(7000);
  });

  it("uses the owner's vSID config while the plugin is connected", () => {
    vsid([
      { name: 'eddk.json', content: asPlugin({ EDDK: {} }) },
      { name: 'eddf.json', content: asPlugin({ EDDF: { ...eddf, transAlt: 6000 } }) },
    ]);
    const v = state.view('EDDF');
    expect(v.airportInfo.transAlt).toBe(6000);
    expect(v.config).toEqual({ source: 'vsid', detail: 'eddf.json', problem: null });
    state.pluginDisconnected('EDDF', link);
    expect(state.view('EDDF').airportInfo.transAlt).toBe(5000);
    expect(state.view('EDDF').config.source).toBe('server');
  });

  it('falls back to the server config and says why when the vSID config does not load', () => {
    vsid([{ name: 'eddf.json', content: asPlugin({ EDDF: { ...eddf, transAlt: 'high' } }) }]);
    const v = state.view('EDDF');
    expect(v.config.source).toBe('server');
    expect(v.config.problem).toMatch(/^vSID config not used: EDDF\.transAlt/);
  });

  it('takes MTOW per aircraft type from ICAO_Aircraft.json', () => {
    expect(mtowTable(asPlugin([{ ICAO: 'A320', MTOW: 78000 }, { ICAO: 'B77W', MTOW: 351500 }, { ICAO: 'X' }]))).toEqual(
      new Map([
        ['A320', 78000],
        ['B77W', 351500],
      ]),
    );
  });
});

describe('AirportStateService start-up after the clearance', () => {
  it('sets ST-UP only for cleared flights before start-up', async () => {
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService());
    state.setAutomation('EDDF', { sid: false, squawk: false });
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link);
    const snap = (f: Partial<PluginFlight>) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['18'], arr: [] },
        flights: [{ ...DLH8EE, ...f }],
      });

    snap({ cleared: false });
    expect(await state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE' })).toEqual({ ok: false, error: 'no clearance yet' });
    snap({ cleared: true, groundState: 'PUSH' });
    expect(await state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE' })).toEqual({ ok: false, error: 'already PUSH' });
    snap({ cleared: true, groundState: 'ONFREQ' });
    expect(await state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE' })).toEqual({ ok: true });
    expect(plugin.sent.map((c) => `${c.action} ${c.value}`)).toEqual(['setGroundState ST-UP']);
  });

  it('answers a silent start-up request (VDGS) through the CDM plugin with a frequency of its CDMconfig.xml', async () => {
    const cdm = new CdmServerService();
    const state = new AirportStateService(new RulesService(testConfigs()), cdm);
    state.setAutomation('EDDF', { sid: false, squawk: false });
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link, { cid: '111', callsign: 'EDDF_DEL' });
    cdm.setMasters(new Map([['EDDF', ['EDDF_DEL']]]));
    const snap = () =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep: ['18'], arr: [] },
        frequency: '121.900',
        flights: [{ ...DLH8EE, cleared: true, groundState: '' }],
      });
    snap();
    cdm.set('EDDF', new Map([['DLH8EE', { request: 'STUP' }]]));
    const startup = () => state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE' });

    expect(await startup()).toEqual({ ok: false, error: 'silent start-up request: no CDMconfig.xml from the plugin yet' });
    const xml =
      '<CDM><StartupFrequencies><Airport icao="EDDF"><Frequency value="121.855"/><Frequency value="121.900"/></Airport></StartupFrequencies></CDM>';
    state.handlePluginMessage('EDDF', { type: 'cdmConfig', path: 'CDMconfig.xml', content: xml, error: '', version: '2.32b' });
    // no staffed apron here: our own frequency, since the list has it
    expect(await startup()).toEqual({ ok: true });
    expect(plugin.sent.map((c) => `${c.action} ${c.value}`)).toEqual(['cdm startupClear:121.900']);
    expect(state.view('EDDF').flights[0].cdm?.requestUnconfirmed).toBeUndefined();

    // still STUP on the server long after: shown as not passed on
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    snap();
    expect(state.view('EDDF').flights[0].cdm?.requestUnconfirmed).toBe(true);
    jest.restoreAllMocks();

    // from the start-up dialog: a picked frequency must be in the list; manual sets only ST-UP
    plugin.sent.length = 0;
    expect(await state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE', frequency: '121.855' })).toEqual({ ok: true });
    expect(await state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE', frequency: '118.000' })).toEqual({
      ok: false,
      error: '118.000 is not a start-up frequency of EDDF in CDMconfig.xml',
    });
    expect(await state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE', manual: true })).toEqual({ ok: true });
    expect(plugin.sent.map((c) => `${c.action} ${c.value}`)).toEqual(['cdm startupClear:121.855', 'setGroundState ST-UP']);
    expect(state.view('EDDF').startupFrequencies).toEqual({ list: ['121.855', '121.900'], own: '121.900', problem: null });

    // once started up, the request is no longer shown
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['18'], arr: [] },
      flights: [{ ...DLH8EE, cleared: true, groundState: 'ST-UP' }],
    });
    expect(state.view('EDDF').flights[0].cdm?.request).toBeUndefined();
  });
});

describe('AirportStateService next flight after a landing', () => {
  const T0 = Date.parse('2027-01-02T12:00:00Z');
  let now: number;
  const cleared = { ...DLH8EE, cleared: true, groundState: 'PARK', eobt: '1300' };

  beforeEach(() => {
    now = T0;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(answer?: Parameters<typeof fakePlugin>[1]) {
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService());
    state.setAutomation('EDDF', { sid: false, squawk: false });
    const plugin = fakePlugin(state, answer);
    state.pluginConnected('EDDF', plugin.link);
    const snap = async (flights: (typeof cleared)[], readOnly = false) => {
      state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, readOnly, flights });
      await new Promise((r) => setImmediate(r)); // the answers and the follow-up command
    };
    return { state, snap, link: plugin.link, sent: () => plugin.sent.map((c) => `${c.action} ${c.value}`) };
  }

  it('takes back the clearance flag and ground state of the previous flight', async () => {
    const { snap, sent } = setup();
    await snap([]);
    now += 3 * 60_000;
    await snap([cleared]);
    expect(sent()).toEqual(['setCleared 0', 'setGroundState NSTS']);
    // cleared again by the controller: stays
    await snap([{ ...cleared, cleared: false, groundState: '' }]);
    await snap([cleared]);
    expect(sent()).toHaveLength(2);
  });

  it('keeps the ground state of a flight still taxiing in', async () => {
    const { snap, sent } = setup();
    await snap([]);
    now += 3 * 60_000;
    await snap([{ ...cleared, groundState: 'TXIN' }]);
    expect(sent()).toEqual(['setCleared 0']);
  });

  it('leaves flights alone that appear right after connecting or after a read-only phase', async () => {
    const { state, snap, link, sent } = setup();
    await snap([]);
    now += 60_000;
    await snap([cleared]);
    now += 3 * 60_000;
    await snap([], true);
    await snap([{ ...cleared, eobt: '1500' }]);
    now += 3 * 60_000;
    await snap([]);
    state.pluginDisconnected('EDDF', link);
    state.pluginConnected('EDDF', link);
    await snap([{ ...cleared, eobt: '1700' }]);
    expect(sent()).toEqual([]);
  });

  it('leaves a reconnecting pilot with the same plan alone, but not one with a new plan', async () => {
    const { snap, sent } = setup();
    await snap([cleared]);
    now += 3 * 60_000;
    await snap([{ ...cleared, eobt: '1310' }]); // EOBT changed while in the list
    await snap([]);
    await snap([{ ...cleared, eobt: '1310' }]);
    expect(sent()).toEqual([]);
    await snap([]);
    await snap([{ ...cleared, eobt: '1800' }]);
    expect(sent()).toEqual(['setCleared 0', 'setGroundState NSTS']);
  });

  it('leaves new flights in other states alone', async () => {
    const { snap, sent } = setup();
    await snap([]);
    now += 3 * 60_000;
    await snap([{ ...cleared, groundState: '' }]);
    expect(sent()).toEqual([]);
  });

  it('tries a failing reset three times', async () => {
    const { snap, sent } = setup(() => ({ ok: false, error: 'no radar screen' }));
    await snap([]);
    now += 3 * 60_000;
    for (let i = 0; i < 5; i++) await snap([cleared]);
    expect(sent()).toEqual(['setCleared 0', 'setCleared 0', 'setCleared 0']);
  });
});

describe('AirportStateService ICAO names', () => {
  it('names the destination and the airline of the callsign', () => {
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService());
    state.setAutomation('EDDF', { sid: false, squawk: false });
    state.pluginConnected('EDDF', { send: () => undefined });
    const icao = { type: 'icao' as const, path: 'ICAO', airlines: 'DLH\tLufthansa - Germany\tLUFTHANSA', airports: '', error: '' };
    state.handlePluginMessage('EDDF', { ...icao, airports: `${DLH8EE.dest}\tSomewhere\tGermany` });
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['18'], arr: [] },
      flights: [DLH8EE, { ...DLH8EE, callsign: 'DEABC', dest: 'ZZZZ' }],
    });
    const [dlh, ga] = state.view('EDDF').flights;
    expect(dlh).toMatchObject({ destName: 'Somewhere, Germany', airline: { telephony: 'LUFTHANSA', name: 'Lufthansa - Germany' } });
    expect(ga.destName).toBeUndefined();
    expect(ga.airline).toBeUndefined();
  });
});

describe('AirportStateService apron frequency', () => {
  it('labels a flight with its stand and the apron frequency of that stand', () => {
    const aprons = new ApronConfigService(new Db());
    aprons.save('EDDF', { rules: [{ name: 'Apron North', frequency: '121.855', stands: 'A*' }] }, '1');
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), undefined, aprons);
    state.setAutomation('EDDF', { sid: false, squawk: false });
    state.pluginConnected('EDDF', { send: () => undefined });
    state.handlePluginMessage('EDDF', {
      type: 'stands',
      path: 'GRpluginStands.txt',
      content: 'STAND:EDDF:A1:N050.02.56.972:E008.34.14.956:30',
      error: '',
    });
    const at = { lat: 50 + 2 / 60 + 56.972 / 3600, lon: 8 + 34 / 60 + 14.956 / 3600 };
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['18'], arr: [] },
      online: ['121.855'],
      flights: [
        { ...DLH8EE, position: at },
        { ...DLH8EE, callsign: 'NOPOS' },
      ],
    });
    const v = state.view('EDDF');
    expect(v.flights[0]).toMatchObject({ stand: 'A1', apron: { name: 'Apron North', frequency: '121.855' } });
    expect(v.flights[1].stand).toBeUndefined();
    expect(v.stands).toEqual({ count: 1, problem: null, aprons: true });
    expect(v.aprons).toEqual([{ name: 'Apron North', frequency: '121.855', online: true, on: true }]);
  });

  it('shows no apron frequency while the apron is not staffed, unless switched on by hand; same names stay apart', () => {
    const aprons = new ApronConfigService(new Db());
    aprons.save(
      'EDDF',
      {
        rules: [
          { name: 'Apron North', frequency: '121.855', stands: 'B*' },
          { name: 'Apron North', frequency: '121.900', stands: 'A*', color: '#ff8800' },
        ],
      },
      '1',
    );
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), undefined, aprons);
    state.setAutomation('EDDF', { sid: false, squawk: false });
    state.pluginConnected('EDDF', { send: () => undefined });
    state.handlePluginMessage('EDDF', { type: 'stands', path: 'x', content: 'STAND:EDDF:A1:N050.02.56.972:E008.34.14.956:30', error: '' });
    const at = { lat: 50 + 2 / 60 + 56.972 / 3600, lon: 8 + 34 / 60 + 14.956 / 3600 };
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['18'], arr: [] },
      online: [],
      flights: [{ ...DLH8EE, position: at }],
    });
    expect(state.view('EDDF').flights[0].apron).toBeUndefined();
    expect(state.view('EDDF').aprons).toHaveLength(2);
    expect(state.view('EDDF').aprons[1]).toMatchObject({ frequency: '121.900', online: false, on: false });
    state.handleUiMessage('EDDF', { type: 'settings', aprons: { '121.900': true } });
    expect(state.view('EDDF').flights[0].apron).toEqual({ name: 'Apron North', frequency: '121.900', color: '#ff8800' });
    expect(state.view('EDDF').aprons[0].on).toBe(false);
    state.handleUiMessage('EDDF', { type: 'settings', aprons: { '121.900': null } });
    expect(state.view('EDDF').flights[0].apron).toBeUndefined();
  });

  it('follows the active DEP runways of the snapshot', () => {
    const aprons = new ApronConfigService(new Db());
    aprons.save('EDDF', { rules: [{ name: 'South 25', frequency: '121.705', stands: 'A*', actDepRwy: '25C' }] }, '1');
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), undefined, aprons);
    state.setAutomation('EDDF', { sid: false, squawk: false });
    state.pluginConnected('EDDF', { send: () => undefined });
    state.handlePluginMessage('EDDF', { type: 'stands', path: 'x', content: 'STAND:EDDF:A1:N050.02.56.972:E008.34.14.956:30', error: '' });
    const at = { lat: 50 + 2 / 60 + 56.972 / 3600, lon: 8 + 34 / 60 + 14.956 / 3600 };
    const snapshot = (dep: string[]) =>
      state.handlePluginMessage('EDDF', {
        type: 'snapshot',
        airport: 'EDDF',
        runways: { dep, arr: [] },
        online: ['121.705'],
        flights: [{ ...DLH8EE, position: at }],
      });
    snapshot(['18']);
    expect(state.view('EDDF').flights[0].apron).toBeUndefined();
    snapshot(['25C', '18']);
    expect(state.view('EDDF').flights[0].apron?.name).toBe('South 25');
  });
});

describe('AirportStateService airport without config', () => {
  it('takes snapshots and loses its vSID config without throwing', () => {
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService());
    const link: PluginLink = { send: () => undefined };
    state.pluginConnected('EDDK', link, { cid: '111', callsign: 'EDDK_DEL' });
    expect(() =>
      state.handlePluginMessage('EDDK', {
        type: 'snapshot',
        airport: 'EDDK',
        runways: { dep: ['14L'], arr: [] },
        flights: [{ ...DLH8EE, origin: 'EDDK' }],
      }),
    ).not.toThrow();
    const eddf = JSON.parse(readFileSync(join(__dirname, '../../fixtures/eddf.json'), 'utf8')).EDDF;
    state.handlePluginMessage('EDDK', {
      type: 'vsid',
      ...NO_VSID_PLUGIN,
      path: 'x',
      files: [{ name: 'eddk.json', content: JSON.stringify({ EDDK: eddf }) }],
      aircraft: '',
      rnavList: '',
      error: '',
    });
    expect(state.view('EDDK').config.source).toBe('vsid');
    expect(() => state.pluginDisconnected('EDDK', link)).not.toThrow();
  });
});

describe('AirportStateService audit log', () => {
  it('logs ES commands under the controller of the UI action, automatic ones as system', async () => {
    const audit = new AuditLogService(mkdtempSync(join(tmpdir(), 'audit-')));
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), undefined, undefined, undefined, audit);
    state.setAutomation('EDDF', { sid: false });
    state.squawkGapMs = 0;
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link, { cid: '1000001', callsign: 'EDDF_DEL' });
    state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: PLUGIN_VERSION, squawkProviders: ['ccams'] });
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['18'], arr: [] },
      flights: [
        { ...DLH8EE, squawk: '1000', cleared: true, groundState: '' },
        { ...DLH8EE, callsign: 'BAW1' },
      ],
    });
    await actorContext.run({ cid: '1234567', name: 'Jane' }, () =>
      state.handleUiMessage('EDDF', { type: 'startup', callsign: 'DLH8EE', manual: true }),
    );
    await new Promise((r) => setTimeout(r, 10));
    // CCAMS sets the code later; the entry carries it instead of "ifr"
    const flights = [
      { ...DLH8EE, squawk: '1000', cleared: true, groundState: 'ST-UP' },
      { ...DLH8EE, callsign: 'BAW1', squawk: '2345' },
    ];
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights });
    state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['18'], arr: [] }, flights });

    const entries = audit.read(new Date().toISOString().slice(0, 10));
    const line = (e: AuditEntry) => [e.kind, e.by, e.callsign, e.action, e.value].filter(Boolean).join(' ');
    expect(entries.map(line)).toEqual([
      'link 1000001 master connected',
      'cmd 1234567 DLH8EE setGroundState ST-UP',
      'cmd system BAW1 assignSquawk 2345',
    ]);
    expect(entries[1]).toMatchObject({ name: 'Jane', ok: true });
  });

  it("passes DCL switch and Hoppie logon code to the master's plugin, never the code into the audit log", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'audit-'));
    const audit = new AuditLogService(dir);
    const state = new AirportStateService(new RulesService(testConfigs()), new CdmServerService(), undefined, undefined, undefined, audit);
    const plugin = fakePlugin(state);
    state.pluginConnected('EDDF', plugin.link, { cid: '111', callsign: 'EDDF_DEL' });
    const as = (cid: string, msg: Parameters<typeof state.handleUiMessage>[1]) =>
      actorContext.run({ cid }, () => state.handleUiMessage('EDDF', msg));
    expect(await as('111', { type: 'setDcl', on: true })).toEqual({ ok: true });
    expect(await as('111', { type: 'setHoppieLogon', code: 'secret42abc' })).toEqual({ ok: true });
    expect((await as('222', { type: 'setDcl', on: false })).error).toMatch(/plugin of EDDF_DEL/);
    expect(plugin.sent.map((c) => [c.action, c.value])).toEqual([
      ['dcl', 'on'],
      ['hoppieLogon', 'secret42abc'],
    ]);
    const day = new Date().toISOString().slice(0, 10);
    expect(audit.read(day).map((e) => e.action)).toContain('hoppieLogon');
    expect(JSON.stringify(audit.read(day))).not.toContain('secret42abc');
    expect(uiMessageSchema.safeParse({ type: 'setHoppieLogon', code: 'a b' }).success).toBe(false);
  });
});
