# Technical plan, stage 5 (`/plan`), draft 1, 2026-10-21

## Context

The CPO approved the design spec (`docs/design-spec.md`, draft 2) on 2026-10-21. This plan is the Engineer's answer to it: how to build the MVP of the CRA and AI Act status-and-deadline dashboard for vendors of AI credit-scoring software.

The paid pilot starts **2026-11-15**, with one vendor paying €36k and one bank co-paying €15k once its legal review is done. The plan is scoped to what can be pilot-ready on that date. Everything else is phased after it.

Inputs read: `docs/design-spec.md`, `docs/prd.md`, the `CLAUDE.md` decision log, `docs/opportunity-brief.md`, the fresh-review section of `docs/ceo-review.md`, `README.md`, `schema.sql`, `build_db.py`, the `*.json` files and `regtech_cyber.db`.

**No code is written until the CPO approves this plan.**

## Headlines

1. **The pilot can start on 15 Nov, but not with everything.**
   - **Day 1:** the vendor workspace, with requirements, AI risks and Art. 14 clocks. **Drills only.**
   - **Real incident data:** only after the external pentest, around 7 Dec.
   - **Bank access and exports:** only after the pentest *and* legal sign-off on the disclaimer (D-4), target around 11 Dec.
   - This still fits success metrics P1, P2, P4 and P6.
2. **Stack:**
   - Python 3.12 and Django 5.2 LTS, server-rendered with HTMX; PostgreSQL 16; Keycloak (EU) for sign-in with MFA; WeasyPrint for PDF/UA exports.
   - EU-headquartered hosting (OVHcloud or Scaleway), with AWS Frankfurt as fallback.
3. **Tenant isolation is enforced in the database:**
   - row-level security on every tenant table;
   - customer sessions use a separate database role that can only read column-limited `cust_*` views.

   So D1 (customers never see clocks or filing times) is guaranteed by the database, not just by the screens.
4. **Deadline engine:**
   - **Authoritative:** a pure Python module, needed for the before/after previews.
   - **Independent check:** a revised Postgres `cra_deadline_check` view, which tests compare against the Python engine.
5. **D7 and D8:** accept all four proposals. Close states (plus reopen) and drill mode go in the pilot cut. Linked events get their table now and their screens in phase 1b. Events stay out of CSV import, which saves about 3 days.

## Architecture and stack

| Layer | Choice |
|---|---|
| App | Python 3.12, Django 5.2 LTS (supported to April 2028), server-rendered templates, HTMX, about 150 lines of plain JavaScript (countdown, tab title, clock-skew check) |
| Database | Managed PostgreSQL 16, EU region, encrypted, point-in-time recovery, multi-AZ |
| Live clock strip | HTMX polls every 30 s. Countdowns come from server time. Polling does **not** reset the idle timer. |
| Identity | Keycloak 26, EU-hosted, over plain OIDC: vendor SSO through brokering; customer admins as invited local users with MFA required (passkey or authenticator app, no SMS); step-up re-authentication |
| PDF | WeasyPrint, PDF/UA-1, checked with veraPDF |
| Jobs | One scheduled management command: the nightly audit entry for evidence that has gone stale |
| Files | None in the pilot: evidence is links only (C5) |
| Hosting | EU managed platform: 2 app instances plus a multi-AZ database, enough for 99.5% availability |
| CI | GitHub Actions: pytest, Hypothesis, Playwright with axe-core, pip-audit, Bandit or Semgrep, secret scanning |

**Not used:** a single-page app, GraphQL, microservices, or Django admin in production. Leaving out the admin enforces "no support-staff access to tenant data".

## Data model (summary)

**Conventions:** UUIDs in URLs. All times `timestamptz` in UTC, truncated to the minute (enforced by CHECK). Every tenant table carries a `vendor_tenant_id`.

- **Tenancy:**
  - `tenant` (vendor or customer, with a parent vendor);
  - `user_account`;
  - `role_grant`, with history. The responder role is looked up on every request.
  - `customer_invitation`;
  - `activity_sharing_setting`, defaulting to "organisation" (D9);
  - `system_setting`: disclaimer template, `month_rule`, retention. Changes are audited and need no release.
- **Reference data (R-X1, nothing hard-coded):**
  - `annex_iii_category`, `requirement_set`, `requirement` (with a `pending_oj_check` flag);
  - `category_requirement_set`;
  - `taxonomy` (with `licence_status`) and `taxonomy_item`;
  - loaded from YAML in `data/catalog/`.
  - **`regtech_cyber.db` is not loaded** (IP not cleared).
- **Registry and status per version (D3):**
  - `product`, `product_version` (carry-forward), `deployment`;
  - `requirement_status`, `ai_risk`, `ai_risk_requirement_link` (informational only);
  - `evidence_item` (links). "Evidence stale" is computed when read and can never be set by hand.
- **`finding` → `art14_event`** (0 rows today, so this is a schema change only):
  - `actively_exploited` becomes `event_type` (vulnerability or severe incident); `reported_at` becomes `awareness_at`.
  - The filing columns are kept. Status becomes `open`, `closed_reporting_complete` or `closed_not_reportable`.
  - Title and description move to a responder-only `art14_event_detail` table, encrypted at the application level in phase 1b.
  - The disclosure, bug-bounty and CVSS fields are dropped.
  - New fields: product and version, assigned responder, started_by, started_via, awaiting_responder, `is_drill` (cannot change after creation).
  - New tables: `art14_event_deployment`, `art14_users_informed` (one row per deployment, with a customer reference and withdrawal fields), `art14_event_link`, `drill_outcome`.
  - Triggers: drill status can't change; drills can't be released; filing times can't be earlier than awareness.
