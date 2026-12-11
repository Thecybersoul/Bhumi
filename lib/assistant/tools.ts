import { canUseSocial, isSocialTool } from '@/lib/social'
import type Anthropic from '@anthropic-ai/sdk'
import { signUploadToken, UPLOAD_LINK_TTL_SECONDS, type UploadPurpose } from '../upload-link'

/* ═══════════════════════════════════════════════════════════
   The assistant's hands.

   Every tool goes through the ERP's own /api routes, called as the
   signed-in person (their cookie or bearer token is forwarded). So
   the assistant can do exactly what that person can do in the admin,
   with the same validation, Drive folders, Calendar events, activity
   trail and attribution. There is no second write path to drift.
   ═══════════════════════════════════════════════════════════ */

type Tool = Anthropic.Beta.Messages.BetaTool
type Block = Anthropic.Beta.Messages.BetaToolResultBlockParam['content']

export interface ToolContext {
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: Record<string, unknown> }>
  /** Uploads a stored ERP document to the Files API so Claude can read it. */
  readDocument: (id: string) => Promise<{ blocks: NonNullable<Exclude<Block, string>>; note: string } | { error: string }>
  /** Copies an image document to the public media library and returns its URL. */
  publishImage: (id: string) => Promise<{ url: string } | { error: string }>
  /** Whose connector/session this is, and the site origin — get_upload_link
      signs a token against both so the matching upload lands as this
      person's work and points back at this deployment. */
  userId: string
  origin: string
}

/** What the chat shows for a step: a label, and a link to the record touched. */
export interface StepInfo {
  label: string
  href?: string
  ok: boolean
}

export interface ToolOutcome {
  content: Block
  step: StepInfo
  isError?: boolean
}

/* ─── Shapes ───────────────────────────────────────────────── */

const ENTITY = ['property', 'transaction', 'lead', 'contact', 'task', 'note', 'meeting', 'verification'] as const
const LINKABLE = ['lead', 'transaction', 'property', 'verification', 'meeting', 'contact', 'general'] as const

/* Chat-typed base64 is where the corruption risk is: the model has to
   emit every byte as text. Referenced from the TOOLS descriptions
   below, so it has to be declared ahead of them. */
export const MAX_BASE64_BYTES = 64 * 1024

const str = { type: 'string' } as const
const num = { type: 'number' } as const
const bool = { type: 'boolean' } as const
const strArr = { type: 'array', items: { type: 'string' } } as const
const en = (values: readonly string[], description?: string) => ({ type: 'string', enum: [...values], ...(description ? { description } : {}) })

/* Listing columns the assistant may write. PUT /api/properties passes
   the body to the table, so anything outside this list is dropped
   here rather than failing in PostgREST. */
const LISTING_FIELDS = {
  code: { ...str, description: 'Unique listing code, e.g. BLR-DV-07. Required on create.' },
  title: str,
  property_type: en(['land-parcels', 'large-land-parcels', 'commercial', 'residential', 'villas', 'warehouses']),
  status: en(['Draft', 'Live', 'Reserved', 'Sold'], 'Draft keeps it off the public marketplace. Default Draft.'),
  location: { ...str, description: 'Village/area and taluk, e.g. "Budigere, Hoskote"' },
  corridor: { ...str, description: 'Belt or corridor, e.g. "Airport belt", "STRR corridor"' },
  zone: en(['North', 'East', 'South', 'West'], 'Bengaluru zone'),
  price_type: en(['Fixed', 'Negotiable', 'On Request']),
  extent_acres: { ...num, description: 'Land extent in acres (1 acre = 40 guntas = 43,560 sq ft)' },
  price_per_acre_cr: { ...num, description: '₹ crore per acre' },
  price_total_cr: { ...num, description: 'Whole asking price in ₹ crore' },
  price_per_sqft: { ...num, description: '₹ per sq ft' },
  plot_area_sqft: num,
  built_up_sqft: num,
  carpet_sqft: num,
  land_use: str,
  zoning: str,
  conversion: { ...str, description: 'e.g. "Not converted", "Converted (DC order 2019)"' },
  survey_number: str,
  khata: str,
  authority: { ...str, description: 'BBMP, BDA, BIAAPA, BMRDA…' },
  facing: str,
  dimensions: str,
  road_type: { ...str, description: 'Access road, e.g. "40 ft tar road", "STRR (NH-948A)"' },
  use_cases: strArr,
  ownership: str,
  title_clear: bool,
  risk: en(['Low', 'Moderate', 'High']),
  risk_notes: str,
  description: str,
  amenities: str,
  engagement: { ...str, description: 'What Bhumi does on it: e.g. "Sole mandate", "Sourcing", "Development mandate"' },
  plots_total: num,
  plots_available: num,
  plot_size: str,
  rera_number: str,
  unit_mix: str,
  dist_airport_km: num,
  dist_city_km: num,
  water: str,
  soil: str,
  topo: str,
  featured: bool,
} as const

const DEAL_FIELDS = {
  property_id: { ...str, description: 'Listing id; omit for an off-market deal' },
  property_label: { ...str, description: 'What is being sold, e.g. "BLR-DV-07 · 2 acres, Budigere". Required on create.' },
  stage: en(['Enquiry', 'Negotiation', 'Agreement', 'Registration', 'Closed']),
  buyer_name: str,
  buyer_phone: str,
  buyer_email: str,
  seller_name: str,
  seller_phone: str,
  seller_email: str,
  buyer_contact_id: str,
  seller_contact_id: str,
  representing: en(['Buyer', 'Seller', 'Both']),
  deal_value_cr: { ...num, description: '₹ crore' },
  commission_type: en(['Percentage', 'Flat']),
  commission_value: { ...num, description: 'Percent of deal value, or flat ₹ lakh' },
  commission_collected: bool,
  advisor: str,
  notes: str,
} as const

const LEAD_FIELDS = {
  name: str,
  phone: str,
  email: str,
  company: str,
  contact_id: { ...str, description: 'Existing contact to hang the lead on' },
  intent: en(['Buy', 'Sell', 'Lease', 'Rent out', 'Invest', 'Other']),
  kind: en(['Enquiry', 'Site visit', 'Listing request', 'Advisor call', 'Verification review', 'Data room']),
  stage: en(['New', 'Contacted', 'Qualified', 'Visit', 'Negotiation', 'Converted', 'Lost', 'Nurture']),
  priority: en(['Hot', 'Warm', 'Cold']),
  channel: en(['WhatsApp', 'Form', 'Call', 'Landing page', 'Walk-in', 'Referral', 'Broker', 'Portal', 'Social media', 'Email', 'Other']),
  property_type: str,
  budget_min_cr: num,
  budget_max_cr: num,
  size_requirement: { ...str, description: 'e.g. "2–5 acres"' },
  locations: { ...str, description: 'Comma-separated places they want' },
  timeline: str,
  assigned_to: str,
  next_follow_up_at: { ...str, description: 'ISO 8601 date-time (IST offset +05:30)' },
  lost_reason: str,
  notes: str,
  source: str,
} as const

const CONTACT_FIELDS = {
  name: str,
  phone: str,
  alt_phone: str,
  email: str,
  company: str,
  roles: { type: 'array', items: en(['Buyer', 'Seller', 'Landowner', 'Investor', 'Developer', 'Tenant', 'Agent', 'Lawyer', 'Surveyor', 'Other']) },
  city: str,
  address: str,
  notes: str,
  agency: { ...str, description: 'Agent only: their firm' },
  rera_number: { ...str, description: 'Agent only' },
  operating_areas: { ...str, description: 'Agent only: comma-separated areas they cover' },
  specialties: { ...strArr, description: 'Agent only: property types they handle' },
  default_share_pct: { ...num, description: 'Agent only: their usual % of our commission' },
  agent_status: en(['Preferred', 'Active', 'Inactive', 'Do not engage']),
  rating: { ...num, description: '1–5' },
  gstin: str,
  pan: str,
} as const

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false })

