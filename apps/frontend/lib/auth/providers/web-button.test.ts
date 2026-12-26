import { describe, expect, it } from 'vitest';
import {
  GIS_MAX_WIDTH,
  GIS_MEDIUM_HEIGHT,
  GIS_SCALE,
  gisScale,
  gisWidth,
  labelScale,
  WEB_BUTTON_HEIGHT,
  WEB_BUTTONS_MAX_WIDTH,
  gisFirstHeight,
} from './web-button';

/** Google's button on the web, scaled to the height of ours (#532). */
describe('the shared web button size', () => {
  it("Google's medium button scales to the shared height", () => {
    expect(GIS_MEDIUM_HEIGHT * GIS_SCALE).toBe(WEB_BUTTON_HEIGHT);
  });

  it.each([280, 335, 364, 390, 500, WEB_BUTTONS_MAX_WIDTH])('fills %d px, never over it, within 2 px', (available) => {
    const asked = gisWidth(available);
    const shown = asked * gisScale(available, asked);
    expect(Number.isInteger(asked)).toBe(true);
    expect(asked).toBeLessThanOrEqual(GIS_MAX_WIDTH);
    expect(shown).toBeLessThanOrEqual(available);
    expect(shown).toBeGreaterThan(available - 2);
  });

  it('never asks for more than Google draws', () => {
    expect(gisWidth(2000)).toBe(GIS_MAX_WIDTH);
  });

  it('a label that needs more room is scaled down until it fits', () => {
    // Indonesian on a 320 px phone: 210 px at medium, 280 px of room.
    expect(210 * gisScale(280, 210)).toBeCloseTo(280);
    expect(gisScale(280, 210)).toBeLessThan(GIS_SCALE);
  });

  it('before anything is measured, the full scale', () => {
    expect(gisScale(0, 0)).toBe(GIS_SCALE);
    expect(gisScale(280, 0)).toBe(GIS_SCALE);
  });

  it("Apple's label keeps its size where it fits, and shrinks to leave Apple's margin where it does not", () => {
    expect(labelScale(348, 220)).toBe(1);
    expect(278 * (1 - 0.16)).toBeCloseTo(290 * labelScale(278, 290));
    expect(labelScale(0, 0)).toBe(1);
  });
});

describe('the first button in Google’s element (#586)', () => {
  it.each([
    ['nothing drawn yet', 0, 0, 0],
    ['the stand-in alone', 32, 0, 32],
    ['the stand-in above the iframe', 64, 32, 32],
    ['the stand-in above a taller iframe', 76, 44, 32],
    ['the iframe alone', 32, 32, 32],
    ['the iframe with 2 px of spacing', 34, 32, 34],
    ['the iframe with a fraction of a pixel', 32, 31.4, 32],
    ['just under half: spacing', 47, 32, 47],
    ['an iframe taller than its element', 32, 33, 32],
  ])('%s', (_name, total, iframe, first) => {
    expect(gisFirstHeight(total, iframe)).toBe(first);
  });
});
