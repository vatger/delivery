import { describe, expect, it } from 'vitest';
import { CDM_PENDING_MS, type CdmPending, cdmPendingState, hhmm } from './cdm-pending';
import type { FlightView } from './protocol';

const cdm = (c: Partial<NonNullable<FlightView['cdm']>>) => c as FlightView['cdm'];
const tobt = (target: string): CdmPending => ({ kind: 'tobt', target, label: `TOBT ${target}`, since: 0 });

describe('cdmPendingState', () => {
  it('TOBT: waits for the value and for the CDM server', () => {
    expect(cdmPendingState(tobt('1230'), cdm({ tobt: '1200' }), 1000)).toBe('waiting');
    expect(cdmPendingState(tobt('1230'), cdm({ tobt: '1230', statusPending: true }), 1000)).toBe('waiting');
    expect(cdmPendingState(tobt('1230'), cdm({ tobt: '1230' }), 1000)).toBe('done');
  });
  it('TOBT now may land in the next minute, also over midnight', () => {
    expect(cdmPendingState(tobt('1259'), cdm({ tobt: '1300' }), 0)).toBe('done');
    expect(cdmPendingState(tobt('2359'), cdm({ tobt: '0000' }), 0)).toBe('done');
    expect(cdmPendingState(tobt('1259'), cdm({ tobt: '1301' }), 0)).toBe('waiting');
  });
  it('TOBT removed', () => {
    expect(cdmPendingState(tobt(''), cdm({ tobt: '1200' }), 0)).toBe('waiting');
    expect(cdmPendingState(tobt(''), cdm({}), 0)).toBe('done');
  });
  it('REA set and removed', () => {
    const rea = (target: string): CdmPending => ({ kind: 'rea', target, label: 'REA', since: 0 });
    expect(cdmPendingState(rea('REA'), cdm({ status: 'COMPLY' }), 0)).toBe('waiting');
    expect(cdmPendingState(rea('REA'), cdm({ status: 'REA' }), 0)).toBe('done');
    expect(cdmPendingState(rea(''), cdm({ status: 'REA' }), 0)).toBe('waiting');
    expect(cdmPendingState(rea(''), undefined, 0)).toBe('done');
  });
  it('new squawk: waits until the code differs from the one before', () => {
    const sqk: CdmPending = { kind: 'sqk', target: '1234', label: 'new squawk', since: 0 };
    expect(cdmPendingState(sqk, undefined, 0, '1234')).toBe('waiting');
    expect(cdmPendingState(sqk, undefined, 0, '2514')).toBe('done');
    expect(cdmPendingState(sqk, undefined, CDM_PENDING_MS + 1, '1234')).toBe('timeout');
  });
  it('gives up after the timeout', () => {
    expect(cdmPendingState(tobt('1230'), cdm({ tobt: '1200' }), CDM_PENDING_MS + 1)).toBe('timeout');
  });
  it('hhmm is UTC', () => {
    expect(hhmm(new Date('2026-11-24T07:05:00Z'))).toBe('0705');
  });
});
