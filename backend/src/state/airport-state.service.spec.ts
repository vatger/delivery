import { AirportConfigService } from '../config/airport-config.service';
import { PluginCommand, PluginFlight } from '../gateway/protocol';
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
function fakePlugin(state: AirportStateService, answer: (cmd: PluginCommand) => { ok: boolean; error?: string } = () => ({ ok: true })) {
  const sent: PluginCommand[] = [];
  const link: PluginLink = {
    send: (cmd) => {
      sent.push(cmd);
      queueMicrotask(() => state.handlePluginMessage('EDDF', { type: 'result', id: cmd.id, ...answer(cmd) }));
    },
  };
  return { link, sent };
}

describe('AirportStateService', () => {
  let state: AirportStateService;
  let cdm: CdmServerService;

  beforeEach(() => {
    cdm = new CdmServerService(); // not started: no polling, no network
    state = new AirportStateService(new RulesService(new AirportConfigService()), cdm);
    // Most tests count the commands sent for one action; automatic SIDs are covered in their own block.
    state.handleUiMessage('EDDF', { type: 'settings', autoSid: false });
  });

  function connect(answer?: Parameters<typeof fakePlugin>[1]) {
    const plugin = fakePlugin(state, answer);
    state.pluginConnected('EDDF', plugin.link);
    state.handlePluginMessage('EDDF', { type: 'sids', airport: 'EDDF', sids: [{ name: 'CINDY8S', rwy: '18' }, { name: 'MARUN9M', rwy: '25C' }] });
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

  describe('squawks', () => {
    const snapshot = (flights: PluginFlight[]) =>
      state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep: ['25C', '18'], arr: ['25R', '25L'] }, flights });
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
      state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: 'test', squawkProviders: providers });
      plugin.sent.length = 0;
      return plugin;
    }
    const asked = (plugin: ReturnType<typeof withProviders>) => plugin.sent.map((c) => [c.callsign, c.value]);

    it('asks CCAMS/TopSky for open flights without a code, one at a time', async () => {
      const plugin = withProviders(['ccams']);
      snapshot([DLH8EE, { ...DLH8EE, callsign: 'DLH2', squawk: '2000' }, { ...DLH8EE, callsign: 'DLH3', squawk: '1234' }, done]);
      expect(asked(plugin)).toEqual([['DLH8EE', 'ifr']]);
      await jest.advanceTimersByTimeAsync(999);
      expect(plugin.sent).toHaveLength(1); // still waiting for the gap
      await jest.advanceTimersByTimeAsync(1);
      expect(asked(plugin)).toEqual([['DLH8EE', 'ifr'], ['DLH2', 'ifr']]);
      await jest.advanceTimersByTimeAsync(5000);
      expect(plugin.sent).toHaveLength(2); // DLH3 has a code, DLH900 is cleared
    });

    it('asks again when no code arrived, at most three times', async () => {
      const plugin = withProviders(['ccams']); // the fake answers ok but the squawk stays empty, like CCAMS dropping it
      for (let i = 0; i < 5; i++) {
        snapshot([DLH8EE]);
        await jest.advanceTimersByTimeAsync(20_000);
      }
      expect(asked(plugin)).toEqual([['DLH8EE', 'ifr'], ['DLH8EE', 'ifr'], ['DLH8EE', 'ifr']]);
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

    it('can be switched off', async () => {
      const plugin = withProviders(['topsky']);
      await state.handleUiMessage('EDDF', { type: 'settings', autoSquawk: false });
      snapshot([DLH8EE]);
      expect(plugin.sent).toHaveLength(0);
      expect(state.view('EDDF').squawk).toEqual({ providers: ['topsky'], auto: false });
    });

    it('manual new code goes to the provider, refused when there is none', async () => {
      const plugin = withProviders(['ccams']);
      await state.handleUiMessage('EDDF', { type: 'settings', autoSquawk: false });
      expect(await state.handleUiMessage('EDDF', { type: 'assignSquawk', callsign: 'DLH8EE' })).toEqual({ ok: true });
      expect(plugin.sent.map((c) => c.action)).toEqual(['assignSquawk']);
      // a manual request is not repeated automatically later
      await state.handleUiMessage('EDDF', { type: 'settings', autoSquawk: true });
      snapshot([DLH8EE]);
      await jest.advanceTimersByTimeAsync(60_000);
      snapshot([DLH8EE]);
      expect(plugin.sent).toHaveLength(1);
      state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: 'test', squawkProviders: [] });
      expect((await state.handleUiMessage('EDDF', { type: 'assignSquawk', callsign: 'DLH8EE' })).error).toMatch(/CCAMS nor TopSky/);
    });
  });

  describe('automatic SIDs', () => {
    const snapshot = (flights: PluginFlight[], dep = ['25C', '18']) =>
      state.handlePluginMessage('EDDF', { type: 'snapshot', airport: 'EDDF', runways: { dep, arr: ['25R', '25L'] }, flights });
    const routes = (plugin: ReturnType<typeof connect>) => plugin.sent.filter((c) => c.action === 'setRoute').map((c) => `${c.callsign} ${c.value.split(' ')[0]}`);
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
      await state.handleUiMessage('EDDF', { type: 'settings', autoSid: true });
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

    it('can be switched off', async () => {
      const plugin = connect();
      plugin.sent.length = 0;
      snapshot([DLH8EE]);
      await jest.advanceTimersByTimeAsync(1000);
      expect(plugin.sent).toHaveLength(0);
      expect(state.view('EDDF').autoSid).toBe(false);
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
      state.handlePluginMessage('EDDF', { type: 'hello', airport: 'EDDF', version: 'test', squawkProviders: ['ccams'] });
      snapshot(true);
      plugin.sent.length = 0;
      await state.handleUiMessage('EDDF', { type: 'settings', autoSid: true });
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

  it('shows CDM server times, with locally set annotation values taking precedence', () => {
    connect();
    cdm.set('EDDF', new Map([['DLH8EE', { tobt: '1505', tsat: '1505', ttot: '1526', ctot: '1526', regulation: 'LB-VARNA-O', asrt: '1500' }]]));
    expect(state.view('EDDF').flights[0].cdm).toEqual({ tobt: '1505', tsat: '1505', ttot: '1526', ctot: '1526', regulation: 'LB-VARNA-O', asrt: '1500' });
    state.handlePluginMessage('EDDF', {
      type: 'snapshot',
      airport: 'EDDF',
      runways: { dep: ['25C', '18'], arr: ['25R', '25L'] },
      flights: [{ ...DLH8EE, cdm: '1502//////////' }],
    });
    expect(state.view('EDDF').flights[0].cdm).toMatchObject({ asrt: '1502', ctot: '1526' });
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

  it('ignores a disconnect of a connection that was already replaced', () => {
    const first = connect();
    connect();
    state.pluginDisconnected('EDDF', first.link);
    expect(state.view('EDDF').pluginConnected).toBe(true);
  });
});
