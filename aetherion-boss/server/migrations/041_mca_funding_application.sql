-- MCA Financing — Elite Minds Capital Business Funding Application (owner request 2026-12-07: "add this application to the
-- MCA Financing campaign and File Type so whenever a user chooses the File Type the system will know what documents to
-- use … create the necessary tabs and fields to collect all the information … the Campaign is called Elite Minds Capital").

-- 1. Which documents a client file uses: an approved template can be tagged with file types and campaigns. The Docs tab
--    picks the template of the client's campaign, else of the client's file type, else the Service Agreement (as before).
--    Usage tags are not part of the frozen document (the guard below freezes the same columns as before).
ALTER TABLE agreement_templates ADD COLUMN IF NOT EXISTS file_types text[] NOT NULL DEFAULT '{}';
ALTER TABLE agreement_templates ADD COLUMN IF NOT EXISTS campaign_ids uuid[] NOT NULL DEFAULT '{}';
-- the Student Loans Solutions Service Agreement is the student-loan document
UPDATE agreement_templates SET file_types = ARRAY['student_loan'] WHERE key = 'slf_service_agreement' AND file_types = '{}';

-- 2. The Elite Minds Capital campaign, in the MCA Financing business of each company that has it.
INSERT INTO campaigns (tenant_id, business_id, name, channel)
SELECT b.tenant_id, b.id, 'Elite Minds Capital', 'outbound' FROM businesses b
 WHERE b.slug = 'mca-financing' AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.tenant_id = b.tenant_id AND c.name = 'Elite Minds Capital');

