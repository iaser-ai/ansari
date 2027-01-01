import { describe, it, expect } from 'vitest';
import { sourceKeys, sourceValue } from '../lib/admin/chart-sources';

/**
 * Issue #361 (Amr's review on PR #524): the Threads Per Day chart reads its
 * series from an open set of source keys, any of which a signed-in user can
 * type. Keys must be ordered the same way every load, and a key containing a
 * dot must still resolve to its value.
 */
describe('chart-sources', () => {
  it('returns the union of keys sorted, whatever order rows arrive in', () => {
    const rows = [{ sources: { web: 1, whatsapp: 2 } }, { sources: { alpha: 3, web: 0 } }];
    expect(sourceKeys(rows)).toEqual(['alpha', 'web', 'whatsapp']);
    expect(sourceKeys([...rows].reverse())).toEqual(['alpha', 'web', 'whatsapp']);
  });

  it('returns no keys for an empty series', () => {
    expect(sourceKeys([])).toEqual([]);
  });

  it('reads a source containing a dot as one key, not a path', () => {
    const row = { sources: { 'partner.co.uk': 7, 'partner': 1 } };
    expect(sourceValue(row, 'partner.co.uk')).toBe(7);
    // A dotted-path lookup (`row.sources['partner']['co.uk']`) would have
    // returned undefined here.
    expect(sourceValue(row, 'partner')).toBe(1);
  });

  it('returns 0 for a missing source', () => {
    expect(sourceValue({ sources: { web: 2 } }, 'whatsapp')).toBe(0);
  });
});