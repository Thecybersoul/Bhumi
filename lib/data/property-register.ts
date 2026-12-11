/* The Property Register (25 Sep 2026): the six properties on the books,
 * as the team recorded them from owners, before verification.
 *
 * lib/register.ts turns each one into a listing. They import as
 * 'Draft', so nothing here reaches the public marketplace until
 * someone has checked the particulars and set it Live. Figures are
 * the owners' own ("owner-stated"). The open questions the register
 * raised travel with each record as its risk notes.
 */

export interface RegisterEntry {
  id: string
  name: string
  taluk: string
  hobli: string
  belt: string
  zoning: string
  zone_class: 'agricultural' | 'residential_zone' | 'converted' | 'commercial'
  category: string
  guntas: number
  sqft: number
  rate_sqft: number | null
  total_inr: number | null
  road_now_ft: number | null
  road_future_ft: number | null
  road_name: string | null
  frontage_ft: number | null
  facing?: string
  best_use: string
  legal: 'strong' | 'partial' | 'pending'
  status: 'live-ready' | 'draft' | 'mandate'
  /** Where it is, as the listing should say it. */
  location: string
  /** What the register flagged: what to collect, confirm or fix before quoting. */
  open_points: string[]
  map_url?: string
}

export const REGISTER_UPDATED = '2026-09-25'

/* Empty on purpose: nothing is imported or re-created automatically. */
export const PROPERTY_REGISTER: RegisterEntry[] = []
