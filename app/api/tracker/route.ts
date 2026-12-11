import { crud, dt, n, oneOf, s } from '@/lib/crud'

export const dynamic = 'force-dynamic'

/* Approvals (conversion, plan sanction, NOCs), project milestones, outdoor-advertising bookings and
   compliance renewals in one tracker. TAT in days = started_on to done_on. kind approval|project|outdoor|compliance. */
const STATUS = ['Open', 'In progress', 'Blocked', 'Done'] as const
const r = crud({
  table: 'tracker_items',
  label: 'a tracker item',
  order: 'created_at',
  filters: ['kind', 'status', 'property_id'],
  clean: (b) => {
    if (!s(b.title)) return 'title is required'
    const status = oneOf(b.status, STATUS, 'Open')
    const done = dt(b.done_on) ?? (status === 'Done' ? new Date().toISOString().slice(0, 10) : null)
    return { kind: oneOf(b.kind, ['approval', 'project', 'outdoor', 'compliance'] as const, 'approval'), title: s(b.title, 200), property_id: s(b.property_id) || null, authority: s(b.authority, 120), status, started_on: dt(b.started_on), due_on: dt(b.due_on), done_on: status === 'Done' ? done : null, amount_inr: n(b.amount_inr), notes: s(b.notes, 1000) }
  },
})
export const { GET, POST, PATCH, DELETE } = r
