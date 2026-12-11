import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'
import { dealFinance, milestonesFor } from '@/lib/finance'

export const dynamic = 'force-dynamic'

/* The deal room (migration 032): one deal's offers, its milestones to
   registration, and its money (commission, agents, expenses, invoices).
   GET                                   everything
   POST {action:'offer', party:'Buyer'|'Seller', kind, amount_cr?, terms?, valid_until?}
   POST {action:'milestone', key, status?:'Pending'|'Done'|'Skipped', due_on?, note?} */

type Ctx = { params: Promise<{ id: string }> }
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })
const missing = (m?: string) => (m && /deal_offers|deal_milestones|deal_expenses|invoices|approvals/.test(m) ? 'This needs database migration 032. Open Setup and apply pending updates.' : m)

export async function GET(_req: NextRequest, { params }: Ctx) {
  const denied = await assertAdmin()
  if (denied) return denied
  const { id } = await params
  const me = await currentUser()
  const finance = await dealFinance(id).catch((e) => ({ error: missing((e as Error).message) }))
  if (!finance) return bad('No such deal', 404)
  const sb = createServiceClient()
  const { data: offers, error } = await sb.from('deal_offers').select('*').eq('transaction_id', id).order('created_at')
  if (error) return bad(missing(error.message) ?? error.message, 500)
  const dealCr = 'deal' in finance ? Number(finance.deal.deal_value_cr) || 0 : 0
  const milestones = await milestonesFor(id, dealCr, me?.name ?? 'ERP')
  return NextResponse.json({ offers: offers ?? [], milestones, finance })
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const denied = await assertAdmin()
  if (denied) return denied
  const { id } = await params
  const me = await currentUser()
  const by = me?.name ?? 'ERP'
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return bad('Invalid request body')
  const sb = createServiceClient()
  const { data: deal } = await sb.from('transactions').select('reference, property_label').eq('id', id).maybeSingle()
  if (!deal) return bad('No such deal', 404)
  const label = `${deal.reference} · ${deal.property_label}`

  if (body.action === 'offer') {
    const party = String(body.party ?? '')
    const kind = String(body.kind ?? 'Offer')
    if (party !== 'Buyer' && party !== 'Seller') return bad('party must be Buyer or Seller')
    if (!['Offer', 'Counter', 'Accepted', 'Rejected', 'Withdrawn'].includes(kind)) return bad('kind must be Offer, Counter, Accepted, Rejected or Withdrawn')
    const amount = body.amount_cr === undefined || body.amount_cr === '' || body.amount_cr === null ? null : Number(body.amount_cr)
    if (amount !== null && !(amount >= 0)) return bad('amount_cr must be a number of crore')
    const { data, error } = await sb
      .from('deal_offers')
      .insert({ transaction_id: id, party, kind, amount_cr: amount, terms: String(body.terms ?? '').slice(0, 2000), valid_until: body.valid_until ? String(body.valid_until).slice(0, 10) : null, created_by: by })
      .select('*')
      .single()
    if (error) return bad(missing(error.message) ?? error.message, 500)
    await logActivity({ action: 'create', entity_type: 'transaction', entity_id: id, entity_label: label, summary: `${party} ${kind.toLowerCase()}${amount !== null ? ` at ₹${amount} Cr` : ''}` }, me)
    return NextResponse.json({ ok: true, data, hint: kind === 'Accepted' && amount !== null ? 'Accepted: update the deal value to match if it differs.' : undefined }, { status: 201 })
  }

  if (body.action === 'milestone') {
    const key = String(body.key ?? '')
    const patch: Record<string, unknown> = { updated_by: by, updated_at: new Date().toISOString() }
    if (body.status !== undefined) {
      const st = String(body.status)
      if (!['Pending', 'Done', 'Skipped'].includes(st)) return bad('status must be Pending, Done or Skipped')
      patch.status = st
      patch.done_at = st === 'Done' ? new Date().toISOString() : null
    }
    if (body.due_on !== undefined) patch.due_on = body.due_on ? String(body.due_on).slice(0, 10) : null
    if (body.note !== undefined) patch.note = String(body.note).slice(0, 1000)
    const { data, error } = await sb.from('deal_milestones').update(patch).eq('transaction_id', id).eq('key', key).select('*').maybeSingle()
    if (error) return bad(missing(error.message) ?? error.message, 500)
    if (!data) return bad('No such milestone on this deal. Open the deal room first so its milestones exist.', 404)
    await logActivity({ action: 'update', entity_type: 'transaction', entity_id: id, entity_label: label, summary: `Milestone “${data.label}”: ${data.status}${data.due_on ? `, due ${data.due_on}` : ''}` }, me)
    return NextResponse.json({ ok: true, data })
  }
  return bad('Unknown action')
}
