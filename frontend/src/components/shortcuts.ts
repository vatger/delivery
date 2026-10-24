/** Single source for the help dialog and the footer hints. */
export const SHORTCUTS: { keys: string[]; label: string; footer?: string }[] = [
  { keys: ['↑', '↓'], label: 'Select flight (also J / K)', footer: 'Flight' },
  { keys: ['←', '→'], label: 'Select field: RWY, SID, CFL, SQK', footer: 'Field' },
  { keys: ['⏎'], label: 'On a field: edit it. Otherwise: clearance (revoke on a cleared flight)', footer: 'Edit / clearance' },
  { keys: ['Esc'], label: 'Leave field / close dialog', footer: 'Back' },
  { keys: ['0–9'], label: 'On CFL or SQK: start typing the value' },
  { keys: ['R'], label: 'Runway, then SID', footer: 'Runway' },
  { keys: ['S'], label: 'SID of the current runway (Tab: change runway)', footer: 'SID' },
  { keys: ['A'], label: 'Initial climb (5000, A50, FL70)', footer: 'Climb' },
  { keys: ['Q'], label: 'Squawk – type a code, or ⏎ on empty for a new one', footer: 'Squawk' },
  { keys: ['C'], label: 'Clearance / revoke', footer: 'Clearance' },
  { keys: ['X'], label: 'Show / hide cleared flights', footer: 'Cleared' },
  { keys: ['F', '/'], label: 'Find callsign', footer: 'Find' },
  { keys: ['Home', 'End'], label: 'First / last flight' },
  { keys: ['L'], label: 'LVP on / off' },
  { keys: ['?'], label: 'This help', footer: 'Help' },
];
