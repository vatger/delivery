import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLogService, actorContext } from './audit-log.service';

describe('AuditLogService', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'audit-'));

  it('appends one line per entry to the day file, with the current actor or system', () => {
    const audit = new AuditLogService(dir());
    const seen: string[] = [];
    audit.entries.subscribe((e) => seen.push(e.by));
    const now = new Date('2026-11-23T21:11:12Z');
    audit.write({ airport: 'EDDF', kind: 'cmd', callsign: 'DLH964', action: 'setRoute', value: 'X' }, now);
    actorContext.run({ cid: '1234567', name: 'Jane' }, () =>
      audit.write({ airport: 'EDDF', kind: 'cmd', callsign: 'DLH964', action: 'setGroundState', value: 'ST-UP', ok: true }, now),
    );
    expect(audit.days()).toEqual([{ day: '2026-11-23', bytes: expect.any(Number) }]);
    expect(audit.read('2026-11-23')).toEqual([
      { t: '2026-11-23T21:11:12.000Z', by: 'system', airport: 'EDDF', kind: 'cmd', callsign: 'DLH964', action: 'setRoute', value: 'X' },
      expect.objectContaining({ by: '1234567', name: 'Jane', action: 'setGroundState', ok: true }),
    ]);
    expect(seen).toEqual(['system', '1234567']);
  });

  it('skips broken lines and refuses bad day names', () => {
    // the constructor prunes against the real clock: pin it, or 2026-11-23 ages out
    jest.useFakeTimers({ now: new Date('2026-11-24T00:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    const d = dir();
    writeFileSync(join(d, '2026-11-23.jsonl'), '{"t":"x","by":"system","kind":"cmd","action":"a"}\n{"t":');
    const audit = new AuditLogService(d);
    expect(audit.read('2026-11-23')).toHaveLength(1);
    expect(audit.read('../tokens')).toEqual([]);
    expect(audit.file('../../etc/passwd')).toBeUndefined();
    jest.useRealTimers();
  });

  it('deletes days older than the retention at start and at a day change', () => {
    // the constructor prunes against the real clock: pin it, or the test breaks when 2026-10-25 ages out
    jest.useFakeTimers({ now: new Date('2026-11-24T00:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'setImmediate'] });
    const d = dir();
    for (const day of ['2026-10-01', '2026-10-25', '2026-11-20']) writeFileSync(join(d, `${day}.jsonl`), '');
    const audit = new AuditLogService(d, 30);
    audit.write({ kind: 'link', action: 'master connected' }, new Date('2026-11-24T00:00:00Z'));
    expect(readdirSync(d).sort()).toEqual(['2026-10-25.jsonl', '2026-11-20.jsonl', '2026-11-24.jsonl']);
    jest.useRealTimers();
  });
});
