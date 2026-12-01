# Dispatch, ready to paste: run the Slice 16 harness suite in CI

**COPY-VERSION: CI-L4-1-HARNESS-2026-12-01-A**

This file is a draft written in the Aster Idea Bank against Aster `50272cc` (2026-11-29). It has not
been run in Aster and it has not been through Aster's dispatch review. Nothing in Aster was changed to
write it. Everything below the rule is the dispatch, in the shape of AGENTS.md §6. Save it under a
version-marked filename outside the repository, or paste it; do not commit it.

Every command and count in it was measured on Linux, on Node 22.23.5 and 24.23.0. None was tried on
Windows PowerShell, which is where Aster is developed. Read Steps 2, 3 and 5 with that in mind.

---

## Dispatch CI-L4-1 — Slice 16 harness suite into the `mcp` CI job

**Goal:** One step added to the existing `mcp` job of `.github/workflows/ci.yml` so that CI runs the six
test files in `tools/slice16-harness/test/`, and the two STATUS.md lines about that gap made true.

**Context:** Hygiene dispatch, outside any slice. STATUS.md:368 lists the gap as open:

> **CI gap, still open (L4-1):** CI runs neither the MCP package tests nor the Slice 16 suite, and the default `npm test` is not truthful about coverage.

The MCP half was closed by `6ace68c` (job `mcp`, step "MCP build and tests"). The Slice 16 half is
still open: no step in the workflow launches `tools/slice16-harness/test/*.test.mjs`, and the
`full-tests` runner walks only `tests` and `src/v2`. One harness test (`A7-4`, `pipeline.test.mjs:630`)
connects to the built MCP server and fails without `mcp/dist`, so the new step belongs in the `mcp`
job, after the build.

**Active founding doc:** none. The template expects a path here and this is not one. Hudson to supply
it, or to confirm that a hygiene dispatch runs without one, before this is handed to an agent.

**Locked decisions:** DEC-14-5 (`src/v2/SLICE_14_FOUNDING.md:139`) created `ci.yml`. This dispatch adds
a step to a job that already exists; it adds no job, no trigger and no dependency.

**Critical constraints:**
- No file under `tools/slice16-harness/`, `mcp/`, `src/` or `tests/` changes.
- The job's `name:` stays `mcp (build, test, eval)`. It is a status-check name.
- Do not run `npm --prefix mcp run eval` locally. It rewrites two tracked files
  (`mcp/eval/slice15-eval-report.json`, `mcp/eval/slice15-eval-summary.md`).

### Steps

**Step 1 — Verify the copy and the base**
Search this file for `CI-L4-1-HARNESS-2026-12-01-A` (Select-String). Run `git status --porcelain` and
`git rev-parse HEAD:.github/workflows/ci.yml`.
Verification: the marker is found at least twice; the tree is clean; the blob id begins `64ba444`.
STOP gate: If the blob id does not begin `64ba444`, STOP and report — do not proceed. The workflow has
changed since this dispatch was written and the insertion point must be re-read.

**Step 2 — Overwrite the scope file**
`.dispatch-scope` is tracked and exists at HEAD, holding the previous dispatch's scope
(`# S20-OVERNIGHT2 FINAL`). This step overwrites that known file; it is not a create. Replace its
whole content with exactly these three lines, with LF endings (PowerShell's `Set-Content` writes CRLF
unless told otherwise):

```
# CI-L4-1-HARNESS-2026-12-01-A
.github/workflows/ci.yml
STATUS.md
```

Verification: `git diff --numstat -- .dispatch-scope` shows the file changed and nothing else is modified.

**Step 3 — Baseline: the suite is green before it goes into CI**

```
npm --prefix mcp test
node --test tools/slice16-harness/test/*.test.mjs
```

Verification: the first prints `tests 29`, `pass 29`, `fail 0`. The second prints `tests 191`,
`pass 191`, `fail 0`. `git status --porcelain` still shows only `.dispatch-scope`.
Tripwire: if either count differs, or `mcp/node_modules` is missing so the build cannot run, stop and
report. Do not install anything (AGENTS.md §2.1 rule 6) and do not put a red suite into CI.
Use the glob form above; it is the command STATUS.md:361 records. Where the shell does not expand the
glob, Node 21 and later expand it. `node --test tools/slice16-harness/test/` (the directory form) runs
nothing on Node 22 and 24; it fails with `Cannot find module`.

