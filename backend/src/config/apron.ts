import { z } from 'zod';
import { distanceM, LatLon, parseCoordinate, pointInPolygon } from '../rules/geo';

// Which apron frequency a departure is handed to, by its stand. Kept apart from the vSID SID config, so it stays
// when the SID rules come live from the controller's vSID folder.
//
// { "rules": [ { "name": "Apron North", "frequency": "121.855", "stands": "A*,B*,C1-C9" } ] }
// stands: comma-separated stand names; "*" at the end matches a prefix, "C1-C9" a numeric range with the same prefix.
// The first matching rule wins. Optional "color": "#ff8800" colours the frequency in the flight list.
// Rules are told apart by their position, so two rules may share a name.

export const apronSchema = z
  .object({
    rules: z.array(
      z
        .object({
          name: z.string().min(1),
          frequency: z.string().regex(/^1[1-3]\d\.\d{3}$/, 'frequency like 121.855'),
          stands: z.string().min(1),
          color: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/, 'color like #ff8800')
            .optional(),
        })
        .strict(),
    ),
  })
  .strict();

export type ApronConfig = z.infer<typeof apronSchema>;
export type ApronRule = ApronConfig['rules'][number];

function standMatches(pattern: string, stand: string): boolean {
  if (pattern.endsWith('*')) return stand.startsWith(pattern.slice(0, -1));
  const range = /^([A-Z]*)(\d+)-([A-Z]*)(\d+)$/.exec(pattern);
  if (range) {
    const m = /^([A-Z]*)(\d+)$/.exec(stand);
    const prefix = range[1];
    return !!m && m[1] === prefix && (range[3] === '' || range[3] === prefix) && +m[2] >= +range[2] && +m[2] <= +range[4];
  }
  return pattern === stand;
}

/**
 * The apron a stand is handed to: its rule if that apron is staffed (on), else the first rule of the config (the
 * apron covering the others) if staffed, else none.
 */
export function apronFor(
  config: ApronConfig | undefined,
  stand: string | undefined,
  on: (index: number) => boolean = () => true,
): ApronRule | undefined {
  if (!config || !stand) return undefined;
  const s = stand.toUpperCase();
  const i = config.rules.findIndex((r) =>
    r.stands
      .toUpperCase()
      .split(',')
      .some((p) => standMatches(p.trim(), s)),
  );
  if (i < 0) return undefined;
  if (on(i)) return config.rules[i];
  return on(0) ? config.rules[0] : undefined;
}

/** A GRP stand: a point with radius, or a polygon. */
export type Stand = { name: string } & ({ pos: LatLon; radius: number } | { polygon: LatLon[] });

/**
 * GRP's GRpluginStands.txt for one airport. A stand is "STAND:EDDF:A1:N050.02.56.972:E008.34.14.956:30" (centre and
 * radius in metres) or "STAND:EDDF:A54" followed by "COORD:N050.02.49.909:E008.33.51.247" lines (polygon).
 * Coordinates may also be decimal degrees ("COORD:48.356429:11.781248", as at EDDM).
 */
export function parseStands(content: string, icao: string): Stand[] {
  const out: Stand[] = [];
  let polygon: { name: string; polygon: LatLon[] } | undefined;
  const close = () => {
    if (polygon && polygon.polygon.length >= 3) out.push(polygon);
    polygon = undefined;
  };
  const parseCoord = (s: string) => (/^-?\d+(\.\d+)?$/.test(s.trim()) ? Number(s) : parseCoordinate(s));
  for (const line of content.split(/\r?\n/)) {
    const p = line.trim().split(':');
    try {
      if (p[0] === 'COORD' && polygon) polygon.polygon.push({ lat: parseCoord(p[1]), lon: parseCoord(p[2]) });
      else if (p[0] === 'STAND') {
        close();
        if (p[1]?.toUpperCase() !== icao) continue;
        if (p.length === 3) polygon = { name: p[2].toUpperCase(), polygon: [] };
        else if (p.length >= 6)
          out.push({
            name: p[2].toUpperCase(),
            pos: { lat: parseCoord(p[3]), lon: parseCoord(p[4]) },
            radius: Number(p[5]) || 0,
          });
      }
    } catch {
      // a malformed stand must not cost the others
      polygon = undefined;
    }
  }
  close();
  return out;
}

/** The stand the aircraft stands on: a polygon containing it, else the nearest point stand whose radius contains it. */
export function standAt(stands: Stand[], pos: LatLon | undefined): string | undefined {
  if (!pos) return undefined;
  let best: { name: string; d: number } | undefined;
  for (const s of stands) {
    const d = 'polygon' in s ? (pointInPolygon(pos, s.polygon) ? 0 : Infinity) : distanceM(s.pos, pos);
    if (d <= ('polygon' in s ? 0 : s.radius) && (!best || d < best.d)) best = { name: s.name, d };
  }
  return best?.name;
}
