import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { logActivity } from '@/lib/activity'
import { ASSOCIATE_NAME, isResponse, requireAssociate } from '@/lib/associates'
import { AGREEMENT_TEXT, AGREEMENT_VERSION } from '@/lib/agreement'

export const dynamic = 'force-dynamic'

/* GET  the current agreement and whether this associate accepted it.
   POST {accept:true}  click-to-accept: version, time, IP and browser are recorded. */
export async function GET() {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const { data } = await createServiceClient().from('associate_agreements').select('version, accepted_at').eq('contact_id', me.contact_id).eq('version', AGREEMENT_VERSION).limit(1).maybeSingle()
  return NextResponse.json({ version: AGREEMENT_VERSION, text: AGREEMENT_TEXT, accepted: !!data, accepted_at: data?.accepted_at ?? null })
}

export async function POST(req: NextRequest) {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const b = (await req.json().catch(() => null)) as { accept?: boolean } | null
  if (b?.accept !== true) return NextResponse.json({ error: 'Send {"accept": true} to accept.' }, { status: 400 })
  const sb = createServiceClient()
  const { data: have } = await sb.from('associate_agreements').select('id').eq('contact_id', me.contact_id).eq('version', AGREEMENT_VERSION).limit(1).maybeSingle()
  if (!have) {
    const { error } = await sb.from('associate_agreements').insert({ contact_id: me.contact_id, version: AGREEMENT_VERSION, ip: (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim().slice(0, 64), user_agent: (req.headers.get('user-agent') ?? '').slice(0, 200) })
    if (error) return NextResponse.json({ error: /relation|schema cache/i.test(error.message) ? 'This needs database migration 035.' : error.message }, { status: 500 })
    await logActivity({ action: 'update', entity_type: 'contact', entity_id: me.contact_id, entity_label: me.name, summary: `${me.name} accepted the ${ASSOCIATE_NAME} agreement (${AGREEMENT_VERSION})` }, null)
  }
  return NextResponse.json({ ok: true, version: AGREEMENT_VERSION })
}
