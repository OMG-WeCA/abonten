# AGENTS.md — Guidance for AI Agents Working on Abonten

> **Read [`SPEC.md`](./SPEC.md) before starting any work on this repository.**
> It is the authoritative product specification (vision, roles, modules, data model,
> workflows, NFRs, architecture, roadmap, glossary). Do not implement, refactor, or
> propose features that contradict it. If the spec is wrong or stale, **open a change to
> `SPEC.md` first**, then align the code.

## 1. What is Abonten?

Abonten is a multi-tenant **outdoor advertising (OOH) planning, booking, and measurement
platform** for the West & Central Africa (WeCA) market, aligned with **OMG WeCA**
(Omnicom Media Group West & Central Africa). It connects three stakeholder groups:

- **Media Partners** — register and publish billboard inventory.
- **Media Buyers / Planners** — discover inventory, plan campaigns with KPI estimates, and book.
- **Clients / Advertisers** — monitor live campaigns and daily proof of performance.

See `SPEC.md` §1–§4 for the full vision, market context, and personas.

## 2. Repository status

This repository contains a TypeScript NestJS/Next.js monorepo with versioned PostGIS
migrations. Build/run commands are in README.md and package manifests. Follow
`SPEC.md` §9 (Technical Architecture Direction) and §10 (Phased Delivery Roadmap), and work
in the smallest phase-appropriate slice.

## 3. Coding conventions (apply once code exists)

These conventions govern all future code. Adopt them at the first implementation commit and
keep them consistent.

- **Language & style:** TypeScript end-to-end is the recommended direction (`SPEC.md` §9
  option A). Use strict typing; no `any` without a justifying comment. Format with the
  project's linter/formatter (e.g., Prettier + ESLint) — do not introduce a second style.
- **API-first:** every feature is exposed through a versioned, OpenAPI-documented API. UIs and
  integrations consume the same API; no privileged UI-only paths.
- **Monorepo / bounded contexts:** organize by module (`identity`, `inventory`, `planning`,
  `booking`, `pop`, `monitoring`, `marketplace`, `reporting`, `platform-admin`, plus shared
  `core`/`contracts`). Start as a modular monolith; extract services only when load demands.
- **Data:** PostgreSQL with PostGIS for spatial data. Migrations are versioned code and must be
  reversible. Never store media in the database — use object storage.
- **Multi-tenant safety:** private queries are scoped by organization/tenant. Enforce RBAC
  server-side on every request. Marketplace listings and the explicitly public enrichment
  reference layers in SPEC §5.2 are intentionally shared; private derived context is not.
- **Audit:** material actions write to the append-only audit log. POP records are immutable once
  synced; corrections are appended, never overwritten (`SPEC.md` §5.4, §6.5).
- **Offline-first:** field POP capture and map tiles must degrade gracefully under low/no
  connectivity. Use optimistic UI, clear sync state, and conflict-free merges.
- **Localization:** store timestamps in UTC; format per user locale. English + French at launch.
  Multi-currency throughout (NGN, GHS, XAF, XOF, USD, EUR) with FX ref captured at quote time.
- **Tests:** add unit tests for domain logic and integration tests for API endpoints. Spatial,
  booking-conflict, and POP-sync logic are high-risk and must be covered.
- **Commits:** small, focused, with a clear message. Reference the `SPEC.md` section or roadmap
  phase your change implements.

## 4. Project structure (target layout)

Not scaffolded yet. When implementation begins, aim for:

```
abonten/
├─ SPEC.md                 # authoritative product spec (this repo's source of truth)
├─ AGENTS.md               # this file
├─ .gitignore
├─ apps/
│  ├─ api/                 # NestJS (or chosen backend) API
│  ├─ web/                 # Next.js marketing website (home + for-partners / for-planners / for-clients)
│  └─ mobile/              # React Native (Expo) field + client app
├─ packages/
│  ├─ contracts/           # shared types generated from OpenAPI
│  ├─ core/                # shared domain primitives
│  └─ ui/                  # shared component library (if applicable)
├─ migrations/             # versioned DB migrations
└─ docs/                   # supporting docs, ADRs, diagrams
```

Deviate from this layout only with a documented reason in the PR/commit.

## 5. Workflow notes for agents

1. **Start with the spec.** Read `SPEC.md` end-to-end. Map the requested task to a section and a
   roadmap phase (MVP/V1/V2). If a task touches multiple phases, do the earliest phase first.
2. **Inspect before changing.** Reuse existing patterns and module boundaries. Do not duplicate
   logic across contexts.
3. **Smallest complete slice.** Ship one vertically complete feature (e.g., site registration →
   approval → listing) rather than broad horizontal layers.
4. **Preserve tenant and audit invariants.** Any new entity must be tenant-scoped and must write
   audit entries for material changes.
5. **Verify before claiming done.** Run lint, type-check, and tests. For API changes, exercise
   the endpoint (and a negative case). For POP/booking logic, add or extend tests.
6. **Update the spec when reality diverges.** If you discover a missing entity, a wrong
   workflow, or an unclear requirement, update `SPEC.md` (and this file if conventions change)
   in the same change set.
