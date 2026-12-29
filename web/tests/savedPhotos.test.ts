import { describe, expect, test } from 'vitest';
import { photosToRemove } from '../src/logic/logic';

const photo = (path: string, size: number, used: number) => ({ path, size, used });

describe('saved photos', () => {
  test('nothing is removed under the limit', () => {
    expect(photosToRemove([photo('a', 50, 1), photo('b', 50, 2)], new Set(), 100)).toEqual([]);
  });
  test('the least recently viewed go first, down to 90% of the limit', () => {
    expect(photosToRemove([photo('new', 40, 3), photo('old', 40, 1), photo('mid', 40, 2)], new Set(), 100)).toEqual(['old']);
  });
  test('photos of open problems go last', () => {
    const photos = [photo('open', 60, 1), photo('x', 30, 2), photo('y', 30, 3)];
    expect(photosToRemove(photos, new Set(['open']), 100)).toEqual(['x']);
    expect(photosToRemove(photos, new Set(['open']), 50)).toEqual(['x', 'y', 'open']);
  });
});
