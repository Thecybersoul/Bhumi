import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: { default: 'Bhumi Associates', template: '%s · Bhumi Associates' },
  robots: { index: false, follow: false },
}

export default function PartnerLayout({ children }: { children: React.ReactNode }) {
  return children
}
