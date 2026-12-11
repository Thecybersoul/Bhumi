import type { MetadataRoute } from 'next'

const base = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.bhumiestates.in'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        // The admin, the API and the installable ERP app (/app) are not
        // public pages.
        disallow: ['/admin', '/api/', '/app', '/partner'],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
  }
}
