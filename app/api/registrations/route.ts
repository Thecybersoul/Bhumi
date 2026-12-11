import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase'
import { logActivity } from '@/lib/activity'

export const dynamic = 'force-dynamic'

/* The team's view of clients associates registered (D6). GET lists them with the associate;
   PATCH ?id= {status:'Converted'|'Rejected'|'Expired'|'Active'} settles one. PUT {contact_id, rera_number?,
   rera_valid_till?, kyc_status?} records an associate's RERA and KYC (D2). */
const e = (m: string, status = 400) => NextResponse.json({ error: /relation|schema cache|column/i.test(m) ? 'This needs database migration 035.' : m }, { status })

export async function GET() {
  const denied = await assertAdmin()
  if (denied) return denied
  const { data, error } = await createServiceClient().from('associate_registrations').select('*, contacts:associate_contact_id(name, agency)').order('registered_at', { ascending: false }).limit(300)
  if (error) return e(error.message, 500)
  const now = Date.now()
  return NextResponse.json({ items: (data ?? []).map((r) => ({ ...r, status: r.status === 'Active' && new Date(r.expires_at).getTime() < now ? 'Expired' : r.status })) })
}

export async function PATCH(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const id = req.nextUrl.searchParams.get('id')
  const b = (await req.json().catch(() => null)) as { status?: string } | null
  if (!id || !b || !['Active', 'Converted', 'Expired', 'Rejected'].includes(String(b.status))) return e('id and a status (Active, Converted, Expired, Rejected) are required')
  const { data, error } = await createServiceClient().from('associate_registrations').update({ status: b.status }).eq('id', id).select('client_name').maybeSingle()
  if (error) return e(error.message, 500)
  if (!data) return e('Not found', 404)
  await logActivity({ action: 'update', entity_type: 'contact', entity_id: id, entity_label: data.client_name, summary: `Associate registration marked ${b.status}` }, me)
  return NextResponse.json({ ok: true })
}

export async function PUT(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!b?.contact_id) return e('contact_id required')
  const patch: Record<string, unknown> = {}
  if (b.rera_number !== undefined) patch.rera_number = String(b.rera_number).trim().slice(0, 60)
  if (b.rera_valid_till !== undefined) patch.rera_valid_till = /^\d{4}-\d{2}-\d{2}/.test(String(b.rera_valid_till)) ? String(b.rera_valid_till).slice(0, 10) : null
  if (b.kyc_status !== undefined) {
    if (!['Pending', 'Collected', 'Verified'].includes(String(b.kyc_status))) return e('kyc_status must be Pending, Collected or Verified')
    patch.kyc_status = b.kyc_status
  }
  if (!Object.keys(patch).length) return e('Nothing to change')
  const { error } = await createServiceClient().from('associate_accounts').update(patch).eq('contact_id', String(b.contact_id))
  if (error) return e(error.message, 500)
  await logActivity({ action: 'update', entity_type: 'contact', entity_id: String(b.contact_id), entity_label: 'Associate', summary: 'Updated an associate’s RERA / KYC' }, me)
  return NextResponse.json({ ok: true })
}
