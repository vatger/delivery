/** ES aircraft info `TYPE/WTC-EQUIPMENT` (e.g. `A320/M-SDE2E3FGHIJ1RWXY/LB1`) as separate fields. */
export interface AircraftInfo {
  type: string;
  wtc: string;
  equipment: string;
}

export function splitAircraftInfo(s: string): AircraftInfo {
  const m = /^([^/]*)\/([A-Z])-(.*)$/i.exec(s);
  if (m) return { type: m[1], wtc: m[2], equipment: m[3] };
  // not the usual shape: keep everything after the type, so nothing is lost on save
  const [type, ...rest] = s.split('/');
  return { type, wtc: '', equipment: rest.join('/') };
}

export function joinAircraftInfo({ type, wtc, equipment }: AircraftInfo): string {
  if (wtc) return `${type}/${wtc}${equipment ? `-${equipment}` : ''}`;
  return equipment ? `${type}/${equipment}` : type;
}
