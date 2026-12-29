/**
 * Google on the web (#466, spec section 4): Google Identity Services'
 * rendered button, which returns an ID token to the page.
 *
 * - Only the rendered button is used. `google.accounts.id.prompt()` (One Tap)
 *   is never called: Google can suppress it without the person acting.
 * - The script loads when the sheet opens (the button mounts with it), from
 *   Google's own origin, and never before.
 * - GIS takes the nonce at initialisation. The button is initialised with a
 *   fresh nonce when it mounts, and again the moment a credential arrives,
 *   before the credential is handed on, so no nonce is ever used twice. A
 *   width or language change only redraws it, and the end of a wait does
 *   nothing to it: its window may still be open, with that nonce. A
 *   credential is handed on only when its own `nonce` claim is the current
 *   nonce.
 * - An attempt starts with Google's `click_listener`, which runs even when the
 *   window was blocked. Google never says that its window was cancelled,
 *   closed or blocked, so `watchReturn` decides when the wait is over (#532).
 *   A script that fails to load, or a library that fails to initialise, is
 *   `unavailable`.
 * - The button is Google's `medium` one, scaled evenly to the height of ours
 *   (`web-button.ts`), white in both modes like Apple's at night.
 * - Google's library shows a stand-in, puts its iframe under it, and removes
 *   the stand-in a moment later. The first of the two keeps its place and the
 *   second is cut off until then (#586). Before Google has drawn anything, its
 *   place is a flat tint: a background of the frame itself, nothing to press.
 * - A callback that arrives after the sheet unmounted is ignored.
 */
import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { StyleSheet, View } from 'react-native';

import { RADIUS } from '@/constants/radius';
import { useColors } from '@/hooks/useColors';
import { i18n, useLanguage } from '@/lib/i18n';
import { LANGUAGES } from '@/lib/i18n/languages';
import { generateNonce } from '../crypto';
import { nonceClaim } from './jwt';
import { loadScript } from './load-script';
import type { GoogleRenderedButtonProps, GoogleSignIn } from './types';
import { GIS_MEDIUM_HEIGHT, gisFirstHeight, gisScale, gisWidth } from './web-button';
import { watchReturn } from './window-return';

export const GIS_URL = 'https://accounts.google.com/gsi/client';

/**
 * GIS's address with its language: `hl`, from "locale" in Google's reference,
 * https://developers.google.com/identity/gsi/web/reference/js-reference#locale
 * It sets the words of the button GIS shows until its iframe has loaded. Only
 * one of the app's own languages is ever added.
 */
export function gisUrl(language: string): string {
  const known = LANGUAGES.find(({ code }) => code === language);
  return known ? `${GIS_URL}?hl=${encodeURIComponent(known.code)}` : GIS_URL;
}

// The address the page's one copy of GIS is loaded from. Kept across language
// changes, which must not add a second copy; forgotten when the load fails.
let loadedFrom: string | null = null;

async function loadGis(): Promise<void> {
  const src = (loadedFrom ??= gisUrl(i18n.language));
  try {
    await loadScript(src);
  } catch (error) {
    if (loadedFrom === src) loadedFrom = null;
    throw error;
  }
}

interface GisCredentialResponse {
  credential?: unknown;
}

interface GisId {
  initialize(config: {
    client_id: string;
    nonce: string;
    callback: (response: GisCredentialResponse) => void;
    auto_select: boolean;
  }): void;
  renderButton(parent: HTMLElement, options: Record<string, unknown>): void;
}

function gisId(): GisId | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { google?: { accounts?: { id?: GisId } } }).google?.accounts?.id;
}

/**
 * The height Google's iframe takes in the page, 0 while it has no size. The
 * iframe is larger than its button, by negative margins, for the focus ring.
 */
function iframeHeight(host: HTMLElement): number {
  const iframe = host.querySelector('iframe');
  if (!iframe || iframe.offsetHeight === 0) return 0;
  const { marginTop, marginBottom } = getComputedStyle(iframe);
  return iframe.offsetHeight + (parseFloat(marginTop) || 0) + (parseFloat(marginBottom) || 0);
}

