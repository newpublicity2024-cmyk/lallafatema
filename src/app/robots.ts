import type { MetadataRoute } from 'next'
import { PUBLIC_MEDIA_PATH, SITE_URL } from '@/lib/seo'

const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']

/**
 * `PUBLIC_MEDIA_PATH` is allowed inside the disallowed `/api` so crawlers can fetch article
 * photos (see its definition in lib/seo.ts); the rest of `/api` stays disallowed.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: ['/', PUBLIC_MEDIA_PATH], disallow: ['/admin', '/api', '/preview'] },
      // Explicitly welcome AI crawlers so the magazine is citable by AI search.
      ...AI_BOTS.map((ua) => ({ userAgent: ua, allow: '/' })),
    ],
    sitemap: [`${SITE_URL}/sitemap.xml`, `${SITE_URL}/news-sitemap.xml`],
    host: new URL(SITE_URL).host,
  }
}
