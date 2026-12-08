-- Repair for databases where the first version of 037 ran: it stored the starting base plans as a tenant setting
-- without the tenant id as scope_id, next to the company's own plan list (two lists for one company). Each such list is
-- folded into the company's own list (its plans and custodial accounts kept, missing starting plans added) or, when the
-- company had none, given the right scope. The misplaced copy is archived. Nothing else changes.
DO $$
DECLARE s record; cur record; have jsonb; merged jsonb; nextv int;
BEGIN
  FOR s IN SELECT id, tenant_id, document FROM config_documents
      WHERE kind = 'plans' AND key = 'enrollment' AND scope_level = 'tenant' AND scope_id IS NULL AND tenant_id IS NOT NULL
        AND status = 'published' AND note LIKE 'Starting base plans%' LOOP
    cur := NULL;
    SELECT id, document INTO cur FROM config_documents
      WHERE tenant_id = s.tenant_id AND scope_level = 'tenant' AND scope_id = s.tenant_id AND kind = 'plans' AND key = 'enrollment' AND status = 'published';
    nextv := coalesce((SELECT max(version) FROM config_documents WHERE tenant_id = s.tenant_id AND scope_level = 'tenant' AND scope_id = s.tenant_id AND kind = 'plans' AND key = 'enrollment'), 0) + 1;
    IF cur.id IS NULL THEN
      UPDATE config_documents SET scope_id = s.tenant_id, version = nextv WHERE id = s.id;
    ELSE
      have := coalesce(cur.document->'plans', '[]'::jsonb);
      merged := have || coalesce((SELECT jsonb_agg(p) FROM jsonb_array_elements(coalesce(s.document->'plans', '[]'::jsonb)) p
        WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(have) q WHERE q->>'key' = p->>'key')), '[]'::jsonb);
      UPDATE config_documents SET status = 'archived' WHERE id = s.id;
      IF jsonb_array_length(merged) > jsonb_array_length(have) THEN
        UPDATE config_documents SET status = 'superseded' WHERE id = cur.id;
        INSERT INTO config_documents (tenant_id, scope_level, scope_id, kind, key, version, status, document, note, published_at)
        VALUES (s.tenant_id, 'tenant', s.tenant_id, 'plans', 'enrollment', nextv, 'published', jsonb_set(cur.document, '{plans}', merged),
          'Starting base plans added (student loans, debt settlement, MCA); existing plans and custodial accounts kept', now());
      END IF;
    END IF;
  END LOOP;
END $$;
