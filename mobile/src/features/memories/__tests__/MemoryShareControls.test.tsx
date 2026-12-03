import { fireEvent, render } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { MemoryShareControls } from '../components/MemoryShareControls';
import type { TripMemory } from '../types';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));

const memory: TripMemory = {
  id: 'memory', trip_id: 'trip', title: 'Trip video', status: 'ready', source_mode: 'auto', source_photo_count: 5,
  music: { key: '', title: '', artist: '', license: '', license_url: '', source_url: '' },
  duration_seconds: 20, created_by: { id: 'user', display_name: 'Mai' }, can_manage: true, can_download: true,
  share: { enabled: false, url: null }, render_error: null,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};

afterEach(() => jest.restoreAllMocks());

it('requires explicit confirmation before publishing a public link', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const change = jest.fn();
  const view = await render(<MemoryShareControls memory={memory} busy={false} onChange={change} />);

  await fireEvent.press(view.getByRole('button', { name: 'Enable public link' }));
  expect(change).not.toHaveBeenCalled();
  expect(alert.mock.calls[0]?.[1]).toBe('Anyone with the link can watch this video without signing in.');
  alert.mock.calls[0]?.[2]?.find((button) => button.text === 'Enable link')?.onPress?.();
  expect(change).toHaveBeenCalledWith(true);
});

it('describes the effect of disabling and gives members a copy action without a toggle', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const change = jest.fn();
  const shared: TripMemory = { ...memory, share: { enabled: true, url: 'https://example.com/memories/public' } };
  const view = await render(<MemoryShareControls memory={shared} busy={false} onChange={change} />);

  await fireEvent.press(view.getByRole('button', { name: 'Disable public link' }));
  expect(change).not.toHaveBeenCalled();
  expect(alert.mock.calls[0]?.[1]).toBe('The existing link will stop working.');
  alert.mock.calls[0]?.[2]?.find((button) => button.text === 'Disable link')?.onPress?.();
  expect(change).toHaveBeenCalledWith(false);

  await view.rerender(<MemoryShareControls memory={{ ...shared, can_manage: false }} busy={false} onChange={change} />);
  expect(view.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  expect(view.queryByRole('button', { name: 'Disable public link' })).toBeNull();
});
