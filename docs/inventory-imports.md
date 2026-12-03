# Partner site imports on the existing release

This candidate is based on live source `43e299c70227b0d65e2b35e616ce6b6eb7d2cf43`.
Contract: `abonten-sites-v2`. Import creates drafts only and preserves the existing
publication, marketplace and media-kind policies. It does not add capture-policy
versioning, alter existing listing requirements, or include invitation/planning/mail changes.

## Partner workflow and template

Open Sites → Import sites in the owning media-partner organization. Download the
template, fill Sites, Faces, Rates and Media, then upload for validation and preview.
Correct field/row errors, review incomplete-draft warnings, optionally upload the
named original media files, and explicitly choose Create drafts. No preview, upload
or commit submits, approves, verifies or publishes inventory.

One Sites row is a physical structure; Faces rows are advertising faces/screens;
Rates rows are site-default or face-specific effective prices; Media rows describe
individual original files. Match stable site codes and face labels across sheets.
Exact headers are defined in `IMPORT_COLUMNS`; guide/example/check cells never create
records or execute formulas. Face area is derived from width × height. Preserve
leading-zero codes as text. Numeric fields use numeric cells, booleans use Excel
booleans or TRUE/FALSE, and dates use valid Excel dates or strict ISO text. Capture
timestamps require timezone information; unknown capture times remain missing.

The template retains seven sheets and 200 blank prepared rows. The visible contract
marker and custom property identify v2. Explicit v1 workbooks are rejected with an
actionable version error. The original unversioned preparation workbook remains
accepted when its exact headers and input values match v2. The v2 input contract remains a five-kind media preparation subset.

Supported media kinds are only `front`, `context`, `night`, `diagram`, and digital-only
`board_video`. `wide`, `close_up`, `panorama`, and `site_video` are rejected rather than
renamed or mapped. Add dated wide and close-up photos plus a site video or full360
panorama through the draft UI before publication. Existing publication rules also require
at least one bookable face with current applicable prices, digital booking details where relevant,
and existing permit/location checks. Missing evidence can still be saved as a draft;
the ordinary review/publication workflow decides readiness later.

## Limits and integrity

- XLSX up to 5 MiB; 200 sites, 1,000 rows per child sheet, 200 media entries.
  Archives are bounded to 200 entries, 16 MiB expanded and 4 MiB per entry.
- Reject malformed archives/XML, macros, external links, unsafe paths, suspicious
  expansion and formulas in input fields. Guide/check formulas are ignored.
- Site codes are ASCII 1–64 characters; matching trims and ignores case. Ambiguous
  references, duplicate codes and incompatible/overlapping rates are errors.
- Upload media individually; no archive extraction or arbitrary URL fetching.
  Filenames are unique flat names up to 120 characters. Still JPEG/PNG/WebP images
  are limited to 10 MiB, 40 megapixels and 10,000 pixels per dimension. H.264 MP4 or
  VP8/VP9 WebM board recordings are limited to 50 MiB, 60 seconds and 1920×1080 pixel
  area. Total staged media is limited to 500 MiB per job.
- Parser consistency checks remain scoped to imports. Existing inventory DTOs,
  ownership, provenance, media validation, pricing and audit services perform writes.
  No manual-create, submission or listing rule is replaced by the parser.
- Market references must resolve to an existing UUID in the declared country.
  CSV error reports quote values and neutralize formula prefixes/control characters.

## Durable recovery and concurrency

Immutable normalized plans, actor/session/organization context, hashes, row states,
created IDs and media intents are persisted. Reuploading the same valid facts reopens
the same journal. Invalid inputs retain distinct source-byte identity. Commit and
resume require the expected plan hash and current bulk-import/create/edit permissions.

Each site's parent, faces, prices, provenance, audits, code claim and success journal
share one database transaction. Worker death before commit rolls them back. Lost
acknowledgements are reconciled against the journal before retry. Persistent claims
and advisory locks prevent conflicts across batches and competing manual code writes.
Existing stock is never overwritten; original imported codes remain reserved after edits.
The importer rejects replay of an operation ID already belonging to another site.

Workers resume queued jobs on startup and process at most one unit across processes.
Parser workers, upload admission, SQL work and raw object-store waits are bounded.
Pause acts between units; a unit already running may finish. Resume retries unfinished
work after fresh user/session/membership/capability checks. Authorized colleagues may
resume under their own identities. Archive retains history and frees an unfinished-job
slot; reupload reopens the same journal without recreating completed inventory.

Media has durable staging intent, immutable generated keys, byte hashes and stable
operation IDs. Actual bytes are verified before domain attachment. Unknown capture
metadata stays unknown, originals/provenance are retained, and nothing is independently
verified by the import. Uncertain storage outcomes preserve bytes for reconciliation;
late object completion cannot perform abandoned database writes. There is no universal
exactly-once guarantee across database and object storage.

## Deployment and rollback

Only new migration `InventoryImports1760000009000` is registered after the existing
production migrations through `1760000008000`. It creates four journal/claim tables, indexes,
and the code-protection trigger/function. It neither rewrites existing inventory nor
changes the existing media constraint. Existing migrations `7000` and `8000` are retained unchanged; neither is newly applied.
Readiness requires the importer schema/trigger plus existing media-evidence columns,
operation-id index, site request-id support and the existing media_requirements_version column. The API fails closed when prerequisites
are missing; it never migrates itself.

Before an authorized deployment, confirm the actual migration ledger and existing
media schema, back up database/media, apply only the reviewed new migration, deploy
the matched API/UI and workbook asset, and run staging smoke/recovery checks. Include
`apps/api/assets/Abonten_Site_Import.xlsx` in the release or set the controlled
`INVENTORY_IMPORT_TEMPLATE_PATH`. Existing native image/video tooling remains required.
No new secrets or grants are introduced.

Rollback preserves journals, claims and original objects. Migration9000 refuses to
remove a journal containing created-site history. An older application can remain
subject to code reservations; review that trigger compatibility rather than removing
history. Staged objects and archived jobs are retained; an automatic cleanup policy
is not part of this release. Quotas do not replace organization-wide storage monitoring.

Use the existing importer checks against the selected release. The two explicitly legacy-only
unit cases (front-only publication guidance and readiness without media_requirements_version)
do not describe production and are excluded transparently without modifying test files.
Run the unchanged production-schema integration suite only against a disposable database;
it includes rejection of the older schema, transaction failures, competing workers, lost
responses, revoked access and process termination. Browser QA also uses disposable services.

