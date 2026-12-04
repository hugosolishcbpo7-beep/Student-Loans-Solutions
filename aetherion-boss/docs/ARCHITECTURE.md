# Architecture

```
client/ (React 19 + React Router + Three.js, built by Vite, served by the same Node process)
  three/CommandScene.ts   reusable WebGL command scene (globe, rings, nodes, arcs, pulses, bloom)
  three/Glyph.ts          3D module glyphs used on every page (emblem, shield, swarm, ledger, designer…)
  pages/*                 Mission Control, CRM, Marketing, Workforce, Documents, Agreement Center, Finance,
                          System Designer, Records (generated modules), Sun Studio, Sentinel, Tenants, Approvals, Sign
server/
  migrations/*.sql        001 core + RLS · 002 audit chain · 003 Sun Studio boundary · 004 Agreement Center
  src/auth                Argon2id, sessions, PIN, permissions, rate limit
  src/sentinel            AES-GCM key ring, audit chain, security events
  src/modules/designer    config schemas, versioning/publish/rollback/inheritance, formula engine, workflow engine
  src/modules/agreements  e-sign service, PDF stamping, routes (staff + public token)
  src/modules/finance     double-entry ledger, payment state machine, reconciliation
  src/modules/sunstudio   gateway (outbound), bridge (grants, tool layer, capability tokens), grant templates
  src/events/bus.ts       internal events → SSE → 3D pulses
```

Hierarchy: Platform (Solis) → Tenant → Business → Department → Team → Users/Customers.
Configuration inheritance: Platform → Tenant → Business → Department → Team → Role → User.

Data access always goes through `withTenant()` / `withPlatform()`. These open a transaction and set `app.tenant_id` /
`app.platform`, which the RLS policies read.
