// Each face from its own folder, never from a package's index: the index
// `require`s every weight the family has, and Metro bundles every file a
// module requires, used or not (#509 review: the two Arabic packages put
// 13 TTFs, 2.5 MB, into the APK for the 6 faces used).
// `tests/font-imports.test.ts` keeps it so.
import { useFonts } from '@expo-google-fonts/inter/useFonts';
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Literata_300Light } from '@expo-google-fonts/literata/300Light';
import { Literata_300Light_Italic } from '@expo-google-fonts/literata/300Light_Italic';
import { Literata_400Regular } from '@expo-google-fonts/literata/400Regular';
import { Literata_500Medium } from '@expo-google-fonts/literata/500Medium';
import { Literata_500Medium_Italic } from '@expo-google-fonts/literata/500Medium_Italic';
import { Literata_600SemiBold } from '@expo-google-fonts/literata/600SemiBold';
import { Amiri_400Regular } from '@expo-google-fonts/amiri/400Regular';
import { NotoSansArabic_400Regular } from '@expo-google-fonts/noto-sans-arabic/400Regular';
import { NotoSansArabic_500Medium } from '@expo-google-fonts/noto-sans-arabic/500Medium';
import { NotoSansArabic_600SemiBold } from '@expo-google-fonts/noto-sans-arabic/600SemiBold';
import { NotoSansArabic_700Bold } from '@expo-google-fonts/noto-sans-arabic/700Bold';
import { NotoNaskhArabic_500Medium } from '@expo-google-fonts/noto-naskh-arabic/500Medium';
import { NotoNaskhArabic_600SemiBold } from '@expo-google-fonts/noto-naskh-arabic/600SemiBold';
import { I18nManager } from 'react-native';

/**
 * The Arabic interface faces (#499), registered only in a right-to-left
 * run: `constants/colors.ts` names them for the interface roles then, and
 * never otherwise, so an English run loads nothing it does not use. The
 * direction cannot change without a reload, so neither can this set.
 */
const ARABIC_INTERFACE_FACES = I18nManager.isRTL
  ? {
      NotoSansArabic_400Regular,
      NotoSansArabic_500Medium,
      NotoSansArabic_600SemiBold,
      NotoSansArabic_700Bold,
      NotoNaskhArabic_500Medium,
      NotoNaskhArabic_600SemiBold,
    }
  : {};

/**
 * Ansari's type, loaded the way native wants it.
 *
 * The faces are bundled into the binary, the runtime loader registers
 * them, and the splash screen covers the wait — so gating the first
 * render on this costs the reader nothing and guarantees no text is
 * ever set in a substitute face.
 *
 * The web takes the other route entirely (see `useAppFonts.web.ts`):
 * there the faces are real web fonts declared in the document, the
 * browser has them before it paints, and none of these TTFs are in the
 * bundle at all.
 *
 * Returns whether the app may render — loaded, or failed in a way that
 * waiting longer will not fix.
 */
export function useAppFonts(): boolean {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Literata_300Light,
    Literata_300Light_Italic,
    Literata_400Regular,
    Literata_500Medium,
    // Bold-italic inside an answer. Without the real face loaded the
    // renderer would ask for a synthetic slant and silently get the
    // upright medium instead, collapsing bold-italic onto bold.
    Literata_500Medium_Italic,
    // The display grade: titles, the brand, a card's heading. Literata
    // carries those too, so the app has one serif rather than two.
    Literata_600SemiBold,
    Amiri_400Regular,
    ...ARABIC_INTERFACE_FACES,
  });

  return fontsLoaded || !!fontError;
}
