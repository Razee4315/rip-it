# Changelog

## 2.1.0 — 2026-12-13

- Tear the new stitched linen title banner against an illustrated mountain backdrop. Re-hang it for another pull.
- See more detail in the weave, folds, and hems, with updated lighting in the studio and backyard.
- Pull fabric toward you as you drag. Smoother hand movement across frame rates and directional gusts make the cloth respond more naturally.
- Explore four illustrated worlds and nine newly drawn tool icons. The level picker now keeps its buttons visible on small screens.
- Keep the cloth in view while adjusting Free Play settings on desktop.

## 2.0.0 — 2026-12-07

- **Cloth Physics & Tearing Overhaul:** Rebuilt the XPBD cloth solver at `DT = 1/480` with symmetric two-pass stretch/shear sweeps, isotropic cross-diagonals, resolution-independent signed-dihedral bending with crease memory, angle-weighted area-lumped vertex masses, unconditionally stable semi-implicit aerodynamics (with tangential drag so flags stream naturally and still-air glide), spatial-hash self-collision, and hardware capsule/box colliders.
- **Tactile Force & Progressive Fracture:** Replaced strain-artifact popping with true XPBD edge tension, connectivity-aware BFS grabs (never welding across notches or cuts), two-zone force curves, Griffith crack-tip stress concentration, UV-space grain-guided splitting, zipper-paced progressive tearing that stops immediately on release, zero area vaporization, and ghost-pin prevention.
- **WebGL2 Graphics, Shaders & VFX Overhaul:** Fixed tangent-frame metric scaling, backface bump, ember cooling, wet translucency, narrow-strip fray, weave tiling seams, and GLSL NaN clamps. Added Charlie cloth sheen + Neubelt visibility, anisotropic GGX satin highlights, chromatic subsurface scattering, macro fold AO, pre-tear strain crazing, distinct torn vs. clean-cut edges, open burlap weave, IGN Vogel-disk soft contact-hardening shadows, analytical room IBL, curved studio cyclorama, sculpted hardware & 3D firecracker props, static prop batching, 1024px impasto paintings, new `P_GLINT` & `P_RING` particles, blast shockwave distortion, Karis bloom, and AgX tonemapping.
- **Icon Pack, UI, UX & Controls Overhaul:** Replaced all custom UI icons with `@phosphor-icons/react` v2 duotone/regular/fill icons plus Phosphor-parity bespoke SVGs; upgraded `design/icon.svg` and `public/icon.svg`; consolidated `app.css` into a cohesive dark-atelier glassmorphism system with `>= 44px` touch targets, mobile snap-rail dock, and dual-source reduced motion. Added zero-lag `<Reticle />` tension ring & cut trail, desktop two-hand anchor ripping (Right-Click / Shift+Drag), live unpaused Sandbox drawer with curated presets, patterns, wind direction, gravity presets, tear strength, and Unpin All, auto-switching off exhausted tools, persisted best times, 3-star pace pips, and full desktop keyboard shortcuts (`?`).
- **Procedural Audio, Haptics & CI:** Added 3-buffer noise bank (`white`/`pink`/`crackle`), stereo panning, all 6 fabric rip timbres (`rip`, `zip`, `heavy`, `snap`, `clink`, `crackle`), continuous pre-tear tension creaks, wetness/streak modulation, metallic snip, piece-detach accent, priority haptics, campaign star tuning (`4-5` Kintsugi wind), and Android `VIBRATE` permission in CI.

## 1.3.0 — 2026-10-06

- Keep fractures local to a pull, burn, blast, or existing rip. Cutting the side of the cloth no longer lets a stressed distant peg start an unrelated tear.
- Keep continuous cuts connected across split mesh vertices, close cutout loops, and handle precise hem crossings. A scissor notch now helps a later hand pull start at its tip.
- Follow coalesced touch samples and the release endpoint. Repeated samples no longer slow the blade, and empty-space firecracker taps preserve their allowance.
- Make Wet Blanket's soaked band consistent across orientations; keep the winning score stable while scraps settle. Offer a retry when scraps become too small to meet a piece-count goal, and clamp the last fraction of held-tool fuel.
- Label every tool, fabric, and dye clearly. Show the current level or fabric above the objective, show piece counts in Free Play, and prevent dialog focus from scrolling the canvas away from the controls.
- Refine weave highlights and environment shader transitions. Use smaller, gentler celebrations that respect graphics quality and reduced-motion settings, and let particles finish falling behind result cards.
- Compose distinct, quiet musical phrases for each environment, with rests and slower bass changes. Music remains optional and off by default.
- Preserve valid progress when another saved field is malformed. Expand regression coverage to 70 tests and add a reproducible 48-scenario campaign engine check.

## 1.2.0 — 2026-10-06

- Fix objective text overlapping progress. Frame the cloth using measured HUD and tool-dock bounds, including narrow and landscape screens.
- Simplify the home screen and pause menu. Group settings into Play, Audio, and Graphics; return to pause after changing settings.
- Add persistent tool guidance, disabled exhausted tools, safe scrolling for short screens, keyboard focus containment, and a startup status.
- Remove the washing-line fabric's preloaded fold so fresh towels hang evenly. Preserve calm startup and uninterrupted tearing.
- Replace oversized tear fibers with smaller, curved, fabric-tinted threads that fall and fade quickly. Cap tear/cut debris per frame by graphics quality.
- Add master volume, independent ambience, and optional soft procedural music (off by default). Lower background noise, disconnect finished audio nodes, and resume sound after backgrounding.
- Preserve existing saves and validate new audio preferences. Add dense-debris and audio lifecycle regression tests.
- Label the Android release correctly as arm64; remove the duplicate APK previously labeled universal.

## 1.1.1 — 2026-10-05

- Fix bending corrections injecting energy into untouched cloth even with wind off.
- Settle fresh cloth in still air and keep it at rest until a tool or world control is used.
- Start every level, restart, and sandbox preset with zero wind, including flags. Wind is opt-in through sandbox controls.
- Improve settling so cloth reaches its hanging shape before play.
- Remove automatic tear camera shake and simulation freezes. Slow motion remains an explicit sandbox option.
- Add regression checks for motionless startup, stable bending, wind opt-in, and uninterrupted frames during repeated tears.

## 1.1.0 — 2026-10-05

- Grabbing and small hand movements no longer start tears. Pull deliberately to rip; optional Gentle controls give more room before tearing.
- Calmer wind in every environment, a gentler flag preset, stronger motion damping, and truly still air at zero wind.
- Preserve the cloth and level progress when rotating or resizing the screen.
- Pause simulation behind menus, briefings, and sandbox settings. Release tools on backgrounding, lost pointer capture, and pause; canceled scissors no longer snip.
- Add reduced camera shake/full-screen flashes, reset settings, explanations, and compatibility with existing saved preferences.
- Reduce cloth cell count by about 27% at the same physical size; bake fabric textures on demand and cap active rendering at 60 fps.
- Ignore obsolete scene transitions when switching settings quickly.
- Add physics, control, and save compatibility regression coverage, including completion of the opening towel objective.
- Validate frontend checks before release builds and build Android from the requested release tag.
