-- Owner decision 2026-12-06: the client provides the FSA password under the Limited Power of Attorney so staff can check the
-- loan status and follow up on the enrollment. Stored encrypted (AES-256-GCM, bound to the client record); never returned
-- by the API except through the audited reveal (crm.pii + reason); printed only on the signed agreement.
ALTER TABLE client_service_info ADD COLUMN fsa_password_enc text;
