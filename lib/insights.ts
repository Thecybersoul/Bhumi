import { createServiceClient } from './supabase'

/* Phases 3–6, computed from what is already in the ERP (migration 035 adds comps, map shapes,
   targets, check-ins, tracker items). Everything here is read-only and explainable: each score
   carries the reasons it was given. */

type Row = Record<string, unknown>
const sb = () => createServiceClient()
const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const day = 86_400_000
const daysSince = (v: unknown) => (v ? Math.floor((Date.now() - new Date(String(v)).getTime()) / day) : null)
const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const round = (v: number | null, p = 2) => (v === null ? null : Math.round(v * 10 ** p) / 10 ** p)
/** A table that may not exist yet (migration pending) reads as empty, never an error. */
async function rows(q: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
  const r = await q
  return r.error ? [] : ((r.data as Row[]) ?? [])
}

/* ─── C3 lead score ─────────────────────────────────────────────────────── */
export function leadScore(l: Row, shown: Row[] = []) {
  let score = 20
  const why: string[] = []
  const add = (pts: number, reason: string) => {
    score += pts
    why.push(`${pts > 0 ? '+' : ''}${pts} ${reason}`)
  }
  const stage = String(l.stage ?? 'New')
  const stagePts: Record<string, number> = { New: 0, Contacted: 8, Qualified: 18, Visit: 28, Negotiation: 38 }
  if (stagePts[stage]) add(stagePts[stage], `stage ${stage}`)
  if (num(l.budget_max_cr) || num(l.budget_min_cr)) add(8, 'budget stated')
  if (String(l.locations ?? '').trim()) add(4, 'locations stated')
  if (String(l.timeline ?? '').trim()) add(5, `timeline: ${String(l.timeline).slice(0, 30)}`)
  const visited = shown.filter((s) => ['Visited', 'Interested', 'Offer made'].includes(String(s.status))).length
  if (visited) add(Math.min(20, 10 + visited * 5), `${visited} visit(s) or interest shown`)
  if (shown.some((s) => s.status === 'Offer made')) add(10, 'offer made')
  const since = daysSince(l.last_contacted_at)
  if (since !== null && since <= 7) add(6, 'spoken to this week')
  if (since !== null && since > 21) add(-12, `silent ${since} days`)
  if (since === null && (daysSince(l.created_at) ?? 0) > 3) add(-10, 'never contacted')
  if (l.priority === 'Hot') add(8, 'marked Hot')
  const due = l.next_follow_up_at ? new Date(String(l.next_follow_up_at)).getTime() : null
  if (due && due < Date.now() - day) add(-6, 'follow-up overdue')
  score = Math.max(0, Math.min(100, score))
  return { score, band: score >= 70 ? 'Hot' : score >= 45 ? 'Warm' : 'Cool', why }
}