-- 3. Agreement Info sections for the application, shown only on MCA Financing client files (a section's file_types).
--    Owner 1's name, home address, date of birth, SSN, cell phone and email come from the client profile.
DO $$
DECLARE
  sections jsonb := '[
    {"id":"mca_business","title":"MCA — Business Information","columns":2,"file_types":["mca_financing"],"fields":[
      {"key":"mca_business_legal_name","label":"Business legal name","type":"text","required":false},
      {"key":"mca_dba","label":"DBA (name customers know)","type":"text","required":false},
      {"key":"mca_entity_type","label":"Entity type","type":"dropdown","required":false,"options":["LLC","Corporation","Partnership","Sole proprietor","Other"]},
      {"key":"mca_ein","label":"EIN (federal tax ID)","type":"text","required":false},
      {"key":"mca_business_start_date","label":"Business start date","type":"date","required":false},
      {"key":"mca_industry","label":"Industry / what the business does","type":"text","required":false},
      {"key":"mca_business_street","label":"Business street address","type":"text","required":false},
      {"key":"mca_business_city","label":"Business city","type":"text","required":false},
      {"key":"mca_business_state","label":"Business state","type":"text","required":false},
      {"key":"mca_business_zip","label":"Business ZIP","type":"text","required":false},
      {"key":"mca_business_phone","label":"Business phone","type":"phone","required":false},
      {"key":"mca_business_email","label":"Business email","type":"email","required":false},
      {"key":"mca_website","label":"Website","type":"text","required":false}]},
    {"id":"mca_funding","title":"MCA — Revenue and Funding Request","columns":2,"file_types":["mca_financing"],"fields":[
      {"key":"mca_monthly_gross_revenue","label":"Monthly gross revenue ($)","type":"currency","required":false},
      {"key":"mca_avg_monthly_deposits","label":"Average monthly bank deposits ($)","type":"currency","required":false},
      {"key":"mca_amount_requested","label":"Amount requested ($)","type":"currency","required":false},
      {"key":"mca_use_of_funds","label":"Use of funds (payroll, inventory, equipment, etc.)","type":"text","required":false}]},
    {"id":"mca_positions","title":"MCA — Current Advances / Loans (Positions)","columns":2,"file_types":["mca_financing"],"fields":[
      {"key":"mca_pos1_funder","label":"Position 1: funder name","type":"text","required":false},
      {"key":"mca_pos1_balance","label":"Position 1: approx. balance left ($)","type":"currency","required":false},
      {"key":"mca_pos1_payment","label":"Position 1: payment ($ daily or weekly)","type":"text","required":false},
      {"key":"mca_pos2_funder","label":"Position 2: funder name","type":"text","required":false},
      {"key":"mca_pos2_balance","label":"Position 2: approx. balance left ($)","type":"currency","required":false},
      {"key":"mca_pos2_payment","label":"Position 2: payment ($ daily or weekly)","type":"text","required":false},
      {"key":"mca_pos3_funder","label":"Position 3: funder name","type":"text","required":false},
      {"key":"mca_pos3_balance","label":"Position 3: approx. balance left ($)","type":"currency","required":false},
      {"key":"mca_pos3_payment","label":"Position 3: payment ($ daily or weekly)","type":"text","required":false}]},
    {"id":"mca_owner1","title":"MCA — Owner 1 (name, address, DOB, SSN, cell, email: client profile)","columns":2,"file_types":["mca_financing"],"fields":[
      {"key":"mca_owner1_title","label":"Owner 1 title","type":"text","required":false,"help":"Owner 1 name, home address, date of birth, SSN, cell phone and email come from the client profile"},
      {"key":"mca_owner1_ownership_pct","label":"Owner 1 ownership %","type":"percentage","required":false},
      {"key":"mca_owner1_credit_score","label":"Owner 1 est. credit score","type":"number","required":false}]},
    {"id":"mca_owner2","title":"MCA — Owner 2 (only if a second owner)","columns":2,"file_types":["mca_financing"],"fields":[
      {"key":"mca_owner2_name","label":"Owner 2 full name","type":"text","required":false},
      {"key":"mca_owner2_title","label":"Owner 2 title","type":"text","required":false},
      {"key":"mca_owner2_ownership_pct","label":"Owner 2 ownership %","type":"percentage","required":false},
      {"key":"mca_owner2_street","label":"Owner 2 home street address","type":"text","required":false},
      {"key":"mca_owner2_city","label":"Owner 2 city","type":"text","required":false},
      {"key":"mca_owner2_state","label":"Owner 2 state","type":"text","required":false},
      {"key":"mca_owner2_zip","label":"Owner 2 ZIP","type":"text","required":false},
      {"key":"mca_owner2_dob","label":"Owner 2 date of birth","type":"date","required":false},
      {"key":"mca_owner2_ssn","label":"Owner 2 SSN","type":"text","required":false},
      {"key":"mca_owner2_cell","label":"Owner 2 cell phone","type":"phone","required":false},
      {"key":"mca_owner2_credit_score","label":"Owner 2 est. credit score","type":"number","required":false},
      {"key":"mca_owner2_email","label":"Owner 2 email","type":"email","required":false}]},
    {"id":"mca_closer","title":"MCA — Closer (Elite Minds use)","columns":2,"file_types":["mca_financing"],"fields":[
      {"key":"mca_closer_phone","label":"Closer phone","type":"phone","required":false,"help":"The closer name is the person who sends the application; the date sent is the day it is sent"}]}
  ]'::jsonb;
  t record; cur record; have jsonb; add jsonb; nextv int;
BEGIN
  FOR t IN SELECT DISTINCT tenant_id id FROM businesses WHERE slug = 'mca-financing' LOOP
    cur := NULL;
    SELECT id, document INTO cur FROM config_documents
      WHERE tenant_id = t.id AND scope_level = 'tenant' AND scope_id = t.id AND kind = 'layout' AND key = 'service_info' AND status = 'published';
    nextv := coalesce((SELECT max(version) FROM config_documents WHERE tenant_id = t.id AND scope_level = 'tenant' AND scope_id = t.id AND kind = 'layout' AND key = 'service_info'), 0) + 1;
    have := coalesce(cur.document->'sections', '[]'::jsonb);
    add := coalesce((SELECT jsonb_agg(s) FROM jsonb_array_elements(sections) s WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(have) h WHERE h->>'id' = s->>'id')), '[]'::jsonb);
    CONTINUE WHEN jsonb_array_length(add) = 0;
    IF cur.id IS NOT NULL THEN UPDATE config_documents SET status = 'superseded' WHERE id = cur.id; END IF;
    INSERT INTO config_documents (tenant_id, scope_level, scope_id, kind, key, version, status, document, note, published_at)
    VALUES (t.id, 'tenant', t.id, 'layout', 'service_info', nextv, 'published',
      jsonb_build_object('sections', have || add, 'list_columns', coalesce(cur.document->'list_columns', '[]'::jsonb)),
      'MCA Financing — Elite Minds Capital Business Funding Application fields', now());
  END LOOP;
END $$;
