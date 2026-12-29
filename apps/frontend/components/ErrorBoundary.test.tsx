// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setReporter } from '@/lib/sentry/report';

vi.mock('@/components/ErrorFallback', () => ({ ErrorFallback: () => <p>fallback</p> }));

const { ErrorBoundary } = await import('./ErrorBoundary');

const error = new TypeError('while rendering');
function Broken(): React.ReactElement {
  throw error;
}

afterEach(() => {
  cleanup();
  setReporter(null);
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('reports the error once, shows the fallback, and still calls onError', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reporter = vi.fn();
    const onError = vi.fn();
    setReporter(reporter);
    render(
      <ErrorBoundary onError={onError}>
        <Broken />
      </ErrorBoundary>,
    );
    expect(reporter.mock.calls).toEqual([[error]]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.getByText('fallback')).toBeTruthy();
  });

  it('works as before with no reporter', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByText('fallback')).toBeTruthy();
  });
});