function GoogleWebButton({
  clientId,
  disabled,
  onAttemptStart,
  onAttemptEnd,
  onCredential,
  onUnavailable,
}: GoogleRenderedButtonProps) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // What Google drew, before scaling: its width, its first button's height (0
  // before there is one), and the height of a second one below it.
  const [drawnWidth, setDrawnWidth] = useState(0);
  const [first, setFirst] = useState(0);
  const [look, setLook] = useState({ empty: true, second: 0 });
  const handlers = useRef({ onAttemptStart, onAttemptEnd, onCredential, onUnavailable });
  const hostWidth = useRef(width);
  useEffect(() => {
    handlers.current = { onAttemptStart, onAttemptEnd, onCredential, onUnavailable };
    hostWidth.current = width;
  });
  // Stops watching for the person's return; null when nothing is waited for.
  const stopWaiting = useRef<(() => void) | null>(null);
  const endWait = () => {
    stopWaiting.current?.();
    stopWaiting.current = null;
  };
  // Google's window was asked for (it may have been blocked).
  const onClick = () => {
    if (!ready.current) return;
    endWait();
    handlers.current.onAttemptStart();
    stopWaiting.current = watchReturn((reason) => {
      stopWaiting.current = null;
      handlers.current.onAttemptEnd(reason);
    });
  };
  // The library, once it is initialised for this mount; null before.
  const ready = useRef<GisId | null>(null);

  // Draws (or redraws) Google's button into the host element.
  const draw = (id: GisId) => {
    const element = host.current;
    if (!element) return;
    const available = hostWidth.current;
    element.replaceChildren();
    id.renderButton(element, {
      type: 'standard',
      theme: 'outline',
      size: 'medium',
      text: 'continue_with',
      shape: 'pill',
      logo_alignment: 'center',
      // Google's own words on its button, in the interface language (#499).
      locale: i18n.language,
      ...(available > 0 ? { width: gisWidth(available) } : {}),
      click_listener: onClick,
    });
  };

  // Initialised once per client id (and per mount): a width change
  // only redraws, so it never swaps the nonce under a popup that is open.
  useEffect(() => {
    let live = true;
    let nonce: string | null = null;

    // A fresh nonce, then initialise. False when it cannot be done; the
    // nonce is then cleared, so no credential can be handed on with an old one.
    const initialise = (id: GisId): boolean => {
      nonce = null;
      const fresh = generateNonce();
      if (fresh.kind !== 'nonce') return false;
      id.initialize({ client_id: clientId, nonce: fresh.nonce, callback: onResponse, auto_select: false });
      nonce = fresh.nonce;
      return true;
    };

    const setUp = (): boolean => {
      const id = gisId();
      if (!id || !host.current) return false;
      try {
        if (!initialise(id)) return false;
        draw(id);
      } catch {
        nonce = null;
        return false;
      }
      ready.current = id;
      return true;
    };

    function onResponse(response: GisCredentialResponse) {
      if (!live) return;
      const token = response?.credential;
      // Only a credential minted for this attempt's nonce is handed on. One
      // from an earlier initialisation (a popup left open across a close and
      // reopen of the sheet) names another nonce and is dropped.
      if (typeof token !== 'string' || !token || nonce === null || nonceClaim(token) !== nonce) {
        return;
      }
      endWait();
      const used = nonce;
      // A new nonce before the button can be used again.
      const again = setUp();
      handlers.current.onCredential({ token, nonce: used });
      // Practically unreachable (the generator worked a moment ago); the
      // button then can no longer be used, so it says so.
      if (!again) handlers.current.onUnavailable();
    }

    loadGis().then(
      () => {
        if (live && !setUp()) handlers.current.onUnavailable();
      },
      () => {
        if (live) handlers.current.onUnavailable();
      },
    );
    return () => {
      live = false;
      ready.current = null;
      // Not reported: what unmounts the button (closing, `onUnavailable`) frees the card itself.
      endWait();
    };
    // `draw` reads refs only, so the client id alone re-initialises.
  }, [clientId]);

  // A width or language change redraws the button, with the same
  // initialisation (the web switches language live, with the sheet open).
  const language = useLanguage();
  useEffect(() => {
    const id = ready.current;
    if (!id) return;
    try {
      draw(id);
    } catch {
      handlers.current.onUnavailable();
    }
  }, [width, language]);

  // How large Google really drew it: a long label makes it wider than asked,
  // and while its library swaps the stand-in for the iframe there are two.
  useEffect(() => {
    const element = host.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    let shown = { empty: true, second: 0 };
    const observer = new ResizeObserver(() => {
      const height = element.offsetHeight;
      const top = gisFirstHeight(height, iframeHeight(element));
      const empty = top === 0;
      const second = height - top;
      // Before the browser paints this: a plain update comes a frame late.
      // Only what changes no size. A size changed here would make the browser
      // report a "ResizeObserver loop" error on the page. And only when one
      // of them did change: a flush can take another pending update with it.
      if (shown.empty !== empty || shown.second !== second) {
        shown = { empty, second };
        flushSync(() => setLook({ empty, second }));
      }
      setDrawnWidth(element.offsetWidth);
      setFirst(top);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const colors = useColors();
  const scale = gisScale(width, drawnWidth);

  return (
    <View
      testID="auth-google-web"
      aria-disabled={disabled}
      // As tall as the button looks, so the gap below it stays the sheet's own
      // where a long label has made the button smaller.
      style={[
        styles.frame,
        { height: (first || GIS_MEDIUM_HEIGHT) * scale },
        look.empty && { backgroundColor: colors.waitingFill, borderRadius: RADIUS.pill },
        disabled && { opacity: 0.6, pointerEvents: 'none' },
      ]}
      onLayout={(event) => {
        const next = Math.floor(event.nativeEvent.layout.width);
        if (next > 0 && next !== width) setWidth(next);
      }}
    >
      {/*
        Google's library draws its button, an iframe, into this element.
        Google's document declares no colour scheme, so it is light in both
        modes, and a browser puts an opaque white backdrop behind an iframe
        whose own scheme differs from its document's. The iframe inherits
        this element's scheme, so it stays light on a dark page too (#497).
      */}
      <div
        ref={host}
        // Out of the keyboard's reach too while the sheet is locked.
        inert={disabled}
        style={{
          display: 'flex',
          flexShrink: 0,
          justifyContent: 'center',
          colorScheme: 'light',
          transform: `scale(${scale})`,
          // From the top, so a second button below never moves the first.
          transformOrigin: 'top',
          // Only while there is a second one, and only from below: Google's
          // focus ring is drawn outside its button's box.
          clipPath: look.second > 0 ? `inset(-100vmax -100vmax ${look.second}px)` : 'none',
        }}
      />
    </View>
  );
}

export const googleSignIn: GoogleSignIn = { kind: 'rendered', Button: GoogleWebButton };

const styles = StyleSheet.create({
  frame: {
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
});

/**
 * Nothing to forget on the web: Google's rendered button shows its own
 * account chooser, and no One Tap session is ever started.
 */
export async function clearGoogleAccount(): Promise<void> {}
