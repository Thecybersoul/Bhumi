import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

/* Approvals (migration 032): anything that needs a second person's yes.
   GET ?status=Pending (default) | Approved | Rejected | all
   POST {action:'request', kind, summary, entity_type?, entity_id?, entity_label?, amount_inr?}
   POST {action:'decide', id, decision:'Approved'|'Rejected', note?}   never by the person who asked */

const KINDS = ['Discount', 'Commission', 'Expense', 'Go live', 'Other']
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const status = req.nextUrl.searchParams.get('status') ?? 'Pending'
  let q = createServiceClient().from('approvals').select('*').order('created_at', { ascending: false }).limit(200)
  if (status !== 'all') q = q.eq('status', status)
  const { data, error } = await q
  if (error) return bad(/approvals/.test(error.message) ? 'This needs database migration 032.' : error.message, 500)
  return NextResponse.json({ data: data ?? [] })
}

export async function POST(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  if (!me) return bad('Not authorised', 401)
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!b) return bad('Invalid request body')
  const sb = createServiceClient()

  if (b.action === 'request') {
    const kind = String(b.kind ?? '')
    const summary = String(b.summary ?? '').trim()
    if (!KINDS.includes(kind)) return bad(`kind must be one of ${KINDS.join(', ')}`)
    if (!summary) return bad('summary is required')
    const { data, error } = await sb
      .from('approvals')
      .insert({
        kind,
        summary: summary.slice(0, 1000),
        entity_type: String(b.entity_type ?? 'general').slice(0, 40),
        entity_id: b.entity_id ? String(b.entity_id).slice(0, 80) : null,
        entity_label: String(b.entity_label ?? '').slice(0, 200),
        amount_inr: b.amount_inr === undefined || b.amount_inr === '' ? null : Number(b.amount_inr),
        requested_by: me.name,
        requested_by_id: me.id === 'env' ? null : me.id,
      })
      .select('*')
      .single()
    if (error) return bad(error.message, 500)
    await logActivity({ action: 'create', entity_type: String(data.entity_type), entity_id: data.entity_id, entity_label: data.entity_label || kind, summary: `Asked for approval (${kind}): ${data.summary.slice(0, 140)}` }, me)
    return NextResponse.json({ ok: true, data }, { status: 201 })
  }

  if (b.action === 'decide') {
    const decision = String(b.decision ?? '')
    if (decision !== 'Approved' && decision !== 'Rejected') return bad('decision must be Approved or Rejected')
    const { data: a } = await sb.from('approvals').select('*').eq('id', String(b.id ?? '')).maybeSingle()
    if (!a) return bad('No such approval', 404)
    if (a.status !== 'Pending') return bad(`Already ${a.status.toLowerCase()} by ${a.decided_by}.`)
    if (a.requested_by_id && a.requested_by_id === me.id) return bad('Someone other than the person who asked must decide.', 403)
    await sb.from('approvals').update({ status: decision, decided_by: me.name, decided_at: new Date().toISOString(), decision_note: String(b.note ?? '').slice(0, 1000) }).eq('id', a.id)
    await logActivity({ action: 'update', entity_type: a.entity_type, entity_id: a.entity_id, entity_label: a.entity_label || a.kind, summary: `${decision} ${a.kind.toLowerCase()} request from ${a.requested_by}: ${a.summary.slice(0, 120)}` }, me)
    return NextResponse.json({ ok: true, status: decision })
  }
  return bad('Unknown action')
}
