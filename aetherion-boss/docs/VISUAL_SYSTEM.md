# Dashboard & visual system

## Identity
Deep midnight navy and obsidian surfaces, metallic gold as the signature accent, controlled electric cyan/blue highlights,
layered glass panels, Cinzel display type with Inter for data. All visuals are original and generated in code (Three.js
shaders, SVG); there are **no stock images** in the product.

## Executive command dashboard (`/`, `client/src/pages/MissionControl.tsx`, `GET /api/mission/executive`)
* **Hero:** the interactive 3D command scene (metallic gold globe from Natural Earth geometry, the Aetherion "A" prism that
  keeps facing the viewer, orbital rings, flowing data arcs, business/tenant/agent/service nodes, live event pulses,
  orbit/zoom, label declutter, contextual panel with the selected business's live lead and agreement counts).
* **Command column:** Sentinel posture ring — the score is `passed / total` of concrete checks (forced RLS coverage,
  audit-chain verification, verified backup within 48 h, staff MFA coverage, critical events in 24 h, encryption keys);
  each control is listed with its evidence. KPI tiles with sparklines (revenue 30 d, new leads 30 d, open pipeline, needs
  attention) and a portfolio pulse; every tile drills into its module.
* **Bento widgets:** revenue & cash flow, lead generation, sales pipeline funnel, workforce/BPO/academy, agreements, business
  portfolio (3D chart + table), audit timeline, approvals & tasks, platform health, live events. Users reorder (drag or
  arrows), hide and reset; the layout is remembered per user in the browser.
* **Data honesty:** all series are zero-filled real queries (RLS applies), empty periods say so, internal-only payment
  records are labelled, and leads not linked to a business are called out instead of being hidden.
* **Global:** command palette (Ctrl/⌘+K — workspaces, quick actions, live lead search), notification centre (approvals, SLA
  breaches, security events, failing posture controls), page and panel transitions.

## 3D architecture
* `three/CommandScene.ts` — the command environment (one WebGL context).
* `three/stage.ts` — **shared stage**: one WebGL context renders every glyph and 3D chart and hands each view an
  `ImageBitmap` (zero-copy `OffscreenCanvas` path; readback fallback). Avoids the browser's ~16-context limit.
* `three/Backdrop.ts` — low-power holographic backdrop (aurora sky, hex-lattice floor, data dust, navigation shockwave) at
  30 fps and reduced resolution; hidden on Mission Control.
* `three/Chart3D.ts` — hexagonal metal columns from real values; `three/env.ts` — a generated studio reflection environment.
* **Resilience:** adaptive resolution (drops/restores pixel ratio around 28/55 fps, disables bloom below 20 fps), WebGL
  context-loss → accessible 2D list with "Restart 3D view", quality levels (High / Performance / Off), OS and in-app
  reduced motion (CSS animations and shader time are frozen), single cached WebGL probe.

## Asset register

| Asset | Source | License | Use |
|---|---|---|---|
| Natural Earth 110 m land (`world-atlas` 2.x) | npm, bundled | ISC (data: public domain) | globe geometry |
| Three.js 0.187 | npm, bundled | MIT | rendering |
| Cinzel, Inter, JetBrains Mono (`@fontsource`) | npm, bundled | SIL OFL 1.1 | typography |
| Aetherion brand images (`client/public/brand/*.webp`) | supplied by the owner | owner's | login hero, emblem |

**Magnific references (reviewed 2026-12-04, not imported):** the "software dashboard" collection was used only as visual
inspiration (bento layouts, scorecards, the antivirus "protection status" composition that inspired the posture ring). Per
magnific.com Terms of Use, free content requires attribution to the site, cannot be the main element of a product, cannot be
redistributed in a collection, and cannot be used to train AI; the referenced antivirus image is a **Premium** asset. No
Magnific file was downloaded or embedded. If specific assets are wanted, the owner should license them (Premium removes the
attribution requirement), download them, and add each to this register with its licence before use.
