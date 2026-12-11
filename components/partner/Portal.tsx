'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

/* Bhumi Associates portal (migration 031): sign-in, invite acceptance, the
   associate's own list of listings and deals, and one record with their
   notes and documents. Talks only to /api/partner, never to the admin API. */

const BRAND = 'Bhumi Associates'

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(body.error ?? `Request failed (${res.status})`), { status: res.status })
  return body as T
}

function Shell({ children, signedIn }: { children: React.ReactNode; signedIn?: boolean }) {
  const router = useRouter()
  return (
    <div className="assoc">
      <header className="assocBar">
        <Link href="/partner" className="assocBrand">
          <b>Bhumi Estates</b>
          <span>{BRAND}</span>
        </Link>
        {signedIn ? (
          <button className="assocLink" onClick={async () => { await fetch('/api/partner/logout', { method: 'POST' }); router.push('/partner/login') }}>
            Sign out
          </button>
        ) : null}
      </header>
      <main className="assocMain">{children}</main>
    </div>
  )
}

/* ─── Sign in ─────────────────────────────────────────────── */
export function PartnerLogin() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Shell>
      <form
        className="assocCard assocNarrow"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError(null)
          try {
            await call('/api/partner/login', { method: 'POST', body: JSON.stringify({ email, password }) })
            router.push('/partner')
          } catch (err) {
            setError((err as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <h1>Sign in</h1>
        <p className="assocMuted">For associates working on listings and deals with Bhumi Estates.</p>
        <label>Email<input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {error ? <p className="assocError">{error}</p> : null}
        <button className="assocBtn" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="assocMuted assocSmall">Forgot your password? Ask your contact at Bhumi Estates for a new invitation.</p>
      </form>
    </Shell>
  )
}

/* ─── Accept an invitation ────────────────────────────────── */
export function PartnerInvite({ token }: { token: string }) {
  const router = useRouter()
  const [who, setWho] = useState<{ name: string; email: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    call<{ name: string; email: string }>(`/api/partner/invite?token=${encodeURIComponent(token)}`).then(setWho).catch((e) => setError((e as Error).message))
  }, [token])
  return (
    <Shell>
      <form
        className="assocCard assocNarrow"
        onSubmit={async (e) => {
          e.preventDefault()
          if (password !== again) return setError('The two passwords do not match.')
          setBusy(true)
          setError(null)
          try {
            await call('/api/partner/invite', { method: 'POST', body: JSON.stringify({ token, password }) })
            router.push('/partner')
          } catch (err) {
            setError((err as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <h1>Welcome{who?.name ? `, ${who.name.split(' ')[0]}` : ''}</h1>
        {who ? (
          <>
            <p className="assocMuted">Set a password for <b>{who.email}</b>. You will use it to sign in to {BRAND}.</p>
            <label>New password<input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
            <label>Repeat it<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></label>
            {error ? <p className="assocError">{error}</p> : null}
            <button className="assocBtn" disabled={busy}>{busy ? 'Saving…' : 'Set password and continue'}</button>
          </>
        ) : (
          <p className={error ? 'assocError' : 'assocMuted'}>{error ?? 'Checking your invitation…'}</p>
        )}
      </form>
    </Shell>
  )
}

/* ─── The associate's list ────────────────────────────────── */
interface Rec { type: string; id: string; side: string; title: string; sub: string; img_url: string }

export function PartnerHome() {
  const router = useRouter()
  const [data, setData] = useState<{ me: { name: string; agency: string }; records: Rec[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    call<{ me: { name: string; agency: string }; records: Rec[] }>('/api/partner/records')
      .then(setData)
      .catch((e) => ((e as { status?: number }).status === 401 ? router.replace('/partner/login') : setError((e as Error).message)))
  }, [router])
  return (
    <Shell signedIn>
      <h1 className="assocTitle">{data ? `Hello, ${data.me.name.split(' ')[0]}` : BRAND}</h1>
      {data?.me.agency ? <p className="assocMuted">{data.me.agency}</p> : null}
      {error ? <p className="assocError">{error}</p> : null}
      {!data && !error ? <p className="assocMuted">Loading…</p> : null}
      {data && !data.records.length ? <div className="assocCard"><p className="assocMuted">Nothing has been shared with you yet. Bhumi Estates will add the listings and deals you are working on.</p></div> : null}
      <div className="assocList">
        {data?.records.map((r) => (
          <Link key={`${r.type}:${r.id}`} href={`/partner/${r.type}/${r.id}`} className="assocCard assocRow">
            <span className="assocTag">{r.type === 'property' ? 'Listing' : 'Deal'}</span>
            <b>{r.title}</b>
            <span className="assocMuted">{[r.sub, r.side].filter(Boolean).join(' · ')}</span>
          </Link>
        ))}
      </div>
    </Shell>
  )
}

/* ─── One record ──────────────────────────────────────────── */
interface Detail {
  type: string
  side: string
  record: Record<string, unknown>
  terms: Record<string, unknown>
  notes: { id: string; body: string; created_at: string }[]
  documents: { id: string; name: string; category: string; bytes: number | null; created_at: string }[]
}

const LABELS: Record<string, string> = {
  code: 'Code', title: 'Title', property_type: 'Type', location: 'Location', corridor: 'Corridor', zone: 'Zone', status: 'Status', price_type: 'Price basis',
  extent_acres: 'Extent (acres)', price_per_acre_cr: 'Price per acre (₹ Cr)', built_up_sqft: 'Built-up (sq ft)', carpet_sqft: 'Carpet (sq ft)',
  price_per_sqft: 'Price per sq ft (₹)', land_use: 'Land use', road_type: 'Road', dist_airport_km: 'To airport (km)', dist_city_km: 'To city (km)',
  conversion: 'Conversion', ownership: 'Ownership', title_clear: 'Title clear', description: 'Description', amenities: 'Amenities', rera_number: 'RERA',
  reference: 'Reference', property_label: 'Property', stage: 'Stage', outcome: 'Outcome', deal_type: 'Deal type', expected_close: 'Expected close',
  deal_value_cr: 'Deal value (₹ Cr)', opened_at: 'Opened', closed_at: 'Closed',
  share_type: 'Your share', share_value: 'Share value', payout_status: 'Payout', payout_amount_lakh: 'Payout (₹ lakh)',
}
const show = (k: string, v: unknown) => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : /_at$|expected_close/.test(k) && typeof v === 'string' ? new Date(v).toLocaleDateString('en-IN') : String(v))

export function PartnerRecord({ type, id }: { type: string; id: string }) {
  const router = useRouter()
  const [d, setD] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => {
    call<Detail>(`/api/partner/records/${type}/${id}`)
      .then(setD)
      .catch((e) => ((e as { status?: number }).status === 401 ? router.replace('/partner/login') : setError((e as Error).message)))
  }, [type, id, router])
  useEffect(load, [load])

  async function upload(file: File) {
    setBusy(true)
    setError(null)
    try {
      const base = { entity_type: type, entity_id: id, name: file.name, mime: file.type, bytes: file.size }
      const s = await call<{ path: string; upload: { url: string; method: string; headers: Record<string, string> } }>('/api/partner/documents', { method: 'POST', body: JSON.stringify({ ...base, action: 'start' }) })
      const put = await fetch(s.upload.url, { method: s.upload.method, headers: s.upload.headers, body: file })
      if (!put.ok) throw new Error('The upload failed. Please try again.')
      await call('/api/partner/documents', { method: 'POST', body: JSON.stringify({ ...base, action: 'record', path: s.path }) })
      load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const client = d?.record.client as Record<string, string> | undefined
  const rows = d ? Object.entries(d.record).filter(([k]) => k !== 'client' && k !== 'img_url' && LABELS[k]) : []
  const terms = d ? Object.entries(d.terms).filter(([k, v]) => LABELS[k] && v !== null && v !== '') : []
  return (
    <Shell signedIn>
      <p><Link href="/partner" className="assocLink">← All my records</Link></p>
      {error ? <p className="assocError">{error}</p> : null}
      {!d && !error ? <p className="assocMuted">Loading…</p> : null}
      {d ? (
        <>
          <h1 className="assocTitle">{String(d.record.title ?? d.record.reference ?? '')}</h1>
          <p className="assocMuted">{d.type === 'property' ? 'Listing' : 'Deal'} · you are on the {d.side.toLowerCase()}</p>
          {typeof d.record.img_url === 'string' && d.record.img_url ? <img className="assocImg" src={d.record.img_url} alt="" /> : null}
          <section className="assocCard">
            <h2>Particulars</h2>
            <dl className="assocDl">{rows.map(([k, v]) => <div key={k}><dt>{LABELS[k]}</dt><dd>{show(k, v)}</dd></div>)}</dl>
          </section>
          {client && Object.keys(client).length ? (
            <section className="assocCard">
              <h2>Your client</h2>
              <dl className="assocDl">{Object.entries(client).map(([k, v]) => <div key={k}><dt>{k[0].toUpperCase() + k.slice(1)}</dt><dd>{v}</dd></div>)}</dl>
            </section>
          ) : null}
          {terms.length ? (
            <section className="assocCard">
              <h2>Your terms</h2>
              <dl className="assocDl">{terms.map(([k, v]) => <div key={k}><dt>{LABELS[k]}</dt><dd>{show(k, v)}</dd></div>)}</dl>
            </section>
          ) : null}
          <section className="assocCard">
            <h2>Notes to Bhumi Estates</h2>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!note.trim()) return
                setBusy(true)
                try {
                  await call(`/api/partner/records/${type}/${id}`, { method: 'POST', body: JSON.stringify({ body: note }) })
                  setNote('')
                  load()
                } catch (err) {
                  setError((err as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="An update, a question, feedback from your client…" />
              <button className="assocBtn" disabled={busy || !note.trim()}>Add note</button>
            </form>
            {d.notes.map((n) => <p key={n.id} className="assocNote"><span className="assocMuted assocSmall">{new Date(n.created_at).toLocaleString('en-IN')}</span><br />{n.body}</p>)}
          </section>
          <section className="assocCard">
            <h2>Your documents</h2>
            <label className="assocBtn assocFile">
              {busy ? 'Uploading…' : 'Upload a document'}
              <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt" hidden disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            </label>
            {d.documents.map((doc) => (
              <p key={doc.id} className="assocNote">
                <button className="assocLink" onClick={async () => { try { const r = await call<{ url: string }>(`/api/partner/documents/${doc.id}`); window.open(r.url, '_blank', 'noopener') } catch (e) { setError((e as Error).message) } }}>{doc.name}</button>{' '}
                <span className="assocMuted assocSmall">{new Date(doc.created_at).toLocaleDateString('en-IN')}</span>
              </p>
            ))}
            <p className="assocMuted assocSmall">PDF, images, Word, Excel or text, up to 25 MB. Bhumi Estates sees everything you share here.</p>
          </section>
        </>
      ) : null}
    </Shell>
  )
}
