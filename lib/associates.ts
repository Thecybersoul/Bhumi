import { createHash, randomBytes } from 'node:crypto'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { createServiceClient } from './supabase'
import { readPayload, signPayload } from './session'

/* Bhumi Associates (migration 031): outside co-brokers with a login to a
   small, separate portal at /partner. Their session is a different cookie
   and a different token shape from the admin's, and the portal's API
   (/api/partner) is its own set of routes, so an associate can never reach
   an admin route and an admin cookie opens nothing in the portal.

   Every portal handler starts with requireAssociate() and then checks the
   specific record against that associate's grants (grantFor). The
   serializers below decide, field by field, what an associate may see:
   their own side of a deal, never the other side, never the firm's
   commission. */

export const ASSOCIATE_COOKIE = 'bhumi_associate'
export const ASSOCIATE_SESSION_SECONDS = 60 * 60 * 24 * 7
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const ASSOCIATE_NAME = 'Bhumi Associates'

export type PortalType = 'property' | 'transaction'
export type Side = 'Buyer side' | 'Seller side'

export interface Associate {
  account_id: string
  contact_id: string
  email: string
  name: string
  agency: string
}

const db = () => createServiceClient()

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')
export const newInviteToken = () => randomBytes(32).toString('base64url')

export async function createAssociateSession(accountId: string): Promise<string | null> {
  return signPayload({ k: 'associate', id: accountId }, ASSOCIATE_SESSION_SECONDS)
}

/** The signed-in associate, or null. The account must still be active, so
    suspending or removing someone locks them out at once. */
export async function currentAssociate(): Promise<Associate | null> {
  try {
    const token = (await cookies()).get(ASSOCIATE_COOKIE)?.value
    const p = await readPayload<{ k?: string; id?: string }>(token)
    if (!p || p.k !== 'associate' || !p.id) return null
    const { data: a } = await db().from('associate_accounts').select('id, contact_id, email, status').eq('id', p.id).maybeSingle()
    if (!a || a.status !== 'active') return null
    const { data: c } = await db().from('contacts').select('name, agency, agent_status').eq('id', a.contact_id).maybeSingle()
    if (!c || c.agent_status === 'Do not engage') return null
    return { account_id: a.id, contact_id: a.contact_id, email: a.email, name: c.name, agency: c.agency ?? '' }
  } catch {
    return null
  }
}

export async function requireAssociate(): Promise<Associate | NextResponse> {
  const me = await currentAssociate()
  return me ?? NextResponse.json({ error: 'Please sign in.' }, { status: 401 })
}
export const isResponse = (x: unknown): x is NextResponse => x instanceof NextResponse

export interface Grant {
  entity_type: PortalType
  entity_id: string
  entity_label: string
  side: Side
  share_type: string
  share_value: number | null
  payout_status: string
  payout_amount_lakh: number | null
  role: string
}

const GRANT_COLS = 'entity_type, entity_id, entity_label, side, role, share_type, share_value, payout_status, payout_amount_lakh'

/** Every record this associate was given access to. */
export async function grantsFor(contactId: string): Promise<Grant[]> {
  const { data } = await db().from('contact_links').select(GRANT_COLS).eq('contact_id', contactId).eq('portal', true).in('entity_type', ['property', 'transaction'])
  return (data ?? []) as Grant[]
}

/** The grant for one record, or null: the only gate to a record's data. */
export async function grantFor(contactId: string, type: string, id: string): Promise<Grant | null> {
  if (type !== 'property' && type !== 'transaction') return null
  const { data } = await db().from('contact_links').select(GRANT_COLS).eq('contact_id', contactId).eq('portal', true).eq('entity_type', type).eq('entity_id', id).maybeSingle()
  return (data as Grant | null) ?? null
}

/* ─── What an associate may see ───────────────────────────── */

type Row = Record<string, unknown>
const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.filter((k) => row[k] !== undefined && row[k] !== null && row[k] !== '').map((k) => [k, row[k]]))

const PROPERTY_FIELDS = [
  'code', 'title', 'property_type', 'location', 'corridor', 'zone', 'status', 'price_type', 'extent_acres', 'price_per_acre_cr', 'built_up_sqft',
  'carpet_sqft', 'price_per_sqft', 'land_use', 'road_type', 'dist_airport_km', 'dist_city_km', 'conversion', 'ownership', 'title_clear',
  'description', 'amenities', 'img_url', 'rera_number',
]

/** A listing as an associate sees it: the particulars, never the team's risk notes. */
export function propertyView(row: Row) {
  return pick(row, PROPERTY_FIELDS)
}

/** A deal as an associate sees it: the stage and the figures of the deal itself, and
    their own client. Never the other party, the firm's commission, advisor or notes. */
export function transactionView(row: Row, side: Side) {
  const own = side === 'Buyer side' ? 'buyer' : 'seller'
  return {
    ...pick(row, ['reference', 'property_label', 'stage', 'outcome', 'deal_type', 'expected_close', 'deal_value_cr', 'opened_at', 'closed_at']),
    client: pick({ name: row[`${own}_name`], phone: row[`${own}_phone`], email: row[`${own}_email`] }, ['name', 'phone', 'email']),
  }
}

/** Their own terms on a record, nothing about anyone else's. */
export function termsView(g: Grant) {
  return {
    side: g.side,
    role: g.role,
    share_type: g.share_type,
    share_value: g.share_value,
    payout_status: g.payout_status,
    payout_amount_lakh: g.payout_amount_lakh,
  }
}

/** A short label for a record, for lists. */
export function labelOf(type: PortalType, row: Row | null, fallback: string): string {
  if (!row) return fallback
  return type === 'property' ? `${row.code ?? ''} · ${row.title ?? ''}`.replace(/^ · | · $/g, '') || fallback : `${row.reference ?? ''} · ${row.property_label ?? ''}`.replace(/^ · | · $/g, '') || fallback
}

export const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)

/** A login throttle shared by sign-in and invite acceptance (per instance, like the admin's). */
const attempts = new Map<string, { count: number; first: number }>()
export function throttled(key: string, max = 8, windowMs = 10 * 60 * 1000): boolean {
  const now = Date.now()
  const r = attempts.get(key)
  if (!r || now - r.first > windowMs) {
    attempts.set(key, { count: 1, first: now })
    return false
  }
  r.count += 1
  return r.count > max
}
export const clearThrottle = (key: string) => attempts.delete(key)