7. **Do not commit secrets.** Use environment variables and the secret store; never hardcode
   credentials. `.gitignore` already excludes common secret/env patterns.

## 6. Things to never do without explicit instruction

- Do not create a branch or managed worktree unless asked; work on the existing checkout.
- Do not install dependencies or scaffold manifests in the spec phase.
- Do not bypass tenant isolation or RBAC, even for "quick" admin features.
- Do not delete or overwrite historical POP or audit records.
- Do not introduce a second language, framework, or styling system without a documented decision.

## 7. Seed Data

Seed data is **first-class** — every new feature should ship with seed data so devs can
immediately see and test it with a populated database.

### Where seed files live

- `apps/api/src/seed/` — organized by domain:
  `organizations.seed.ts`, `users.seed.ts`, `memberships.seed.ts`,
  `capability-overrides.seed.ts`, `billboard-sites.seed.ts`, `site-faces.seed.ts`,
  `site-metadata.seed.ts`, `rate-cards.seed.ts`, `site-assets.seed.ts`.
- `seed-ids.ts` — deterministic UUIDs for idempotent upserts and stable cross-references.
- `index.ts` — the orchestrator that runs all seeders in dependency order.

### How to run

```sh
docker compose up -d          # PostgreSQL+PostGIS, Redis, MinIO, Mailpit
pnpm seed                      # or: pnpm --filter @abonten/api seed
```

The seed connects to `DATABASE_URL` (default: the docker-compose Postgres) and uses
the migration DataSource (`src/data-source.ts`, `synchronize: false`) — it runs the
versioned TypeORM migrations to create the schema, then upserts all seed data. It is
**idempotent** — safe to re-run after schema or seed changes. To manage schema
separately, use `pnpm --filter @abonten/api migration:run` / `migration:revert`.

If the DB isn't running, the seed fails gracefully with a clear error and exit code 1
(no stack-trace crash).

### Seeded users for testing

| Email                     | Role              | Org                                 |
| ------------------------- | ----------------- | ----------------------------------- |
| `ama@accraoutdoor.com`    | org_owner         | Accra Outdoor Media (media_partner) |
| `kwame@accraoutdoor.com`  | inventory_manager | Accra Outdoor Media                 |
| `akosua@accraoutdoor.com` | field_operator    | Accra Outdoor Media                 |
| `yaw@accraoutdoor.com`    | org_admin         | Accra Outdoor Media                 |
| `chidi@mediareach.com`    | org_owner         | mediaReach OMD Lagos (agency)       |
| `aisha@mediareach.com`    | planner           | mediaReach OMD Lagos                |
| `emeka@mediareach.com`    | planner_admin     | mediaReach OMD Lagos                |
| `funke@unilever.com`      | org_owner         | Unilever West Africa (brand)        |
| `tunde@unilever.com`      | client_admin      | Unilever West Africa                |
| `ngozi@unilever.com`      | client_viewer     | Unilever West Africa                |
| `seyi@omg-weca.com`       | org_owner         | OMG WeCA (platform)                 |
| `adaora@omg-weca.com`     | platform_admin    | OMG WeCA                            |

Capability overrides: `akosua` (field_operator) is granted `REPORT_VIEW`;
`kwame` (inventory_manager) has `INVENTORY_DELETE` revoked.

12 billboard sites across Lagos, Accra, Douala, Cotonou and Abidjan with plausible
coordinates, formats (static, digital_led, 3d), dimensions and lifecycle statuses.
The Cotonou/Abidjan additions are explicitly synthetic, unpublished draft samples;
they do not imply verified inventory or enrichment coverage. There are 20 faces,
10 metadata records, 12 sample rate cards (NGN/GHS/XAF/XOF), and 7 placeholder
reference photo assets. Placeholder media is not capture evidence. Terms seed
scripts never fabricate an affirmative acceptance or acknowledgement.

### Convention for adding new seed data

When a feature adds or changes entities:

1. **Create or update** the relevant `seed/<domain>.seed.ts` file (or create a new one).
2. **Follow the existing idempotent pattern**: use deterministic UUIDs from `seed-ids.ts`
   and `repo.save(repo.create({...id, ...fields}))` (upsert by primary key). For PostGIS
   geometry columns, `repo.save` cannot bind raw SQL — use `repo.query` with a parameterized
   `INSERT ... ON CONFLICT (id) DO UPDATE SET ...` and `ST_SetSRID(ST_MakePoint($lng, $lat), 4326)`
   (see `billboard-sites.seed.ts`).
3. **Add new entities** to the orchestrator `index.ts` in **dependency order**
   (parents before children). Register new entities in the entities barrel
   (`src/common/entities/index.ts` — `ENTITIES`), which both `DatabaseModule` and the
   migration `DataSource` (`src/data-source.ts`) use. Add a corresponding `CREATE TABLE`
   to the initial migration (or a new migration) so `migration:run` creates it.
4. **Seed data should be realistic** and cover the WeCA market context (Nigeria, Ghana,
   Benin, Côte d’Ivoire and Cameroon; plausible street names and local currencies).
   Mark synthetic samples clearly. Missing enrichment, media evidence and consent
   must remain missing; never invent measured counts or acceptance events.
