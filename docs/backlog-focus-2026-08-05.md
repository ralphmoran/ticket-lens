# Backlog Focus — 2026-08-05

Working list of everything currently in the backlog. This is the sole focus until items are cleared — do not pick up new work outside this list without updating it first. Committed alongside ROADMAP.md (unlike `docs/audits/*.md`, which stay local).

Per the [[feedback_doc_surface_sync]] rule: whenever an item here changes status, update this file AND the memory file it links to AND ROADMAP.md (if the item has a row there) in the same pass.

## Bugs — FIXED 2026-08-05, published `ticketlens@0.38.16` (beta)

1. ~~**`ticket_create` MCP profile bug — HIGH**~~ FIXED, commit `8e9b1f2`, follow-up `598aa0a` (2026-08-09).
   Memory: `project_ticket_create_mcp_profile_bug_2026_08_04.md`
   `resolveTicketAdapter()` now threads `cwd` through (folder-based profile resolution, same mechanism Recall already used), plus a project/profile mismatch safety net on `create` specifically, with a working `--profile` override (code-reviewer caught the first version had none). **08-09 follow-up**: that guard's own error message told the caller to pass `--profile=X`, but the MCP tool schema never exposed a `profile` property and never forwarded one — the general architecture was fixed but the MCP surface specifically was not. Closed by mirroring `doctor`'s existing profile-forwarding pattern.

1b. ~~**Secret-scanner Trigger 5 — two adjacent hyphenated compounds false-positive as a secret**~~ FIXED, commits `6977750` (CLI) + `c565b75` (API), hardening follow-up `11aa146` (CLI) + `f7e0fd1` (API), all 2026-08-09.
   Memory: `project_secret_scanner_false_positives_2026_08_06.md`
   Deferred since 2026-08-06 pending a dedicated design pass (3 real-world data points by 2026-08-07). Root cause: two adjacent hyphenated tokens ("REDIS-vs-PG dual-store") were never treated as run-stopping "label words," so they concatenated during the entropy join and crossed threshold with no digits present. Fixed with a narrow `isHyphenatedWordCompound` check (letters-only, hyphen-delimited, segments ≤15 chars) added to `isLabelWord` — provably isolated from the hard-reject pass (`stopAtLabelWords:false` never calls `isLabelWord`). **Hardening follow-up**: a second, deeper adversarial security pass (177,240 probes) found the check had no case-switch guard — a base64-shaped mixed-case fragment (e.g. `zqXvbNmKl-PoIuYtR`) would read as a "compound word" purely for containing a hyphen, same bypass category as the prior CRITICAL code-filename exemption. Closed by adding `hasInternalCaseSwitch` guard (matches the pattern used everywhere else in the file). Same review surfaced a pre-existing, unrelated HIGH — see item 1c below.

1c. ~~**PHP secret scanner: Unicode whitespace does not split tokens (ASCII-only regex) — HIGH, pre-existing.**~~ FIXED, `ticketlens-api@724f41c`, 2026-08-09.
   `RecallSecretScanner.php`'s two `\s+` regexes (tokenize + despace) got `/u`, extracted to a `WHITESPACE_RE` const. Adversarial security review of the fix itself (not scoped in advance, run because this touches the same file as 1b) found two follow-on issues, both closed in the same commit:
   - `/u` alone doesn't cover `U+FEFF` (BOM) — PCRE's non-UCP `\s` table excludes it, JS's `\s` spec includes it. Live-verified bypass: `AKIAAAAAAAAA<U+FEFF>AAAAAAAA` passed clean pre-fix. Closed by adding `\x{FEFF}` explicitly to `WHITESPACE_RE`.
   - `/u` makes `preg_split`/`preg_replace` return `false` on invalid UTF-8, which crashed `array_filter()` with an uncaught `TypeError` (500) — reachable because the push route accepts form-encoded bodies too, not just JSON, and Laravel's `string` rule doesn't validate encoding. Closed with a new `App\Rules\ValidUtf8` rule on every free-text field in `PushRequest`, so this now 422s at the boundary.
   4 new `RecallSecretScannerTest` cases (00A0/3000/2028/FEFF), 3 new `ValidUtf8Test` cases, 1 new `PushControllerTest` boundary case. 64/64 scoped suite green. No CLI/JS change — JS's `\s` was already correct on both points.

1d. ~~**PHP + JS secret scanner: PEM private-key pattern is fully bypassable with any embedded whitespace — HIGH, pre-existing, both languages.**~~ FIXED + PUBLISHED + LIVE-VERIFIED, `ticket-lens@01db958`, `ticketlens-api@0b424ad`, `ticketlens@0.38.25` (beta).
   `HARD_REJECT_PATTERNS`' PEM entry was the only pattern with **literal embedded spaces** (`-----BEGIN (RSA |EC |...)?PRIVATE KEY-----`), unlike the other four (contiguous character classes). Both scanners' whitespace-tolerant fallbacks defeated their own PEM pattern: `hardRejectRuns`/rejoin concatenates tokens with no separator (destroyed the required spaces), and despacing strips all whitespace (same problem). Fix: widened the PEM regex's internal spacing to a whitespace-tolerant class (`\s*` in JS — natively Unicode-aware; a new shared `WHITESPACE_CLASS` const `[\s\x{FEFF}]` reused by `WHITESPACE_RE` in PHP, with `/u`) instead of adding new derived-string checks — the same three existing check surfaces (`combined`/`hardRejectRuns`/`despacedCombined`) now catch every variant with one change. code-reviewer + security-reviewer both APPROVE, 0 CRITICAL/HIGH (security-reviewer adversarially tested word-insertion, case-sensitivity, all 4 algorithm variants, U+200B — confirmed those are pre-existing, unrelated, already-tracked gaps, not regressions or new holes). 58/58 JS, 48/48 PHP. Live-verified against the real installed CLI and the real running API (`HTTP 422` on the exact reported repro, `HTTP 200` on a clean note) — test fixtures cleaned up after. Memory: `project_secret_scanner_false_positives_2026_08_06.md`.

1e. ~~**PHP + JS secret scanner: U+200B (zero-width space) not treated as whitespace — LOW, pre-existing, file-wide, both languages.**~~ FIXED + LIVE-VERIFIED, `ticket-lens@ec3d0c3`, `ticketlens-api@f2a20c4`.
   Found during 1d's security review (not caused by it). U+200B is Unicode category Cf (format), not Zs (space separator) — excluded from JS's native `\s` and from PHP's `WHITESPACE_CLASS`/`WHITESPACE_RE`. Affects all 5 `HARD_REJECT_PATTERNS` entries equally (not PEM-specific), same underlying whitespace definition used everywhere in the file. Fix: JS gained the shared `WHITESPACE_CLASS`/`WHITESPACE_SPLIT_RE`/`WHITESPACE_STRIP_RE` consts it never previously needed (mirroring PHP's existing pattern); PHP was a one-line widen of the existing `WHITESPACE_CLASS` to `[\s\x{FEFF}\x{200B}]`. Reviewed inline (both dispatched code-reviewer/security-reviewer background agents failed three times in a row on the account's Claude session limit / an unrelated dispatch issue — reviewed directly instead, including 14 JS + 16 PHP adversarial bypass attempts executed live, byte-level PCRE verification of `\x{200B}`, and a check that ZWSP-splitting a label word can't weaken adjacent secret detection). One real test-rigor gap self-caught and fixed (PHP's PEM test wasn't asserting the specific reason text, same class as the JWT test caught during RED). 3033/3033 CLI, 54/54 PHP scanner file. Live-verified against the real CLI (`note add`) and the real running API (`POST /v1/recall/push`, `HTTP 422` on the exact repro, `HTTP 200` on a clean note) — test fixtures cleaned up after. Memory: `project_secret_scanner_false_positives_2026_08_06.md`.

2. ~~**Stop hook re-nags across a session_id rollover — HIGH**~~ FIXED, commit `e06c6e5`.
   Memory: `project_recall_nudge_session_boundary_gap_2026_08_05.md`
   Cross-session capture marker keyed by cwd (not session_id), 2-hour freshness window, stored in a user-private mode-0700 tmp subdirectory.

2b. ~~**PostToolUse recall-nudge hook is dead code for MCP-first usage**~~ REMOVED, commit `e8cd5cc`.
   Memory: `project_recall_nudge_posttool_hook_dead_2026_08_05.md`
   Deleted outright per user decision. `hooks-setup.mjs` now cleans up the stale entry from existing installs, only touching its own inner hook when colocated with a user's own hook (code-reviewer caught a MEDIUM here too).

## Features — scoped, ready to plan

3. ~~**`ticketlens doctor` diagnostic command** (ROADMAP 49c)~~ SHIPPED.
   Spec: `docs/superpowers/specs/2026-08-04-ticketlens-doctor-design.md`
   5 v1 checks, opt-in `--fix` for 3. MCP handshake + MCP registration checks were deliberately deferred out of v1 — both shipped 2026-08-08 as ROADMAP 49k (see `project_doctor_mcp_registration_handshake_2026_08_08.md`).

## Features — scoped, ready to plan

