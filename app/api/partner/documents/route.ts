import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { logActivity } from '@/lib/activity'
import { DOCUMENTS_BUCKET, ensureBucket, extension, slug } from '@/lib/documents'
import { ASSOCIATE_NAME, grantFor, isResponse, requireAssociate } from '@/lib/associates'

export const dynamic = 'force-dynamic'

/* Documents an associate shares on a record they were given. Same two steps
   as the team's uploads (the bytes go straight to private storage, never
   through this server), but only into the associate's own folder, only on a
   record they hold, only common document and image types, and 25 MB at most. */

const MAX_MB = 25
const ALLOWED = /\.(pdf|jpe?g|png|webp|docx?|xlsx?|csv|txt)$/i

export async function POST(req: NextRequest) {
  const me = await requireAssociate()
  if (isResponse(me)) return me
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const type = String(body.entity_type ?? '')
  const id = String(body.entity_id ?? '')
  const g = await grantFor(me.contact_id, type, id)
  if (!g) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const name = String(body.name ?? '').trim().slice(0, 200)
  if (!name || !ALLOWED.test(name)) return NextResponse.json({ error: 'Share a PDF, image, Word, Excel or text file.' }, { status: 400 })
  const prefix = `associate/${me.contact_id}/${type}/${id}/`

  if (body.action === 'start') {
    const bytes = Number(body.bytes) || 0
    if (bytes > MAX_MB * 1024 * 1024) return NextResponse.json({ error: `Files are limited to ${MAX_MB} MB.` }, { status: 413 })
    const sb = await ensureBucket()
    const path = `${prefix}${Date.now().toString(36)}-${slug(name) || 'file'}.${extension(name)}`
    const { data, error } = await sb.storage.from(DOCUMENTS_BUCKET).createSignedUploadUrl(path)
    if (error || !data) return NextResponse.json({ error: error?.message ?? 'Could not start the upload' }, { status: 500 })
    return NextResponse.json({ path, upload: { url: data.signedUrl, method: 'PUT', headers: { 'Content-Type': String(body.mime || 'application/octet-stream'), 'x-upsert': 'false' } } })
  }

  if (body.action === 'record') {
    const path = String(body.path ?? '')
    if (!path.startsWith(prefix) || path.includes('..')) return NextResponse.json({ error: 'Invalid upload' }, { status: 400 })
    const sb = createServiceClient()
    const dir = path.slice(0, path.lastIndexOf('/'))
    const { data: listed } = await sb.storage.from(DOCUMENTS_BUCKET).list(dir, { search: path.slice(dir.length + 1) })
    if (!listed?.length) return NextResponse.json({ error: 'The upload did not arrive. Please try again.' }, { status: 400 })
    const by = `${me.name} (${ASSOCIATE_NAME})`
    const { data, error } = await sb
      .from('documents')
      .insert({ entity_type: type, entity_id: id, entity_label: g.entity_label, name, category: 'Associate upload', mime: String(body.mime ?? '').slice(0, 120), bytes: Number(body.bytes) || null, storage: 'supabase', path, created_by: by, updated_by: by, associate_contact_id: me.contact_id })
      .select('id, name, category, bytes, created_at')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await logActivity({ action: 'upload', entity_type: type, entity_id: id, entity_label: g.entity_label, summary: `${by} uploaded ${name}` }, { id: null as unknown as string, name: by })
    return NextResponse.json({ ok: true, data }, { status: 201 })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
