import { describe, expect, it } from 'vitest';
import { joinAircraftInfo, splitAircraftInfo } from './aircraft-info';

describe('aircraft info', () => {
  it('splits type, WTC and equipment', () => {
    expect(splitAircraftInfo('A320/M-SDE2E3FGHIJ1RWXY/LB1')).toEqual({
      type: 'A320',
      wtc: 'M',
      equipment: 'SDE2E3FGHIJ1RWXY/LB1',
    });
  });

  it.each(['A320/M-SDE2E3FGHIJ1RWXY/LB1', 'B744/H-S', 'C172/L', 'C172', 'H/B744/L', ''])('round-trips %j', (s) => {
    expect(joinAircraftInfo(splitAircraftInfo(s))).toBe(s);
  });
});
