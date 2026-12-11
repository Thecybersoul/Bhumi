import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'
import { RATES, RATE_KEYS, loadRates, rateDefaults } from '@/lib/finance'

export const dynamic = 'force-dynamic'

/* The statutory rates in force (migration 033).
   GET                       each rate: current value, the built-in default, its label
   PUT {key: value, ...}     change one or more; {key: null} goes back to the default */

export async function GET() {
  const denied = await assertAdmin()
  if (denied) return denied
  await loadRates(true)
  const d = rateDefaults()
  return NextResponse.json({ data: RATE_KEYS.map((k) => ({ key: k.key, label: k.label, unit: k.unit, value: (RATES as Record<string, number>)[k.key], default: d[k.key] })) })
}

export async function PUT(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  const sb = createServiceClient()
  const changed: string[] = []
  for (const [key, raw] of Object.entries(body)) {
    const meta = RATE_KEYS.find((k) => k.key === key)
    if (!meta) return NextResponse.json({ error: `Unknown rate “${key}”` }, { status: 400 })
    if (raw === null) {
      await sb.from('finance_rates').delete().eq('key', key)
    } else {
      const v = Number(raw)
      if (!Number.isFinite(v) || v < 0 || v > (meta.unit === '₹ Cr' ? 1000 : 100)) return NextResponse.json({ error: `${meta.label}: enter a number between 0 and ${meta.unit === '₹ Cr' ? 1000 : 100}` }, { status: 400 })
      const { error } = await sb.from('finance_rates').upsert({ key, value: v, updated_by: me?.name ?? 'ERP', updated_at: new Date().toISOString() }, { onConflict: 'key' })
      if (error) return NextResponse.json({ error: /finance_rates/.test(error.message) ? 'This needs database migration 033.' : error.message }, { status: 500 })
    }
    changed.push(key)
  }
  await loadRates(true)
  await logActivity({ action: 'update', entity_type: 'finance', entity_label: 'Statutory rates', summary: `Changed rates: ${changed.join(', ')}` }, me)
  return NextResponse.json({ ok: true })
}
