# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev            # localhost:3000 — fully functional with no env vars at all
npm run build          # production build; also the only type check (see below)
npm start              # serve the production build
npm run migrate:check  # report which database tables exist, change nothing
npm run migrate        # apply schema.sql then every migration, oldest first
```

**There is no test suite, no linter and no separate typecheck script.** `next build` runs TypeScript, and
that is the whole automated safety net. `npx tsc --noEmit -p tsconfig.json` is faster than a full build when
you only need types.

Turbopack's dev server writes generated types into `.next/dev`. If `npm run dev` is running while you build,
the build can fail inside `.next/dev/types/validator.ts` with a syntax error that has nothing to do with your
change. Stop the dev server and `rm -rf .next/dev` before building.

### Regenerating brand assets

Both scripts read the SVGs in `public/img/logos/` and rewrite committed binaries. Re-run after any change to
the logo artwork, in this order:

```bash
node scripts/gen-share-assets.js   # the icon tile + the 1200x630 share card
node scripts/gen-icons.js          # rasterises the tile into every favicon and app icon
```

`gen-share-assets.js` builds `bhumi-estates-favicon.svg` (the monogram on a rounded green tile) from
`bhumi-estates-icon-dark.svg`. `gen-icons.js` consumes that file, so running it alone after a logo change
will rasterise a stale tile. `scripts/gen-wordmark.js` exists but its hard-coded crop no longer matches the
current artwork — treat it as stale.

## Architecture

### Everything degrades to the codebase, in two independent layers

This is the single most important property of the app and it is why pages never throw when Supabase is down
or unconfigured. Two separate mechanisms implement it and they are easy to confuse:

- **`lib/db.ts` — records.** Properties, verification cases, leads, transparency stats, data-room requests.
  Every read goes through one `read()` helper that returns `{ data, source: 'live' | 'fallback' }`, falling
  back to `lib/data/seed.ts` on a missing table, an error, *or an empty result*. The `source` is surfaced in
  the admin as a `Seeded data` / `Live database` pill. PostgREST silently caps a response at 1,000 rows, so
  `read()` pages with `.range()` through `selectAll()`; use `selectAll()` for any other list read that can
  grow, and pass `paged = false` to `read()` only for a query with its own `.limit()`. `update()` returns
  `ok: false` when no row matched (the record was deleted), never a false "saved".
- **`lib/cms.ts` — page copy.** Values are deep-merged *over* the default compiled into
  `lib/content/schema.ts`, field by field, with a 15s in-process cache. A partial or bad write therefore
  cannot blank a section, and a block that gains a field in code still resolves that field from the default.

Both modules read the service-role key and are server-only. `lib/cms.ts` and `lib/auth.ts` are the enforced
boundary — importing them from a client component is a build error.

### `lib/content/schema.ts` is the contract for editability

Every editable block is declared once: its key, its field list and types, and the default value. The public
site reads the default; the admin reads the field list and *generates the form*. Adding an editable field is
an edit to this one file, not a new admin screen. `app/api/content/route.ts` also validates against it and
silently drops any field the schema does not declare, so a caller cannot invent blocks or write arbitrary
rows.

### Middleware is `proxy.ts`, not `middleware.ts`

Next.js 16 renamed the file convention. `proxy.ts` at the repo root **is** the live middleware — it guards
everything under `/admin` except `/admin/login`, verifying the HMAC signature of the session cookie rather
than merely checking that a cookie exists. Do not "fix" this by renaming it to `middleware.ts`. You can
confirm it is running: the dev server logs `proxy.ts: NNNms` on matched requests.

Auth is deliberately checked twice — in `proxy.ts` and again server-side in the admin layout — so a matcher
mistake cannot leak a page on its own. Sessions are signed and expire after 8 hours (`lib/session.ts`).

### Database setup is the usual reason things look broken

The app runs correctly with no database, which means a half-migrated database looks like working software
with mysteriously unsaveable forms. `/admin/setup` is the diagnostic: it probes each expected table with a
real `select` (a head-only count returns a false "exists, empty" for tables PostgREST has never heard of) and
offers each migration's SQL to copy.

Migrations live in `supabase/`, applied in order: `schema.sql`, then `migrations/004`–`030` (030 is
index-only: open follow-up tasks by entity, and `next_date` on prospects and transactions).
**006 creates `site_content` and `media`** — without it the content editor and media library cannot save
anything and uploads fail outright. **007 creates `transactions`** — the deal pipeline, separate from
`properties` (inventory on offer). **008 creates `notes` and `tasks`** — the ERP's follow-up memory; both
have optional `entity_type`/`entity_id`/`entity_label` columns so a note or task can point at a specific
lead, transaction, property or verification case, but the shipped UI (`/admin/notes-tasks`) only writes
`entity_type: 'general'` for now — per-record linking is future work, not yet built. **009** adds Google
Calendar sync, **010** the extra listing fields, and **011 creates `documents`**, the files attached to a
listing, note, transaction, lead or verification case. **014** adds notification prefs, and **015 creates
`contacts`, `contact_links` and `lead_properties`** and gives leads their pipeline fields (see below). `schema.sql` itself
carries no seed data by design — a listing represents real land, so demo rows belong only in
`lib/data/seed.ts`, the in-code fallback. The service-role key reaches PostgREST and Storage but *cannot*
execute DDL, so migrations need a real Postgres connection string: `SUPABASE_DB_URL`, or the
`POSTGRES_URL*`/`DATABASE_URL` the Supabase ↔ Vercel integration injects. `lib/migrator.js` applies each file
once and records it in `schema_migrations`. A database migrated by hand is baselined from per-file markers, so
it is never re-run: 015's intent flip would undo later edits. `npm run build` runs `scripts/migrate.js --deploy`
first. It migrates only when `VERCEL_ENV=production`, because previews share the database, and it never fails
the build. Setup's **Apply pending updates** (`/api/admin/migrate`) does the same on demand. `/api/health`
reports `schema.current` (is 016 in?) and `schema.auto_migrate` (is a connection string present?).

### One funnel: prospect → lead → deal, follow-ups as tasks (migration 022)

**There is one deal table, `transactions`.** The Sales CRM's `crm_deals` was folded into it by 022 (Interested → Enquiry,
Proposal → Negotiation, Won → Closed, Lost → outcome Lost; value ₹ → crore, commission ₹ → a flat fee in lakh) and the
old table was dropped by migration 024 once both of its rows were confirmed in `transactions`. `transactions` gained `deal_type`
(Outright/JD/JV/Mandate), `expected_close`, `next_date`, `prospect_id` and `crm_origin`. `/api/crm/deals` no longer exists.
The forecast weights are `DEAL_WEIGHT` in `lib/crm.ts` (kept in step with `mobile/src/lib/crm.ts`).

**`POST /api/crm/prospects/:id/convert`** carries a prospect forward without retyping: `{to:'lead'}` finds or creates the
contact (`ensureContact`, so one person keeps one card) and opens a lead (a Partner becomes an agent contact instead);
`{to:'deal'}` opens a deal through `createTransaction()` with the prospect as buyer and converts the lead if there is one.
`prospects.contact_id` / `lead_id` point forward, `transactions.prospect_id` points back, and closing the deal marks the
prospect Won.

**A next date is also a task.** `lib/followups.ts` `syncFollowUp()` keeps one open "Follow up: …" task per prospect or deal
in step with its `next_date` (created, re-dated, or marked Done when the date is cleared or the record is won, lost or
closed). It is called from the prospect routes and the transaction routes, never throws, and tasks can point at a
`prospect`. Leads keep their own `next_follow_up_at`; they already show on Home and in reminders.

### Phone numbers and the people at a prospect (migration 023)

**Every Call and WhatsApp link is built by `lib/phone.ts`** (copied byte-for-byte to `mobile/src/lib/phone.ts`;
`scripts/test-phone.ts` fails if they drift). One field holds ONE number: anything that is several numbers, has
letters or isn't plausible yields `null`, and `null` means no button (never a guessed link). Indian 10-digit 6-9 and
other `+country` numbers get Call and WhatsApp; landlines (`+91 80 …`, `+91 22 …`) and toll-free (`1800 …`, never given
a +91) get Call only. `+91 80`/`79` is the one ambiguity: it is a landline only when the STD code is set apart
(`+91 80 4145 6000`), a mobile when written 5+5 (`+91 80888 66000`). Web `telHref`/`waHref` return `undefined` and the
app's `telUrl`/`waUrl` return `null`; use `openUrl()` (`mobile/src/lib/links.ts`) so a bad link never throws. The CRM
API stores `phone` fields in tidy display form and rejects a multi-number value (CSV import blanks it instead).

**`prospect_contacts`** (`/api/crm/prospect-contacts`) holds the other people and lines at a prospect, one row each with
its own phone, `role_type` (Leadership/Land/Marketing/IR/Sales/Generic) and optional email/source. `prospects.phone` stays
the primary number. 023 backfilled it from `contact_person` ("Name (Role)", no phone: we don't know whose line is whose)
and the note's "Other published lines" (named by the label printed with each number, else "Other published line").
Prospects have **no owner** in the UI or API (Bhumi Estates owns them all); the `prospects.owner` column is kept,
unused. A prospect's follow-up task goes to whoever saved it.

**The funnel prefers mid to large developers.** `developerSize()` in `lib/crm.ts` (copied to `mobile/src/lib/crm.ts`; `scripts/test-developer-size.ts`
fails on drift) reads size from the words in `prospects.kind` and the top of `deal_band`, with a reason shown on the card.
`byPreference()` orders every prospect list and "Start here": large, mid, developers of unrecorded size, small, then
non-developers (operators, funds, institutions), each by priority then score. Lists open on Developers, ordered
Developers, Builders, Investors, Partners. A "Mid–large developers" size filter sits beside the contact-role filter.

### The web admin and the app are one ERP with one structure

The web admin (`/admin`) mirrors the mobile app screen for screen:
- **Workspace:** Home (`/admin/dashboard`), Sales funnel (`/admin/crm`), Listings (`/admin/properties` plus `[id]`),
  Meetings (`/admin/meetings` plus `[id]`), and Tasks & notes.
- **Records:** Notifications, Documents, Team activity.
- **Website:** the content editors and Media.
- **Profile** sits at the sidebar foot and covers the account, team, Google Workspace, Sheets and email
  digest.

The pages are client components in `components/erp/` (`HomeView`, `DealsView`, `DealEditor`,
`ListingsView`, `ListingEditor`, `MeetingsView`, `MeetingEditor`, `TasksView`, `ProfileView`,
`RecordsViews`). They call the same `/api/*` routes as the app, with the session cookie instead of the
bearer token, so both surfaces always agree and write the same activity trail. When you change a screen in
one, change it in the other. Styles are the `.erp*` block at the end of `app/components.css`, and icons come
from `lucide-react`, the same Ionicons-like set the app uses. There is no separate Deals page: **Sales funnel is the one place for the
whole sales motion**, as six tabs of `/admin/crm` (`?tab=`): Funnel, Prospects, Leads,
Deals (`transactions`, rendered by `DealsView` with `embedded`; the only deal table, see below; Doc requests are `?sub=docs`),
People (Contacts, with Agents at `?sub=agents`) and Playbook. Old `?tab=contacts|agents|docs` links still resolve. The Funnel tab's
**Do today** lists everything due across prospects, leads and deals, plus open deals with no next date, and each funnel
bar shows the share of prospects that moved on to the next stage (Lost left out). The app's
Sales tab (`(tabs)/sales.tsx`, `?view=`) has the same set, with `components/salesFunnel.tsx` for the outbound half.
`/admin/deals` only redirects (old links, notifications), `(tabs)/deals` and `crm/index` redirect into `/sales`, and the
record editors still live at `/admin/deals/[id]`, `/leads/[id]`, `/contacts/[id]`. `/admin/properties` keeps Listings and Verification together
(`?tab=` preselects). That consolidation is deliberate.

Metrics and Business plan (`/admin/metrics`, `/admin/plan`) are static reference material tied to the
original business-plan document. They're intentionally **not in the sidebar nav** (routes still work,
reachable by URL) — day-to-day ERP use doesn't need them front and center. Setup lives in the sidebar
footer, not the main nav, for the same reason: it's a utility you check when something looks wrong, not
part of the daily flow.

### Named accounts and the activity trail (migration 012)

The admin runs on named accounts (`admin_users`: Chethan and Sanjog; Ranjith's account was deleted in Dec 2026), and they have the same access apart from WhatsApp and Instagram (see `lib/social.ts`). `create-admin-users.js` takes `--only=<email>` so a reset can touch one account.
Passwords are stored as scrypt hashes, created by `node scripts/create-admin-users.js <file-outside-repo>`
(add `--reset` to issue new ones). The script writes plaintext only to that file, never into the repo. A
session token is `<expiry>.<userId>.<hmac>`, and `currentUser()` in `lib/auth.ts` resolves it to an active
account. Once any named account exists, the old shared `ADMIN_EMAIL`/`ADMIN_PASSWORD` login is refused,
along with every token issued under it.

**Attribution is automatic.** `insert`/`update`/`remove` in `lib/db.ts` stamp `created_by`/`updated_by`/
`updated_at` and write `activity_log` (who, what, and for updates the changed fields old → new) for every
table in `AUDITED` (`lib/activity.ts`). A new ERP table gets this for free if it's added there and written
through those helpers. Writes that bypass them (documents, site content, media, the Google connection) call
`logActivity()` themselves. Public writes (website enquiries) are attributed to "Website".

**Meetings** (`meetings` table, `/api/meetings`) record in-person meetings, site visits, calls, video calls
and discussions, each optionally linked to a listing, deal, task or lead. When Google is connected, new
meetings go on the shared calendar, and video calls get a Meet link. Edits and cancellations update the
event. The old `transactions.meetings` JSON array was copied into this table by 012 and is no longer written.

**Google is one company account.** `info@bhumiestates.in` (override with `GOOGLE_WORKSPACE_EMAIL`), shared
by everyone. The OAuth callback refuses and revokes any other Google account. `google_auth` records who
connected it. In Drive, listings, deals and verification cases each get their own folder, found by an
`appProperties` tag rather than by name, so renaming a listing renames its folder. Each folder has category
subfolders (Title deed, EC, …). Notes, meetings and tasks are filed in month folders. A folder is created
as soon as a listing or deal is created (`after()` in the POST routes).

**Gmail, Meet and Sheets (migration 013)** use the same connection, and the scopes are listed in
`SERVICE_SCOPES` (`lib/google.ts`). `/api/admin/google/status` reports each service and flags any missing
ones. A connection made before a scope was added needs a reconnect. What each service does:
- **Gmail** (`lib/gmail.ts`, `/api/email`) — send only (`gmail.send`). It sends from info@ with the sender's
  name in the display name, attaches ERP documents up to 18 MB, and logs each email in `emails`
  against its record.
- **Meet** (`lib/meet.ts`) — `/api/meet/instant` opens a room for a call happening now and logs it as a
  video-call meeting. `/api/meetings/:id/attendance` reads participants, recordings and transcripts.
- **Sheets** (`lib/sheets.ts`) — keeps a one-way mirror spreadsheet, "Bhumi Estates ERP — Register", with
  one tab per record type, written RAW. It re-syncs after a change if it's more than 10 minutes stale
  (via `after()` in `logActivity`), on demand (`POST /api/sheets`), and daily from Vercel Cron
  (`/api/cron/sheets`, which needs `CRON_SECRET`). It needs no scope beyond `drive.file`.

### Leads, contacts and matching (migration 015)

**A lead is a person's requirement; a contact is the person.** `contacts` holds everyone (buyers, sellers,
landowners, brokers, lawyers), deduplicated by `phone_norm`: digits with the 91 prefix, computed by
`normPhone()` in `lib/contacts.ts` and by the `bhumi_phone_norm()` SQL function, which must agree.
`ensureContact()` finds or creates a person by phone, then email, then an exact name when neither is given.
Website enquiries, advisor-added leads and deal parties (`partyContacts()` in `lib/transactions.ts`) all go
through it, so one person keeps one card. `leads.contact_id` is the lead's person, and
`transactions.buyer_/seller_contact_id` are a deal's. `contact_links` tags a contact on any other record
with a role. Editing a contact's name, phone or email mirrors onto their leads and open deals.

**Lead stages:** New → Contacted → Qualified → Visit (shown as "Site visit") → Negotiation, then Converted /
Lost / Nurture. `Closed` is a pre-015 value that is read but never written. `PATCH /api/leads?id&stage` is
kept in that exact shape because installed app builds call it. `POST /api/leads/:id/convert` opens a deal
through `createTransaction()`, the same function `POST /api/transactions` uses. It can take a second lead
(e.g. the seller lead for a buyer) and marks both Converted. `lead_properties` records which listings were
shown to which lead, with status and feedback. Every change to it is logged on the lead.

**Matching** (`lib/matching.ts`, `GET /api/matches`) is a transparent score over three things: type, place
words and price vs budget. Each point carries a reason string the UI shows, so keep it explainable rather
than clever. Only live rows are matched, never the seed fallback.

Before 015 is applied the app still works. Pre-015 features are unaffected, and new writes fail with
`schemaHint()`'s "apply migration 015" message. `contactsReady()` probes once per process and retries until
the table appears. The web lead and contact pages are `/admin/deals/leads/[id]` and
`/admin/deals/contacts/[id]`, and the app has `lead/[id]` and `contact/[id]`. The shared panels are in
`components/erp/leadPanels.tsx` and `contacts.tsx`, and in `mobile/src/components/` under the same names.
New records can take files before they have an id (`PendingDocs` on web, `PendingFiles` in the app). The
files upload straight after the save through `uploadAll()` (`components/erp/documents.tsx`,
`mobile/src/lib/documents.ts`), which never throws: the record is already saved, so a failed file is
reported and the screen carries on to the record. Never put an upload in the same `try` as the create,
or a retry makes the record twice.

### The ERP assistant (`/admin/assistant`)

A chat that runs the ERP from plain language: add listings, leads, deals, contacts and agents, link people with
commission terms, log tasks, notes and meetings, read and file documents, and answer questions from the data.
`app/api/assistant/route.ts` is a manual, streaming tool loop on `claude-opus-5` with adaptive thinking and
`fallbacks: 'default'` (beta `server-side-fallback-2026-07-01`), sending server-sent events to the page. The
tools (`lib/assistant/tools.ts`) **only call the ERP's own `/api/*` routes**, with the signed-in person's cookie
or bearer token forwarded. So the assistant can't do anything that person couldn't, and every write gets the
same validation, Drive folders, Calendar events and activity trail. Add a capability by adding a route first,
then a tool that calls it. Tool inputs stream eagerly, so `validateInput()` checks each one against its schema
before it runs. Deletes need `confirmed: true`, which the prompt reserves for an explicit request.

The browser keeps the conversation (localStorage) and sends it whole each turn. Files the user attaches are
uploaded through the normal two-step document upload as `general`. `read_document` uploads a copy to
Anthropic's Files API (seven-day expiry), so the history carries a `file_id`, not bytes (Vercel caps request
bodies at 4.5 MB). `attach_document` refiles the document with `PATCH /api/documents/:id`, and a Drive file
moves to the record's folder. It needs `ANTHROPIC_API_KEY`; without it the page reports that and nothing else
breaks. The system prompt is `lib/assistant/prompt.ts`. It is cached, and the date and user go in a second,
uncached block.

**Property Register.** `lib/data/property-register.ts` holds the team's six owner-stated properties
(P001–P006). `lib/register.ts` maps each one to a listing, and `/api/properties/register` previews them or
imports them. Imports are always `Draft` and never overwrite an existing code. They can be run from the
Listings page button or from the assistant.

### Team messages, voice and WhatsApp (migrations 017–018)

**Messages** (`lib/messages.ts`, `/api/messages`, app `chat/`, web `/admin/messages`): one team room
(`conversations.key = 'team'`) plus a direct conversation per pair (`dm:<id>:<id>`, created on first send).
Addressed as `'team'`, `'user:<id>'` or a conversation id. Not in the activity trail. Threads poll every 4 s
while open. Alerts: iPhone gets Web Push instantly; Android picks new messages up in the background check
(`checkMessages` in `mobile/src/lib/notify.ts`, via `GET /api/messages?since=`), which Android runs roughly
every 15 minutes. There is no FCM, so Android can't get instant pushes.

**iPhone push** (`lib/webpush.ts`, 017): the home-screen web app subscribes through `mobile/public/sw.js`.
Team updates push from `logActivity`; timed reminders come from `/api/cron/reminders`, which pg_cron calls
every 5 minutes with a key kept in `app_secrets`. VAPID keys are generated on first use and stored there too.

**Voice and sharing need native modules** (`expo-speech-recognition`, `expo-share-intent`, `expo-clipboard`),
so they only work in APKs built after they were added. The JS loads them only after checking with
`requireOptionalNativeModule` (`lib/voice.ts`, `lib/clipboard.ts`), so OTA updates stay safe on older APKs,
which just don't show the mic or paste buttons. Keep the app `version` at 1.0.0 unless you mean to cut old
APKs off from updates: the runtime version follows it. On the web export, voice uses the Web Speech API.
A WhatsApp message shared into the app, pasted, or dictated reaches the assistant marked `[Forwarded from
WhatsApp]` or `[Voice]`; `lib/assistant/prompt.ts` tells it how to handle each.

### Free mode and the Claude connector (migration 019)

The in-app AI assistant runs on Claude when `ANTHROPIC_API_KEY` is set on Vercel (API billing, separate from any Claude
subscription). **Free alternative:** set `ASSISTANT_API_KEY` (a Google AI Studio key works; `GEMINI_API_KEY` is also read)
and the same assistant, tools and screens run on any OpenAI-compatible chat endpoint instead: `ASSISTANT_BASE_URL`
(default Gemini's `https://generativelanguage.googleapis.com/v1beta/openai`) and `ASSISTANT_MODEL` (a comma-separated
list, tried in order; default `gemini-flash-latest,gemini-flash-lite-latest`). A model that answers 503/429/404 is skipped for a
while and the next one is used, and a connection that stalls for 40 s ends in an error instead of a spinner. Groq, OpenRouter, or a self-hosted Ollama/OpenJarvis server work too. Claude wins when both keys
are set. `lib/assistant/compat.ts` translates the Anthropic-shaped history to chat-completions and back, so the clients
don't change; documents are re-sent as base64 each turn (history carries `erp-doc:<id>` in the file_id slot), and
`forAnthropic()` cleans a compat-started chat before Claude sees it. Free tiers may let the provider read prompts, so
`lib/assistant/pseudonyms.ts` swaps every phone number and email for a placeholder (`[phone-1a2b3c4d]`) before anything is sent
and puts the real value back in tool arguments and in the streamed reply; unfiled WhatsApp media is never sent to a compat
model. Names and message text still reach it, so this reduces the exposure but does not make a free tier private. Use a
billed Google project (Paid Services terms) if that matters. Groq's free token-per-minute budget is smaller than the
~12K tokens of tool definitions every request carries, so it does not fit unless the tool list is trimmed.
`GET /api/assistant` reports `{ configured }` and `/api/health` reports `assistant.{configured, provider}`.
Without the key, the assistant screen on the app and the web **becomes quick capture**. Pasted, shared, typed
or dictated text goes to `lib/whatsapp/parse.ts`, a dependency-free reader of Bengaluru broker shorthand
(acres/guntas, rates per acre/gunta/sq ft, crore/lakh/full rupees, khata, conversion, approvals, facing, road,
survey no., localities → zone/corridor, sender and phone, buyer requirements → leads, multi-property posts).
`/api/whatsapp` parses (with suggested `BLR-<P|R|V|C|W>-<yy><nn>` codes, look-alike listings and any existing
contact) and saves through the ERP's own routes via `lib/erp-call.ts`. The review cards are
`mobile/src/components/whatsappImport.tsx` and `components/erp/WhatsAppImport.tsx`. **Run
`npx tsx scripts/test-whatsapp-parser.ts` after touching the parser, and add a case for any post it misreads.**

**Claude connector** (`app/api/mcp/[token]`, `lib/connector.ts`): a stateless Streamable-HTTP MCP server, so each
person's own Claude app (their subscription) can use the ERP as a custom connector. Profile → Claude connector
issues a per-person secret link (only its SHA-256 is stored; revocable). It exposes the assistant's own tools
(`lib/assistant/tools.ts`) and runs them as that person through the ERP routes, with a 15-minute session.
`read_document` returns file bytes inline (no Files API). Hand-rolled JSON-RPC (initialize, tools/list,
tools/call, ping), deliberately with no MCP SDK dependency.

### WhatsApp capture, phase 0 (migration 025)

The spec is `docs/specs/` (untracked); `zero-cost-operating-plan.md` overrides the big spec: everything runs on the
existing Claude Pro subscription, with **no Anthropic API key and nothing paid**. `lib/capture.ts` is the one way
messages get in: `ingest()` applies the Personal list (`capture_rules`) **before** anything is stored, queues business
threads, and holds unknown ones (never handed to Claude, deleted after 7 days). Sources: an uploaded WhatsApp "Export
chat" (`parseExport()`, Android and iPhone formats, `.zip` read in the browser; `scripts/test-capture-export.ts`),
`POST /api/capture {action:'share'}` from the app, and Meta's webhook at `/api/wa/webhook` (needs `WA_VERIFY_TOKEN`
and `META_APP_SECRET`; it never sends, so Meta never bills). Claude files the queue through the connector tools
`capture_next_batch` / `capture_finish_batch` (in `lib/assistant/tools.ts`), from a Claude Pro scheduled task or any
chat ("file my WhatsApp inbox"). Batches are sized under Claude Code's tool-result limit and leased for 30 minutes.
The web page is `/admin/inbox`.

**Meta's WhatsApp API is the main route.** The Inbox's "Connect WhatsApp" card runs Meta Embedded Signup with
coexistence (`components/erp/ConnectWhatsApp.tsx`, `/api/wa/signup`, `lib/wa.ts`, migration 026 `wa_accounts`), so the
number keeps working in the WhatsApp Business app while `/api/wa/webhook` receives `messages`, `smb_message_echoes`
and `history`. Business-chat media is downloaded into Documents (category WhatsApp; `media_ref` becomes `doc:<id>`);
held chats' media is not fetched. Env: `META_APP_ID`, `META_APP_SECRET`, `WA_CONFIG_ID`, `WA_VERIFY_TOKEN`, optional
`GRAPH_VERSION`. The API cannot read existing groups. An Android notification reader was built and removed at the
owner's request; do not bring it back. Not built yet: the app screens for Inbox and Instagram.

**Direct number (no GST needed).** A number registered straight on the Cloud API, owned by the Bhumi Estates portfolio, works without Embedded Signup or Tech Provider status: set `WA_PHONE_NUMBER_ID`, `WA_WABA_ID` and `WA_ACCESS_TOKEN` (permanent system-user token) on Vercel, and `ensureDirectAccount()` (`lib/wa.ts`) upserts it into `wa_accounts` and subscribes its WABA to the webhook on first use. Such a number cannot also be in the WhatsApp phone app.

**WhatsApp from Claude.** Connector tools `wa_list_chats`, `wa_read_chat`, `wa_search` (read-only, business chats
only) and `wa_send_message` (`POST /api/wa/send`, needs `confirmed: true`, only within Meta's 24-hour window; the
only path that sends through Meta). `lib/assistant/prompt.ts` tells Claude to show the text and send only when told.

**Instagram (migration 027, `lib/instagram.ts`, `/admin/instagram`).** Instagram API with **Unified Login** — Meta
does not offer new apps the older "Instagram login" (graph.instagram.com, IG_APP_ID/SECRET), so do not go back to it.
Connect opens `facebook.com/dialog/oauth` with `config_id=IG_CONFIG_ID` and `prompt=login` ("Continue with
Instagram"; no Facebook Page, but the account must be in the Bhumi Estates business portfolio and an Instagram Tester
on the app). `/api/ig/callback` (signed `state`, falling back to the session) exchanges the code with
`META_APP_ID`/`META_APP_SECRET` for a system-user token that never expires, finds the account with
`/me/assigned_instagram_accounts` (`/me` is the system user, so every call uses the account id) and subscribes it to
webhooks. All calls go to graph.facebook.com v27.0. The Meta app is "Bhumi ERP" (1449825049998639), owned by the
Bhumi Estates portfolio. Webhooks need the app Live, comment webhooks and DMs to non-testers need App Review, and App
Review needs Business Verification (waiting on GST); until then posting, stats and polled comments work. Posts are
`ig_posts` drafts (photo, carousel of 2–10, or reel from public https URLs) that publish only on approval
(`POST /api/ig {action:'approve'}`, or `ig_approve_post` with `confirmed: true`); a future `scheduled_at` makes it
`scheduled` and `/api/cron/reminders` publishes it (`publishDue()`). `/api/ig/webhook` turns comments and DMs into
Inbox threads with `channel = 'instagram'` (migration 028; `ext_id` is the sender's Instagram id, the thread key is
`ig:<id>`, and DM titles carry the @username when Meta returns it). From Claude: `ig_create_post` also takes
`document_ids` (photos in Documents, made public via `publishImage`), `ig_insights` (`GET /api/ig?insights=1`) reads
followers and recent posts' likes and comments, and `ig_reply` (`POST /api/ig {action:'reply', message_id,
confirmed:true}`) answers a DM or comment; a sent reply is stored as `ig:`/`igc:<id>` so the echo is not a duplicate.
Env: `IG_APP_ID`, `IG_APP_SECRET`, optional `IG_VERIFY_TOKEN` (else `WA_VERIFY_TOKEN`). Sanjog's setup and usage
manual is `docs/Bhumi_WhatsApp_Instagram_Manual_for_Sanjog.pdf` (untracked, like the rest of `docs/`).

**WhatsApp and Instagram are Sanjog's alone (`lib/social.ts`).** `canUseSocial(user)` is true only for
`sanjog@bhumiestates.in` (override: `SOCIAL_ACCESS_EMAILS`). `assertSocial()` guards `/api/capture`, `/api/wa/signup`,
`/api/wa/send` and `/api/ig`; the Inbox and Instagram pages redirect anyone else, the nav hides them, `toolsFor(user)`
drops `wa_`/`ig_`/`capture_` tools from the assistant and the connector, and `stripSocial()` removes such tool turns from
a history someone else sends. Unfiled WhatsApp media (`isPrivateDoc`: category WhatsApp, entity_type general) is hidden
from everyone else's Documents, search, email attachments, `read_document` and `publishImage`; once filed on a record it
is shared. Activity entries of type `capture`/`instagram` are hidden from the others' Team activity and kept out of
notifications, pushes and the Sheets mirror. Records Claude files from chats (leads, contacts, deals) stay shared.
Instagram photos taken from Documents go to the public `media` bucket under `instagram/` with no Media library row.
Webhooks, the IG callback (checks the state's user) and cron stay user-less.

**Meta details learned the hard way.** Coexistence needs the app to be a **Tech Provider** (Business Verification +
App Review for `whatsapp_business_messaging`/`_management`); until then Embedded Signup fails. After linking,
`connectAccount` asks for `smb_app_state_sync` (saved contacts → `wa_contacts`, migration 029, used for chat titles and
the Personal list) then `history`, each allowed once within 24 h. The webhook also handles history error 2593109
(sharing declined), `account_update` PARTNER_REMOVED and `account_offboarded`. Instagram needs a per-account
`POST /v27.0/<ig_id>/subscribed_apps` after login (done in `connect()`), comment webhooks need Advanced Access so
`pollComments()` reads recent posts' comments from the reminders job, and webhook signatures are accepted with either
secret (`lib/meta-signed.ts`). Meta's deauthorize and data-deletion callbacks are `/api/meta/deauthorize` and
`/api/meta/data-deletion` (signed_request).

### Deals and money, Phase 1 (migration 032)

`lib/finance.ts` is the money engine: gross commission from `transactions.commission_type/value` (Percentage of
`deal_value_cr`, or Flat in lakh), each agent's share from `contact_links.share_type/value` with TDS s.194H, expenses,
invoices and payments, net to Bhumi. **Statutory rates (GST 18, TDS 194H 2, TDS 194-IA 1 at ₹50 L, Karnataka stamp duty 5
+ cess 10% + surcharge 3%/2% of duty, registration 1) were confirmed by the firm's CA in Dec 2026** and are editable: built-in
defaults in `BUILT_IN`, overridden by `finance_rates` rows (migration 033, `/api/rates`, Claude tool `finance_rates`),
loaded by `loadRates()` (30 s cache). Every result returns the rates used. Routes: `/api/transactions/[id]/room` (offers, milestones seeded from
`MILESTONES`, finance), `/api/expenses`, `/api/invoices` (Draft → Issued → Part paid → Paid, numbers
`BE/<FY>/0001`, CGST+SGST in Karnataka else IGST, `?summary=1` receivables), `/api/approvals` (the requester can
never decide), `/api/calc/stamp-duty`. Claude tools: `deal_room`, `log_offer`, `update_milestone`,
`add_expense`, `invoices`, `approvals`, `stamp_duty`. No screens yet: the backend is used through Claude.

### Inventory truth, Phase 2 (migration 034)

Every fact about a listing is one row in `property_facts` (`kind`: survey, chain, mandate, opinion, price; `data` JSON).
`lib/inventory.ts` cleans each kind and derives the rest: RTC-vs-sale extent mismatches, title-chain gaps and years covered,
mandate days left, a 0–100 quality score listing what is missing (`ready_to_go_live` at 70+ and not Red), and a
red/amber/green risk with reasons. `/api/inventory` (GET `?property_id=`, POST a fact, DELETE `?id=`), Claude tool
`listing_dossier`. Advisory: it does not block Go live. No screens yet.

### Market, growth and the agent layer, Phases 3–6 (migration 035)

Backend only, used through Claude. `lib/insights.ts` computes everything read-only from ERP data, each result with its
reasons: lead score 0–100 (`leadScore`), morning brief, market stats and pricing from `comps`, lost-deal analysis, owner
report (no buyer names), pitch pack, portal listing text, advisor leaderboard against `targets`, associate leaderboard,
JV model and feasibility screens. `GET /api/insights?kind=` serves them; `/api/calc/dev` the two calculators. Plain tables
go through `lib/crud.ts` (`comps`, `map_shapes` as GeoJSON, `tracker_items` for approvals/projects/outdoor/compliance,
`kyc_records` with the number kept masked, `targets` via PUT), `/api/checkins` records a position and the distance to a
parcel, `/api/export?kind=tally|audit` gives CSVs. Associates: click-to-accept agreement (`lib/agreement.ts`, bump
`AGREEMENT_VERSION` when the wording changes, the text is a draft for the firm's lawyer) at `/api/partner/agreement`,
and client registration at `/api/partner/registrations` (first to register a phone owns it for 90 days; a client already
in our records is refused; needs the agreement accepted). The team settles registrations and records RERA/KYC at
`/api/registrations`. Claude tools: `insights`, `workbench`, `dev_calc`, `associate_registrations`, `check_in`.
Comps are logged by hand (no free Kaveri API); parcel/zone layers are drawn by the team. Not built: two-factor sign-in
(K3), the client portal (K5), and screens for any of this.

### Bhumi Associates: co-brokers with a login (migration 031)

Outside co-brokers sign in to a separate portal at `/partner` (`components/partner/Portal.tsx`, API `/api/partner/*`).
An associate is an agent contact plus an `associate_accounts` row (email, scrypt hash, status invited/active/suspended,
one-time invite whose SHA-256 is stored, 7-day expiry). Access is per record: `contact_links.portal = true` with
`side` 'Buyer side' or 'Seller side', on a property or transaction only. The team manages it at `/admin/associates`
(`/api/associates`: invite, resend, suspend, reinstate, remove, grant, revoke); invites email from info@ when Gmail is
connected, and the link is always shown once to copy. **Isolation is the design:** the portal session is its own cookie
(`bhumi_associate`) holding a `signPayload` token with `k:'associate'`, which neither `proxy.ts` nor
`currentUser()` accepts, and the portal never calls admin routes. Every portal handler runs `requireAssociate()` then
`grantFor()`; a record they were not given is a 404. `propertyView`/`transactionView`/`termsView` in
`lib/associates.ts` are the only way record data reaches them: their side's client only, never the other party, the
firm's commission, advisor, risk notes or internal notes. Their notes and uploads go into `notes`/`documents` with
`associate_contact_id` (uploads only under `associate/<contact>/`, 25 MB, document and image types), so the team sees
them on the record and in Team activity, and the associate sees only their own. Add a field to what associates see
only by adding it to those serializers.

### The Property Register is kept in Listings (migration 020)

`lib/data/property-register.ts` is the team's register (P001…). `lib/register-sync.ts` keeps a listing for each entry,
with the entry id as its code. Missing entries are added as **Draft**. When the register changes, the listing's
particulars follow, but only fields that still hold what the sync last wrote (`register_snapshot`), so hand edits
survive. It never touches status, photo, featured or code. Going live is always one deliberate tap ("Go live"
with a confirmation, on the listing and on draft cards, app and web). **It no longer runs automatically**: the register is empty and the reminders job, daily cron and Listings
page load do not call it (it re-created deleted P001–P006 every 5 minutes). It runs only on
`POST /api/properties/register` and the assistant's `property_register` import. Do not re-add an automatic call. `/api/health` reports `register: { entries, listed }` and a probe per recent migration
(`schema.migrations`).

### Documents never pass through the server

`/api/documents` is a two-step upload. `action: 'start'` returns a destination. With Google Drive connected
(and the grant including `drive.file`) that is a Drive resumable session, and the file lands in
`Bhumi Estates ERP / <Listings|Notes|Transactions…> / <record label>`. Otherwise it is a signed upload URL
into the private `documents` bucket. The client PUTs the bytes there directly, then calls `action: 'record'`.
The record step re-checks that the file exists. Doing it this way keeps scanned deeds clear of the host's
request-body limit. Bucket files are opened through ten-minute signed URLs, and the bucket is never public.
Deleting a Drive document sends the file to Drive's trash. A Drive file that was only *linked* is unlinked
and never touched. The same Google connection serves Calendar/Meet and Drive, so a connection made before
Drive was added needs redoing (`/api/admin/google/status` reports `drive`).

### The mobile app (`mobile/`)

This is an Expo Router app that talks to the same API with `Authorization: Bearer`. An app login sends
`client: 'app'` and gets a 30-day token; the web cookie stays at 8 hours. It connects Google through
`POST /api/admin/google/connect`, which returns a five-minute signed link. The OAuth `state` is a signed
purpose token, so the callback works from a phone browser that has no admin cookie, and it redirects back
to `bhumiadmin://google`. Builds go through EAS (`preview` profile → APK). JS-only changes can ship as an
OTA update with `eas update --channel preview`.

**iPhone gets the same app as a home-screen web app, not an App Store build** (that needs a paid Apple
Developer account). `node scripts/build-pwa.js` exports `mobile/` for the web into `public/app/`, which is
**committed** and served at `/app` (SPA fallback rewrites in `next.config.js`); install is Safari → Share →
Add to Home Screen. The export does not rebuild itself: after changing `mobile/`, re-run the script and
commit `public/app/`, or iPhones keep the old version. On web the app calls the API on its own origin, and
local notifications and background refresh are native-only. Anything native-only must be guarded with
`Platform.OS`, including hooks: an unguarded `expo-notifications` call blanked the whole web app once.
`Alert.alert` is a no-op in react-native-web, so `src/lib/webAlert.ts` (imported by the root layout) maps it
onto `window.alert`/`confirm`/`prompt` on web; without it every "Delete this?" button on iPhone did nothing.
The app has the same agents (`components/agents.tsx`, the Deals → Agents tab, the agent profile on
`contact/[id]`), search (`search.tsx`) and assistant (`assistant.tsx`, streamed over XHR because React Native's
fetch can't read a body incrementally) as the web admin. `public/app/assets/node_modules/` holds the icon font and is re-included in `.gitignore` on purpose.
`mobile/app.json` also carries the iOS config (bundle id, usage strings) for a future `eas build -p ios`.

## Conventions

Design tokens are in `app/globals.css`, component styles in `app/components.css`. Add new utilities to
`components.css`; do not rename existing tokens.

**The `--navy*` tokens are green** (`--navy: #0E3B2E`), and `--green*` are aliases pointing back at them.
The names are historical — the palette changed, the token names did not. Read the value, not the name.

**`:root` also carries a UI type scale, a motion-duration scale and a z-index scale** — `--text-2xs` through
`--text-2xl`, `--duration-fast`/`--duration`/`--duration-slow`, and `--z-subnav` through `--z-skip-link`.
These were extracted from values already in use across both stylesheets (colors, radii and shadows were
already tokenized; font sizes, transition durations and z-index were not). Pick the nearest existing step
for new UI text, transitions and stacking contexts rather than writing another one-off `rem`/`s`/number —
that scatter is exactly what these three scales replace. They cover the *shared* component surface (buttons,
badges, forms, chips, tables, toast/modal/drawer, the admin dashboard's cards and stat tiles) — page-specific
marketing sections in `components.css` (hero, pillars, footer, pricing, etc.) were left on their original
literal values and are not part of this scale.

`--header-h` must stay defined on `:root`. The homepage hero is a *sibling* of the header and pulls itself up
by that value; scoping it to `.siteHeader` leaves a strip of page background above the hero video.

Public-page structured data goes through `lib/jsonld.ts` (`jsonLd()` escapes `<`; `siteUrl` is the www
host). Fonts are self-hosted by `next/font` in `app/layout.tsx` and exposed as `--font-fraunces`,
`--font-inter` and `--font-jetbrains`, which the `--serif`/`--sans`/`--mono` tokens read; do not add a
Google Fonts `@import`. A URL the server fetches for a user (`source_url`) is checked inside the
connection's own DNS lookup (`fetchSourceUrl` in `lib/assistant/tools.ts`), and a value passed to
`.ilike()` goes through `likeExact()` (`lib/supabase.ts`) so `_` and `%` match only themselves.

Copy, corridor data, case studies and insights live in `lib/content/`, separated from components. Domain
content reflects Karnataka practice as of August 2026 — verify anything before using it in external-facing
material.

## Watch out

**`README.md` is substantially out of date.** Its route table still lists `/verification`,
`/property-types`, `/services`, `/corridors`, `/portfolio`, `/tools`, `/checklist` and `/large-land-parcels`,
none of which exist; the site was restructured down to `/`, `/property-consultancy` (+2 children),
`/branding-advertising`, `/marketplace`, `/insights`, `/contact`, `/privacy`, `/terms`. It also gives the
wrong `--navy` value and stops at migration 005. Trust the tree over the README.

`Bhumi LOGO/` and a WhatsApp chat export (it contains customer phone numbers) sit in the repo root. They are
listed in `.gitignore` so they can't be committed by accident. Still, check what `git add` picks up before committing.

## Claude Code agents, skills and commands

`.claude/agents`, `.claude/skills` and `.claude/commands` hold a curated, markdown-only subset of ECC
(Everything Claude Code, MIT). `.claude/ECC.md` lists what is there and where it came from. Its commands are
prefixed `ecc-` (`/ecc-plan`, `/ecc-code-review`, …). Where its generic advice (eslint, test runners, other
migration flows) disagrees with this file, this file wins. Never run ECC's hooks or `npx ecc-universal setup`.
