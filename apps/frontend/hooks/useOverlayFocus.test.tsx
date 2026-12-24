// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { useOverlayFocus } from '@/hooks/useOverlayFocus';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  // jsdom lays nothing out, and the hook skips what has no size.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Overlay({ land, controls }: { land?: 'control' | 'box'; controls: string[] }) {
  const id = useOverlayFocus(true, () => {}, land && { land });
  return (
    <div id={id} data-testid="box">
      {controls.map((name) => (
        <button key={name}>{name}</button>
      ))}
    </div>
  );
}

function open(props: React.ComponentProps<typeof Overlay>) {
  const view = render(<Overlay {...props} />);
  act(() => void vi.advanceTimersByTime(100));
  return view;
}

const focused = () => document.activeElement as HTMLElement;

/** Whether the hook moved focus itself, rather than leave the key to the browser. */
function tab(shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
  act(() => void focused().dispatchEvent(event));
  return event.defaultPrevented;
}

describe('landing on the first control, the default', () => {
  it('focuses the first control and leaves the box alone', () => {
    const { getByTestId } = open({ controls: ['one', 'two'] });
    expect(focused().textContent).toBe('one');
    expect(getByTestId('box').hasAttribute('tabindex')).toBe(false);
    expect(getByTestId('box').hasAttribute('style')).toBe(false);
  });
});

describe("landing on the box, with land: 'box'", () => {
  it('focuses the box, out of the Tab order and without a ring', () => {
    const { getByTestId } = open({ land: 'box', controls: ['one', 'two'] });
    const box = getByTestId('box');
    expect(focused()).toBe(box);
    expect(box.tabIndex).toBe(-1);
    expect(box.style.outline).toContain('none');
    // The app's own ring is `!important`, and would win over a plain style.
    expect(box.style.getPropertyPriority('outline')).toBe('important');
  });

  it('Tab goes from the box to the first control', () => {
    open({ land: 'box', controls: ['one', 'two', 'three'] });
    expect(tab()).toBe(true);
    expect(focused().textContent).toBe('one');
  });

  it('Shift-Tab goes from the box to the last control, not out of the overlay', () => {
    open({ land: 'box', controls: ['one', 'two', 'three'] });
    expect(tab(true)).toBe(true);
    expect(focused().textContent).toBe('three');
  });
});

describe('a sheet of plain text that gained controls after it opened', () => {
  it.each([
    [false, 'one'],
    [true, 'two'],
  ])('shift %s from its box stays inside', (shift, lands) => {
    const { getByTestId, rerender } = open({ controls: [] });
    expect(focused()).toBe(getByTestId('box'));
    rerender(<Overlay controls={['one', 'two']} />);
    expect(tab(shift)).toBe(true);
    expect(focused().textContent).toBe(lands);
  });
});
