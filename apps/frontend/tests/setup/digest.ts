import { createHash } from 'node:crypto';

/**
 * SHA-256 at once, for every test. The stored session is checked with a digest
 * (#535), and the real one is worked out on another thread: a test on a simulated
 * clock does not wait for it, and then failed now and then on a busy machine.
 */
const { subtle } = globalThis.crypto;
const real = subtle.digest.bind(subtle);
Object.defineProperty(subtle, 'digest', {
  configurable: true,
  value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    if (algorithm !== 'SHA-256') return real(algorithm, data);
    const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    return new Uint8Array(createHash('sha256').update(bytes).digest()).buffer;
  },
});
