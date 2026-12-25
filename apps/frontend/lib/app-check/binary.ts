/**
 * What the installed binary says about itself (#530). Both modules are read
 * with `import()` so a failure to load one means "not known" rather than an
 * app that does not start (tests/native-lazy-imports.test.ts).
 */

export type Binary = {
  /** The version people see in the store. The server requires it and compares nothing with it. */
  version: string;
  /** CFBundleVersion / versionCode: the number EAS assigns, and the one the server's minimum is compared with. */
  build: string;
};

/** Null when the build number is not a whole number: the server would answer 400. */
export async function readBinary(): Promise<Binary | null> {
  try {
    const Application = await import('expo-application');
    const build = Application.nativeBuildVersion ?? '';
    if (!/^\d+$/.test(build)) return null;
    return { version: Application.nativeApplicationVersion ?? '', build };
  } catch {
    return null;
  }
}

/** The EAS update channel the binary was built with; null when there is none or it cannot be read. */
export async function readChannel(): Promise<string | null> {
  try {
    const Updates = await import('expo-updates');
    return Updates.channel ?? null;
  } catch {
    return null;
  }
}