export const TOOLS: Tool[] = [
  {
    name: 'search',
    description:
      'Find anything in the ERP by words: people and agents (name, phone, agency, RERA), listings (code, title, place, survey no.), deals (reference, parties), leads, meetings, tasks, notes, documents. Use this first to resolve names to ids and to avoid creating duplicates.',
    input_schema: obj({ query: str }, ['query']),
  },
  {
    name: 'list_records',
    description:
      'List records of one type, newest first, optionally filtered by a word. Types: listings, deals, leads, contacts, agents, tasks, notes, meetings, documents. Use for questions like "open deals", "hot leads", "tasks due this week".',
    input_schema: obj(
      {
        type: en(['listings', 'deals', 'leads', 'contacts', 'agents', 'tasks', 'notes', 'meetings', 'documents']),
        filter: { ...str, description: 'Optional words every returned record must contain' },
        limit: { ...num, description: 'Default 25, max 100' },
      },
      ['type']
    ),
  },
  {
    name: 'get_record',
    description:
      'Everything about one record: its fields, the people and agents linked to it (with commission terms), its documents, and for a lead the listings shown to them; for a contact their leads, deals and commissions.',
    input_schema: obj({ type: en(['listing', 'deal', 'lead', 'contact']), id: str }, ['type', 'id']),
  },
  {
    name: 'dashboard',
    description: 'Today at a glance: pipeline value, follow-ups due, open tasks, upcoming meetings, recent activity.',
    input_schema: obj({}),
  },
  {
    name: 'create_listing',
    description: 'Add a property to Listings. Creates its Drive folder. New listings default to Draft (not on the public site).',
    input_schema: obj(LISTING_FIELDS, ['code', 'title', 'location']),
  },
  {
    name: 'update_listing',
    description: 'Change fields on a listing. Send only what changes.',
    input_schema: obj({ id: str, changes: obj(LISTING_FIELDS) }, ['id', 'changes']),
  },
  {
    name: 'get_upload_link',
    description:
      "Get a one-time link to upload a real file — almost always the right choice over content_base64, which only works for tiny files. Returns upload_url: PUT the raw file bytes to it directly (curl, not this chat) and the listing photo or document is filed automatically. Valid 15 minutes, single use. Use purpose 'listing_photo' with listing_id to set a listing's thumbnail, or 'document' with entity_type/entity_id to file any other document.",
    input_schema: obj(
      {
        purpose: en(['listing_photo', 'document']),
        listing_id: { ...str, description: 'Required when purpose is listing_photo.' },
        entity_type: en(['property', 'transaction', 'lead', 'contact', 'task', 'note', 'meeting', 'verification', 'general'], 'For purpose document.'),
        entity_id: { ...str, description: 'For purpose document.' },
        entity_label: str,
        category: { ...str, description: 'Photos, Brochure, Title deed, RTC, Other... (purpose document only; listing_photo is always filed under Photos).' },
        file_name: str,
      },
      ['purpose']
    ),
  },
  {
    name: 'set_listing_photo',
    description:
      "Make a photo the listing's main photo (thumbnail) on the website and in the app. Prefer get_upload_link for a real photo, then call this with document_id once it's filed. source_url (the server fetches it, https only) also works for an image already reachable at a URL. content_base64 is for a tiny file only (under 64 KB) — typing anything bigger as base64 tends to corrupt it; use get_upload_link instead.",
    input_schema: obj(
      {
        listing_id: str,
        document_id: { ...str, description: 'An image document already in the ERP, e.g. from get_upload_link or attach_document.' },
        source_url: { ...str, description: 'An https:// URL the server fetches directly — use this instead of content_base64 for anything but a tiny image.' },
        content_base64: { ...str, description: `The image itself, base64-encoded. Tiny files only (under ${MAX_BASE64_BYTES / 1024} KB) — use get_upload_link or source_url for a real photo.` },
        file_name: { ...str, description: 'File name for content_base64/source_url, e.g. P009-thumbnail.jpg' },
        mime_type: en(['image/jpeg', 'image/png', 'image/webp']),
      },
      ['listing_id']
    ),
  },
  {
    name: 'upload_document',
    description:
      "Upload a file into the ERP and file it on a record, e.g. a brochure or proposal PDF. Prefer get_upload_link for anything real — content_base64 only works for a tiny file (under 64 KB; typing more as base64 tends to corrupt it), and source_url needs the file already reachable at an https:// URL the server can fetch. Stored in the record's Google Drive folder like any other upload.",
    input_schema: obj(
      {
        file_name: str,
        mime_type: str,
        content_base64: { ...str, description: `The file, base64-encoded (a data: URL prefix is fine). Tiny files only, under ${MAX_BASE64_BYTES / 1024} KB — use get_upload_link for anything bigger.` },
        source_url: { ...str, description: 'An https:// URL the server fetches directly, as an alternative to content_base64.' },
        entity_type: en(['property', 'transaction', 'lead', 'contact', 'task', 'note', 'meeting', 'verification', 'general']),
        entity_id: str,
        entity_label: str,
        category: { ...str, description: 'Photos, Brochure, Title deed, RTC, Other...' },
      },
      ['file_name', 'mime_type']
    ),
  },
  {
    name: 'property_register',
    description:
      "The team's Property Register (P001–P006, owner-stated particulars). 'preview' lists them and whether each is already a listing; 'import' creates Draft listings for the ones not yet listed (all, or just `ids`). Never overwrites.",
    input_schema: obj({ action: en(['preview', 'import']), ids: { ...strArr, description: "Register ids like 'P004'" } }, ['action']),
  },
  {
    name: 'create_lead',
    description: 'Add a lead (a buyer, seller, tenant or investor enquiry). Needs a name and a phone or email, or an existing contact_id. Files the person as a contact automatically.',
    input_schema: obj(LEAD_FIELDS, ['name']),
  },
  {
    name: 'update_lead',
    description: 'Change a lead: stage, priority, requirements, follow-up date, notes… Send only what changes.',
    input_schema: obj({ id: str, changes: obj(LEAD_FIELDS) }, ['id', 'changes']),
  },
  {
    name: 'shortlist_listing',
    description: 'Record that a listing was shortlisted for, shared with, or shown to a lead, or update how it went (status and feedback).',
    input_schema: obj(
      {
        lead_id: str,
        property_id: str,
        status: en(['Shortlisted', 'Shared', 'Visit planned', 'Visited', 'Interested', 'Not interested', 'Offer made']),
        feedback: str,
      },
      ['lead_id', 'property_id']
    ),
  },
  {
    name: 'convert_lead',
    description:
      'Turn a lead into a deal once a counterpart is found. Optionally on a listing, and with the other side as a lead or contact. Agents on the lead carry over.',
    input_schema: obj(
      {
        lead_id: str,
        property_id: str,
        property_label: str,
        counterpart_lead_id: str,
        counterpart_contact_id: str,
        representing: en(['Buyer', 'Seller', 'Both']),
        deal_value_cr: num,
        advisor: str,
      },
      ['lead_id']
    ),
  },
  {
    name: 'find_matches',
    description: 'Best-fitting listings and counterpart leads for a lead, or best-fitting buyers for a listing, with reasons.',
    input_schema: obj({ lead_id: str, property_id: str }),
  },
  {
    name: 'create_deal',
    description: 'Open a deal (transaction) directly. Needs property_label and a buyer or seller name.',
    input_schema: obj(DEAL_FIELDS, ['property_label']),
  },
  {
    name: 'update_deal',
    description:
      'Change a deal: stage (Closed marks it won and makes agent payouts Due), value, commission, parties, notes. Use mark_lost with lost_reason to lose it, reopen to reopen.',
    input_schema: obj(
      { id: str, changes: obj({ ...DEAL_FIELDS, mark_lost: bool, lost_reason: str, reopen: bool }) },
      ['id', 'changes']
    ),
  },
  {
    name: 'deal_room',
    description:
      'A deal\u2019s room: every offer and counter, the milestones to registration (token, diligence, agreement, TDS 194-IA, stamp duty, registration, khata, invoiced, collected, agents paid), and its money: gross commission, each agent\u2019s share with TDS 194H, expenses, invoices, received, outstanding, and net to Bhumi. Read-only.',
    input_schema: obj({ transaction_id: str }, ['transaction_id']),
  },
  {
    name: 'log_offer',
    description: 'Record an offer, counter, acceptance, rejection or withdrawal on a deal, by the buyer or the seller, with the amount in crore and any terms.',
    input_schema: obj({ transaction_id: str, party: en(['Buyer', 'Seller']), kind: en(['Offer', 'Counter', 'Accepted', 'Rejected', 'Withdrawn']), amount_cr: num, terms: str, valid_until: { ...str, description: 'YYYY-MM-DD' } }, ['transaction_id', 'party', 'kind']),
  },
  {
    name: 'update_milestone',
    description: 'Mark a deal-room milestone Done, Pending or Skipped, or set its due date or note. Keys: token, diligence, agreement, tds_194ia, stamp, registration, khata, invoiced, collected, agents_paid. Call deal_room first so the milestones exist.',
    input_schema: obj({ transaction_id: str, key: str, status: en(['Pending', 'Done', 'Skipped']), due_on: { ...str, description: 'YYYY-MM-DD' }, note: str }, ['transaction_id', 'key']),
  },
  {
    name: 'add_expense',
    description: 'Record money spent on a deal or a listing (site visit, travel, legal, survey, marketing, documentation, government fees, hospitality), for its profit and loss.',
    input_schema: obj({ transaction_id: str, property_id: str, category: en(['Site visit', 'Travel', 'Legal', 'Survey', 'Marketing', 'Documentation', 'Government fees', 'Hospitality', 'Other']), amount_inr: num, spent_on: str, vendor: str, note: str }, ['category', 'amount_inr']),
  },
  {
    name: 'invoices',
    description:
      'Commission invoices with GST and receivables. action list (optionally for a deal), receivables (what is outstanding, oldest first), create (a Draft; amount defaults to what the deal has not invoiced yet), issue, cancel, or payment (money received, with any TDS the payer deducted). Issuing and recording money change the books: do them only when the person asks.',
    input_schema: obj(
      {
        action: en(['list', 'receivables', 'create', 'issue', 'cancel', 'payment']),
        id: { ...str, description: 'invoice id, for issue, cancel, payment' },
        transaction_id: str,
        bill_to_name: str,
        bill_to_gstin: str,
        bill_to_address: str,
        place_of_supply: { ...str, description: 'State; Karnataka gives CGST+SGST, others IGST' },
        taxable_inr: num,
        description: str,
        due_date: str,
        amount_inr: num,
        tds_inr: num,
        received_on: str,
        mode: str,
        reference: str,
      },
      ['action']
    ),
  },
  {
    name: 'approvals',
    description: 'Things that need a second person\u2019s yes (discount, commission split, expense, going live). action list (pending by default), request, or decide (Approved/Rejected; never by the person who asked; only when the person deciding says so).',
    input_schema: obj({ action: en(['list', 'request', 'decide']), id: str, kind: en(['Discount', 'Commission', 'Expense', 'Go live', 'Other']), summary: str, entity_type: str, entity_id: str, entity_label: str, amount_inr: num, decision: en(['Approved', 'Rejected']), note: str, status: str }, ['action']),
  },
  {
    name: 'listing_dossier',
    description: 'One listing\u2019s truth: survey numbers (with RTC vs sale extent checks), the title chain (with gaps and years covered), mandate and expiry, legal opinions, price history, a 0\u2013100 quality score with what is missing, and a red/amber/green risk with reasons. action get, or add a fact: kind survey (survey_no, hissa, village, khata_type A/B/E, khata_no, rtc_extent_guntas, sale_extent_guntas, owner_name), chain (from_party, to_party, deed_type, deed_date, doc_ref), mandate (type Exclusive/Open, owner, start, expires, commission), opinion (lawyer, status Requested/Received/Cleared/Adverse, requested_on, received_on, fee_inr, summary), price (price_cr, note).',
    input_schema: obj({ action: en(['get', 'add']), property_id: str, kind: en(['survey', 'chain', 'mandate', 'opinion', 'price']), fields: { type: 'object', additionalProperties: true } }, ['action', 'property_id']),
  },
  {
    name: 'insights',
    description: 'Read-only intelligence from the ERP\u2019s own data. kind: brief (what needs action today; person optional), lead_scores (open leads ranked 0\u2013100 with reasons), market (comps by locality and quarterly trend; locality optional), pricing (a listing\u2019s ask vs comps with a recommended ask and negotiation range; property_id), lost (why leads and deals are lost, who to re-engage), owner_report (what to tell the landowner, no buyer names; property_id, days), pitch (facts for a mandate pitch; property_id), listing_text (copy for the free portal postings; property_id), leaderboard (advisors vs targets; period YYYY-MM), associates (associate leaderboard). Draft any message from the returned facts only, and show it for approval; never send it.',
    input_schema: obj({ kind: en(['brief', 'lead_scores', 'market', 'pricing', 'lost', 'owner_report', 'pitch', 'listing_text', 'leaderboard', 'associates']), property_id: str, locality: str, person: str, period: str, days: num, limit: num }, ['kind']),
  },
  {
    name: 'workbench',
    description: 'Lists and edits the team\u2019s working records. resource: comps (comparable sales: locality, price_cr, extent_guntas, registered_on, source), map (GeoJSON shapes: kind parcel/zone/corridor/infra/competitor, name, geojson, property_id), tracker (approvals, project milestones, outdoor bookings, compliance renewals: kind approval/project/outdoor/compliance, title, authority, status Open/In progress/Blocked/Done, started_on, due_on), kyc (contact_id, doc_type, number \u2014 kept masked, verified), targets (person, period YYYY-MM, metric deals_closed/leads_added/site_visits/commission_lakh, target; remove = target null). action list (filters optional), add, change (id), remove (id, only when asked).',
    input_schema: obj({ resource: en(['comps', 'map', 'tracker', 'kyc', 'targets']), action: en(['list', 'add', 'change', 'remove']), id: str, filters: { type: 'object', additionalProperties: { type: 'string' } }, fields: { type: 'object', additionalProperties: true } }, ['resource', 'action']),
  },
  {
    name: 'dev_calc',
    description: 'Screening calculators for land deals. model jv: land_cost_cr, saleable_sqft, sale_rate_per_sqft, build_cost_per_sqft, owner_area_share_pct or owner_revenue_share_pct, other_cost_pct; returns margins and a sale-rate sensitivity. model feasibility: plot_sqft, far, efficiency_pct, sale_rate_per_sqft, build_cost_per_sqft, other_cost_pct, developer_margin_pct; returns saleable area and residual land value. Rough screening only.',
    input_schema: obj({ model: en(['jv', 'feasibility']), inputs: { type: 'object', additionalProperties: { type: 'number' } } }, ['model', 'inputs']),
  },
  {
    name: 'associate_registrations',
    description: 'Clients that Bhumi Associates registered (protected 90 days, first to register wins). action list; settle (id, status Converted/Rejected/Expired/Active); compliance (contact_id, rera_number, rera_valid_till, kyc_status Pending/Collected/Verified).',
    input_schema: obj({ action: en(['list', 'settle', 'compliance']), id: str, status: str, contact_id: str, rera_number: str, rera_valid_till: str, kyc_status: str }, ['action']),
  },
  {
    name: 'check_in',
    description: 'Record a field check-in with the person\u2019s position (lat, lng), optionally against a listing so the distance to the site is checked. Use only when the person gives their location.',
    input_schema: obj({ lat: num, lng: num, property_id: str, label: str }, ['lat', 'lng']),
  },
  {
    name: 'finance_rates',
    description: 'The statutory rates in force (GST, TDS 194H and 194-IA, stamp duty, cess, surcharge, registration). action get, or set to change them: only when the person asks, with the exact new values. Keys: gst_pct, tds_194h_pct, tds_194ia_pct, tds_194ia_threshold_cr, stamp_duty_pct, stamp_cess_pct_of_duty, stamp_surcharge_urban_pct_of_duty, stamp_surcharge_rural_pct_of_duty, registration_pct. A null value restores the default.',
    input_schema: obj({ action: en(['get', 'set']), changes: { type: 'object', additionalProperties: { type: ['number', 'null'] } } }, ['action']),
  },
  {
    name: 'stamp_duty',
    description: 'Karnataka stamp duty, cess, surcharge and registration fee on a sale, plus the buyer\u2019s TDS under s.194-IA, from the sale price (and guidance value) in crore. Rates are defaults the firm\u2019s CA should confirm; say so when quoting.',
    input_schema: obj({ consideration_cr: num, guidance_cr: num, area: en(['urban', 'rural']) }, ['consideration_cr']),
  },
  {
    name: 'create_contact',
    description:
      "Save a person to Contacts: a client, landowner, lawyer or surveyor. For an outside agent/broker, include role 'Agent' and their agency, areas and usual share. Refuses a duplicate phone or email and names who has it.",
    input_schema: obj(CONTACT_FIELDS, ['name']),
  },
  {
    name: 'update_contact',
    description: 'Change a contact or agent profile. Send only what changes.',
    input_schema: obj({ id: str, changes: obj(CONTACT_FIELDS) }, ['id', 'changes']),
  },
  {
    name: 'link_person',
    description:
      "Put a contact or agent on a record (listing, deal, lead, task, note, meeting, verification) with their role. For an agent, also record what they get: share_type and share_value (percent, or ₹ lakh for Flat). Agent roles: Listing agent, Buyer's agent, Seller's agent, Co-broker, Referral, Mandate holder. Other roles: Buyer, Seller, Landowner, Lawyer, Surveyor, Investor, Developer, Other.",
    input_schema: obj(
      {
        contact_id: str,
        entity_type: en(ENTITY),
        entity_id: str,
        entity_label: { ...str, description: 'Human label for the record, e.g. the listing code and title' },
        role: str,
        share_type: en(['Percent of our commission', 'Percent of deal value', 'Flat', 'Paid by their client']),
        share_value: num,
        notes: str,
      },
      ['contact_id', 'entity_type', 'entity_id', 'role']
    ),
  },
  {
    name: 'update_involvement',
    description: "Change an agent's terms or payout on a record (the link id from get_record): payout status, amount paid in ₹ lakh, payment reference.",
    input_schema: obj(
      {
        link_id: str,
        role: str,
        share_type: en(['Percent of our commission', 'Percent of deal value', 'Flat', 'Paid by their client']),
        share_value: num,
        payout_status: en(['Not due', 'Due', 'Invoiced', 'Paid', 'Waived']),
        payout_amount_lakh: num,
        payout_ref: str,
        notes: str,
      },
      ['link_id']
    ),
  },
  {
    name: 'suggest_agents',
    description: 'Agents who work the area and property type of a listing or lead, best first.',
    input_schema: obj({ entity_type: en(['property', 'lead', 'transaction']), entity_id: str }, ['entity_type', 'entity_id']),
  },
  {
    name: 'create_task',
    description: 'Add a follow-up task, optionally about a record and with a due time and assignee (Chethan, Sanjog or Ranjith).',
    input_schema: obj(
      {
        title: str,
        due_at: { ...str, description: 'ISO 8601 with +05:30' },
        priority: en(['Low', 'Normal', 'High']),
        assignee: str,
        entity_type: en(LINKABLE),
        entity_id: str,
        entity_label: str,
      },
      ['title']
    ),
  },
  {
    name: 'update_task',
    description: 'Mark a task done or open again, or change its title, due time, priority or assignee.',
    input_schema: obj({ id: str, status: en(['Open', 'Done']), title: str, due_at: str, priority: en(['Low', 'Normal', 'High']), assignee: str }, ['id']),
  },
  {
    name: 'wa_list_chats',
    description:
      'WhatsApp and Instagram: the business chats on the connected WhatsApp Business number, plus Instagram DMs and comments (channel instagram), newest first, with how many messages each has and when the last one came. Personal chats are never here. Optionally filter by a word in the chat name.',
    input_schema: obj({ filter: { ...str, description: 'Optional words in the chat name' }, limit: { ...num, description: 'Default 25' } }),
  },
  {
    name: 'wa_read_chat',
    description:
      'WhatsApp: read one business chat, oldest to newest (the latest 200 messages), with what was filed from each. A media item "doc:<id>" can be opened with read_document. Use the chat id from wa_list_chats or wa_search.',
    input_schema: obj({ chat_id: str }, ['chat_id']),
  },
  {
    name: 'wa_search',
    description: 'WhatsApp: find messages containing all of these words across business chats, newest first. Returns the chat id and name for each.',
    input_schema: obj({ query: str }, ['query']),
  },
  {
    name: 'wa_send_message',
    description:
      'WhatsApp: send a text reply from the business number to one chat. Only when the person has explicitly asked for this exact message to be sent: show them the text first and set confirmed true only after they say send. WhatsApp allows it only within 24 hours of the other person\u2019s last message.',
    input_schema: obj({ chat_id: str, text: str, confirmed: bool }, ['chat_id', 'text', 'confirmed']),
  },
  {
    name: 'ig_list_posts',
    description: 'Instagram: the connected account and its posts in the ERP (drafts, scheduled, published, failed), newest first.',
    input_schema: obj({}),
  },
  {
    name: 'ig_create_post',
    description:
      'Instagram: draft a post. Photos must be public https JPEG links (a listing\u2019s img_url works; for a document, set_listing_photo first or use its public link). One photo = a photo post, 2–10 = a carousel, a video_url (MP4) = a reel. Write a caption that fits the brand: facts from the listing, no phone numbers of owners, no claims the documents don\u2019t support. A draft is never public until approved.',
    input_schema: obj(
      {
        image_urls: strArr,
        document_ids: { ...strArr, description: 'Photos already in the ERP\u2019s Documents (JPEG, PNG or WebP), by document id: made public for Instagram' },
        video_url: str,
        caption: str,
        property_id: { ...str, description: 'The listing this is about' },
        scheduled_at: { ...str, description: 'ISO time to publish once approved' },
      },
      ['caption']
    ),
  },
  {
    name: 'ig_update_post',
    description: 'Instagram: change a draft or scheduled post (caption, photos, video, time). Published posts can only be changed in Instagram.',
    input_schema: obj({ id: str, image_urls: strArr, video_url: str, caption: str, scheduled_at: str }, ['id']),
  },
  {
    name: 'ig_insights',
    description: 'Instagram: the account\u2019s profile counts (followers, posts) and its latest posts on Instagram with likes, comments and links.',
    input_schema: obj({ limit: { ...num, description: 'Posts to return, default 12' } }),
  },
  {
    name: 'ig_reply',
    description:
      'Instagram: reply to a DM or a comment. Take message_id from wa_read_chat on an Instagram chat. Only when the person has asked for this exact reply: show the text and set confirmed true only after they say send. DMs can be answered within 24 hours of their last message.',
    input_schema: obj({ message_id: str, text: str, confirmed: bool }, ['message_id', 'text', 'confirmed']),
  },
  {
    name: 'ig_approve_post',
    description:
      'Instagram: approve a draft. If it has a future scheduled_at it is scheduled; otherwise it is published now. Only when the person has explicitly asked to publish or schedule this post: set confirmed true only then.',
    input_schema: obj({ id: str, confirmed: bool }, ['id', 'confirmed']),
  },
  {
    name: 'capture_next_batch',
    description:
      'WhatsApp capture: take the next batch of captured business WhatsApp messages waiting to be filed (oldest first, grouped by chat, with the last few filed messages for context and anything the ERP parser already recognised). Personal chats never appear here. A message whose media is "doc:<id>" has its photo, PDF or voice note in Documents: open it with read_document(<id>) and file it to the right record with attach_document. File what each message says with the normal tools (search first to avoid duplicates; create or update contacts, listings, leads, deals, tasks, meetings, notes), then call capture_finish_batch with the batch_id. Returns batch_id null when nothing is waiting.',
    input_schema: obj({ limit: { ...num, description: 'Messages to take, default 40, max 80' } }),
  },
  {
    name: 'capture_finish_batch',
    description:
      'WhatsApp capture: report what you did with each message of a batch from capture_next_batch. Every message id should appear once: outcome filed (with the records you created or updated) or skipped (greetings, chit-chat, nothing to file). Messages you leave out go back to the queue once.',
    input_schema: obj(
      {
        batch_id: str,
        summary: { ...str, description: 'One or two lines: what this batch contained and what you filed' },
        items: {
          type: 'array',
          items: obj(
            {
              message_ids: strArr,
              outcome: en(['filed', 'skipped']),
              note: { ...str, description: 'Short: what was filed, or why skipped' },
              records: { type: 'array', items: obj({ type: en(['listing', 'deal', 'lead', 'contact', 'agent', 'task', 'meeting', 'note', 'prospect', 'document']), id: str, label: str }, ['type', 'id']) },
            },
            ['message_ids', 'outcome']
          ),
        },
      },
      ['batch_id', 'items']
    ),
  },
  {
    name: 'add_note',
    description: 'Write down what was said or decided, optionally on a record.',
    input_schema: obj({ body: str, entity_type: en(LINKABLE), entity_id: str, entity_label: str }, ['body']),
  },
  {
    name: 'schedule_meeting',
    description:
      'Book a meeting, site visit, call or video call, optionally about a record. Goes on the shared Google Calendar when connected (video calls get a Meet link). Use status Completed with an outcome to log one that already happened.',
    input_schema: obj(
      {
        title: str,
        kind: en(['In person', 'Site visit', 'Call', 'Video call', 'Discussion']),
        scheduled_at: { ...str, description: 'ISO 8601 with +05:30' },
        duration_min: num,
        location: str,
        attendees: { ...str, description: 'Names, comma-separated' },
        agenda: str,
        status: en(['Scheduled', 'Completed']),
        outcome: str,
        entity_type: en(['property', 'transaction', 'task', 'lead', 'verification', 'contact', 'general']),
        entity_id: str,
        entity_label: str,
      },
      ['title', 'scheduled_at']
    ),
  },
  {
    name: 'read_document',
    description: 'Open a stored document (an uploaded file in this chat, or any ERP document id) to read it: PDFs, scans and photos, e.g. to pull particulars from a title deed, RTC or brochure.',
    input_schema: obj({ document_id: str }, ['document_id']),
  },
  {
    name: 'attach_document',
    description:
      'File a document on a record (listing, deal, lead, contact, task, note, meeting, verification): moves it into that record (and its Drive folder) with a category such as Title deed, EC, RTC, Khata, Survey sketch, Conversion order, Sale agreement, Sale deed, KYC, Photos, Brochure, Other.',
    input_schema: obj(
      {
        document_id: str,
        entity_type: en(['property', 'transaction', 'lead', 'contact', 'task', 'note', 'meeting', 'verification']),
        entity_id: str,
        entity_label: str,
        category: str,
        name: { ...str, description: 'Optional new file name' },
      },
      ['document_id', 'entity_type', 'entity_id']
    ),
  },
  {
    name: 'delete_record',
    description:
      'Permanently delete a listing, deal, lead, contact, task, note, meeting, document, or a person-link. Only when the user has explicitly asked to delete this specific record in their latest message. Set confirmed true only then.',
    input_schema: obj(
      {
        type: en(['listing', 'deal', 'lead', 'contact', 'task', 'note', 'meeting', 'document', 'link']),
        id: str,
        confirmed: bool,
      },
      ['type', 'id', 'confirmed']
    ),
  },
].map((t) => ({ ...t, eager_input_streaming: true }) as Tool)

