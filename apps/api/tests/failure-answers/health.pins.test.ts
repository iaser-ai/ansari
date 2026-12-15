// Failure-answer pins (spec 479, phase 1): the health route.
import { vi } from 'vitest';

vi.mock('@sentry/nextjs', async (importOriginal) => (await import('./sentry-spy')).sentryWithSpy(importOriginal));

vi.mock('@/lib/db/index', () => ({
  db: { execute: () => Promise.reject(new Error('planted failure')) },
}));

import { GET as health } from '../../src/app/api/health/route';
import { pinGroup } from './harness';

pinGroup('health', {
  'health-503': () => health(),
});
