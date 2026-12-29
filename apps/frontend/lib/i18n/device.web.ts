/** The browser's preferred languages, most preferred first. */
export async function deviceLanguages(): Promise<string[]> {
  if (typeof navigator === 'undefined') return [];
  const list = navigator.languages?.length ? navigator.languages : [navigator.language];
  return list.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0);
}
