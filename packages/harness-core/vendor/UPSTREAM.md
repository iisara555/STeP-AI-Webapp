# Upstream provenance

Copied from `iisara555/STeP-AI-Harness` at
`90ee71ca667c63284afe4996eddc7e8095b9a059` (MIT; license included).

- scorer, translation scope, task boundary and context budget are unchanged.
- `authority.js` adapts `authority-preflight.js` to accept organization YAML as
  a factory argument instead of reading organization files at module import.
  Each invocation receives its own tenant data; there is no mutable global roster.
- `simple-yaml.js` is the upstream parser used by the authority engine.
- `knowledge.ts` preserves the Desktop Thai retrieval/ranking logic; its file
  loading is replaced with a per-invocation array of authorized tenant sources.
- `../src/skill-labels.ts` adapts the staff-facing Thai title map from
  `desktop/src/skill-display.ts`; it contains UI labels only.
- `desktop/` retains the upstream document profiles/output parser, date helpers,
  document presentation presets and internal-media Prompt engine. Imports use explicit
  `.ts` extensions for web/server tooling. `starters.ts` uses Thai labels directly and
  exposes the team keys; it never uses team selection for authorization.
- `desktop/document-tools.ts` was resynced on 2026-12-19 to the pinned Harness `desktop-v0.6.65` (`757ded0`):
  all six Desktop document profiles (including `other`, ร่างเอกสารอื่น), every TOR and project variant, the
  invitation-only fields and `documentVariant`. The only web changes are `.ts` import extensions and the TOR
  reference order: the web reads the TOR content guide right after the date guide, so a long worked example does
  not use up its remaining context budget first; skipped references remain explicit in the review. No reference
  bodies are vendored; the operator imports those working files separately with their source commit. The
  invitation's RSVP/map links have their own fields beside the register of recipients (`web/src/InvitationSet.tsx`),
  so `formFields` in `../src/desktop-workflows.ts` leaves them out.
- `desktop/document-contract.ts` is `documentToolRule` and `isDocumentQuestion` from upstream
  `desktop/electron/document-tools.ts` at `desktop-v0.6.66` (`190a431`, adds the review-request pattern), unchanged apart from imports; upstream
  `documentRevisionMarkdown` is left out. The web's context assembly around it is in `../src/document-context.ts`.
  The Cloud Workspace runs the pinned engine's own copy; this one serves the Supabase pilot.
- `desktop/draft.ts` and `desktop/document-layout.ts` are upstream `desktop/src/` files, unchanged apart
  from `.ts` import extensions. `desktop/thai-typography.ts` also adds the `eastAsia` Thai language
  attribute needed by Word line breaking.
- `desktop/garuda-image.ts` is upstream `desktop/electron/garuda-image.ts` with the same pinned PNG bytes;
  only the decoding uses `atob` instead of Node's `Buffer`. Provenance and sizing are in
  `docs/third-party-notices/thai-garuda.md` (copied unchanged).
- `desktop/document-export.ts` is upstream `desktop/electron/export.ts` for the browser. The Word
  document, table layout and PDF page HTML follow the upstream layout with the browser-specific changes
  below. Changes: imports; `DocumentImage` is declared
  locally and image bytes are encoded with `btoa`; `pdfHtml` accepts extra `@font-face` rules; the
  spreadsheet, slide, Markdown-file and agency-template (`document-template.ts`) exports and file writing
  are removed; `exportDocx`/`exportPdfHtml` take a validated Desktop document and its owned images or
  parse an existing Markdown draft with upstream `markdownDocument`.
- The browser copy carries the same Thai export corrections as the Desktop release candidate: TOR
  agency/front-matter blocks are left aligned, Word receives both Thai language attributes for line
  breaking, and tables set explicit text alignment. The public STeP organization reference is included
  in the browser document request and trusted drafting contract; a different user-supplied agency remains
  authoritative for that task.
- 2026-11-17 resync: `desktop/draft.ts`, `desktop/document-layout.ts`, `desktop/document-presentation.ts`,
  `desktop/thai-typography.ts` and `desktop/document-export.ts` were brought to Harness `00c61e4` (branch
  `claude/saraban-nine`, the saraban output work) by a three-way merge from `90ee71c`, keeping the browser changes above.
  This brings the saraban print layout (memo title 29 pt and 20 pt labels, 2.5 cm indent, the ที่ and sender row of an
  external letter, "- ๒ -" page numbers from page 2, minutes order and spacing) and the TOR layout. Added with it,
  unchanged apart from `.ts` import extensions: `desktop/tor-layout.ts`, `desktop/tor-furniture.ts`,
  `desktop/invitation.ts` (needed by `document-presentation.ts`) and
  `desktop/step-tor-logo.ts` (decoded with `atob`; provenance in `docs/third-party-notices/step-tor-letterhead.md`).
  `pdfHtml` takes the upstream `presentation` and `qrs` arguments before the web's `fontFaces`; `InvitationQr` is
  declared locally; since 2026-12-28 the web draws the codes (`web/src/invitation-export.ts`) and `letterOf` applies
  the letter's recipient and the invitation print standard, as upstream `exportDocument` does. Not carried over: the TOR PDF header and footer
  templates (Desktop prints them with `printToPDF`; the browser print has no such hook), the invitation print fonts,
  and the export checks panel (`saraban-checks.ts`).
- `desktop/document-fonts.ts` is upstream `desktop/electron/document-fonts.ts` with a font loader in place
  of the file system, Web Crypto hashes and the platform `DOMParser`; the manifest pin, per-file hashes
  and the package edits are unchanged. The font files themselves are the unchanged upstream
  `desktop/assets/document-fonts/` set, served from `web/public/document-fonts/` with their licences.
- `desktop/teams.ts` keeps only the team ids and display names from upstream `manifest/teams.yaml`
  (no starter prompts, paths or routing); a team choice never grants access.
- `../src/assistant-profile.ts` copies the speaking-style fragments from `desktop/src/speaking-styles.ts`
  verbatim and the personality tones from `src/modules/user-memory.js`; the web adds only the field
  bounds and the line that ranks these preferences below the organization rules.
- `web/src/assets/avatars/` are the unchanged Desktop profile drawings (see its README).
- Public symbol assets in `web/public/step-symbol-*.svg` are the unchanged Desktop
  artwork; palette and usage come from upstream `DESIGN.md`. No logo is redrawn.

No organization registry, employee record or controlled document is included.
Import these separately into the tenant database with the operator tool.
