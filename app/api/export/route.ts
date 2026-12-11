import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase'
import { canUseSocial, isSocialEntity } from '@/lib/social'

export const dynamic = 'force-dynamic'

/* CSV exports. GET ?kind=
   tally&from=&to=   sales register: one line per invoice with GST split, ready to import into Tally or Zoho Books
   audit&from=&to=   the activity trail (K2) */
const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`
const csv = (head: string[], lines: unknown[][]) => [head.map(cell).join(','), ...lines.map((l) => l.map(cell).join(','))].join('\r\n')
const file = (name: string, body: string) => new NextResponse(body, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` } })

export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const p = req.nextUrl.searchParams
  const from = /^\d{4}-\d{2}-\d{2}$/.test(p.get('from') ?? '') ? p.get('from')! : '1970-01-01'
  const to = /^\d{4}-\d{2}-\d{2}$/.test(p.get('to') ?? '') ? p.get('to')! : '2999-12-31'
  const sb = createServiceClient()
  if (p.get('kind') === 'tally') {
    const { data, error } = await sb.from('invoices').select('number, issue_date, bill_to_name, bill_to_gstin, place_of_supply, description, sac, taxable_inr, gst_rate, cgst_inr, sgst_inr, igst_inr, total_inr, status').neq('status', 'Draft').gte('issue_date', from).lte('issue_date', to).order('issue_date')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return file(`sales-register-${from}-${to}.csv`, csv(['Voucher No', 'Date', 'Party', 'GSTIN', 'Place of supply', 'Narration', 'SAC', 'Taxable', 'GST %', 'CGST', 'SGST', 'IGST', 'Total', 'Status'], (data ?? []).map((i) => [i.number, i.issue_date, i.bill_to_name, i.bill_to_gstin, i.place_of_supply, i.description, i.sac, i.taxable_inr, i.gst_rate, i.cgst_inr, i.sgst_inr, i.igst_inr, i.total_inr, i.status])))
  }
  if (p.get('kind') === 'audit') {
    const me = await currentUser()
    const { data, error } = await sb.from('activity_log').select('created_at, actor_name, action, entity_type, entity_label, summary').gte('created_at', `${from}T00:00:00Z`).lte('created_at', `${to}T23:59:59Z`).order('created_at', { ascending: false }).limit(20000)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const rows = (data ?? []).filter((r) => canUseSocial(me) || !isSocialEntity(String(r.entity_type)))
    return file(`activity-${from}-${to}.csv`, csv(['When', 'Who', 'Action', 'Record type', 'Record', 'What'], rows.map((r) => [r.created_at, r.actor_name, r.action, r.entity_type, r.entity_label, r.summary])))
  }
  return NextResponse.json({ error: 'kind must be tally or audit' }, { status: 400 })
}
