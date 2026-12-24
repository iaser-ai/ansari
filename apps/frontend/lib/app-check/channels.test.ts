import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STORE_CHANNEL } from './check';

/**
 * Which builds obey the server's minimum build (#530) is decided by the
 * channel `eas.json` gives them. A renamed channel would switch the required
 * update off without a sound, so the pairing is held here.
 */
type Profile = { channel?: string; extends?: string };
const eas = JSON.parse(readFileSync(resolve(__dirname, '../../eas.json'), 'utf8')) as {
  build: Record<string, Profile>;
};
const channelOf = (name: string): string | undefined => {
  const profile = eas.build[name];
  return profile.channel ?? (profile.extends ? channelOf(profile.extends) : undefined);
};

describe('eas.json', () => {
  it('gives the store channel to the production profiles and to no other', () => {
    const obeying = Object.keys(eas.build).filter((name) => channelOf(name) === STORE_CHANNEL);
    expect(obeying.sort()).toEqual(['production', 'production-internal']);
  });
});
