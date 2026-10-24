export interface LatLon {
  lat: number;
  lon: number;
}

/** Parses ES sector file coordinates like "N050.01.52.800" / "E008.35.45.409" (deg.min.sec.millis). */
export function parseCoordinate(s: string): number {
  const m = /^([NSEW])(\d{3})\.(\d{2})\.(\d{2})\.(\d{3})$/.exec(s.trim());
  if (!m) throw new Error(`invalid coordinate "${s}"`);
  const [, hemi, deg, min, sec, ms] = m;
  const value = Number(deg) + Number(min) / 60 + (Number(sec) + Number(ms) / 1000) / 3600;
  return hemi === 'S' || hemi === 'W' ? -value : value;
}

/** Ray casting; the areas are a few hundred metres wide, so lat/lon can be treated as planar. */
export function pointInPolygon(p: LatLon, polygon: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.lat > p.lat !== b.lat > p.lat && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) {
      inside = !inside;
    }
  }
  return inside;
}
