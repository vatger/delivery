import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { Card, Chip, Confirm, DetailHead, input, ListItem, MasterDetail, SaveBar, Warn } from './admin/parts';

interface DclConfig {
  texts: { name: string; airports: string[]; text: string; textNoStartup?: string; startup?: string; noStartup?: string }[];
  constants: Record<string, string>;
}
interface Preview {
  startup: string;
  noStartup: string;
}
interface CheckResult {
  ok: boolean;
  errors: string[];
  previews: Preview[];
}

/** Editor rows: airports as typed, constants as ordered pairs so a row can be renamed. */
interface Form {
  texts: { name: string; airports: string; text: string; textNoStartup: string; startup: string; noStartup: string }[];
  constants: { name: string; value: string }[];
}

type TextKey = 'text' | 'textNoStartup';

const toForm = (c: DclConfig): Form => ({
  texts: c.texts.map((t) => ({
    ...t,
    airports: t.airports.join(', '),
    textNoStartup: t.textNoStartup ?? '',
    startup: t.startup ?? '',
    noStartup: t.noStartup ?? '',
  })),
  constants: Object.entries(c.constants).map(([name, value]) => ({ name, value })),
});

const toConfig = (f: Form): DclConfig => ({
  texts: f.texts.map((t) => ({
    name: t.name,
    airports: t.airports
      .split(/[\s,]+/)
      .map((a) => a.trim().toUpperCase())
      .filter(Boolean),
    text: t.text,
    // empty: the default wording
    ...(t.textNoStartup.trim() && { textNoStartup: t.textNoStartup }),
    ...(t.startup.trim() && { startup: t.startup }),
    ...(t.noStartup.trim() && { noStartup: t.noStartup }),
  })),
  constants: Object.fromEntries(f.constants.filter((c) => c.name.trim()).map((c) => [c.name.trim(), c.value])),
});

/**
 * PDC texts for all airports: each text with its placeholders and the airports it serves, plus the admin's own
 * constant placeholders. Every change is checked by the backend, which also fills the previews.
 */
