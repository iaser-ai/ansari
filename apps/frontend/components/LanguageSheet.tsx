import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { fonts } from '@/constants/colors';
import { DURATION } from '@/constants/motion';
import { RADIUS, rounded } from '@/constants/radius';
import { PressableScale } from '@/components/PressableScale';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/Text';
import { isolateText, t as translate, useLanguage, useT } from '@/lib/i18n';
import { chooseLanguage, type ChooseResult } from '@/lib/i18n/choose';
import { LANGUAGES, selectableLanguages, type Language } from '@/lib/i18n/languages';
import { closeLanguageSheet, useLanguageSheet } from '@/lib/languageSheet';
import { confirmAction, showNotice } from '@/lib/notice';
import { toast } from '@/lib/toast';

/**
 * The interface language selector (#499): each language by its own name,
 * the one in force ticked. A choice applies at once and is saved on the
 * device (`lib/i18n/choose.ts`). On native, a language of the other
 * direction asks to restart the app first, and is refused while an answer
 * is being written or when it cannot be saved.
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
    setTimeout(() => void pickLanguage(code), DURATION.exit);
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

/** Choose `code`, asking and telling the reader what the choice needs. */
export async function pickLanguage(code: string): Promise<ChooseResult> {
  const endonym = LANGUAGES.find((language) => language.code === code)?.endonym ?? code;
  const result = await chooseLanguage(code, {
    confirmRestart: () =>
      confirmAction(
        translate('language'),
        // An Arabic name in an English sentence, and back: kept in its own run.
        translate('restartToSwitch', { language: isolateText(endonym) }),
        translate('restart'),
      ),
  });
  if (!result.applied) {
    if (result.reason === 'busy') {
      showNotice(
        translate('cantChangeLanguageWhileAnsariWritingAlertTitle'),
        translate('cantChangeLanguageWhileAnsariWritingAlertMessage'),
      );
    } else if (result.reason === 'not-saved') {
      toast.error(translate('languageNotSaved'));
    } else if (result.reason === 'next-launch') {
      toast(translate('appliesNextLaunch'));
    }
  }
  return result;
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
