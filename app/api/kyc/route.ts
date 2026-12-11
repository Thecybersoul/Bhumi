import { crud, dt, oneOf, s } from '@/lib/crud'

export const dynamic = 'force-dynamic'

/* KYC on file per person. The number is stored masked (last four only): a full Aadhaar or PAN is
   never kept here; the scanned document goes to Documents. No automated verification. */
const TYPES = ['PAN', 'Aadhaar', 'Passport', 'Voter ID', 'Driving licence', 'GST', 'Other'] as const
const mask = (v: string) => {
  const t = v.replace(/\s+/g, '')
  return t.length <= 4 ? t : `${'X'.repeat(t.length - 4)}${t.slice(-4)}`
}
const r = crud({
  table: 'kyc_records',
  label: 'a KYC record',
  order: 'created_at',
  filters: ['contact_id'],
  clean: (b) => {
    if (!s(b.contact_id)) return 'contact_id is required'
    return { contact_id: s(b.contact_id), doc_type: oneOf(b.doc_type, TYPES, 'Other'), number_masked: mask(s(b.number, 40) || s(b.number_masked, 40)), verified: b.verified === true, verified_by: b.verified === true ? s(b.verified_by, 80) : '', expires_on: dt(b.expires_on), document_id: s(b.document_id) || null }
  },
})
export const { GET, POST, PATCH, DELETE } = r
