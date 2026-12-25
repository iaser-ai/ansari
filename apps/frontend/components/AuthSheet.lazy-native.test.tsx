// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * Over-the-air safety (#466, spec section 3): JavaScript delivered to an
 * older binary, one built without the native sign-in modules, must not crash
 * at launch; the first tap gives `unavailable`. Here the iPhone's own
 * provider files (`google.native.ts`, `apple.ios.ts`, `crypto.native.ts`) run
 * under the REAL sign-in sheet and the REAL auth context, while each native
 * module throws the moment it is evaluated, as a missing native module does.
 *
 * Importing the sheet and the context evaluates none of them. Only a tap
 * does, and it ends as `unavailable`. (The source-level pin, that these
 * modules are reached only through `import()`, is in
 * tests/native-lazy-imports.test.ts.)
 */

const os = vi.hoisted(() => ({ value: "ios" }));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      get OS() {
        return os.value;
      },
    },
  };
});

vi.mock("react-native-reanimated", async () => {
  const { Text, View } = await import("react-native");
  const chain = (): unknown => new Proxy({}, { get: () => () => chain() });
  return {
    default: { View, Text },
    FadeIn: chain(),
    ReduceMotion: { System: "system" },
    useReducedMotion: () => false,
    Easing: { bezier: () => () => 0 },
    cubicBezier: () => "ease-out",
    useAnimatedStyle: (fn: () => object) => fn(),
  };
});
vi.mock("react-native-keyboard-controller", () => ({
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 } }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@expo/vector-icons", () => ({ Feather: () => null }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("@/lib/haptics", () => ({ tapHaptic: () => {} }));
vi.mock("@/components/PressableScale", async () => {
  const { Pressable } = await import("react-native");
  return { PressableScale: Pressable };
});
vi.mock("@/components/AnsariMarkBrass", () => ({ AnsariMarkBrass: () => null }));
vi.mock("@/components/BrandMarks", () => ({ AppleMark: () => null, GoogleMark: () => null }));
// By default the sheet is gone the moment it closes. With `leaving` set it
// stays mounted after closing, as the real `Sheet` does through its exit
// animation, until `exit()` (its `onExited`).
const sheet = vi.hoisted(() => ({ leaving: false, exited: null as null | (() => void) }));
vi.mock("@/components/Sheet", () => ({
  Sheet: ({
    open,
    header,
    children,
    onExited,
  }: {
    open: boolean;
    header: React.ReactNode;
    children: React.ReactNode;
    onExited?: () => void;
  }) => {
    sheet.exited = onExited ?? null;
    return open || sheet.leaving ? (
      <div data-testid="sheet" data-open={String(open)}>
        {header}
        {children}
      </div>
    ) : null;
  },
}));

// The platform resolution Metro does on iOS: the native provider files.
vi.mock(
  "@/lib/auth/providers/google",
  async () => await import("@/lib/auth/providers/google.native")
);
vi.mock("@/lib/auth/providers/apple", async () => await import("@/lib/auth/providers/apple.ios"));

// A binary without the native modules: each throws when evaluated, and
// counts that it was.
const evaluated = vi.hoisted(() => ({ google: 0, apple: 0, crypto: 0 }));
vi.mock("react-native-nitro-google-signin", () => {
  evaluated.google += 1;
  throw new Error("NitroModules are not available");
});
vi.mock("expo-apple-authentication", () => {
  evaluated.apple += 1;
  throw new Error("Cannot find native module 'ExpoAppleAuthentication'");
});
vi.mock("expo-crypto", () => {
  evaluated.crypto += 1;
  throw new Error("Cannot find native module 'ExpoCrypto'");
});

vi.mock("@/lib/auth/store", () => ({
  loadSession: vi.fn(async () => ({
    accessToken: "jwt",
    sessionToken: "session",
    firstName: "",
    lastName: "",
    isGuest: true,
  })),
  saveSession: vi.fn(async () => {}),
  clearSession: vi.fn(async () => {}),
  loadGuestCredentials: vi.fn(async () => null),
  saveGuestCredentials: vi.fn(async () => {}),
  clearGuestCredentials: vi.fn(async () => {}),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

// The first tap loads modules on demand; under a loaded test machine (the
// bundle check's exports run beside this file) that can pass a second.
const SLOW = { timeout: 30_000 };

describe("an older binary without the native sign-in modules", () => {
  it("importing the sheet and the auth context evaluates no native module and does not throw", async () => {
    await expect(import("@/lib/auth/context")).resolves.toBeTruthy();
    await expect(import("@/components/AuthSheet")).resolves.toBeTruthy();
    expect(evaluated).toEqual({ google: 0, apple: 0, crypto: 0 });
  });

  it(
    "the app starts with the sheet up, and each first tap is unavailable",
    { timeout: 90_000 },
    async () => {
      for (const [name, value] of Object.entries({
        EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: "web.apps.googleusercontent.com",
        EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: "ios.apps.googleusercontent.com",
        EXPO_PUBLIC_APPLE_SIGN_IN: "true",
      })) {
        vi.stubEnv(name, value);
      }
      const { AuthProvider } = await import("@/lib/auth/context");
      const { AuthSheet } = await import("@/components/AuthSheet");
      const { openAuthSheet, closeAuthSheet } = await import("@/lib/authSheet");
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AuthProvider>
            <AuthSheet />
          </AuthProvider>
        </QueryClientProvider>
      );
      act(() => openAuthSheet("login"));
      expect(evaluated).toEqual({ google: 0, apple: 0, crypto: 0 });

      fireEvent.click(screen.getByTestId("auth-apple"));
      await waitFor(
        () =>
          expect(screen.getByTestId("auth-provider-note").textContent).toBe(
            "Sign in with Apple isn't available right now. Use your email below."
          ),
        SLOW
      );
      // The Apple attempt has ended; tap Google only once its button is live
      // again (a tap on a disabled button starts nothing).
      await waitFor(
        () =>
          expect(
            screen.getByTestId("auth-google").getAttribute("aria-disabled"),
          ).not.toBe("true"),
        SLOW,
      );
      fireEvent.click(screen.getByTestId("auth-google"));
      await waitFor(
        () =>
          expect(screen.getByTestId("auth-provider-note").textContent).toBe(
            "Sign in with Google isn't available right now. Use your email below."
          ),
        SLOW
      );
      // Only the taps reached for the modules.
      expect(evaluated.apple).toBeGreaterThan(0);
      expect(evaluated.google).toBeGreaterThan(0);
      act(() => closeAuthSheet());
    }
  );
});
