/* Structured data helpers for the public pages.

   www, because that is where the site answers (the bare domain 308s to
   it); crawlers resolving structured data have no page to resolve a
   relative url against, so every url here is absolute. */
export const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.bhumiestates.in'

/** JSON for a <script type="application/ld+json">, with `<` escaped so
    text such as a listing description can never close the script tag. */
export function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\u003c')
}
