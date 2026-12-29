import React from 'react';
import { Platform } from 'react-native';
import Head from 'expo-router/head';
import { PRIVACY } from '@/constants/legal';
import { LegalPage } from '@/components/LegalPage';
import { useT } from '@/lib/i18n';

export default function PrivacyScreen() {
  const t = useT();
  return (
    <>
      {Platform.OS === 'web' && (
        <Head>
          <title>{t('about:privacyPageTitle')}</title>
          <meta name="description" content={t('about:privacyDescription')} />
        </Head>
      )}
      <LegalPage doc={PRIVACY} barTitle={t('privacy')} />
    </>
  );
}
