import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { logActivity } from '@/lib/activity'
import { grantFor, isResponse, requireAssociate } from '@/lib/associates'
import { normPhone } from '@/lib/contacts'
import { AGREEMENT_VERSION, REGISTRATION_DAYS } from '@/lib/agreement'

export const dynamic = 'force-dynamic'

/* An associate registers a client. First to register a phone owns it for 90 days. The portal never
   says who else has registered a number, only that it is taken. */
const err = (m: string, status = 400) => NextResponse.json({ error: m }, { status })
const migrate = (m: string) => (/relation|schema cache/i.test(m) ? 'This needs database migration 035.' : m)

export async function GET() {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const { data, error } = await createServiceClient().from('associate_registrations').select('id, client_name, client_phone, property_id, status, registered_at, expires_at, notes').eq('associate_contact_id', me.contact_id).order('registered_at', { ascending: false }).limit(200)
  if (error) return err(migrate(error.message), 500)
  const now = Date.now()
  return NextResponse.json({ items: (data ?? []).map((r) => ({ ...r, status: r.status === 'Active' && new Date(r.expires_at).getTime() < now ? 'Expired' : r.status, days_left: Math.max(0, Math.ceil((new Date(r.expires_at).getTime() - now) / 86_400_000)) })) })
}

export async function POST(req: NextRequest) {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const name = String(b?.client_name ?? '').trim().slice(0, 160)
  const phone = String(b?.client_phone ?? '').trim().slice(0, 40)
  const norm = normPhone(phone)
  if (!b || !name) return err('client_name is required')
  if (norm.length < 12) return err('Enter the client’s 10-digit mobile number.')
  const sb = createServiceClient()
  const { data: agreed } = await sb.from('associate_agreements').select('id').eq('contact_id', me.contact_id).eq('version', AGREEMENT_VERSION).limit(1).maybeSingle()
  if (!agreed) return err('Accept the current Bhumi Associates agreement before registering clients.', 403)

  const nowIso = new Date().toISOString()
  // Someone else's live registration of this number wins (first to register).
  const { data: live, error: e1 } = await sb.from('associate_registrations').select('id, associate_contact_id').eq('phone_norm', norm).eq('status', 'Active').gt('expires_at', nowIso).limit(1).maybeSingle()
  if (e1) return err(migrate(e1.message), 500)
  if (live) {
    if (live.associate_contact_id === me.contact_id) return NextResponse.json({ ok: true, already_yours: true, message: 'You already registered this client; it is still protected.' })
    return err('This client is already registered by another associate, so it cannot be protected for you.', 409)
  }
  // A client already in our own records within the window is not protected.
  const { data: known } = await sb.from('contacts').select('id').eq('phone_norm', norm).limit(1).maybeSingle()
  if (known) {
    const { data: lead } = await sb.from('leads').select('id').eq('contact_id', known.id).gte('created_at', new Date(Date.now() - REGISTRATION_DAYS * 86_400_000).toISOString()).limit(1).maybeSingle()
    if (lead) return err('This client is already in Bhumi Estates’ records, so it cannot be registered.', 409)
  }
  const pid = String(b.property_id ?? '')
  if (pid && !(await grantFor(me.contact_id, 'property', pid))) return err('Not found', 404)
  const { data, error } = await sb.from('associate_registrations').insert({ associate_contact_id: me.contact_id, client_name: name, client_phone: phone, phone_norm: norm, property_id: pid || null, notes: String(b.notes ?? '').slice(0, 500), expires_at: new Date(Date.now() + REGISTRATION_DAYS * 86_400_000).toISOString() }).select('id, expires_at').single()
  if (error) return err(migrate(error.message), 500)
  await logActivity({ action: 'create', entity_type: 'contact', entity_id: me.contact_id, entity_label: me.name, summary: `${me.name} registered a client (${name}), protected for ${REGISTRATION_DAYS} days` }, null)
  return NextResponse.json({ ok: true, id: data.id, protected_until: data.expires_at }, { status: 201 })
}
