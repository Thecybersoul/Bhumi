import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase'
import { jerr, n, oneOf, s } from '@/lib/crud'

export const dynamic = 'force-dynamic'

/* Monthly targets per person. GET ?period=YYYY-MM ; PUT {person, period, metric, target} sets one
   (target null removes it). Progress is in /api/insights?kind=leaderboard. */
const METRICS = ['deals_closed', 'leads_added', 'site_visits', 'commission_lakh'] as const
export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const period = req.nextUrl.searchParams.get('period')
  let q = createServiceClient().from('targets').select('*').order('person')
  if (period) q = q.eq('period', period)
  const { data, error } = await q
  return error ? jerr(/relation|schema cache/i.test(error.message) ? 'This needs database migration 035.' : error.message, 500) : NextResponse.json({ items: data ?? [] })
}
export async function PUT(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!b || !s(b.person) || !/^\d{4}-\d{2}$/.test(s(b.period))) return jerr('person and period (YYYY-MM) are required')
  const metric = oneOf(b.metric, METRICS, 'deals_closed')
  const sb = createServiceClient()
  if (b.target === null) {
    await sb.from('targets').delete().eq('person', s(b.person)).eq('period', s(b.period)).eq('metric', metric)
    return NextResponse.json({ ok: true })
  }
  const target = n(b.target)
  if (target === null || target < 0) return jerr('target must be a number')
  const { error } = await sb.from('targets').upsert({ person: s(b.person, 80), period: s(b.period), metric, target }, { onConflict: 'person,period,metric' })
  return error ? jerr(error.message, 500) : NextResponse.json({ ok: true })
}