export async function scoredLeads(limit = 25) {
  const [leads, shown] = await Promise.all([
    rows(sb().from('leads').select('id, name, phone, stage, priority, budget_min_cr, budget_max_cr, locations, timeline, last_contacted_at, next_follow_up_at, created_at, assigned_to').not('stage', 'in', '("Converted","Lost","Closed")').limit(1000)),
    rows(sb().from('lead_properties').select('lead_id, status')),
  ])
  const by = new Map<string, Row[]>()
  for (const s of shown) by.set(String(s.lead_id), [...(by.get(String(s.lead_id)) ?? []), s])
  return leads
    .map((l) => ({ id: l.id, name: l.name, stage: l.stage, assigned_to: l.assigned_to, ...leadScore(l, by.get(String(l.id)) ?? []) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

/* ─── J2 morning brief ──────────────────────────────────────────────────── */
export async function morningBrief(person?: string) {
  const now = new Date()
  const endOfDay = new Date(now)
  endOfDay.setHours(23, 59, 59, 999)
  const [tasks, followups, meetings, stale, mandates, invoices, tracker] = await Promise.all([
    rows(sb().from('tasks').select('id, title, due_at, priority, assignee, entity_label').eq('status', 'Open').lte('due_at', endOfDay.toISOString()).order('due_at').limit(40)),
    rows(sb().from('leads').select('id, name, stage, next_follow_up_at, assigned_to').lte('next_follow_up_at', endOfDay.toISOString()).not('stage', 'in', '("Converted","Lost","Closed")').limit(40)),
    rows(sb().from('meetings').select('id, title, kind, scheduled_at, location').eq('status', 'Scheduled').gte('scheduled_at', new Date(now.getTime() - 3_600_000).toISOString()).lte('scheduled_at', endOfDay.toISOString()).order('scheduled_at')),
    rows(sb().from('transactions').select('id, reference, property_label, stage, advisor, next_date, updated_at, opened_at').eq('outcome', 'In progress').limit(200)),
    rows(sb().from('property_facts').select('property_id, data').eq('kind', 'mandate').limit(500)),
    rows(sb().from('invoices').select('number, bill_to_name, total_inr, due_date, status').in('status', ['Issued', 'Part paid']).lt('due_date', now.toISOString().slice(0, 10)).limit(40)),
    rows(sb().from('tracker_items').select('kind, title, due_on, status').neq('status', 'Done').lte('due_on', new Date(now.getTime() + 7 * day).toISOString().slice(0, 10)).limit(40)),
  ])
  const mine = (a: unknown) => !person || !String(a ?? '').trim() || String(a).toLowerCase().includes(person.toLowerCase().split(' ')[0])
  const stuck = stale.filter((d) => (daysSince(d.updated_at ?? d.opened_at) ?? 0) > 10 && mine(d.advisor)).map((d) => ({ reference: d.reference, property: d.property_label, stage: d.stage, idle_days: daysSince(d.updated_at ?? d.opened_at) }))
  const expiring = mandates
    .map((m) => ({ property_id: m.property_id, ...(m.data as Row) }) as Row)
    .filter((m) => m.expires && new Date(String(m.expires)).getTime() - now.getTime() < 30 * day)
    .map((m) => ({ property_id: m.property_id, type: m.type, expires: m.expires, days_left: Math.ceil((new Date(String(m.expires)).getTime() - now.getTime()) / day) }))
  return {
    date: now.toISOString().slice(0, 10),
    for: person ?? 'everyone',
    meetings_today: meetings,
    tasks_due: tasks.filter((t) => mine(t.assignee)),
    lead_followups_due: followups.filter((l) => mine(l.assigned_to)),
    deals_gone_quiet: stuck,
    mandates_expiring_30d: expiring,
    invoices_overdue: invoices,
    approvals_and_compliance_due_7d: tracker,
  }
}

/* ─── A5/H1/H2/J6 comps, market and pricing ─────────────────────────────── */
const quarter = (d: string) => {
  const t = new Date(d)
  return `${t.getUTCFullYear()}-Q${Math.floor(t.getUTCMonth() / 3) + 1}`
}

export async function marketStats(locality?: string) {
  let q = sb().from('comps').select('locality, corridor, property_type, extent_guntas, price_cr, rate_per_sqft, rate_per_acre_cr, registered_on').order('registered_on', { ascending: false }).limit(2000)
  if (locality) q = q.ilike('locality', `%${locality.replace(/[%_]/g, (c) => `\\${c}`)}%`)
  const comps = await rows(q)
  const groups = new Map<string, Row[]>()
  for (const c of comps) groups.set(String(c.locality), [...(groups.get(String(c.locality)) ?? []), c])
  const localities = [...groups.entries()].map(([name, list]) => {
    const acre = list.map((c) => num(c.rate_per_acre_cr)).filter((x): x is number => x !== null)
    const sqft = list.map((c) => num(c.rate_per_sqft)).filter((x): x is number => x !== null)
    const byQ = new Map<string, number[]>()
    for (const c of list) {
      const r = num(c.rate_per_acre_cr)
      if (r !== null && c.registered_on) byQ.set(quarter(String(c.registered_on)), [...(byQ.get(quarter(String(c.registered_on))) ?? []), r])
    }
    const trend = [...byQ.entries()].sort().map(([q2, xs]) => ({ quarter: q2, median_cr_per_acre: round(median(xs)), sales: xs.length }))
    const change = trend.length >= 2 && trend[0].median_cr_per_acre ? round(((trend[trend.length - 1].median_cr_per_acre! - trend[0].median_cr_per_acre) / trend[0].median_cr_per_acre) * 100, 1) : null
    return { locality: name, sales: list.length, median_cr_per_acre: round(median(acre)), median_rate_per_sqft: round(median(sqft), 0), trend, change_pct_over_period: change }
  })
  return { comps_logged: comps.length, localities: localities.sort((a, b) => b.sales - a.sales) }
}

/** J6: where a listing's ask sits against the comps in its locality, and a negotiation range. */
export async function pricingFor(propertyId: string) {
  const { data: p } = await sb().from('properties').select('id, code, title, location, corridor, extent_acres, price_per_acre_cr, price_total_cr, price_per_sqft, property_type').eq('id', propertyId).maybeSingle()
  if (!p) return null
  const words = String(p.location ?? '').split(/[,\-–/]/).map((w) => w.trim()).filter((w) => w.length > 2)
  const comps = await rows(sb().from('comps').select('locality, corridor, extent_guntas, price_cr, rate_per_acre_cr, rate_per_sqft, registered_on, source').order('registered_on', { ascending: false }).limit(2000))
  const place = String(p.location ?? '').toLowerCase()
  const near = comps.filter((c) => place.includes(String(c.locality).toLowerCase()) || words.some((w) => String(c.locality).toLowerCase().includes(w.toLowerCase())) || (p.corridor && String(c.corridor).toLowerCase() === String(p.corridor).toLowerCase()))
  const rates = near.map((c) => num(c.rate_per_acre_cr)).filter((x): x is number => x !== null)
  const ask = num(p.price_per_acre_cr)
  const med = median(rates)
  const out: Row = { listing: `${p.code} · ${p.title}`, ask_cr_per_acre: ask, comps_used: near.length, comps: near.slice(0, 8) }
  if (!rates.length) return { ...out, note: 'No comparable sales logged for this locality yet. Log comps (from sale deeds or ECs) to get a pricing view.' }
  const sorted = [...rates].sort((a, b) => a - b)
  const p25 = sorted[Math.floor((sorted.length - 1) * 0.25)]
  const p75 = sorted[Math.floor((sorted.length - 1) * 0.75)]
  const gap = ask && med ? round(((ask - med) / med) * 100, 1) : null
  const why: string[] = [`${rates.length} comparable sales, median ₹${round(med)} Cr/acre (middle half ₹${round(p25)}–${round(p75)} Cr)`]
  if (gap !== null) why.push(gap > 10 ? `Ask is ${gap}% above the median: expect resistance` : gap < -10 ? `Ask is ${Math.abs(gap)}% below the median: room to raise` : `Ask is within ${Math.abs(gap)}% of the median`)
  const age = daysSince((await rows(sb().from('properties').select('created_at').eq('id', propertyId)))[0]?.created_at)
  if (age !== null && age > 90) why.push(`Listed ${age} days: a lower ask or a fresh push may be needed`)
  return { ...out, median_cr_per_acre: round(med), middle_half_cr_per_acre: [round(p25), round(p75)], ask_vs_median_pct: gap, recommended_ask_cr_per_acre: round(med! * 1.05), negotiation_range_cr_per_acre: [round(p25), round(med! * 1.03)], reasons: why, caveat: 'Based only on the comps the team has logged; treat as a starting point.' }
}

/* ─── C9 lost-deal analysis ─────────────────────────────────────────────── */
export async function lostAnalysis() {
  const [leads, deals] = await Promise.all([
    rows(sb().from('leads').select('id, name, phone, lost_reason, budget_max_cr, locations, last_contacted_at, updated_at').eq('stage', 'Lost').limit(500)),
    rows(sb().from('transactions').select('reference, property_label, lost_reason, deal_value_cr, closed_at').eq('outcome', 'Lost').limit(500)),
  ])
  const tally = (xs: Row[]) => {
    const m = new Map<string, number>()
    for (const x of xs) {
      const k = String(x.lost_reason ?? '').trim().toLowerCase() || 'no reason recorded'
      m.set(k, (m.get(k) ?? 0) + 1)
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count }))
  }
  const reengage = leads
    .filter((l) => (daysSince(l.updated_at ?? l.last_contacted_at) ?? 0) > 60)
    .slice(0, 15)
    .map((l) => ({ id: l.id, name: l.name, lost_reason: l.lost_reason, budget_max_cr: l.budget_max_cr, locations: l.locations, quiet_days: daysSince(l.updated_at ?? l.last_contacted_at) }))
  return { lost_leads: leads.length, lost_deals: deals.length, lead_reasons: tally(leads), deal_reasons: tally(deals), lost_deal_value_cr: round(deals.reduce((s, d) => s + (num(d.deal_value_cr) ?? 0), 0)), worth_re_engaging: reengage }
}

/* ─── J9 owner report, C8 pitch pack, E5 portal text ────────────────────── */
export async function ownerReport(propertyId: string, days = 7) {
  const since = new Date(Date.now() - days * day).toISOString()
  const { data: p } = await sb().from('properties').select('id, code, title, location, status, created_at, price_per_acre_cr, price_total_cr').eq('id', propertyId).maybeSingle()
  if (!p) return null
  const [lp, deals, prices, notes] = await Promise.all([
    rows(sb().from('lead_properties').select('status, shared_at, visited_at, feedback, updated_at, created_at').eq('property_id', propertyId)),
    rows(sb().from('transactions').select('reference, stage, outcome, deal_value_cr').eq('property_id', propertyId)),
    rows(sb().from('property_facts').select('data, created_at').eq('property_id', propertyId).eq('kind', 'price').order('created_at', { ascending: false }).limit(5)),
    rows(sb().from('notes').select('created_at').eq('entity_type', 'property').eq('entity_id', propertyId).gte('created_at', since)),
  ])
  const recent = (r: Row) => String(r.updated_at ?? r.created_at) >= since
  const feedback = lp.filter((r) => recent(r) && String(r.feedback ?? '').trim()).map((r) => String(r.feedback).slice(0, 200))
  return {
    listing: `${p.code} · ${p.title}`,
    period_days: days,
    status: p.status,
    days_on_market: daysSince(p.created_at),
    buyers_shortlisted_this_period: lp.filter((r) => String(r.created_at) >= since).length,
    shared_this_period: lp.filter((r) => r.shared_at && String(r.shared_at) >= since).length,
    site_visits_this_period: lp.filter((r) => r.visited_at && String(r.visited_at) >= since).length,
    interested_total: lp.filter((r) => ['Interested', 'Offer made'].includes(String(r.status))).length,
    offers_total: lp.filter((r) => r.status === 'Offer made').length,
    deals: deals.map((d) => ({ reference: d.reference, stage: d.stage, outcome: d.outcome })),
    buyer_feedback: feedback.slice(0, 5),
    price_history: prices.map((x) => ({ at: String(x.created_at).slice(0, 10), ...(x.data as Row) })),
    notes_this_period: notes.length,
    note: 'Buyer names are left out on purpose; this is safe to send to the owner.',
  }
}

export async function pitchPack(propertyId: string) {
  const [pricing, owner, dossier] = await Promise.all([pricingFor(propertyId), ownerReport(propertyId, 30), rows(sb().from('property_facts').select('kind, data').eq('property_id', propertyId))])
  const { data: p } = await sb().from('properties').select('*').eq('id', propertyId).maybeSingle()
  if (!p) return null
  const mandate = dossier.find((f) => f.kind === 'mandate')?.data
  return { property: { code: p.code, title: p.title, location: p.location, extent_acres: p.extent_acres, land_use: p.land_use, road_type: p.road_type, facing: p.facing, conversion: p.conversion, dist_airport_km: p.dist_airport_km, dist_city_km: p.dist_city_km, description: p.description }, pricing, demand_last_30_days: owner && { shortlisted: owner.buyers_shortlisted_this_period, visits: owner.site_visits_this_period, interested: owner.interested_total, days_on_market: owner.days_on_market }, mandate: mandate ?? null, use: 'Draft the mandate pitch from these facts only; do not invent comps or absorption figures.' }
}

export async function listingText(propertyId: string) {
  const { data: p } = await sb().from('properties').select('code, title, location, extent_acres, land_use, road_type, facing, conversion, khata, authority, price_per_acre_cr, price_total_cr, description, amenities, dist_airport_km, dist_city_km').eq('id', propertyId).maybeSingle()
  if (!p) return null
  const price = num(p.price_total_cr) ? `₹${p.price_total_cr} Cr` : num(p.price_per_acre_cr) ? `₹${p.price_per_acre_cr} Cr per acre` : 'Price on request'
  const lines = [`${p.title} — ${p.location}`, `${p.extent_acres} acres · ${p.land_use}${p.facing ? ` · ${p.facing} facing` : ''}`, price, [p.road_type && `Road: ${p.road_type}`, p.conversion && `Conversion: ${p.conversion}`, p.khata && `Khata: ${p.khata}`, p.authority && `Authority: ${p.authority}`].filter(Boolean).join(' · '), `${p.dist_city_km} km from the city, ${p.dist_airport_km} km from the airport`, p.description, p.amenities && `Amenities: ${p.amenities}`, `Ref ${p.code} · Bhumi Estates`].filter(Boolean)
  return { text: lines.join('\n'), note: 'Paste into each portal’s free posting; do not include the owner’s name or phone.' }
}

/* ─── I3 targets and leaderboard, D4 associates ─────────────────────────── */
const monthRange = (period: string) => {
  const [y, m] = period.split('-').map(Number)
  return { from: new Date(Date.UTC(y, m - 1, 1)).toISOString(), to: new Date(Date.UTC(y, m, 1)).toISOString() }
}

export async function leaderboard(period = new Date().toISOString().slice(0, 7)) {
  const { from, to } = monthRange(period)
  const [deals, leads, visits, targets] = await Promise.all([
    rows(sb().from('transactions').select('advisor, deal_value_cr, commission_type, commission_value').eq('outcome', 'Closed').gte('closed_at', from).lt('closed_at', to)),
    rows(sb().from('leads').select('assigned_to, created_by').gte('created_at', from).lt('created_at', to)),
    rows(sb().from('lead_properties').select('updated_by, visited_at').gte('visited_at', from).lt('visited_at', to)),
    rows(sb().from('targets').select('person, metric, target').eq('period', period)),
  ])
  const people = new Map<string, Record<string, number>>()
  const bump = (who: unknown, k: string, by = 1) => {
    const n = String(who ?? '').trim()
    if (!n) return
    const e = people.get(n) ?? { deals_closed: 0, leads_added: 0, site_visits: 0, commission_lakh: 0 }
    e[k] += by
    people.set(n, e)
  }
  for (const d of deals) {
    bump(d.advisor, 'deals_closed')
    const lakh = d.commission_type === 'Flat' ? num(d.commission_value) ?? 0 : ((num(d.deal_value_cr) ?? 0) * (num(d.commission_value) ?? 0)) / 100 * 100
    bump(d.advisor, 'commission_lakh', lakh)
  }
  for (const l of leads) bump(l.assigned_to || l.created_by, 'leads_added')
  for (const v of visits) bump(v.updated_by, 'site_visits')
  for (const t of targets) if (!people.has(String(t.person))) people.set(String(t.person), { deals_closed: 0, leads_added: 0, site_visits: 0, commission_lakh: 0 })
  const board = [...people.entries()].map(([person, actual]) => ({
    person,
    deals_closed: actual.deals_closed,
    leads_added: actual.leads_added,
    site_visits: actual.site_visits,
    commission_lakh: round(actual.commission_lakh, 1),
    vs_target: targets.filter((t) => t.person === person).map((t) => ({ metric: t.metric, target: num(t.target), actual: round(actual[String(t.metric)] ?? 0, 1), pct: num(t.target) ? Math.round(((actual[String(t.metric)] ?? 0) / Number(t.target)) * 100) : null })),
  }))
  return { period, board: board.sort((a, b) => b.deals_closed - a.deals_closed || (b.commission_lakh ?? 0) - (a.commission_lakh ?? 0)) }
}

export async function associateLeaderboard() {
  const [regs, links, accounts] = await Promise.all([
    rows(sb().from('associate_registrations').select('associate_contact_id, status, registered_at')),
    rows(sb().from('contact_links').select('contact_id, entity_type, entity_id').eq('portal', true)),
    rows(sb().from('associate_accounts').select('contact_id, status, last_login_at, contacts(name, agency)')),
  ])
  const dealIds = links.filter((l) => l.entity_type === 'transaction').map((l) => String(l.entity_id))
  const closed = dealIds.length ? await rows(sb().from('transactions').select('id').in('id', dealIds).eq('outcome', 'Closed')) : []
  const closedSet = new Set(closed.map((c) => String(c.id)))
  return accounts
    .map((a) => {
      const id = String(a.contact_id)
      const mine = regs.filter((r) => String(r.associate_contact_id) === id)
      const c = a.contacts as unknown as Row | null
      return {
        associate: c?.name ?? '',
        agency: c?.agency ?? '',
        status: a.status,
        last_login_days_ago: daysSince(a.last_login_at),
        leads_registered: mine.length,
        leads_converted: mine.filter((r) => r.status === 'Converted').length,
        deals_closed: links.filter((l) => String(l.contact_id) === id && l.entity_type === 'transaction' && closedSet.has(String(l.entity_id))).length,
      }
    })
    .sort((a, b) => b.deals_closed - a.deals_closed || b.leads_registered - a.leads_registered)
}

/* ─── G1 JV model and G2 feasibility ────────────────────────────────────── */
export function jvModel(o: { land_cost_cr: number; saleable_sqft: number; sale_rate_per_sqft: number; build_cost_per_sqft: number; owner_area_share_pct?: number; owner_revenue_share_pct?: number; other_cost_pct?: number }) {
  const revenue = (o.saleable_sqft * o.sale_rate_per_sqft) / 1e7
  const build = (o.saleable_sqft * o.build_cost_per_sqft) / 1e7
  const other = revenue * ((o.other_cost_pct ?? 12) / 100)
  const result = (rate: number) => {
    const rev = (o.saleable_sqft * rate) / 1e7
    const o2 = rev * ((o.other_cost_pct ?? 12) / 100)
    const owner = o.owner_revenue_share_pct !== undefined ? rev * (o.owner_revenue_share_pct / 100) : rev * ((o.owner_area_share_pct ?? 0) / 100)
    const dev = rev - owner - build - o2 - (o.owner_area_share_pct === undefined && o.owner_revenue_share_pct === undefined ? o.land_cost_cr : 0)
    return { rate, revenue_cr: round(rev), owner_cr: round(owner), developer_margin_cr: round(dev), developer_margin_pct: rev ? round((dev / rev) * 100, 1) : null }
  }
  return { base: { construction_cr: round(build), other_costs_cr: round(other), ...result(o.sale_rate_per_sqft) }, sensitivity_sale_rate: [-15, -10, -5, 0, 5, 10].map((p) => result(Math.round(o.sale_rate_per_sqft * (1 + p / 100)))).map((r, i) => ({ change_pct: [-15, -10, -5, 0, 5, 10][i], ...r })), note: 'Quick screening model: no financing cost or tax. Check numbers with the developer.' }
}

export function feasibility(o: { plot_sqft: number; far: number; efficiency_pct?: number; sale_rate_per_sqft: number; build_cost_per_sqft: number; other_cost_pct?: number; developer_margin_pct?: number }) {
  const eff = (o.efficiency_pct ?? 70) / 100
  const built = o.plot_sqft * o.far
  const saleable = built * eff
  const gdv = (saleable * o.sale_rate_per_sqft) / 1e7
  const build = (built * o.build_cost_per_sqft) / 1e7
  const other = gdv * ((o.other_cost_pct ?? 12) / 100)
  const margin = gdv * ((o.developer_margin_pct ?? 20) / 100)
  const residual = gdv - build - other - margin
  return { built_up_sqft: Math.round(built), saleable_sqft: Math.round(saleable), gross_development_value_cr: round(gdv), construction_cr: round(build), other_costs_cr: round(other), developer_margin_cr: round(margin), residual_land_value_cr: round(residual), residual_land_value_per_sqft_of_plot: o.plot_sqft ? Math.round((residual * 1e7) / o.plot_sqft) : null, note: 'Residual land value = what the land can be worth after costs and the developer’s margin. Check FAR and setbacks against the zoning regulation.' }
}

/* ─── I4 distance, used for the geo check-in ────────────────────────────── */
export function metersBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6_371_000
  const rad = (x: number) => (x * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.sqrt(h)))
}
