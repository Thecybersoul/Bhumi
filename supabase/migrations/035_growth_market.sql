-- 035 — Phases 3–6, kept compact: market comps, map shapes, associate lead registration and
-- agreement, advisor targets, geo check-ins, approvals/project/outdoor tracker, KYC records.

-- A5/H1: comparable sales the team logs (from deeds, EC, brokers). One row per sale.
CREATE TABLE IF NOT EXISTS comps (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  locality        TEXT NOT NULL,
  corridor        TEXT NOT NULL DEFAULT '',
  property_type   TEXT NOT NULL DEFAULT 'land',
  extent_guntas   NUMERIC,
  price_cr        NUMERIC,
  rate_per_sqft   NUMERIC,
  rate_per_acre_cr NUMERIC,
  source          TEXT NOT NULL DEFAULT '',
  registered_on   DATE,
  lat             NUMERIC,
  lng             NUMERIC,
  notes           TEXT NOT NULL DEFAULT '',
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comps_locality ON comps(locality, registered_on DESC);
ALTER TABLE comps ENABLE ROW LEVEL SECURITY;

-- A3/A4/H3: parcels, zones, corridors, infrastructure and competitor sites drawn once as GeoJSON.
CREATE TABLE IF NOT EXISTS map_shapes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         TEXT NOT NULL CHECK (kind IN ('parcel', 'zone', 'corridor', 'infra', 'competitor')),
  name         TEXT NOT NULL,
  property_id  UUID REFERENCES properties(id) ON DELETE CASCADE,
  geojson      JSONB NOT NULL,
  props        JSONB NOT NULL DEFAULT '{}',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_map_shapes ON map_shapes(kind, property_id);
ALTER TABLE map_shapes ENABLE ROW LEVEL SECURITY;

-- D2: RERA and KYC on the associate, and each accepted agreement version.
ALTER TABLE associate_accounts ADD COLUMN IF NOT EXISTS rera_number     TEXT NOT NULL DEFAULT '';
ALTER TABLE associate_accounts ADD COLUMN IF NOT EXISTS rera_valid_till DATE;
ALTER TABLE associate_accounts ADD COLUMN IF NOT EXISTS kyc_status      TEXT NOT NULL DEFAULT 'Pending';
CREATE TABLE IF NOT EXISTS associate_agreements (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id   UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  version      TEXT NOT NULL,
  accepted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip           TEXT NOT NULL DEFAULT '',
  user_agent   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_assoc_agreements ON associate_agreements(contact_id, accepted_at DESC);
ALTER TABLE associate_agreements ENABLE ROW LEVEL SECURITY;

-- D6: an associate registers a lead; the first to register a phone owns it for 90 days.
CREATE TABLE IF NOT EXISTS associate_registrations (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  associate_contact_id  UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  client_name           TEXT NOT NULL,
  client_phone          TEXT NOT NULL DEFAULT '',
  phone_norm            TEXT NOT NULL,
  property_id           UUID REFERENCES properties(id) ON DELETE SET NULL,
  notes                 TEXT NOT NULL DEFAULT '',
  status                TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Converted', 'Expired', 'Rejected')),
  registered_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at            TIMESTAMPTZ NOT NULL DEFAULT now() + interval '90 days'
);
CREATE INDEX IF NOT EXISTS idx_assoc_reg_phone ON associate_registrations(phone_norm, status);
CREATE INDEX IF NOT EXISTS idx_assoc_reg_assoc ON associate_registrations(associate_contact_id);
ALTER TABLE associate_registrations ENABLE ROW LEVEL SECURITY;

-- I3: monthly targets per advisor and metric.
CREATE TABLE IF NOT EXISTS targets (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person     TEXT NOT NULL,
  period     TEXT NOT NULL,
  metric     TEXT NOT NULL CHECK (metric IN ('deals_closed', 'leads_added', 'site_visits', 'commission_lakh')),
  target     NUMERIC NOT NULL,
  UNIQUE (person, period, metric)
);
ALTER TABLE targets ENABLE ROW LEVEL SECURITY;

-- I4: field check-ins with a position.
CREATE TABLE IF NOT EXISTS checkins (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person       TEXT NOT NULL,
  lat          NUMERIC NOT NULL,
  lng          NUMERIC NOT NULL,
  accuracy_m   NUMERIC,
  entity_type  TEXT NOT NULL DEFAULT 'general',
  entity_id    TEXT,
  label        TEXT NOT NULL DEFAULT '',
  distance_m   NUMERIC,
  at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_checkins ON checkins(person, at DESC);
ALTER TABLE checkins ENABLE ROW LEVEL SECURITY;

-- G3/G4/G5/F4: one tracker for approvals (conversion, plan sanction, NOCs), project milestones,
-- outdoor-advertising bookings and compliance renewals. TAT is started_on → done_on.
CREATE TABLE IF NOT EXISTS tracker_items (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         TEXT NOT NULL CHECK (kind IN ('approval', 'project', 'outdoor', 'compliance')),
  title        TEXT NOT NULL,
  property_id  UUID REFERENCES properties(id) ON DELETE SET NULL,
  authority    TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In progress', 'Blocked', 'Done')),
  started_on   DATE,
  due_on       DATE,
  done_on      DATE,
  amount_inr   NUMERIC,
  notes        TEXT NOT NULL DEFAULT '',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tracker ON tracker_items(kind, status, due_on);
ALTER TABLE tracker_items ENABLE ROW LEVEL SECURITY;

-- F5: KYC documents on file per person (number kept masked, last four only).
CREATE TABLE IF NOT EXISTS kyc_records (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id     UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  doc_type       TEXT NOT NULL CHECK (doc_type IN ('PAN', 'Aadhaar', 'Passport', 'Voter ID', 'Driving licence', 'GST', 'Other')),
  number_masked  TEXT NOT NULL DEFAULT '',
  verified       BOOLEAN NOT NULL DEFAULT false,
  verified_by    TEXT NOT NULL DEFAULT '',
  expires_on     DATE,
  document_id    UUID,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kyc ON kyc_records(contact_id);
ALTER TABLE kyc_records ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
