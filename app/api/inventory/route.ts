import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'
import { cleanFact, inventoryFor, type FactKind } from '@/lib/inventory'

export const dynamic = 'force-dynamic'

/* Inventory truth for one listing (migration 034).
   GET ?property_id=            survey numbers and extent checks, title chain and gaps, mandate,
                                legal opinions, price history, quality score, red/amber/green risk
   POST {property_id, kind:'survey'|'chain'|'mandate'|'opinion'|'price', ...fields}   add a fact
   DELETE ?id=                  remove a fact */

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })
const hint = (m: string) => (/property_facts/.test(m) ? 'This needs database migration 034.' : m)

export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const id = req.nextUrl.searchParams.get('property_id')
  if (!id) return bad('property_id required')
  try {
    const r = await inventoryFor(id)
    return r ? NextResponse.json(r) : bad('No such listing', 404)
  } catch (e) {
    return bad(hint((e as Error).message), 500)
  }
}

export async function POST(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!b) return bad('Invalid request body')
  const kind = String(b.kind) as FactKind
  if (!['survey', 'chain', 'mandate', 'opinion', 'price'].includes(kind)) return bad('kind must be survey, chain, mandate, opinion or price')
  const data = cleanFact(kind, b)
  if (typeof data === 'string') return bad(data)
  const sb = createServiceClient()
  const pid = String(b.property_id ?? '')
  const { data: p } = await sb.from('properties').select('code, title').eq('id', pid).maybeSingle()
  if (!p) return bad('No such listing', 404)
  const { data: row, error } = await sb.from('property_facts').insert({ property_id: pid, kind, data, created_by: me?.name ?? 'ERP' }).select('id').single()
  if (error) return bad(hint(error.message), 500)
  await logActivity({ action: 'create', entity_type: 'property', entity_id: pid, entity_label: `${p.code} · ${p.title}`, summary: `Added ${kind === 'chain' ? 'a title-chain link' : kind === 'opinion' ? 'a legal opinion' : kind === 'price' ? 'a price record' : kind}` }, me)
  return NextResponse.json({ ok: true, id: row.id, ...(await inventoryFor(pid)) }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const id = req.nextUrl.searchParams.get('id')
  if (!id) return bad('id required')
  const { error } = await createServiceClient().from('property_facts').delete().eq('id', id)
  return error ? bad(hint(error.message), 500) : NextResponse.json({ ok: true })
}