/* ─── Validation ─────────────────────────────────────────────
   Tool inputs stream eagerly, and a tolerant parser can hand back a
   truncated object rather than failing. Every input is checked
   against its schema before anything runs. */

type Schema = { type?: string; enum?: string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema }

function check(schema: Schema, v: unknown, path: string): string | null {
  if (v === undefined || v === null) return null
  switch (schema.type) {
    case 'string':
      if (typeof v !== 'string') return `${path} must be a string`
      if (schema.enum && !schema.enum.includes(v)) return `${path} must be one of: ${schema.enum.join(', ')}`
      return null
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? null : `${path} must be a number`
    case 'boolean':
      return typeof v === 'boolean' ? null : `${path} must be true or false`
    case 'array':
      if (!Array.isArray(v)) return `${path} must be an array`
      for (let i = 0; i < v.length; i++) {
        const e = check(schema.items ?? {}, v[i], `${path}[${i}]`)
        if (e) return e
      }
      return null
    case 'object': {
      if (typeof v !== 'object' || Array.isArray(v)) return `${path || 'input'} must be an object`
      const o = v as Record<string, unknown>
      for (const r of schema.required ?? []) if (o[r] === undefined || o[r] === '') return `${path ? path + '.' : ''}${r} is required`
      for (const [k, val] of Object.entries(o)) {
        const sub = schema.properties?.[k]
        if (!sub) return `${path ? path + '.' : ''}${k} is not a known field`
        const e = check(sub, val, path ? `${path}.${k}` : k)
        if (e) return e
      }
      return null
    }
  }
  return null
}

