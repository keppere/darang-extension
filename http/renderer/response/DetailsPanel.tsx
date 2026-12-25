import type { ReactNode } from 'react';
import type { HttpHop, HttpReply, HttpTimings, HttpTlsInfo } from '@ext/http/shared/send.types';
import { MethodLabel } from '../collections/MethodLabel';
import { formatDuration, statusColor, TIMING_LABELS } from './replyTexts';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-border-subtle border-b px-3 py-3">
      <h3 className="text-text-secondary mb-2 text-xs font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Facts({ facts }: { facts: readonly (readonly [string, string | undefined])[] }) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-1 text-xs">
      {facts.map(
        ([name, value]) =>
          value !== undefined && (
            <div key={name} className="contents">
              <dt className="text-text-muted">{name}</dt>
              <dd className="text-text-primary min-w-0 break-words">{value}</dd>
            </div>
          )
      )}
    </dl>
  );
}

const timingFacts = (timings: HttpTimings) =>
  TIMING_LABELS.map(([step, label]) => {
    const ms = timings[step];
    return [label, ms === undefined ? undefined : formatDuration(ms)] as const;
  });

const tlsFacts = (tls: HttpTlsInfo) =>
  [
    ['Protocol', tls.protocol],
    ['Cipher', tls.cipher],
    ['Issued to', tls.subject],
    ['Issued by', tls.issuer],
    ['Valid until', tls.validTo]
  ] as const;

function Hop({ hop, position, count }: { hop: HttpHop; position: number; count: number }) {
  const { method, url, status, headers, droppedHeaders, proxy, route, timings } = hop;
  return (
    <Section title={count === 1 ? 'What was sent' : `Request ${position} of ${count}`}>
      <div className="mb-2 flex items-baseline gap-2 text-xs">
        <MethodLabel method={method} />
        <span className="text-text-primary min-w-0 flex-1 font-mono break-all">{url}</span>
        {status !== undefined && (
          <span className={`shrink-0 font-semibold ${statusColor(status)}`}>{status}</span>
        )}
        <span className="text-text-muted shrink-0">{formatDuration(timings.total)}</span>
      </div>
      <Facts
        facts={[
          ['Through the proxy', proxy],
          ['Through', route],
          [
            'Not passed on',
            droppedHeaders.length === 0
              ? undefined
              : `${droppedHeaders.join(', ')} (the redirect leads to another address)`
          ]
        ]}
      />
      <ul className="mt-2 font-mono text-xs">
        {headers.map(({ name, value }, i) => (
          <li key={i} className="break-all">
            <span className="text-text-secondary">{name}: </span>
            <span className="text-text-primary">{value}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Every request of a send, in order. */
export function HopList({ hops }: { hops: readonly HttpHop[] }) {
  return hops.map((hop, i) => <Hop key={i} hop={hop} position={i + 1} count={hops.length} />);
}

/** How a reply came about: how long each step took, how it was secured, and what was sent. */
export function DetailsPanel({ reply: { timings, tls, hops, httpVersion } }: { reply: HttpReply }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="http-details">
      <Section title={hops.length > 1 ? 'Time of the last request' : 'Time'}>
        <Facts facts={[...timingFacts(timings), ['HTTP version', httpVersion]]} />
      </Section>
      {tls && (
        <Section title="Secure connection">
          <Facts facts={tlsFacts(tls)} />
        </Section>
      )}
      <HopList hops={hops} />
    </div>
  );
}
