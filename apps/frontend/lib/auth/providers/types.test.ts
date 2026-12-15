import { describe, expect, it } from 'vitest';

import { cleanName, NAME_PART_MAX } from './types';

describe('cleanName: the provider name as it may be sent (S2, section 7)', () => {
  it('trims each part and keeps only firstName and lastName', () => {
    expect(
      cleanName({ firstName: '  Amina ', lastName: ' Yusuf', middleName: 'X' } as never),
    ).toEqual({ name: { firstName: 'Amina', lastName: 'Yusuf' } });
  });

  it('drops a blank part, and gives nothing when no part is left', () => {
    expect(cleanName({ firstName: 'Amina', lastName: '   ' })).toEqual({
      name: { firstName: 'Amina' },
    });
    expect(cleanName({ firstName: '', lastName: ' ' })).toBeUndefined();
    expect(cleanName(undefined)).toBeUndefined();
    expect(cleanName(null)).toBeUndefined();
  });

  it('drops a part longer than 100 characters rather than send it', () => {
    const max = 'a'.repeat(NAME_PART_MAX);
    expect(NAME_PART_MAX).toBe(100);
    expect(cleanName({ firstName: max, lastName: `${max}b` })).toEqual({
      name: { firstName: max },
    });
  });

  it('ignores a part that is not a string', () => {
    expect(cleanName({ firstName: 7, lastName: 'Yusuf' })).toEqual({
      name: { lastName: 'Yusuf' },
    });
  });
});
