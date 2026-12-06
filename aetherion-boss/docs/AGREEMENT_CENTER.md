# Agreement Center (native e-signature)

No third-party e-signature service is used. Flow: **approved template → frozen packet → one-time link → view → consent →
per-section signatures → company countersignature → signed PDF + Certificate of Completion → hash-chained audit.**

## Student Loans Solutions Service Agreement

Installed by `npm run seed` (new installations) or `npm run agreements:install` (existing installations) in tenant
**Solis Holdings**, workspace **Student Loans Solutions** (`slf_service_agreement`, approved). Installing the current version
removes the older versions (owner, 2026-12-06: "take the old one out delete it to avoid any confusion"): a version no
agreement was created from is deleted together with its stored PDF; a version an agreement was already created from
cannot be deleted (that agreement must stay verifiable against its exact document), so it is retired and hidden and can
never start a new agreement. The database refuses to change or delete an approved version.

* Source: the owner's updated 25-page PDF (`server/assets/templates/student-loans-solutions-service-agreement-v3.pdf`,
  received 2026-12-06), stored encrypted; SHA-256 `4a695db1c30c1082…`. It replaces v2 (`06a7c435eed305f1…`) and v1
  (`63147ee0694cd593…`). The text sits higher on most pages than in v2, so every field, signature and draft-row position
  was re-measured from its printed label in the new PDF (`…-v3.json`) and checked on a stamped preview; the designated
  representative is now printed on page 2.
* Placement map generated from the PDF's own text positions:
  * **13 signature points:** 12 client (10 required, 2 optional: spouse-information statement and card authorization) + 1 Student Loans Solutions agent.
  * **45 merge fields** stamped at their labels, including every blank the owner listed on 2026-12-06: the client's name in
    "between ______ (Client)" (page 4), the agreement date and the client's SSN on the Verification of Income (page 11),
    the total service fee after every "$" on Exhibit A (page 14), and the client's name and address before ("User") on the
    Assurance Fee Agreement (page 17). The SSN, the employer's name, address and phone are required before sending (the
    servicer calls the employer to verify income).
  * A **24-row draft schedule**.
* **14 vs 13 resolved:** the source PDF has **14 signature lines**; 13 are executed signature points and the 14th is the
  Notice of Cancellation purchaser line, which is intentionally never signed (verified by `tests/agreements.test.ts`).
* **Not signed at execution:** Notice of Cancellation (page 16). The client keeps it to exercise the 3-business-day right
  (5 days in Alaska); signing it would cancel the transaction.
* **CVV:** collected on the Credit Cards tab (owner decision 2026-12-06, as in Forth CRM), encrypted, viewable only with
  crm.pii and an audited reason, and erased automatically when staff mark the card's first charge approved (PCI DSS:
  sensitive authentication data only before authorization, never after; recurring charges run on the card on file
  without it). It is never placed on an agreement or any PDF. Owner decisions 2026-12-06: the full card number, card type,
  expiration and billing address come from the Credit Cards tab; the FSA password is provided by the client under the
  Limited Power of Attorney (so staff can check the loan status and follow up on the enrollment), stored encrypted
  (`fsapw:<client>`), shown only through an audited reveal (crm.pii + reason), masked on the review copy and printed in
  full on the signed agreement (page 3). Note for counsel: StudentAid.gov terms reserve the FSA ID to the borrower.
* **Notice of Cancellation (page 16) is never filled or signed:** the client downloads it, fills it in and emails it to
  request the cancellation in writing.
* **Agent signature (page 25):** signed by the agent the client is assigned to ("Assigned To" — the agent who closed the
  deal). An agreement for a client without an assigned agent cannot be prepared.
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
* The company name inside the owner's PDF: the body text says "Student Loan Solutions" throughout, and "Student Loan
  Services" in places (Notice of Cancellation address, Assurance Fee Agreement sections 2, 5, 8, 10, 12, 19, 23; also
  "SStudent Loan Solutions", "SL HLP CENTER" and www.studentloansservice.com). The cover page lists two phone numbers
  ((619) 771-1959 and (619) 765-5880). The platform does not edit the owner's legal text; correct the source document and
  install it as a new version.
* The 3-day cancellation text, which mentions "goods".
* Arbitration and limitation-of-liability terms.

The platform records what was signed. It does not determine enforceability.
