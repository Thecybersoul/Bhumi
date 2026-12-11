import { createServiceClient } from './supabase'

/* Phase 2, kept simple (migration 034): every fact about a listing is a row in property_facts
   with a kind and a data object, and everything derived (extent mismatches, title-chain gaps,
   a quality score, a red/amber/green risk) is worked out here from those rows. */

export type FactKind = 'survey' | 'chain' | 'mandate' | 'opinion' | 'price'
type D = Record<string, unknown>
const s = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max)
const n = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
const d = (v: unknown) => (v ? s(v, 10) : null)

/** The fields each kind keeps; anything else is dropped. */
export function cleanFact(kind: FactKind, b: D): D | string {
  switch (kind) {
    case 'survey': {
      if (!s(b.survey_no)) return 'survey_no is required'
      return { survey_no: s(b.survey_no, 40), hissa: s(b.hissa, 20), village: s(b.village, 80), khata_type: ['A', 'B', 'E', ''].includes(s(b.khata_type)) ? s(b.khata_type) : '', khata_no: s(b.khata_no, 40), rtc_extent_guntas: n(b.rtc_extent_guntas), sale_extent_guntas: n(b.sale_extent_guntas), owner_name: s(b.owner_name, 160), notes: s(b.notes, 500) }
    }
    case 'chain': {
      if (!s(b.from_party) || !s(b.to_party)) return 'from_party and to_party are required'
      return { from_party: s(b.from_party, 160), to_party: s(b.to_party, 160), deed_type: s(b.deed_type, 60), deed_date: d(b.deed_date), doc_ref: s(b.doc_ref, 120), notes: s(b.notes, 500) }
    }
    case 'mandate': {
      const type = s(b.type)
      if (!['Exclusive', 'Open'].includes(type)) return 'type must be Exclusive or Open'
      return { type, owner: s(b.owner, 160), start: d(b.start), expires: d(b.expires), commission: s(b.commission, 120), notes: s(b.notes, 500) }
    }
    case 'opinion': {
      const status = s(b.status) || 'Requested'
      if (!['Requested', 'Received', 'Cleared', 'Adverse'].includes(status)) return 'status must be Requested, Received, Cleared or Adverse'
      return { lawyer: s(b.lawyer, 160), status, requested_on: d(b.requested_on), received_on: d(b.received_on), fee_inr: n(b.fee_inr), summary: s(b.summary, 1000) }
    }
    case 'price': {
      if (n(b.price_cr) === null) return 'price_cr is required'
      return { price_cr: n(b.price_cr), note: s(b.note, 200) }
    }
  }
}

const rows = (facts: { kind: string; data: D; created_at: string; id: string }[], k: FactKind) => facts.filter((f) => f.kind === k)

/** Title chain: who sold to whom, and where the story breaks. */
export function chainReport(chain: { data: D }[]) {
  const links = chain.map((c) => c.data).sort((a, b) => String(a.deed_date ?? '').localeCompare(String(b.deed_date ?? '')))
  const gaps: string[] = []
  for (let i = 1; i < links.length; i++) {
    if (s(links[i].from_party).toLowerCase() !== s(links[i - 1].to_party).toLowerCase()) gaps.push(`After ${links[i - 1].to_party}, the next deed is from ${links[i].from_party}`)
  }
  const first = links.find((l) => l.deed_date)?.deed_date as string | undefined
  const years = first ? Math.floor((Date.now() - new Date(first).getTime()) / (365.25 * 86400000)) : 0
  return { links, gaps, years_covered: years, thirty_years: years >= 30 }
}