- **`cra_deadline_check`** moves to Postgres:
  - it includes severe incidents;
  - the final report for a severe incident is notification + 1 month, clamped;
  - it adds a `stopped` state.
  - SQLite can't do this: `date('2027-01-31','+1 month')` gives 2027-03-03.
- **`audit_event`:**
  - append-only, enforced by having no UPDATE or DELETE rights, a trigger, and a hash chain;
  - incident values are masked when displayed or exported, never deleted;
  - for D9 it stores the real actor plus `shared_as`. The vendor sees a name only when the entry *and* the current setting are both "named".
- **Exports and imports:**
  - `export_record`: export ID plus SHA-256. The files aren't stored.
  - `import_batch`: preview, then all-or-nothing.
- **Existing knowledge base:**
  - remove `finding`, `security_changelog` and `cra_deadline_check` from `schema.sql`, and the findings loader from `build_db.py`;
  - delete `findings.json` and rebuild `regtech_cyber.db`, checking the counts are unchanged (8 / 9 / 17);
  - add a `.dockerignore` so the book-derived content can never be shipped.

## Authorization and isolation

1. **Database roles:**
   - `app_vendor` works under row-level security on the tenant id;
   - incident-detail tables additionally require `app.is_responder`;
   - `app_customer` can read only the `cust_*` views, with no base tables.
2. **Request context:** middleware sets `app.tenant_id` and the responder flag (`SET LOCAL`), from a fresh lookup on every request. If the context is missing, queries return 0 rows.
3. **Application policy:** `apps/authz/capabilities.py` encodes the design's permission matrix. A test fails the build if any route has no declared capability.

**Not-found behaviour:** anything outside the caller's scope gets the same 404 as a UUID that doesn't exist. The customer incident page looks identical whether the vendor has no events or only unreleased ones.

**Sessions:**
- idle timeouts of 8 h for vendor users and 30 min for customer users;
- absolute limits of 24 h and 8 h;
- "Mark informed" needs a fresh MFA step-up: `auth_time` no more than 5 min old, valid for one action.

**Isolation tests (block merges):**
- **Route matrix:** for every role, request objects belonging to other tenants and other customers; expect byte-identical 404s.
- **Database:** the customer role is denied every base table; no context gives 0 rows.
- **Responder role:** revoking it mid-session takes effect on the next request.
- **Non-inference:** "no events" and "only unreleased events" give identical responses.
- **Export content:** exports contain no awareness or filing times and no drills.

## Deadline engine

`apps/art14/deadlines.py` is pure Python. Deadlines are computed when read and never stored.

- **Clocks:**
  - early warning = awareness + 24 h;
  - notification = awareness + 72 h;
  - vulnerability final report = fix + 14 days;
  - severe-incident final report = notification filing + 1 month.
- **Month rule:** `calendar_clamp_utc` (D10, the default) or `days_30`, configurable.
- **States:** met, late, open, overdue, not started, stopped.
- **Local-time input** (`localtime.py`):
  - a time more than 60 s in the future is rejected;
  - a skipped DST hour is rejected;
  - a repeated DST hour needs an explicit offset choice.
- **Tests:**
  - **Fixed EU DST dates:** 2026-10-25, 2027-03-28, 2027-10-31.
  - **Month ends:**
    - 31 Jan → 28 or 29 Feb, 31 Mar → 30 Apr, 31 Dec → 31 Jan;
    - a 23:30 UTC filing on 31 Jan gives 28 Feb, not 1 Mar.
  - **Exact boundaries:** filed exactly at the due time is met; a minute later is late.
  - **Hypothesis property tests:**
    - exact 24 h and 72 h gaps;
    - converting to local time and back gives the original;
    - the clamp rule holds;
    - due times only move later when the start moves later.
  - **Awareness edits and reclassification:** they shift exactly the right clocks.
  - **Differential test:** Python and the Postgres view agree.
  - **Golden file** `tests/golden/deadlines.csv`, for P3 (zero deadline errors), readable by legal.

## Modules → screens → requirements

| Module (`apps/…`) | Screens and flows | Covers |
|---|---|---|
| `tenancy` | S-14 users and roles, customer access; F-1 | NFR-1, NFR-2, D5 |
| `identity` | S-0, step-up on S-10 | NFR-1, D6 |
| `authz` | all | 2.3, OQ2, D4 |
| `audit` | S-16, audit export | NFR-3, D9 |
| `catalog` | S-14, taxonomy seeding | R-X1, D-1 |
| `registry` | S-14, setup checklist | D3 |
| `requirements` | S-3, S-4 | R-1 |
| `airisks` | S-5, S-6 | R-2, OQ3 |
| `art14` | S-1 strip and tab title, S-7, S-8, S-8a, S-9, S-11, S-12, S-13, drills | R-3, D4, D7, D8, D10, NFR-4 |
| `release` | S-10 | R-4, Art. 14(8) |
| `customer` | S-B0 to S-B7 | R-4, OQ1, D1, D2, D9 |
| `imports` | S-15 | CSV import |
| `exports` | S-17, S-B6 | NFR-3, NFR-8 |
| `ui` | shell, disclaimer footer, design tokens | NFR-8 |

## D7 and D8 recommendations

