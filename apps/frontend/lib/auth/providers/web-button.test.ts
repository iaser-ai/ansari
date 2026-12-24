import { describe, expect, it } from 'vitest';
import {
  GIS_MAX_WIDTH,
  GIS_MEDIUM_HEIGHT,
  GIS_SCALE,
  gisScale,
  gisWidth,
  WEB_BUTTON_HEIGHT,
  WEB_BUTTONS_MAX_WIDTH,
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
});
