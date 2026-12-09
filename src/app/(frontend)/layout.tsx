import React from 'react'
import type { Metadata } from 'next'
import { Tajawal } from 'next/font/google'
import { Analytics } from '@vercel/analytics/next'
import './styles.css'

import { AdSlot } from '@/components/AdSlot'
import { ConsentBanner } from '@/components/ConsentBanner'
import { ConsentMode } from '@/components/ConsentMode'
import { OneSignalInit } from '@/components/OneSignalInit'
import { Header } from '@/components/Header'
import { Footer } from '@/components/Footer'
import { GamProvider } from '@/components/GamSlot'
import { GamBottom, GamSkin, GamTop } from '@/components/GamSiteSlots'
import { GoogleAnalytics } from '@/components/GoogleAnalytics'
import { JsonLd } from '@/components/JsonLd'
import { SiteScripts } from '@/components/SiteScripts'
import { getSiteConfig } from '@/lib/queries'
import { SOCIAL_IMAGE_HEIGHT, SOCIAL_IMAGE_WIDTH } from '@/lib/image-url'
import {
  SITE_URL,
  ogImageUrl,
  organizationJsonLd,
  socialImageUrl,
  webSiteJsonLd,
} from '@/lib/seo'

// Subsetted, self-hosted Arabic webfont. next/font handles subsetting,
// `font-display: swap`, and preloading automatically.
const arabic = Tajawal({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '700', '800'],
  display: 'swap',
  variable: '--font-arabic',
})

export async function generateMetadata(): Promise<Metadata> {
  const cfg = await getSiteConfig()
  const image = socialImageUrl(ogImageUrl(cfg.defaultOgImage))
  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: 'لالة فاطمة',
      template: '%s | لالة فاطمة',
    },
    description:
      'مجلة لالة فاطمة — مشاهير، موضة، جمال، صحة، مطبخ وأسلوب حياة للمرأة المغربية.',
    alternates: {
      canonical: '/',
      types: { 'application/rss+xml': `${SITE_URL}/rss.xml` },
    },
    openGraph: {
      type: 'website',
      url: SITE_URL,
      siteName: cfg.name,
      locale: 'ar_AR',
      images: image
        ? [{ url: image, width: SOCIAL_IMAGE_WIDTH, height: SOCIAL_IMAGE_HEIGHT }]
        : undefined,
    },
  }
}

export default async function RootLayout(props: { children: React.ReactNode }) {
  const { children } = props
  const cfg = await getSiteConfig()

  return (
    <html lang="ar" dir="rtl" className={arabic.variable}>
      <body className="flex min-h-screen flex-col bg-surface text-zinc-900">
        <a
          href="#main"
          className="sr-only rounded-md bg-brand-600 px-4 py-2 text-white focus:not-sr-only focus:fixed focus:top-2 focus:start-2 focus:z-[200]"
        >
          تخطَّ إلى المحتوى
        </a>
        {cfg.consentEnabled && <ConsentMode />}
        {/* GA4 — after the consent stub so Consent Mode v2 defaults are set first. */}
        <GoogleAnalytics id={cfg.analyticsId} />
        {/* Vercel Web Analytics — cookieless, so no consent gate; kept out of the admin like GA4. */}
        <Analytics />
        <OneSignalInit />
        <JsonLd data={organizationJsonLd(cfg)} />
        <JsonLd data={webSiteJsonLd(cfg)} />
        {/* Admin-managed site-wide loaders (ad networks, GTM, verification). */}
        <SiteScripts headHtml={cfg.headScripts} bodyHtml={cfg.bodyScripts} />
        {/* Google Ad Manager — off with the same Site Settings switch as every other ad. */}
        <GamProvider enabled={cfg.adsEnabled}>
          <GamSkin />
          <Header />
          <GamTop />
          {/* Leaderboard ad below the sticky header — renders nothing when unscheduled. */}
          <AdSlot placement="header" className="mt-4 px-4" />
          <main id="main" tabIndex={-1} className="flex-1">
            {children}
          </main>
          <GamBottom />
          <Footer />
        </GamProvider>
        {cfg.consentEnabled && <ConsentBanner policyUrl={cfg.privacyPolicyUrl} />}
      </body>
    </html>
  )
}
