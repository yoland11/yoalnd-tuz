-- Smart booking details, visual catalog, kosha templates and versioned PDF
-- agreements. Isolated and additive: new tables only. Existing bookings,
-- reservations, preparation, finance and documents are untouched; these rows
-- describe what was agreed with the customer and link to the existing
-- inventory records by reference.

-- What the customer sees in the booking: catalog pieces (linked to an
-- inventory product/asset) and manual items, grouped by service.
CREATE TABLE IF NOT EXISTS booking_components (
  id serial PRIMARY KEY,
  booking_source varchar(10) NOT NULL,
  booking_id integer NOT NULL,
  service_group varchar(30) NOT NULL DEFAULT 'kosha',
  kind varchar(10) NOT NULL DEFAULT 'manual',
  product_id integer REFERENCES products(id) ON DELETE SET NULL,
  template_id integer,
  name text NOT NULL,
  code varchar(80),
  image_url text,
  category text,
  color text,
  size text,
  quantity numeric(12, 2) NOT NULL DEFAULT 1,
  unit_price numeric(14, 2) NOT NULL DEFAULT 0,
  unit_cost numeric(14, 2) NOT NULL DEFAULT 0,
  specs text,
  customer_note text,
  internal_note text,
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  show_in_customer_pdf boolean NOT NULL DEFAULT true,
  show_price_in_pdf boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  request_key varchar(160),
  created_by integer REFERENCES staff(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT booking_components_source_check CHECK (booking_source IN ('kosha', 'service')),
  CONSTRAINT booking_components_kind_check CHECK (kind IN ('catalog', 'manual')),
  CONSTRAINT booking_components_group_check CHECK (service_group IN ('kosha', 'photography', 'video', 'dj_sound', 'albums', 'henna_gifts', 'gifts', 'graduation', 'equipment_rental', 'extra')),
  -- A catalog piece keeps its snapshot even if the product is later deleted
  -- (product_id becomes NULL), so no constraint ties kind to product_id.
  CONSTRAINT booking_components_money_check CHECK (quantity > 0 AND unit_price >= 0 AND unit_cost >= 0)
);
CREATE INDEX IF NOT EXISTS booking_components_booking_idx ON booking_components (booking_source, booking_id, service_group, sort_order);
CREATE INDEX IF NOT EXISTS booking_components_product_idx ON booking_components (product_id);
-- A retried add (same request) creates the rows once.
CREATE UNIQUE INDEX IF NOT EXISTS booking_components_request_key_idx ON booking_components (request_key);

-- Reusable kosha designs. Components are stored as a snapshot list, so editing
-- a booking's copy never changes the template and vice versa.
CREATE TABLE IF NOT EXISTS booking_templates (
  id serial PRIMARY KEY,
  name text NOT NULL,
  category text,
  description text,
  main_image text,
  images jsonb NOT NULL DEFAULT '[]'::jsonb,
  palette jsonb NOT NULL DEFAULT '[]'::jsonb,
  components jsonb NOT NULL DEFAULT '[]'::jsonb,
  specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  default_price numeric(14, 2) NOT NULL DEFAULT 0,
  estimated_cost numeric(14, 2) NOT NULL DEFAULT 0,
  installation_notes text,
  source_booking varchar(40),
  is_active boolean NOT NULL DEFAULT true,
  created_by integer REFERENCES staff(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT booking_templates_money_check CHECK (default_price >= 0 AND estimated_cost >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_templates_name_idx ON booking_templates (lower(name));
CREATE INDEX IF NOT EXISTS booking_templates_active_idx ON booking_templates (is_active, category);

-- The agreed design: structured specifications and images, one row per booking.
CREATE TABLE IF NOT EXISTS booking_design_specs (
  id serial PRIMARY KEY,
  booking_source varchar(10) NOT NULL,
  booking_id integer NOT NULL,
  specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  images jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by integer REFERENCES staff(id) ON DELETE SET NULL,
  updated_by_name text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT booking_design_specs_source_check CHECK (booking_source IN ('kosha', 'service'))
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_design_specs_booking_idx ON booking_design_specs (booking_source, booking_id);

-- Every generated PDF is an immutable version with its own snapshot. Approval
-- records the signature on one exact version; a change makes a new version.
CREATE TABLE IF NOT EXISTS booking_agreements (
  id serial PRIMARY KEY,
  booking_source varchar(10) NOT NULL,
  booking_id integer NOT NULL,
  doc_type varchar(20) NOT NULL,
  version_no integer NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'draft',
  reason text,
  snapshot jsonb NOT NULL,
  file_url text,
  file_name text,
  file_checksum varchar(128),
  file_size integer,
  signed_file_url text,
  signed_checksum varchar(128),
  signature_url text,
  signer_name text,
  approved_at timestamp,
  approved_by integer REFERENCES staff(id) ON DELETE SET NULL,
  approved_by_name text,
  created_by integer REFERENCES staff(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT booking_agreements_source_check CHECK (booking_source IN ('kosha', 'service')),
  CONSTRAINT booking_agreements_type_check CHECK (doc_type IN ('customer', 'crew', 'warehouse')),
  CONSTRAINT booking_agreements_status_check CHECK (status IN ('draft', 'awaiting_approval', 'approved', 'superseded', 'issued')),
  CONSTRAINT booking_agreements_version_check CHECK (version_no > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_agreements_version_idx ON booking_agreements (booking_source, booking_id, doc_type, version_no);
CREATE INDEX IF NOT EXISTS booking_agreements_booking_idx ON booking_agreements (booking_source, booking_id, created_at);

-- Final installation documentation and its management review.
CREATE TABLE IF NOT EXISTS booking_execution_reports (
  id serial PRIMARY KEY,
  booking_source varchar(10) NOT NULL,
  booking_id integer NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'draft',
  photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing_components jsonb NOT NULL DEFAULT '[]'::jsonb,
  replacements text,
  notes text,
  completed_at timestamp,
  submitted_by integer REFERENCES staff(id) ON DELETE SET NULL,
  submitted_by_name text,
  submitted_at timestamp,
  reviewed_by integer REFERENCES staff(id) ON DELETE SET NULL,
  reviewed_by_name text,
  reviewed_at timestamp,
  review_note text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT booking_execution_reports_source_check CHECK (booking_source IN ('kosha', 'service')),
  CONSTRAINT booking_execution_reports_status_check CHECK (status IN ('draft', 'submitted', 'approved', 'rejected'))
);
CREATE UNIQUE INDEX IF NOT EXISTS booking_execution_reports_booking_idx ON booking_execution_reports (booking_source, booking_id);
