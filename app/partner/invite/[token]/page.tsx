import { PartnerInvite } from '@/components/partner/Portal'

export const metadata = { title: 'Set up your account' }

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  return <PartnerInvite token={(await params).token} />
}
