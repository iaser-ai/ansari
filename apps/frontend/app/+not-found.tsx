import { Link, Stack } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { Text } from '@/components/Text';
import { useColors } from '@/hooks/useColors';
import { useLanguage, useT } from '@/lib/i18n';

export default function NotFoundScreen() {
  const colors = useColors();
  const t = useT();
  const language = useLanguage();

  return (
    <>
      <Stack.Screen options={{ title: t('errors:notFoundTitle') }} />
      <View
        // VoiceOver reads the screen in the interface language (#499).
        accessibilityLanguage={language}
        style={[styles.container, { backgroundColor: colors.background }]}
      >
        <Text style={[styles.title, { color: colors.foreground }]}>
          {t('errors:notFound')}
        </Text>

        <Link href="/" style={styles.link}>
          <Text style={[styles.linkText, { color: colors.link }]}>
            {t('errors:goHome')}
          </Text>
        </Link>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
  },
  link: {
    marginTop: 15,
    paddingVertical: 15,
  },
  // Underlined, because the colour no longer marks it: emphasis ink and
  // a rule beneath it are how a printed page says "this is a link".
  linkText: {
    fontSize: 14,
    textDecorationLine: 'underline',
  },
});
