import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/auth';
import { cn } from '@/lib/utils';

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

const input = 'rounded-md border bg-transparent px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring';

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
export function DclEditor({ onSaved }: { onSaved(): void }) {
  const [form, setForm] = useState<Form>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [meta, setMeta] = useState<{ updatedBy: string; updatedAt: string }>();
  const [check, setCheck] = useState<CheckResult>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const areas = useRef<Record<string, HTMLTextAreaElement | null>>({});
  /** per text, the text area a placeholder button inserts into: the one focused last */
  const target = useRef<Record<number, TextKey>>({});

  useEffect(() => {
    api<{ config: DclConfig; fields: Record<string, string>; updatedBy: string; updatedAt: string }>('/api/admin/configs/dcl')
      .then((r) => {
        setForm(toForm(r.config));
        setFields(r.fields);
        setMeta(r.updatedBy ? { updatedBy: r.updatedBy, updatedAt: r.updatedAt } : undefined);
      })
      .catch((e) => setMessage({ text: e.message, error: true }));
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

  if (!form) return message ? <p className="text-red-300">{message.text}</p> : <p className="text-muted-foreground">Loading…</p>;

  const setText = (i: number, patch: Partial<Form['texts'][number]>) =>
    setForm({ ...form, texts: form.texts.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const setConstant = (i: number, patch: Partial<Form['constants'][number]>) =>
    setForm({ ...form, constants: form.constants.map((c, j) => (j === i ? { ...c, ...patch } : c)) });

  /** Puts <name> at the cursor of text i. */
  const insert = (i: number, name: string) => {
    const key = target.current[i] ?? 'text';
    const el = areas.current[`${i}.${key}`];
    const text = form.texts[i][key];
    const at = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const tag = `${at > 0 && !/\s/.test(text[at - 1]) ? ' ' : ''}<${name}>`;
    setText(i, { [key]: text.slice(0, at) + tag + text.slice(end) });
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
      setMessage({ text: 'Saved. Connected plugins may switch DCL on or off right away.' });
      onSaved();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  };

  // a constant named like a flight field is an error (shown by the check), not a second button
  const constantNames = [...new Set(form.constants.map((c) => c.name.trim()).filter((n) => n && !(n in fields)))];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto">
      <div className="flex flex-wrap items-baseline gap-3 text-sm">
        <span className="font-semibold">PDC texts</span>
        <span className="text-muted-foreground">
          Each airport gets the text it is listed in. An airport without one gets the DCL line of the first controller’s TopSkyCPDLC.txt as
          its text; without that either, DCL cannot be switched on.
          {meta && ` Last saved ${meta.updatedAt.replace('T', ' ').slice(0, 16)}Z by ${meta.updatedBy}.`}
        </span>
      </div>

      {form.texts.map((t, i) => {
        const preview = check?.ok ? check.previews[i] : undefined;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: texts have no id, their position is it
          <section key={i} className="flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                className={cn(input, 'w-56')}
                placeholder="Name, e.g. EDGG A-CDM"
                aria-label="Name of the text"
                value={t.name}
                onChange={(e) => setText(i, { name: e.target.value })}
              />
              <input
                className={cn(input, 'min-w-64 flex-1 font-mono uppercase')}
                placeholder="Airports: EDDF, EDDK"
                aria-label="Airports for this text"
                value={t.airports}
                onChange={(e) => setText(i, { airports: e.target.value })}
              />
              <Button
                variant="ghost"
                size="sm"
                className="text-red-300"
                onClick={() => setForm({ ...form, texts: form.texts.filter((_, j) => j !== i) })}
                aria-label={`Delete text ${t.name}`}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            {(['text', 'textNoStartup'] as const).map((key) => (
              <label key={key} className="flex flex-col gap-1 text-xs">
                <span className="text-muted-foreground">
                  {key === 'text' ? 'Start-up approved (and not approved, if the next one is empty)' : 'Start-up not approved (optional)'}
                </span>
                <textarea
                  ref={(el) => {
                    areas.current[`${i}.${key}`] = el;
                  }}
                  onFocus={() => {
                    target.current[i] = key;
                  }}
                  className={cn(input, 'min-h-20 resize-y font-mono text-xs leading-relaxed')}
                  spellCheck={false}
                  aria-label={`${key === 'text' ? 'Text' : 'Text without start-up'} of ${t.name || 'the new text'}`}
                  placeholder={
                    key === 'text'
                      ? 'CLRD TO <ades> OFF <drwy> VIA <sid> SQUAWK <assr> NEXT FREQ <freq_own> <atis> <startup_own> <rmk>'
                      : 'empty: the text above'
                  }
                  value={t[key]}
                  onChange={(e) => setText(i, { [key]: e.target.value })}
                />
              </label>
            ))}
            <div className="grid grid-cols-[max-content_1fr] items-center gap-x-3 gap-y-1 text-xs">
              <label htmlFor={`dcl-startup-${i}`} className="text-muted-foreground">
                &lt;startup_own&gt; with start-up
              </label>
              <input
                id={`dcl-startup-${i}`}
                className={cn(input, 'font-mono text-xs uppercase')}
                spellCheck={false}
                placeholder="START-UP APPROVED"
                value={t.startup}
                onChange={(e) => setText(i, { startup: e.target.value })}
              />
              <label htmlFor={`dcl-nostartup-${i}`} className="text-muted-foreground">
                &lt;startup_own&gt; without start-up
              </label>
              <input
                id={`dcl-nostartup-${i}`}
                className={cn(input, 'font-mono text-xs uppercase')}
                spellCheck={false}
                placeholder="REPORT READY ON <freq_own>"
                value={t.noStartup}
                onChange={(e) => setText(i, { noStartup: e.target.value })}
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {[...Object.entries(fields), ...constantNames.map((n) => [n, 'own constant'] as const)].map(([name, hint]) => (
                <button
                  key={name}
                  type="button"
                  title={hint}
                  aria-label={`Insert <${name}>: ${hint}`}
                  onClick={() => insert(i, name)}
                  className={cn(
                    'rounded px-1.5 py-0.5 font-mono text-xs ring-1 ring-inset hover:bg-muted',
                    name in fields ? 'ring-border' : 'text-sky-300 ring-sky-500/40',
                  )}
                >
                  &lt;{name}&gt;
                </button>
              ))}
            </div>
            {preview && (
              <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">start-up</dt>
                <dd className="font-mono">{preview.startup}</dd>
                <dt className="text-muted-foreground">no start-up</dt>
                <dd className="font-mono">{preview.noStartup}</dd>
              </dl>
            )}
          </section>
        );
      })}
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            setForm({
              ...form,
              texts: [...form.texts, { name: '', airports: '', text: '', textNoStartup: '', startup: '', noStartup: '' }],
            })
          }
        >
          <Plus className="size-4" /> New text
        </Button>
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Own placeholders</h3>
        <p className="text-xs text-muted-foreground">
          Fixed text for repeated parts, e.g. vdgs = REPORT TOBT AT VATS.IM/VDGS, used as &lt;vdgs&gt;. Names: lower-case letters and _.
        </p>
        {form.constants.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place, a name may be empty while typing
          <div key={i} className="flex items-center gap-2">
            <input
              className={cn(input, 'w-40 font-mono')}
              placeholder="name"
              aria-label="Placeholder name"
              value={c.name}
              onChange={(e) => setConstant(i, { name: e.target.value })}
            />
            <input
              className={cn(input, 'flex-1 font-mono')}
              placeholder="text"
              aria-label={`Text of <${c.name}>`}
              value={c.value}
              onChange={(e) => setConstant(i, { value: e.target.value })}
            />
            <Button
              variant="ghost"
              size="sm"
              className="text-red-300"
              onClick={() => setForm({ ...form, constants: form.constants.filter((_, j) => j !== i) })}
              aria-label={`Delete placeholder ${c.name}`}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ))}
        <div>
          <Button variant="outline" size="sm" onClick={() => setForm({ ...form, constants: [...form.constants, { name: '', value: '' }] })}>
            <Plus className="size-4" /> New placeholder
          </Button>
        </div>
      </section>

      {check && !check.ok && <pre className="text-sm whitespace-pre-wrap text-red-300">{check.errors.join('\n')}</pre>}
      {message && <p className={cn('text-sm', message.error ? 'text-red-300' : 'text-emerald-300')}>{message.text}</p>}
      <div>
        <Button onClick={save} disabled={!check?.ok}>
          Save
        </Button>
      </div>
    </div>
  );
}