export function validateInput(name: string, input: unknown): string | null {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) return `Unknown tool ${name}`
  return check(tool.input_schema as Schema, input, '')
}

/* ─── Helpers ──────────────────────────────────────────────── */

const HREF: Record<string, (id: string) => string> = {
  property: (id) => `/admin/properties/${id}`,
  listing: (id) => `/admin/properties/${id}`,
  transaction: (id) => `/admin/deals/${id}`,
  deal: (id) => `/admin/deals/${id}`,
  lead: (id) => `/admin/deals/leads/${id}`,
  contact: (id) => `/admin/deals/contacts/${id}`,
  meeting: (id) => `/admin/meetings/${id}`,
}
export const hrefFor = (type: string | null | undefined, id: string | null | undefined) => (type && id && HREF[type] ? HREF[type](id) : undefined)

/** Drops empty values and bulky columns so results stay small. */
function slim<T extends Record<string, unknown>>(row: T, drop: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (drop.includes(k)) continue
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue
    if (['created_by', 'updated_by', 'updated_at', 'phone_norm', 'img_url', 'payload', 'meetings', 'documents'].includes(k)) continue
    out[k] = v
  }
  return out
}

const LIST_DROP: Record<string, string[]> = {
  listings: ['description', 'amenities', 'risk_notes', 'use_cases', 'soil', 'water', 'topo', 'conn_score', 'featured', 'dist_city_km', 'ownership'],
  deals: ['notes'],
  leads: ['notes'],
  contacts: ['notes', 'address'],
  agents: ['notes', 'address'],
}

const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]))

function json(v: unknown): string {
  const s = JSON.stringify(v)
  return s.length > 60_000 ? s.slice(0, 60_000) + '…(truncated; narrow the request)' : s
}

const fail = (label: string, error: unknown): ToolOutcome => ({
  content: `Error: ${typeof error === 'string' ? error : JSON.stringify(error)}`,
  step: { label, ok: false },
  isError: true,
})

function errorOf(r: { status: number; json: Record<string, unknown> }): string | null {
  if (r.status >= 400) return String(r.json.error ?? `HTTP ${r.status}`)
  if (r.json.persisted === false) return 'The database is not attached, so nothing was saved.'
  return null
}

const LIST_PATH: Record<string, string> = {
  listings: '/api/properties?admin=1',
  deals: '/api/transactions',
  leads: '/api/leads',
  contacts: '/api/contacts',
  agents: '/api/agents',
  tasks: '/api/tasks',
  notes: '/api/notes',
  meetings: '/api/meetings',
  documents: '/api/documents',
}

async function findIn(ctx: ToolContext, list: string, id: string): Promise<Record<string, unknown> | null> {
  const r = await ctx.call('GET', LIST_PATH[list])
  const rows = (r.json.data as Record<string, unknown>[] | undefined) ?? []
  return rows.find((x) => x.id === id) ?? null
}

async function peopleAndDocs(ctx: ToolContext, entity: string, id: string) {
  const [links, docs] = await Promise.all([
    ctx.call('GET', `/api/contact-links?entity_type=${entity}&entity_id=${id}`),
    ctx.call('GET', `/api/documents?entity_type=${entity}&entity_id=${id}`),
  ])
  return {
    people: ((links.json.data as Record<string, unknown>[]) ?? []).map((l) => slim(l, ['entity_type', 'entity_id', 'entity_label', 'created_at'])),
    documents: ((docs.json.data as Record<string, unknown>[]) ?? []).map((d) => pick(d, ['id', 'name', 'category', 'storage', 'created_at'])),
  }
}

/* ─── Execution ────────────────────────────────────────────── */

/* This cap is far below MAX_INLINE_BYTES on purpose — it only covers
   content_base64. source_url and a direct upload-link PUT never pass
   through the model's output, so they keep the larger cap. */