4. ~~**Full MCP tool coverage** (ROADMAP 49b)~~ FULLY SHIPPED 2026-08-14, local/not pushed. SCOPED 2026-08-11, `fetch`+`triage`+`compliance`+`standup`+`pr`+`review`+`stats`+`history`+`collisions` (9 of 11) SHIPPED 2026-08-12. `stats`/`history`/`collisions` pass also fixed a live CRITICAL: `history`'s ticket arg matching `"--help"` leaked to real stdout (JSON-RPC channel), plus the identical pre-existing bug in already-published `fetch`/`compliance`/`pr`. Final 2 — `ledger` (2 pre-existing `process.stderr` leaks fixed, same class as prior tools) and `recall_update`/`recall_delete` (new — `recall_delete` requires `confirm: true`, rejects locally under MCP since there's no real TTY to prompt against) — SHIPPED 2026-08-14. Code review: 0 CRITICAL/0 HIGH, confirm-gate and flag-injection both verified structurally safe. Doc-sync done (SKILL.md/README/`printMcpHelp`, `jtb-skill-version` 0.38.0→0.39.0). MCP surface now 22 tools — every planned CLI action has an MCP tool. 3432 tests, 0 failures. Memory: `project_mcp_tool_coverage_scoping_49b_2026_08_11.md`, `project_fetch_mcp_tool_shipped_2026_08_12.md`, `project_triage_mcp_tool_shipped_2026_08_12.md`, `project_compliance_mcp_tool_shipped_2026_08_12.md`.
   Current MCP surface is 19 tools, against 21 remaining unwrapped CLI surfaces. Port order `fetch`/`triage` first → `ledger` last: ~~`fetch`~~ ~~`triage`~~ ~~`compliance`~~ ~~`standup`~~ ~~`pr`~~ ~~`review`~~ ~~`stats`~~ ~~`history`~~ ~~`collisions`~~ done, `ledger`, plus `recall_update`/`recall_delete` (fixes a hidden gap — `recall_add` lets an agent create a note but nothing lets it fix or remove one). Gated flags on `triage`/`stats` exposed immediately, not deferred — `triage` ended up with 4 more gated fields than originally scoped (`project`/`label`/`priority` Team, `sort` Free — all missed in the 2026-08-11 scoping pass). `sync`, `recall sync`, `recall settings`, and the original admin-command set stay CLI-only. `compliance` reused `fetch`'s underlying `run()` (just another subcommand) and found a second stream leak beyond the direct `process.stderr.write` sites: `runComplianceCheck` was never passed a `stream` at all, so its Pro-gate upgrade prompt always hit real stderr. `ticket-lens@207b4c2` (local, not pushed/published). `standup`/`pr`/`review` reused the same pattern — code review caught the identical leak class again in `pr` (this time via `assemblePr`'s internal `runComplianceCheckFn` call, one function away from the code being edited), fixed with a wrapping closure. `review`'s Pro-gate confirmed NOT sharing `compliance`/`pr`'s monthly counter — a plain license check; doc wording tightened after review flagged it as ambiguous. `stats`/`history`/`collisions` shipped next: `history` had no CLI-layer function at all (extracted from an inline `bin/ticketlens.mjs` case into new `run-history.mjs`), `collisions` needed the returned `{ok}` for success (its own failures print, don't warn). Code review caught a CRITICAL — `history`'s `ticket` arg matching `"--help"`/`"-h"` leaked straight to real stdout, corrupting the JSON-RPC channel — and, live-reproduced during the same check, the identical pre-existing bug already live in published `fetch`/`compliance`/`pr`. Fixed both with explicit user sign-off to expand scope beyond the original plan. Local only, not pushed/published. 2 tools remain: `ledger`, `recall_update`/`recall_delete`.
5. ~~**Configurable Recall capture strictness**~~ SHIPPED 2026-08-12, `ticket-lens@05ccb95`, published `ticketlens@0.38.29` (beta tag). Resolved: single scalar (`loose|balanced|strict`), per-profile local storage in `profiles.json` (not Console-synced — the Stop hook fires on every session end and must stay network-free), dual-lever enforcement (SKILL.md capture-bar calibration + a narrowed Stop-hook trigger for `loose` only — `strict` deliberately never widens the hook beyond `balanced`, see design spec §5 for why). Full subagent-driven-development execution: 10 tasks + a final whole-branch review (0 Critical, 2 Important, 4 Minor) + one fix wave. 3233→3282 tests. New backlog item #12 filed (multi-profile users can have the two levers resolve different profiles — documented, deliberately deferred).
6. ~~**Recall note attachments** (screenshots/files on `note add`)~~ SHIPPED+PUSHED+PUBLISHED 2026-08-16/17, `ticket-lens@9ef322c`+`c2dee1e`, `ticketlens@0.38.38` (beta), installed globally + self-tested. Resolved via user decision: local vault only (`~/.ticketlens/recall/<PREFIX>/<note-id>/`, never pushed to Team Recall sync), reused ticket-attachment caps (10MB/file, 50MB/call, 20 files, `attachment-uploader.mjs` unchanged), same Pro gate as `note add` (no new tier check). `note add --attach=path1,path2`; filename-collision dedupe; `note delete`/`deleteNoteAnyPrefix` clean up the attachment folder; attachment count/filenames surfaced in `recall` search, `styleBrief`, and (after a code-review HIGH fix) the plain/AI-facing `assembleBrief` brief too — the styled-only version would have made attachments invisible in TicketLens's primary AI-consumption path. Two code-review rounds: 0 CRITICAL, 1 HIGH (fixed), 1 MEDIUM (deferred, see below), 2 LOW (test-coverage gap closed, partial-write-failure risk accepted as consistent with existing file behavior). SKILL.md/README doc-synced, `jtb-skill-version` 0.40.0→0.41.0. 3492 tests, 0 failures. New backlog item #16 filed: `recall_add` MCP tool has no `--attach` equivalent (CLI-only today), deferred by explicit user decision. Memory: `project_recall_attachments_backlog_2026_08_04.md`, `project_recall_note_attachments_shipped_2026_08_16.md`.
16. ~~**`recall_add` MCP tool attachment support**~~ SHIPPED 2026-08-17. `recall_add`'s MCP schema gained an `attachments` array param, forwarded to `--attach=` in `buildNoteAddArgs` — byte-identical pattern to `ticket_comment`/`ticket_create`'s already-shipped equivalent. Zero new size/tier logic; delegates to the same `runNoteAdd` the CLI feature (backlog #6) already uses, so local-vault-only/Pro-gate/caps all carry over unchanged. Live-verified via real stdio JSON-RPC against `ticketlens mcp`: attachment landed on disk with correct bytes and frontmatter. Code review: 0 CRITICAL/HIGH/MEDIUM, 1 LOW (pre-existing comma-splitting edge case, shared with `ticket_comment`/`ticket_create`, out of scope). SKILL.md/README doc-synced, `jtb-skill-version` 0.41.0→0.42.0. 3496 tests, 0 failures.
7. ~~**Multi-agent AI consensus compliance**, `--consensus` (ROADMAP 24b/54)~~ FIXED 2026-09-15 (doc's "not yet committed/pushed/published" was stale — already on `main`, pushed, and the CLI half already in published `ticketlens@0.38.52` beta). Route compliance checks through team-managed AI agents. Researched 2026-08-18, built + rebuilt on a dynamic Console-managed provider registry 2026-08-19 (see ROADMAP 54). Bundled a real pre-existing bug fix 2026-08-24: Groq deprecated `llama-3.3-70b-versatile`/`llama-3.1-8b-instant` on 2026-08-16 (HTTP 404 on every call since) — both `AiService.php` and `summarizer.mjs` hardcoded these; swapped to Groq's own recommended `openai/gpt-oss-120b`/`openai/gpt-oss-20b`.
   **Hard-tested live 2026-09-15**, real `/v1/consensus` HTTP calls against a real team's 2-provider Groq pool, 4 scenarios, real evidence each: (1) full round-trip, HTTP 200, real verdicts, 0 disagreement; (2) old deprecated model directly reproduced HTTP 404, current model returned real content — confirms the fix holds; (3) one provider failing mid-call → clean HTTP 503 `NotEnoughProvidersException`, no crash; (4) no/invalid token → 401, real free-tier account → 403, both before any provider call. All test CliTokens and provider-pool state cleaned up after, zero residue.

## Small / deferred

8. ~~**cli-token.json tier-spoofing audit + fix**~~ FIXED 2026-08-10. Memory: `project_cli_token_tier_spoof_audit_backlog_2026_08_05.md`.
   Audit confirmed the deferred question: `history`, `schedule --local`, and `review`'s requirements-coverage section are all Pro-gated local-only codepaths (zero network) that a hand-edited `tier` field unlocked for free. While designing the fix, also found `license.json`'s `readLicense()` trusted any file with no `sig` field at all (forge-from-scratch, not just tamper), and — caught by security-reviewer, not the original audit — the "legacy key-based HMAC" fallback signed with a key derived from `payload.key`, a field inside the same untrusted payload, meaning ANY license.json could be self-forged with zero prior state (fresh install) using only the public salt constant. All three closed: extracted machine-secret HMAC helpers into new `machine-secret.mjs` (shared by `license.mjs` and `cli-auth.mjs`, avoids a circular import), `cli-token.json`'s `tier` now signed with a distinct salt (`tl-tok-v1` vs license's `tl-lic-v1`, cross-file replay tested explicitly), `license.json` unsigned/legacy-scheme trust removed entirely — verification now always requires a real machine-secret signature. 3053/3053 tests passing (was 3033), code-reviewer + security-reviewer both ran to completion (security-reviewer's first pass is what caught the fresh-install forgery — a fast APPROVE was not the ceiling). Two lower-urgency findings explicitly deferred by the user, see item 8b below.

8b. ~~**Team-seat tier expiry + sync-can't-downgrade**~~ FIXED, `ticket-lens@c171191`, `ticketlens-api@3ab9d79`, 2026-08-11.
   Scope grew mid-session: while verifying the MEDIUM item's "is this reachable" question, found the real bug was server-side, not CLI-side — `MembersController::destroy()` (team member removal) detached the group pivot and cleared one permission bit, but never reset the removed member's `tier` column or the rest of their `permissions` bitmask. Since `PermissionService::effective()` ORs a user's own stored permissions with their group's, a removed member kept full Team-tier access indefinitely regardless of group membership — live and reachable via `/analytics` and `/compliance`/`/v1/compliance`, zero exploit needed. Backend fix reuses the existing, already-tested license-revocation downgrade logic (`LicenseIssuanceService`'s private `syncUserTierAfterRevoke` promoted to public `syncUserTierToOwnLicenses`, exclusion param now optional) rather than writing new logic — correctly preserves a member's own separate active license if they hold one. Confirmed the original MEDIUM's premise was wrong in the CLI's favor: `users.tier` is `NOT NULL DEFAULT 'free'`, so `/v1/profiles` never actually omits `tier` — fixed defensively anyway (never trust external data at the boundary). HIGH's grace period set to 7 days (shorter than `license.json`'s 30 — team removal is a security action, not a billing lapse), signed together with `syncedAt` so it can't be tampered forward independently; also wired tier refresh into `checkTeamMembershipUpdate` (already fires on every `fetch`) so the grace period is a backstop, not the only defense. Both product decisions (grace-period length, wiring into checkTeamMembershipUpdate) made by the user before implementation.
   code-reviewer + security-reviewer both APPROVE, 0 CRITICAL/HIGH. Two independent reviewers converged on the same MEDIUM (missing row lock in `destroy()` vs. `revoke()`'s existing `lockForUpdate()` pattern) — fixed. Security-reviewer found one MEDIUM left deliberately unfixed: the CLI grace period trusts local wall-clock time, so a removed user can restore their own stale access by rolling back their OS clock — same pre-existing weakness class as `license.json`'s `GRACE_DAYS`, not new, not blocking. Also one LOW: re-inviting a previously-removed member no longer auto-restores their tier (fails toward less access, functional gap not security bug) — needs its own product decision, not filed as a numbered backlog item yet. Live-verified end-to-end via tinker against the real DI-resolved controller + real `/v1/profiles` HTTP response (rolled back, no residue): `tier: "team"` → `"free"` after removal. CLI: 3053→3063 tests. Backend: 1623→1628 tests, 7 pre-existing unrelated failures (Slack OAuth, Triage push) confirmed present at baseline before any of these changes.
9. ~~**Switch `ticketlens` MCP server from project-scope to user-scope**~~ FIXED 2026-09-15 (2026-08-11 closure was false — stray `.mcp.json` copies were never actually removed). `claude mcp add -s user ticketlens -- ticketlens mcp` registered once in `~/.claude.json`. This session found `ticket-lens` and `solopreneur` still had project-scoped `.mcp.json` copies shadowing it — `ticket-lens/.mcp.json` moved aside (gitignored, not deleted per policy), `solopreneur/.mcp.json`'s `ticketlens` key removed (kept `claude-flow` entry). `ticketlens-api` never had one. Verified: `claude mcp get ticketlens` now shows scope "User config", connected.

10. ~~**CLI team-seat grace period trusts local wall-clock time — MEDIUM.**~~ FIXED + PUBLISHED, `ticket-lens@d6b5593`, published `ticketlens@0.38.28` (beta tag).
    `readCliTokenTier` (`cli-auth.mjs`) computed days-since-sync purely from `Date.now()` vs. the signed `syncedAt`, with no trusted/monotonic time source, letting a revoked team member restore stale local entitlement by rolling back their OS clock. User's decision: monotonic high-water mark, not the mtime-comparison alternative. Fix adds a third signed field `freshMark` (HMAC-covered alongside `tier`/`syncedAt`, same salt/machine-secret scheme) — ratcheted forward on every honest read, read rejected outright if `Date.now() < freshMark`. `saveCliToken()` resets `freshMark = syncedAt` on every real login/sync (a trusted server round-trip); the ratchet write is local-read-only and never touches `syncedAt`, so the 7-day grace window itself can't be extended just by running gated commands offline. A file missing `freshMark` (pre-fix) self-heals via rejection, same pattern as the existing missing-`syncedAt` case. Deliberately accepted residual gap, documented in a code comment: an attacker who fakes the clock from the very first read after a real sync is not caught — inherent to any offline, network-free grace period, same as `license.json`'s pre-existing `GRACE_DAYS` weakness. 4 new tests in `cli-auth.test.mjs` (ratchet-forward, rollback-rejection, missing-freshMark self-heal, saveCliToken always writes freshMark); full CLI suite 3067/3067. Live-verified through the real `license.mjs::isLicensed()` caller (not just unit tests): happy path `true`, simulated rollback `false`. Memory: `project_cli_token_tier_spoof_audit_backlog_2026_08_05.md`.

11. ~~**Re-inviting a removed team member doesn't restore their tier — LOW, functional gap.**~~ FIXED, `ticketlens-api@61f09e9`. Not yet deployed — backend change, no npm publish step; deploy manually when ready.
    `MembersService::invite()` only set `tier`/`permissions` on brand-new user creation; an existing user found by email was only re-attached to the group, tier/permissions left untouched — stuck at `free` after 8b's removal-downgrade fix. User's decision: restore `max(manager's tier preset, member's own active license)` by priority, reusing the ranking `syncUserTierToOwnLicenses` already trusts for the downgrade direction. New `LicenseIssuanceService::restoreTierOnReinvite()`, with `applyTier()` extracted as a shared private helper (`TIER_PRIORITY` const, `allowBootstrap` flag). **Real bug caught mid-implementation, before shipping**: the first draft reused `applyTier`'s bootstrap-into-group-ownership branch unconditionally, which would have made any plain re-invited member into a group owner with manager permission bits whenever the *manager's* group happened to be team-tier — that branch was only ever safe when the tier came from the member's *own* license (true for the removal path, not true here). Caught by manually tracing through an existing, unrelated lock test (`MembersServiceTest::test_invite_is_idempotent_for_existing_user`) that wouldn't have failed on its own. Fixed with an explicit `allowBootstrap` parameter, true only when the member's own license outranks the group preset. 6 new tests across `LicenseIssuanceServiceTest`/`MembersServiceTest`/`MembersControllerTest`, including a regression lock for the caught bug. Live-verified via `sail artisan tinker` against the real DI-resolved service chain, both directions (own-license-wins → bootstrapped; group-preset-wins → plain member, no bootstrap), rolled back, no residue. Memory: `project_cli_token_tier_spoof_audit_backlog_2026_08_05.md`, `note "Shared tier-application helper conflated two different semantic sources of the same tier value"` (Recall).

    **Review note**: both fixes shipped without an agent code-reviewer/security-reviewer sign-off — 5 consecutive review-agent dispatches (3 code-reviewer: background/foreground/background retry, 2 security-reviewer: background/background retry) went idle with no findings ever delivered this session, despite direct pings and explicit stop+respawn between attempts. User explicitly chose to ship without a review pass after exhausting retries rather than keep spawning. Manual verification (full test suites, live tinker through the real DB) stands in for the missing agent review.

12. ~~**Recall-nudge Stop hook profile resolution doesn't thread the matched ticket key — LOW, functional gap.**~~ FIXED + PUSHED + PUBLISHED 2026-08-11, `ticket-lens@80013df` (+ version bump `198e129`), published `ticketlens@0.38.30` (beta tag).
    Found 2026-08-11 during the whole-branch review of "Configurable Recall capture strictness" (ROADMAP 49d, `recall-capture-strictness` worktree). `resolveProfile(null, { cwd })` in `recall-nudge-stop.mjs` (Lever 2, the Stop hook) never received a ticket key, so it fell through to cwd/`projectPaths` then the default profile — unlike `resolveConnection(ticketKey, ...)` (Lever 1, the brief injection in `profile-resolver.mjs`), which resolves by ticket-key prefix when one is available. Fix: `scanTranscript()` (`recall-nudge-lib.mjs`) now returns a `ticketKey` field (first matched ticket key's literal text, alongside the pre-existing `sawTicketKey` boolean), threaded into `resolveProfile(ticketKey, { cwd })` in the hook — both levers now resolve the same profile. code-reviewer: 0 CRITICAL, 0 HIGH, 1 MEDIUM (stale comment understating the new consequence of the pre-existing broad-match design — fixed by clarifying the comment, not narrowing the match; the ceiling stays "wrong local settings value governs one Stop-hook decision," no credentials/data involved). Two new real-subprocess tests in `recall-nudge-stop.test.mjs` prove the fix in both directions (stricter non-default profile applying, looser non-default profile applying) — verified they fail against pre-fix source via `git stash`. CLI 3116→3121 tests, 0 regressions. Live-verified twice: once pre-publish via direct subprocess invocation, once post-publish against the real globally-installed `ticketlens@0.38.30` package (grepped installed hook for the fix, ran the same BETA-42 scenario against it). See `docs/superpowers/specs/2026-08-11-recall-capture-strictness-design.md` §6 (updated).

13. ~~**Secret scanner: filename immediately followed by an identifier joins into a false-positive, JS + PHP — HIGH-ish (blocks ordinary Recall note-taking), pre-existing.**~~ CLOSED both languages, live-verified. JS: `ticket-lens@3c4b1d9`, 2026-08-13. PHP: `ticketlens-api@b41dda5`, 2026-08-16 — pushed to `origin/main`, no npm publish step (backend-only). Ported 1:1 (`CODE_EXTENSION_ALTERNATION`, hyphenated-stem `CODE_FILENAME_RE`, `FILENAME_REFERENCE_RE`/`looksLikeFilenameReference` wired into `isLabelWord` only), 9 tests ported from the JS suite, 63/63 `RecallSecretScannerTest` green. security-reviewer: 0 CRITICAL/HIGH — bypass surface unchanged, no ReDoS, `HARD_REJECT_PATTERNS`' `stopAtLabelWords:false` pass untouched. **Live-verified 2026-08-16** against real `ticketlens.test` DB via `/v1/recall/push`: join-case and standalone-kebab-filename both 200 (previously 422), AWS-key negative control still 422. Test artifacts (CliToken, feature grant, group id=28, 4 notes) cleaned up post-verification.
    Found 2026-08-11 dogfooding `note add` while writing a Recall note about the MCP scoping pass (item 4). Root cause distinct from every 1a–1e mechanism — not a regression. `joinedChunkRuns` glues up to `MAX_JOINED_CHUNKS=4` adjacent whitespace-split tokens with no separator, to catch a secret deliberately fragmented across spaces. `looksLikeCodeFilename`'s exemption required the WHOLE token to match `^[A-Za-z]+\.(ext)$` end-to-end — once a joined candidate had anything trailing after the extension, the exemption could never match. Concrete repro: `note-command.mjs's runNoteAdd` joined to `note-command.mjs'srunNoteAdd` (28 chars, entropy 3.91, past the 3.75 threshold). Fixed with a new `FILENAME_REFERENCE_RE` giving `isLabelWord` a way to stop a run at a hyphenated-stem filename (optionally + possessive `'s`), without touching `looksLikeCodeFilename`'s existing CRITICAL-bypass guard. **Second gap found live while writing the Recall note about this very fix**: a BARE kebab-case filename ≥20 chars standalone (e.g. `recall-nudge-stop.mjs`, this project's own naming convention) still hard-rejected even after the join fix, since `CODE_FILENAME_RE` required a letters-only stem and `hasInternalCaseSwitch` (a PascalCase signal that never fires for all-lowercase kebab-case). Folded into the same commit: broadened `CODE_FILENAME_RE`'s stem to allow hyphens, added `isHyphenatedWordCompound(stem)` as an alternate qualifying signal for `looksLikeCodeFilename` (reusing the existing predicate, not new matching logic). Both changes only ever add to the downgrade-to-warning path, never to a silent pass. 4 background review-agent dispatches went idle with zero report (same pattern as 1e) — reviewed inline both times, 0 CRITICAL/HIGH. 3228/3228 CLI tests (was 3212 baseline, +16 new). Memory: `project_secret_scanner_filename_identifier_join_gap_2026_08_11.md`.

14. ~~**`recall-nudge-stop.mjs` end-of-session nag is too frequent/noisy — user frustration, second independent report.**~~ CLOSED 2026-08-14, `ticket-lens@e3b874a`, 2026-08-13 — necessity question resolved (keep both hook + SKILL, they backstop each other), see decision below. Unrelated scanner gap FIXED 2026-08-16, see below — item fully closed.
    User complaint 2026-08-12 (`personal/solopreneur` session): "It's bugging me a lot with too many messages from ticketlens recall and the hooks... I remember we already worked on this but it is still a problem" — same open question flagged 2026-08-05, now escalated. **Root cause found 2026-08-13**: the once-per-session nag gate is keyed by `session_id` via a per-session state file. Compaction/resume events mint a brand-new `session_id` mid-session, resetting that gate — the hook's own docstring already predicted this. The existing cross-session bridge (`lastCaptureAt`) only fires when a real capture lands; a dismissed nag ("genuinely nothing qualified") was never recorded, so the next rollover re-nags for the same still-ongoing work. Matches the "18 stop hooks in one session" complaint. Fixed with a parallel `lastNagAt` cross-session marker (same cwd-hash keying, same 2h freshness window as `lastCaptureAt`), written whenever the hook actually blocks, checked before nagging again. Test-isolation gotcha hit and fixed along the way: a pre-existing test looped 3 session_ids over one shared `dir`, which the new cross-session bridge legitimately (and correctly) started suppressing across iterations — given each its own subdirectory to keep testing per-`session_id` dedup in isolation. **Not addressed**: 4 options were presented (fix the rollover bug / loosen default `recallStrictness` to `loose` / both / remove the hook); user picked "fix the rollover bug" only — the broader necessity question and whether the default trigger (`sawTicketKey && !sawNoteAdd`, a low bar) needs loosening remain open, revisit if frequency complaints continue after this fix. **Also not addressed**: the unrelated secret-scanner gap noted here 2026-08-12 (a note body containing quoted CLI flags in bracket-literal syntax, e.g. `['compliance', '--help']`, was rejected) — not reproduced/bisected, distinct root cause from item 13's mechanisms, still needs its own isolation pass.
    **2026-08-14 decision (final):** necessity question closed — keep both the hook and the SKILL guidance, they backstop each other; the hook covers sessions where the SKILL's proactive guidance gets skipped. Not a permanent verdict: will be tested across real project sessions (with #15's `sawFetch` fix + the staging project's `loose` strictness both live) and revisited if frequency complaints resurface.

    **Bracket-literal scanner gap FIXED 2026-08-16**, `ticket-lens@7db68f4` (CLI) + `ticketlens-api@cf7fa24` (PHP), PUSHED + PUBLISHED (`ticketlens@0.38.37` beta). Reproduced live: bracket/paren-bearing tokens weren't recognized as `isLabelWord` stop-words, so array/list literals or function-call syntax pasted into a note (`['compliance', '--help', '-h', 'debug']`, `matches(['compliance', '--help'])`, `process.argv.slice(2) => x`) either joined across whitespace-split tokens past the entropy threshold or were already 20+ chars standalone. The originally-reported bare 2-element literal alone (`['compliance', '--help']`) does NOT reproduce — its entropy lands just under the 3.75 threshold; needed a 4th element, a function-call wrapper, or a dotted-call+arrow join to actually trip it. Fixed via `looksLikeCodeSyntax()`, downgraded to a warning (never a silent exemption), mirroring the existing `looksLikeCodeFilename()` pattern. **Code review caught a CRITICAL in the first version**: wiring the bracket check into `isLabelWord()` as a hard join-stop let a genuine fragmented secret split around a trivial bracket-bearing bait token (`"a(b"`) silently evade detection entirely (`rejected:false, warnings:[]`) — confirmed live via `git stash` before/after. Reverted to the downgrade-only design; re-review confirmed CLOSED, 0 CRITICAL/HIGH. 7 new tests per language (CLI 3299/3299, PHP RecallSecretScannerTest 70/70; full PHP suite has 4 pre-existing unrelated `PushControllerTest` failures, confirmed via `git stash`). Item #14 fully closed.

15. ~~**Tighten `recall-nudge-stop.mjs`'s nag trigger to match SKILL.md's own scope.**~~ FIXED + PUSHED + PUBLISHED, `ticket-lens@66b90b4`, published `ticketlens@0.38.34` (beta tag), 2026-08-14.
    Found 2026-08-13 investigating whether the hook is even needed. SKILL.md's "Recall — capture what you learn" section scopes its guidance narrowly: "Applies unconditionally whenever jtb's fetch was used to gather ticket context." The hook's trigger (`shouldNag`, via `sawTicketKey`) was far broader: fired on *any* ticket-key-shaped string anywhere in the transcript, any role — no requirement that jtb's fetch, or any real ticket work, actually happened. Live repro same session: the hook fired in `personal/solopreneur` purely from displaying `docs/backlog-focus-2026-08-05.md`, which contains fixture keys like `PROD-1234`/`BETA-42` in its own text.
    **Fix**: new `sawFetch` boolean in `scanTranscript()`, detected via `FETCH_RE`/`FETCH_MCP_RE` mirroring `sawNoteAdd`'s existing CLI+MCP dual-detection pattern. `shouldNag()`'s gate changed from `!sawTicketKey` to `!sawFetch` — applies to both nag cases (weak "ticket work happened" + the recall-flag broken-promise case), a blanket AND matching SKILL.md's exact scope. `sawTicketKey`/`ticketKey` themselves untouched, still drive profile resolution.
    **Open question (a)/(b) resolved**: new dedicated `sawFetch` signal, full replacement of `sawTicketKey` in `shouldNag` (not an additional AND-condition).
    **Open question (c) resolved — deliberately not addressed**: non-fetch ticket-management tools (comment/transition/assign/create) still don't count toward nagging. SKILL.md's own guidance is scoped only to fetch; mirroring it exactly was judged correct, widening now would be scope creep. Revisit only if a real complaint surfaces for that path.
    **Code review caught 2 HIGH bugs in the first regex version, both live-verified before merge**: (1) `FETCH_RE` matched `"ticketlens fetch TICKET-KEY"` as a real invocation — there is no such subcommand (`parseCommand` in `cli.mjs` only special-cases `get`; a literal `fetch` falls through to the catch-all with "fetch" itself still in argv and errors as an invalid ticket key: `node bin/ticketlens.mjs fetch PROD-1234` → `Error: "fetch" is not a valid ticket key`) — counting it would have silently swallowed a broken invocation as a real fetch. (2) `FETCH_RE` missed the `tl` bin alias (`package.json`'s second registered bin, documented in SKILL.md, live-verified working: `tl PROD-1234` succeeds) — missing it would have reintroduced false-positive nags for real fetches done via `tl`, the exact symptom class this ticket fixes. Both fixed: dropped the fake `fetch\s+` alternative, added `tl` as a third top-level alternative (kept as a separate alternative rather than factoring into one `(?:ticketlens|tl|\/jtb)` group — verified that merge would break `\b`'s boundary check immediately before `/jtb`).
    12 new/updated tests (CLI bare/get/tl/`/jtb` forms, MCP form, aliased MCP server name, negatives incl. the fixed "ticketlens fetch" case and mid-word "tl"), plus subprocess-level true/false-positive coverage. Existing LOCK/multi-profile tests updated with a real fetch call in their transcripts so they keep testing the invariants they claim to (once-per-session cap, `hasRecentCapture`/`hasRecentNag` cross-session bridges, multi-profile resolution by ticket key — backlog #12/#14), not passing by accident of the new gate. 3228→3241 CLI tests, 0 regressions. Live-verified twice via direct hook invocation outside the test harness: the reported repro (ticket-key text, no fetch → exit 0) and the `tl`-alias true positive (real fetch via `tl`, no note → exit 2).

17. ~~**`recall-nudge-stop.mjs`/`recall_add` friction resurfaced — user reported "still bugging me" 2026-08-17**~~ CLOSED 2026-08-17 (both sub-issues below). Third independent report (after #14/#15). Two distinct new sub-issues found in the same transcript, both closed 2026-08-17.
    (a) ~~**MCP `recall_add` input JSON parse failures.**~~ **CLOSED 2026-08-17 — not a `ticketlens` bug.** Isolated via 9 live `recall_add` calls with backslash-heavy PHP content (class references shaped like `\Acme_Http_ClientFactory::clientForJson()`, `\Zend_Http_Client::GET`, Windows paths) — zero JSON-parse errors reproduced; every failure was the secret-scanner (see (b) below) instead. The error string `InputValidationError...could not be parsed as JSON` does not appear anywhere in `ticket-lens` source — it originates in the calling harness's own tool-call argument validation, before the request reaches `ticketlens` code. No further action here unless a fresh, more specific repro surfaces.
    (b) ~~**Secret scanner false-positive on underscore- and slash-delimited identifiers.**~~ **FIXED 2026-08-17**, `ticket-lens@cc69688`+`14e3136` (CLI) + `ticketlens-api@c333a86`+`8caa12d` (PHP). Reproduced live twice: a standalone Zend-1-style class name (e.g. `Acme_Http_ClientFactory`, single token) and a namespace path (e.g. `acme/library/Billing/Client/Http/Adapter/Fetch/`) both hard-rejected. Root cause: `isLabelWord`'s ordinary-word branch only matches `[A-Za-z]+` (letters only), and neither existing downgrade path (`looksLikeCodeFilename`, `looksLikeCodeSyntax`) recognizes underscore- or slash-delimited tokens — broader than originally suspected (any underscore-delimited class name too, not just namespace paths). Fixed via new `looksLikeCodeIdentifierOrPath()`, downgrade-only (never full exemption), same posture as #13/#14. **Live re-verification after the first publish (`ticketlens@0.38.40`) found the fix was still incomplete**: the original bug report's own repro (`Zend_Http_Client::GET`, class+`::`+member) wasn't covered — only the bare class name was. Added `STATIC_REFERENCE_RE` as a third branch, same downgrade-only posture, re-reviewed (security + code, both clean) and re-shipped as `ticketlens@0.38.41`. security-reviewer: 0 CRITICAL/HIGH both passes, one accepted gap (a uniform-case secret needs one inserted underscore/slash/`::` to downgrade, no camouflage required) documented in code and locked with tests. code-reviewer: APPROVE both passes, 0 CRITICAL/HIGH (1 LOW optional DRY note on segment-cap duplication, deferred both times). CLI 3496→3505→3510 tests, PHP `RecallSecretScannerTest` 70→79→84 tests, both 0 fail (full PHP suite has 4 pre-existing unrelated `PushControllerTest` failures, confirmed via `git stash`). Item #17 fully closed, both sub-issues, live-verified end-to-end via the real MCP path post-fix.

18. ~~**Recall note bodies must be sharper — 20 words or fewer, enforced not just suggested.**~~ SHIPPED 2026-08-18, `ticket-lens@91e9bc3` (+ version bump `9e74752`), published `ticketlens@0.38.45` (beta tag), installed globally + self-tested. Resolved via user decision: applies to **both** title and body (not body alone); **warning-only**, never a hard reject; limit **scales with the existing `recallStrictness` lever** — strict=20, balanced=30 (default), loose=50 words. New `checkWordCount()` in `note-structural-check.mjs`, a pure dependency-free sibling to `checkNoteStructure()`. `runNoteAdd`/`runNotePatch` map `recallStrictness` → the word ceiling and print via the same non-blocking `stream.write` pattern `scanForSecrets`'s warnings already use — MCP (`recall_add`/`recall_update`) inherits it for free since `mcp-server.mjs` calls into the same functions. `runNoteAdd`'s `resolveProfileFn` call hoisted to run unconditionally (was previously only resolved inside the CLI-token push branch) so the word check has strictness available regardless of whether a push happens — code-reviewer verified this doesn't change push-payload (`group_id`) behavior, same args, called once either way. Code review: 0 CRITICAL/HIGH, 1 MEDIUM (schema description omitted the 50-word loose tier, fixed), 2 LOW accepted as-is. SKILL.md/MCP schema doc-synced, `jtb-skill-version` 0.42.3→0.42.4. Live-verified on the real published binary: a 55-word body warns correctly, save still succeeds; test notes cleaned up after. Memory: `project_recall_word_cap_backlog18_2026_08_18.md`.
19. ~~**Console must display Recall note attachments.**~~ SHIPPED 2026-08-17/18, `ticketlens-api@2bc3d47`→`5163b51`, `ticket-lens@9806d19`+version bumps to `ticketlens@0.38.44` (beta). Reopened backlog #6's local-only decision per explicit user choice (full sync, not metadata-only). New `recall_note_attachments` table/model/`RecallAttachmentStorage` service, group-scoped download route (IDOR-tested both directions), `RecallSecretScanner` extended to scan text-like attachment content. Sync cap is 12MB/call (not 50MB) — nginx's 20MB `client_max_body_size` made 50MB physically unreachable, user chose a separate smaller sync cap over raising nginx. Console UI: image thumbnails, inline PDF preview (`<iframe>` + PDF.js — required fixing `SecurityHeaders` middleware, which unconditionally forced `X-Frame-Options: DENY` and silently blocked the preview; now respects a controller's own header choice), TXT/SQL snippet previews via a new bounded-read endpoint.
    **Real security bug found + fixed same session** (live 8-attack red-team pass, `project_recall_attachment_redteam_2026_08_17.md`): text-scan eligibility was extension-gated (`.txt`/`.log`/etc allowlist) — renaming a real secret to `.png` skipped the scanner entirely, confirmed exploitable via raw API, the real CLI, and the `recall_add` MCP tool. Fixed to content-based (UTF-8 validity), not extension-based. Follow-on false-positive found+fixed: a simple/uncompressed PDF's own object syntax (`obj<</Type/Font/...>>endobj`) now reads as scannable text and tripped the entropy heuristic with no downgrade — extended `CODE_SYNTAX_RE` to cover `<>` alongside the existing `()[]`, both languages.
    7 file/script attack vectors confirmed blocked (SVG/HTML script injection, PHP webshell, path traversal, cross-tenant IDOR, stored XSS, auth/SQLi bypass) — all via real attacks against a live local instance, not just unit tests.
20. ~~**Recall strictness should be manageable from Console, like the existing queue-settings form.**~~ SHIPPED 2026-08-18, `ticket-lens@d08eab0` + `ticketlens-api@cdd069e`, published `ticketlens@0.38.46` (beta tag), installed globally + self-tested. Also survived a user-requested red-team pass (3 call scenarios × 5 critical tests × 5 attacks each) before shipping — all attacks defended (non-manager write blocked, SQLi-shaped enum rejected, cross-group IDOR blocked, mass-assignment stripped, rate-limit confirmed firing, cache tokenHash-mismatch/corruption/oversized-file all degrade safely) — +19 permanent regression tests. Resolved via two user decisions: (1) an explicit local `config set recallStrictness` always wins over the Console team default; (2) the network-free Stop hook constraint is satisfied by reusing the existing queue-settings local cache (`recall-settings-sync.mjs`'s `recall-settings-cache.json`) rather than adding a second sync mechanism — the hook reads that cache synchronously, never fetches live itself. New `recall_strictness` column on `RecallSettings` (nullable, additive migration); `Console/Admin/Recall.vue`'s existing Settings tab gained a select for it since `RecallController::index/updateSettings` and `Api\Recall\SettingsController::show` were already generic over `RecallSettings::DEFAULTS`. New CLI resolver `resolveEffectiveRecallStrictness()` in `profile-resolver.mjs`; `RECALL_STRICTNESS_LEVELS`/`DEFAULT_RECALL_STRICTNESS` extracted to a leaf module `recall-strictness.mjs` (code review caught an unnecessary duplicated array — fixed). `tl recall settings` now also reports strictness + its source. code-reviewer: 0 CRITICAL/HIGH, 1 MEDIUM (the duplication above, fixed), 1 LOW (this doc line, fixed same pass). Live-verified in a real browser as a team manager: caught and fixed a real bug in the process (migration wasn't applied to the dev DB, causing a 500) before confirming the save round-trips correctly. CLI 3376→3387 tests, API 1718→1729 tests, 0 regressions (3 pre-existing unrelated `SlackOAuthControllerTest` failures, ngrok env mismatch).

21. ~~**`note patch` should support attaching files too** (currently `note add` only, matches #6's original scope).~~ FULLY CLOSED 2026-08-18, `ticket-lens@3e37407`, published `ticketlens@0.38.47` (beta), installed globally, self-tested against the real binary. `note patch --attach=path1,path2` / `recall_update`'s new `attachments` array now works the same as `note add`'s: appended to whatever the note already has, never replacing it. Bundled a real bug found while implementing: `patchNoteBody` was silently dropping a note's existing `attachments:` frontmatter on every patch (files stayed on disk but became permanently unlisted/unpushable) — fixed and locked with regression tests. `writeAttachments`'s dedupe `used` Set is now seeded from disk, not always empty, so a same-named file from an earlier add/patch can't be silently clobbered on a second patch. code-reviewer: 0 CRITICAL/HIGH, 1 MEDIUM (extra LOCK test coverage for the mtime/externalId guard paths, added), 2 LOW (pre-existing, unrelated).
    **Live red-team pass** (user-requested, before publish) — 3 real call-path scenarios × 5 attacks each, run against actual code with a real self-signed local Pro license, not mocks: (1) CLI direct usage — path-traversal id/ticket, oversized attachment, same-filename-clobber attempt, secret-in-body blocking the whole patch+attach; (2) MCP `recall_update` as an AI agent would call it — flag-injection-shaped attachment path, non-string array element (confirmed the real JSON-RPC transport neutralizes a crafted `toString` — it can't survive `JSON.stringify`/`parse`, worst case is a harmless `[object Object]` string), empty/whitespace path elements, 50-path array vs the 20-file cap, two concurrent `recall_update` calls racing the same note id; (3) jtb quality-loop edge cases — patching a team-pulled note (`upsertPulledNote`, which never sets an `attachments` key) with `--attach`, unlicensed-mid-loop, a path-traversal-shaped attachment filename, stale `--expect-mtime` + malicious attach, tampered `externalId` + attach. **15/15 attacks defended, 0 findings.** 4 of the 15 covered genuinely new ground (not just re-confirming add's existing coverage) and were converted to permanent regression tests: too-large attachment on patch, unlicensed+`--attach` never reads disk, patching a team-pulled note, non-string MCP `attachments[]` element. CLI 3387→3408 tests (+21 total across both passes), 0 regressions.

22. ~~**ticketlens-api CI was failing repeatedly (5-6 times).**~~ ROOT CAUSED + FIXED 2026-08-18, `ticketlens-api@f20ec7f` (+ `43e8074`, `ce4823d`). Not a code regression: (a) `composer audit`/`npm audit` steps failing on newly-disclosed HIGH-severity CVEs (guzzle, commonmark, nanoid, postcss) already patchable within existing version constraints; (b) the actual recurring cause — `tests/Feature/Api/Triage/PushControllerTest.php` hardcoded `captured_at` to a fixed calendar date (`2026-05-11`), and `PushController` prunes rows older than 90 days on every push. As real time passed 90+ days, the test's own rows got auto-pruned mid-test, failing on commits that never touched Triage code — a time bomb that resurfaces every ~90 days. Fixed durably with `now()`-relative dates. Full suite 1718/1718 passing, CI confirmed green.

23. ~~**All TicketLens services should be available as an API, so a 3rd-party platform can integrate them directly instead of the user needing a separate admin panel.**~~ CLOSED 2026-10-25 as ROADMAP 55.
    Scoped to a curated `/v1/public` surface: API keys, OpenAPI, docs shipped 2026-10-21.
    Outbound `triage.pushed` webhook: `ticketlens-api@d0ba760`, pushed, not deployed.
    OAuth and other webhook events deferred by design.
    Memory: `project_roadmap55_public_api_webhooks_2026_10_25.md`.

24. ~~**`recall-nudge-stop.mjs` nagging again — 4th independent report** (after #14/#15/#17).~~ CLOSED 2026-09-15, `ticket-lens@1774c7c`+`0ac9011` / `ticketlens-api@0c7d1ec`, published `ticketlens@0.38.52` (beta), installed + self-tested against the real global binary. Filed 2026-08-26, `personal/solopreneur` session. Real transcript: 18 stop hooks ran, hook blocked on "nothing captured to Recall," user then ran `recall_add` immediately after — capture did happen, just after the nag fired. Not yet bisected whether this is the same rollover/frequency root cause as #14, a new gate gap, or working-as-designed friction that's just persistently annoying. Needs its own investigation pass before a fix.
    **5th independent report, 2026-09-10**, a staging project (real Jira tickets, not solopreneur) — same exact shape: 19 stop hooks ran before capture landed. Hook blocked, user then ran `note add` (`ticket_link` MCP tool inverted link direction again on `PROJ-1`), capture succeeded right after. Confirms this isn't solopreneur/dogfooding-specific — reproduces cross-project on real ticket work. Still not bisected.

    **6th independent report, 2026-09-14**, `personal/solopreneur` session, new distinguishing evidence — a **pure read-only listing query** ("list tickets worked on yesterday: ticket + title + status") still triggers the block, even though the correct capture decision was "nothing non-obvious, pure lookup" and the model said so. Fixed 2026-09-15 — see closure line above:
    - Root cause of *recurrence*: `hooks-setup.mjs`'s `installInto()` unconditionally rewrites the Stop-hook entry into both `~/.claude/settings.json` and `~/.claude-work/settings.json` on **every** `npm install -g ticketlens`, confirmed by full read of the file. Any manual settings.json edit is silently wiped on the user's own next install/publish cycle — this is why prior tuning passes (#12/14/15/17/18) never durably reduced the friction even when correct.
    - No `off` level exists in `RECALL_STRICTNESS_LEVELS` (`recall-strictness.mjs`) — only `loose|balanced|strict`, confirmed.
    - This session's new false-positive class: `shouldNag()`'s gate is `sawFetch && !sawNoteAdd`, and `sawFetch` (`FETCH_RE`/`FETCH_MCP_RE` in `recall-nudge-lib.mjs`) fires on **any** `ticketlens`/`tl`/MCP `fetch` call — it does not distinguish a bulk read-only status/report query (7 fetch calls, this session, zero edits, zero decisions) from real development work on one ticket. By definition a pure listing query can never satisfy SKILL.md's own 3-part capture rule (§ "generalizes beyond this diff," "cost real effort") — so this class of session can never have anything worth capturing, yet is still gated the same as real ticket work.
    - Explored making TL auto-capture without any Claude/user judgment call (`summarize()` + `writeNote()`, reusing the existing Pro-gated `note-command.mjs` pipeline for secret-scan/vault-write): BYOK mode works today with zero new code, but only covers users with a personal AI-provider key already configured (`credentials.json`) — rejected, doesn't help the common `cloud`-mode user and adds a config step. Cloud-mode (uses the existing login token, no new key) is blocked on a real gap: `/v1/summarize`'s prompt is hardcoded server-side (`AiService.php`'s `buildPrompt()`); `generateText()` (arbitrary prompt) exists but has no public route. A true zero-config autonomous fix needs a new backend endpoint (`ticketlens-api`) — scoped, not started, flagged as too large for "just make it stop."
    - Interim zero-code mitigation identified, not yet applied: Console Admin > Recall (`Recall.vue`, already shipped, backlog #20) can set `recallStrictness: loose` for a profile with no CLI/code/key — narrows (does not eliminate) the nag to only the "flagged but never captured" broken-promise case. Does not address this session's new read-only-query false positive, since `loose` still gates on `sawFetch` the same way.
    - **Shipped fix**: `shouldNag()`/`scanTranscript()` now require a new `sawMutatingAction` signal (real ticket write or code edit), not just `sawFetch` — a pure listing session no longer gates at any strictness level. Combined with D1 (autonomous background auto-capture, Pro+, reuses the existing login token, no new config/key — new `POST /v1/recall/auto-capture` backend endpoint). Code review caught 2 real HIGH mid-build (unthrottled per-turn spawn; dead `cwd` argv risking wrong-team routing), both fixed with real tests. Security review caught 1 MEDIUM (prompt-injection surface, no excerpt delimiters), fixed. Adversarial verification: 5 scenarios against the real installed hook binary, no gap found. SKILL.md (`0.43.1`→`0.43.2`) + README.md updated to document the new autonomous path.

    **REOPENED — 7th independent report, 2026-09-17**, a pilot client session, after the 2026-09-15 fix shipped. New distinguishing evidence: 18 stop hooks ran, hook blocked claiming "nothing was ever captured to Recall" — but 2 `recall_add` MCP calls succeeded in that same session (1 rejected twice by secret scanner, reworded, saved). Real capture happened; hook still nagged as if it hadn't. Different from the 6th report's class (pure read-only query, no mutation) — this session had real `sawMutatingAction` signals (note saves). Not yet investigated — filed for a future pass, not actioned this session.
    **Scoping pass, 2026-09-17, `personal/solopreneur` session.** Read `recall-nudge-lib.mjs`/`recall-nudge-stop.mjs` source: `shouldNag()` already returns `false` whenever `sawNoteAdd` is true, and `sawNoteAdd` matches ANY `recall_add` tool_use (even a rejected attempt), so a real fix here should already have suppressed the nag. Found the real on-disk marker files for that exact staging session (cwd hash `cc45c44383d991ea`, `/var/folders/.../T/ticketlens-recall-nudge-501/`): `lastnag` at 19:48:46 UTC, `lastcapture` at 19:52:35 UTC — **nag fired 3m49s BEFORE capture**, matching the designed nag-then-comply flow, not a new bug. User could not confirm the actual in-session order from memory. **Root cause not confirmed** — evidence available on this machine contradicts the report's framing but doesn't disprove it (no stored transcript to check real turn-by-turn ordering). Needs a live repro next occurrence: capture the exact stderr nag text timestamp + the `recall_add` tool_use timestamp from the transcript, not memory. Left open, not closed.

    **FIXED 2026-09-18 — root cause confirmed from real transcripts**, `ticket-lens@31c2634`, pushed, published `ticketlens@0.38.57` (beta).
    - Installed globally, hook wiring verified, self-tested against the real installed hook.
    - Transcripts exist at `~/.claude-work/projects/<cwd>/*.jsonl`; the scoping pass missed them.
    - Timeline: sibling session's last capturing Stop 17:48:13Z; nag 19:48:46Z, 33s after 2h expiry.
    - 23 earlier Stops in that session stayed silent; first `recall_add` came after the nag.
    - Root cause: `CAPTURE_FRESHNESS_MS` marker was a fixed window, renewed only by capturing sessions.
    - Continuous ticket work past 2h let it lapse mid-stream, then "nothing was ever captured".
    - Not a clock bug: expiry math matched to the second.
    - Fix: markers slide. Stops with fetch + mutation renew a still-fresh capture/nag marker.
    - Lapsed markers never revive; non-ticket and read-only sessions never renew.
    - Code review: 0 CRITICAL/HIGH. MEDIUM read-only renewal fixed; flag-bypass declined (locked by existing test).
    - Accepted LOW: non-atomic marker writes; concurrent same-cwd Stops could rarely double-nag.
    - Real-incident replay, fake clock: old code nags at 19:48:46; new code never, 24 Stops.
    - CLI 3531→3538 tests, 0 failures.

24b. ~~**`sawMutatingAction` counts any `Edit`/`Write`, including scratch drafts and memory files.**~~ FIXED 2026-09-21 by #38. Filed 2026-09-18, found during #24.
    - Evidence: one session nagged 11s after a single `Write` to a scratch draft.
    - `isCodeEdit` in `scanTranscript()` (`recall-nudge-lib.mjs`) never checks the path.
    - Weakens #24's read-only gate: drafting a comment file counts as real work.
    - Not fixed here: separate root cause, needs a path-scoping decision.

25. ~~**`ticketlens <TICKET-KEY> --recalls=<all|N>` flag**~~ CLOSED INVALID 2026-09-17. Filed 2026-09-02 on a stale premise: `MAX_INJECTED_RECALL_NOTES=3` cap already shipped `203d565` on 2026-07-15, 7 weeks before filing — "no cap" was already false at filing time. Also redundant even if the cap didn't exist: `ticketlens recall <TICKET-KEY>` already returns the identical candidate pool (same-prefix general notes + notes tagged to that ticket, via `listNotes({ticketKey})`), unranked by recency, uncapped in practice (`DEFAULT_LIMIT=150`). A `--recalls=N` flag would only save one extra command call — no new capability. No code change made.

26a. ~~**Ticket-key arguments are case-sensitive across the whole CLI**~~ FIXED 2026-09-16, `ticket-lens@0f064bc`, `ticketlens-api@cff6dbf`, published `ticketlens@0.38.54` (beta), installed + self-tested.
   Added `normalizeTicketKey()` in `cli.mjs`, applied at every entry point validating a raw user-typed key: `fetch`/`pr`/`compliance` dispatch, the shared `ticket-command.mjs` `requireTicketKey()` helper (9 callers), `recall`'s dual-purpose ticket-key-or-search-query arg (normalizes only the ticket-key branch, never mangles a real search string's casing), `note add`/`patch`/`delete --ticket=`, and `history` (which had zero validation before — silently returned "no history found" for a lowercase key with real history, now fixed too, a gap found during scoping, not in the original filing). Server-side counterpart: `ComplianceRequest`/`PushRequest` in `ticketlens-api` gained matching `prepareForValidation()` uppercasing, since a 3rd-party/Console caller could hit the same regex independently of the CLI.
   Deliberately not touched: `recall-vault.mjs`'s `resolvePrefix()` and `ticket-action-log.mjs`'s `logAction()` — defensive re-validators fed already-normalized keys by their callers, not raw-input entry points.
   Two independent code-reviewer passes (CLI + API), both APPROVE, 0 CRITICAL/HIGH. One real MEDIUM found and fixed same pass: `PushRequest`'s `tickets[]` uppercase transform ran before the `max:20` size rule, letting an oversized array force unbounded work pre-rejection — bounded the transform to the field's own cap, regression-locked. CLI: 3676→3689 tests (13 new). API: 1787→1789 tests (2 new). Memory: `project_ticket_key_case_normalize_backlog26a_2026_09_16.md`.

26b. ~~**`ticketlens compliance`'s diff scope is the entire working tree, not files relevant to the ticket — can leak unrelated uncommitted content into the requirements-coverage output.**~~ CLOSED 2026-09-28, `ticket-lens@330ea2c`, pushed, in published `ticketlens@0.43.6` (beta). Filed 2026-09-02, pre-launch QA batch 3. Root cause confirmed in `commit-linker.mjs`'s `computeDiff()`: `git diff <merge-base or HEAD>` had no path scoping, so any uncommitted change anywhere leaked into `analyzeDiff` — and, worse, into the raw diff sent to `--consensus`'s external AI providers (broader impact than the original filing knew, since `consensus-checker.mjs` shares the same `computeDiff()`). Scoping decision (user-approved): exclude markdown by default rather than warn — a warning heuristic based on "files not touched by a ticket-referencing commit" was drafted, then dropped before implementation after proving it would false-positive on the most common workflow (uncommitted work-in-progress, zero commits yet). Fix: `:(exclude,top)*.md` pathspec appended to both `git diff` calls. First draft used `:(exclude)docs/**` + `:(exclude)*.md`; code review caught 1 HIGH (un-anchored `docs/**` is cwd-relative, so the leak reproduced the moment the CLI ran from a monorepo subdirectory — the routine case) and 1 MEDIUM (directory-wide exclusion silently dropped non-markdown source that legitimately lives under `docs/`, e.g. a docs site's own component code). Both closed by narrowing to a single `top`-anchored `*.md` pathspec — simpler than the original two-pathspec draft and fixes both findings at once. Adversarial verification (5 axes, real git binary, not mocked): real entry point (`runComplianceCheck` end-to-end), caller/callee boundary, docs-only/mixed/subdirectory-cwd input shapes, repeat-call consistency, and a lookalike-path bypass attempt (`srcdocs/`, correctly not excluded). Re-review: APPROVE, 0 CRITICAL/HIGH. CLI 3998→4002 tests (4 new, +2 net after a comment-only simplify pass touched nothing else). `pr-assembler.mjs` (3rd caller) confirmed unaffected — never reads `.diff`.

26. ~~**`ticketlens issue-types` — original "no multi-project mode" complaint was invalid; real gap (`--project=KEY`) shipped instead.**~~ SHIPPED 2026-09-17, `ticket-lens@199bfa8`, pushed, in published `ticketlens@0.43.6` (beta). Original complaint false: `fetchProjects()` already lists every project one profile's credentials see in one call. Real gap: no way to narrow to one project. Added `issue-types --project=KEY` — skips the full scan, fetches/merges just that project via Jira's existing per-project `/issue/createmeta/{key}/issuetypes` endpoint. Bundled a cache-schema rework: replaced the one whole-file 24h TTL with per-project timestamps and two freshness bars — 7-day for a full scan, 3-day for any single-project "on purpose" lookup (unified across `--project=KEY` and the reactive `ticket_create`-failure enrichment path, per explicit user decision). Old-schema cache files degrade safely to a live refetch rather than crashing. code-reviewer: 0 CRITICAL/HIGH, 1 MEDIUM (read-modify-write race on concurrent cache writes — self-healing, no data-loss/security risk, deferred), 1 LOW (duplicated merge logic, fixed by extracting `mergeProjectIssueTypes()`). CLI 3510→3526 tests, 0 regressions. Live-verified against real `corenexus` and a second (34-project) Jira instances: old cache correctly migrated, merge-write left all other cached projects byte-identical, invalid project key errors cleanly, `--refresh`/`--format=json` both correct. MCP `issue_types` tool, SKILL.md, README doc-synced, `jtb-skill-version` 0.43.2→0.43.3.

27. ~~**`ticketlens pr` should optionally create/open the real PR**, not just print the body text.~~ SHIPPED 2026-09-26, `ticket-lens@7f09c5f`+`c942df4`, pushed, published `ticketlens@0.43.1` (beta), installed + self-tested. Filed 2026-09-02, pre-launch QA.
    Scoped 2026-09-26: refuted "reuse `--branch`/`--base`" (those belong only to `review`, `pr` had none) and "shell out to `gh`" (zero precedent, zero-dep philosophy). Live-tested: `gh pr create --body "$(ticketlens pr KEY)"` already worked, zero code — documented as one option, not shipped alone since it doesn't cover MCP callers.
    Shipped Option B: `--open` (CLI) / `open: true` (MCP), GitHub-only, no stored write-credential — builds a `/compare/BASE...HEAD?title=&body=` URL from the same markdown `pr` already prints, opens via the existing `browser-login.mjs` opener. Pro-gated, mirrors `ledger`'s license-gate exactly. Refuses cleanly: non-GitHub remote, detached HEAD, no base branch, unpushed branch, head==base.
    Real bug found + fixed: `pr-assembler.mjs`'s `detectRemoteUrl` never received `cwd`, silently reading `process.cwd()`'s remote instead of the caller's repo — reproduced against pre-fix source via `git stash`. New `git-exec.mjs` extracts the shared spawnSync-over-git wrapper, closing the duplication that caused it.
    Code review: 1 HIGH (unhandled async spawn `error` could crash the MCP server on a missing OS opener, fixed), 3 MEDIUM (dotted repo names like `next.js` wrongly refused — fixed; git-exec duplication — fixed; `scanCurrentBranch` misreports "not a git repo" from a subdirectory — shared with `triage`, filed separately as #45, not fixed here), 2 LOW fixed (head==base guard, literal `#` in a branch name truncating the URL).
    SKILL.md (0.47.0→0.48.0)/README/`printMcpHelp`/ROADMAP (item 67) doc-synced. 3965→4162 tests, 0 fail.
    **Live end-to-end verified 2026-09-26**: real disposable branch pushed to `origin/ralphmoran/ticket-lens`, real `node bin/ticketlens.mjs pr CNV1-2 --profile=corenexus --open` built the correct compare URL and launched a real browser tab, exit 0. Branch deleted (local + remote) after, zero residue.
    **Post-publish self-test caught a real gap**: `ticketlens pr --help` never documented `--open` — SKILL.md/README/MCP schema were synced, this one `help.mjs` surface was missed. Fixed same session, republished `ticketlens@0.43.1`. 4162→4163 tests. Both versions pushed/published/installed.

28. ~~**Console page-navigation "black blink" — regressed/incomplete, two confirmed contributing causes.**~~ FIXED 2026-09-11, `ticketlens-api@2097498`. Filed 2026-09-03, pre-launch QA batch 4. User reported this was fixed before and is back. Root-caused, both parts confirmed in source, not guessed:
    (a) `resources/views/app.blade.php`'s `<body>` tag has a **static, non-theme-aware** `class="bg-gray-950 ..."` (near-black) — present unchanged since the file's very first commit (`59f8116`), never keyed off `data-theme` the way `tokens.css`'s `--tl-bg` token is (dark by default, overridden in `:root[data-theme="light"]`). On **any full page load** (typing/pasting a URL, a hard refresh, a link that isn't Inertia-routed — see (b)) the static dark body paints before Vue mounts `.tl-shell` and applies the real theme, producing a visible dark/black flash whenever the active theme is light.
    (b) Separately, **pre-existing** (confirmed via `git blame`, not a new regression): `ce4c28d` ("fix: sidebar/header nav uses Inertia Link instead of raw `<a>` tags", 2026-08-16) only converted the sidebar/header — at least 13 page-level Vue files still have raw `<a href="/console/...">` internal links dated as far back as 2026-06-12 (e.g. `Pages/Console/Dashboard.vue`'s "Upgrade to Pro" link), each of which triggers a full **browser** reload (not an Inertia XHR visit) when clicked, reproducing the identical blink `ce4c28d` was meant to eliminate. This is why the user remembers "it was fixed" (the nav chrome truly was) while still seeing it elsewhere.
    Fix, `ticketlens-api@2097498`:
    - (a) Dropped hardcoded classes. Body now reads `var(--tl-bg)`/`var(--tl-text-primary)` in `app.css`'s `@layer base`.
    - Theme-correct on first paint — `theme-init.js` sets `data-theme` before body parses.
    - (b) Swept 18 raw internal `<a>` links (14 files) to `<Link>`, same pattern as `ce4c28d`.
    - Code review found 1 HIGH: `Dashboard.vue` linked a dead `/console/billing` route.
    - Pre-existing since `92eb75d`; `<Link>` swap made it worse (Inertia error overlay, not a 404).
    - Fixed to match every sibling CTA's `/console/account`.
    - New regression-lock test: `AppViewTest::test_body_background_uses_theme_token` asserts the CSS rule itself.
    - New regression-lock test: `ConsoleInternalLinksUseInertiaTest` scans all of `resources/js`, quote-agnostic.
    - Live-verified via chrome-devtools-mcp: light/dark reload correct, `<Link>` clicks produce zero new document requests.
    - External/mailto/`target=_blank` anchors confirmed untouched. Full Pest suite: 1772 tests, 0 failed.
    Follow-up, same session, `ticketlens-api@b69ff6b`: user reported Settings pages (Profile,
    Connections, Integrations, AI Settings, AI Roles) still felt slow next to instant sidebar nav.
    - Root cause: `TlSettingsTabs.vue`'s shared nav used raw `<a :href="tab.href">`.
    - `tab.href` is a bound variable — the #28 scan test only matched literal `/console` strings, missed it.
    - Same bug in `Admin/Alerts.vue`'s "Digest schedules" link: `<a :href="alertUrl('/digests')">`.
    - Both swapped to `<Link>`. Scan test widened: flags any quoted path literal, or any dynamic href inside `components/`.
    - Live-verified: Profile→Connections→AI Settings→Digests, zero new document requests each click.
    - Code review: 0 CRITICAL/HIGH, 2 MEDIUM (test-regex edge cases, applied the zero-risk one). 1772 tests, 0 failed.

29. ~~**Console Analytics page's scope (AI-token spend only, not general CLI activity) isn't explained in the empty state — minor UX gap.**~~ CLOSED 2026-09-27, `ticketlens-api@518e275`, pushed to main (Console-only change, no CLI). Filed 2026-09-03, pre-launch QA batch 4. Not a bug: `AnalyticsController::render()` deliberately excludes rows with non-null `metadata` (locked by `AnalyticsTest.php`'s own "CLI rows excluded from totalTokens" test) — Analytics tracks BYOK/AI-token-cost events only (`--summarize`/`--consensus`/etc.), not `triage --push`/`fetch` CLI activity. Confirmed live: team-manager (`user_id=5`) has 15 real `UsageLog` rows, all CLI-activity type with `metadata` set, zero AI-token-spend rows — so an empty chart is the **correct** result, but nothing on the page told a user why a very active account still showed "no data." Fixed: `Analytics.vue` gained a `tl-banner--info` scope notice, shown only when `stats.totalCalls === 0`, with separate owner-view wording (no `--summarize` CTA for owners). New lock test `test_pro_tier_user_with_only_cli_rows_has_zero_stats` pins the exact trigger state. Live-verified both directions in a real browser as `team-manager@test.local`: banner shows on 0/0/0, disappears after inserting one AI-usage row, reappears after deleting it. Code review: 0 CRITICAL/HIGH, 2 LOW (accepted, matches existing patterns). 1832→1833 API tests, 0 regressions (3 pre-existing unrelated `SlackOAuthControllerTest` failures, ngrok mismatch).

30. ~~**`ticketlens activate <KEY>` silently posts to the real LemonSqueezy API instead of erroring, when `TICKETLENS_API_URL` is unset/stale — confusing non-JSON failure for owner-issued `TL-` keys.**~~ FIXED 2026-09-16, `ticketlens@0.38.53`. Filed 2026-09-10, found live activating a self-issued Pro license on a second machine. Root cause confirmed in source: `resolveActivateUrl()`/`resolveLicenseUrl()` (`skills/jtb/scripts/lib/license.mjs`) fell back to the hardcoded `https://api.lemonsqueezy.com/v1/licenses/activate` whenever `TICKETLENS_API_URL` was unset. No production API domain exists yet (confirmed: `ticketlens.app` doesn't resolve), so the fix does not hardcode any URL — considered and rejected both a hardcoded prod default and a downloaded-remote-config mechanism (bootstrap paradox, DNS-hijack/MITM risk, solves a URL-rotation problem that doesn't exist yet).
    Fix: `resolveLicenseUrl(action, fallback, key)` now returns `null` (refuses to build any URL) instead of the LemonSqueezy fallback, whenever `TICKETLENS_API_URL` is unset AND the key matches `/^TL-/i` (case-insensitive — code review caught the original case-sensitive regex missing lowercase `tl-`, would have reproduced the exact bug it fixes). `activateLicense()` returns a clear local error before ever calling `fetch`; `revalidateLicense()` returns its existing cached-tier fallback explicitly instead of accidentally relying on a JSON-parse throw. Real (non-TL-, LemonSqueezy-issued) keys are completely unaffected.
    code-reviewer: 0 CRITICAL/HIGH, 1 MEDIUM (case-sensitive regex, fixed + regression-tested), 2 LOW (pre-existing doc mismatch in `help.mjs`, minor test overlap — both non-blocking). security-reviewer: clean, 0 findings (key only regex-tested, never embedded in a URL; HMAC/permissions paths untouched). CLI 3496→3498 tests, 0 regressions.
    Hard-tested live, 5 real scenarios via the actual CLI binary (isolated `HOME`, zero residue): (1) fresh install, real TL- key, no env var → instant clear error, no `license.json` written; (2) real TL- key issued via `LicenseIssuanceService`, real Sail backend, URL set → full success, `tier: pro`, real end-to-end round trip; (3) real non-TL key, URL unset → real LemonSqueezy call, unaffected; (4) URL set to a garbage string → clean caught error, no stack trace; (5) stale TL- install, real `ticketlens license`/`doctor` commands, URL unset → safe cached display, no crash. All test license rows deleted after.

31. ~~**`ticket_link` MCP tool creates Jira links in the wrong direction — 5th independent report, real staging tickets (`PROJ-1`), never bisected until now.**~~ FIXED 2026-09-11, local only. Filed 2026-09-11, split out of #24 (item 24's own subject is the unrelated Stop-hook nagging bug; the link-direction line at #24 was only an aside from the same session, wrong bug bundled with the right one).
    Root-caused via source read, not guessed: `adapter.linkTo()` → `postIssueLink()` (`jira-client.mjs:561`) correctly sends `sourceKey→outwardIssue`, `targetKey→inwardIssue`, matching both the 2026-07-29 design doc (`docs/research/2026-07-29-ticket-management-mcp.md`) and Jira's documented API contract (cross-checked against Atlassian's own filed bug `atlassian-mcp-server#112` for the identical parameter-swap failure class — ticketlens does not have that swap; `jira-adapter.test.mjs:339` locks it). **No code-level direction bug exists.**
    Actual root cause: `getLinkTypes()` (`jira-adapter.mjs:115-118`) strips each link type's `inward`/`outward` phrase pair before returning it, so `runTicketLinkList` (`ticket-command.mjs:582-623`) and the MCP `ticket_link` list response show only a bare type name (e.g. `"Blocks"`). The caller — human or AI agent — has no way to see which literal sentence will result before choosing `ticket`/`target` order, so for any non-symmetric type (Blocks, Clones, Causes) direction is a guess. This explains why 5 independent, correctly-coded sessions all reported the same "inversion."
    Fix shipped 2026-09-11 (`ticketlens@0.38.50`): `getLinkTypes()` returns `{name, inward, outward}` instead of bare strings; `runTicketLinkList` renders the real resulting sentence ("SOURCE `<outward-phrase>` TARGET") before `--confirm` — `callTicketLink`'s MCP list branch inherits it for free, same captured-stdout reuse every other tool uses. GitHub/Linear untouched (single relation type, no phrase ambiguity). Scope: CLI only, no backend/Console/tier impact. code-reviewer: 0 CRITICAL/HIGH, 1 MEDIUM (stale JSDoc, fixed), 1 LOW (missing-`outward` fallback, fixed + locked with a test). CLI 3601→3604 tests, 0 regressions.

    **User-requested live red-team pass, same day, found the fix was PARTIAL — a real CRITICAL bug, not just a discoverability gap.** Tested against a real Jira Cloud instance (profile `corenexus`, ticket pair CNV1-2/CNV1-3, an existing established live-test fixture) via the real `ticket_link` MCP tool, not mocks. `postIssueLink()` (`jira-client.mjs:552`) sends `{outwardIssue: {key: sourceKey}, inwardIssue: {key: targetKey}}` — matches Jira's documented GET-response convention and the (now-corrected) unit tests, but is **empirically backwards for the POST endpoint**: live-verified twice, independently, cross-checked from both linked issues' own real GET responses using Jira's own literal phrase text (`type.outward`/`type.inward`) as ground truth — not interpretation. Executed `link(CNV1-2, CNV1-3, "Blocks", confirm)`: Jira's own phrase on CNV1-2 read "is blocked by CNV1-3" — the opposite of the intended "CNV1-2 blocks CNV1-3". Reproduced again with `link(CNV1-3, CNV1-2, "Duplicate", confirm)`, reversed argument order, same inverted pattern. **This is backlog #31's true, complete root cause — every one of the 5 historical reports was a real, live production-data-affecting bug**, invisible to the unit suite because mocked HTTP calls can only assert what request shape the code sends, never how Jira actually interprets it.
    Fix: swapped `postIssueLink()`'s POST body to `{outwardIssue: {key: targetKey}, inwardIssue: {key: sourceKey}}`. Re-verified live a third time with a fresh type ("Cloners", same pair, post-fix) — Jira's own phrase on both CNV1-2 and CNV1-3 now correctly reads "CNV1-2 clones CNV1-3" both directions. Adversarial check: a bogus type name still safely refuses (`not-found`, valid options listed) without ever POSTing — confirmed live, not just mocked. Both locked tests that encoded the old (wrong) body shape (`jira-client.test.mjs:1142`, `jira-adapter.test.mjs:329`) updated to the empirically-verified shape, with doc comments citing the live evidence so this can't silently regress back to the "textbook" but wrong mapping. The two backwards real links created during testing (Blocks, Duplicate on CNV1-2↔CNV1-3) were deleted via direct Jira REST calls (204 confirmed both); the correct post-fix Cloners link and the pre-existing Relates link were left in place.
    code-reviewer (2nd pass, this fix): APPROVE, 0 CRITICAL/HIGH/MEDIUM, 2 LOW notes (both addressed). Confirmed no other call site builds `outwardIssue`/`inwardIssue`, GitHub/Linear genuinely untouched (separate write mechanisms entirely), both locked tests trace correctly by hand, 715 targeted tests + full 3604-test suite all pass. Shipped as `ticketlens@0.38.51`.

32. ~~**Sail container env goes stale after `.env`/ngrok URL rotation — `sail restart` is not enough.**~~ FIXED 2026-09-11, no commit (infra only). Found same session as #28. `.env`'s `APP_URL` was already the current ngrok URL (`5513-...`), but the Console's `wss://` connection errored on a different, stale subdomain (`18f4-...`). Root-caused: Docker Compose captures env vars at container **creation** time, not read fresh from `.env` on every `sail restart` — same class of gotcha as the `.zshrc`/parent-process issue in [[reference_ticketlens_local_url]]. Confirmed via `sail exec laravel.test printenv`: still showed `18f4-...` even after `sail restart`. Fix: `sail down && sail up -d` (full recreate, not restart), then `npm run build` inside the container so Vite re-bakes the corrected Reverb host into the JS bundle — confirmed live via `window.Echo.connector.pusher.connection.state === 'connected'` in Chrome. Documented in [[reference_ticketlens_local_url]] so the next ngrok rotation doesn't re-lose this.

33. ~~**Pro+ autonomous Recall auto-capture (`recall-auto-capture.mjs`, backlog #24's D1) fails with "Unauthorized"/"not logged in."**~~ Filed 2026-09-17, found during #24's scoping pass. Local `auto-capture.log` (`/var/folders/.../T/ticketlens-recall-nudge-501/auto-capture.log`, machine-wide, shared across ALL project cwds, no per-project attribution field — confirmed by grep, 0 matches for any project/cwd identifier) shows 4 real failures, 2026-09-17 20:28:58 UTC: `skipped: not logged in` (x2), `error: Unauthorized` (x2). **Which project/session triggered these is not confirmed** — the log has no attribution, and the nearest per-cwd `lastautocapture-*` marker timestamps don't cleanly match either the staging project's or solopreneur's hash to the exact second. Spawn gate is `isLicensed('pro') && cliToken` (`recall-nudge-stop.mjs:90`) — a `cliToken` was present locally (spawn fired) but the backend call still rejected it, so the token exists but is stale/invalid, or `POST /v1/recall/auto-capture` has its own separate auth check the spawn gate doesn't mirror.
    **Diagnostics shipped 2026-09-17**, `ticket-lens@9b8e9c5`, local only, not published. Root cause still not confirmed — this fix adds attribution only, no behavior change. `logLine()` now appends the resolved `apiBase()` URL to every outcome; error lines also append `(status=<code>)`. Live-verified against the real backend: a deliberately corrupted token reproduced `error: Unauthorized (status=401) [api=https://5513-...ngrok-free.app]`. Stripping `TICKETLENS_API_URL` from env and re-running did NOT reproduce Unauthorized — it fell back to `http://api.ticketlens.test` and succeeded (`decision=skip`), since that host proxies to the same local Sail DB as the ngrok tunnel. This rules out "env unset → wrong backend" as the sole cause; leading theory is a transient stale/reset CliToken during active local dev on #24's D1 that day, not a real prod-facing bug. Next occurrence will log which backend + status was hit — needed before this can close. Code review: 0 CRITICAL/HIGH/MEDIUM. CLI 3531/3531 tests pass, 5 new (recall-auto-capture.test.mjs).
    **CLOSED 2026-09-18 — test pollution, not a product bug.** Root cause, reproduced live: `recall-nudge-stop.test.mjs` runs the real Stop hook with a temp `HOME` + fake token; the hook spawns detached real `recall-auto-capture.mjs` children that inherit the real ngrok `TICKETLENS_API_URL`, hit the real backend (401) and append to the machine-wide `auto-capture.log`. Running that file alone added exactly 2× `Unauthorized (status=401)` + 2× `not logged in`, the same 2+2 burst as the 2026-09-17 report. The real stored token authenticates 200 on both backends. Also: `recall-auto-capture.test.mjs`'s `afterEach` deleted the REAL log, erasing real diagnostics. Fix (test-only, not shipped — `test/` is outside npm `files`): new `test/helpers/isolate-hook-env.mjs` isolates `TMPDIR` + points `TICKETLENS_API_URL` at a closed loopback port, applied to both files; regression test locks the real log untouched. 3705/3705 tests. Earlier stale-token theory is refuted.

34. ~~**Cooldown race in the six older ticket-write tools (comment/transition/assign/link/update/create).**~~ FIXED 2026-09-24, `ticket-lens@db9c411`, published `ticketlens@0.42.1` (beta), installed. Filed 2026-09-20, found by ROADMAP 56's live break tests.
    - `comment`/`transition`/`assign`/`link`/`update`/`create` adopt `claimAction`/`releaseAction`, same pattern proven in `ticket_worklog` (`861a271`).
    - Code review caught `claimActionFn` itself unguarded; new `safeClaim()`/`safeRelease()` fixed it plus a leaked-claim gap in `comment`'s `attachFiles`.
    - Live-verified against real corenexus Jira Cloud: 3 concurrent 4-way trials, each exactly 1 of 4 succeeding.
    - 4106/4106 tests. ROADMAP 57 (Phase 2; Phase 1 is ROADMAP 64). Memory: `project_roadmap57_phase2_claimaction_2026_09_24.md`.

35. ~~**`ticket_worklog` live check on Jira Server/DC.**~~ VERIFIED 2026-09-18 by the user (reported 2026-09-21). Filed 2026-09-20, closed 2026-09-21.
    - The user logged time on a real Server/DC ticket on Friday 2026-09-18 and it worked.
    - I did not observe it; build, ticket and output were not recorded.
    - Earlier evidence: Jira Cloud live (`corenexus`), a mock TLS server for the v2/PAT path, unit tests.

36. ~~**Console: a menu click on the page you are already viewing re-requests that page.**~~ FIXED 2026-09-21, `ticketlens-api@1d17a27` (pushed to main, not deployed). Filed 2026-09-21, user report.
    - Report: every menu click re-requests the current page; the user wants no request.
    - Cause verified: Inertia 3.0.3 `Link` always calls `router.visit`; no same-URL guard.
    - Nav already uses Inertia `<Link>` (`ConsoleLayout.vue`), so this is an XHR visit, not a full reload.
    - Each visit runs `HandleInertiaRequests::share()`: groups and feature-grant queries, then page queries.
    - Measured locally (team-manager, in-process): 3–5 queries, ~2 ms, 1–10 KB JSON per visit.
    - Not measured: browser render, production latency, real Inertia XHR over HTTP (my curl used a stale version header).
    - Trade-offs of skipping the request, to weigh at scoping:
      - Saves 3–5 queries and a JSON round trip per redundant click.
      - Loses click-to-refresh: queue, alerts and team data stay stale.
      - Same path with a query string (`?page=2`) is a different URL; define "same".
      - Cmd/ctrl-click and middle-click must still open a new tab.
      - Page-local state (filters, drawers) would persist instead of resetting (expected, unverified).
      - Needs feedback (focus, scroll-to-top) so the click does not feel dead.
      - Static-scan Inertia link tests must still pass.
    - Options: A) `onBefore` guard cancels a same-URL visit. B) Partial reload via `only`. C) `prefetch` with the 30 s cache. D) Do nothing.
    - Decision: Option A, `onBefore` guard on sidebar links, header gear and Settings tabs; per-link, not global.
    - Same URL = exact path + query; hash ignored; reordered query counts as different.
    - Accepted: no click-to-refresh; F5 refreshes. Silent skip, no scroll or focus feedback.
    - Out of scope: header dropdown links and the Cmd-K palette. The header gear was added on request.
    - Before fix: same-URL click fired 1 XHR (36 ms, 1082 bytes, local).
    - Verified in Chrome: same-URL 0 requests; cross-page 1; `?probe=1` to bare path requests.
    - Verified: ctrl/meta/shift/alt/middle clicks not intercepted; 375px drawer closes on skipped click.
    - Tests: `ConsoleNavLinksSkipSameUrlTest` (6), `tests/js/sameUrl.test.mjs` (33); full Pest green at 512M.
    - Red-team: 32 seeded click storms with random latency; the last click always won.
    - Found and fixed: a skipped click cancelled an in-flight form PATCH; now only nav visits are cancelled.
    - Found and fixed: a skip inside the swap window (response in, lazy chunk loading) left the user on the wrong page.
    - Fix: track `beforeUpdate`; past that point the click runs as a normal visit, so the last click wins.
    - Visits are matched by `url` object identity, not by URL text; 7 mutants killed by the unit tests.
    - Also verified: trusted click, double-click, Enter key, back/forward, hash, Slow 3G submit.
    - Not exercised live: collapsed-sidebar flyout items (hover will not open under automation); static scan covers them.
    - Accepted: an expired session or new deploy shows only on the next real visit or F5.
    - Docs synced 2026-09-21: README "Recently shipped", ROADMAP 58, Console design spec §7 and §8, `ticketlens-api` README.
    - Publish: none. npm code unchanged; the README bullet reaches npm with the next release.
    - Host `php` memory_limit is 128M; full Pest needs `-d memory_limit=512M`.
    - At 128M the full run crashes or fails `PushControllerTest`; crashed without this change too.
    ROADMAP 58. Memory: `project_console_same_url_nav_backlog36_2026_09_21.md`.

37. ~~**Console: real-time store fed by the websocket.**~~ BUILT 2026-10-01, `ticketlens-api@c962cef`, pushed to main. Filed 2026-09-21, user request.
    - Shipped: `members.changed`, `digest.changed`, `usage.recorded` events; `useLiveReload` on Dashboard, Team, Analytics, Members, Digests.
    - Store keeps `lastEvent`; adds `subscribe()`. 500 ms window coalesces bursts: 15 pushes caused 1 reload.
    - Found and fixed: `triage.pushed` fired before `usage_logs` insert (0 rows seen, now 1).
    - Found and fixed: hung Reverb stalled requests 30 s. `options.timeout` now 2 s; fan-out stops at first failure.
    - Live break tests, 5 scenarios plus extras: all held. Cross-tenant forged subscribe returned 403.
    - Deferred: owner channel, `only:` partial reloads, afterResponse broadcast, Slack OAuth digest changes.
    - Original scope notes:
    - Goal: any data change reaches the open page live: charts, cards, lists, notifications.
    - Today: `group.{id}` channel carries `rule.changed`, `triage.pushed`, `notification.updated` only.
    - Consumers today: toasts, rule banner, layout notifications, `Queue.vue`, `Rules.vue`.
    - Owners never subscribe unless impersonating (`useServerEvents.js:16`).
    - Why: removes the staleness cost of #36 (skipped same-page clicks).
    - Open: which events per page, payload versus refetch, owner channel design.
    ROADMAP 59.

38. ~~**Recall Stop-hook nag fired again, 8th report (after #14, #15, #17, #24).**~~ FIXED 2026-09-21/22, `ticket-lens@4359de3`, published `ticketlens@0.39.5` (beta), installed. Filed 2026-09-21, user report.
    - Report: the user says this has recurred for a very long time despite repeated fixes.
    - Seen 2026-09-21: nag fired while the assistant awaited plan approval, before any code.
    - Message was the generic branch: "touched ticket work but nothing was ever captured".
    - The assistant then saved two notes itself, so the nag did prompt real captures.
    - Trigger (verified in code): `sawFetch` and `sawMutatingAction`, no note added, once per session.
    - `sawMutatingAction` counted any `Edit` or `Write` tool call, not only ticket writes (`isCodeEdit`, `recall-nudge-lib.mjs`).
    - Confirmed by replaying the real transcript: memory-file writes set it.
    - Also confirmed: that nag was the first Stop, zero earlier. Plan turn, before code.
    - Accepted overlap by design: nag plus Pro+ background auto-capture can double-fire (`recall-nudge-stop.mjs:52-57`).
    - Prior fixes: #14 rollover, #15 incidental key text, #20 strictness, #24 trigger and sliding markers.
    - Also seen: 18 Stop hooks ran at that turn-end; this is one of them.
    - Replayed 3 real nags (09-17 twice, 09-21): each armed only by assistant `Write`/`Edit`.
    - Sources: memory files and `tmp_*` Jira comment drafts. Zero ticket writes, zero source edits.
    - Root cause: `isCodeEdit`, the same gap as #24b. It also caused #24's 7th-report nag.
    - Fix: `sawMutatingAction` counts ticket writes only: comment, transition, assign, update; CLI and MCP.
    - Path filtering rejected: drafts live inside the repo, so no path rule separates them from source.
    - Real hook replay of all 3 incidents: exit 2 before, exit 0 after, no stderr.
    - Accepted tradeoff: fetch plus code edits, no ticket write, no longer nags. Pro+ auto-capture remains.
    - Accepted LOW: code-only work no longer renews the sliding markers (`recall-nudge-stop.mjs:117-119`).
    - Left open by decision: whether any Stop-time nag should exist. Revisit if it recurs.
    - Unverified risk: an early `transition` or `assign` at ticket start could arm a first-Stop nag.
    - CLI 3755→3763 tests, 0 failures. Two Edit/Write lib tests deliberately inverted.
    - **Hard-tested on the installed 0.39.4 build (75 scenarios)** — found and fixed 3 real bugs, published as `ticketlens@0.39.5`: a bare `null` JSONL line crashed `scanTranscript`/`buildCaptureExcerpt` (exit 1); a `null` element inside a `content` array crashed the same two functions one level deeper (caught by code review, not the original hard test); a leading UTF-8 BOM broke the first transcript line, silently losing `sawFetch`; `statePath(sessionId)` let a `../`-bearing session_id collide with an unrelated sibling filename inside `os.tmpdir()`. All fixed with regression locks. code-reviewer: 0 CRITICAL, 1 HIGH (block-null, fixed same pass), 2 LOW accepted (sanitize-regex collision risk on a UUID-shaped input, documented; BOM test gap, closed). CLI 3763→3773 tests. Not fixed: #39 (regex matches text, not execution) and a same-cwd parallel-Stop double-nag — both filed separately.
    ROADMAP 60. Memory: `project_recall_stop_nag_backlog38_2026_09_21.md`.

39. ~~**Stop-hook signal regexes match text, not execution.**~~ FIXED 2026-09-23, `ticket-lens@1db672f`, published `ticketlens@0.39.6` (beta), installed. Filed 2026-09-21, found by #38's adversarial pass.
    - `FETCH_RE`/`MUTATING_ACTION_RE`/`NOTE_ADD_RE` now anchor to a real shell statement, not a substring match anywhere.
    - New `stripHeredocs`/`splitShellStatements`/`stripLeadingNoise`/`isRealInvocation` pipeline; 2 review passes caught 4 heredoc-stripper bugs, fixed.
    - Real evidence: `git commit -m "...ticketlens comment KEY..."` wrongly exited 2 pre-fix, exits 0 post-fix.
    - 43 new tests, 3816/3816 CLI suite. ROADMAP 62. Memory: `project_stophook_regex_anchor_race_fix_backlog39_40_2026_09_23.md`.

40. ~~**Parallel Stop hooks for the same session_id can both block.**~~ FIXED 2026-09-23, `ticket-lens@1db672f`, published `ticketlens@0.39.6` (beta), installed. Filed 2026-09-22, found by #38's hard-test pass.
    - `readState`/`writeState` was a non-atomic read-modify-write; new `claimStopNag()` uses `wx`-flag atomic file creation as the sole correctness gate.
    - Hard-tested via true concurrent subprocess spawns: pre-fix 1-4 of 8 blocked across 5 trials; post-fix 1 of 20 blocked, 5/5 reruns zero flakiness.
    - ROADMAP 63. Memory: `project_stophook_regex_anchor_race_fix_backlog39_40_2026_09_23.md`.

41. ~~**`ticket_assign` cross-assign is Jira Cloud only, refuses on Server/DC.**~~ FIXED 2026-09-25, `ticket-lens@7d4e636`, local only. Filed 2026-09-24, user report on the staging instance.
    - Repro: `ticket_assign` on a staging ticket (Jira Server/DC) toward another developer.
    - By design: ROADMAP 61 scoped Cloud-only deliberately, shipped 2026-09-23. Not a regression.
    - Fix: `assignToUser` resolves accountId/name by apiVersion, mirrors `assignToSelf`'s pattern.
    - Real bug found live: The staging Jira ignores `query`, only filters on legacy `username` param.
    - Fix: `fetchAssignableUsers` now sends both params on v2 — live-verified, narrowed 10→1 match.
    - Live-verified end-to-end on a staging ticket: search, single-match, real assign to another developer.
    - Independent verification: fresh REST read confirmed assignee = the target developer after the write.
    - Doc surfaces synced same pass: README, SKILL.md (0.46.0→0.47.0), CLI --help, MCP schema.
    - code-reviewer: 0 CRITICAL/HIGH, 1 MEDIUM (missed `printAssignHelp` doc surface, fixed same pass).
    - 3944/3944 tests, 0 regressions beyond 5 deliberately-changed tests (Cloud-only refusal removed).
    ROADMAP 65.

42. ~~**`review`/`compliance` branch diff uses 2-dot, not merge-base (3-dot) — false changed-files list.**~~ CLOSED 2026-09-25, `ticket-lens@eb1c9cc`, local only.
    - Filed 2026-09-25, found live testing the gateway repo (PR #155).
    - Refuted the filed "Impact" claim: `compliance` does NOT reuse `review`'s diff — it uses `commit-linker.mjs`'s own merge-base diff, already correct, untouched.
    - Real bug scoped to `review`'s own `git diff` call (`fetch-ticket.mjs`) + `branch-scanner.mjs` (`triage`'s push snapshot) — both 2-dot, fixed to 3-dot.
    - `git log` deliberately left 2-dot in both files — 3-dot there would wrongly include main-only commits (verified live: 7 vs. 1 correct commit).
    - Live-verified against real PR #155: `review` now matches `gh pr diff --name-only` exactly (5 files, was 17/13 depending on branch state).
    - code-reviewer: 0 CRITICAL/HIGH/MEDIUM, 1 LOW (stale comment, fixed same pass). 3944→3950 tests, 0 regressions.

43. ~~**`compliance`/`review` AC parser rejects Jira `h2. Requirements` format — reports "no ACs found" on real ticket.**~~ CLOSED 2026-09-25, `ticket-lens@eb1c9cc`, local only.
    - Filed 2026-09-25, found live on PROJ-2898.
    - Fix: broadened AC-header match to "Requirements"/"How to test", not just literal "Acceptance Criteria".
    - Found via TDD, not in original filing: Jira's `#` numbered-list marker collided with markdown `#`-heading detection, closing "How to test" on its own first line. Narrowed heading-exit to wiki `h1.-h6.` only.
    - Known limitation, deliberately not fixed: a nested `h3.` subheading inside `h2. Requirements` still exits the section early — filed as follow-up, documented in a passing test.
    - Live-verified on real PROJ-2898: "no ACs found" gone, real requirements extracted, 92% coverage computed against the (also-fixed) #42 diff.
    - code-reviewer: 0 CRITICAL/HIGH/MEDIUM. 6 new RED→GREEN tests, 0 regressions.

45. ~~**`scanCurrentBranch` (`branch-scanner.mjs`) misreports "not a git repo" when run from a subdirectory.**~~ FIXED 2026-09-27, `ticket-lens@26ab38b`, pushed, in published `ticketlens@0.43.6` (beta). Filed 2026-09-26, found by code review during backlog #27 (`pr --open`).
    - Root cause confirmed as filed: `fsCheck(join(cwd, '.git'))` only matches at the exact `cwd`, never via git's own upward search.
    - Fix: dropped the fs-check gate entirely (and its `existsSync`/`join` imports) — `git rev-parse --abbrev-ref HEAD` already fails outside a repo and, unlike a cwd-relative fs check, searches upward the same way real git does. No new git command needed.
    - The "does not call execFn when .git is absent" test noted at filing time was the bug's own invariant, not a real constraint — replaced with an execFn-failure test plus a new subdirectory regression test.
    - Live-verified via `git stash`/`git stash pop` A-B compare, real (unmocked) git calls, from a real subdirectory: pre-fix `scanCurrentBranch()` → `null`; post-fix → real branch data. Same A-B done through the real caller, `pr-opener.mjs`'s `openPr()`: pre-fix wrongly returned `reason: 'no-branch'`; post-fix correctly reached `reason: 'head-equals-base'`.
    - 5-axis adversarial pass, all real (not mocked): real entry point (direct + via `openPr`), one-layer-up caller, detached-HEAD-from-subdirectory input variant, repeated/ordering calls, and a true non-repo directory 5 levels deep — confirmed no false positive introduced (still `null` outside a repo).
    - Shared caller `triage --push` (`fetch-my-tickets.mjs`) verified via its own passing test suite (74/74 with `pr-opener.test.mjs`) — same `scanCurrentBranch` code path, no separate live push needed.
    - CLI 3993→3994 tests (net: -2 renamed fsCheck-invariant tests, +3 new), 0 regressions on any other baseline test.
    - Step 7.5 (JTB Skill Sync Gate): N/A — no CLI flag, MCP tool, or SKILL.md surface changed.
    - Fix direction: fall back to a git-command check (e.g. `rev-parse --is-inside-work-tree`) only when the fast fs-check misses, not replace it.

46. ~~**`UsageLog` model docblock says metadata-null rows are tokens *consumed*; `Analytics.vue` labels them "Tokens Saved"/"Estimated Savings" — semantic mismatch.**~~ CLOSED 2026-09-27, `ticketlens-api@346e3e0`, pushed to main. Filed 2026-09-27, found during backlog #29 fix. Root-caused as bigger than a label: no production code had ever written a metadata-null row — `AiService`, `SummarizeController`, `RecallAutoCaptureController`, `AiProviderRoleController` all discarded provider token usage. Fixed both: instrumented real token capture (Anthropic `input_tokens+output_tokens`, OpenAI-compat `usage.total_tokens`) for the three real, reachable AI consumers (`--summarize --cloud`, Recall auto-capture, AI-provider-role generation) via new `AiService::generateTextWithUsage()`/`summarizeWithUsage()` + a single-writer `UsageLog::recordAiAction()`; relabeled `Analytics.vue` throughout ("Consumed"/"Cost"), rewrote both chart footnotes (previously described unrelated CLI brief-cache behavior), and fixed the #29 banner's dead `--consensus`/`compliance` mentions. `/v1/compliance` confirmed dead (no CLI path reaches it) — not instrumented, filed as #47. CLI never sends `ticketKey` to `/v1/summarize` — filed as #48. Route-level integration test (no mocks) proves fallback-to-second-provider records exactly one row. Live-verified against real Groq API (`/v1/summarize` + `/v1/recall/auto-capture`, real key, real tokens, both test rows/tokens cleaned up after) — confirmed Groq's real response shape matches the assumed `usage.total_tokens` field. Code review + security review: 0 CRITICAL/HIGH each (3 LOW notes, all optional/pre-existing, not fixed). API 1833→1846 tests, 0 regressions (3 pre-existing unrelated `SlackOAuthControllerTest` failures, ngrok mismatch).

47. ~~**`Api\ComplianceController` (`/v1/compliance`) is dead code — no CLI path reaches it; `compliance_check` UsageLog rows and the Free-tier 3/month quota never populate.**~~ CLOSED 2026-09-28, `ticketlens-api@3748725`, pushed to main. Filed 2026-09-27, found while scoping #46. Investigation found it worse than cosmetic: Console's Team compliance analytics page + Free-tier quota display both read `UsageLog` rows this endpoint never wrote. Considered wiring the CLI to call it, but SKILL.md already documents `--compliance` as never networking (`--consensus` is the one explicit cloud exception) and the real Compliance Analytics dashboard (`/console/admin/compliance-analytics`) is already fed by the local ledger via `triage --push` — unrelated to this dead endpoint. Decision (user-approved): remove rather than wire up. Deleted `Api\ComplianceController`, `Console\ComplianceController`, `ComplianceRequest`, the `/console/compliance` Vue page, both routes, and their test files. Kept the shared `throttle:compliance` rate limiter (still used by `/v1/consensus`) and `Permission::Compliance`'s bitmask value (locked by `PermissionBitmaskLockTest`, part of `team()`/`enterprise()`) untouched. Code review (0 CRITICAL/HIGH) caught two follow-on gaps, both fixed same pass: a stale `/console/compliance` line in README.md, and the Owner grant dropdown (`ClientController::show`) still offering the now no-op "Compliance" feature toggle — excluded it alongside the existing `team_manage_members`/`team_manage_seats` exclusions. New `ComplianceRemovalTest` (both routes 404, `/v1/consensus` still resolves) + extended `ClientControllerTest`. API 1839→1840 tests, 0 regressions (full suite needs `-d memory_limit=512M`, matches known host default gap). `digest_send`/Console Digests-always-empty (noted during #46's filing) not addressed — separate, unscoped issue.

48. ~~**CLI's `/v1/summarize` `--cloud` call never sends `ticketKey`**~~ CLOSED 2026-09-28, `ticket-lens@e9d706b`, pushed, in published `ticketlens@0.43.6` (beta). Filed 2026-09-27, found while scoping #46. Fix: `summarizer.mjs`'s `cloud()`/`summarize()` now accept an optional `ticketKey`, included in the POST body (camelCase, matching `SummarizeRequest`'s existing validated field — not snake_case like `/v1/recall/auto-capture`'s `ticket_key`). `fetch-ticket.mjs`'s `--summarize` and `--handoff` call sites both now pass the fetched ticket's key through. Backend side (`SummarizeController`) already read and recorded it — untouched, already correct. Code review: 0 CRITICAL/HIGH (informational note: `SummarizeRequest`'s `ticketKey` validation is looser than `ComplianceRequest`'s regex — pre-existing, low-severity, not blocking since it only flows into a log row). CLI 3994→3998 tests, 0 regressions. Not published to npm this pass — no `ticketlens` version bump, user only approved the local fix.

44. ~~**Recall Stop-hook nag fired again (9th + 10th reports, after #14/#15/#17/#24/#38).**~~ CLOSED 2026-09-25, `ticket-lens@cded1d2`, pushed; published in `ticketlens@0.43.6` (beta), verified 2026-09-30 (status was stale).

50. ~~**`ticket_transition` from Closed/Resolved to Open/In Progress seems not to work.**~~ CLOSED 2026-09-30, not doable — no code change.
    - Jira's transitions endpoint lists only workflow-allowed moves for the current status; no reopen transition means nothing to call.
    - CLI passes Jira's own list through, no status blocking (`jira-adapter.mjs` `transition()`). Fix belongs in the Jira workflow config.

49. ~~**Attachment count cap should be tier-gated, not flat.**~~ CLOSED 2026-09-29, `ticket-lens@40d6813`+`ticketlens-api@4782e37`. Free 10, Pro/Team/Enterprise 50 files per call; byte caps unchanged. Applies to uploads, `fetch` downloads (visible notice on excess) and Recall push (server-side, from user tier). `LICENSE_TIERS` gained `enterprise: 3` (Enterprise previously ranked as Free). Review caught cap ignoring the command's own `configDir` (MEDIUM, fixed). `jtb-skill-version` 0.49.0.
    - Occurrence 1: real mutating ticket work (create/link/comment via TL tools), no `note add` before Stop. Hook fired, agent added 2 notes after.
    - Occurrence 2: separate session, comment posted + worklog + Recall search done, still no `note add` before Stop. Hook fired, agent added 1 note after.
    - Confirmed: matches the 2026-09-17 scoping conclusion — nag-before-comply is the DESIGNED flow, not a bug.
    - Real gap found instead: async auto-capture (Pro+/Team) success never marked the shared `lastCaptureAt` marker — a later sync Stop couldn't see a background capture had already happened.
    - Fix: `recall-auto-capture.mjs` now calls `writeLastCaptureAt(cwd, ...)` on a real captured outcome; `cwd` threaded explicitly through spawn argv (not left to the child's own `process.cwd()`, which resolves symlinks and could hash to a different marker file — caught by code review, fixed same session).
    - Product decision (user-approved, not a detection fix): entitled accounts (`isLicensed('pro') && cliToken`) now get exit 0 (silent — Claude Code only surfaces Stop-hook stderr on exit 2) instead of the hard block, trusting the async job as the real safety net. Free tier is completely unchanged — still hard-blocks, its only enforcement.
    - Hard-tested for real: real signed team-tier license (no test bypass) round-tripped the actual backend, correctly judged `skip` on fake data, zero vault pollution; corrupted `cli-token.json` fails safe to exit 2, no crash; 8 concurrent Stop hooks for an entitled account all exit 0, none crash; session-rollover (compaction) correctly stays silent via existing `hasRecentNag`; real end-to-end run through a symlinked cwd (mock backend) proves the marker lands under the raw argv path, not the OS-resolved one.
    - 2 code-review rounds: round 1 caught the symlink/argv HIGH (fixed) and a comment-accuracy MEDIUM (fixed); round 2 confirmed the HIGH closed and found a MEDIUM test gap (the CLI-entry argv boundary itself was untested) — closed with a real subprocess + mock-backend end-to-end test. Building that test surfaced and fixed a real `spawnSync`-vs-in-process-server deadlock (30s hang → 112ms, stable across 3 reruns).
    - Tests: CLI 3950→3965, 0 fail, every baseline-passing test still passing (Gate B).

---
**Status 2026-08-18**: #1, #1b, #1c, #1d, #1e, #2, #2b, #3, #4, #5, #6, #8, #8b, #9, #10, #11, #12, #13, #14, #15, #16, #17, #18, #19, #22 shipped/closed. #4 (ROADMAP 49b) fully complete 2026-08-14, 11 of 11 tools ported, MCP surface at 22 tools. #13 fully closed 2026-08-16 (PHP side shipped). #14 fully closed 2026-08-16 — necessity question resolved 2026-08-14 (keep hook + SKILL), bracket-literal scanner gap fixed 2026-08-16. #6 + #16 (Recall note attachments, CLI + MCP) fully CLOSED 2026-08-17 — shipped, pushed, published, self-tested. #17 fully CLOSED 2026-08-17. #18 fully CLOSED 2026-08-18 — non-blocking word-count warning shipped, pushed, published, installed, self-tested. #19 fully CLOSED 2026-08-17/18 — full attachment sync + Console preview shipped, one real security bug (extension-based scan bypass) found via live red-team and fixed same session. #22 fully CLOSED 2026-08-18 — recurring CI failure root-caused (stale audits + a hardcoded-date time bomb) and fixed durably. #20 fully CLOSED 2026-08-18 — Console-manageable strictness shipped, red-teamed (30-item pass, all attacks defended), pushed, published, installed, self-tested. #21 FULLY CLOSED 2026-08-18 (`note patch` attachment support, bundled a real attachment-drop bug fix, 15-attack red-team pass all defended) — pushed, published `ticketlens@0.38.47` (beta), installed, self-tested (real CLI + real MCP server, both paths). Remaining: scope #7.

51. ~~**Console: warn before the session expires, offer "stay" or "log out", redirect on timeout.**~~ DONE 2026-10-01, `ticketlens-api@4a49299`, ROADMAP 69 (this entry was stale until 2026-10-30). Filed 2026-10-01, user request.
    - Today: an expired session fails silently. `/broadcasting/auth` returns 403 and live updates stop.
    - Today: the next click or reload lands on login with no warning.
    - Wanted: a modal shortly before expiry, "Are you still awake?" or "Did you go get some coffee?".
    - Wanted: a countdown with two buttons, Keep session open and Log out.
    - Wanted: countdown reaches zero, redirect to the login page.
    - Source of truth: `SESSION_LIFETIME`, default 120 min in `config/session.php:35`.
    - Open: how the client learns the expiry. Last-activity timer or server-sent deadline.
    - Open: "Keep open" must call a real endpoint to extend the session, not just hide the modal.
    - Open: multiple tabs must share one countdown. Activity in any tab resets it.
    - Open: also catch 401, 403 and 419 from Inertia and Echo, and redirect cleanly.
    ROADMAP 69.
    Escape follow-up CLOSED 2026-10-30, ROADMAP 73: drawer and idle warning joined the shared Escape stack (`useEscapeClose`).

## Filed 2026-11-02 — feature proposals (not started, tiers are proposals)

Origin: user asked for high-value Jira, Linear and Git features, then Console services. Memory: `project_backlog53_58_new_features_2026_11_02.md`, inventory in `reference_feature_coverage_2026_11_02.md`.
User directive: every CLI feature below also ships as an MCP tool. MCP surface goes 24 to 27 tools.
On ship, sync `help.mjs` (3 places), SKILL.md, README, MCP help, `jtb-skill-version`.

53. ~~**`ticketlens why <file[:lines]>`: show the ticket behind code.**~~ Filed 2026-11-02, ROADMAP 74.
    - Gap: `commit-linker.mjs` maps ticket to commits; nothing maps code to ticket.
    - Flow: git blame, commit SHAs, ticket keys, briefs plus Recall notes.
    - Output: one token-budgeted brief answering why this code exists.
    - MCP: ships as a `why` tool; agents check intent before editing legacy code.
    - Works for Jira, Linear and GitHub keys found in commits, branches, squash titles.
    - DONE 2026-12-22, ticket-lens@56db7f6, merged in PR 8, not yet published.
    - Pro tier; no JSON in v1.
    - Caps: 10 commits, 3 tickets; keyless commits show `no ticket key`.
    - Proposed tier: Pro.

54. **`ticketlens release <from>..<to>`: changelog and release readiness from git.** Filed 2026-11-02, ROADMAP 75.
    - Gap: no release or changelog command; `standup` reads git log by ticket only.
    - Output: changelog grouped by ticket type, as markdown or JSON.
    - Readiness flags: commits with no ticket key; tickets in range not Done.
    - Reuses `standup-assembler.mjs` git parsing and adapter ticket fetches.
    - MCP: ships as a read-only `release` tool.
    - Open: Jira fixVersion and Linear cycle filters in v1 or later.
    - Proposed tier: Pro; Team adds shared export.

55. **`ticketlens reconcile [--apply]`: fix ticket status that disagrees with git.** Filed 2026-11-02, ROADMAP 76.
    - Gap: stale detection reads the tracker changelog only, never git activity.
    - Detects: In Progress with no commits for N days.
    - Detects: PR merged but ticket still open; commits on a To Do ticket.
    - `--apply` reuses each adapter's `transition()` behind the existing confirm gate.
    - MCP: ships as a `reconcile` tool; apply mode requires `confirm: true`.
    - Apply mode must reuse the atomic cooldown claim from backlog #34.
    - Open: N-day default, and per-profile status-name mapping.
    - Proposed tier: Pro, since transitions are already Pro.

56. **Console: team audit trail for managers.** Filed 2026-11-02, ROADMAP 77.
    - Gap: `AuditService` logs Members, Recall, Webhook and API-key actions; only Owner can view.
    - Wanted: `/console/admin/audit` with actor, action and date filters.
    - Wanted: CSV export as SOC 2 evidence.
    - Must scope to the manager's own group; IDOR-test both directions.
    - Verified 2026-11-04: dev database holds 164 `recall.deleted` and many member events.
    - Reuse `Owner/Audit/Index.vue` columns: Time, Actor, Action, Target, IP.
    - Allowlist team events only; hide impersonation, tier, license and grant events.
    - Open: log missing events (rules, templates, AI pool changes).
    - Revised 2026-11-04 after Console sweep: confirmed high value, small effort.
    - Proposed tier: Team.

57. ~~**Console: webhook failure reason and test event.**~~ DONE 2026-12-22, `ticketlens-api@44fd724`, merged in PR 2. Filed 2026-11-02, ROADMAP 78.
    - Card shows last failure code; Send test event button.
    - Gap: `webhook_endpoints` keeps only `failure_count` and `last_delivered_at`.
    - Endpoints auto-disable after 10 failures with no visible reason.
    - Already shipped: card shows last delivered, failed count, Active/Disabled, Re-enable (`ApiWebhooksCard.vue`).
    - Already shipped: API keys table shows Last used.
    - Wanted: store the last failure reason (status code or error class) and show it.
    - Wanted: a "Send test event" button.
    - ~~Dropped: per-delivery history with latency and response; low traffic, one event type.~~
    - ~~Dropped: replay and per-key call counts; Last used already covers keys.~~
    - Keep metadata only, matching the webhook payload privacy rule.
    - Proposed tier: Pro and Team, same as API keys. Low priority.

58. **Console: team AI usage visibility, caps later.** Filed 2026-11-02, ROADMAP 79. Re-scoped 2026-11-04.
    - Gap: consensus, the only pool-key consumer, writes no `usage_logs` row.
    - Gap: Analytics is per-user (`AnalyticsController` filters `user_id`); managers see no team usage.
    - Fact: auto-capture uses each user's own BYOK keys (`UserAiProvider`).
    - Fact: dev database holds 149 auto-capture rows of 164; zero consensus rows.
    - Risk: consensus fans one request across N pool providers, multiplying cost.
    - Phase 1: log consensus calls to `usage_logs`, per member and provider.
    - Phase 2: team usage view for managers in Analytics.
    - Phase 3, after consensus adoption: monthly caps, Slack alert at 80%, hard stop.
    - Open: hard stop blocks the call or falls back to another provider.
    - Open: caps apply to pool keys only; BYOK is the user's own cost.
    - Proposed tier: Team. Low priority until consensus is used.

59. ~~**MCP: show link direction and type on every linked ticket.**~~ DONE 2026-11-06, `ticket-lens@e77e58f`, published `ticketlens@0.43.10` (beta), ROADMAP 80.
    - Origin: user checked a ticket's links by hand through the Jira REST API.
    - Manual check: `GET /rest/api/2/issue/KEY?fields=issuelinks`, read `type.name`, `type.inward`, `type.outward`.
    - Rule: `outwardIssue` present means this ticket does the outward verb: PROJ-1 approves PROJ-2.
    - Problem: `fetch` hides which side of a link the ticket is on.
    - Data exists: `jira-client.mjs:90` already keeps `direction`, `linkType`, `linkPhrase` per link.
    - Lost: `brief-assembler.mjs:42` renders linked tickets with key, type, status; no relation.
    - Lost: `pr-assembler.mjs:28` prints the generic `linkType`, not the directional phrase.
    - Only `duplicates` shows `linkPhrase` today (`ticket-command.mjs:731`).
    - Wanted: one relation line per link in `fetch`, e.g. `PROJ-1 approves PROJ-2`.
    - Wanted: structured `type`, `phrase`, `direction` fields in the MCP JSON for agents.
    - Wanted: `ticket_link` result echoes the sentence Jira stores, read back after posting.
    - Related: #31 fixed the POST direction; this exposes direction on read.
    - Linear and GitHub adapters return empty `linkedIssues`; map relations or document the limit.
    - Open: new read-only `ticket_links` tool, or extend `fetch` output only.
    - Must verify live on Jira Server and Cloud, per the #31 lesson.
    - Proposed tier: Free for reads; the `ticket_link` echo stays Pro.
    - Tests and docs use placeholder keys like PROJ-1, never real hostnames or tickets.
    - Built: `Relation: PARENT phrase CHILD` per linked ticket in `fetch`; `pr` and `ticket_link` use the same sentence.
    - Live-verified on Jira Cloud over CLI and MCP; markdown only, MCP `fetch` returns text.

60. ~~**Show ticket labels in the `fetch` brief and MCP output.**~~ DONE 2026-11-06, `ticket-lens@e77e58f`, published `ticketlens@0.43.10` (beta), ROADMAP 81.
    - Origin: user asked if labels can be read from a ticket in a harness session.
    - Answer today: labels are parsed but never shown by `fetch` (`brief-assembler.mjs:14`).
    - Parsed in all three adapters: `jira-client.mjs:81`, Linear and GitHub adapters.
    - Used only by `triage --label` (JQL), attention rules, and `update --add-labels`.
    - Use case: label `patch` tells the harness to draft an ops-project ticket requesting patch authorization.
    - Drafting already exists: `ticket_create` plus `ticket_link`; only the label signal is missing.
    - Wanted: `**Labels:**` in the brief header for Jira, Linear and GitHub.
    - Wanted: structured `labels` array in the MCP `fetch` JSON for agents.
    - Risk to verify live: Jira triage search omits `labels` (`DEFAULT_SEARCH_FIELDS`, `jira-client.mjs:381`).
    - If confirmed, label attention rules never match Jira triage results; fix in same pass.
    - Open: per-profile label hints, e.g. `patch` adds a drafting instruction to the brief.
    - Open: whether to also show components and fix versions; components are already parsed.
    - Proposed tier: Free; display only.
    - Tests and docs use placeholder keys and labels, never real ones.
    - On ship, sync `help.mjs`, SKILL.md, README, MCP help, `jtb-skill-version`.
    - Built: `Labels:` in the `fetch` header, plain and styled.
    - Found and fixed: Jira triage search dropped `labels`, so label rules never matched.
    - `triage --push` now sends Jira labels, capped at 50 of 100 characters (Console API limit).

61. **Console: team adoption view for managers.** Filed 2026-11-05, ROADMAP 82.
    - Origin: Console sweep 2026-11-04 found stale or empty manager dashboards.
    - Evidence: Team Health "Updated 102d ago"; Response Stats "No data yet"; Last Push "126d ago".
    - Cause: team views fill only when every member runs `triage --push`.
    - Gap: Owner Client Health lists at-risk accounts (14+ days idle); managers have no equivalent.
    - Wanted: flag members idle 14 days, without a CLI token, or with an unsynced profile.
    - Wanted: one-click setup nudge (resend invite, Slack message) per flagged member.
    - Wanted: seats used versus seats active, on the Seats page.
    - Reuse the Client Health at-risk query, scoped to the manager's group.
    - Why it matters: managers pay per seat; idle seats look like wasted money.
    - Open: nudge channel (email, Slack, both) and cooldown.
    - Proposed tier: Team.

62. ~~**Security: escape ticket description and comment bodies in briefs.**~~ DONE 2026-11-11, `ticket-lens@bc3564b`, pushed, shipped in `ticketlens@0.43.12` (beta). Filed 2026-11-09, ROADMAP 83.
    - Done: `blockText`, `singleLine`, `dateOnly` in `ticket-brief-fields.mjs`, used by all three assemblers and the duplicates output.
    - Also done: control characters stripped from bodies; ticket key cleaned in the brief headers.
    - Live check through CLI and MCP on a mock Jira: 13 forged lines before, 0 after.
    - Decided: render time now; #63 later cleans at the normalize boundary.
    - Follow-ups: #67, #68, #69.
    - Origin: security review of #59/#60 on 2026-11-06 found it; it predates them.
    - Proven 2026-11-09: a body with `## Recall` makes `assembleBrief` emit a real `## Recall` line.
    - Same for `## Attachments`; comment bodies and linked tickets' bodies are affected too.
    - Cause: `brief-assembler.mjs` and `styled-assembler.mjs` use `stripCr` only, no `escapeLeadingHeading`.
    - Prior fix covered only gap fields and attachment filenames.
    - Also raw: `linkPhrase` in `duplicates` output and the `pr` fallback `issue.linkType`.
    - Wanted: escape every external field in all three assemblers, one forged-section test per field.
    - Open: fix at render time now, or after #63.
    - Severity: HIGH. Proposed tier: Free (reads).

63. ~~**Clean untrusted ticket text once, at the normalize boundary.**~~ DONE 2026-12-01.
    - Commit `ticket-lens@71cda09`: on `origin/main`. Filed 2026-11-09, ROADMAP 84.
    - Done: one-line fields cleaned at normalize for Jira, GitHub and Linear, and on cache read.
    - Done: new `ticket-clean.mjs` holds the field list; bodies, keys and account ids stay as sent.
    - Also done: `singleLine` is idempotent; rule matching compares both sides on one line.
    - Also done: filename helper maps empty and dot-only names to `_`.
    - Decided 2026-12-01: renderers keep their own cleaning.
    - Follow-ups #67 to #69 stay open. Details kept local.
    - Tests: `ticket-clean.test.mjs` plus lock tests; full suite 4916, 0 fail.
    - Origin: altitude review of #59/#60; render-time cleaning is easy to forget per field.
    - Today: `normalizeTicket` and the GitHub and Linear adapters pass labels, phrases, summaries through raw.
    - Wanted: clean one-line fields once there, with `singleLine` from `ticket-brief-fields.mjs`.
    - Then renderers keep only formatting; `escapeLeadingHeading` stays for multi-line bodies.
    - Risk: `jira-client.mjs` has 13 direct callers; run a 2-hop impact map.
    - Relates to #62; could replace its per-field fixes for one-line fields.
    - Proposed tier: Free.

64. ~~**One formatter for server error text.**~~ DONE 2026-12-02.
    - Commit `ticket-lens@c18c8e2`, shipped in `ticketlens@0.43.17` (beta). Filed 2026-11-09, ROADMAP 85.
    - Done: new `errorText` in `ticket-command.mjs`; one line, no control characters, 200 cap.
    - Done: used at 11 call sites in that file.
    - Changed: link read-back reason cap grows from 120 to 200 characters.
    - Tests: `ticket-command-error-text.test.mjs`, one per print site; full suite 4968, 0 fail.
    - Origin: code review of #59/#60.
    - Today: `echoStoredLink` cleans `err.message` with `singleLine`; other writes print it raw.
    - Raw sites: the other `err.message` writes in `ticket-command.mjs`.
    - Wanted: one helper (one line, no control characters, length cap) used at every site.
    - Why: server error text is remote input printed to a terminal.
    - Proposed tier: Free.

65. ~~**`ticket_link` read-back should fetch only `issuelinks`.**~~ DONE 2026-12-02.
    - Commit `ticket-lens@6695aed`, shipped in `ticketlens@0.43.17` (beta). Filed 2026-11-09, ROADMAP 86.
    - Done: `fetchTicket` takes optional `fields`; `getStoredLink` sends `fields=issuelinks` at depth 0.
    - Done: read-back timeout is 5000 ms; a caller's `timeoutMs` still wins.
    - Changed: a read slower than 5 s now prints `Could not read the link back`.
    - Done: lock test for `normalizeTicket` with only `issuelinks`.
    - Checked on a mock Jira: request shape, slow read, hung read.
    - Tests: `jira-client.test.mjs`, `jira-adapter.test.mjs`; full suite 4968, 0 fail.
    - Origin: efficiency review of #59.
    - Today: `getStoredLink` uses `fetchTicket` depth 0, downloading description, comments and attachments.
    - It inherits the 10 s default timeout; a slow read delays the reply.
    - Wanted: a `fields=issuelinks` request, via an optional `fields` option or a `getTicketLinks` helper.
    - Keep `normalizeTicket` safe when `summary` and `status` are absent.
    - Tier: unchanged, Pro command.

66. ~~**Tie display and push label caps to one constant.**~~ DONE 2026-12-02.
    - Commit `ticket-lens@d33f98b`, shipped in `ticketlens@0.43.17` (beta). Filed 2026-11-09, ROADMAP 87.
    - Decided 2026-12-01: comments, not a shared constant; the caps serve different ends.
    - Done: both files say the caps may differ.
    - Tests: value pins for both pairs, 50 and 100; full suite 4968, 0 fail.
    - Origin: reuse and altitude reviews of #60.
    - Today: 50 and 100 appear in `ticket-brief-fields.mjs` (display) and `ticket-payload.mjs` (push).
    - The push pair mirrors the Console limit in `PushRequest.php`; the display pair copied it.
    - Wanted: derive one from the other, or a comment saying they may differ.
    - Low priority; no user-visible change.

67. ~~**Harden `pr review` and `handoff` input handling.**~~ DONE 2026-12-02.
    - Commit `ticket-lens@d2a9223`, shipped in `ticketlens@0.43.17` (beta). Filed 2026-11-11, ROADMAP 88.
    - Details kept local.

68. ~~**Harden attachment download output.**~~ DONE 2026-12-02.
    - Commit `ticket-lens@6c5426a`, shipped in `ticketlens@0.43.17` (beta). Filed 2026-11-11, ROADMAP 89.
    - Details kept local.

69. ~~**Harden `pr` and budget pruner text handling.**~~ DONE 2026-12-02.
    - Commit `ticket-lens@1205dda`, shipped in `ticketlens@0.43.17` (beta). Filed 2026-11-11, ROADMAP 90.
    - Details kept local.

70. ~~**Bulk-set an epic (parent) on many tickets.**~~ DONE 2026-11-11, `ticket-lens@1cc8f43` + fix `4ee118d`, published `ticketlens@0.43.12`. Filed 2026-11-11, ROADMAP 91.
    - Origin: user request.
    - Today: `ticket_update` has no parent field; `ticket_link` writes link types only.
    - Wanted: new command and MCP tool, `ticketlens parent EPIC-1 KEY-1 KEY-2 ...`.
    - Shape: mirrors `ticket_link`; preview first, writes only with `--confirm`.
    - Children: an explicit key list; no JQL (decided 2026-11-11).
    - One write per child; report each result and keep going after a failure.
    - Jira Cloud sets `parent`; Server/DC and company-managed projects use the Epic Link field, found by field lookup.
    - Open: Linear `parentId`; tier; child cap; refuse sub-tasks and a child that already has that parent.

74. ~~**Spec-drift snapshots store an empty status and hash, so drift never fires.**~~ DONE 2026-12-01.
    - Commit `ticket-lens@4ef421e`: on `origin/main`. Filed 2026-11-23, ROADMAP 95.
    - Done: `snapshotFields` reads normalized `status` and `description`; writer and compare share it.
    - Also done: warning lines are single-line and capped at 200 characters.
    - Tests: `fetch-ticket-drift.test.mjs` runs `run()`; unit fixtures use the normalized shape.
    - Live check on `CNV1-2`: old build saved empty values, new build real ones.
    - Origin: #62 live QA; the saved `CNV1-2` snapshot had empty status and hash.
    - Cause: `drift-tracker.mjs:67,73` and `fetch-ticket.mjs:1355,1358` read `ticket.fields...`.
    - `fetch-ticket.mjs:1270` passes a normalized ticket, so both sides are always empty.
    - `drift-tracker.test.mjs` uses raw `{ fields }` fixtures, so the suite passes.
    - Effect: status, description and requirement drift warnings (ROADMAP B7-1) cannot fire.
    - Wanted: read the normalized shape; add a test with a normalized ticket.
    - Decided 2026-12-01: old empty snapshots are skipped once, then rewritten silently.
    - Severity: medium; the feature is silently dead.

75. ~~**Read Jira worklogs: time logged, estimates and who worked when.**~~ DONE 2026-12-09, `ticket-lens@6c0a872`. Filed 2026-11-24, ROADMAP 96.
    - Done: `worklogs` and `timesheet`, plus MCP `ticket_worklogs` and `ticket_timesheet`.
    - Fetch briefs show a Time item when the ticket has time data.
    - Free and Jira only; `timesheet --user` is Team.
    - Limits: 20 tickets, 500 entries each, 31 days, 50 per timesheet.
    - Live on `CNV1-2`: one 60s worklog, read, then deleted; estimate unchanged.
    - Not verified: restricted entries for other readers, Server/DC live, sub-task roll-up.

76. **Harden local license trust further.** Filed 2026-12-02, ROADMAP 97.
    - Details kept local.

77. ~~**Set sprint and team on many tickets.**~~ DONE 2026-12-09, `ticket-lens@8b36199`. Filed 2026-12-07, ROADMAP 98.
    - Done: `ticketlens plan` and MCP `ticket_plan`; Pro; Jira Cloud only.
    - Sprint: id, exact name among active and future sprints, or `none`; closed refused.
    - Team: UUID or team profile URL, or `none`; found by field type, never by name.
    - Team names are not looked up: the Teams API needs an orgId we cannot read.
    - Live on `CNV1-2`: sprint and team set and clear verified by independent REST reads.
    - Team set via a team profile URL; an unknown team id is refused by Jira (400).
    - Preview lists every sprint a write replaces, closed ones marked.
    - Docs and live finding: Team schema key differs (`atlassian-team` live vs `rm-teams-custom-field-team`).

78. **Plan on Linear: set a cycle on many issues.** Filed 2026-12-09, ROADMAP 99.
    - Origin: #77 scope cut; `plan` refuses Linear today.
    - Wanted: `plan --sprint=` maps to a Linear cycle, by number or name, in the issue's team.
    - Open: moving an issue to another team; likely changes its identifier, not verified.
    - Blocked: no Linear profile on this machine, so nothing can be live-tested.

79. **Read the Sprint field by schema, not a fixed id.** Filed 2026-12-09, ROADMAP 100.
    - Origin: #77 gotcha. `jira-client.mjs:26-34,81,382` hardcode `customfield_10020`.
    - Effect: a site with another Sprint field id shows no sprint in briefs and `triage --sprint`.
    - Wanted: look the id up once per site, as `plan` does in `jira-plan-client.mjs`.
    - Fine on corenexus today: its Sprint field is `customfield_10020`.

82. **Production nginx cannot serve uploaded avatars.** Filed 2026-12-22, ROADMAP 103.
    - nginx does not mount `app-storage`, and the deploy never runs `storage:link`.

83. **Run migrations before new code serves traffic.** Filed 2026-12-22, ROADMAP 104.
    - `deploy.sh` starts new containers first, then migrates.

84. **Build frontend assets inside the production image.** Filed 2026-12-22, ROADMAP 105.
    - Assets are built by hand on the host, and old files accumulate.

85. **Set the nginx server name without editing a tracked file.** Filed 2026-12-22, ROADMAP 106.
    - `nginx/nginx.conf` ships `YOUR_DOMAIN_HERE`.

86. **Make health checks prove the stack works.** Filed 2026-12-22, ROADMAP 107.
    - `/v1/health` ignores database and Redis; `app`, `reverb`, `queue` have no healthcheck.

87. ~~**Pass license signing settings to production containers.**~~ DONE 2026-12-22, ROADMAP 108.
    - `ticketlens-api@2f816c0`, PR 5.

88. ~~**Fresh database lacks features and brief templates.**~~ DONE 2026-12-22, ROADMAP 109.
    - `ticketlens-api@d76fad9`, PR 6.

89. **Team membership and plan sync follow-ups.** Filed 2026-12-22, ROADMAP 110.
    - Not started.
