import { matching, read } from './fields';

/**
 * The last gate before the network (#468). `beforeSend` is not enough:
 *
 * - when the SDK's own pipeline throws, it sends that error, message included,
 *   WITHOUT calling `beforeSend`;
 * - after `beforeSend` it adds its integrations and packages to the event;
 * - headers and other items of an envelope never pass `beforeSend` at all.
 *
 * So only an event that the scrub produced leaves, alone in an envelope whose
 * headers are rebuilt here. Anything else is dropped.
 */
interface Transport<Envelope, Response> {
  send(envelope: Envelope): PromiseLike<Response>;
  flush(timeout?: number): PromiseLike<boolean>;
}

/** Name and version, and the setting that asks Sentry not to work out an IP address. */
function sdkOf(input: unknown) {
  return {
    name: matching(read(input, 'name'), /^[a-z.-]{1,64}$/),
    version: matching(read(input, 'version'), /^[0-9A-Za-z.-]{1,32}$/),
    settings: { infer_ip: 'never' },
  };
}

export function createGate() {
  const scrubbed = new WeakSet<object>();

  /** The envelope as it may be sent, or null. */
  const rebuild = (envelope: unknown): unknown => {
    const items = read(envelope, '1');
    for (const item of Array.isArray(items) ? items : []) {
      const event = read(item, '1');
      if (typeof event !== 'object' || event === null || !scrubbed.has(event)) continue;
      const header = read(envelope, '0');
      const sentAt = matching(read(header, 'sent_at'), /^[0-9T:.Z-]{20,30}$/);
      const sdk = sdkOf(read(header, 'sdk'));
      return [
        { event_id: read(event, 'event_id'), sent_at: sentAt, sdk },
        [[{ type: 'event' }, { ...event, sdk }]],
      ];
    }
    return null;
  };

  return {
    /** Marks an event as produced by the scrub, and returns it. */
    pass<E extends object>(event: E): E {
      scrubbed.add(event);
      return event;
    },
    guard<Envelope, Response extends object>(inner: Transport<Envelope, Response>): Transport<Envelope, Response> {
      return {
        send: (envelope) => {
          const safe = rebuild(envelope);
          return safe ? inner.send(safe as Envelope) : Promise.resolve({} as Response);
        },
        flush: (timeout) => inner.flush(timeout),
      };
    },
  };
}
