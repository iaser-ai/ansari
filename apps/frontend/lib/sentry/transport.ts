import { matching, read } from './fields';

/**
 * The last gate before the network (#468). `beforeSend` is not enough:
 *
 * - when the SDK's own pipeline throws, it sends that error, message included,
 *   WITHOUT calling `beforeSend`;
 * - after `beforeSend` it adds its integrations and packages to the event;
 * - headers and other items of an envelope never pass `beforeSend` at all.
 *
 * So only an event that the scrub produced leaves, as it was when the scrub
 * returned it, alone in an envelope whose headers are rebuilt here. Anything
 * else is dropped.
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
  /** Each event the scrub produced, and the copy of it that is sent. */
  const scrubbed = new WeakMap<object, object>();

  /** The envelope as it may be sent, or null. */
  const rebuild = (envelope: unknown): unknown => {
    const items = read(envelope, '1');
    for (const item of Array.isArray(items) ? items : []) {
      const given = read(item, '1');
      const event = typeof given === 'object' && given !== null ? scrubbed.get(given) : undefined;
      if (!event) continue;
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
    /**
     * Marks an event as produced by the scrub, and returns it. A deep copy is
     * kept, since the SDK can still add to the event, at any depth. The event
     * is plain JSON.
     */
    pass<E extends object>(event: E): E {
      scrubbed.set(event, JSON.parse(JSON.stringify(event)) as object);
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
