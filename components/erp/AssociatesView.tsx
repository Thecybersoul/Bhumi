'use client'

import { useCallback, useEffect, useState } from 'react'
import { Copy, Link2, Plus, Send, Trash2, UserMinus, UserCheck, X } from 'lucide-react'
import { api, timeAgo } from './lib'
import { Banner, Card, Empty, Loading, Pill } from './ui'

/* Bhumi Associates (migration 031): outside co-brokers with their own
   login at /partner. Invite them, then give each one the listings and
   deals they work on, as the buyer's or the seller's side. They see only
   those records, only their own side, and never the firm's commission. */

interface Access { entity_type: string; entity_id: string; entity_label: string; side: string }
interface Assoc {
  id: string
  contact_id: string
  email: string
  status: 'invited' | 'active' | 'suspended'
  invite_expires_at: string | null
  last_login_at: string | null
  contact: { name: string; phone: string; agency: string; rera_number: string } | null
  access: Access[]
}
interface Data {
  associates: Assoc[]
  candidates: { id: string; name: string; phone: string; agency: string }[]
  records: { property: { id: string; label: string }[]; transaction: { id: string; label: string }[] }
}

const SIDES = ['Buyer side', 'Seller side'] as const

export default function AssociatesView() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ contact_id: '', name: '', email: '', phone: '', agency: '', rera_number: '' })
  const [grant, setGrant] = useState<Record<string, { entity_type: string; entity_id: string; side: string }>>({})

  const load = useCallback(async () => {
    try {
      setData(await api.get<Data>('/api/associates'))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    load()
  }, [load])

  async function act(payload: Record<string, unknown>, done?: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    setLink(null)
    try {
      const r = await api.post<{ invite_url?: string; emailed?: boolean }>('/api/associates', payload)
      if (r.invite_url) {
        setLink(r.invite_url)
        setNotice(r.emailed ? 'Invitation emailed from info@. You can also send them the link below.' : 'Gmail is not connected, so nothing was emailed. Send them the link below (WhatsApp or email). It works once and expires in 7 days.')
      } else if (done) setNotice(done)
      await load()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  if (!data && !error) return <Loading />

  return (
    <div className="erpPage">
      <div className="erpHead">
        <h1>Bhumi Associates</h1>
        <p className="crmSub">Co-brokers working with us on a listing or deal. Each one signs in at <code>/partner</code> and sees only the records you give them, only their side, and never our commission.</p>
      </div>
      {error ? <Banner tone="error">{error}</Banner> : null}
      {notice ? <Banner tone="ok">{notice}</Banner> : null}
      {link ? (
        <div className="crmSub" style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0' }}>
          <code style={{ wordBreak: 'break-all' }}>{link}</code>
          <button className="erpBtn ghost sm" onClick={() => navigator.clipboard?.writeText(link)}><Copy size={13} /> Copy</button>
        </div>
      ) : null}

      <Card title="Invite an associate" icon={Plus}>
        <form
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10, alignItems: 'end' }}
          onSubmit={async (e) => {
            e.preventDefault()
            const ok = await act({ action: 'invite', ...form })
            if (ok) setForm({ contact_id: '', name: '', email: '', phone: '', agency: '', rera_number: '' })
          }}
        >
          <label style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>
            Existing agent (optional)
            <select className="erpInput" value={form.contact_id} onChange={(e) => setForm({ ...form, contact_id: e.target.value })}>
              <option value="">— a new person —</option>
              {data?.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}{c.agency ? ` · ${c.agency}` : ''}</option>)}
            </select>
          </label>
          {!form.contact_id ? (
            <>
              <label style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>Name<input className="erpInput" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required={!form.contact_id} /></label>
              <label style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>Phone<input className="erpInput" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
              <label style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>Agency<input className="erpInput" value={form.agency} onChange={(e) => setForm({ ...form, agency: e.target.value })} /></label>
              <label style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>RERA no.<input className="erpInput" value={form.rera_number} onChange={(e) => setForm({ ...form, rera_number: e.target.value })} /></label>
            </>
          ) : null}
          <label style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>Email (their login)<input className="erpInput" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
          <button className="erpBtn primary" disabled={busy}><Send size={14} /> Send invitation</button>
        </form>
      </Card>

      {!data?.associates.length ? <Empty>No associates yet.</Empty> : null}
      {data?.associates.map((a) => {
        const g = grant[a.contact_id] ?? { entity_type: 'property', entity_id: '', side: 'Buyer side' }
        const options = data.records[g.entity_type as 'property' | 'transaction'] ?? []
        return (
          <Card key={a.id} title={a.contact?.name ?? a.email} icon={Link2}>
            <p className="crmSub" style={{ margin: '0 0 8px' }}>
              <Pill label={a.status === 'active' ? 'Active' : a.status === 'invited' ? 'Invited' : 'Suspended'} tone={a.status === 'active' ? 'verified' : a.status === 'invited' ? 'new' : 'flagged'} />{' '}
              {a.email}
              {a.contact?.agency ? ` · ${a.contact.agency}` : ''}
              {a.contact?.rera_number ? ` · RERA ${a.contact.rera_number}` : ''}
              {a.last_login_at ? ` · last signed in ${timeAgo(a.last_login_at)}` : ''}
            </p>

            {a.access.length ? (
              <ul style={{ margin: '0 0 10px', paddingLeft: 18 }}>
                {a.access.map((x) => (
                  <li key={`${x.entity_type}:${x.entity_id}`}>
                    {x.entity_type === 'property' ? 'Listing' : 'Deal'}: {x.entity_label} <span className="crmSub">({x.side})</span>{' '}
                    <button className="erpBtn ghost sm" disabled={busy} title="Take away access" onClick={() => act({ action: 'revoke', contact_id: a.contact_id, entity_type: x.entity_type, entity_id: x.entity_id }, 'Access removed.')}>
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="crmSub">No listings or deals shared yet.</p>
            )}

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <select className="erpInput" value={g.entity_type} onChange={(e) => setGrant({ ...grant, [a.contact_id]: { ...g, entity_type: e.target.value, entity_id: '' } })}>
                <option value="property">Listing</option>
                <option value="transaction">Deal</option>
              </select>
              <select className="erpInput" value={g.entity_id} onChange={(e) => setGrant({ ...grant, [a.contact_id]: { ...g, entity_id: e.target.value } })}>
                <option value="">Choose…</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <select className="erpInput" value={g.side} onChange={(e) => setGrant({ ...grant, [a.contact_id]: { ...g, side: e.target.value } })}>
                {SIDES.map((s) => <option key={s}>{s}</option>)}
              </select>
              <button className="erpBtn sm" disabled={busy || !g.entity_id} onClick={() => act({ action: 'grant', contact_id: a.contact_id, ...g }, 'Access given.')}>
                Give access
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
              {a.status !== 'active' ? <button className="erpBtn ghost sm" disabled={busy} onClick={() => act({ action: 'resend', contact_id: a.contact_id })}><Send size={13} /> New invitation link</button> : null}
              {a.status === 'suspended' ? (
                <button className="erpBtn ghost sm" disabled={busy} onClick={() => act({ action: 'reinstate', contact_id: a.contact_id }, 'Reinstated.')}><UserCheck size={13} /> Reinstate</button>
              ) : (
                <button className="erpBtn ghost sm" disabled={busy} onClick={() => confirm(`Suspend ${a.contact?.name ?? a.email}? They are signed out at once and cannot sign in until reinstated.`) && act({ action: 'suspend', contact_id: a.contact_id }, 'Suspended.')}><UserMinus size={13} /> Suspend</button>
              )}
              <button className="erpBtn ghost sm" disabled={busy} onClick={() => confirm(`Remove ${a.contact?.name ?? a.email}'s login and all their access? Their contact card, notes and documents stay.`) && act({ action: 'remove', contact_id: a.contact_id }, 'Removed.')}><Trash2 size={13} /> Remove login</button>
            </div>
          </Card>
        )
      })}
    </div>
  )
}
