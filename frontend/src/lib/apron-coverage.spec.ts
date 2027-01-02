import { describe, expect, it } from 'vitest';
import { coverage } from './apron-coverage';

describe('coverage', () => {
  it('lets the first matching rule win and finds stands without a rule', () => {
    const rules = [{ stands: 'A*,B1-B20' }, { stands: 'B5,C1' }, { stands: 'v107' }];
    const c = Object.fromEntries(coverage(rules, ['A1', 'B5', 'B21', 'C1', 'V107', 'Z9']).map((x) => [x.stand, x.rule]));
    expect(c).toEqual({ A1: 0, B5: 0, B21: -1, C1: 1, V107: 2, Z9: -1 });
  });
});