- **D7, close states:** accept, in the pilot cut (about 1.5 ed).
  - "Closed – reporting complete" is allowed once all three filings are recorded.
  - "Closed – determined not reportable" needs a rationale, and the clocks show `stopped`.
  - **Added:** reopening needs a reason and is audited (about 0.5 ed).
- **D7, linked events:** accept the model of two linked events (each with its own clocks and filings). Rejected alternative: one event with two types. The table goes in now and the screens in phase 1b (about 2 ed).
- **D8, drill mode:** accept, in the pilot cut (about 2.5 ed). Before the pentest, drills are the only events allowed.
  - Drills use the same code path as real events.
  - The database guarantees separation: drill status can't change, drills are filtered from customer views, they can't be released, and they're excluded from counts.
  - If a real event is logged as a drill by mistake, the fix is to log it again as a real event and close the drill.
- **D8, no events in CSV import:** accept. Saves about 3 ed. A responder-only historical import can come later if asked for.

## Phased delivery (2 engineers; ed = engineer-days)

- **Phase 0, foundations (22–30 Oct), about 17 ed:**
  - scaffold, CI, dev, staging and prod (3);
  - Keycloak, MFA and sessions (3);
  - tenancy, RLS, roles, authz and the route-matrix harness (4);
  - audit log (2);
  - deadline engine and tests (3);
  - catalog loader (2).

  **Content dependency:** the PM or legal writes about 35 requirement rows (CRA Annex I Parts I and II, AI Act Art. 15) by 30 Oct.
- **Phase 1a, pilot cut (ready 13 Nov), about 21 ed:**
  - shell, clock strip, tab title, disclaimer and banned-word check (3);
  - setup and registry (3);
  - requirements (3);
  - AI risks (2.5);
  - Art. 14 log, start-clock, detail, filings, awareness edit, close and reopen, drills (6.5);
  - audit screen (1.5);
  - accessibility pass (1.5).

  Phases 0 and 1a need about 38 ed against about 34 available, so **reclassify and CSV import slip to week 1 of the pilot**. P1 has a 4-week window, so this fits.
- **Phase 1b (16 Nov to about 11 Dec), about 30 ed:**
  - reclassify, CSV import, linked events, carry-forward and the stale-evidence job;
  - customer workspace and invitations;
  - mark informed with step-up and withdrawal, plus per-customer references;
  - PDF/UA and CSV exports with hashes;
  - application-level encryption of incident details;
  - **external pentest around 30 Nov to 4 Dec**, plus about 3 ed of fixes.

  **Gates:**
  - real incident data only once every critical and high pentest finding is fixed;
  - bank access only once that is done *and* legal has signed off on the disclaimer and the "About this information" text.
- **Phase 2 (2027):**
  - export verification screen;
  - file uploads with malware scanning;
  - customer identity federation;
  - historical import;
  - 5(c) as data;
  - alerts (depending on P8).

## Security and testing

- **Unit tests:** engine, local-time handling, masking and anonymisation renderer, CSV validation, formula-injection escaping.
- **Integration tests on real Postgres:** RLS, roles, triggers, all-or-nothing import, optimistic locking.
- **Isolation suite:** runs on every pull request.
- **Accessibility:**
  - Playwright with axe-core at 320 px and desktop;
  - keyboard scripts for S-8, S-8a, S-9 and S-10;
  - manual NVDA and VoiceOver checks;
  - veraPDF;
  - colour-contrast check.
- **Copy checks:**
  - a scan for banned words ("compliant", "certified", "secure", "bank" in UI chrome, and the rest), with an allowlist for the disclaimer;
  - no green, red or amber status tokens.
- **Application security:**
  - OWASP ASVS L2 checklist;
  - strict CSP and HSTS;
  - rate limits on sign-in and exports;
  - dependency, static-analysis and secret scanning;
  - no incident text or personal data in logs;
  - break-glass procedure for operator database access.
- **Pentest scope:** isolation, the responder boundary, authentication and step-up, CSV and PDF injection, export integrity, and inference of unreleased incidents.

## Files

- **Create:**
  - `pyproject.toml`, `uv.lock`, `manage.py`, `tracker/settings/{base,dev,prod}.py`, `tracker/urls.py`;
  - `apps/{tenancy,identity,authz,audit,catalog,registry,requirements,airisks,art14,release,customer,imports,exports,ui}/` (key files: `apps/art14/deadlines.py`, `apps/art14/localtime.py`, `apps/authz/capabilities.py`);
  - `db/sql/{rls_policies,db_roles,customer_views,cra_deadline_check,audit_append_only,drill_guards}.sql`;
  - `data/catalog/*.yaml` and `data/catalog/taxonomies/{nist_ai_100_2,mitre_atlas}.yaml`;
  - `tests/{unit,property,isolation,authz_matrix,integration,a11y,e2e,copy_lint}/` and `tests/golden/deadlines.csv`;
  - `infra/` (Dockerfile, docker-compose.dev.yml, Keycloak realm export), `.dockerignore`, `.github/workflows/ci.yml`.
- **Modify:**
  - `schema.sql`, `build_db.py`, `regtech_cyber.db` (rebuild);
  - `.gitignore`;
  - `README.md`: status line only.
- **Delete:** `findings.json`.
- **Untouched:** `risks.json`, `innovations.json`, `mitigations.json`, `barriers.json`, the notebook, `docs/`.
- **Orchestrator bookkeeping:** the header of `docs/design-spec.md` still says "awaiting CPO approval". Fix it once plan mode ends.

