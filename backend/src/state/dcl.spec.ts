import { cldMessage, clearanceText, dclTemplate, fsmMessage, parseCpdlc, parseDclRequest, parsePoll } from './dcl';

describe('parsePoll', () => {
  it('splits a poll answer, with and without message ids', () => {
    expect(parsePoll('ok {10238492 aca224 telex {REQUEST PREDEP CLEARANCE}} {ACA765 cpdlc {/data2/1/3/N/WILCO}}')).toEqual([
      { from: 'ACA224', type: 'telex', packet: 'REQUEST PREDEP CLEARANCE' },
      { from: 'ACA765', type: 'cpdlc', packet: '/data2/1/3/N/WILCO' },
    ]);
  });

  it('returns nothing for empty answers and errors', () => {
    expect(parsePoll('ok')).toEqual([]);
    expect(parsePoll('error {callsign already in use}')).toEqual([]);
  });
});

describe('parseDclRequest', () => {
  it('reads the classic format, remarks optional', () => {
    expect(parseDclRequest('REQUEST PREDEP CLEARANCE DLH4HK A320 TO EKCH AT EDDF STAND V155 ATIS K HELLO')).toEqual({
      callsign: 'DLH4HK',
      acftType: 'A320',
      dest: 'EKCH',
      origin: 'EDDF',
      stand: 'V155',
      atis: 'K',
      remarks: 'HELLO',
      telex: false,
    });
    expect(parseDclRequest('REQUEST PREDEP CLEARANCE ACA224 A20N TO KBOS AT CYYZ STAND 124 ATIS B')).toMatchObject({ remarks: undefined });
  });

  it('switches to telex replies for "@@@" and ARINC 623 requests', () => {
    expect(parseDclRequest('REQUEST PREDEP CLEARANCE DLH4HK A320 TO EKCH AT EDDF STAND V155 ATIS K @@@')).toMatchObject({
      telex: true,
      remarks: undefined,
    });
    expect(parseDclRequest('RCD 000\r\nABC123-EDDF-GATE 22-ESSA\r\nATIS P\r\n-TYP/A320\r\n-RMK/HELLO')).toEqual({
      callsign: 'ABC123',
      origin: 'EDDF',
      stand: '22',
      dest: 'ESSA',
      atis: 'P',
      acftType: 'A320',
      remarks: 'HELLO',
      telex: true,
    });
  });

  it('ignores other telexes', () => {
    expect(parseDclRequest('CDA 1314 260215 EDDF PDC 001')).toBeUndefined();
  });
});

describe('parseCpdlc', () => {
  it('reads id, reference, attribute and text', () => {
    expect(parseCpdlc('/data2/5/3/N/wilco')).toEqual({ min: 5, mrn: 3, ra: 'N', text: 'WILCO' });
    expect(parseCpdlc('/data2/2//Y/REQUEST FL250')).toEqual({ min: 2, mrn: undefined, ra: 'Y', text: 'REQUEST FL250' });
    expect(parseCpdlc('hello')).toBeUndefined();
  });
});

