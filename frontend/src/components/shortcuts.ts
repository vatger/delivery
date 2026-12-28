/** Single source for the help dialog and the footer hints. */
export const SHORTCUTS: { keys: string[]; label: string; footer?: string }[] = [
  { keys: ['↑', '↓'], label: 'Select flight (also J / K)', footer: 'Flight' },
  { keys: ['←', '→'], label: 'Select field: REQ, TOBT, RWY, SID, CFL, SQK, GND, RMK, note (← starts at the last)', footer: 'Field' },
  { keys: ['W'], label: 'vSID request (clearance, start-up, pushback, taxi, runway departure, none)' },
  {
    keys: ['⏎', 'F2'],
    label: 'On a field: edit it. Otherwise: clearance; on a cleared flight start-up, once started up revoke',
    footer: 'Edit / clearance',
  },
  { keys: ['Esc'], label: 'Leave field / close dialog', footer: 'Back' },
  { keys: ['0–9'], label: 'On CFL or SQK: start typing the value (CFL also with F or A, e.g. FL70, A50)' },
  { keys: ['R'], label: 'Runway, then SID', footer: 'Runway' },
  { keys: ['S'], label: 'SID of the current runway (Tab: change runway)', footer: 'SID' },
  { keys: ['A'], label: 'Initial climb (5000, A50, FL70)', footer: 'Climb' },
  { keys: ['Q'], label: 'Squawk – type a code, or ⏎ on empty for a new one', footer: 'Squawk' },
  { keys: ['G'], label: 'Ground state (any state, also back to none)' },
  { keys: ['P'], label: 'RMK – scratchpad, TopSky OP-TEXT2 (empty removes it)' },
  { keys: ['I'], label: 'Internal note – only in Delivery, all Delivery controllers see it, not in ES (empty removes it)' },
  { keys: ['C'], label: 'Clearance / revoke', footer: 'Clearance' },
  {
    keys: ['Shift+C', 'Shift+S'],
    label:
      'Pilot request, by the list the flight is in: Clearance → clearance request (top of Clearance); awaiting start-up → start-up request + ASRT now (CDM)',
  },
  {
    keys: ['U'],
    label:
      'Start-up dialog for a cleared flight (Enter approves, on a silent VDGS request through CDM with the frequency; O sets ST-UP only); in the clearance: start-up on / off',
    footer: 'Start-up',
  },
  { keys: ['V'], label: 'In the clearance, on a DCL request: send the pilot back to voice (R/T)' },
  { keys: ['M'], label: 'CDM menu: all CDM plugin functions (TSAC, de-icing, CTOT, CTOC …)', footer: 'CDM' },
  { keys: ['T'], label: 'CDM: TOBT now (Ready TOBT)', footer: 'TOBT now' },
  { keys: ['B'], label: 'CDM: edit TOBT (HHMM, empty removes it), also ⏎ on the TOBT field and in the clearance' },
  { keys: ['E'], label: 'CDM: ASRT + REA on / off' },
  { keys: ['N'], label: 'CDM: set REA (Shift+N: remove REA)' },
  { keys: ['X'], label: 'Show / hide flights with start-up given', footer: 'Start-up given' },
  { keys: ['F', '/'], label: 'Find callsign', footer: 'Find' },
  { keys: ['Shift+F'], label: 'ES flight plan: view and edit every field' },
  { keys: ['Home', 'End'], label: 'First / last flight' },
  { keys: ['L'], label: 'LVP on / off' },
  { keys: ['?'], label: 'This help', footer: 'Help' },
];
