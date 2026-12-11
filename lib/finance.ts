import { createServiceClient } from './supabase'

/* Phase 1 money engine (migration 032): what a deal earns us, what we owe the
   agents on it, what it cost, what has been invoiced and received, and the
   statutory figures (GST on commission, TDS, Karnataka stamp duty).

   ── Rates ────────────────────────────────────────────────────────────────
   Every statutory rate below is a default to be CONFIRMED BY THE FIRM'S CA.
   Each can be overridden by an env var without a code change, and every
   calculation returns the rates it used, so a figure can always be checked. */

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d)

const BUILT_IN = {
  /** GST on brokerage (SAC 997221). */
  gst_pct: num(process.env.RATE_GST_PCT, 18),
  /** TDS under s.194H on commission paid to agents. */
  tds_194h_pct: num(process.env.RATE_TDS_194H_PCT, 2),
  /** TDS under s.194-IA the buyer deducts on property of ₹50 lakh or more. */
  tds_194ia_pct: num(process.env.RATE_TDS_194IA_PCT, 1),
  tds_194ia_threshold_cr: num(process.env.RATE_TDS_194IA_THRESHOLD_CR, 0.5),
  /** Karnataka stamp duty on a sale deed, % of the higher of consideration and guidance value. */
  stamp_duty_pct: num(process.env.RATE_STAMP_DUTY_PCT, 5),
  /** Cess on stamp duty, % of the duty. */
  stamp_cess_pct_of_duty: num(process.env.RATE_STAMP_CESS_PCT, 10),
  /** Surcharge on stamp duty, % of the duty: urban (corporation) and rural areas. */
  stamp_surcharge_urban_pct_of_duty: num(process.env.RATE_STAMP_SURCHARGE_URBAN_PCT, 3),
  stamp_surcharge_rural_pct_of_duty: num(process.env.RATE_STAMP_SURCHARGE_RURAL_PCT, 2),
  /** Registration fee, % of the same value. */
  registration_pct: num(process.env.RATE_REGISTRATION_PCT, 1),
}
export const RATES: typeof BUILT_IN = { ...BUILT_IN }
export const rateDefaults = () => ({ ...BUILT_IN }) as Record<string, number>
export const RATE_KEYS: { key: keyof typeof BUILT_IN; label: string; unit: string }[] = [
  { key: 'gst_pct', label: 'GST on commission', unit: '%' },
  { key: 'tds_194h_pct', label: 'TDS on agent commission (194H)', unit: '%' },
  { key: 'tds_194ia_pct', label: 'Buyer TDS on property (194-IA)', unit: '%' },
  { key: 'tds_194ia_threshold_cr', label: '194-IA applies from', unit: '₹ Cr' },
  { key: 'stamp_duty_pct', label: 'Stamp duty', unit: '%' },
  { key: 'stamp_cess_pct_of_duty', label: 'Cess (of the duty)', unit: '%' },
  { key: 'stamp_surcharge_urban_pct_of_duty', label: 'Surcharge, urban (of the duty)', unit: '%' },
  { key: 'stamp_surcharge_rural_pct_of_duty', label: 'Surcharge, rural (of the duty)', unit: '%' },
  { key: 'registration_pct', label: 'Registration fee', unit: '%' },
]
let ratesAt = 0
/** Overlay the team's saved rates (finance_rates) on the built-in ones. Cached for 30 s. */
export async function loadRates(force = false) {
  if (!force && Date.now() - ratesAt < 30_000) return RATES
  ratesAt = Date.now()
  Object.assign(RATES, BUILT_IN)
  const { data } = await createServiceClient().from('finance_rates').select('key, value')
  for (const r of data ?? []) if (r.key in RATES) (RATES as Record<string, number>)[r.key] = Number(r.value)
  return RATES
}
export const RATES_NOTE = 'Statutory rates as set under Finance rates (confirmed by the firm\'s CA).'

const CR = 1e7
const LAKH = 1e5
const r2 = (n: number) => Math.round(n * 100) / 100
const rupees = (n: number) => Math.round(n)