describe('clearance messages', () => {
  const now = new Date('2026-10-25T13:14:00Z');
  const data = { dest: 'EKCH', rwy: '25C', sid: 'MARUN9M', squawk: '2514', frequency: '121.900', atis: 'K' };

  // TopSkyCPDLC.txt as in the EDGG and EDMM packages (2026-10/11)
  const edgg = [
    '[DCL]',
    '// ****************** ACDM + own freq ******************',
    'DCL:EDDF,EDDL,EDDS,EDDK:SID:CLRD TO <ades> OFF <drwy> VIA <sid> SQUAWK <assr> NEXT FREQ <freq_own> <atis> REPORT TOBT AT VATS.IM/VDGS <startup_own> ACC TSAT <rmk>',
    'DCL:EDDG,EDDR:SID:CLRD TO <ades> OFF <drwy> VIA <sid> SQUAWK <assr> NEXT FREQ <freq_own> <atis> REPORT EOBT AT VATS.IM/VDGS <startup_own> <rmk>',
  ].join('\r\n');
  const edmm =
    'DCL:EDDM,EDDN,EDDP:SID:CLRD TO <ades> OFF <drwy> VIA <sid> SQUAWK <assr> ADT <aobtMDI> NEXT FREQUENCY <freq_own> <atis> REQ STARTUP ACC EOBT OR CTOT ON <freq_own> <rmk>';

  it('picks the DCL line listing the airport', () => {
    expect(dclTemplate(edgg, 'EDDK')).toMatch(/^CLRD TO <ades> .* ACC TSAT <rmk>$/);
    expect(dclTemplate(edgg, 'EDDG')).toContain('REPORT EOBT');
    expect(dclTemplate(edgg, 'EDDP')).toBeUndefined();
    expect(dclTemplate(edmm, 'EDDP')).toContain('ADT <aobtMDI>');
  });

  it('fills the template, fields we do not know stay empty', () => {
    const eddf = dclTemplate(edgg, 'EDDF')!;
    expect(clearanceText(eddf, { ...data, startup: true })).toBe(
      'CLRD TO EKCH OFF 25C VIA MARUN9M SQUAWK 2514 NEXT FREQ 121.900 ATIS K REPORT TOBT AT VATS.IM/VDGS START-UP APPROVED ACC TSAT',
    );
    expect(clearanceText(eddf, { ...data, atis: undefined, startup: false, remarks: 'EXPECT DELAY' })).toBe(
      'CLRD TO EKCH OFF 25C VIA MARUN9M SQUAWK 2514 NEXT FREQ 121.900 REPORT TOBT AT VATS.IM/VDGS REPORT READY ON 121.900 ACC TSAT EXPECT DELAY',
    );
    expect(clearanceText(dclTemplate(edmm, 'EDDP')!, { ...data, startup: true })).toBe(
      'CLRD TO EKCH OFF 25C VIA MARUN9M SQUAWK 2514 ADT NEXT FREQUENCY 121.900 ATIS K REQ STARTUP ACC EOBT OR CTOT ON 121.900',
    );
  });

  it('reports ready on the next frequency and takes the text without start-up', () => {
    const tpl = 'CLRD TO <ades> <startup_next>';
    expect(clearanceText(tpl, { ...data, startup: true, nextFrequency: '121.855' })).toBe('CLRD TO EKCH START-UP APPROVED');
    expect(clearanceText(tpl, { ...data, startup: false, nextFrequency: '121.855' })).toBe('CLRD TO EKCH REPORT READY ON 121.855');
    expect(clearanceText(tpl, { ...data, startup: false })).toBe('CLRD TO EKCH REPORT READY ON 121.900');
    expect(clearanceText('clrd to <ades> <vdgs>', { ...data, startup: true }, { vdgs: 'vats.im' })).toBe('CLRD TO EKCH VATS.IM');
    const texts = { textNoStartup: 'CLRD TO <ades> STANDBY' };
    expect(clearanceText(tpl, { ...data, startup: true }, {}, texts)).toBe('CLRD TO EKCH START-UP APPROVED');
    expect(clearanceText(tpl, { ...data, startup: false }, {}, texts)).toBe('CLRD TO EKCH STANDBY');
  });

  it('puts the TopSky headers in front, line breaks only for telex', () => {
    expect(cldMessage('EDDF', 'DLH4HK', 7, 'CLRD TO EKCH', false, now)).toBe('CLD 1314 261025 EDDF PDC 007 DLH4HK CLRD TO EKCH');
    expect(fsmMessage('EDDF', 'DLH4HK', ['RCD RECEIVED', 'STANDBY'], true, now)).toBe(
      'FSM 1314 261025 EDDF DLH4HK\r\nRCD RECEIVED\r\nSTANDBY',
    );
  });
});
