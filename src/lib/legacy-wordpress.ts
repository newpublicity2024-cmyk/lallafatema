/**
 * Old WordPress machine URLs (sitemaps and feeds) → their replacements on this site.
 *
 * WHY THIS EXISTS. The WordPress site ran Yoast, so the sitemap Google and Bing knew for
 * lallafatema.ma was `/sitemap_index.xml`, which pointed at `/post-sitemap.xml` …
 * `/post-sitemap10.xml`, `/category-sitemap.xml`, `/post_tag-sitemap.xml` and others. Feed
 * readers, aggregators and social auto-posting tools used `/feed/`. After the move to this app
 * every one of those answered 404, so crawlers that kept the old sitemap URL saw "couldn't
 * fetch" and stopped discovering new stories through it. Each now gets a permanent redirect
 * to `/sitemap.xml` or `/rss.xml`, which search engines follow for a sitemap as they do for a
 * page.
 *
 * Article URLs are NOT handled here — those are exact per-post entries in the Redirects
 * collection (see proxy.ts). This covers only URL *shapes* WordPress generated for every site.
 */

export const SITEMAP_PATH = '/sitemap.xml'
export const FEED_PATH = '/rss.xml'

/**
 * Yoast's index (`sitemap_index.xml`), its per-type sitemaps (`post-sitemap.xml`,
 * `post-sitemap7.xml`, `post_tag-sitemap2.xml`, `penci-block-sitemap.xml`, …) and WordPress
 * core's own (`wp-sitemap.xml`, `wp-sitemap-posts-post-1.xml`). `news-sitemap.xml` is a live
 * route on this site, so it is excluded explicitly; `/sitemap.xml` has no `-sitemap` prefix
 * and never matches.
 */
const OLD_SITEMAP = /^\/(?:sitemap_index|wp-sitemap(?:-[a-z0-9_-]+)?|(?!news-sitemap\b)[a-z0-9_]+(?:-[a-z0-9_]+)*-sitemap\d*)\.xml$/i

/**
 * WordPress feeds: the site feed `/feed`, its format variants (`/feed/rss2`, `/feed/atom`,
 * `/feed/rss`, `/feed/rdf`), and the per-archive feeds every category, tag, author and post
 * had (`/category/<…>/feed`, `/<post-slug>/feed`). Trailing slash optional.
 */
const OLD_FEED = /^(?:\/[^?#]*)?\/feed(?:\/(?:rss2?|atom|rdf))?\/?$/i

/**
 * The replacement path for an old WordPress sitemap or feed URL, or null for anything else.
 * Takes the pathname as received (percent-encoded or not); only ASCII shapes are matched, so
 * no decoding is needed.
 */
export function legacyWordPressTarget(pathname: string): string | null {
  if (OLD_SITEMAP.test(pathname)) return SITEMAP_PATH
  if (OLD_FEED.test(pathname)) return FEED_PATH
  return null
}
