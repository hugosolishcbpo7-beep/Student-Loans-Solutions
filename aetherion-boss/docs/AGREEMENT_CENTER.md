# Agreement Center (native e-signature)

No third-party e-signature service is used. Flow: **approved template → frozen packet → one-time link → view → consent →
per-section signatures → company countersignature → signed PDF + Certificate of Completion → hash-chained audit.**

## Student Loan Solutions Service Agreement

Installed by `npm run seed` in tenant **Solis Holdings**, workspace **Student Loans Solutions** (`slf_service_agreement` v1, approved).

* Source: the owner-supplied 25-page PDF (`server/assets/templates/student-loan-solutions-service-agreement-v1.pdf`),
  stored encrypted; SHA-256 `63147ee0694cd593…`.
* Placement map (`…-v1.json`) generated from the PDF's own text positions:
  * **13 signature points:** 12 client (10 required, 2 optional: spouse-information statement and card authorization) + 1 Student Loan Solutions agent.
  * **40 merge fields** stamped at their labels.
  * A **24-row draft schedule**.
* **14 vs 13 resolved:** the source PDF has **14 signature lines**; 13 are executed signature points and the 14th is the
  Notice of Cancellation purchaser line, which is intentionally never signed (verified by `tests/agreements.test.ts`).
* **Not signed at execution:** Notice of Cancellation (page 16). The client keeps it to exercise the 3-business-day right
  (5 days in Alaska); signing it would cancel the transaction.
* **Never collected**, per the customer-protection rule in the Master Presentation: FSA password; card number, expiration,
  card type and billing address. The API rejects these fields.
* Sensitive values (SSN, DOB, ID number, income) are encrypted in the packet (AES-256-GCM bound to the packet id) and
  masked on the signer's review copy and in listings. They appear in full only in the final signed PDF, which is encrypted at rest.

## Evidence captured

* Token hash, expiry (7 days), revocation on void and on signing.
* First view (IP and user agent).
* Consent to electronic records (hash of the consent text and disclosures).
* Each signature point with its own timestamp.
* Typed legal name, which must match the signer, plus an optional drawn signature (PNG).
* Snapshot hash of template + values, the source PDF hash, and the signed PDF hash.
* Event chain: `prev_hash → hash` per packet, append-only (database trigger), verified on every packet view.

## Delivery

External email/SMS is disabled (`EXTERNAL_DELIVERY_ENABLED=false`). Issuing a link stores the message in the encrypted local
outbox and shows the link to the operator. The UI never says "sent to client". Connecting a real email or SMS transport
needs separate authorization.

## Before use with real clients

Have counsel review the template, in particular:

* Advance-fee rules for student-loan document preparation (federal TSR and California law).
* The 3-day cancellation text, which mentions "goods" and has the company name as "Student Loan Services".
* Arbitration and limitation-of-liability terms.

The platform records what was signed. It does not determine enforceability.
