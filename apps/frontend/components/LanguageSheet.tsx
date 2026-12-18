import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { fonts } from '@/constants/colors';
import { DURATION } from '@/constants/motion';
import { RADIUS, rounded } from '@/constants/radius';
import { PressableScale } from '@/components/PressableScale';
import { Sheet } from '@/components/Sheet';
import { useLanguage, useT } from '@/lib/i18n';
import { chooseLanguage } from '@/lib/i18n/choose';
import { selectableLanguages, type Language } from '@/lib/i18n/languages';
import { closeLanguageSheet, useLanguageSheet } from '@/lib/languageSheet';

/**
 * The interface language selector (#499): each language by its own name,
 * the one in force ticked. A choice applies at once and is saved on the
 * device (`lib/i18n/choose.ts`).
 *
 * Lists the offered languages, or every language with a catalogue in a
 * build that shows drafts. Mounted once by the root layout and raised from
 * the rail's footer, which shows its row only when there is a choice.
 */
export function LanguageSheet() {
  const colors = useColors();
  const t = useT();
  const open = useLanguageSheet();
  const current = useLanguage();
  const languages = selectableLanguages();

  const choose = (code: string) => {
    closeLanguageSheet();
    // After the sheet has left: the whole interface re-renders in the new
    // language, and a sheet halfway out is no place to watch it happen.
    setTimeout(() => void chooseLanguage(code), DURATION.exit);
  };

  return (
    <Sheet
      open={open}
      onClose={closeLanguageSheet}
      accessibilityViewIsModal
      accessibilityLabel={t('selectLanguage')}
      dialogStyle={styles.dialog}
      header={
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: colors.strongForeground }]}
        >
          {t('selectLanguage')}
        </Text>
      }
    >
      <View style={styles.list} accessibilityRole="radiogroup">
        {languages.map((language) => (
          <Choice
            key={language.code}
            language={language}
            selected={language.code === current}
            onPress={() => choose(language.code)}
          />
        ))}
      </View>
    </Sheet>
  );
}

function Choice({
  language,
  selected,
  onPress,
}: {
  language: Language;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      // react-native-web reads the ARIA prop, not `accessibilityState`.
      aria-checked={selected}
      accessibilityLabel={language.endonym}
      // Each name is read in its own language, whatever the interface's.
      accessibilityLanguage={language.code}
      testID={`language-${language.code}`}
      style={(state) => [
        styles.choice,
        { backgroundColor: state.pressed ? colors.lifted : 'transparent' },
      ]}
    >
      <Text
        // A name keeps its own direction, so العربية reads right to left in
        // an English list and English left to right in an Arabic one.
        style={[styles.choiceText, { color: colors.foreground, writingDirection: language.dir }]}
      >
        {language.endonym}
      </Text>
      {selected ? <Feather name="check" size={17} color={colors.foreground} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  // On desktop a centred dialog the width of a short list, not the window.
  dialog: {
    maxWidth: 360,
  },
  title: {
    fontSize: 19,
    fontFamily: fonts.display,
  },
  list: {
    paddingTop: 4,
  },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
    minHeight: 52,
    paddingHorizontal: 8,
    ...rounded(RADIUS.md),
    cursor: 'pointer',
  },
  choiceText: {
    fontSize: 15.5,
    fontFamily: fonts.bodyMedium,
  },
});
