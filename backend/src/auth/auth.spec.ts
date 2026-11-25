import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROVIDERS } from './auth.controller';
import { cookies, SESSION_MS, sessionOf, signSession, verifySession } from './session';
import { TokenStore } from './token-store';
import { depAtis, parseAtis, parseControllers, VatsimFeedService } from './vatsim-feed.service';

describe('login providers', () => {
  it('read the CID, name and rating out of each userinfo format', () => {
    expect(PROVIDERS.vatger.profile({ id: 1234567, fullname: 'Max Mustermann', rating_atc_short: 'C1' })).toEqual({
      id: 1234567,
      name: 'Max Mustermann',
      rating: 'C1',
    });
    expect(
      PROVIDERS.vatsim.profile({
        data: { cid: '1234567', personal: { name_full: 'Max Mustermann' }, vatsim: { rating: { short: 'C1' } } },
      }),
    ).toEqual({
      id: '1234567',
      name: 'Max Mustermann',
      rating: 'C1',
    });
    expect(PROVIDERS.vatsim.profile({})).toEqual({ id: undefined, name: undefined, rating: undefined });
  });
});

describe('session cookie', () => {
  const user = { cid: '1234567', name: 'Test User' };

  it('round-trips and expires', () => {
    const v = signSession(user, 0, 's');
    expect(verifySession(v, 1000, 's')).toEqual(user);
    expect(verifySession(v, SESSION_MS + 1, 's')).toBeUndefined();
  });

  it('rejects a changed payload or another secret', () => {
    const [, sig] = signSession(user, 0, 's').split('.');
    const forged = Buffer.from(JSON.stringify({ cid: '1', name: 'x', exp: 1e15 })).toString('base64url');
    expect(verifySession(`${forged}.${sig}`, 0, 's')).toBeUndefined();
    expect(verifySession(signSession(user, 0, 'other'), 0, 's')).toBeUndefined();
    expect(verifySession('garbage', 0, 's')).toBeUndefined();
  });

  it('reads a malformed cookie raw instead of throwing', () => {
    const req = { headers: { cookie: 'x=%; delivery_session=a%2Eb' } } as import('node:http').IncomingMessage;
    expect(cookies(req)).toEqual({ x: '%', delivery_session: 'a.b' });
    expect(sessionOf(req)).toBeUndefined();
  });
});

describe('LOCAL_CID', () => {
  // session.ts reads LOCAL_CID when it loads, so each case loads a fresh copy
  const load = (cid?: string): typeof import('./session') => {
    const before = process.env.LOCAL_CID;
    process.env.LOCAL_CID = cid ?? '';
    try {
      let mod!: typeof import('./session');
      jest.isolateModules(() => {
        mod = require('./session');
      });
      return mod;
    } finally {
      process.env.LOCAL_CID = before;
    }
  };
  const noCookie = { headers: {} } as import('node:http').IncomingMessage;

  it('logs everyone without a session in as that CID, as admin', () => {
    const s = load('1234567');
    expect(s.sessionOf(noCookie)).toEqual({ cid: '1234567', name: 'Local 1234567' });
    expect(s.isAdmin('1234567')).toBe(true);
    expect(s.isAdmin('7654321')).toBe(false);
  });

  it('changes nothing when not set, and refuses a CID that is not a number', () => {
    expect(load().sessionOf(noCookie)).toBeUndefined();
    expect(() => load('me')).toThrow('LOCAL_CID must be a numeric VATSIM CID');
  });

  it('refuses LOCAL_CID and DEV_LOGIN in production (the Docker image)', () => {
    const { NODE_ENV, DEV_LOGIN } = process.env;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => load('1234567')).toThrow('refused with NODE_ENV=production');
      process.env.DEV_LOGIN = '1';
      expect(() => load()).toThrow('refused with NODE_ENV=production');
      process.env.DEV_LOGIN = '';
      expect(load().sessionOf(noCookie)).toBeUndefined();
    } finally {
      process.env.NODE_ENV = NODE_ENV;
      process.env.DEV_LOGIN = DEV_LOGIN;
    }
  });
});

describe('plugin tokens', () => {
  it('maps a token to its CID, survives a restart, and a new token revokes the old', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'delivery-tok-')), 'tokens.json');
    const store = new TokenStore(file);
    const t1 = store.create('111');
    expect(store.cidFor(t1)).toBe('111');
    const t2 = store.create('111');
    expect(store.cidFor(t1)).toBeUndefined();
    expect(new TokenStore(file).cidFor(t2)).toBe('111');
    store.revoke('111');
    expect(store.cidFor(t2)).toBeUndefined();
  });
});

describe('VATSIM feed check', () => {
  const feed = new VatsimFeedService();
  feed.setControllers(
    parseControllers({
      controllers: [
        { cid: 111, callsign: 'EDDF_DEL', facility: 2 },
        { cid: 222, callsign: 'EDDF_OBS', facility: 0 },
      ],
    }),
  );

  it('confirms only the matching controller callsign', () => {
    expect(feed.blockReason('111', 'EDDF_DEL')).toBeUndefined();
    expect(feed.blockReason('111', 'EDDF_GND')).toMatch(/not online as controller EDDF_GND/);
    expect(feed.blockReason('222', 'EDDF_OBS')).toMatch(/not online/);
    expect(feed.blockReason('111', undefined)).toMatch(/no callsign/);
  });

  it('lets writes through when the feed is stale', () => {
    expect(feed.blockReason('999', 'EDDF_DEL', Date.now() + 6 * 60_000)).toBeUndefined();
  });
});

describe('ATIS from the VATSIM feed', () => {
  const atis = parseAtis({
    atis: [
      { callsign: 'EDDF_A_ATIS', atis_code: 'm' },
      { callsign: 'EDDF_D_ATIS', atis_code: 'L' },
      { callsign: 'EDDM_ATIS', atis_code: null, text_atis: ['MUENCHEN INFORMATION Q', 'TIME 1020'] },
      { callsign: 'EDDK_ATIS' },
      { callsign: 'EDDF_TWR', atis_code: 'X' },
      { atis_code: 'Z' },
    ],
  });

  it('splits DEP / ARR, falls back to the text and skips non-ATIS callsigns', () => {
    expect(atis.get('EDDF')).toEqual([
      { callsign: 'EDDF_D_ATIS', code: 'L', kind: 'DEP', text: [] },
      { callsign: 'EDDF_A_ATIS', code: 'M', kind: 'ARR', text: [] },
    ]);
    expect(atis.get('EDDM')).toEqual([{ callsign: 'EDDM_ATIS', code: 'Q', kind: null, text: ['MUENCHEN INFORMATION Q', 'TIME 1020'] }]);
    expect(atis.get('EDDK')).toEqual([{ callsign: 'EDDK_ATIS', code: null, kind: null, text: [] }]);
    expect([...atis.keys()]).toEqual(['EDDF', 'EDDM', 'EDDK']);
  });

  it('picks the DEP letter, else the combined one', () => {
    expect(depAtis(atis.get('EDDF')!)).toBe('L');
    expect(depAtis(atis.get('EDDM')!)).toBe('Q');
    expect(depAtis([{ callsign: 'EDDF_A_ATIS', code: 'M', kind: 'ARR', text: [] }])).toBeUndefined();
  });
});
