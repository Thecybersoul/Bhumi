import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { grantsFor, isResponse, requireAssociate } from '@/lib/associates'

export const dynamic = 'force-dynamic'

/* The associate's own list: the listings and deals they were given, with
   the side they work for. Nothing else is ever returned. */
export async function GET() {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const grants = await grantsFor(me.contact_id)
  const sb = createServiceClient()
  const propIds = grants.filter((g) => g.entity_type === 'property').map((g) => g.entity_id)
  const dealIds = grants.filter((g) => g.entity_type === 'transaction').map((g) => g.entity_id)
  const [{ data: props }, { data: deals }] = await Promise.all([
    propIds.length ? sb.from('properties').select('id, code, title, location, status, img_url').in('id', propIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    dealIds.length ? sb.from('transactions').select('id, reference, property_label, stage, outcome').in('id', dealIds) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ])
  const pById = new Map((props ?? []).map((p) => [String(p.id), p]))
  const dById = new Map((deals ?? []).map((d) => [String(d.id), d]))
  return NextResponse.json({
    me: { name: me.name, agency: me.agency, email: me.email },
    records: grants
      .map((g) => {
        if (g.entity_type === 'property') {
          const p = pById.get(g.entity_id)
          return p && { type: 'property', id: g.entity_id, side: g.side, title: `${p.code} · ${p.title}`, sub: [p.location, p.status].filter(Boolean).join(' · '), img_url: p.img_url ?? '' }
        }
        const d = dById.get(g.entity_id)
        return d && { type: 'transaction', id: g.entity_id, side: g.side, title: `${d.reference} · ${d.property_label}`, sub: [d.stage, d.outcome && d.outcome !== 'Open' ? d.outcome : ''].filter(Boolean).join(' · '), img_url: '' }
      })
      .filter(Boolean),
  })
}
