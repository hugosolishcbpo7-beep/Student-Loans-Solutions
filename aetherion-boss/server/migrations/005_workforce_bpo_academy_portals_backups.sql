-- Workforce Assurance, BPO operations, MCA Financing Academy, customer/employee portals, backup registry.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ───────────── Workforce Assurance ─────────────
CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid UNIQUE REFERENCES users(id),
  business_id uuid REFERENCES businesses(id),
  department_id uuid REFERENCES departments(id),
  team_id uuid REFERENCES teams(id),
  full_name text NOT NULL,
  email text,
  title text,
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time','part_time','contractor','agent')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  hire_date date,
  supervisor_employee_id uuid REFERENCES employees(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  position text,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled')),
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '16 hours'),
  EXCLUDE USING gist (employee_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'scheduled')
);
CREATE INDEX shifts_employee ON shifts (employee_id, starts_at);

CREATE TABLE availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  weekday int NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time NOT NULL, end_time time NOT NULL CHECK (end_time > start_time)
);

CREATE TABLE time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  shift_id uuid REFERENCES shifts(id),
  clock_in timestamptz NOT NULL DEFAULT now(),
  clock_out timestamptz,
  source text NOT NULL CHECK (source IN ('portal','supervisor')),
  ip text,
  note text,
  approved_by uuid REFERENCES users(id),
  CHECK (clock_out IS NULL OR clock_out > clock_in)
);
CREATE UNIQUE INDEX time_entries_one_open ON time_entries (employee_id) WHERE clock_out IS NULL;

