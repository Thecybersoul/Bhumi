import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'
import { RATES, RATES_NOTE, loadRates, dealFinance, gstSplit, nextInvoiceNumber, refreshInvoiceStatus } from '@/lib/finance'

export const dynamic = 'force-dynamic'

/* Commission invoices and receivables (migration 032).
   GET ?transaction_id= ?status=         invoices with what has been received
   GET ?summary=1                        receivables: outstanding by invoice, oldest first
   POST {action:'create', transaction_id?, bill_to_name, bill_to_gstin?, bill_to_address?, place_of_supply?,
         taxable_inr?, description?, due_date?}   a Draft; taxable defaults to what the deal has not invoiced yet
   POST {action:'issue' | 'cancel', id}
   POST {action:'payment', id, amount_inr, tds_inr?, received_on?, mode?, reference?} */

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

async function withPayments(rows: Record<string, unknown>[]): Promise<(Record<string, unknown> & { received_inr: number; tds_inr: number; outstanding_inr: number })[]> {
  const ids = rows.map((r) => r.id as string)
  const { data: pays } = ids.length ? await createServiceClient().from('invoice_payments').select('*').in('invoice_id', ids).order('received_on') : { data: [] as Record<string, unknown>[] }
  return rows.map((r) => {
    const mine = (pays ?? []).filter((p) => p.invoice_id === r.id)
    const received = mine.reduce((s, p) => s + Number(p.amount_inr || 0), 0)
    const tds = mine.reduce((s, p) => s + Number(p.tds_inr || 0), 0)
    return { ...r, payments: mine, received_inr: received, tds_inr: tds, outstanding_inr: r.status === 'Cancelled' || r.status === 'Draft' ? 0 : Math.max(0, Number(r.total_inr) - received - tds) }
  })
}

export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const p = req.nextUrl.searchParams
  let q = createServiceClient().from('invoices').select('*').order('issue_date', { ascending: false }).limit(500)
  if (p.get('transaction_id')) q = q.eq('transaction_id', p.get('transaction_id')!)
  if (p.get('status')) q = q.eq('status', p.get('status')!)
  if (p.get('summary')) q = q.in('status', ['Issued', 'Part paid'])
  const { data, error } = await q
  if (error) return bad(/invoices/.test(error.message) ? 'This needs database migration 032.' : error.message, 500)
  const rows = await withPayments(data ?? [])
  if (p.get('summary')) {
    const today = Date.now()
    const open = rows.filter((r) => r.outstanding_inr > 0).map((r) => ({ ...r, days_overdue: r.due_date ? Math.max(0, Math.floor((today - new Date(String(r.due_date)).getTime()) / 86400000)) : 0 }))
    return NextResponse.json({ outstanding_inr: open.reduce((s, r) => s + r.outstanding_inr, 0), invoices: open.sort((a, b) => b.days_overdue - a.days_overdue) })
  }
  return NextResponse.json({ data: rows, rates_note: RATES_NOTE })
}

export async function POST(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const by = me?.name ?? 'ERP'
  await loadRates()
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!b) return bad('Invalid request body')
  const sb = createServiceClient()
  const id = String(b.id ?? '')

  switch (b.action) {
    case 'create': {
      const name = String(b.bill_to_name ?? '').trim()
      if (!name) return bad('bill_to_name is required')
      const dealId = b.transaction_id ? String(b.transaction_id) : null
      let taxable = b.taxable_inr === undefined || b.taxable_inr === '' ? NaN : Number(b.taxable_inr)
      let description = String(b.description ?? '').trim()
      if (dealId) {
        const f = await dealFinance(dealId)
        if (!f) return bad('No such deal', 404)
        if (!Number.isFinite(taxable)) taxable = f.receivables.not_yet_invoiced_inr
        if (!description) description = `Brokerage / professional fee for ${f.deal.reference} · ${f.deal.property_label}`
      }
      if (!(taxable > 0)) return bad('taxable_inr must be more than zero (nothing left to invoice on this deal?)')
      const place = String(b.place_of_supply ?? 'Karnataka')
      const gst = gstSplit(taxable, place)
      const number = await nextInvoiceNumber()
      const { data, error } = await sb
        .from('invoices')
        .insert({
          number,
          transaction_id: dealId,
          contact_id: b.contact_id ? String(b.contact_id) : null,
          bill_to_name: name.slice(0, 200),
          bill_to_gstin: String(b.bill_to_gstin ?? '').toUpperCase().slice(0, 15),
          bill_to_address: String(b.bill_to_address ?? '').slice(0, 500),
          place_of_supply: place.slice(0, 60),
          description: description.slice(0, 500),
          taxable_inr: taxable,
          gst_rate: RATES.gst_pct,
          ...gst,
          due_date: b.due_date ? String(b.due_date).slice(0, 10) : null,
          status: 'Draft',
          created_by: by,
        })
        .select('*')
        .single()
      if (error) return bad(error.message, 500)
      await logActivity({ action: 'create', entity_type: dealId ? 'transaction' : 'general', entity_id: dealId, entity_label: number, summary: `Drafted invoice ${number} for ₹${gst.total_inr.toLocaleString('en-IN')} to ${name}` }, me)
      return NextResponse.json({ ok: true, data, rates_note: RATES_NOTE }, { status: 201 })
    }

    case 'issue':
    case 'cancel': {
      const { data: inv } = await sb.from('invoices').select('number, status, transaction_id').eq('id', id).maybeSingle()
      if (!inv) return bad('No such invoice', 404)
      if (b.action === 'issue' && inv.status !== 'Draft') return bad('Only a Draft can be issued.')
      const status = b.action === 'issue' ? 'Issued' : 'Cancelled'
      await sb.from('invoices').update({ status, updated_at: new Date().toISOString() }).eq('id', id)
      if (b.action === 'issue') await refreshInvoiceStatus(id)
      await logActivity({ action: 'update', entity_type: inv.transaction_id ? 'transaction' : 'general', entity_id: inv.transaction_id, entity_label: inv.number, summary: `${status} invoice ${inv.number}` }, me)
      return NextResponse.json({ ok: true, status })
    }

    case 'payment': {
      const amount = Number(b.amount_inr)
      const tds = Number(b.tds_inr ?? 0)
      if (!(amount >= 0) || !(tds >= 0) || amount + tds <= 0) return bad('Give amount_inr (and tds_inr if the payer deducted TDS).')
      const { data: inv } = await sb.from('invoices').select('number, status, transaction_id').eq('id', id).maybeSingle()
      if (!inv) return bad('No such invoice', 404)
      if (inv.status === 'Draft' || inv.status === 'Cancelled') return bad('Issue the invoice before recording a payment.')
      const { error } = await sb.from('invoice_payments').insert({ invoice_id: id, amount_inr: amount, tds_inr: tds, received_on: b.received_on ? String(b.received_on).slice(0, 10) : undefined, mode: String(b.mode ?? '').slice(0, 40), reference: String(b.reference ?? '').slice(0, 120), created_by: by })
      if (error) return bad(error.message, 500)
      await refreshInvoiceStatus(id)
      await logActivity({ action: 'update', entity_type: inv.transaction_id ? 'transaction' : 'general', entity_id: inv.transaction_id, entity_label: inv.number, summary: `Received ₹${amount.toLocaleString('en-IN')}${tds ? ` + TDS ₹${tds.toLocaleString('en-IN')}` : ''} on ${inv.number}` }, me)
      return NextResponse.json({ ok: true })
    }

    default:
      return bad('Unknown action')
  }
}
