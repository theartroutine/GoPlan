import { AxiosError } from 'axios';
import { buildMemoryInput, getMemoryCreationError } from '../createMemoryInput';

const limits = { min: 2, max: 3, auto_pick: 7 };

it('validates distinct manual photo IDs against the limits returned by the API', () => {
  expect(buildMemoryInput(null, '', 'manual', ['a', 'b'])).toBeNull();
  expect(buildMemoryInput(limits, '', 'manual', ['a', 'a'])).toBeNull();
  expect(buildMemoryInput(limits, '', 'manual', ['a', 'b', 'c', 'd'])).toBeNull();
  expect(buildMemoryInput(limits, '', 'manual', ['a', 'b', 'c'])).toEqual({
    title: '', source_mode: 'manual', photo_ids: ['a', 'b', 'c'],
  });
  expect(buildMemoryInput({ ...limits, min: 1 }, '  Road trip  ', 'manual', ['a'])).toEqual({
    title: 'Road trip', source_mode: 'manual', photo_ids: ['a'],
  });
});

it('sends an empty selection in auto mode and enforces the title limit', () => {
  expect(buildMemoryInput(limits, '  ', 'auto', ['a'])).toEqual({
    title: '', source_mode: 'auto', photo_ids: [],
  });
  expect(buildMemoryInput(limits, 'x'.repeat(121), 'auto', [])).toBeNull();
});

it.each([
  ['MEMORY_RENDER_ALREADY_RUNNING', 'Wait for your current memory video to finish before creating another.', true],
  ['MEMORY_RENDER_TRIP_LIMIT_REACHED', 'This trip already has too many memory videos rendering.', true],
  ['MEMORY_INVALID_PHOTO_SELECTION', 'Select at least 5 photos.', false],
])('classifies %s and preserves the specific backend copy', (error_code, detail, quota) => {
  const error = Object.assign(new AxiosError(), { response: { status: 400, data: { error_code, detail } } });
  expect(getMemoryCreationError(error)).toMatchObject({ errorCode: error_code, quota, message: detail });
});
