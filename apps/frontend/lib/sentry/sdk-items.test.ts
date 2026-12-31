// @vitest-environment jsdom
import {
  BrowserClient,
  captureFeedback,
  defaultStackParser,
  logger,
  metrics,
  Scope,
  startSpan,
  withScope,
} from '@sentry/browser';
import { describe, expect, it } from 'vitest';

import { createGate } from './transport';

/**
 * The item types below, made by the installed SDK itself with all of them
 * turned on, against the last gate (#468). Our client turns none of them on;
 * this shows that the gate holds without that. The rest (profile chunks, the
 * old user report, replay) fall under the same rule: the gate knows no types,
 * and refuses whatever the scrub did not produce.
 */
type Guard = ReturnType<typeof createGate>['guard'];
type Items = [unknown, [{ type: string }, unknown][]];

async function itemsSent(guard: Guard, traceLifecycle: 'static' | 'stream'): Promise<string[]> {
  const types: string[] = [];
  const client = new BrowserClient({
    dsn: 'https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42',
    stackParser: defaultStackParser,
    integrations: [],
    tracesSampleRate: 1,
    traceLifecycle,
    sendClientReports: true,
    transport: () =>
      guard({
        send: (envelope: unknown) => {
          types.push(...(envelope as Items)[1].map(([header]) => header.type));
          return Promise.resolve({});
        },
        flush: () => Promise.resolve(true),
      }) as never,
  });
  const scope = new Scope();
  scope.setClient(client);
  client.init();

  scope.captureException(new Error('marker'), { attachments: [{ filename: 'marker', data: 'marker' }] });
  scope.captureMessage('marker');
  captureFeedback({ message: 'marker' }, {}, scope);
  client.sendSession({ aggregates: [], attrs: { release: 'marker' } } as never);
  logger.info('marker', {}, { scope });
  metrics.count('marker', 1, { scope });
  withScope(scope, () => startSpan({ name: 'marker' }, () => {}));
  client.recordDroppedEvent('before_send', 'error');
  // Client reports leave when the page is hidden.
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  await client.flush(100);
  await new Promise((resolve) => setTimeout(resolve, 50));
  return [...new Set(types)].sort();
}

describe.each([
  ['stream', 'span'],
  ['static', 'transaction'],
] as const)('what the SDK can send, with traces as %s', (lifecycle, trace) => {
  it('the control: without the gate, all of it leaves', async () => {
    const sent = await itemsSent((transport) => transport, lifecycle);
    expect(sent).toEqual(
      ['attachment', 'client_report', 'event', 'feedback', 'log', 'sessions', 'trace_metric', trace].sort(),
    );
  });

  it('none of it passes the gate', async () => {
    expect(await itemsSent(createGate().guard, lifecycle)).toEqual([]);
  });
});
