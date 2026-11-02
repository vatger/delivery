import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_MS, signSession, verifySession } from './session';
import { TokenStore } from './token-store';
import { parseControllers, VatsimFeedService } from './vatsim-feed.service';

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
