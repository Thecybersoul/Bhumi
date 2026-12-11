import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { DOCUMENTS_BUCKET } from '@/lib/documents'
import { isResponse, requireAssociate } from '@/lib/associates'

export const dynamic = 'force-dynamic'

/* Opens a document, but only one this associate uploaded themselves
   (a ten-minute signed link; the bucket is never public). Anything else,
   including the team's own documents, answers 404. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const { id } = await params
  const sb = createServiceClient()
  const { data: d } = await sb.from('documents').select('path, storage').eq('id', id).eq('associate_contact_id', me.contact_id).maybeSingle()
  if (!d || d.storage !== 'supabase' || !d.path) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data, error } = await sb.storage.from(DOCUMENTS_BUCKET).createSignedUrl(d.path, 600, { download: false })
  if (error || !data) return NextResponse.json({ error: 'Could not open the file' }, { status: 500 })
  return NextResponse.json({ url: data.signedUrl })
}
