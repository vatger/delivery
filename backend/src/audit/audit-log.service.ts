import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Subject } from 'rxjs';

/** ui: a controller's action in the flight list; cmd: a command to ES; dcl: a pilot's datalink message; link: plugin connections; admin: admin page saves */
export type AuditKind = 'ui' | 'cmd' | 'dcl' | 'link' | 'admin';

export interface AuditEntry {
  /** ISO time */
  t: string;
  airport?: string;
  kind: AuditKind;
  /** CID of the controller or admin, "system" for the backend's own actions (auto SID/squawk, DCL readback) */
  by: string;
  name?: string;
  callsign?: string;
  action: string;
  value?: string;
  ok?: boolean;
  error?: string;
}

export interface Actor {
  cid: string;
  name?: string;
}

/** Who caused what runs inside: set around a UI action, so every ES command it sends is logged with the controller. */
export const actorContext = new AsyncLocalStorage<Actor>();

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** text comes from browsers and plugins: one entry, and what one person can write per day, must not fill the disk */
const MAX_TEXT = 2000;
const MAX_DAY_BYTES = 20 * 1024 * 1024;

/**
 * Audit log: {DATA_DIR}/logs/YYYY-MM-DD.jsonl, one JSON entry per line, UTC days. Files older than
 * LOG_RETENTION_DAYS (default 30) are deleted at start and at each day change.
 */
@Injectable()
export class AuditLogService {
  private readonly log = new Logger(AuditLogService.name);
  private readonly dir: string;
  private readonly retentionDays: number;
  private day?: string;
  /** bytes written today, by who caused them */
  private written = new Map<string, number>();
  /** every new entry, for the live view */
  readonly entries = new Subject<AuditEntry>();

  constructor(@Optional() dir?: string, @Optional() retentionDays?: number) {
    this.dir = dir ?? resolve(process.env.DATA_DIR ?? resolve(__dirname, '../../data'), 'logs');
    this.retentionDays = retentionDays ?? (Number(process.env.LOG_RETENTION_DAYS) || 30);
    this.prune();
  }

  /** Appends an entry; by and name come from the current actor unless given. Never throws: the log must not stop the app. */
  write(e: Omit<AuditEntry, 't' | 'by'> & { by?: string }, now = new Date()) {
    const actor = actorContext.getStore();
    const full: AuditEntry = { t: now.toISOString(), by: actor?.cid ?? 'system', ...(actor?.name && { name: actor.name }), ...e };
    const entry = Object.fromEntries(
      Object.entries(full).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, MAX_TEXT) : v]),
    ) as unknown as AuditEntry;
    const line = `${JSON.stringify(entry)}\n`;
    const day = entry.t.slice(0, 10);
    try {
      if (day !== this.day) {
        mkdirSync(this.dir, { recursive: true });
        this.day = day;
        this.written.clear();
        this.prune(now);
      }
      const before = this.written.get(entry.by) ?? 0;
      if (before > MAX_DAY_BYTES) return;
      this.written.set(entry.by, before + Buffer.byteLength(line));
      if (before + Buffer.byteLength(line) > MAX_DAY_BYTES)
        this.log.warn(`audit log: ${entry.by} reached today's limit, nothing more is logged`);
      appendFileSync(join(this.dir, `${day}.jsonl`), line);
    } catch (err) {
      this.log.error(`audit log not written: ${(err as Error).message}`);
    }
    this.entries.next(entry);
  }

  /** Stored days, newest first, with their file size. */
  days(): { day: string; bytes: number }[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => DAY.test(f.slice(0, -6)) && f.endsWith('.jsonl'))
      .map((f) => ({ day: f.slice(0, -6), bytes: statSync(join(this.dir, f)).size }))
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  /** Path of a day's file, undefined for a bad day or none stored. */
  file(day: string): string | undefined {
    const f = join(this.dir, `${day}.jsonl`);
    return DAY.test(day) && existsSync(f) ? f : undefined;
  }

  read(day: string): AuditEntry[] {
    const f = this.file(day);
    if (!f) return [];
    return readFileSync(f, 'utf8')
      .split('\n')
      .flatMap((line) => {
        try {
          return line ? [JSON.parse(line) as AuditEntry] : [];
        } catch {
          return []; // a line cut off by a crash
        }
      });
  }

  private prune(now = new Date()) {
    if (!existsSync(this.dir)) return;
    const oldest = new Date(now.getTime() - this.retentionDays * DAY_MS).toISOString().slice(0, 10);
    for (const { day } of this.days())
      if (day < oldest)
        try {
          unlinkSync(join(this.dir, `${day}.jsonl`));
        } catch (err) {
          this.log.warn(`old audit log ${day} not deleted: ${(err as Error).message}`);
        }
  }
}
