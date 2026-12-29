/**
 * The device's preferred languages on native, most preferred first.
 *
 * `expo-localization` is loaded with `import()`, like the other native
 * modules added after a store build (#466): JavaScript delivered to a
 * binary without it gets English rather than a crash at launch.
 */
export async function deviceLanguages(): Promise<string[]> {
  try {
    const { getLocales } = await import('expo-localization');
    return getLocales()
      .map((locale) => locale.languageTag)
      .filter((tag): tag is string => typeof tag === 'string' && tag.length > 0);
  } catch {
    return [];
  }
}