export function DclEditor({ airports, onSaved }: { airports: string[]; onSaved(): void }) {
  const [form, setForm] = useState<Form>();
  /** the form as loaded or last saved; a difference means unsaved changes */
  const [orig, setOrig] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [meta, setMeta] = useState<{ updatedBy: string; updatedAt: string }>();
  const [check, setCheck] = useState<CheckResult>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  /** a text by position, or the placeholders view */
  const [sel, setSel] = useState<number | 'placeholders'>(0);
  const [seg, setSeg] = useState<TextKey>('text');
  const [search, setSearch] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const area = useRef<HTMLTextAreaElement | null>(null);

  const load = () =>
    api<{ config: DclConfig; fields: Record<string, string>; updatedBy: string; updatedAt: string }>('/api/admin/configs/dcl')
      .then((r) => {
        const f = toForm(r.config);
        setForm(f);
        setOrig(JSON.stringify(f));
        setFields(r.fields);
        setMeta(r.updatedBy ? { updatedBy: r.updatedBy, updatedAt: r.updatedAt } : undefined);
      })
      .catch((e) => setMessage({ text: e.message, error: true }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once
  useEffect(() => {
    load();
  }, []);

  // live check: errors and previews follow the typing
  useEffect(() => {
    if (!form) return;
    const t = setTimeout(() => {
      api<CheckResult>('/api/admin/configs/dcl', { method: 'POST', body: { config: toConfig(form), validateOnly: true } })
        .then(setCheck)
        .catch((e) => setMessage({ text: e.message, error: true }));
    }, 300);
    return () => clearTimeout(t);
  }, [form]);

  const dirty = !!form && JSON.stringify(form) !== orig;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (!form) return message ? <p className="p-6 text-red-300">{message.text}</p> : <p className="p-6 text-muted-foreground">Loading…</p>;

  const i = typeof sel === 'number' && sel < form.texts.length ? sel : 0;
  const t = form.texts[i];
  const setText = (patch: Partial<Form['texts'][number]>) =>
    setForm({ ...form, texts: form.texts.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const setConstant = (n: number, patch: Partial<Form['constants'][number]>) =>
    setForm({ ...form, constants: form.constants.map((c, j) => (j === n ? { ...c, ...patch } : c)) });
  const airportsOf = (x: Form['texts'][number]) =>
    x.airports
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((a) => a.toUpperCase());

  /** Puts <name> at the cursor of the open text area. */
  const insert = (name: string) => {
    const el = area.current;
    const text = t[seg];
    const at = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const tag = `${at > 0 && !/\s/.test(text[at - 1]) ? ' ' : ''}<${name}>`;
    setText({ [seg]: text.slice(0, at) + tag + text.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tag.length, at + tag.length);
    });
  };

  const save = async () => {
    try {
      const r = await api<CheckResult>('/api/admin/configs/dcl', { method: 'POST', body: { config: toConfig(form) } });
      setCheck(r);
      if (!r.ok) return setMessage({ text: 'Not saved, see the errors.', error: true });
      setOrig(JSON.stringify(form));
      setMeta({ updatedBy: 'you', updatedAt: new Date().toISOString() });
      setMessage({ text: 'Saved. Connected plugins may switch DCL on or off right away.' });
      onSaved();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  // a constant named like a flight field is an error (shown by the check), not a second button
  const constantNames = [...new Set(form.constants.map((c) => c.name.trim()).filter((n) => n && !(n in fields)))];
  const covered = new Set(form.texts.flatMap(airportsOf));
  const without = airports.filter((a) => !covered.has(a));
  const q = search.trim().toLowerCase();
  const preview = check?.ok && typeof sel === 'number' ? check.previews[i] : undefined;
  const status =
    !check?.ok && check ? (
      <span className="text-red-300">
        {check.errors.length} problem{check.errors.length > 1 ? 's' : ''} to fix before saving
      </span>
    ) : dirty ? (
      <span className="text-amber-300">
        Unsaved changes <span className="text-muted-foreground">· connected plugins may switch DCL on or off right away after saving</span>
      </span>
    ) : (
      <span className="text-muted-foreground">{message && !message.error ? message.text : 'All changes saved.'}</span>
    );

  return (
    <MasterDetail
      side={
        <>
          <div className="flex flex-col gap-2 border-b p-3">
            <div className="flex items-center justify-between">
              <b>PDC texts</b>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setForm({
                    ...form,
                    texts: [...form.texts, { name: '', airports: '', text: '', textNoStartup: '', startup: '', noStartup: '' }],
                  });
                  setSel(form.texts.length);
                  setSeg('text');
                }}
              >
                <Plus className="size-4" /> New text
              </Button>
            </div>
            <input
              className={cn(input, 'w-full')}
              placeholder="Search name or airport"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-2">
            {form.texts
              .map((x, n) => ({ x, n }))
              .filter(({ x }) => !q || x.name.toLowerCase().includes(q) || x.airports.toLowerCase().includes(q))
              .map(({ x, n }) => (
                <ListItem
                  key={n}
                  active={sel === n || (typeof sel === 'number' && n === i)}
                  dirty={JSON.stringify(x) !== JSON.stringify(JSON.parse(orig || '{"texts":[]}').texts[n])}
                  title={x.name || 'Untitled'}
                  sub={airportsOf(x).join(' · ') || 'no airports yet'}
                  onClick={() => {
                    setSel(n);
                    setSeg('text');
                    setConfirmDelete(false);
                  }}
                />
              ))}
          </div>
          {without.length > 0 && (
            <Warn>
              <b className="text-amber-300">
                {without.length} airport{without.length > 1 ? 's' : ''} without a text:
              </b>{' '}
              {without.join(', ')}.
              <br />
              <span className="text-muted-foreground">They use the TopSkyCPDLC.txt line, or DCL cannot be switched on.</span>
              {typeof sel === 'number' && t && (
                <div className="mt-1.5">
                  <Button variant="outline" size="xs" onClick={() => setText({ airports: [...airportsOf(t), ...without].join(', ') })}>
                    Assign to “{t.name || 'this text'}”
                  </Button>
                </div>
              )}
            </Warn>
          )}
          <div className="border-t p-2">
            <ListItem
              active={sel === 'placeholders'}
              title="Placeholders"
              right={<Chip tone="info">{Object.keys(fields).length + constantNames.length}</Chip>}
              sub="built-in fields and your own constants"
              onClick={() => setSel('placeholders')}
            />
          </div>
        </>
      }
    >
      <DetailHead
        title={sel === 'placeholders' ? 'Placeholders' : t?.name || 'New text'}
        right={
          meta && (
            <span className="text-xs text-muted-foreground">
              Last saved {meta.updatedAt.replace('T', ' ').slice(0, 16)}Z by {meta.updatedBy}
            </span>
          )
        }
      >
        {sel !== 'placeholders' && t && <Chip tone={dirty ? 'warn' : 'ok'}>{dirty ? 'unsaved changes' : 'saved'}</Chip>}
        {sel !== 'placeholders' && t && (
          <Button variant="ghost" size="sm" className="text-red-300" onClick={() => setConfirmDelete(true)}>
            <Trash2 className="size-4" /> Delete
          </Button>
        )}
      </DetailHead>
      {confirmDelete && t && (
        <Confirm
          text={
            <>
              Delete “<b>{t.name || 'this text'}</b>”? Its airports then have no text.
            </>
          }
          action="Delete text"
          onNo={() => setConfirmDelete(false)}
          onYes={() => {
            setForm({ ...form, texts: form.texts.filter((_, j) => j !== i) });
            setSel(0);
            setConfirmDelete(false);
          }}
        />
      )}

      <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
        {sel === 'placeholders' || !t ? (
          <div className="space-y-3.5">
            <Card title="Built-in fields" hint="Filled from the flight; available in every text.">
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
                {Object.entries(fields).map(([k, h]) => (
                  <div key={k} className="contents">
                    <dt className="font-mono">&lt;{k}&gt;</dt>
                    <dd className="text-muted-foreground">{h}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card
              title="Your own placeholders"
              hint="Fixed text for repeated parts, e.g. vdgs = REPORT TOBT AT VATS.IM/VDGS, used as <vdgs>. Names: lower-case letters and _."
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setForm({ ...form, constants: [...form.constants, { name: '', value: '' }] })}
                >
                  <Plus className="size-4" /> New placeholder
                </Button>
              }
            >
              {form.constants.length === 0 && <p className="text-sm text-muted-foreground">None yet.</p>}
              {form.constants.map((c, n) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place, a name may be empty while typing
                <div key={n} className="mb-2 flex items-center gap-2">
                  <input
                    className={cn(input, 'w-44 font-mono')}
                    placeholder="name"
                    aria-label="Placeholder name"
                    value={c.name}
                    onChange={(e) => setConstant(n, { name: e.target.value })}
                  />
                  <input
                    className={cn(input, 'flex-1 font-mono')}
                    placeholder="text"
                    aria-label={`Text of <${c.name}>`}
                    value={c.value}
                    onChange={(e) => setConstant(n, { value: e.target.value })}
                  />
                  <span className="w-40 truncate text-xs text-muted-foreground">
                    {form.texts
                      .filter((x) => `${x.text}${x.textNoStartup}`.includes(`<${c.name.trim()}>`))
                      .map((x) => x.name)
                      .join(', ') || 'not used'}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-red-300"
                    aria-label={`Delete placeholder ${c.name}`}
                    onClick={() => setForm({ ...form, constants: form.constants.filter((_, j) => j !== n) })}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </Card>
          </div>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)_340px] gap-4">
            <div>
              <Card title="General" hint="Each airport gets the text it is listed in.">
                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  Name
                  <input
                    className={cn(input, 'text-foreground')}
                    placeholder="e.g. EDGG A-CDM"
                    value={t.name}
                    onChange={(e) => setText({ name: e.target.value })}
                  />
                </label>
                <label className="mt-3 flex flex-col gap-1 text-xs text-muted-foreground">
                  Airports (comma separated)
                  <input
                    className={cn(input, 'font-mono text-foreground uppercase')}
                    placeholder="EDDF, EDDK"
                    value={t.airports}
                    onChange={(e) => setText({ airports: e.target.value })}
                  />
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {airportsOf(t).map((a) => (
                    <Chip key={a} tone="info" className="font-mono">
                      {a}
                      <button
                        type="button"
                        aria-label={`Remove ${a}`}
                        className="text-muted-foreground hover:text-red-300"
                        onClick={() =>
                          setText({
                            airports: airportsOf(t)
                              .filter((x) => x !== a)
                              .join(', '),
                          })
                        }
                      >
                        ×
                      </button>
                    </Chip>
                  ))}
                </div>
              </Card>

              <Card title="Clearance wording" hint="Insert placeholders at the cursor; the preview fills them with sample data.">
                <div className="mb-2 inline-flex overflow-hidden rounded-md border text-sm">
                  {(
                    [
                      ['text', 'Start-up approved'],
                      ['textNoStartup', 'Start-up not approved'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSeg(key)}
                      className={cn('px-3 py-1', seg === key ? 'bg-muted' : 'text-muted-foreground')}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={area}
                  className={cn(input, 'min-h-28 w-full resize-y font-mono text-xs leading-relaxed')}
                  spellCheck={false}
                  aria-label={
                    seg === 'text' ? `Text of ${t.name || 'the new text'}` : `Text without start-up of ${t.name || 'the new text'}`
                  }
                  placeholder={
                    seg === 'text'
                      ? 'CLRD TO <ades> OFF <drwy> VIA <sid> SQUAWK <assr> NEXT FREQ <freq_own> <atis> <startup_own> <rmk>'
                      : 'empty: the text of “start-up approved” is used'
                  }
                  value={t[seg]}
                  onChange={(e) => setText({ [seg]: e.target.value })}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {seg === 'text' ? 'Also used for “not approved” while the other tab is empty.' : 'Optional.'}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  {[...Object.entries(fields), ...constantNames.map((n) => [n, 'own constant'] as const)].map(([name, hint]) => (
                    <button
                      key={name}
                      type="button"
                      title={hint}
                      aria-label={`Insert <${name}>: ${hint}`}
                      onClick={() => insert(name)}
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-xs ring-1 ring-inset hover:bg-muted',
                        name in fields ? 'ring-border' : 'text-sky-300 ring-sky-500/40',
                      )}
                    >
                      &lt;{name}&gt;
                    </button>
                  ))}
                </div>
                {check && !check.ok && <pre className="mt-2 text-sm whitespace-pre-wrap text-red-300">{check.errors.join('\n')}</pre>}
              </Card>

              <Card>
                <details>
                  <summary className="cursor-pointer text-sm text-muted-foreground">
                    Advanced: wording of &lt;startup_own&gt; (defaults are used when empty)
                  </summary>
                  <div className="mt-3 grid grid-cols-[max-content_1fr] items-center gap-x-3 gap-y-2 text-xs">
                    <label htmlFor="dcl-startup" className="text-muted-foreground">
                      with start-up
                    </label>
                    <input
                      id="dcl-startup"
                      className={cn(input, 'font-mono text-xs uppercase')}
                      spellCheck={false}
                      placeholder="START-UP APPROVED"
                      value={t.startup}
                      onChange={(e) => setText({ startup: e.target.value })}
                    />
                    <label htmlFor="dcl-nostartup" className="text-muted-foreground">
                      without start-up
                    </label>
                    <input
                      id="dcl-nostartup"
                      className={cn(input, 'font-mono text-xs uppercase')}
                      spellCheck={false}
                      placeholder="REPORT READY ON <freq_own>"
                      value={t.noStartup}
                      onChange={(e) => setText({ noStartup: e.target.value })}
                    />
                  </div>
                </details>
              </Card>
            </div>

            <div>
              <div className="sticky top-0">
                <Card title="Live preview" hint="Filled with sample data; updates while you type.">
                  {preview ? (
                    <dl className="space-y-2 text-xs">
                      <div>
                        <dt className="mb-0.5 text-[11px] tracking-wide text-muted-foreground uppercase">Start-up approved</dt>
                        <dd className="rounded-md border bg-background p-2 font-mono leading-relaxed break-words whitespace-pre-wrap">
                          {preview.startup}
                        </dd>
                      </div>
                      <div>
                        <dt className="mb-0.5 text-[11px] tracking-wide text-muted-foreground uppercase">Start-up not approved</dt>
                        <dd className="rounded-md border bg-background p-2 font-mono leading-relaxed break-words whitespace-pre-wrap">
                          {preview.noStartup}
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {check && !check.ok ? 'Fix the problems to see the preview.' : 'Checking…'}
                    </p>
                  )}
                </Card>
              </div>
            </div>
          </div>
        )}
      </div>

      <SaveBar
        status={status}
        canSave={dirty && !!check?.ok}
        canDiscard={dirty}
        onSave={save}
        onDiscard={() => {
          setForm(JSON.parse(orig));
          setMessage(undefined);
        }}
      />
    </MasterDetail>
  );
}