5. **Run `pnpm seed`** to verify it works, then `pnpm build && pnpm type-check && pnpm lint`
   to ensure the seed type-checks and lints clean.

## 8. Brand Identity, Colors & Theming

> **Logo lockups & usage rules:** Read [`docs/BRANDING.md`](./docs/BRANDING.md) before
> placing or updating Abonten branding in web, mobile, Penpot, or decks. Canonical SVGs
> and transparent PNGs live in `apps/web/public/images/` (`abonten-logo-horizontal*.svg`
> for desktop headers, `abonten-mark.svg` for mobile headers/favicons/app icons, and
> `abonten-logo*.svg` vertical lockups for login/onboarding/covers). Never use the old
> stack (`layers`) icon or a red square `A` placeholder badge as the brand logo, and keep
> logo wordmarks lowercase **`abonten`** (Lato Black).

Abonten uses the **OMD brand color palette** (from omd.com brand materials):

| Token       | Hex                                               | Usage                                                                          |
| ----------- | ------------------------------------------------- | ------------------------------------------------------------------------------ |
| Brand Red   | `#E4002B`                                         | Primary accent (buttons, links, highlights)                                    |
| Brand Black | `#0A0A0A`                                         | Dark surfaces, primary text (raw palette)                                      |
| Navy        | `#0A0E27`                                         | Deep navy — web dark-mode background (OMD-style marketing aesthetic)           |
| Brand White | `#FFFFFF`                                         | Light backgrounds                                                              |
| Light Gray  | `#F5F5F5`                                         | Muted/surface backgrounds                                                      |
| Medium Gray | `#6B7280`                                         | Muted text, borders                                                            |
| Dark Gray   | `#374151`                                         | Secondary text                                                                 |
| Accents     | `#FFB020` `#3B82F6` `#2DD4BF` `#A855F7` `#FB923C` | Vibrant accents for icons, badges, stat numbers (gold/blue/teal/violet/orange) |

### Semantic token system

Raw hex values are mapped into **semantic tokens** — the only color references
allowed in components:

| Token           | Light     | Dark      |
| --------------- | --------- | --------- |
| `primary`       | `#E4002B` | `#E4002B` |
| `primary-hover` | `#C20028` | `#C20028` |
| `background`    | `#FFFFFF` | `#0A0E27` |
| `surface`       | `#F5F5F5` | `#131A3A` |
| `surface-2`     | `#FFFFFF` | `#0E1530` |
| `foreground`    | `#0A0A0A` | `#FFFFFF` |
| `muted`         | `#6B7280` | `#9BA8C7` |
| `border`        | `#E5E7EB` | `#243056` |
| `success`       | `#16A34A` | `#34D399` |
| `warning`       | `#F59E0B` | `#FFB020` |
| `error`         | `#DC2626` | `#FF5470` |
| `info`          | `#2563EB` | `#3B82F6` |

### Rule: always use semantic tokens, never raw hex

In components, use Tailwind utilities that reference semantic tokens:
`bg-background`, `text-foreground`, `bg-primary`, `text-muted`, `border-border`,
`text-success`, `bg-warning/10`, etc. Never write `bg-[#E4002B]` or `text-[#0A0A0A]`.

### Where theme files live

- **Web**: `apps/web/src/styles/theme.css` — raw palette + semantic tokens via Tailwind v4
  `@theme`, with `[data-theme="dark"]` overrides for dark mode.
- **Mobile**: `packages/ui/src/theme.ts` — same palette + tokens exported as JS objects
  for React Native (imported by the Expo app).

### How to swap the theme

Edit `theme.css` (web) and `theme.ts` (mobile) — change the `@theme` / object values.
All components using semantic tokens automatically pick up the new palette. To add
dark mode for a new token, add a `[data-theme="dark"]` override in `theme.css`.

### Dark mode

The web app uses a `[data-theme="dark"]` selector on `<html>`, managed by
`ThemeProvider` (`apps/web/src/components/ThemeProvider.tsx`). The marketing site
defaults to **dark** (the OMD navy aesthetic) when no preference is stored. The semantic CSS
variables are overridden in the dark block — no `dark:` prefix needed in components.

## 9. Hosting: the `/abonten` subpath is temporary scaffolding

The current `/abonten` subpath/base-path hosting — e.g., `basePath: '/abonten'` in
`apps/web/next.config.mjs` and `/abonten`-prefixed routing or asset URLs — is
**temporary deployment scaffolding** for preview/transitional hosting. It is **not**
Abonten's final production deployment shape and **not** a product or repository requirement.

- Treat `/abonten` URL prefixes and `basePath` as temporary, configurable deployment
  details; do not hard-code or normalize them into code, tests, docs, or tooling.
- Future routing, asset, and deployment work must not assume `/abonten` prefixes are
  permanent (links, redirects, sitemaps, static assets, reverse-proxy rules, etc.).
- The final deployment shape is deliberately unspecified. Keep it configurable and do
  not invent or commit to a canonical host/domain until the operator decides.