-- ───────────── BPO operations ─────────────
CREATE TABLE bpo_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','ended')),
  default_sla_minutes int NOT NULL DEFAULT 60 CHECK (default_sla_minutes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TABLE bpo_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL REFERENCES bpo_clients(id),
  name text NOT NULL, channel text NOT NULL DEFAULT 'voice',
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE work_queues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  client_id uuid NOT NULL REFERENCES bpo_clients(id),
  campaign_id uuid REFERENCES bpo_campaigns(id),
  name text NOT NULL,
  sla_minutes int NOT NULL CHECK (sla_minutes > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE queue_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  queue_id uuid NOT NULL REFERENCES work_queues(id),
  client_id uuid NOT NULL REFERENCES bpo_clients(id),
  subject text NOT NULL,
  contact_name text, contact_phone text, contact_email text,
  priority int NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),      -- 1 = highest
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','assigned','in_progress','escalated','resolved')),
  assigned_employee_id uuid REFERENCES employees(id),
  due_at timestamptz NOT NULL,
  first_response_at timestamptz,
  resolved_at timestamptz,
  disposition text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX queue_items_pull ON queue_items (queue_id, status, priority, created_at);
CREATE TABLE queue_item_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  item_id uuid NOT NULL REFERENCES queue_items(id),
  event text NOT NULL, actor_id text, detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Users who represent a BPO client see ONLY that client's operations.
CREATE TABLE bpo_client_users (
  user_id uuid NOT NULL REFERENCES users(id),
  client_id uuid NOT NULL REFERENCES bpo_clients(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  PRIMARY KEY (user_id, client_id)
);
CREATE TABLE qa_scorecards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  client_id uuid REFERENCES bpo_clients(id),
  queue_item_id uuid REFERENCES queue_items(id),
  evaluator_user_id uuid REFERENCES users(id),
  criteria jsonb NOT NULL,                     -- [{name, weight, score 0..100}]
  score numeric(5,2) NOT NULL CHECK (score BETWEEN 0 AND 100),
  comments text, coaching_notes text,
  acknowledged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── MCA Financing Academy ─────────────
CREATE TABLE courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  business_id uuid REFERENCES businesses(id),
  title text NOT NULL, description text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  certificate_title text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  course_id uuid NOT NULL REFERENCES courses(id),
  position int NOT NULL,
  title text NOT NULL, body text NOT NULL,
  min_seconds int NOT NULL DEFAULT 0 CHECK (min_seconds >= 0),
  UNIQUE (course_id, position)
);
CREATE TABLE assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  course_id uuid NOT NULL REFERENCES courses(id),
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('quiz','exam')),
  passing_score int NOT NULL DEFAULT 80 CHECK (passing_score BETWEEN 1 AND 100),
  max_attempts int NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  time_limit_minutes int,
  questions jsonb NOT NULL                      -- [{id, prompt, options[], answer (index)}] — answers never sent to learners
);
CREATE TABLE enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  course_id uuid NOT NULL REFERENCES courses(id),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','withdrawn')),
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (course_id, user_id)
);
CREATE TABLE lesson_progress (
  enrollment_id uuid NOT NULL REFERENCES enrollments(id),
  lesson_id uuid NOT NULL REFERENCES lessons(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (enrollment_id, lesson_id)
);
CREATE TABLE assessment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  assessment_id uuid NOT NULL REFERENCES assessments(id),
  enrollment_id uuid NOT NULL REFERENCES enrollments(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  answers jsonb,
  score int,
  passed boolean
);
CREATE TABLE certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  enrollment_id uuid NOT NULL UNIQUE REFERENCES enrollments(id),
  serial text NOT NULL UNIQUE,
  recipient_name text NOT NULL, course_title text NOT NULL, score int NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  sha256 text NOT NULL
);
CREATE TRIGGER certificates_immutable BEFORE UPDATE OR DELETE ON certificates FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Portals ─────────────
CREATE TABLE portal_customers (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL UNIQUE REFERENCES leads(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE portal_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE portal_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  direction text NOT NULL CHECK (direction IN ('from_customer','to_customer')),
  sender_user_id uuid REFERENCES users(id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ───────────── Backups (platform registry) ─────────────
CREATE TABLE backup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  trigger text NOT NULL CHECK (trigger IN ('scheduled','manual','test')),
  status text NOT NULL CHECK (status IN ('running','succeeded','failed')),
  location text,
  bytes bigint,
  manifest_sha256 text,
  error text,
  verified_at timestamptz,
  verify_status text CHECK (verify_status IN ('passed','failed')),
  verify_detail jsonb
);

-- RLS
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employees','shifts','availability','time_entries','bpo_clients','bpo_campaigns','work_queues','queue_items',
     'queue_item_events','bpo_client_users','qa_scorecards','courses','lessons','assessments','enrollments','lesson_progress',
     'assessment_attempts','certificates','portal_customers','portal_invites','portal_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (app_platform() OR tenant_id = app_tenant()) WITH CHECK (app_platform() OR tenant_id = app_tenant())', t);
  END LOOP;
END $$;
ALTER TABLE backup_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE backup_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON backup_runs USING (app_platform()) WITH CHECK (app_platform());

-- Roles for new capabilities (system roles in existing tenants)
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['workforce.read','workforce.manage','bpo.read','bpo.manage','bpo.work','academy.manage','academy.learn','portal.employee','portal.manage']) p)
  WHERE key = 'tenant_admin';  -- tenant_admin never receives portal.customer or bpo.client (those narrow access)
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['workforce.read','workforce.manage','bpo.read','bpo.work','academy.learn','portal.employee','portal.manage']) p)
  WHERE key = 'manager';
UPDATE roles SET permissions = (SELECT array_agg(DISTINCT p) FROM unnest(permissions || ARRAY['bpo.work','academy.learn','portal.employee']) p)
  WHERE key = 'staff';
INSERT INTO roles (tenant_id, key, name, permissions, is_system)
  SELECT id, 'customer', 'Customer (portal)', ARRAY['portal.customer'], true FROM tenants ON CONFLICT DO NOTHING;
INSERT INTO roles (tenant_id, key, name, permissions, is_system)
  SELECT id, 'bpo_client', 'BPO client (own account only)', ARRAY['bpo.client'], true FROM tenants ON CONFLICT DO NOTHING;
INSERT INTO roles (tenant_id, key, name, permissions, is_system)
  SELECT id, 'student', 'Academy student', ARRAY['academy.learn'], true FROM tenants ON CONFLICT DO NOTHING;
