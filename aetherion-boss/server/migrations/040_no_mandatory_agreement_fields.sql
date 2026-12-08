-- No mandatory agreement fields (owner instruction 2026-12-07: "I said no mandatory fields"). An approved template is
-- frozen (agreements reference it), so each approved template that marks any field "Required before sending" gets a new
-- approved version identical in every way — same document, placements, signature points (client signatures stay
-- required), disclosures — except that every field is optional; the old version is retired and stays with the agreements
-- already made from it. The template builder's "Required before sending" switch is unchanged and stays available.
DO $$
DECLARE t record; nextv int;
BEGIN
  FOR t IN SELECT * FROM agreement_templates WHERE status = 'approved'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(definition->'merge_fields', '[]'::jsonb)) f WHERE (f->>'required')::boolean IS TRUE) LOOP
    nextv := (SELECT max(version) FROM agreement_templates WHERE tenant_id = t.tenant_id AND key = t.key) + 1;
    UPDATE agreement_templates SET status = 'retired' WHERE id = t.id;
    INSERT INTO agreement_templates (tenant_id, business_id, key, version, name, status, source_document_id, source_sha256, definition, disclosures,
        created_by, approved_by, approved_at, language, doc_type, origin)
    VALUES (t.tenant_id, t.business_id, t.key, nextv, t.name, 'approved', t.source_document_id, t.source_sha256,
      jsonb_set(t.definition, '{merge_fields}', (SELECT jsonb_agg(f || '{"required": false}'::jsonb ORDER BY o) FROM jsonb_array_elements(t.definition->'merge_fields') WITH ORDINALITY AS x(f, o))),
      t.disclosures, t.created_by, t.approved_by, now(), t.language, t.doc_type, t.origin);
  END LOOP;
END $$;