export async function inventoryFor(propertyId: string) {
  const sb = createServiceClient()
  const [{ data: p }, { data: f }, { data: docs }] = await Promise.all([
    sb.from('properties').select('*').eq('id', propertyId).maybeSingle(),
    sb.from('property_facts').select('kind, data, created_at, id').eq('property_id', propertyId).order('created_at'),
    sb.from('documents').select('category').eq('entity_type', 'property').eq('entity_id', propertyId),
  ])
  if (!p) return null
  const facts = (f ?? []) as { kind: string; data: D; created_at: string; id: string }[]
  const survey = rows(facts, 'survey')
  const mismatches = survey
    .filter((x) => x.data.rtc_extent_guntas !== null && x.data.sale_extent_guntas !== null && Number(x.data.sale_extent_guntas) > Number(x.data.rtc_extent_guntas))
    .map((x) => `Sy. ${x.data.survey_no}: selling ${x.data.sale_extent_guntas} guntas but the RTC shows ${x.data.rtc_extent_guntas}`)
  const chain = chainReport(rows(facts, 'chain'))
  const opinions = rows(facts, 'opinion')
  const lastOpinion = opinions[opinions.length - 1]?.data
  const mandates = rows(facts, 'mandate')
  const mandate = mandates[mandates.length - 1]?.data
  const mandateDays = mandate?.expires ? Math.ceil((new Date(String(mandate.expires)).getTime() - Date.now()) / 86400000) : null
  const prices = rows(facts, 'price')
  const cats = new Set((docs ?? []).map((x) => String(x.category ?? '').toLowerCase()))
  const has = (re: RegExp) => [...cats].some((c) => re.test(c))
  const ageDays = Math.floor((Date.now() - new Date(String(p.created_at)).getTime()) / 86400000)

  // Quality: 100 points. What is missing is listed, so the team knows what to add.
  const checks: [number, boolean, string][] = [
    [10, !!p.img_url && !/^\/img\/p1\.jpg$/.test(String(p.img_url)), 'a real photo'],
    [10, String(p.description ?? '').length >= 80, 'a description of 80+ characters'],
    [10, !!p.location, 'a location'],
    [10, survey.length > 0, 'survey numbers'],
    [10, mismatches.length === 0 && survey.length > 0, 'extents that match the RTC'],
    [15, chain.links.length > 0 && chain.gaps.length === 0, 'an unbroken title chain'],
    [5, chain.thirty_years, '30 years of title covered'],
    [10, has(/title|deed/), 'the title deed'],
    [5, has(/\bec\b|encumbrance/), 'an EC'],
    [5, has(/rtc|pahani/), 'the RTC'],
    [10, !!lastOpinion && ['Cleared', 'Received'].includes(String(lastOpinion.status)), 'a legal opinion'],
  ]
  const score = checks.reduce((t, [w, ok]) => t + (ok ? w : 0), 0)
  const missing = checks.filter(([, ok]) => !ok).map(([, , label]) => label)

  const red: string[] = []
  const amber: string[] = []
  if (lastOpinion?.status === 'Adverse') red.push('The lawyer’s opinion is adverse')
  if (chain.gaps.length) red.push(...chain.gaps)
  if (mismatches.length) red.push(...mismatches)
  if (p.title_clear === false) red.push('Title is marked not clear')
  if (!chain.links.length) amber.push('No title chain recorded')
  if (!chain.thirty_years && chain.links.length) amber.push(`Title covered for ${chain.years_covered} years, not 30`)
  if (!lastOpinion) amber.push('No legal opinion yet')
  else if (lastOpinion.status === 'Requested') amber.push('Legal opinion still pending')
  if (!survey.length) amber.push('No survey numbers recorded')
  if (mandate && mandateDays !== null && mandateDays < 0) amber.push('Mandate has expired')
  else if (mandateDays !== null && mandateDays <= 30) amber.push(`Mandate expires in ${mandateDays} days`)
  const risk = red.length ? 'Red' : amber.length ? 'Amber' : 'Green'

  return {
    property: { id: p.id, code: p.code, title: p.title, status: p.status, age_days: ageDays, stale: ageDays > 90 && p.status === 'Live' },
    survey: survey.map((x) => ({ id: x.id, ...x.data })),
    survey_mismatches: mismatches,
    title_chain: chain,
    mandate: mandate ? { ...mandate, days_left: mandateDays } : null,
    opinions: opinions.map((x) => ({ id: x.id, ...x.data })),
    price_history: prices.map((x) => ({ at: x.created_at, ...x.data })),
    quality: { score, missing, ready_to_go_live: score >= 70 && risk !== 'Red' },
    risk: { rating: risk, red, amber },
  }
}
