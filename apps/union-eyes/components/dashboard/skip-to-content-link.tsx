'use client';

import { useTranslations } from 'next-intl';

/** First focus stop in the signed-in shell: moves keyboard and screen-reader users past the navigation. */
export function SkipToContentLink() {
  const t = useTranslations('common');
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-100 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-gray-900 focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
    >
      {t('skipToMainContent')}
    </a>
  );
}