/* ─── Stamp duty and registration ───────────────────────────────────────── */
export function stampDuty(opts: { consideration_cr: number; guidance_cr?: number; area?: 'urban' | 'rural' }) {
  const base = Math.max(opts.consideration_cr || 0, opts.guidance_cr || 0) * CR
  const duty = (base * RATES.stamp_duty_pct) / 100
  const cess = (duty * RATES.stamp_cess_pct_of_duty) / 100
  const surcharge = (duty * (opts.area === 'rural' ? RATES.stamp_surcharge_rural_pct_of_duty : RATES.stamp_surcharge_urban_pct_of_duty)) / 100
  const registration = (base * RATES.registration_pct) / 100
  const tds = opts.consideration_cr >= RATES.tds_194ia_threshold_cr ? ((opts.consideration_cr * CR) * RATES.tds_194ia_pct) / 100 : 0
  return {
    value_used_inr: rupees(base),
    stamp_duty_inr: rupees(duty),
    cess_inr: rupees(cess),
    surcharge_inr: rupees(surcharge),
    registration_fee_inr: rupees(registration),
    total_govt_charges_inr: rupees(duty + cess + surcharge + registration),
    effective_pct: base ? r2(((duty + cess + surcharge + registration) / base) * 100) : 0,
    buyer_tds_194ia_inr: rupees(tds),
    rates: RATES,
    note: RATES_NOTE,
  }
}

/* ─── GST on an invoice ─────────────────────────────────────────────────── */
export function gstSplit(taxable: number, placeOfSupply: string, rate = RATES.gst_pct) {
  const intra = /karnataka/i.test(placeOfSupply || 'Karnataka')
  const tax = (taxable * rate) / 100
  return {
    cgst_inr: intra ? r2(tax / 2) : 0,
    sgst_inr: intra ? r2(tax / 2) : 0,
    igst_inr: intra ? 0 : r2(tax),
    total_inr: r2(taxable + tax),
  }
}

/** Indian financial year of a date, e.g. 2026-27. */
export function financialYear(d = new Date()) {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000)
  const y = ist.getUTCFullYear()
  const start = ist.getUTCMonth() >= 3 ? y : y - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

/** The next invoice number for the financial year: BE/2026-27/0001. */
export async function nextInvoiceNumber(): Promise<string> {
  const fy = financialYear()
  const prefix = `BE/${fy}/`
  const { data } = await createServiceClient().from('invoices').select('number').like('number', `${prefix}%`).order('number', { ascending: false }).limit(1)
  const last = Number(String(data?.[0]?.number ?? '').slice(prefix.length)) || 0
  return `${prefix}${String(last + 1).padStart(4, '0')}`
}

/* ─── The deal room's milestones ────────────────────────────────────────── */
export const MILESTONES: { key: string; label: string; onlyIf?: (dealCr: number) => boolean }[] = [
  { key: 'token', label: 'Token advance received' },
  { key: 'diligence', label: 'Title and due diligence cleared' },
  { key: 'agreement', label: 'Agreement of sale signed' },
  { key: 'tds_194ia', label: 'Buyer deducted TDS (s.194-IA) and filed Form 26QB', onlyIf: (cr) => cr >= RATES.tds_194ia_threshold_cr },
  { key: 'stamp', label: 'Stamp duty and registration fee paid' },
  { key: 'registration', label: 'Sale deed registered' },
  { key: 'khata', label: 'Khata / mutation transferred' },
  { key: 'invoiced', label: 'Commission invoiced' },
  { key: 'collected', label: 'Commission received' },
  { key: 'agents_paid', label: 'Agents paid (TDS s.194H deducted)' },
]

/** The deal's milestones, creating any missing from the template (never duplicates). */
export async function milestonesFor(transactionId: string, dealCr: number, by: string) {
  await loadRates()
  const sb = createServiceClient()
  const rows = MILESTONES.filter((m) => !m.onlyIf || m.onlyIf(dealCr)).map((m, i) => ({ transaction_id: transactionId, key: m.key, label: m.label, sort: (i + 1) * 10, updated_by: by }))
  await sb.from('deal_milestones').upsert(rows, { onConflict: 'transaction_id,key', ignoreDuplicates: true })
  const { data } = await sb.from('deal_milestones').select('*').eq('transaction_id', transactionId).order('sort')
  return data ?? []
}

/* ─── Commission engine and profit and loss ─────────────────────────────── */
type Row = Record<string, unknown>
const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0)

/** What the deal earns us (gross commission, before GST). */
export function grossCommissionInr(deal: Row): number {
  const value = n(deal.deal_value_cr) * CR
  if (deal.commission_type === 'Flat') return n(deal.commission_value) * LAKH
  return (value * n(deal.commission_value)) / 100
}

/** What one agent link on the deal is owed, before and after TDS. */
export function agentShareInr(link: Row, deal: Row, gross: number) {
  let amount = 0
  const v = n(link.share_value)
  switch (link.share_type) {
    case 'Percent of our commission':
      amount = (gross * v) / 100
      break
    case 'Percent of deal value':
      amount = (n(deal.deal_value_cr) * CR * v) / 100
      break
    case 'Flat':
      amount = v * LAKH
      break
    default:
      amount = 0
  }
  if (n(link.payout_amount_lakh) > 0) amount = n(link.payout_amount_lakh) * LAKH
  const tds = (amount * RATES.tds_194h_pct) / 100
  return { gross_inr: rupees(amount), tds_194h_inr: rupees(tds), net_payable_inr: rupees(amount - tds) }
}

