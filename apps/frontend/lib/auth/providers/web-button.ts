/**
 * The one height Google's, Apple's and the submit button share on the web
 * (#532), and what follows from it. Google's library draws its button at a
 * few fixed heights, so its `medium` button is scaled evenly to this one.
 * `medium`, because Google never shows its personalised form there:
 * https://developers.google.com/identity/gsi/web/guides/personalized-button
 *
 * 46 is the tallest height at which Google's label fits a 320 px phone in
 * most of the app's languages.
 */
export const WEB_BUTTON_HEIGHT = 46;

/** The height of Google's `medium` button, in CSS pixels. */
export const GIS_MEDIUM_HEIGHT = 32;
/** The widest button Google's library draws, in CSS pixels. */
export const GIS_MAX_WIDTH = 400;

/** How much Google's button is enlarged where its label has room. */
export const GIS_SCALE = WEB_BUTTON_HEIGHT / GIS_MEDIUM_HEIGHT;

/** Past this width Google's button could not be as wide as the others. */
export const WEB_BUTTONS_MAX_WIDTH = GIS_MAX_WIDTH * GIS_SCALE;

/**
 * The label size Apple's button and the submit button share on the web.
 * Apple's guideline sets it, 43% of the button's height:
 * https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple
 * Google's label is 14 px at `medium` and cannot be set; enlarged with its
 * button it comes to 20.1.
 */
export const WEB_LABEL_SIZE = Math.round(WEB_BUTTON_HEIGHT * 0.43 * 10) / 10;

/** The width to ask Google for, before scaling, to fill `available`. */
export function gisWidth(available: number): number {
  return Math.min(GIS_MAX_WIDTH, Math.floor(available / GIS_SCALE));
}

/**
 * The scale for a button Google drew `drawn` wide in `available` space. A
 * label longer than the asked width makes Google draw a wider button, which
 * is then scaled down, evenly, until it fits.
 */
export function gisScale(available: number, drawn: number): number {
  if (available <= 0 || drawn <= 0) return GIS_SCALE;
  return Math.min(GIS_SCALE, available / drawn);
}

/**
 * The height of the first button in Google's element: all of it, except while
 * its iframe (`iframe` high) stands below the stand-in it is replacing.
 *
 * What is left beside the iframe counts as a stand-in only from half the
 * iframe's height. A stand-in is a whole button; a pixel or two of spacing or
 * rounding is not, and taking it for one would hide the final button for good.
 * So a doubtful case cuts nothing.
 */
export function gisFirstHeight(total: number, iframe: number): number {
  const beside = total - iframe;
  return iframe > 0 && beside >= iframe / 2 ? beside : total;
}

/** The room a label leaves on each side of a button: Apple's 8% of its width. */
const LABEL_MARGIN = 0.08;

/** The scale at which a label `needed` wide fits a button `room` wide. */
export function labelScale(room: number, needed: number): number {
  if (room <= 0 || needed <= 0) return 1;
  return Math.min(1, (room * (1 - 2 * LABEL_MARGIN)) / needed);
}