const MAX_INLINE_BYTES = 3 * 1024 * 1024
export const MAX_UPLOAD_LINK_BYTES = 10 * 1024 * 1024
const SOURCE_FETCH_TIMEOUT_MS = 15_000

/** IPv4 private, loopback, link-local (incl. the cloud metadata IP
    169.254.169.254), CGNAT, benchmark and IETF-reserved ranges. */
function isBlockedV4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = parts
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  )
}

function isBlockedIp(ip: string): boolean {
  if (!ip.includes(':')) return isBlockedV4(ip)
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (lower === '::' || lower === '::1') return true
  if (/^(fe[89ab]|fc|fd|ff)/.test(lower)) return true
  // IPv4-mapped, in either the dotted (::ffff:1.2.3.4) or hex (::ffff:7f00:1) form.
  const mapped = /^::ffff:(.+)$/.exec(lower)?.[1]
  if (mapped) {
    if (mapped.includes('.')) return isBlockedV4(mapped)
    const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped)
    if (!m) return true
    const hi = parseInt(m[1], 16)
    const lo = parseInt(m[2], 16)
    return isBlockedV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  return false
}

/** Fetches a chat-given URL server-side so the model never has to type
    bytes. Hardened against SSRF: https only, no redirects, and the
    address is checked inside the connection's own DNS lookup, so the
    name cannot resolve to a public IP for the check and an internal one
    for the request (DNS rebinding). A byte cap is enforced while
    streaming (a lying Content-Length does not help it through), and
    there is a timeout. */
async function fetchSourceUrl(url: string, maxBytes: number): Promise<{ bytes: Buffer; mime: string } | { error: string }> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { error: 'source_url is not a valid URL.' }
  }
  if (parsed.protocol !== 'https:') return { error: 'source_url must be https://.' }
  const https = await import('node:https')
  const dns = await import('node:dns')
  const BLOCKED = 'That host resolves to a private or internal address and cannot be fetched.'

  return new Promise((resolve) => {
    let settled = false
    const done = (r: { bytes: Buffer; mime: string } | { error: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    const req = https.get(
      parsed,
      {
        lookup: (host, opts, cb) => {
          dns.lookup(host, { all: true }, (err, addrs) => {
            if (err) return cb(err, '', 4)
            if (!addrs.length || addrs.some((a) => isBlockedIp(a.address))) return cb(new Error(BLOCKED), '', 4)
            if ((opts as { all?: boolean }).all) return (cb as unknown as (e: null, a: typeof addrs) => void)(null, addrs)
            cb(null, addrs[0].address, addrs[0].family)
          })
        },
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400) {
          res.resume()
          return done({ error: 'That URL redirects; pass the final https:// address directly.' })
        }
        if (status < 200 || status >= 300) {
          res.resume()
          return done({ error: `Fetching source_url failed (HTTP ${status}).` })
        }
        const len = Number(res.headers['content-length'] ?? 0)
        if (len > maxBytes) {
          res.destroy()
          return done({ error: `That file is ${(len / 1048576).toFixed(1)} MB, over the ${(maxBytes / 1048576).toFixed(0)} MB limit.` })
        }
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total > maxBytes) {
            res.destroy()
            return done({ error: `That file is over the ${(maxBytes / 1048576).toFixed(0)} MB limit.` })
          }
          chunks.push(chunk)
        })
        res.on('end', () => done({ bytes: Buffer.concat(chunks), mime: String(res.headers['content-type'] ?? '') }))
        res.on('error', (e) => done({ error: e.message }))
      },
    )
    req.on('error', (e) => done({ error: e.message === BLOCKED ? BLOCKED : `Could not fetch source_url: ${e.message}` }))
    const timer = setTimeout(() => {
      req.destroy()
      done({ error: 'Fetching source_url timed out.' })
    }, SOURCE_FETCH_TIMEOUT_MS)
  })
}

/** Uploads a file through the ERP's own two-step document upload
    (start, PUT the bytes, record), so it lands in the record's Drive
    folder or the documents bucket exactly like an upload from the
    app, with the same activity trail. The bytes come from whichever
    of bytes/base64/source_url was given; maxBytes defaults to the
    chat-sized cap and is raised by callers with their own bytes
    already in hand (the upload-link route). Returns the new row. */
export async function uploadInline(
  ctx: Pick<ToolContext, 'call'>,
  f: {
    name: string
    mime: string
    bytes?: Buffer
    base64?: string
    source_url?: string
    entity_type?: string
    entity_id?: string
    entity_label?: string
    category?: string
    maxBytes?: number
  }
): Promise<{ doc: Record<string, unknown> } | { error: string }> {
  const maxBytes = f.maxBytes ?? MAX_INLINE_BYTES
  let bytes: Buffer
  let mime = f.mime
  if (f.bytes) {
    bytes = f.bytes
  } else if (f.source_url) {
    const got = await fetchSourceUrl(f.source_url, maxBytes)
    if ('error' in got) return got
    bytes = got.bytes
    if (!mime && got.mime) mime = got.mime
  } else if (f.base64) {
    if (f.base64.length > MAX_BASE64_BYTES * 2) return { error: `content_base64 is capped at ${MAX_BASE64_BYTES / 1024} KB; use get_upload_link for anything bigger.` }
    bytes = Buffer.from(f.base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, ''), 'base64')
    if (bytes.length > MAX_BASE64_BYTES) return { error: `The file is ${(bytes.length / 1024).toFixed(0)} KB; content_base64 is capped at ${MAX_BASE64_BYTES / 1024} KB — use get_upload_link for anything bigger.` }
  } else {
    return { error: 'Send bytes, base64 or source_url.' }
  }
  if (!bytes.length) return { error: 'The file was empty or not valid.' }
  if (bytes.length > maxBytes) return { error: `The file is ${(bytes.length / 1048576).toFixed(1)} MB, over the ${(maxBytes / 1048576).toFixed(0)} MB limit.` }
  const meta = {
    entity_type: f.entity_type || 'general',
    entity_id: f.entity_id || undefined,
    entity_label: f.entity_label || (f.entity_type ? '' : 'Assistant upload'),
    category: f.category || 'Other',
    name: f.name,
    mime,
    bytes: bytes.length,
  }
  const start = await ctx.call('POST', '/api/documents', { action: 'start', ...meta })
  const startErr = errorOf(start)
  if (startErr) return { error: startErr }
  const up = start.json.upload as { url: string; method: string; headers: Record<string, string> } | undefined
  if (!up?.url) return { error: 'The ERP did not return an upload address.' }
  const put = await fetch(up.url, { method: up.method || 'PUT', headers: up.headers, body: new Uint8Array(bytes) })
  if (!put.ok) return { error: `Storing the file failed (HTTP ${put.status}).` }
  const record: Record<string, unknown> = { action: 'record', ...meta }
  if (start.json.storage === 'drive') {
    const file = (await put.json().catch(() => ({}))) as { id?: string }
    if (!file.id) return { error: 'Google Drive did not confirm the upload.' }
    Object.assign(record, { storage: 'drive', drive_file_id: file.id })
  } else {
    Object.assign(record, { storage: 'supabase', path: start.json.path })
  }
  const saved = await ctx.call('POST', '/api/documents', record)
  const savedErr = errorOf(saved)
  if (savedErr) return { error: savedErr }
  return { doc: (saved.json.data as Record<string, unknown>) ?? {} }
}

/** The tools this person may use: WhatsApp and Instagram ones are Sanjog's alone (lib/social.ts). */
export function toolsFor(user: { email?: string | null }): typeof TOOLS {
  return canUseSocial(user) ? TOOLS : TOOLS.filter((t) => !isSocialTool(t.name))
}

