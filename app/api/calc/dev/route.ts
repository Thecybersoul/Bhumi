import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin } from '@/lib/auth'
import { feasibility, jvModel } from '@/lib/insights'

export const dynamic = 'force-dynamic'

/* Development screening calculators. GET ?model=jv|feasibility plus the numbers:
   jv:          land_cost_cr, saleable_sqft, sale_rate_per_sqft, build_cost_per_sqft, owner_area_share_pct | owner_revenue_share_pct, other_cost_pct
   feasibility: plot_sqft, far, efficiency_pct, sale_rate_per_sqft, build_cost_per_sqft, other_cost_pct, developer_margin_pct */
export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const p = req.nextUrl.searchParams
  const v = (k: string) => (p.get(k) === null || p.get(k) === '' ? undefined : Number(p.get(k)))
  const need = (keys: string[]) => keys.filter((k) => !(Number(p.get(k)) > 0))
  if (p.get('model') === 'jv') {
    const m = need(['land_cost_cr', 'saleable_sqft', 'sale_rate_per_sqft', 'build_cost_per_sqft'])
    if (m.length) return NextResponse.json({ error: `Missing: ${m.join(', ')}` }, { status: 400 })
    return NextResponse.json(jvModel({ land_cost_cr: v('land_cost_cr')!, saleable_sqft: v('saleable_sqft')!, sale_rate_per_sqft: v('sale_rate_per_sqft')!, build_cost_per_sqft: v('build_cost_per_sqft')!, owner_area_share_pct: v('owner_area_share_pct'), owner_revenue_share_pct: v('owner_revenue_share_pct'), other_cost_pct: v('other_cost_pct') }))
  }
  if (p.get('model') === 'feasibility') {
    const m = need(['plot_sqft', 'far', 'sale_rate_per_sqft', 'build_cost_per_sqft'])
    if (m.length) return NextResponse.json({ error: `Missing: ${m.join(', ')}` }, { status: 400 })
    return NextResponse.json(feasibility({ plot_sqft: v('plot_sqft')!, far: v('far')!, efficiency_pct: v('efficiency_pct'), sale_rate_per_sqft: v('sale_rate_per_sqft')!, build_cost_per_sqft: v('build_cost_per_sqft')!, other_cost_pct: v('other_cost_pct'), developer_margin_pct: v('developer_margin_pct') }))
  }
  return NextResponse.json({ error: 'model must be jv or feasibility' }, { status: 400 })
}