/** The deal's money in one place. */
export async function dealFinance(transactionId: string) {
  await loadRates()
  const sb = createServiceClient()
  const { data: deal } = await sb.from('transactions').select('*').eq('id', transactionId).maybeSingle()
  if (!deal) return null
  const [{ data: links }, { data: expenses }, { data: invoices }] = await Promise.all([
    sb.from('contact_links').select('contact_id, role, share_type, share_value, payout_status, payout_amount_lakh, paid_at').eq('entity_type', 'transaction').eq('entity_id', transactionId),
    sb.from('deal_expenses').select('*').eq('transaction_id', transactionId).order('spent_on'),
    sb.from('invoices').select('*').eq('transaction_id', transactionId).neq('status', 'Cancelled'),
  ])
  const ids = (links ?? []).map((l) => l.contact_id)
  const { data: people } = ids.length ? await sb.from('contacts').select('id, name, pan').in('id', ids) : { data: [] as Row[] }
  const name = new Map((people ?? []).map((p) => [String(p.id), p]))
  const invIds = (invoices ?? []).map((i) => i.id)
  const { data: payments } = invIds.length ? await sb.from('invoice_payments').select('*').in('invoice_id', invIds) : { data: [] as Row[] }

  const gross = grossCommissionInr(deal)
  const agents = (links ?? [])
    .filter((l) => l.share_type && l.share_type !== 'Paid by their client')
    .map((l) => ({ contact_id: l.contact_id, name: name.get(String(l.contact_id))?.name ?? '', pan_on_file: !!name.get(String(l.contact_id))?.pan, share_type: l.share_type, share_value: l.share_value, payout_status: l.payout_status, ...agentShareInr(l, deal, gross) }))
  const agentTotal = agents.reduce((s, a) => s + a.gross_inr, 0)
  const expenseTotal = (expenses ?? []).reduce((s, e) => s + n(e.amount_inr), 0)
  const invoicedTaxable = (invoices ?? []).reduce((s, i) => s + n(i.taxable_inr), 0)
  const invoicedTotal = (invoices ?? []).reduce((s, i) => s + n(i.total_inr), 0)
  const received = (payments ?? []).reduce((s, p) => s + n(p.amount_inr), 0)
  const tdsByPayer = (payments ?? []).reduce((s, p) => s + n(p.tds_inr), 0)
  const net = gross - agentTotal - expenseTotal
  return {
    deal: { id: deal.id, reference: deal.reference, property_label: deal.property_label, stage: deal.stage, outcome: deal.outcome, deal_value_cr: deal.deal_value_cr, commission_type: deal.commission_type, commission_value: deal.commission_value },
    commission: { gross_inr: rupees(gross), gst_on_it_inr: rupees((gross * RATES.gst_pct) / 100) },
    agents,
    expenses: expenses ?? [],
    receivables: {
      invoiced_taxable_inr: rupees(invoicedTaxable),
      invoiced_total_inr: rupees(invoicedTotal),
      received_inr: rupees(received),
      tds_deducted_by_payer_inr: rupees(tdsByPayer),
      outstanding_inr: rupees(Math.max(0, invoicedTotal - received - tdsByPayer)),
      not_yet_invoiced_inr: rupees(Math.max(0, gross - invoicedTaxable)),
    },
    profit: { gross_commission_inr: rupees(gross), agent_payouts_inr: rupees(agentTotal), expenses_inr: rupees(expenseTotal), net_to_bhumi_inr: rupees(net), margin_pct: gross ? r2((net / gross) * 100) : 0 },
    rates_note: RATES_NOTE,
  }
}

/** Recompute an invoice's status from its payments. */
export async function refreshInvoiceStatus(invoiceId: string) {
  const sb = createServiceClient()
  const { data: inv } = await sb.from('invoices').select('total_inr, status').eq('id', invoiceId).maybeSingle()
  if (!inv || inv.status === 'Cancelled' || inv.status === 'Draft') return
  const { data: pays } = await sb.from('invoice_payments').select('amount_inr, tds_inr').eq('invoice_id', invoiceId)
  const settled = (pays ?? []).reduce((s, p) => s + n(p.amount_inr) + n(p.tds_inr), 0)
  const status = settled >= n(inv.total_inr) - 1 ? 'Paid' : settled > 0 ? 'Part paid' : 'Issued'
  await sb.from('invoices').update({ status, updated_at: new Date().toISOString() }).eq('id', invoiceId)
}
