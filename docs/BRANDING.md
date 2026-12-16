# Abonten Branding & Logo Usage Guide

Authoritative reference for Abonten's visual identity, logo lockups, asset locations, and usage rules across web, mobile, Penpot mocks, documents, and presentations.

## 1. Logo System & Official Assets

All canonical brand assets live in `apps/web/public/images/`. Every SVG is self-contained (filled capsule paths, radial gradients, and outlined **Lato Black 900** wordmark) with **zero external font dependencies**.

| Lockup | Light Surface (White / Light Gray) | Dark Surface (Navy `#0A0E27` / `#0E1530`) | Aspect Ratio | Primary Use |
| --- | --- | --- | --- | --- |
| **Horizontal** | `apps/web/public/images/abonten-logo-horizontal.svg` (`.png` `2400×485`) | `apps/web/public/images/abonten-logo-horizontal-dark.svg` (`.png` `2400×485`) | `~4.95 : 1` (`3384×684`) | Desktop navbars, dashboard headers, marketing headers/footers, PDF/report headers |
| **Vertical** | `apps/web/public/images/abonten-logo.svg` (`.png` `2048×2048`) | `apps/web/public/images/abonten-logo-dark.svg` (`.png` `2048×2048`) | `1 : 1` (`1000×1000`) | Login & onboarding screens, splash screens, cover slides, empty states, hero brand cards |
| **Icon Mark** | `apps/web/public/images/abonten-mark.svg` (`.png` `1024×1024`) | `apps/web/public/images/abonten-mark.svg` (`.png` `1024×1024`) | `1 : 1` (`684×684`, tight mark `0.923 : 1`) | Mobile headers (`< 768px`), collapsed vertical icon rails, favicons, Expo app icon, compact badges |

> Always prefer the `.svg` files for web, Penpot, and print. Use the transparent `.png` exports where raster assets are required (e.g., email templates, app store / Expo icons, slide decks).

## 2. Which Lockup to Use Where

| Surface / Context | Lockup | Recommended Height | Notes |
| --- | --- | --- | --- |
| Desktop app & dashboard top bars (`≥ 768px`) | **Horizontal** | `24–28px` (`w ≈ 119–139px`) | Use `-dark` (white wordmark) on `#0A0E27` / `#0E1530`; brand red wordmark on `#FFFFFF` / `#F5F5F5`. |
| Marketing website navbar & footer | **Horizontal** | `28–36px` | Use `-dark` on dark navy (`#0A0E27`), light variant on white surfaces. |
| Mobile headers (`390px` / `< 768px`) | **Icon Mark only** | `24–28px` | Keeps narrow headers uncluttered so titles, theme toggles, and actions have room. |
| Collapsed left sidebar rail (`64–72px`) | **Icon Mark only** | `24–28px` | Never squeeze the horizontal lockup into a narrow rail. |
| Login, invite onboarding, splash, cover slides | **Vertical** | `72–140px` | Centered above the form or title with generous vertical breathing room. |
| Browser favicon, PWA, Expo mobile icon | **Icon Mark only** | `16–1024px` | Square canvas `abonten-mark.svg` / `.png`. |

## 3. Logo Colors & Typography

### Mark Palette (Fixed — Do Not Recolor)

The geometric `A` mark uses three fixed brand colors and two circular radial gradients:

| Element | Color / Gradient |
| --- | --- |
| Lower-left dot | Solid `#F2A221` (amber gold) |
| Upper-left stroke | Radial gradient `#EF262D` (apex) → `#EC5329` → `#EF7B26` → `#F2A221` (lower tip) |
| Right stroke (layered over left stroke) | Radial gradient `#262262` (lower base) → `#45245C` → `#762751` → `#A52844` → `#CE2635` → `#EF262D` (apex) |

### Wordmark Specification

- **Text:** Always lowercase **`abonten`** — never uppercase `ABONTEN` or title case `Abonten` inside a logo lockup. (In body prose, write `Abonten`.)
- **Typeface:** **Lato Black (900)** (baked into SVG `<path>` outlines in the official asset files).
- **Wordmark color:**
  - On light backgrounds (`#FFFFFF`, `#F5F5F5`): **`#EF262D`** (brand red)
  - On dark backgrounds (`#0A0E27`, `#0E1530`): **`#FFFFFF`** (high-contrast white, so the wordmark stays crisp at `24–28px` header height while the gradient mark provides brand color)

### UI Semantic Palette

The logo mark palette above is reserved strictly for the logo artwork. For all application UI components (buttons, backgrounds, borders, badges, text), follow the **OMD semantic token system** in [`AGENTS.md`](../AGENTS.md) §8 (`bg-background`, `text-foreground`, `bg-primary`, etc.) — never hardcode raw hex values in components.

## 4. Clear Space, Alignment & Don'ts

- **Clear space:** Maintain at least the width of the amber dot (`~30%` of mark height) on all sides of the logo before dividers, icons, or navigation controls.
- **Aspect ratio:** Always scale proportionally. Never stretch horizontally or vertically.
- **Never use deprecated placeholders:**
  - Do **not** use the old Lucide `layers` stack icon (`Icon · layers` / `Icon · Layers brand`) as the Abonten brand mark. (`Icon · layers` may still be used purely as a sidebar navigation icon for **Inventory**.)
  - Do **not** use a red `#E4002B` rounded square with a white letter `A`.
- **Never place the mark inside an extra colored box or badge** when a clean transparent background is available.
- **Never add drop shadows, outlines, or alternate gradients** to the mark.

## 5. Implementation Patterns

### Web (Next.js)

Use theme-aware image rendering (or responsive CSS classes) without hardcoding any temporary `/abonten` base path (see [`AGENTS.md`](../AGENTS.md) §9):

- Desktop (`md:block hidden`): render `abonten-logo-horizontal.svg` in light theme and `abonten-logo-horizontal-dark.svg` in `[data-theme="dark"]`.
- Mobile (`md:hidden block`): render `abonten-mark.svg`.
- Login / onboarding cards: render `abonten-logo.svg` (light) or `abonten-logo-dark.svg` (dark).
- Always provide `alt="Abonten"` (or `aria-label="Abonten"` on the wrapping `<Link>` with `alt=""` on decorative duplicates).

### Penpot Designs

When adding or updating Abonten branding in Penpot (`penpot.olom.dev`, project **OMG → Abonten Planning UX**):

- Use native Penpot vector groups named consistently:
  - `Abonten Logo Horizontal` (desktop headers: `Dot` ellipse + `Left Arm` radial path + `Right Arm` radial path + `Wordmark` Lato Black path in `#FFFFFF` on dark / `#EF262D` on light)
  - `Abonten Logo Mark` (mobile headers & narrow rails: `Dot` + `Left Arm` + `Right Arm`)
  - `Abonten Logo Vertical` (login, onboarding, splash, cover boards)
- Because Penpot's `createShapeFromSvg` does not translate `<radialGradient>` fills automatically, apply native Penpot `fillColorGradient` (`type: 'radial'`) directly to `Left Arm` and `Right Arm` after importing the paths, and remove `base-background` / `svg-defs` wrapper nodes.
