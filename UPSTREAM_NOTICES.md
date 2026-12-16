# Upstream Notices and Attribution

OpenEdith is an independent project. It is not affiliated with or endorsed by Marvel, OpenUltron, OpenJarvis, or Stanford University.

## OpenUltron

- Repository: https://github.com/codeWithNitish01/OpenUltron
- Audited local revision: `8ee93c965993322ed755903ffefd3825f989a131`
- License: Apache License 2.0
- Copyright: Nitish (https://github.com/codeWithNitish01)

The audit found that OpenUltron is a Python-based derivative of OpenJarvis with a Tauri/React frontend and local speech-model dependencies. OpenEdith keeps the general goal of a personal assistant but uses a new TypeScript/Bun backend, new HUD, new orchestration, and cloud-only speech. In Phase 2 the HUD was redesigned after studying OpenUltron's layout and particle orb as a visual reference (left transcript, central particle visualization, right telemetry, bottom command bar, emerald palette instead of red). The OpenEdith implementation (`apps/hud/src/components/NeuralOrb.tsx`, `lib/orbEngine.ts`, and CSS) is original code; no OpenUltron source code or image assets were copied. No local speech models from OpenUltron were installed or used. The upstream license and this notice are preserved to honor the project's lineage.

## OpenJarvis

- Upstream referenced by OpenUltron: https://github.com/open-jarvis/OpenJarvis
- License: Apache License 2.0
- Copyright: The OpenJarvis Authors and contributors (Hazy Research and the Scaling Intelligence Lab, Stanford University)

OpenJarvis was not copied or modified by this project. Its attribution is retained because OpenUltron identifies itself as a derivative work.

## Third-party software

OpenEdith uses open-source dependencies listed in `package.json`, `Cargo.toml`, and lockfiles. Their licenses remain with their respective authors. A dependency license inventory is generated during release checks.

## Branding

The OpenEdith name, interface, and original artwork are separate from the upstream projects. "EDITH" is used as the assistant name without any claim of affiliation with Marvel or its characters.
