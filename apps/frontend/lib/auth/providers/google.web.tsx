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
 *   before the credential is handed on, so no nonce is ever used twice.
 * - A dismissed or blocked popup produces no callback, so the app sees and
 *   shows nothing. A script that fails to load, or a library that fails to
 *   initialise, is `unavailable`.
 * - A callback that arrives after the sheet unmounted is ignored.
 */
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { generateNonce } from '../crypto';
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
  useEffect(() => {
    handlers.current = { onCredential, onUnavailable };
  });

  useEffect(() => {
    let live = true;
    let nonce: string | null = null;

    // Initialise with a fresh nonce and draw the button. False when it
    // cannot be done (no library, no element, no nonce).
    const setUp = (): boolean => {
      const id = gisId();
      const element = host.current;
      if (!id || !element) return false;
      const fresh = generateNonce();
      if (fresh.kind !== 'nonce') return false;
      nonce = fresh.nonce;
      id.initialize({ client_id: clientId, nonce, callback: onResponse, auto_select: false });
      element.replaceChildren();
      id.renderButton(element, {
        type: 'standard',
        theme: dark ? 'filled_black' : 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'pill',
        logo_alignment: 'center',
        ...(width > 0 ? { width: Math.min(GIS_MAX_WIDTH, Math.floor(width)) } : {}),
      });
      return true;
    };

    const trySetUp = (): boolean => {
      try {
        return setUp();
      } catch {
        return false;
      }
    };

    function onResponse(response: GisCredentialResponse) {
      if (!live) return;
      const used = nonce;
      // A new nonce before the button can be used again.
      const ready = trySetUp();
      const token = response?.credential;
      if (typeof token === 'string' && token && used) {
        handlers.current.onCredential({ token, nonce: used });
      }
      if (!ready) handlers.current.onUnavailable();
    }

    loadScript(GIS_URL).then(
      () => {
        if (live && !trySetUp()) handlers.current.onUnavailable();
      },
      () => {
        if (live) handlers.current.onUnavailable();
      },
    );
    return () => {
      live = false;
    };
  }, [clientId, dark, width]);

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
      {/* Google's library draws its button into this element. */}
      <div ref={host} style={{ display: 'flex', justifyContent: 'center' }} />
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
