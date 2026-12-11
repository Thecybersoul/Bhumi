import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

/* What deals and listings cost us (migration 032), for their profit and loss.
   GET ?transaction_id= | ?property_id=   newest first (all when neither)
   POST {transaction_id? , property_id?, category, amount_inr, spent_on?, vendor?, note?}
   DELETE ?id= */

const EXPENSE_CATEGORIES = ['Site visit', 'Travel', 'Legal', 'Survey', 'Marketing', 'Documentation', 'Government fees', 'Hospitality', 'Other']
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const p = req.nextUrl.searchParams
  let q = createServiceClient().from('deal_expenses').select('*').order('spent_on', { ascending: false }).limit(500)
  if (p.get('transaction_id')) q = q.eq('transaction_id', p.get('transaction_id')!)
  if (p.get('property_id')) q = q.eq('property_id', p.get('property_id')!)
  const { data, error } = await q
  if (error) return bad(/deal_expenses/.test(error.message) ? 'This needs database migration 032.' : error.message, 500)
  return NextResponse.json({ data: data ?? [], categories: EXPENSE_CATEGORIES })
}

export async function POST(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!b) return bad('Invalid request body')
  const amount = Number(b.amount_inr)
  if (!(amount >= 0)) return bad('amount_inr must be a number of rupees')
  if (!b.transaction_id && !b.property_id) return bad('Give transaction_id or property_id')
  const category = EXPENSE_CATEGORIES.includes(String(b.category)) ? String(b.category) : 'Other'
  const { data, error } = await createServiceClient()
    .from('deal_expenses')
    .insert({
      transaction_id: b.transaction_id ? String(b.transaction_id) : null,
      property_id: b.property_id ? String(b.property_id) : null,
      category,
      amount_inr: amount,
      spent_on: b.spent_on ? String(b.spent_on).slice(0, 10) : undefined,
      vendor: String(b.vendor ?? '').slice(0, 160),
      note: String(b.note ?? '').slice(0, 1000),
      created_by: me?.name ?? 'ERP',
    })
    .select('*')
    .single()
  if (error) return bad(error.message, 500)
  const type = b.transaction_id ? 'transaction' : 'property'
  await logActivity({ action: 'create', entity_type: type, entity_id: String(b.transaction_id ?? b.property_id), entity_label: '', summary: `Expense ₹${amount.toLocaleString('en-IN')} (${category})` }, me)
  return NextResponse.json({ ok: true, data }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const id = req.nextUrl.searchParams.get('id')
  if (!id) return bad('id required')
  const { error } = await createServiceClient().from('deal_expenses').delete().eq('id', id)
  if (error) return bad(error.message, 500)
  return NextResponse.json({ ok: true })
}
