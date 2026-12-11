import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { logActivity } from '@/lib/activity'
import { ASSOCIATE_NAME, grantFor, isResponse, propertyView, requireAssociate, termsView, transactionView, type Side } from '@/lib/associates'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ type: string; id: string }> }

/* One record, as the associate may see it: GET the record (filtered by
   lib/associates.ts), their own notes and documents on it, and their own
   terms; POST adds a note. A record they were not given answers 404, the
   same as one that does not exist. */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const { type, id } = await params
  const g = await grantFor(me.contact_id, type, id)
  if (!g) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const sb = createServiceClient()
  const { data: row } = await sb.from(type === 'property' ? 'properties' : 'transactions').select('*').eq('id', id).maybeSingle()
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const [{ data: notes }, { data: docs }] = await Promise.all([
    sb.from('notes').select('id, body, created_at').eq('associate_contact_id', me.contact_id).eq('entity_type', type).eq('entity_id', id).order('created_at', { ascending: false }).limit(200),
    sb.from('documents').select('id, name, category, bytes, created_at').eq('associate_contact_id', me.contact_id).eq('entity_type', type).eq('entity_id', id).order('created_at', { ascending: false }).limit(200),
  ])
  return NextResponse.json({
    type,
    id,
    side: g.side,
    record: type === 'property' ? propertyView(row) : transactionView(row, g.side as Side),
    terms: termsView(g),
    notes: notes ?? [],
    documents: docs ?? [],
  })
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const { type, id } = await params
  const g = await grantFor(me.contact_id, type, id)
  if (!g) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = (await req.json().catch(() => null)) as { body?: unknown } | null
  const text = String(body?.body ?? '').trim().slice(0, 4000)
  if (!text) return NextResponse.json({ error: 'Write something first.' }, { status: 400 })
  const sb = createServiceClient()
  const { data, error } = await sb
    .from('notes')
    .insert({ entity_type: type, entity_id: id, entity_label: g.entity_label, body: text, author: `${me.name} (${ASSOCIATE_NAME})`, associate_contact_id: me.contact_id })
    .select('id, body, created_at')
    .single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await logActivity({ action: 'create', entity_type: type, entity_id: id, entity_label: g.entity_label, summary: `${me.name} (${ASSOCIATE_NAME}) added a note: ${text.slice(0, 120)}` }, { id: null as unknown as string, name: `${me.name} (${ASSOCIATE_NAME})` })
  return NextResponse.json({ ok: true, data }, { status: 201 })
}
