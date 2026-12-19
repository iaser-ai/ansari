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
 *   theme or width change only redraws it. A credential is handed on only
 *   when its own `nonce` claim is the current nonce.
 * - A dismissed or blocked popup produces no callback, so the app sees and
 *   shows nothing. A script that fails to load, or a library that fails to
 *   initialise, is `unavailable`.
 * - A callback that arrives after the sheet unmounted is ignored.
 */
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { i18n, useLanguage } from '@/lib/i18n';
import { generateNonce } from '../crypto';
import { nonceClaim } from './jwt';
import { loadScript } from './load-script';
import type { GoogleRenderedButtonProps, GoogleSignIn } from './types';

export const GIS_URL = 'https://accounts.google.com/gsi/client';

/** GIS's widest button, in CSS pixels. */
const GIS_MAX_WIDTH = 400;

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

function GoogleWebButton({
  clientId,
  dark,
  disabled,
  onCredential,
  onUnavailable,
}: GoogleRenderedButtonProps) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const handlers = useRef({ onCredential, onUnavailable });
  const look = useRef({ dark, width });
  useEffect(() => {
    handlers.current = { onCredential, onUnavailable };
    look.current = { dark, width };
  });
  // The library, once it is initialised for this mount; null before.
  const ready = useRef<GisId | null>(null);

  // Draws (or redraws) Google's button into the host element.
  const draw = (id: GisId) => {
    const element = host.current;
    if (!element) return;
    const { dark: isDark, width: hostWidth } = look.current;
    element.replaceChildren();
    id.renderButton(element, {
      type: 'standard',
      theme: isDark ? 'filled_black' : 'outline',
      size: 'large',
      text: 'continue_with',
      shape: 'pill',
      logo_alignment: 'center',
      // Google's own words on its button, in the interface language (#499).
      locale: i18n.language,
      ...(hostWidth > 0 ? { width: Math.min(GIS_MAX_WIDTH, Math.floor(hostWidth)) } : {}),
    });
  };

  // Initialised once per client id (and per mount): a theme or width change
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
      const used = nonce;
      // A new nonce before the button can be used again.
      const again = setUp();
      handlers.current.onCredential({ token, nonce: used });
      // Practically unreachable (the generator worked a moment ago); the
      // button then can no longer be used, so it says so.
      if (!again) handlers.current.onUnavailable();
    }

    loadScript(GIS_URL).then(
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
    };
    // `draw` reads refs only, so the client id alone re-initialises.
  }, [clientId]);

  // A theme, width or language change redraws the button, with the same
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
  }, [dark, width, language]);

  return (
    <View
      testID="auth-google-web"
      aria-disabled={disabled}
      style={[styles.frame, disabled && { opacity: 0.6, pointerEvents: 'none' }]}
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
      <div ref={host} style={{ display: 'flex', justifyContent: 'center', colorScheme: 'light' }} />
    </View>
  );
}

export const googleSignIn: GoogleSignIn = { kind: 'rendered', Button: GoogleWebButton };

const styles = StyleSheet.create({
  frame: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

/**
 * Nothing to forget on the web: Google's rendered button shows its own
 * account chooser, and no One Tap session is ever started.
 */
export async function clearGoogleAccount(): Promise<void> {}
