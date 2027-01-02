import type { MDXComponents } from 'mdx/types';
import type { ComponentType } from 'react';
import { Kbd } from '@/components/ui/kbd';
import { cn } from '@/lib/utils';
import Admin from './admin.mdx';
import FlightList from './flight-list.mdx';
import Setup from './setup.mdx';

const PAGES: [string, string, ComponentType<{ components?: MDXComponents }>][] = [
  ['setup', 'Setup', Setup],
  ['flight-list', 'Flight list', FlightList],
  ['admin', 'Admin', Admin],
];

// No typography plugin: style the few Markdown elements the pages use here.
const components: MDXComponents = {
  h1: (p) => <h1 className="mb-4 font-mono text-2xl font-semibold tracking-wide" {...p} />,
  h2: (p) => <h2 className="mt-10 mb-3 border-b pb-1 text-lg font-semibold" {...p} />,
  h3: (p) => <h3 className="mt-6 mb-2 font-semibold" {...p} />,
  p: (p) => <p className="my-3 leading-relaxed" {...p} />,
  ul: (p) => <ul className="my-3 list-disc space-y-1 pl-6" {...p} />,
  ol: (p) => <ol className="my-3 list-decimal space-y-1 pl-6" {...p} />,
  a: (p) => <a className="underline hover:text-foreground" {...p} />,
  code: (p) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]" {...p} />,
  Kbd,
  // screenshot from the test environment; click opens it full size
  Shot: ({ src, alt }: { src: string; alt: string }) => (
    <figure className="my-5">
      <a href={src} target="_blank" rel="noreferrer">
        <img src={src} alt={alt} className="max-w-full rounded-lg border" />
      </a>
      <figcaption className="mt-1.5 text-xs text-muted-foreground">{alt}</figcaption>
    </figure>
  ),
};

/** /docs, public (no login): setup and usage for controllers and admins. */
export function ManualPage() {
  const slug = location.pathname.split('/')[2] || 'setup';
  const page = PAGES.find(([s]) => s === slug) ?? PAGES[0];
  const Content = page[2];
  return (
    <div className="flex min-h-screen">
      <nav className="sticky top-0 flex h-screen w-52 shrink-0 flex-col gap-1 border-r p-4 text-sm">
        <a href="/" className="mb-4 font-mono text-lg font-semibold tracking-wider">
          Delivery
        </a>
        {PAGES.map(([s, title]) => (
          <a
            key={s}
            href={`/docs/${s}`}
            className={cn('rounded-md px-2 py-1', s === page[0] ? 'bg-muted' : 'text-muted-foreground hover:text-foreground')}
          >
            {title}
          </a>
        ))}
        <a href="/tutorial" className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground">
          Tutorial
        </a>
      </nav>
      <main className="max-w-4xl flex-1 px-10 py-8 text-sm">
        <Content components={components} />
      </main>
    </div>
  );
}
