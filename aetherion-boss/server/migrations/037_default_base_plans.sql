-- Base plans for the Enrollment tab's "Select a base plan" for every vertical the company works (owner request
-- 2026-12-07: "add all the base plans in the dropdown … the student loans too and the mca all the verticals").
-- Starting set only: the super admin edits names, number of payments, fee %, descriptions, adds and removes plans
-- (Enrollment tab → ⚙ Base plans, or System Designer → Enrollment Plans). A company's own plans and custodial accounts
-- are kept; any of these plans it does not have yet (by key) are added as a new published version. A company's tenant
-- settings are stored with scope_id = the tenant id (as the System Designer saves them).
DO $$
DECLARE
  plans jsonb := '[
    {"key":"sl_paid_in_full","name":"Student Loans — Paid in Full","program":"student_loan","term_months":1,"fee_pct":0,"description":"One payment for the student loan document preparation service","active":true},
    {"key":"sl_3_payments","name":"Student Loans — 3 Monthly Payments","program":"student_loan","term_months":3,"fee_pct":0,"active":true},
    {"key":"sl_6_payments","name":"Student Loans — 6 Monthly Payments","program":"student_loan","term_months":6,"fee_pct":0,"active":true},
    {"key":"sl_12_payments","name":"Student Loans — 12 Monthly Payments","program":"student_loan","term_months":12,"fee_pct":0,"active":true},
    {"key":"sl_24_payments","name":"Student Loans — 24 Monthly Payments","program":"student_loan","term_months":24,"fee_pct":0,"active":true},
    {"key":"ds_24_months","name":"Debt Settlement — 24 Months","program":"debt_settlement","term_months":24,"fee_pct":20,"description":"Fee is a percentage of each settled debt","active":true},
    {"key":"ds_36_months","name":"Debt Settlement — 36 Months","program":"debt_settlement","term_months":36,"fee_pct":20,"description":"Fee is a percentage of each settled debt","active":true},
    {"key":"ds_48_months","name":"Debt Settlement — 48 Months","program":"debt_settlement","term_months":48,"fee_pct":20,"description":"Fee is a percentage of each settled debt","active":true},
    {"key":"mca_6_months","name":"MCA Debt Resolution — 6 Months","program":"mca_debt_resolution","term_months":6,"fee_pct":20,"description":"Fee is a percentage of each resolved balance","active":true},
    {"key":"mca_12_months","name":"MCA Debt Resolution — 12 Months","program":"mca_debt_resolution","term_months":12,"fee_pct":20,"description":"Fee is a percentage of each resolved balance","active":true},
    {"key":"mca_18_months","name":"MCA Debt Resolution — 18 Months","program":"mca_debt_resolution","term_months":18,"fee_pct":20,"description":"Fee is a percentage of each resolved balance","active":true}
  ]'::jsonb;
  t record; cur record; have jsonb; merged jsonb; nextv int;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    cur := NULL;
    SELECT id, document INTO cur FROM config_documents
      WHERE tenant_id = t.id AND scope_level = 'tenant' AND scope_id = t.id AND kind = 'plans' AND key = 'enrollment' AND status = 'published';
    nextv := coalesce((SELECT max(version) FROM config_documents WHERE tenant_id = t.id AND scope_level = 'tenant' AND scope_id = t.id AND kind = 'plans' AND key = 'enrollment'), 0) + 1;
    IF cur.id IS NULL THEN
      INSERT INTO config_documents (tenant_id, scope_level, scope_id, kind, key, version, status, document, note, published_at)
      VALUES (t.id, 'tenant', t.id, 'plans', 'enrollment', nextv, 'published',
        jsonb_build_object('plans', plans, 'custodial_accounts', '[]'::jsonb), 'Starting base plans (student loans, debt settlement, MCA)', now());
    ELSE
      have := coalesce(cur.document->'plans', '[]'::jsonb);
      merged := have || coalesce((SELECT jsonb_agg(p) FROM jsonb_array_elements(plans) p
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(have) q WHERE q->>'key' = p->>'key')), '[]'::jsonb);
      IF jsonb_array_length(merged) > jsonb_array_length(have) THEN
        UPDATE config_documents SET status = 'superseded' WHERE id = cur.id;
        INSERT INTO config_documents (tenant_id, scope_level, scope_id, kind, key, version, status, document, note, published_at)
        VALUES (t.id, 'tenant', t.id, 'plans', 'enrollment', nextv, 'published', jsonb_set(cur.document, '{plans}', merged),
          'Starting base plans added (student loans, debt settlement, MCA); existing plans and custodial accounts kept', now());
      END IF;
    END IF;
  END LOOP;
END $$;
