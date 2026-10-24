import { parseCoordinate, pointInPolygon } from './geo';

describe('parseCoordinate', () => {
  it('parses sector file notation', () => {
    expect(parseCoordinate('N050.01.52.800')).toBeCloseTo(50 + 1 / 60 + 52.8 / 3600, 9);
    expect(parseCoordinate('E008.35.45.409')).toBeCloseTo(8 + 35 / 60 + 45.409 / 3600, 9);
  });

  it('makes south and west negative', () => {
    expect(parseCoordinate('S033.56.00.000')).toBeLessThan(0);
    expect(parseCoordinate('W118.24.00.000')).toBeLessThan(0);
  });

  it('rejects garbage', () => {
    expect(() => parseCoordinate('50.1234')).toThrow();
  });
});

describe('pointInPolygon', () => {
  const square = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 1 },
    { lat: 1, lon: 1 },
    { lat: 1, lon: 0 },
  ];

  it('detects inside and outside', () => {
    expect(pointInPolygon({ lat: 0.5, lon: 0.5 }, square)).toBe(true);
    expect(pointInPolygon({ lat: 1.5, lon: 0.5 }, square)).toBe(false);
    expect(pointInPolygon({ lat: 0.5, lon: -0.1 }, square)).toBe(false);
  });
});
