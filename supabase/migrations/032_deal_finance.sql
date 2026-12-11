-- ═══════════════════════════════════════════════════════════
-- 032 — Deals and money: offers, the deal room, expenses, invoices,
--       receivables and approvals (Phase 1)
--
-- deal_offers       every offer and counter on a deal, in order
-- deal_milestones   the deal room's road to registration (seeded per deal
--                   from a template in lib/finance.ts)
-- deal_expenses     what a deal or a listing cost us (site visits, legal,
--                   marketing, travel), for its profit and loss
-- invoices          commission invoices with GST, numbered per financial
--                   year (BE/2026-27/0001)
-- invoice_payments  money received against an invoice, with the TDS the
--                   payer deducted
-- approvals         anything that needs a second person's yes: a discount,
--                   a commission split, an expense, going live
-- ═══════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS deal_offers (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id  UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  party           TEXT NOT NULL CHECK (party IN ('Buyer', 'Seller')),
  kind            TEXT NOT NULL DEFAULT 'Offer' CHECK (kind IN ('Offer', 'Counter', 'Accepted', 'Rejected', 'Withdrawn')),
  amount_cr       NUMERIC,
  terms           TEXT NOT NULL DEFAULT '',
  valid_until     DATE,
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_deal_offers_deal ON deal_offers(transaction_id, created_at);

CREATE TABLE IF NOT EXISTS deal_milestones (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id  UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  key             TEXT NOT NULL,
  label           TEXT NOT NULL,
  sort            INT  NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Done', 'Skipped')),
  due_on          DATE,
  done_at         TIMESTAMPTZ,
  note            TEXT NOT NULL DEFAULT '',
  updated_by      TEXT NOT NULL DEFAULT '',
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, key)
);

CREATE TABLE IF NOT EXISTS deal_expenses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id  UUID REFERENCES transactions(id) ON DELETE SET NULL,
  property_id     UUID REFERENCES properties(id) ON DELETE SET NULL,
  category        TEXT NOT NULL DEFAULT 'Other',
  amount_inr      NUMERIC NOT NULL CHECK (amount_inr >= 0),
  spent_on        DATE NOT NULL DEFAULT CURRENT_DATE,
  vendor          TEXT NOT NULL DEFAULT '',
  note            TEXT NOT NULL DEFAULT '',
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_deal_expenses_deal ON deal_expenses(transaction_id);
CREATE INDEX IF NOT EXISTS idx_deal_expenses_property ON deal_expenses(property_id);

CREATE TABLE IF NOT EXISTS invoices (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number          TEXT NOT NULL UNIQUE,
  transaction_id  UUID REFERENCES transactions(id) ON DELETE SET NULL,
  contact_id      UUID REFERENCES contacts(id) ON DELETE SET NULL,
  bill_to_name    TEXT NOT NULL,
  bill_to_gstin   TEXT NOT NULL DEFAULT '',
  bill_to_address TEXT NOT NULL DEFAULT '',
  place_of_supply TEXT NOT NULL DEFAULT 'Karnataka',
  description     TEXT NOT NULL DEFAULT '',
  sac             TEXT NOT NULL DEFAULT '997221',
  taxable_inr     NUMERIC NOT NULL CHECK (taxable_inr >= 0),
  gst_rate        NUMERIC NOT NULL DEFAULT 18,
  cgst_inr        NUMERIC NOT NULL DEFAULT 0,
  sgst_inr        NUMERIC NOT NULL DEFAULT 0,
  igst_inr        NUMERIC NOT NULL DEFAULT 0,
  total_inr       NUMERIC NOT NULL,
  issue_date      DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date        DATE,
  status          TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Issued', 'Part paid', 'Paid', 'Cancelled')),
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_invoices_deal ON invoices(transaction_id);

CREATE TABLE IF NOT EXISTS invoice_payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount_inr      NUMERIC NOT NULL CHECK (amount_inr >= 0),
  tds_inr         NUMERIC NOT NULL DEFAULT 0 CHECK (tds_inr >= 0),
  received_on     DATE NOT NULL DEFAULT CURRENT_DATE,
  mode            TEXT NOT NULL DEFAULT '',
  reference       TEXT NOT NULL DEFAULT '',
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice ON invoice_payments(invoice_id);

CREATE TABLE IF NOT EXISTS approvals (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            TEXT NOT NULL CHECK (kind IN ('Discount', 'Commission', 'Expense', 'Go live', 'Other')),
  entity_type     TEXT NOT NULL DEFAULT 'general',
  entity_id       TEXT,
  entity_label    TEXT NOT NULL DEFAULT '',
  summary         TEXT NOT NULL,
  amount_inr      NUMERIC,
  status          TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  requested_by    TEXT NOT NULL,
  requested_by_id UUID,
  decided_by      TEXT NOT NULL DEFAULT '',
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approvals(created_at) WHERE status = 'Pending';

ALTER TABLE deal_offers      ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_milestones  ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_expenses    ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices         ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE approvals        ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