## Decisions needed from the CPO before `/build`

- **C1, event references leak hidden incidents.** A customer seeing E-0003 and then E-0007 can infer that hidden events exist. **Recommend:** customers get their own reference, assigned at release (INC-1, INC-2…). This is a small change to the design.
- **C2, countdowns reveal the awareness time** to non-responder admins (due time − 24 h = awareness). **Recommend:** accept it as a known limitation.
- **C3, hosting.** **Recommend:** an EU-headquartered provider (OVHcloud or Scaleway) with EU-managed Keycloak, and AWS Frankfurt as fallback. Ask the bank's supplier-risk team which they prefer.
- **C4, team size.** Confirm 2 engineers. With 1, choose between a 1 Dec start and a reduced day-1 with drills only from week 3.
- **C5, evidence as links only in the pilot.** File uploads come in phase 2.
- **C6, pilot-agreement clause.** No real incident data until the pentest passes (around 7 Dec). Until then the vendor keeps its existing Art. 14 process.
- **C7, a fix recorded before awareness.** **Recommend:** allow it with a warning, compute as specified, and refer it to legal.
- **C8, taxonomy seeds.** **Recommend:** NIST AI 100-2 and MITRE ATLAS (Apache-2.0), after a licence check. Hold OWASP (CC BY-SA) pending counsel.

## Risks and assumptions

- **Schedule:** there's no slack with 2 engineers, and the catalog content (owned by the PM or legal) is on the critical path.
- **No alerts:** an 8 h idle sign-out hides the strip on an unattended screen. This is accepted by design. Include an out-of-hours drill in P4.
- **Pentest findings** may delay real data and bank access, but not the pilot start.
- **Legal changes** to the disclaimer or month rule are configuration, so no release is needed.
- **Engine drift** between Python and the Postgres view is caught by the differential test.
- **Assumptions:**
  - the month rule is global, not per tenant;
  - invitation emails don't count as "alerts";
  - the pilot is small (1 vendor, 1 product, 1–2 customer accounts).

## Verification

- `pytest` runs green: unit, property (Hypothesis), integration on Postgres, the isolation and authz matrix, copy checks, and the golden deadline file.
- Playwright end-to-end tests with axe-core cover the drill flow (log → strip → filings → close), the admin-started clock, mark informed with step-up, customer view and export, and CSV import.
- veraPDF passes on the exports.
- Manually in staging, a drill run on the EU DST date confirms correct local and UTC deadlines.
- `python build_db.py` rebuilds `regtech_cyber.db` with unchanged counts (8 / 9 / 17).
- `/test` (QA) checks the result against the PRD and design spec. The external pentest is a gate before real data is loaded.

---

# Demo page reshape plan (2026-12-15), draft 1