export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const i = input
  const id = String(i.id ?? '')
  switch (name) {
    case 'search': {
      const r = await ctx.call('GET', `/api/search?q=${encodeURIComponent(String(i.query))}`)
      const hits = (r.json.data as Record<string, unknown>[]) ?? []
      return { content: json({ results: hits }), step: { label: `Searched “${i.query}” · ${hits.length} found`, ok: true } }
    }

    case 'list_records': {
      const type = String(i.type)
      const r = await ctx.call('GET', LIST_PATH[type])
      if (r.status >= 400) return fail(`Couldn’t list ${type}`, r.json.error)
      if (r.json.source === 'fallback') {
        return {
          content: json({ records: [], note: 'No live records: the database is not attached or has none, so the ERP is showing built-in sample data.' }),
          step: { label: `No ${type} in the database`, ok: true },
        }
      }
      let rows = (r.json.data as Record<string, unknown>[]) ?? []
      const words = String(i.filter ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      if (words.length) rows = rows.filter((x) => words.every((w) => JSON.stringify(x).toLowerCase().includes(w)))
      const limit = Math.min(100, Math.max(1, Number(i.limit) || 25))
      return {
        content: json({ total: rows.length, records: rows.slice(0, limit).map((x) => slim(x, LIST_DROP[type] ?? [])) }),
        step: { label: `Listed ${type}${words.length ? ` matching “${i.filter}”` : ''} · ${rows.length}`, ok: true },
      }
    }

    case 'get_record': {
      const type = String(i.type)
      let record: Record<string, unknown> | null = null
      const extra: Record<string, unknown> = {}
      if (type === 'listing') {
        record = await findIn(ctx, 'listings', id)
        if (record) Object.assign(extra, await peopleAndDocs(ctx, 'property', id))
        const shown = await ctx.call('GET', `/api/lead-listings?property_id=${id}`)
        extra.shown_to = shown.json.data ?? []
      } else if (type === 'deal') {
        record = await findIn(ctx, 'deals', id)
        if (record) Object.assign(extra, await peopleAndDocs(ctx, 'transaction', id))
      } else if (type === 'lead') {
        const r = await ctx.call('GET', `/api/leads/${id}`)
        record = (r.json.data as Record<string, unknown>) ?? (r.status < 400 ? r.json : null)
        if (record) {
          Object.assign(extra, await peopleAndDocs(ctx, 'lead', id))
          const shown = await ctx.call('GET', `/api/lead-listings?lead_id=${id}`)
          extra.listings_shown = shown.json.data ?? []
        }
      } else if (type === 'contact') {
        const r = await ctx.call('GET', `/api/contacts/${id}`)
        if (r.status < 400) {
          record = r.json
          const docs = await ctx.call('GET', `/api/documents?entity_type=contact&entity_id=${id}`)
          extra.documents = ((docs.json.data as Record<string, unknown>[]) ?? []).map((d) => pick(d, ['id', 'name', 'category']))
        }
      }
      if (!record) return fail(`No ${type} ${id}`, `No ${type} with id ${id}. Search for it first.`)
      const title = String(record.title ?? record.reference ?? record.name ?? (record.contact as Record<string, unknown> | undefined)?.name ?? type)
      return {
        content: json({ [type]: slim(record), ...extra }),
        step: { label: `Opened ${title}`, href: hrefFor(type, id), ok: true },
      }
    }

    case 'dashboard': {
      const r = await ctx.call('GET', '/api/dashboard')
      return { content: json(r.json), step: { label: 'Read the dashboard', href: '/admin/dashboard', ok: r.status < 400 } }
    }

    case 'create_listing': {
      const body = { status: 'Draft', zone: 'North', extent_acres: 0, price_per_acre_cr: 0, ...i }
      const r = await ctx.call('POST', '/api/properties', body)
      const err = errorOf(r)
      if (err) return fail(`Couldn’t add listing ${i.code}`, /status_check/.test(err) ? 'Draft needs database migration 016 (Setup → Apply pending updates); use Live or retry after.' : err)
      const newId = String(r.json.id)
      return { content: json({ ok: true, id: newId, code: i.code }), step: { label: `Added listing ${i.code} · ${i.title}`, href: hrefFor('property', newId), ok: true } }
    }

    case 'update_listing': {
      const r = await ctx.call('PUT', `/api/properties/${id}`, i.changes)
      const err = errorOf(r)
      if (err) return fail('Couldn’t update the listing', err)
      return { content: json({ ok: true }), step: { label: `Updated listing (${Object.keys(i.changes as object).join(', ')})`, href: hrefFor('property', id), ok: true } }
    }

    case 'get_upload_link': {
      if (i.purpose === 'listing_photo' && !i.listing_id) return fail('Need a listing', 'Pass listing_id when purpose is listing_photo.')
      const token = await signUploadToken({
        uid: ctx.userId,
        purpose: i.purpose as UploadPurpose,
        listing_id: i.listing_id ? String(i.listing_id) : undefined,
        entity_type: i.entity_type ? String(i.entity_type) : undefined,
        entity_id: i.entity_id ? String(i.entity_id) : undefined,
        entity_label: i.entity_label ? String(i.entity_label) : undefined,
        category: i.category ? String(i.category) : undefined,
        file_name: i.file_name ? String(i.file_name) : undefined,
      })
      if (!token) return fail('Couldn’t create an upload link', 'The server has no signing secret configured (AUTH_SECRET).')
      const upload_url = `${ctx.origin}/api/upload/${token}`
      return {
        content: json({
          upload_url,
          expires_in_seconds: UPLOAD_LINK_TTL_SECONDS,
          how: `PUT the raw file bytes to upload_url from a shell, e.g.: curl -sS -X PUT -H 'Content-Type: image/jpeg' --data-binary @file.jpg "${upload_url}". Try the user's PC shell if this chat's own sandbox can't reach the host, or vice versa. Never type the file's bytes into this chat.`,
        }),
        step: { label: `Got an upload link (${i.purpose})`, ok: true },
      }
    }

    case 'upload_document': {
      const got = await uploadInline(ctx, {
        name: String(i.file_name), mime: String(i.mime_type),
        base64: i.content_base64 ? String(i.content_base64) : undefined,
        source_url: i.source_url ? String(i.source_url) : undefined,
        entity_type: i.entity_type ? String(i.entity_type) : undefined,
        entity_id: i.entity_id ? String(i.entity_id) : undefined,
        entity_label: i.entity_label ? String(i.entity_label) : undefined,
        category: i.category ? String(i.category) : undefined,
      })
      if ('error' in got) return fail('Couldn’t upload the file', got.error)
      return { content: json({ ok: true, document_id: got.doc.id, document: got.doc }), step: { label: `Uploaded ${i.file_name}`, ok: true } }
    }

    case 'set_listing_photo': {
      if (!i.document_id && (i.content_base64 || i.source_url)) {
        const got = await uploadInline(ctx, {
          name: String(i.file_name || 'listing-photo.jpg'), mime: String(i.mime_type || 'image/jpeg'),
          base64: i.content_base64 ? String(i.content_base64) : undefined,
          source_url: i.source_url ? String(i.source_url) : undefined,
          entity_type: 'property', entity_id: String(i.listing_id), category: 'Photos',
        })
        if ('error' in got) return fail('Couldn’t upload the photo', got.error)
        i.document_id = got.doc.id
      }
      if (!i.document_id) return fail('Couldn’t use that photo', 'Send document_id, source_url, or a tiny content_base64 — or get_upload_link for a real file.')
      const pub = await ctx.publishImage(String(i.document_id))
      if ('error' in pub) return fail('Couldn’t use that photo', pub.error)
      const r = await ctx.call('PUT', `/api/properties/${i.listing_id}`, { img_url: pub.url })
      const err = errorOf(r)
      if (err) return fail('Couldn’t set the listing photo', err)
      return { content: json({ ok: true, img_url: pub.url }), step: { label: 'Set the listing photo', href: hrefFor('property', String(i.listing_id)), ok: true } }
    }

    case 'property_register': {
      if (i.action === 'preview') {
        const r = await ctx.call('GET', '/api/properties/register')
        return { content: json(r.json), step: { label: 'Read the Property Register', ok: r.status < 400 } }
      }
      const r = await ctx.call('POST', '/api/properties/register', { ids: i.ids })
      if (r.status >= 500 && !(r.json.created as unknown[])?.length) return fail('Register import failed', r.json.failed ?? r.json.error)
      const created = (r.json.created as { code: string; id: string }[]) ?? []
      return {
        content: json(r.json),
        step: {
          label: `Imported ${created.length} from the Property Register${(r.json.skipped as unknown[])?.length ? ` · ${(r.json.skipped as unknown[]).length} already listed` : ''}`,
          href: '/admin/properties',
          ok: true,
        },
      }
    }

    case 'create_lead': {
      const r = await ctx.call('POST', '/api/leads', i)
      const err = errorOf(r)
      if (err) return fail(`Couldn’t add lead ${i.name}`, err)
      const newId = String(r.json.id ?? '')
      return { content: json(r.json), step: { label: `Added lead ${i.name}`, href: hrefFor('lead', newId), ok: true } }
    }

    case 'update_lead': {
      const r = await ctx.call('PUT', `/api/leads/${id}`, i.changes)
      const err = errorOf(r)
      if (err) return fail('Couldn’t update the lead', err)
      return { content: json({ ok: true }), step: { label: `Updated lead (${Object.keys(i.changes as object).join(', ')})`, href: hrefFor('lead', id), ok: true } }
    }

    case 'shortlist_listing': {
      const existing = await ctx.call('GET', `/api/lead-listings?lead_id=${i.lead_id}`)
      const row = ((existing.json.data as Record<string, unknown>[]) ?? []).find((x) => x.property_id === i.property_id)
      let r
      if (row) {
        r = await ctx.call('PATCH', `/api/lead-listings?id=${row.id}`, pick(i, ['status', 'feedback']))
      } else {
        r = await ctx.call('POST', '/api/lead-listings', { lead_id: i.lead_id, property_id: i.property_id })
        const created = r.json.data as Record<string, unknown> | undefined
        if (r.status < 400 && created?.id && (i.status || i.feedback)) {
          r = await ctx.call('PATCH', `/api/lead-listings?id=${created.id}`, pick(i, ['status', 'feedback']))
        }
      }
      const err = errorOf(r)
      if (err) return fail('Couldn’t record the listing on the lead', err)
      return {
        content: json({ ok: true }),
        step: { label: `${row ? 'Updated' : 'Shortlisted'} listing for the lead${i.status ? ` · ${i.status}` : ''}`, href: hrefFor('lead', String(i.lead_id)), ok: true },
      }
    }

    case 'convert_lead': {
      const { lead_id, ...rest } = i
      const r = await ctx.call('POST', `/api/leads/${lead_id}/convert`, rest)
      const err = errorOf(r)
      if (err) return fail('Couldn’t convert the lead', err)
      const dealId = String(r.json.id ?? r.json.transaction_id ?? '')
      return { content: json(r.json), step: { label: `Converted to deal ${r.json.reference ?? ''}`, href: hrefFor('transaction', dealId), ok: true } }
    }

    case 'find_matches': {
      const q = i.lead_id ? `lead_id=${i.lead_id}` : i.property_id ? `property_id=${i.property_id}` : ''
      if (!q) return fail('Matches', 'Give a lead_id or a property_id')
      const r = await ctx.call('GET', `/api/matches?${q}`)
      if (r.status >= 400) return fail('Couldn’t find matches', r.json.error)
      const brief = (list: unknown) =>
        ((list as Record<string, unknown>[]) ?? []).slice(0, 8).map((m) => {
          const item = (m.item as Record<string, unknown>) ?? {}
          return { ...pick(item, ['id', 'code', 'title', 'name', 'location', 'locations', 'price_total_cr', 'price_per_acre_cr', 'extent_acres', 'budget_min_cr', 'budget_max_cr', 'intent']), score: m.score, reasons: m.reasons, concerns: m.concerns, shown: m.shown }
        })
      return { content: json({ listings: brief(r.json.listings), leads: brief(r.json.leads) }), step: { label: 'Found matches', ok: true } }
    }

    case 'create_deal': {
      const r = await ctx.call('POST', '/api/transactions', i)
      const err = errorOf(r)
      if (err) return fail('Couldn’t open the deal', err)
      const newId = String(r.json.id ?? '')
      return { content: json(r.json), step: { label: `Opened deal ${r.json.reference} · ${i.property_label}`, href: hrefFor('transaction', newId), ok: true } }
    }

    case 'update_deal': {
      const r = await ctx.call('PUT', `/api/transactions/${id}`, i.changes)
      const err = errorOf(r)
      if (err) return fail('Couldn’t update the deal', err)
      return { content: json({ ok: true }), step: { label: `Updated deal (${Object.keys(i.changes as object).join(', ')})`, href: hrefFor('transaction', id), ok: true } }
    }

    case 'deal_room': {
      const r = await ctx.call('GET', `/api/transactions/${String(i.transaction_id)}/room`)
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t open the deal room', err)
      return { content: json(r.json), step: { label: 'Opened the deal room', href: hrefFor('transaction', String(i.transaction_id)), ok: true } }
    }

    case 'log_offer': {
      const r = await ctx.call('POST', `/api/transactions/${String(i.transaction_id)}/room`, { action: 'offer', ...i })
      const err = errorOf(r)
      if (err) return fail('Offer not recorded', err)
      return { content: json(r.json), step: { label: `${i.party} ${String(i.kind).toLowerCase()}${i.amount_cr !== undefined ? ` at \u20b9${i.amount_cr} Cr` : ''}`, href: hrefFor('transaction', String(i.transaction_id)), ok: true } }
    }

    case 'update_milestone': {
      const r = await ctx.call('POST', `/api/transactions/${String(i.transaction_id)}/room`, { action: 'milestone', ...i })
      const err = errorOf(r)
      if (err) return fail('Milestone not updated', err)
      return { content: json(r.json), step: { label: `Milestone ${i.key}${i.status ? `: ${i.status}` : ''}`, href: hrefFor('transaction', String(i.transaction_id)), ok: true } }
    }

    case 'add_expense': {
      const r = await ctx.call('POST', '/api/expenses', i)
      const err = errorOf(r)
      if (err) return fail('Expense not recorded', err)
      return { content: json(r.json), step: { label: `Expense \u20b9${Number(i.amount_inr).toLocaleString('en-IN')} (${i.category})`, ok: true } }
    }

    case 'invoices': {
      const a = String(i.action)
      const r =
        a === 'list'
          ? await ctx.call('GET', `/api/invoices${i.transaction_id ? `?transaction_id=${encodeURIComponent(String(i.transaction_id))}` : ''}`)
          : a === 'receivables'
            ? await ctx.call('GET', '/api/invoices?summary=1')
            : await ctx.call('POST', '/api/invoices', { ...i, action: a })
      const err = errorOf(r)
      if (err) return fail('Invoice action failed', err)
      return { content: json(r.json), step: { label: a === 'list' ? 'Read invoices' : a === 'receivables' ? 'Read receivables' : `Invoice: ${a}`, ok: true } }
    }

    case 'approvals': {
      const a = String(i.action)
      const r = a === 'list' ? await ctx.call('GET', `/api/approvals?status=${encodeURIComponent(String(i.status ?? 'Pending'))}`) : await ctx.call('POST', '/api/approvals', { ...i, action: a })
      const err = errorOf(r)
      if (err) return fail('Approval action failed', err)
      return { content: json(r.json), step: { label: a === 'list' ? 'Read approvals' : a === 'request' ? 'Asked for approval' : `Approval ${String(i.decision ?? '').toLowerCase()}`, ok: true } }
    }

    case 'listing_dossier': {
      const r = i.action === 'add' ? await ctx.call('POST', '/api/inventory', { ...(i.fields as object), property_id: i.property_id, kind: i.kind }) : await ctx.call('GET', `/api/inventory?property_id=${encodeURIComponent(String(i.property_id))}`)
      const err = errorOf(r)
      if (err) return fail('Listing dossier', err)
      return { content: json(r.json), step: { label: i.action === 'add' ? `Added a ${i.kind} record` : 'Opened the listing dossier', href: hrefFor('property', String(i.property_id)), ok: true } }
    }

    case 'insights': {
      const q = new URLSearchParams()
      for (const k of ['kind', 'property_id', 'locality', 'person', 'period', 'days', 'limit']) if (i[k] !== undefined && i[k] !== '') q.set(k, String(i[k]))
      const r = await ctx.call('GET', `/api/insights?${q}`)
      const err = errorOf(r)
      if (err) return fail('Insights', err)
      return { content: json(r.json), step: { label: `Looked at ${String(i.kind).replace(/_/g, ' ')}`, href: i.property_id ? hrefFor('property', String(i.property_id)) : undefined, ok: true } }
    }

    case 'workbench': {
      const base = `/api/${i.resource === 'map' ? 'map' : i.resource}`
      const f = (i.fields ?? {}) as Record<string, unknown>
      let r
      if (i.resource === 'targets') {
        r = i.action === 'list' ? await ctx.call('GET', `${base}${(i.filters as Record<string, string> | undefined)?.period ? `?period=${encodeURIComponent((i.filters as Record<string, string>).period)}` : ''}`) : await ctx.call('PUT', base, i.action === 'remove' ? { ...f, target: null } : f)
      } else if (i.action === 'list') {
        r = await ctx.call('GET', `${base}?${new URLSearchParams((i.filters as Record<string, string> | undefined) ?? {})}`)
      } else if (i.action === 'add') {
        r = await ctx.call('POST', base, f)
      } else if (i.action === 'change') {
        r = await ctx.call('PATCH', `${base}?id=${encodeURIComponent(String(i.id))}`, f)
      } else {
        r = await ctx.call('DELETE', `${base}?id=${encodeURIComponent(String(i.id))}`)
      }
      const err = errorOf(r)
      if (err) return fail(`Couldn\u2019t ${i.action} ${i.resource}`, err)
      return { content: json(r.json), step: { label: `${({ list: 'Read', add: 'Added to', change: 'Changed', remove: 'Removed from' } as Record<string, string>)[String(i.action)]} ${i.resource}`, ok: true } }
    }

    case 'dev_calc': {
      const q = new URLSearchParams({ model: String(i.model) })
      for (const [k, v] of Object.entries((i.inputs ?? {}) as Record<string, unknown>)) q.set(k, String(v))
      const r = await ctx.call('GET', `/api/calc/dev?${q}`)
      const err = errorOf(r)
      if (err) return fail('Calculator', err)
      return { content: json(r.json), step: { label: i.model === 'jv' ? 'Ran the JV model' : 'Ran the feasibility screen', ok: true } }
    }

    case 'associate_registrations': {
      const r = i.action === 'list' ? await ctx.call('GET', '/api/registrations') : i.action === 'settle' ? await ctx.call('PATCH', `/api/registrations?id=${encodeURIComponent(String(i.id))}`, { status: i.status }) : await ctx.call('PUT', '/api/registrations', { contact_id: i.contact_id, rera_number: i.rera_number, rera_valid_till: i.rera_valid_till, kyc_status: i.kyc_status })
      const err = errorOf(r)
      if (err) return fail('Associate registrations', err)
      return { content: json(r.json), step: { label: i.action === 'list' ? 'Read associate registrations' : i.action === 'settle' ? 'Settled an associate registration' : 'Updated an associate\u2019s RERA / KYC', ok: true } }
    }

    case 'check_in': {
      const r = await ctx.call('POST', '/api/checkins', { lat: i.lat, lng: i.lng, property_id: i.property_id, label: i.label })
      const err = errorOf(r)
      if (err) return fail('Check-in', err)
      return { content: json(r.json), step: { label: 'Checked in', ok: true } }
    }

    case 'finance_rates': {
      const r = i.action === 'set' ? await ctx.call('PUT', '/api/rates', i.changes ?? {}) : await ctx.call('GET', '/api/rates')
      const err = errorOf(r)
      if (err) return fail('Rates', err)
      return { content: json(r.json), step: { label: i.action === 'set' ? 'Changed the statutory rates' : 'Read the statutory rates', ok: true } }
    }

    case 'stamp_duty': {
      const q = new URLSearchParams({ consideration_cr: String(i.consideration_cr), guidance_cr: String(i.guidance_cr ?? ''), area: String(i.area ?? 'urban') })
      const r = await ctx.call('GET', `/api/calc/stamp-duty?${q}`)
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t work out stamp duty', err)
      return { content: json(r.json), step: { label: 'Worked out stamp duty and registration', ok: true } }
    }

    case 'create_contact': {
      const r = await ctx.call('POST', '/api/contacts', i)
      if (r.status === 409 && r.json.duplicate) {
        const d = r.json.duplicate as Record<string, unknown>
        return {
          content: json({ error: r.json.error, existing_contact: d }),
          step: { label: `${d.name} already on file`, href: hrefFor('contact', String(d.id)), ok: false },
          isError: true,
        }
      }
      const err = errorOf(r)
      if (err) return fail(`Couldn’t save ${i.name}`, err)
      const newId = String(r.json.id ?? '')
      const agent = (i.roles as string[] | undefined)?.includes('Agent')
      return { content: json(r.json), step: { label: `Saved ${agent ? 'agent' : 'contact'} ${i.name}`, href: hrefFor('contact', newId), ok: true } }
    }

    case 'update_contact': {
      const r = await ctx.call('PUT', `/api/contacts/${id}`, i.changes)
      const err = errorOf(r)
      if (err) return fail('Couldn’t update the contact', err)
      return { content: json({ ok: true }), step: { label: `Updated contact (${Object.keys(i.changes as object).join(', ')})`, href: hrefFor('contact', id), ok: true } }
    }

    case 'link_person': {
      const r = await ctx.call('POST', '/api/contact-links', i)
      const err = errorOf(r)
      if (err) return fail('Couldn’t link them', err)
      return {
        content: json(r.json),
        step: { label: `Linked as ${i.role}${i.entity_label ? ` on ${i.entity_label}` : ''}`, href: hrefFor(String(i.entity_type), String(i.entity_id)), ok: true },
      }
    }

    case 'update_involvement': {
      const { link_id, ...rest } = i
      const r = await ctx.call('PATCH', `/api/contact-links?id=${link_id}`, rest)
      const err = errorOf(r)
      if (err) return fail('Couldn’t update the terms', err)
      return { content: json(r.json), step: { label: `Updated terms${i.payout_status ? ` · payout ${i.payout_status}` : ''}`, ok: true } }
    }

    case 'suggest_agents': {
      const r = await ctx.call('GET', `/api/agents/suggest?entity_type=${i.entity_type}&entity_id=${i.entity_id}`)
      return { content: json(r.json), step: { label: `Suggested ${((r.json.data as unknown[]) ?? []).length} agents`, ok: r.status < 400 } }
    }

    case 'create_task': {
      const r = await ctx.call('POST', '/api/tasks', i)
      const err = errorOf(r)
      if (err) return fail('Couldn’t add the task', err)
      return {
        content: json(r.json),
        step: { label: `Task: ${i.title}${i.due_at ? ` · due ${new Date(String(i.due_at)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}` : ''}`, href: hrefFor(String(i.entity_type), String(i.entity_id ?? '')) ?? '/admin/notes-tasks', ok: true },
      }
    }

    case 'update_task': {
      const { id: _id, ...rest } = i
      void _id
      const r = await ctx.call('PATCH', `/api/tasks/${id}`, rest)
      const err = errorOf(r)
      if (err) return fail('Couldn’t update the task', err)
      return { content: json({ ok: true }), step: { label: i.status === 'Done' ? 'Marked task done' : 'Updated task', href: '/admin/notes-tasks', ok: true } }
    }

    case 'wa_list_chats': {
      const r = await ctx.call('GET', '/api/capture')
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t list WhatsApp chats', err)
      const words = String(i.filter ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      const all = ((r.json.threads as Record<string, unknown>[]) ?? []).filter((t) => t.status === 'business')
      const rows = all.filter((t) => words.every((w) => String(t.title).toLowerCase().includes(w))).slice(0, Math.min(100, Number(i.limit) || 25))
      return {
        content: json({ chats: rows.map((t) => ({ chat_id: t.id, name: t.title, channel: t.channel ?? 'whatsapp', phone: t.phone_norm ? `+${t.phone_norm}` : undefined, group: t.is_group, last_message: t.last_message_at, counts: t.counts })), held_unread: (r.json.totals as Record<string, unknown>)?.held }),
        step: { label: `WhatsApp chats · ${rows.length}`, href: '/admin/inbox', ok: true },
      }
    }

    case 'wa_read_chat': {
      const r = await ctx.call('GET', `/api/capture?thread=${encodeURIComponent(String(i.chat_id))}`)
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t open that chat', err)
      const t = r.json.thread as Record<string, unknown>
      const msgs = ((r.json.messages as Record<string, unknown>[]) ?? []).map((m) => ({ message_id: m.id, at: m.sent_at, from: m.from_me ? 'Bhumi (us)' : m.sender_name || m.sender_phone, kind: m.kind, text: String(m.body ?? '').slice(0, 1500), media: m.media_ref || undefined, filed: m.outcome || undefined }))
      return { content: json({ chat: t?.title, phone: t?.phone_norm ? `+${t.phone_norm}` : undefined, messages: msgs }), step: { label: `Read WhatsApp chat ${t?.title ?? ''}`, href: '/admin/inbox', ok: true } }
    }

    case 'wa_search': {
      const r = await ctx.call('GET', `/api/capture?q=${encodeURIComponent(String(i.query))}`)
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t search WhatsApp', err)
      const hits = (r.json.results as Record<string, unknown>[]) ?? []
      return {
        content: json({ results: hits.map((m) => ({ chat_id: m.thread_id, chat: m.chat, at: m.sent_at, from: m.from_me ? 'Bhumi (us)' : m.sender_name || m.sender_phone, text: m.body, media: m.media_ref || undefined })) }),
        step: { label: `Searched WhatsApp for \u201c${i.query}\u201d \u00b7 ${hits.length}`, href: '/admin/inbox', ok: true },
      }
    }

    case 'wa_send_message': {
      const r = await ctx.call('POST', '/api/wa/send', { thread_id: i.chat_id, text: i.text, confirmed: i.confirmed === true })
      const err = errorOf(r)
      if (err) return fail('WhatsApp message not sent', err)
      return { content: json(r.json), step: { label: 'Sent the WhatsApp reply', href: '/admin/inbox', ok: true } }
    }

    case 'ig_list_posts': {
      const r = await ctx.call('GET', '/api/ig')
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t read Instagram', err)
      const posts = ((r.json.posts as Record<string, unknown>[]) ?? []).map((p) => pick(p, ['id', 'status', 'kind', 'caption', 'image_urls', 'video_url', 'scheduled_at', 'published_at', 'permalink', 'error', 'property_id']))
      return { content: json({ configured: r.json.configured, account: r.json.account, posts }), step: { label: `Instagram posts \u00b7 ${posts.length}`, href: '/admin/instagram', ok: true } }
    }

    case 'ig_create_post': {
      const r = await ctx.call('POST', '/api/ig', { action: 'create', ...i })
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t draft the Instagram post', err)
      return { content: json(r.json), step: { label: 'Drafted an Instagram post', href: '/admin/instagram', ok: true } }
    }

    case 'ig_update_post': {
      const r = await ctx.call('POST', '/api/ig', { action: 'update', ...i })
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t change the Instagram post', err)
      return { content: json(r.json), step: { label: 'Updated the Instagram post', href: '/admin/instagram', ok: true } }
    }

    case 'ig_insights': {
      const r = await ctx.call('GET', `/api/ig?insights=1&limit=${Number(i.limit) || 12}`)
      const err = errorOf(r)
      if (err) return fail('Couldn\u2019t read Instagram', err)
      return { content: json(r.json), step: { label: 'Read Instagram stats', href: '/admin/instagram', ok: true } }
    }

    case 'ig_reply': {
      const r = await ctx.call('POST', '/api/ig', { action: 'reply', message_id: i.message_id, text: i.text, confirmed: i.confirmed === true })
      const err = errorOf(r)
      if (err) return fail('Instagram reply not sent', err)
      return { content: json(r.json), step: { label: 'Replied on Instagram', href: '/admin/inbox', ok: true } }
    }

    case 'ig_approve_post': {
      if (i.confirmed !== true) return fail('Not approved', 'Publishing needs confirmed: true, given only when the person has asked to publish or schedule this post.')
      const r = await ctx.call('POST', '/api/ig', { action: 'approve', id: i.id })
      const err = errorOf(r)
      if (err) return fail('Instagram post not published', err)
      const d = r.json.data as Record<string, unknown>
      return { content: json(r.json), step: { label: d?.status === 'scheduled' ? 'Scheduled the Instagram post' : 'Published to Instagram', href: String(d?.permalink || '/admin/instagram'), ok: true } }
    }

    case 'capture_next_batch': {
      const r = await ctx.call('POST', '/api/capture', { action: 'claim', limit: i.limit })
      const err = errorOf(r)
      if (err) return fail('Couldn’t take a WhatsApp batch', err)
      const threads = (r.json.threads as unknown[]) ?? []
      const n = threads.reduce((a: number, t) => a + (((t as Record<string, unknown>).messages as unknown[]) ?? []).length, 0)
      return {
        content: json(r.json),
        step: { label: r.json.batch_id ? `Took ${n} WhatsApp messages to file · ${r.json.remaining} still waiting` : 'No WhatsApp messages waiting', href: '/admin/inbox', ok: true },
      }
    }

    case 'capture_finish_batch': {
      const r = await ctx.call('POST', '/api/capture', { action: 'finish', batch_id: i.batch_id, items: i.items, summary: i.summary ?? '' })
      const err = errorOf(r)
      if (err) return fail('Couldn’t record the batch', err)
      return { content: json(r.json), step: { label: `Filed ${r.json.filed ?? 0} WhatsApp messages`, href: '/admin/inbox', ok: true } }
    }

    case 'add_note': {
      const r = await ctx.call('POST', '/api/notes', i)
      const err = errorOf(r)
      if (err) return fail('Couldn’t save the note', err)
      return {
        content: json(r.json),
        step: { label: `Note${i.entity_label ? ` on ${i.entity_label}` : ''}`, href: hrefFor(String(i.entity_type), String(i.entity_id ?? '')) ?? '/admin/notes-tasks?view=notes', ok: true },
      }
    }

    case 'schedule_meeting': {
      const r = await ctx.call('POST', '/api/meetings', i)
      const err = errorOf(r)
      if (err) return fail('Couldn’t book the meeting', err)
      const newId = String(r.json.id ?? '')
      const when = new Date(String(i.scheduled_at)).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
      return { content: json(r.json), step: { label: `${String(i.title).toLowerCase().startsWith(String(i.kind ?? 'meeting').toLowerCase()) ? '' : `${i.kind ?? 'Meeting'}: `}${i.title} · ${when}`, href: hrefFor('meeting', newId), ok: true } }
    }

    case 'read_document': {
      const r = await ctx.readDocument(String(i.document_id))
      if ('error' in r) return fail('Couldn’t open the document', r.error)
      return { content: [{ type: 'text', text: r.note }, ...r.blocks], step: { label: `Read ${r.note.replace(/^Document: /, '').split(' (')[0]}`, ok: true } }
    }

    case 'attach_document': {
      const { document_id, ...rest } = i
      const r = await ctx.call('PATCH', `/api/documents/${document_id}`, rest)
      const err = errorOf(r)
      if (err) return fail('Couldn’t file the document', err)
      const d = (r.json.data as Record<string, unknown>) ?? {}
      return {
        content: json({ ok: true, document: pick(d, ['id', 'name', 'category', 'entity_type', 'entity_label', 'storage']) }),
        step: { label: `Filed ${d.name ?? 'document'}${i.entity_label ? ` on ${i.entity_label}` : ''}${i.category ? ` · ${i.category}` : ''}`, href: hrefFor(String(i.entity_type), String(i.entity_id)), ok: true },
      }
    }

    case 'delete_record': {
      if (i.confirmed !== true) return fail('Delete needs confirmation', 'Ask the user to confirm this deletion first.')
      const path: Record<string, string> = {
        listing: `/api/properties/${id}`,
        deal: `/api/transactions/${id}`,
        lead: `/api/leads/${id}`,
        contact: `/api/contacts/${id}`,
        task: `/api/tasks/${id}`,
        note: `/api/notes/${id}`,
        meeting: `/api/meetings/${id}`,
        document: `/api/documents/${id}`,
        link: `/api/contact-links?id=${id}`,
      }
      const r = await ctx.call('DELETE', path[String(i.type)])
      const err = errorOf(r)
      if (err) return fail(`Couldn’t delete the ${i.type}`, err)
      return { content: json({ ok: true }), step: { label: `Deleted ${i.type}`, ok: true } }
    }
  }
  return fail(name, `Unknown tool ${name}`)
}
