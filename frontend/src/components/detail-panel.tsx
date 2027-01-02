import { deIceLabel, formatAltitude, REASON_LABEL, type Row, STATUS_COLOR, STATUS_LABEL } from '@/lib/flight-status';
import type { Candidate } from '@/lib/protocol';
import { cn } from '@/lib/utils';

/** Everything about the selected flight that does not fit into one row. A click on a variant writes it to ES. */
export function DetailPanel({ row, transAlt, onPick }: { row?: Row; transAlt: number; onPick(row: Row, c: Candidate): void }) {
  if (!row) {
    return <div className="border-t px-4 py-3 text-sm text-muted-foreground">No flight selected – arrow keys or click.</div>;
  }
  const f = row.flight;
  const { candidates, rejected } = f.suggestion;
  const shown = candidates.slice(0, 6);

  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-8 gap-y-2 border-t px-4 py-3 text-sm">
      <div className="space-y-1.5">
        <div className="flex items-baseline gap-3">
          <span className="font-mono text-base font-semibold" title={f.airline?.name}>
            {f.callsign}
          </span>
          {f.airline?.telephony && <span className="text-xs font-medium">{f.airline.telephony}</span>}
          <span className={cn('text-xs font-medium', STATUS_COLOR[row.status].text)}>{STATUS_LABEL[row.status]}</span>
          <span className="text-muted-foreground">
            {f.origin} → {f.dest}
            {f.destName && ` (${f.destName})`} · FL{Math.round(f.rfl / 100)}
            {f.eobt && ` · EOBT ${f.eobt}`}
            {f.cdm &&
              ` · ${(['tobt', 'tsat', 'ttot', 'asrt', 'ctot'] as const)
                .filter((k) => f.cdm?.[k])
                .map((k) => `${k.toUpperCase()} ${f.cdm![k]}`)
                .join(' · ')}`}
            {f.cdm?.regulation && ` (${f.cdm.regulation})`}
            {deIceLabel(f.cdm) && ` · DE-ICE ${deIceLabel(f.cdm)}`}
            {f.cdm?.status && ` · CDM ${f.cdm.status}`}
          </span>
        </div>
        <p className="font-mono text-xs leading-relaxed break-words text-muted-foreground">{f.route || '–'}</p>
        <p className="text-xs text-muted-foreground">
          {f.acftInfo || f.acftType} · {f.engineCount}× {f.engineType} · {f.rnav ? 'RNAV' : 'non-RNAV'}
          {f.groundState && ` · ${f.groundState}`}
          {f.stand && ` · stand ${f.stand}`}
          {f.apron && ` · ${f.apron.name} ${f.apron.frequency}`}
          {f.dcl && ` · DCL ${f.dcl.answer ?? f.dcl.status}`}
          {row.current && ` · ES: ${row.current.sid}/${row.current.rwy}`}
        </p>
        {f.vfpc && (
          <p className={cn('text-xs', f.vfpc.fails.length ? 'text-red-300' : 'text-emerald-300')}>
            VFPC {f.vfpc.fails.length ? `${f.vfpc.fails.join(' ')}: ${f.vfpc.reasons.join('; ')}` : `OK (${f.vfpc.sid})`}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        {shown.length > 0 ? (
          <>
            <p className="text-xs text-muted-foreground">Matching variants (best first) – click writes SID, runway and climb to ES</p>
            <div className="flex flex-wrap gap-1.5">
              {shown.map((c, i) => {
                const inEs = row.current?.sid === c.sid && row.current?.rwy === c.rwy;
                return (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={`${c.variantId}/${c.rwy}`}
                    title={`${c.variantId}, prio ${c.prio}${inEs ? ' – in ES now' : ''}`}
                    onClick={() => onPick(row, c)}
                    className={cn(
                      'rounded px-1.5 py-0.5 font-mono text-xs ring-1 ring-inset ring-border hover:bg-muted',
                      i === 0 && c.equipOk && 'bg-amber-400/15 text-amber-200 ring-amber-400/40',
                      !c.equipOk && 'text-red-300 ring-red-500/40',
                      inEs && 'ring-2 ring-emerald-500/70',
                    )}
                  >
                    {c.sid}/{c.rwy} <span className="text-muted-foreground">{formatAltitude(c.initial, transAlt)}</span>
                  </button>
                );
              })}
              {candidates.length > shown.length && (
                <span className="text-xs text-muted-foreground">+{candidates.length - shown.length}</span>
              )}
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">{row.status === 'vfr' ? 'VFR – no SID.' : 'No variant matches.'}</p>
        )}
        {row.status === 'nosid' && rejected.length > 0 && (
          <ul className="grid grid-cols-2 gap-x-4 font-mono text-xs text-muted-foreground">
            {rejected
              .filter((r) => !(r.reasons.length === 1 && r.reasons[0] === 'rwy'))
              .slice(0, 8)
              .map((r) => (
                <li key={r.variantId} className="truncate">
                  {r.variantId}: <span className="font-sans text-red-300">{r.reasons.map((x) => REASON_LABEL[x] ?? x).join(', ')}</span>
                </li>
              ))}
          </ul>
        )}
      </div>
    </div>
  );
}
