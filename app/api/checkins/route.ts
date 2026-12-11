import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase'
import { jerr, n, s } from '@/lib/crud'
import { metersBetween } from '@/lib/insights'

export const dynamic = 'force-dynamic'

/* Field check-ins. POST {lat, lng, accuracy_m?, entity_type?, entity_id?, label?, property_id?}.
   With property_id (or a parcel shape on it) the distance to the site is recorded so a site visit
   can be shown as genuinely on site. GET ?person=&days= lists them. */
export async function POST(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const lat = n(b?.lat)
  const lng = n(b?.lng)
  if (!b || lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return jerr('lat and lng are required')
  const sb = createServiceClient()
  let distance: number | null = null
  let label = s(b.label, 160)
  const pid = s(b.property_id)
  if (pid) {
    const [{ data: p }, { data: shape }] = await Promise.all([sb.from('properties').select('code, title').eq('id', pid).maybeSingle(), sb.from('map_shapes').select('geojson').eq('property_id', pid).limit(1).maybeSingle()])
    if (p && !label) label = `${p.code} · ${p.title}`
    const pt = pointOf(shape?.geojson)
    if (pt) distance = metersBetween({ lat, lng }, pt)
  }
  const { data, error } = await sb.from('checkins').insert({ person: me?.name ?? 'ERP', lat, lng, accuracy_m: n(b.accuracy_m), entity_type: pid ? 'property' : s(b.entity_type, 30) || 'general', entity_id: pid || s(b.entity_id, 60) || null, label, distance_m: distance }).select('*').single()
  if (error) return jerr(/relation|schema cache/i.test(error.message) ? 'This needs database migration 035.' : error.message, 500)
  return NextResponse.json({ ok: true, item: data, on_site: distance === null ? null : distance <= 300, note: distance === null ? 'No parcel drawn for this listing, so distance was not checked.' : `${distance} m from the site` }, { status: 201 })
}
export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const p = req.nextUrl.searchParams
  let q = createServiceClient().from('checkins').select('*').gte('at', new Date(Date.now() - (Number(p.get('days')) || 14) * 86_400_000).toISOString()).order('at', { ascending: false }).limit(300)
  if (p.get('person')) q = q.eq('person', p.get('person')!)
  const { data, error } = await q
  return error ? jerr(error.message, 500) : NextResponse.json({ items: data ?? [] })
}

/** A representative point of any GeoJSON: the first coordinate pair found. */
function pointOf(g: unknown): { lat: number; lng: number } | null {
  const find = (x: unknown): number[] | null => {
    if (Array.isArray(x)) {
      if (x.length >= 2 && typeof x[0] === 'number' && typeof x[1] === 'number') return x as number[]
      for (const y of x) {
        const r = find(y)
        if (r) return r
      }
      return null
    }
    if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>
      return find(o.coordinates ?? o.geometry ?? o.features)
    }
    return null
  }
  const c = find(g)
  return c ? { lng: c[0], lat: c[1] } : null
}
