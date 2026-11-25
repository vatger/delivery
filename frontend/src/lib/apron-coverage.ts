export interface CoverageRule {
  stands: string;
}

/** Mirrors backend/src/config/apron.ts standMatches: prefix with *, numeric range B1-B20, or a plain name. */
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

/** Index of the first rule that covers each stand, or -1 (the first matching rule wins, like in the backend). */
export function coverage(rules: CoverageRule[], stands: string[]): { stand: string; rule: number }[] {
  return stands.map((stand) => ({
    stand,
    rule: rules.findIndex((r) =>
      r.stands
        .toUpperCase()
        .split(',')
        .some((p) => standMatches(p.trim(), stand.toUpperCase())),
    ),
  }));
}
