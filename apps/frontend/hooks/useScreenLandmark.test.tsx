// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { useScreenLandmark } from './useScreenLandmark';

const nav = vi.hoisted(() => ({ focused: true }));
vi.mock('expo-router', () => ({ useIsFocused: () => nav.focused }));

function Field() {
  const [text, setText] = useState('');
  return <TextInput testID="field" value={text} onChangeText={setText} />;
}
const Page = () => (
  <View testID="page" {...useScreenLandmark()}>
    <Field />
  </View>
);

it('keeps the screen, and what is typed on it, while another page is on top', () => {
  nav.focused = true;
  const { rerender } = render(<Page />);
  const page = screen.getByTestId('page');
  fireEvent.change(screen.getByTestId('field'), { target: { value: 'What is sabr?' } });
  expect(page.getAttribute('aria-hidden')).toBeNull();
  expect(screen.getAllByRole('main')).toEqual([page]);

  for (const focused of [false, true]) {
    nav.focused = focused;
    rerender(<Page />);
    expect(screen.getByTestId('page')).toBe(page);
    expect((screen.getByTestId('field') as HTMLTextAreaElement).value).toBe('What is sabr?');
    // Behind another page it is out of the accessibility tree, landmark and all.
    expect(screen.queryAllByRole('main')).toHaveLength(focused ? 1 : 0);
  }
});
