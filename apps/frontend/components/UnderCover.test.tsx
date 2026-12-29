// @vitest-environment jsdom
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { UnderCover } from '@/components/UnderCover';
import { setTermsCovered } from '@/lib/termsCover';

/** `UnderCover` on the web (#484). Its native half is in TermsStep.native.test.tsx. */

afterEach(() => {
  act(() => setTermsCovered(false));
  cleanup();
});

const app = () => screen.getByTestId('under-cover');
const field = () => screen.getByTestId('field') as HTMLInputElement;

let mounts = 0;
function Field() {
  const [value, setValue] = useState('');
  useEffect(() => void (mounts += 1), []);
  return <input data-testid="field" value={value} onChange={(event) => setValue(event.target.value)} />;
}

it('covering and uncovering never remounts the app: typed text stays', () => {
  mounts = 0;
  render(<UnderCover><Field /></UnderCover>);
  fireEvent.change(field(), { target: { value: 'What is zakat?' } });
  const before = field();
  act(() => setTermsCovered(true));
  expect(app().hasAttribute('inert')).toBe(true);
  act(() => setTermsCovered(false));
  expect(app().hasAttribute('inert')).toBe(false);
  expect(field()).toBe(before);
  expect(field().value).toBe('What is zakat?');
  expect(mounts).toBe(1);
});

it('is inert at once when it mounts already covered', () => {
  act(() => setTermsCovered(true));
  render(<UnderCover><Field /></UnderCover>);
  expect(app().hasAttribute('inert')).toBe(true);
});

it('is no longer inert when the cover’s effects give focus back', () => {
  let inertThen: boolean | undefined;
  function Cover() {
    useLayoutEffect(() => {
      setTermsCovered(true);
      return () => setTermsCovered(false);
    }, []);
    // Where `useOverlayFocus` returns focus.
    useEffect(() => () => void (inertThen = app().hasAttribute('inert')), []);
    return null;
  }
  const tree = (covered: boolean) => (
    <>
      <UnderCover><Field /></UnderCover>
      {covered && <Cover />}
    </>
  );
  const view = render(tree(true));
  expect(app().hasAttribute('inert')).toBe(true);
  view.rerender(tree(false));
  expect(inertThen).toBe(false);
});

it('gives focus back to where it was, but never out of a sheet', async () => {
  render(<UnderCover><Field /></UnderCover>);
  const sheet = document.body.appendChild(document.createElement('button'));
  act(() => field().focus());
  act(() => setTermsCovered(true));
  field().blur();
  await act(async () => setTermsCovered(false));
  expect(document.activeElement).toBe(field());

  act(() => setTermsCovered(true));
  sheet.focus();
  await act(async () => setTermsCovered(false));
  expect(document.activeElement).toBe(sheet);
  sheet.remove();
});

it('the field hears that it has focus again, though the cover leaves inside a commit', async () => {
  const heard: string[] = [];
  function Cover() {
    useLayoutEffect(() => {
      setTermsCovered(true);
      return () => setTermsCovered(false);
    }, []);
    return null;
  }
  const tree = (covered: boolean) => (
    <>
      <UnderCover>
        <input data-testid="field" onFocus={() => heard.push('focus')} onBlur={() => heard.push('blur')} />
      </UnderCover>
      {covered && <Cover />}
    </>
  );
  const view = render(tree(false));
  act(() => field().focus());
  view.rerender(tree(true));
  // jsdom knows nothing of `inert`; a browser takes the focus.
  act(() => field().blur());
  await act(async () => view.rerender(tree(false)));
  expect(document.activeElement).toBe(field());
  expect(heard).toEqual(['focus', 'blur', 'focus']);
});
