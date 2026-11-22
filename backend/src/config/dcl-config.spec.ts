import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DclConfigService, dclPreviews, validateDcl } from './dcl-config.service';

const config = {
  texts: [
    { name: 'EDGG ACDM', airports: ['EDDF', 'EDDK'], text: 'CLRD TO <ades> VIA <sid> <atis> <vdgs> <startup_own> <rmk>' },
    { name: 'EDMM', airports: ['EDDP'], text: 'CLRD TO <ades> SQUAWK <assr>' },
  ],
  constants: { vdgs: 'REPORT TOBT AT VATS.IM/VDGS' },
};

describe('DCL texts', () => {
  it('accepts flight placeholders and constants', () => {
    expect(validateDcl(config)).toEqual([]);
  });

  it('rejects an airport in two texts, unknown placeholders and constants named like a flight field', () => {
    expect(
      validateDcl({
        texts: [
          { name: 'A', airports: ['EDDF'], text: 'CLRD TO <ades> ADT <aobtMDI>' },
          { name: 'B', airports: ['EDDF'], text: 'CLRD' },
        ],
        constants: { sid: 'X' },
      }),
    ).toEqual([
      'constant <sid> is already a flight placeholder',
      '"A": unknown placeholder <aobtMDI>',
      'EDDF is in "A" and "B"; an airport can have one text only',
    ]);
    expect(validateDcl({ texts: [{ name: 'A', airports: ['eddf'], text: 'X' }] })[0]).toMatch(/^text 1, airports, 0: ICAO/);
    expect(validateDcl({ texts: [{ name: ' ', airports: [], text: 'X' }] })).toEqual(['text 1, name: name is missing']);
  });

  it('previews each text with and without start-up', () => {
    expect(dclPreviews(config)[0]).toEqual({
      startup: 'CLRD TO EDDM VIA MARUN7F ATIS K REPORT TOBT AT VATS.IM/VDGS START-UP APPROVED',
      noStartup: 'CLRD TO EDDM VIA MARUN7F ATIS K REPORT TOBT AT VATS.IM/VDGS REPORT READY ON 121.900',
    });
  });

  it('fills <startup_own> with the own wording and refuses it inside', () => {
    const own = { texts: [{ ...config.texts[0], startup: 'GO', noStartup: 'CALL <freq_own>' }], constants: config.constants };
    expect(validateDcl(own)).toEqual([]);
    expect(dclPreviews(own)[0].startup).toMatch(/VDGS GO$/);
    expect(dclPreviews(own)[0].noStartup).toMatch(/VDGS CALL 121.900$/);
    expect(validateDcl({ texts: [{ ...own.texts[0], startup: '<startup_own> <x>' }], constants: config.constants })).toEqual([
      '"EDGG ACDM": unknown placeholder <x>',
      '"EDGG ACDM": the start-up texts cannot contain <startup_own>',
    ]);
  });

  it('adopts a TopSky line: own text, joins one with the same wording, never replaces one', () => {
    const texts = new DclConfigService(join(mkdtempSync(join(tmpdir(), 'delivery-dcl-')), 'dcl.json'));
    const line = 'CLRD TO <ades> ADT <aobtMDI> <startup_own>';
    expect(texts.adopt('EDDM', line)).toBe(true);
    expect(texts.adopt('EDDN', line)).toBe(true);
    expect(texts.adopt('EDDN', 'OTHER')).toBe(false);
    expect(texts.meta().config).toEqual({
      texts: [{ name: 'EDDM (TopSky)', airports: ['EDDM', 'EDDN'], text: 'CLRD TO <ades> ADT <aobtmdi> <startup_own>' }],
      constants: { aobtmdi: '' },
    });
  });

  it('saves, keeps the previous file and loads it again', () => {
    const dir = mkdtempSync(join(tmpdir(), 'delivery-dcl-'));
    const file = join(dir, 'dcl.json');
    const changed: string[][] = [];
    const texts = new DclConfigService(file);
    texts.changes.subscribe((icaos) => changed.push(icaos));
    expect(texts.textFor('EDDF')).toBeUndefined();
    texts.save(config, '111');
    texts.save({ texts: [config.texts[1]], constants: {} }, '222');
    expect(changed).toEqual([
      ['EDDF', 'EDDK', 'EDDP'],
      ['EDDF', 'EDDK', 'EDDP'],
    ]);
    expect(readdirSync(join(dir, 'dcl-history'))).toHaveLength(1);
    const again = new DclConfigService(file);
    expect(again.textFor('EDDF')).toBeUndefined();
    expect(again.textFor('EDDP')).toMatchObject({ name: 'EDMM', template: 'CLRD TO <ades> SQUAWK <assr>', constants: {} });
    expect(again.meta().updatedBy).toBe('222');
  });
});
