# AGENTS.md

## 0. Principles & Code Style

- Prefer explicit, local code and SSR-first request flow
- File paths and trace paths should make request flow easy to follow; add helpers only when readability or reuse is clear
- Shared named shapes live in `apps/<service>/types.d.ts`
- Use `types.*` directly in JSDoc; do not use local typedef bridges
- Exported/shared module functions require JSDoc; short page-local helpers do not unless non-obvious
- Keep Korean descriptions short and describe function/param roles, not implementation details
- `MUST` = required; `DEFAULT` = choose unless there is a clear reason; `EXCEPTION` = justified only

---

## 1. Stack & Structure

- Stack: PocketBase (JSVM), PocketPages (SSR, file routing), EJS, HTMX (2.x), Alpine.js, UnoCSS presetWind4 (Tailwind CSS v4-compatible utilities)
- Service root: `apps/<service>/*`
- `pb_hooks/pages` = routing root
- `apps/<service>/pb_hooks/pages/+config.js` = service plugin/config entry
- `apps/<service>/pocketpages-globals.d.ts` = editor globals/plugin helper typing
- route groups such as `(site)` and `(reader)` group layouts without adding URL segments
- `xapi/*` = no-layout HTMX/partial HTML interaction
- `api/*` = JSON API for `fetch`; avoid PocketBase built-in `/api/*` names
- `_private/*` = internal partials, services, utils, modules

---

## 2. Shared Packages

- DEFAULT: Before adding AI or OneSignal logic, check and reuse existing packages under `packages/ai` and `packages/onesignal`.
- DEFAULT: For TTL cache on PocketBase `$app.store()` or PocketPages `store()`, use `packages/utils/store-cache.js` before adding ad hoc cache indexes or expiration logic.
- MUST: Use `packages/utils/dateutil.js` for business-date/date-only parsing, formatting, comparison, day ranges, and timezone handling.
- MUST: For PocketBase `date` fields with date-only values, use `dateutil.toDateOnlyIso(...)`.
- MUST: Values compared with PocketBase dates in filters/SQL, or written by raw SQL, use `dateutil.dbStartOfDay(...)` / `dateutil.dbEndOfDay(...)` for day ranges and `dateutil.toDbDateTime(...)` for other instants; never bind `toISOString()` output.
- `dateutil.startOfDay(...)` / `dateutil.endOfDay(...)` are for in-code date calculation only.

---

## 3. Routing & Params

- filename = URL meaning
- `index.ejs` = directory default route
- prefer explicit names like `new.ejs`, `edit.ejs`, `[slug].ejs`
- use `[param]` only when static path is insufficient
- `params` = route params only
- query = `request.url.query`
- EXCEPTION: `params.__flash` only

---

## 4. Page / Middleware / Load

- `+load.js` runs once at page level
- `+middleware.js` runs hierarchically
- DEFAULT: page-specific data or meta -> page `<script server>`
- DEFAULT: shared request preprocessing or data loading across child routes -> `+middleware.js`
- DEFAULT: avoid `+load.js` unless structure clearly requires it
- MUST: page-only logic stays in page
- MUST: shared domain or pure logic across unrelated routes -> `_private` module
- MUST: middleware early return sends response explicitly

---

## 5. Rendering

- shared UI -> `+layout.ejs`
- page-specific UI -> page file
- layout sees leaf-page data only
- template = render only
- avoid heavy logic or formatting logic in template
- allowed: simple `if`, simple loop, short expression
- DEFAULT: full-page form mutations use POST -> redirect -> message -> GET
- DEFAULT: use HTMX only for partial updates with clear UX benefit, such as preserving scroll, focus, open panel, or list position
- HTMX returns partial HTML, redirect, or an empty 200 with response headers; never layout HTML
- DEFAULT: reuse shared markup via `_private` partial

---

## 6. `_private` & `resolve`

- `_private` is internal only; use it for partials, services, utils, and internal modules, never route-exposed
- partials take minimal props only
- DO NOT pass full context such as `request`, `response`, `api`, `resolve`, full `params`, full `data`
- `_private` modules use CommonJS only
- plain `_private` `require()` is fine for fixed wiring
- page-only bulky logic should become local helpers before `_private` extraction
- extract to `_private` only when a named domain step makes route/page flow easier to read
- do not hide DB writes, redirects, response building, or request-context choices behind vague helpers
- choose request-context dependencies at entry level, then inject them
- use `_private`-relative names like `resolve('moduleName')`; do not use `resolve('/_private/...')`
- do not chain or default to `resolve()` inside `_private`

### `_private` naming

- `*-service.js`: external integrations or clear named domain steps
- `*-data.js`: feature-specific reads and data preparation
- `*-view.js`: Record-to-view data mapping
- `*-response.js`: HTMX/API response helpers
- `roles/*.js`: pure domain rules without DB access or response building
- `_private/*.ejs`: shared UI partials
- EXCEPTION: use a domain-first name when it communicates the responsibility more clearly; do not rename existing files only to satisfy this convention