**Implements:** `docs/design-spec.md` section 22 (approved by the CPO on 2026-12-15 with the Designer's recommendations for DD1–DD13). **Scope:** the static demo site only (`site/`), plus one line in the root `README.md`. The Django tracker, `site/demos/sme-compliance-checklist/` and `site/demos/_template/` are not touched. **Status:** awaiting CPO approval. No code has been written.

## R1. Summary

- Rebuild the CRA demo as 5 steps around one set-up form. The page logic stays in a single file and keeps today's `esc()` + template pattern. The deadline rules are copied **byte for byte** from today's page.
- **No change to the shared `site/assets/js/stepper.js` or `site/assets/css/site.css`.** The stepper's existing `canLeave` hook can already do everything the error summary needs (R3). All new styles go in the page's own `<style>` block. Because of this, the other two demos can't be affected by construction.
- Two small additions that section 22 doesn't list, both for CPO decision: a page-only Content Security Policy (E1, which means moving the inline script into its own file) and one automated browser test that checks the demo's deadlines against the tracker's golden file (E2).

## R2. File-by-file change list

| File | Change | Implements |
|---|---|---|
| `site/demos/cra-compliance/index.html` | `<title>`, meta description, `<h1>`, header intro, footer: new strings exactly as in 22.2.1. Add the disclosure `<p>` under the header intro (22.5). | 22.2.1, 22.5, DD1, DD3, DD4 |
| same | **Step 1** rewritten: "What this demo does" + `.callout` with the `<ol>` "Have this ready" list. | 22.1 step 1 |
| same | **Step 2 (new)** "Set up your product": intro text, "Fill in sample values" `<button type="button" class="btn">`, a separate `aria-live="polite"` status `<p>`, an (empty, hidden) error-summary container, and `<form id="setup" novalidate>` with three `<fieldset>`s. Part A (A1–A4) and Part C (C1–C3) are static HTML. Part B (B1–B4) is built from `data.js` at load (constant strings only), so the citations live in one place. C1/C2/C3 reuse today's drill markup and `syncType()`. The new C2 echo line ("That is {local} in your time zone ({tz}).") updates on `input`. | 22.1 step 2, 22.1.1, 22.4, DD5–DD8 |
| same | **Old step 3 (AI-risk register) deleted**: the section, `#risk-list`, the `STAGE` map and its render code. **Old step 4** removed as a step; its inputs move into Part C. | 22.2.1, 22.2.3, DD2 |
| same | **Step 3** "Requirement status for {product} {version}": subheading, the count sentence + breakdown, a table of 4 rows. Status is `◆ evidence attached` when a link was entered, otherwise `○ not started`. Neutral `.tag`, icon `aria-hidden`. The evidence column shows the link as **escaped plain text** with the scheme removed, `overflow-wrap:anywhere`. Plus the 0-of-4 and 4-of-4 copy variants, the legend sentence about the other three statuses, and the NFR-8 line (with company, or the "you" variant). Today's `isStale`/`today` logic goes. | 22.1 step 3, DD9, DD10, DD11, F3, F4 |
| same | **Step 4** "Your reporting deadlines (drill)": today's `renderDeadlines` and `addOneMonth` **unchanged**. Changes: the summary line adds "Responder: {responder}"; `countdown()` returns `warn` for every open clock and `bad` for overdue (no `ok`, so no green); the notification clock gets "Calendar hours. Weekends and holidays are not excluded."; each countdown gets an accessible name via a visually hidden sentence (the visible tag is `aria-hidden`, and the list is not a live region, so the 30-second redraws aren't announced). **The redraw timer's visibility check changes from `#step-5` to `#step-4`.** If that were missed, the timer would stop silently. | 22.1 step 4, 22.4 countdowns, DD11, D10 (clamp kept, labelled pending legal confirmation) |
| same | **Step 5** "What this means for you": 3 stats (`{n}/4`; next deadline + countdown; responder), 3 bullets, the disclosure `.callout` (the 22.5 line first), the limits callout (today's 5 items word for word + the CRA-scope item), and the new README sentence. | 22.1 step 5, 22.2.1, 22.5 |
| same | Page `<style>` additions: `.visually-hidden`, `.field.has-error` (2px `--bad` left border), the `.field-error` text, the error-summary list, and `overflow-wrap:anywhere` on the evidence cell. | 22.4 |
| `site/demos/cra-compliance/data.js` | Replaced: header comment kept + the "AI Act content removed…" line. `requirements[]` becomes 4 rows `{ id, field, citation, note, labelNote, linkHelp, example }`. New `sample` object (R4). `vendor`/`product`/`version` (top level), `risks[]`, the AI Act row, the Part I(2)(f) row and `today` are removed. | 22.2.2, DD8 |
| `site/demos/cra-compliance/demo.js` (**new, only if E1 = yes**) | The page script, moved out of `index.html` unchanged, so that a CSP without `'unsafe-inline'` for scripts is possible. | E1 (deviation RD1) |
| `site/index.html` | CRA card: `<h2>` "CRA Security Tracker"; tags `EU CRA` · `CRA Art. 14` · `Pilot`; new description. The `warn` class on the "Pilot" tag is kept as today (it's a label, not a status). | 22.2.4, DD1, DD13 |
| `site/README.md` | Line 14 → `demos/cra-compliance/       CRA Security Tracker walkthrough (CRA-only demo)`. | 22.2.5, DD13 |
| `README.md` (root) | Line 5: the new five-step sentence from 22.2.5. Line 3: the typo "decion-making" → "decision-making" **only if E3 = yes**. The rest is unchanged. | 22.2.5, DD13, E3 |
| `tests/site/test_cra_demo.py` (**new, only if E2 = yes**) | One Playwright file, no database (R6). | E2 (deviation RD3) |
| `site/assets/js/stepper.js`, `site/assets/css/site.css` | **No change.** | R3 |

Cache-busting: the `<script src>` tags for `data.js` (and `demo.js`) get `?v=20261215`. GitHub Pages serves files with `max-age=600`. Without the query string, a returning browser could pair the new `index.html` with the old cached `data.js`, which has no `sample` object, and the page would break for up to 10 minutes after the deploy. This is invisible to users (deviation RD2, implementation detail).

## R3. Stepper and validation (no `stepper.js` change)

How the stepper works today: on Next it calls `canLeave[current]`. `true` advances. A string goes into the stepper's own `role="alert"` hint, and focus stays where it was. Nothing runs after the guard returns. So the page's step-2 guard can do all of 22.4 itself:

1. Read and trim every field. Run the A, B and C rules (22.1.1) and collect the errors in form order.
2. **No errors:** clear the summary and every inline error (`aria-invalid` removed, error `<p>` removed, `aria-describedby` restored). Write the trimmed values to `state`. Return `true`. The stepper then focuses the step-3 `h2`, as it does today.
3. **Errors:** render the summary ("There is 1 problem…" / "There are {n} problems…", one link per error with the same text as the inline error). Mark the fields (`aria-invalid="true"`, inline `<p id="{field}-error"><span class="visually-hidden">Error: </span>…</p>` inserted between the help text and the input, id added to `aria-describedby`). Then `summary.focus()` and `scrollIntoView`. Return the string "Fix the problems listed at the top of the form." The stepper puts that in its alert hint and doesn't move focus, so focus stays on the summary. The summary has **no** `role="alert"`, so it isn't announced twice (22.4).
4. Summary links: a `click` handler calls `preventDefault()` and then `field.focus()` (the hash jump isn't reliable for `datetime-local`).
5. Typed values are never cleared on error (3.3.7). Nothing validates as the user types.

**Deep-link guard.** At load, the stepper calls `canLeave[2]` to decide how far a `#step-n` link may go. The guard must not render errors or steal focus then. A page flag `armed` is set to `true` only after `Stepper.init()` returns. Before that, the guard only validates and returns, with no side effects. Result: `#step-3`/`#step-4`/`#step-5` with an empty form land on step 2 with a clean form (22.3).

**Other stepper behaviour reused as is:** Back keeps the values (the form is never reset). "Start over" calls `show(0)`, which doesn't touch the form, so the values are kept (22.3). `onEnter[3]`, `onEnter[4]` and `onEnter[5]` re-render from `state` every time. `onEnter[5]` calls `renderDeadlines` if `state.deadlines` is missing (today's pattern).

**"Fill in sample values":** writes every field from `DEMO_DATA.sample`. The awareness time is computed as now − 3h, rounded to the minute (today's `threeHoursAgo`). The radio is set by `.checked` and then `syncType()` is called directly, because a programmatic change doesn't fire `change`. The fix time is cleared, any errors are cleared, the echo line is updated, and the live region says "Sample values filled in. You can change any of them." Focus stays on the button.

**Why the other demos are unaffected:** `stepper.js` and `site.css` aren't edited. `git diff origin/main -- site/assets site/demos/sme-compliance-checklist site/demos/_template` must be empty before the PR is opened, and QA rechecks that both pages still work (R6).

## R4. Data model

```js
window.DEMO_DATA = {
  requirements: [   // 4 rows, in form order (22.1.1 B1–B4)
    { id: 'defaults', field: 'ev-defaults', citation: 'CRA Annex I, Part I(2)(b)', note: 'Secure-by-default configuration',
      labelNote: 'secure-by-default configuration', linkHelp: '…exact 22.1.1 help…', example: 'https://docs.example.com/scorekit/secure-defaults' },
    // updates: Part I(2)(c) · access: Part I(2)(d) · sbom: Part II(1) "Components and SBOM"
  ],
  sample: {
    company: 'Northwind Scoring (fictional)', product: 'ScoreKit', version: '3.2', responder: 'Security lead',
    links: { defaults: 'https://docs.example.com/scorekit/secure-defaults',
             updates:  'https://example.com/scorekit/security-updates',
             access:   'https://docs.example.com/scorekit/access-control',
             sbom: '' },            // 3 of 4, so step 3 shows both statuses (matches the 22.1 mock-up)
    awareHoursAgo: 3, etype: 'vuln',
  },
};
```

- The sample links use the reserved `example.com` domain, so they can never point to a real document.
- **Deadline maths:** the block from `// ---- Deadline rules (mirror apps/art14/deadlines.py) ----` to the end of the list-building code in `renderDeadlines` (`H`, `addOneMonth`, the 24h / 72h / +14 days / +1 calendar month clamped rules) is moved verbatim. The parsing helpers `toInput`/`fromInput` (input read as UTC) are also unchanged. Only the colour classes in `countdown()`, the summary line, the extra notification copy and the timer's step id change. The PR diff for those lines will show as a move with no edits, and the reviewer checks that.
- **Validation changes, all required by 22.1.1:** the awareness "future" check gets a 1-minute allowance (today it's strict); the fix-time "future" error text changes to "Enter only a time that has already happened."; the incident "filed before awareness" check stays blocking; a vulnerability fix before awareness stays allowed, with the C7 warning on step 4. The fix-time "future" check stays strict, because 22.1.1 doesn't give it an allowance.

## R5. Escaping and safety

- **The only output sinks are `textContent`, or `innerHTML` built from templates where every interpolated user value goes through the existing `esc()`** (escapes `& < > " '`). The rule for review: no user value is put in a template without `esc()`, and **no user value is ever placed in an attribute** (`href`, `src`, `style`, `on*`, `aria-label`). Accessible countdown names are built only from constants and `Intl` output.
- **Links (DD10, C5):** a link is checked with `new URL()` in a `try` block: the scheme must be `https:`/`http:`, there must be no whitespace (`/\s/`), and it must be at most 500 characters. That rules out `javascript:`, `data:` and similar. It is **shown as escaped text with no `<a>`**. The display string is the user's own trimmed input with a leading `https://`/`http://` removed, not `URL.href` (which would re-encode it and could look different from what was typed). The page never fetches, pre-fetches or opens it. `type="url"` doesn't fetch anything.
- **Length caps** (80/80/20/80/500) are enforced by validation, not `maxlength`, so pasted over-long text gets the specified error instead of being cut off silently.
- **No storage:** no `localStorage`, `sessionStorage`, cookies or `IndexedDB`. The form has `autocomplete="off"` on the link fields (as specified). A reload clears everything (DD12).
- **CSP:** the site doesn't set one today, and GitHub Pages can't send response headers, so only a `<meta http-equiv="Content-Security-Policy">` is possible. **Proposal (E1), for this page only:**
  `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'`
  - `connect-src 'none'` turns "no network calls" into something the browser enforces.
  - `script-src 'self'` means an injection that got past `esc()` still couldn't run.
  - This needs the inline `<script>` moved into `demo.js` (a hash would break on every edit).
  - `'unsafe-inline'` for styles stays, because of the page's `<style>` block and a few `style=` attributes.
  - `frame-ancestors` can't be set in a meta tag, so clickjacking protection isn't possible on Pages. There's nothing to click-jack (no actions).
  - It isn't site-wide, because the SME demo and the template use inline scripts and would break.

## R6. Testing and verification

**Manual walkthrough (the Engineer before the PR, then QA):**
- Local preview: `python3 -m http.server -d site 8080`.
- Paths:
  - (a) "Fill in sample values" → Next ×4: 3 of 4, SBOM not started, vulnerability clocks;
  - (b) own values, 0 links → the "No evidence links entered…" copy;
  - (c) 4 links → the 4-of-4 caveat;
  - (d) severe incident + notification filed → one-month clamp text;
  - (e) vulnerability fix before awareness → C7 warning;
  - (f) awareness > 24h ago → the advisory note, the early warning shown overdue (red), nothing blocked;
  - (g) every error: empty required fields, over-length values, `ftp://x`, `javascript:alert(1)`, `https://exa mple.com`, a 501-character URL, a future awareness time, incident filed before awareness → summary count, order, focus, inline errors, values kept;
  - (h) Back / Start over keep values, reload clears them;
  - (i) deep links `#step-3`…`#step-5` on a fresh load → step 2, no errors shown;
  - (j) escaping: `<img src=x onerror=alert(1)>` and `"><script>alert(1)</script>` in every text field → shown as literal text everywhere (steps 3, 4, 5).
- Browsers: current Chrome, Firefox and Safari (desktop), and iOS Safari and Android Chrome (`datetime-local` pickers).

**Accessibility:**
- Keyboard only: tab order, radios with the arrow keys, the sample button, summary links focus their fields, the focus ring is visible.
- VoiceOver (macOS/iOS) and NVDA (Windows):
  - the summary is read once on focus;
  - the stepper hint is announced;
  - "Error:" is read before each inline error;
  - the countdown name is read, and the 30-second redraws aren't announced;
  - the sample-fill announcement is read.
- axe-core with no serious or critical issues on each step.

**Mobile width:** 320 px (Chrome device mode and a real phone). No horizontal scrolling. Long URLs and labels wrap. The table turns into cards. The sticky Next button doesn't cover the focused summary.

**Other demos not affected:**
- The `git diff` check in R3 is empty.
- Manual click-through of `/demos/sme-compliance-checklist/` and the landing page (cards, links).
- The `pages.yml` banner check, run locally: `for f in $(find site/demos -name index.html); do grep -q 'Demo with sample data, not legal advice.' "$f" || echo "MISSING $f"; done`.

**Copy checks (22.2.2):**
- `grep -n "AI Act\|Art. 15" site/demos/cra-compliance/` only finds the disclosure (×2) and the README sentence.
- `grep -niE "localStorage|sessionStorage|document.cookie|fetch\(|XMLHttpRequest|sendBeacon" site/demos/cra-compliance/` finds nothing.

**Lightweight automated check (E2):** `tests/site/test_cra_demo.py`, using the Playwright + `axe-playwright-python` already in the `browser` dependency group. It serves `site/` with a thread-based `http.server` fixture, needs **no database**, and runs in the existing `ci.yml` job on the PR.
1. **Golden deadlines:** for each row of `tests/golden/deadlines.csv` with `month_rule = calendar_clamp_utc` and `closed_not_reportable = no`:
   - fix the browser clock with `page.clock` at `max(as_of_utc, inputs)`;
   - fill the form (vulnerability: awareness + fix; incident: awareness + notification filed);
   - press Next to step 4;
   - assert the three UTC due times shown equal `early_warning_due_utc`, `notification_due_utc` and `final_report_due_utc` (or "not started").

   This covers the clamp (G12–G15, G21), leap years (G13), +14 days (G10, G20), C7 (G11) and the DST cases, using the same file that pins the Python engine. So the demo is checked against the product, which is stronger than "same as today". Today's page passes these by construction, because the maths is unchanged. G16 (`days_30`) and G18 (closed) are skipped, because the demo has no such inputs.
2. **Validation:** an empty form gives a summary with 3 errors and focus on the summary; a bad URL gives the link error; a script string shows as literal text.
3. **axe** on steps 1–5 and on the SME demo's first step (as a check that it isn't affected).

Estimated at around 120 lines. It doesn't replace QA's `/test` pass.

## R7. Branch, commits, PR and publishing

- Today's branch `demo-sme-checklist` has already been merged (PR #3, `b5355fd` on `origin/main`). **Local `main` is stale** (`bcc3f63`), so the new branch is cut from `origin/main` after a fetch: `git fetch origin && git switch -c demo-cra-reshape origin/main`.
- The working tree already has uncommitted edits to `CLAUDE.md` and `docs/design-spec.md` (section 22). `demo-sme-checklist` has the same content as `origin/main`, so these carry over cleanly when switching. **No git command that changes state has been run at `/plan`.**
- Commits (each one leaves the site working):
  1. `docs: add design spec section 22 and demo reshape plan` (`docs/design-spec.md`, `docs/technical-plan.md`; `CLAUDE.md` only if the orchestrator wants the status update in the same PR);
  2. `site: reshape CRA demo to a CRA-only set-up form` (`data.js`, `index.html`, `demo.js` if E1);
  3. `site: rename CRA landing card; update demo lines in READMEs` (`site/index.html`, `site/README.md`, `README.md`);
  4. `tests: golden-deadline and a11y check for the CRA demo` (if E2).
- Push the branch (normal push, never `--force`) and open a PR to `main`. `ci.yml` runs on the PR, so the E2 test runs there. `pages.yml` does **not** run on PRs, which means its banner and secret checks only run after merging, so they're run by hand before the PR (R6).
- **Publishing: merging the PR is the release.** `pages.yml` deploys on every push to `main` that touches `site/**`. There's no staging or preview environment for Pages. The live demo changes within minutes of the merge (plus up to 10 minutes of CDN cache). Consequences:
  - the CPO should merge when the change can go live (for example, not during a scheduled sales call that uses the old Northwind walkthrough);
  - **rollback** = revert the merge commit on `main`, which redeploys the previous site automatically (around 2 minutes for the workflow, then the cache).
- The root `README.md` change isn't in `site/`, but the same PR changes `site/`, so a single deploy covers it.

## R8. Deviations from section 22

| # | Deviation | Reason |
|---|---|---|
| RD1 | (If E1) The page script moves to a new `site/demos/cra-compliance/demo.js`, and a page-only meta CSP is added. Section 22 lists only `index.html` and `data.js`. | Makes "no network calls" something the browser enforces, and limits the damage if an escape is missed, now that the page shows user input. |
| RD2 | `?v=20261215` on the demo's script URLs. | Prevents a new-HTML/old-JS mix from Pages' 10-minute cache right after the deploy (R2). |
| RD3 | (If E2) A new test file under `tests/site/`. | Pins the demo's deadline maths to the product's golden file. |
| RD4 | (If E3) Fix the "decion-making" typo on root `README.md` line 3. 22.2.5 says the rest of the README "is not changed". | It's a one-word fix in a file already being edited. |
| RD5 | Step 3 subheading when the company is empty: show only "Responder: {responder}". The mock-up shows only the case with a company. | Fills a gap in the spec. The NFR-8 line already has its own "you" variant. |

**Clarifications that need a CPO answer (spec ambiguous as written):**
- **The >24h awareness note (22.1.1 C2):** the spec says it is shown inline and does not block, and that validation happens only on Next. But a successful Next moves on to step 3, so a note shown at that point would never be seen. → **E4**.
- **Copy against 15.2 (which section 22 says applies):**
  - the step 5 stat "All passed" uses a banned word, and reads like "all checks passed" → **E5**;
  - the step 5 bullet "{responder} would file the {deadline} yourself…" mixes the third and second person → **E6**.
- **Not changed, by design:**
  - the countdown text format stays as today ("Due in 1 d 3 h 05 min"). 22.1 says the deadline logic is unchanged and doesn't ask for the 10.4 format. Only the accessible name follows the 10.4 wording.
  - The 10.3 extras (▲ icons, "OPEN"/"OVERDUE" words, DRILL hatching) are not added. 22.1 specifies only the colour mapping, and the visible "Due in…" / "Overdue by…" words already carry the meaning without colour.

## R9. Risks

| Risk | Mitigation |
|---|---|
| Merging publishes immediately; there's no preview environment. | Local preview + QA on the branch; the CPO picks the merge time; rollback is a revert (R7). |
| The deadline maths drifts while the code is moved. | Verbatim move checked in review; golden test (E2). |
| The redraw timer still checks `#step-5` → the countdowns freeze on step 4. | Called out in R2; QA path (a) waits 30 s on step 4. |
| A deep-link guard with side effects steals focus on load. | `armed` flag (R3); QA path (i). |
| Pressing Enter in the form reloads the page and loses the values. | The form has `novalidate` and a `submit` handler that calls `preventDefault()`. With CSP `form-action 'none'` (E1), submission is blocked anyway. |
| `datetime-local` looks different across browsers (Safari desktop, iOS). | The input is read as UTC as today; the echo line shows the local equivalent; QA on iOS and Android. |
| "Evidence attached" read as verified (F3); CRA-only read as "the AI Act isn't covered" (F1). | Copy and disclosure exactly as in section 22; neutral chips. |
| Users paste confidential links during screen-shared calls (F7). | Nothing is stored or sent (CSP-enforced if E1); "Made-up values work just as well"; sample button. |

## R10. Decisions for the CPO

| # | Decision | Recommendation |
|---|---|---|
| E1 | Add the page-only CSP and move the page script into `demo.js` (RD1)? | **Yes.** About 20 minutes of work, no visible change, and it turns two of section 22's promises (no network calls, user text is inert) into browser-enforced rules. |
| E2 | Add the Playwright test `tests/site/test_cra_demo.py` (golden deadlines + validation + axe), run by the existing CI on the PR (RD3)? | **Yes.** It's the only way to show the demo's clocks match the product's engine, and it needs no database. |
| E3 | Fix "decion-making" → "decision-making" on root `README.md` line 3 in the same commit as DD13 (RD4)? | **Yes.** One word, no risk. Otherwise it stays in the public README. |
| E4 | When is the ">24h ago" note shown? (a) live, on `input`/`change` of the awareness field, next to the echo line (it's advisory, not validation); (b) on Next, which then stays on step 2 once to show it (it would effectively block once). | **(a).** It informs without blocking, and step 4 shows the early warning as overdue anyway. |
| E5 | Step 5 stat when every deadline has passed: replace "All passed" (15.2 conflict) with **"All due dates passed"**? | **Yes**, "All due dates passed". |
| E6 | Step 5 reporting bullet: "In a real event, {responder} would file the {next deadline} through the CRA single reporting platform by {UTC} UTC…" (drop "yourself")? The rest is unchanged. If every deadline has passed, keep today's sentence: "every deadline in this drill has passed. In a real event, overdue reports still need to be filed and recorded." | **Yes** to both. |
| E7 | Branch name `demo-cra-reshape` from `origin/main`, one PR, merged by the CPO when the change may go live. | **Yes.** |

## R11. Effort

About **1.5 engineer-days** for one engineer:
- `index.html` + `data.js` (+ `demo.js`/CSP): about 5h;
- landing card + READMEs: about 0.5h;
- E2 test: about 2.5h;
- manual walkthrough, keyboard, screen-reader and mobile checks: about 2h;
- PR and review fixes: about 1h.

Without E2: about 1.1 engineer-days. QA's `/test` pass isn't included.
