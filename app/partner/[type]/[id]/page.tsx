import { notFound } from 'next/navigation'
import { PartnerRecord } from '@/components/partner/Portal'

export const dynamic = 'force-dynamic'

export default async function Page({ params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id } = await params
  if (type !== 'property' && type !== 'transaction') notFound()
  return <PartnerRecord type={type} id={id} />
}
