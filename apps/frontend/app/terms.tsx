import React from 'react';
import { Platform } from 'react-native';
import Head from 'expo-router/head';
import { TERMS } from '@/constants/legal';
import { LegalPage } from '@/components/LegalPage';
import { useT } from '@/lib/i18n';

export default function TermsScreen() {
  const t = useT();
  return (
    <>
      {Platform.OS === 'web' && (
        <Head>
          <title>{t('about:termsPageTitle')}</title>
          <meta name="description" content={t('about:termsDescription')} />
        </Head>
      )}
      <LegalPage doc={TERMS} barTitle={t('terms')} />
    </>
  );
}