**Step 4 — Add the step**
In `.github/workflows/ci.yml`, job `mcp`, insert the six lines between the step "MCP build and tests"
and the step "MCP eval", so that `git diff -- .github/workflows/ci.yml` is this:

```diff
diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
index 64ba444..c0ec4ef 100644
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -121,6 +121,12 @@ jobs:
       - name: MCP build and tests
         run: npm --prefix mcp test
 
+      - name: Slice 16 harness tests
+        # tools/slice16-harness/test/: the grader, pipeline and runtime-guard tests of the
+        # agent-honesty study. No other job ran them (STATUS L4-1). One of them connects to
+        # the built MCP server, so this step must stay after the build above.
+        run: node --test tools/slice16-harness/test/*.test.mjs
+
       - name: MCP eval
         run: npm --prefix mcp run eval
```

Verification: `git diff --numstat -- .github/workflows/ci.yml` prints `6	0	.github/workflows/ci.yml`.
The inserted lines use spaces only, at the indentation shown. `git rev-parse :.github/workflows/ci.yml`
after staging begins `c0ec4ef`.
Tripwire: if the numstat is anything other than 6 insertions and 0 deletions, stop and report.

**Step 5 — Make STATUS.md true**
Replace two lines by exact text. Old, STATUS.md:368:

```
**CI gap, still open (L4-1):** CI runs neither the MCP package tests nor the Slice 16 suite, and the default `npm test` is not truthful about coverage.
```

New:

```
**CI gap (L4-1), partly closed:** CI runs the MCP package tests (job `mcp`, since `6ace68c`) and launches the Slice 16 suite in the same job (step "Slice 16 harness tests", dispatch CI-L4-1-HARNESS-2026-12-01-A; no green Actions run recorded yet). The default `npm test` is still not truthful about coverage.
```

Old, STATUS.md:420:

```
7. CI hardening (L4-1/L4-3): MCP + Slice 16 suites into Actions; truthful default `npm test`.
```

New:

```
7. CI hardening (L4-1/L4-3): MCP + Slice 16 suites are in Actions (job `mcp`; the Slice 16 step awaits its first recorded green run). Still to do: truthful default `npm test`.
```

Search for each old line as a literal string (`Select-String -SimpleMatch`), not as a pattern: the
lines contain `*`, `(` and `+`.
Verification: `git diff --numstat -- STATUS.md` prints `2	2	STATUS.md`.
Tripwire: if either old line is not found exactly once, stop and report. Do not edit by line number.

### Commits

```
git add .dispatch-scope
git add .github/workflows/ci.yml
git commit -m "ci: run the Slice 16 harness suite in the mcp job (L4-1)"
git add STATUS.md
git commit -m "docs(status): L4-1 CI gap partly closed; MCP and Slice 16 suites in Actions"
```

*(Two commits, one logical change each. The scope file rides with the first, as in `787c7af`.)*

The agent's work ends here. It does not push and it does not wait for a run.

### After the commits — Hudson only
Push, then read the Actions run for the pushed commits. A green run is the only evidence that this
works on GitHub's runner; nothing in Steps 1 to 5 measured that.
STOP gate: If the run does not show job `mcp (build, test, eval)` green with the step "Slice 16
harness tests" reporting `pass 191`, STOP and report — do not proceed. Revert both commits, the
STATUS.md one first and the workflow one second, so that STATUS.md again says the gap is open and
`main` is back to its prior workflow. Keep the failing step's log.
If the run is green, replace "no green Actions run recorded yet" and "awaits its first recorded green
run" in STATUS.md with the run number. That is a third, one-file commit and it is not part of this
dispatch.

### Final report
Report: both commit SHAs; each gate as expected value → actual value (blob `64ba444`, `29/29`,
`191/191`, numstat `6 0`, numstat `2 2`, blob `c0ec4ef`); and the contents of `.dispatch-scope`. The
Actions run number is Hudson's to record after the push; the agent's report does not include it.

### Constraints
- Never `git push`.
- Never `git add -A` or `git add .`; stage the three named paths only.
- No installs, no network, no build of `docs/`.
- No edit to `tools/slice16-harness/**`, `mcp/**`, `src/**`, `tests/**`, `AGENTS.md`, `CLAUDE.md` or `.githooks/**`.
- If anything outside the three named paths shows in `git status --porcelain`, stop and report.
