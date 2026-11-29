# Aetherion BOSS

> **One System. Every Business. Unlimited Possibilities.**

**Aetherion BOSS — Business Operating System Superplatform** is a unified, extensible business operating system developed by **Solis Software Development**. Founded and architected by **Hugo Solis**, the platform is intended to support a growing portfolio of businesses, external software customers, and external BPO operations through secure, configurable workspaces.

Aetherion BOSS extends beyond CRM to bring together customer and account management, multi-company operations, BPO campaigns, agreements, client portals, workforce assurance, communications, payment processing, financial management, shared security and information protection through Aetherion Sentinel, automation, analytics, licensing, and integrations.

## Architecture and product requirements

The authoritative product-wide architecture and requirements baseline is:

- **[Aetherion BOSS Master Blueprint](docs/AETHERION_BOSS_MASTER_BLUEPRINT.md)**

Supporting technical specifications:

- [Agreement Center backend foundation](docs/agreement-center-backend.md)
- [System Designer foundation](docs/system-designer-foundation.md)

The master blueprint defines product vision, organization and tenant boundaries, independent legal-entity financial management, the planned provider-independent Payment Gateway (initial planned providers: Stripe and Mercado Pago), Aetherion Sentinel security architecture, module catalog, security constraints, roadmap, and implementation-status principles. The supporting specifications retain their detailed subsystem requirements.

## Technology and security principles

- PocketBase remains the authoritative application and CRM backend.
- Secure server-managed authentication and server-side tenant/record authorization are required.
- Local-first and self-hosted deployment support are architectural priorities.
- Additive, reversible migrations and preservation of existing customer data are mandatory.
- Secrets and sensitive customer/payment data must never be committed to source control.
- No production deployment without explicit authorization.

The repository-declared PocketBase server version is recorded in `apps/pocketbase/.pocketbase-version`; verify actual runtime binaries and JavaScript SDK compatibility independently.

## Current engineering priority

**Milestone 02 — Secure Authentication, Server-Managed Sessions and CRM Data Access Migration.** The Payment Gateway is a mandatory planned subsystem in the master architecture; this documentation does not claim Stripe, Mercado Pago, or payment processing is implemented.

See the [master blueprint](docs/AETHERION_BOSS_MASTER_BLUEPRINT.md) for the roadmap, acceptance principles, and capability-status definitions.