---

## 7. Redirect, Roles & Logging

- use `redirect('/path', { status, message })`
- use redirect option `message`, not `flash`
- do not build flash query manually
- read flash via `params.__flash`
- MUST: before redirect, log with `dbg(event, { status, redirectTo, message })` or `dbg(event, { status, redirectTo, error })`
- roles live in `_private/roles/*`
- roles handle domain logic only
- MUST: no DB write, redirect, response building, or hidden DB query in roles
- MUST: role input must be prepared data only
- `dbg` = debug, `info` = normal flow, `warn` = expected issue, `error` = failure
- DEFAULT: log at request entry, branch point, DB access, mutation, and error
- DEFAULT: log key fields, not full `Record` dump

---

## 8. PocketBase / JSVM

- Scope: PocketBase JSVM server code and imported shared modules; browser assets, tests, and Node tooling are excluded
- ES6 only
- sync code only
- CommonJS only
- no `async/await`
- no Promise-based flow
- `apps/<service>/pb_data/types.d.ts` = JSVM runtime API
- `apps/<service>/pb_schema.json` = schema truth
- MUST: Before changing `pb_schema.json` or any collection/field, follow `DBSCHEMA.md`
- `apps/<service>/types.d.ts` = shared JSDoc shapes
- use `record.get('field')`, not `record.field`
- DEFAULT: Keep app/domain collection API rules locked (`null`) and access records through PocketPages routes; open rules only for features that explicitly require direct Record API or realtime access
- MUST: Direct `$app`/`txApp` DB access in PocketPages request routes does not apply collection API rules; set the owner/user ID from `request.auth` on create, and verify the current user's ownership on read/update/delete in the query or through an already-authorized parent relation
- MUST: When multiple DB writes form one atomic business operation, wrap them in `$app.runInTransaction(function (txApp) { ... })`
- MUST: Inside a transaction, use `txApp` for all DB reads/writes and keep external I/O or long-running work outside
- when wiring schema relations, resolve the target collection and use its actual `collection.id`; never hardcode relation IDs
- self relation = post-create update

---

## 9. Frontend

- Consult the `modern-web-guidance` skill when implementing or changing UI behavior in HTML, CSS, or browser JavaScript.
- Prioritize existing SSR, PRG, HTMX, Alpine, and UnoCSS rules; do not perform unrequested bulk modernization or add dependencies.
- Do not apply this skill to server JSVM code, backend logic, or simple text or path changes.
- Alpine is UI helper only
- no business logic or complex state
- use for toggle, modal, tab, and short local UI state
- Datastar is opt-in only for pages where server-driven patches or realtime state clearly reduce complexity
- Do not share the same UI state between Alpine and Datastar on one page
- Keep the UnoCSS Wind4 preflight reset disabled; `tailwindcss` is editor/formatting tooling only, not the app CSS runtime
- UnoCSS classes must be complete literals in scanned files

---

## 10. AI Workflow & Structure Analysis

- Layer first: PocketPages or PocketBase
- Single-file, low-impact -> open the file directly
- Multi-file or unclear impact -> targeted `./task.sh index <service> --section <name>` first
- Full index only when multiple sections are needed
- Service code change -> run `./task.sh verify <service>` (lint + tsc + diag) once after the edits are complete, from **Windows Git Bash**
- Shared `packages/*` change -> run `./task.sh verify` without a service to check all apps
- PocketBase or `scripts/patches/*` change -> run `npm run test:pocketpages-compat`; patch change -> also run `npm run test:pocketpages-patches`
- MUST: When fixing behavior in `scripts/patches/*`, add a regression test: real PocketBase interaction -> `apps/sample/__tests__`, pure logic -> `scripts/pocketpages-*.test.mjs`; temporarily revert the fix to confirm the test fails, then restore it

Use index sections when relevant:

- `impactByFile` first when impact is unclear
- `partials` before `_private/*.ejs` partial change
- `resolveGraph` before `_private/*.js` module change
- `routeLinks` before route, redirect, `href`, `action`, `hx-*` change
- `--collection <name>` before collection or field change; open the lines listed under `sql` because SQL fields are not indexed
- `routes` when route list or path matters

---

## 11. Source of Truth

- Project policy and code style: `AGENTS.md`
- Collection and field definitions: `apps/<service>/pb_schema.json`
- PocketBase schema behavior and `pb_schema.json` authoring rules: `DBSCHEMA.md`
- PocketBase JSVM runtime API: `apps/<service>/pb_data/types.d.ts`
- Shared service types: `apps/<service>/types.d.ts`
- PocketPages framework behavior: `.docs/pocketpages/*`
- PocketPages version-specific caveats: `.docs/pocketpages-notes.md` (supplementary behavior notes, not project policy)
- PocketBase behavior: `.docs/pocketbase/*`
- If documentation is ambiguous, inspect existing local service patterns without overriding schema or runtime types.
