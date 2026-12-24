import { describe, expect, it, vi } from 'vitest';

import { createGate } from './transport';

const SDK = { name: 'sentry.javascript.browser', version: '11.29.0' };
const scrubbedEvent = () => ({
  event_id: '0123456789abcdef0123456789abcdef',
  exception: { values: [{ type: 'Error' }] },
  tags: { route: '/' },
  contexts: { os: { name: 'iOS' } },
});

function setup() {
  const send = vi.fn((_envelope: unknown) => Promise.resolve({ statusCode: 200 }));
  const gate = createGate();
  const transport = gate.guard({ send, flush: () => Promise.resolve(true) });
  return { gate, send, transport };
}

const headers = {
  event_id: '0123456789abcdef0123456789abcdef',
  sent_at: '2026-12-24T05:00:00.000Z',
  sdk: { ...SDK, packages: [{ name: 'npm:x' }] },
  trace: { trace_id: 'a', transaction: '/share/marker' },
  dsn: 'marker',
};

describe('the last gate', () => {
  it('sends one event with rebuilt headers, and nothing the SDK added', async () => {
    const { gate, send, transport } = setup();
    const event = Object.assign(gate.pass(scrubbedEvent()), { sdk: { ...SDK, integrations: ['LinkedErrors'] } });
    await transport.send([headers, [[{ type: 'event', extra: 'marker' }, event]]]);
    const sdk = { ...SDK, settings: { infer_ip: 'never' } };
    expect(send.mock.calls).toEqual([
      [
        [
          { event_id: headers.event_id, sent_at: headers.sent_at, sdk },
          [[{ type: 'event' }, { ...scrubbedEvent(), sdk }]],
        ],
      ],
    ]);
  });

  it.each<[string, (event: ReturnType<typeof scrubbedEvent>) => object]>([
    ['the event', (event) => event],
    ['its tags', (event) => event.tags],
    ['a context', (event) => event.contexts.os],
    ['an exception', (event) => event.exception.values[0]],
  ])('does not send what is added to %s after the scrub', async (_label, inside) => {
    const { gate, send, transport } = setup();
    const event = gate.pass(scrubbedEvent());
    Object.assign(inside(event), { added: 'marker' });
    expect(JSON.stringify(event)).toContain('marker');
    await transport.send([headers, [[{ type: 'event' }, event]]]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls)).not.toContain('marker');
  });

  it('sends an allowed value as the scrub returned it, whatever it is changed to later', async () => {
    const { gate, send, transport } = setup();
    const event = gate.pass(scrubbedEvent());
    event.tags.route = '/share/marker';
    event.contexts.os.name = 'marker';
    event.exception.values[0].type = 'marker';
    await transport.send([headers, [[{ type: 'event' }, event]]]);
    const [[[, [[, sent]]]]] = send.mock.calls as unknown as [[[unknown, [[unknown, object]]]]];
    expect(sent).toMatchObject(scrubbedEvent());
  });

  it('leaves out other items that travel with an event', async () => {
    const { gate, send, transport } = setup();
    const event = gate.pass(scrubbedEvent());
    await transport.send([
      headers,
      [
        [{ type: 'attachment', filename: 'marker' }, 'marker'],
        [{ type: 'event' }, event],
        [{ type: 'client_report' }, { marker: 1 }],
      ],
    ]);
    expect(JSON.stringify(send.mock.calls)).not.toContain('marker');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an event the scrub did not produce', [headers, [[{ type: 'event' }, scrubbedEvent()]]]],
    ['a session', [headers, [[{ type: 'session' }, { did: 'marker' }]]]],
    ['a client report', [headers, [[{ type: 'client_report' }, {}]]]],
    ['no items', [headers, []]],
    ['nothing at all', undefined],
  ])('drops %s', async (_label, envelope) => {
    const { send, transport } = setup();
    await expect(transport.send(envelope)).resolves.toEqual({});
    expect(send).not.toHaveBeenCalled();
  });
});
