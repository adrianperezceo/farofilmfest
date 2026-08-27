FARO V24 — autonomous, full-page archival build

WHAT CHANGED
- Fixes the real Canva scrolling problem: the live site scrolls inside .ZRRuDw while #root/main are locked to the viewport.
- During build, Chromium visits every FARO section through that internal scroller and saves each section only after Canva has rendered it.
- The captured sections are stitched together into one normal static document.
- Production is strict: every live FARO section must hydrate completely. If even one section remains virtualized/loading, the Netlify build fails instead of publishing an incomplete page.
- The semantic fallback exists only for the explicit offline test command; it is not allowed in a production deploy.
- All Canva runtime JavaScript and loader shells are removed from the published site.
- Images, CSS, and webfonts are downloaded into /assets/faro/ during the build. The published site has no runtime dependency on farofilmfest.com.
- Homepage new 2026 panel: BARTOGAY LAKE — Katya Mokolo | FRANCE.
- 2026 custom results page remains local; old 2026 -> 2025, old 2025 -> 2024, old 2024 -> 2023.

DEPLOY
Use a clean Git-connected Netlify deploy. Netlify runs `npm run build` and publishes `dist/`.
Do not drag-and-drop the source ZIP: the build is what captures all live sections once and vendors every asset locally.

AFTER A SUCCESSFUL BUILD
Open /AUTONOMY-REPORT.json on the deployed site. It should contain:
  "runtimeOriginDependency": false
This means the published deploy no longer needs FARO/Canva for images, CSS, or webfonts.

V24 CRITICAL FIX
- Fixes the section hydration loop bug (`i:index`) that caused production live capture to abort as soon as it reached a virtualized section.
- Production no longer falls back silently to the old forensic HTML if live hydration fails. The deploy fails instead.
- Every source section is tagged `data-faro-live-hydrated=true`; validation checks all sections were hydrated before publication.
- BARTOGAY LAKE subtitle is fixed to: Katya Mokolo | FRANCE.
