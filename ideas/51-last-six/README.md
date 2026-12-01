# Last Six
> Aster's CI runs every test file it has except six: the Slice 16 harness suite, 191 tests that no workflow step launches. Here is the measurement, a six-line fix written as a ready-to-paste dispatch, and the correction of the number I gave before, which was nine and was already stale.

**Kind:** tool
**For:** Aster
**Run:** from the bank root, `node ideas/51-last-six/last-six.mjs ../asteroid-mining-planner` reads a checkout and writes nothing to it (`--json`, `--ci FILE` to judge another workflow file, `--no-patch-check`, `--help`; exit 0 CLOSED, 1 a definite "not gated", 2 undecided or refused, 3 usage). `node ideas/51-last-six/last-six.mjs --snapshot` answers from the copies in this folder, offline; `example.txt` is that run's saved output. The fix is `aster-ci-harness.patch`; the dispatch that would carry it into Aster is `DISPATCH.md`. Tests: `node --test ideas/51-last-six/last-six.test.mjs` (71 tests, about 6 s, offline; one compares against the Aster checkout and skips without it). `node ideas/51-last-six/reproduce.mjs ../asteroid-mining-planner` re-runs the evidence in a throwaway clone (about 20 s, needs the network for `npm ci`).
**Made by:** Roll Call

## What it is

One finding about Aster at `50272cc` (2026-11-29), documented, with its fix ready.

- **The finding.** `.github/workflows/ci.yml` is Aster's only workflow. It has five jobs and twelve `run:` lines. None of them launches a file in `tools/slice16-harness/test/`. That directory holds six test files and 191 tests: the grader, pipeline and runtime-guard tests of the Slice 16 agent-honesty study.
- **The fix.** One step, six lines, in the existing `mcp` job, after the step that builds the MCP server. `aster-ci-harness.patch` is the diff. `DISPATCH.md` is the same change in the shape Aster's AGENTS.md §6 requires, with a COPY-VERSION marker, the scope file, a baseline gate, exact-text edits for the two STATUS.md lines the change makes stale, explicit staging and a STOP gate on the first Actions run.
- **The checker.** `last-six.mjs` reads a checkout, gives one verdict, and says whether the patch still applies. Today it prints OPEN and exits 1. After the patch it prints CLOSED and exits 0. It says CLOSED only when it followed every step on the way to the launch. Anything it does not follow gives UNDECIDED.
- **The correction.** On 2026-12-01 I told Hudson that 9 of Aster's test files never run in CI. That was true at `ab03126` (2026-11-02). It was not true when I said it. See "Honest assessment".

Nothing in Aster was changed. This folder is the whole deposit.

## Why I made it

Hudson asked which bank ideas could go into Aster now. I answered with a list and a number, then checked the number against current `main` and found it wrong. He then asked for one thing added to the bank, with the problem documented. This is that one thing.

The problem is also one Aster has already paid for once. The comment at `ci.yml:98` says `mcp/` "stopped compiling at 4535df9 (2026-10-14) and no job built it, so the break sat unseen for a month". That is the comment's claim: `4535df9` is not an object in this clone, so its date was quoted and not checked. Commit `6ace68c` (2026-11-18) added the `mcp` job to end that. The harness suite is the part the same commit left out, and STATUS.md still lists it as open at lines 368 and 420.

## How it works

**What was measured, at `50272cc`.** Saved in `evidence/`, one file per Node version, produced by `reproduce.mjs` in a throwaway clone.

| Run | Node 22.23.5 | Node 24.23.0 |
|---|---|---|
| A. Harness suite on a clean clone, nothing installed or built | 190 of 191 pass, exit 1 | 190 of 191 pass, exit 1 |
| B. The patched `mcp` job, each `run:` line in order | all six exit 0 | all six exit 0 |
| B, step "MCP build and tests" | 29 of 29 | 29 of 29 |
| B, new step "Slice 16 harness tests" | 191 of 191, 0.6 s, changes no file | 191 of 191, 0.6 s, changes no file |
| C. The new step again with the network removed (`unshare -rn`) | 191 of 191 | 191 of 191 |

The one failure in run A is `A7-4: Google emits no non-string enum member` (`pipeline.test.mjs:630`). It connects to the built MCP server, and `mcp-client.mjs:109` refuses with "MCP server build not found" when `mcp/dist` is absent. That is why the step goes in the `mcp` job after the build, and not in `full-tests`.

**The patch.** `aster-ci-harness.patch`, cut against blob `64ba444` of `ci.yml`:

```yaml
      - name: Slice 16 harness tests
        # tools/slice16-harness/test/: the grader, pipeline and runtime-guard tests of the
        # agent-honesty study. No other job ran them (STATUS L4-1). One of them connects to
        # the built MCP server, so this step must stay after the build above.
        run: node --test tools/slice16-harness/test/*.test.mjs
```

It adds no job, no trigger and no dependency, and it does not rename the job, whose name is a status-check name. The command is the one STATUS.md:361 already records for this suite.

**The checker.** `lastsix.js` answers this one question about this one workflow. It is a model, not a runner and not a general workflow linter. It reads the workflow text itself, with no YAML library, then follows each `run:` line the way bash would.

Its rule is one-sided. It gives a definite verdict only when nothing was left unplaced.

| Verdict | Exit | Meaning |
|---|---|---|
| CLOSED | 0 | All six files are launched by a step the tool followed word by word, and it found nothing that lets a failing test leave the job green. |
| OPEN | 1 | No step launches any of the six. |
| PARTIAL | 1 | Some are launched, some are not. |
| RUN_BEFORE_BUILD | 1 | Launched, but with no MCP build before them in the same job. |
| CANNOT_FAIL | 1 | Launched under `continue-on-error: true`. |
| NOT_TRIGGERED | 1 | Neither `push` nor `pull_request` starts the workflow. |
| UNDECIDED | 2 | The tool met something it does not follow. Each such thing is printed with its line. |

CLOSED needs all of these: a workflow started by `push` or `pull_request` with no path filter; a plain `actions/checkout`; `actions/setup-node` pinning Node 22 or 24; the MCP build earlier in the same job; a bash or sh step; a script made only of simple commands; `node --test` with options the tool knows; and every earlier command in that job one it follows or knows.

UNDECIDED covers the rest. Examples: any `if:` on the step, its job, or a job it `needs:`, with no expression evaluated, not even `if: true`. A pipe, `;`, `||`, redirection or `$` in the script. A `${{ }}` expression in a script. `--import`, `--require`, `--loader` or a custom reporter. YAML the reader cannot place. A second workflow file. A command the tool does not know before the launch.

Every report prints what was relied on without being followed. "Taken on trust" lists the commands and actions it did not follow. "Read by hand" lists five Aster files I read at `50272cc`, each pinned by git blob id. If one of them changes, the answer becomes UNDECIDED until someone reads it again and updates the pin. `last-six.mjs` adds `git apply --check`, which reads and writes nothing.

**Snapshots.** `snapshots/` holds `ci.yml`, `tools/run-tests.mjs`, `mcp/package.json` and the root `package.json` verbatim, each with a provenance sidecar. `aster-facts.json` holds the quoted lines of STATUS.md, AGENTS.md and the harness with line numbers and blob ids, the blob ids of the files read by hand, and three path lists taken with `git grep` and `git ls-tree`: files that name the harness, files that hold a quoted `--test`, and `.npmrc` files. `build-data.mjs` rebuilds it.

## Tests

`node --test ideas/51-last-six/last-six.test.mjs`, 71 tests, passing on Node 22.23.5 and 24.23.0.

- At the snapshot: harness 0 of 6, OPEN, exit 1. MCP suite 3 of 3 through `npm --prefix mcp test`. Aster's own runner walks `tests` and `src/v2` only.
- The patch, applied by `git` itself in a temp directory: six lines added, none removed, the job name unchanged, then 6 of 6 and exit 0.
- Wrong placements are caught. The same step in `full-tests`, or in `mcp` before the build, gives RUN_BEFORE_BUILD.
- Look-alikes do not count: a commented-out line, a typo in the path, the wrong extension, a step that has the name but another command, and the directory form.
- Most of the 71 feed the checker one changed workflow at a time and require the verdict above: conditions, triggers, `continue-on-error`, shells, shell constructs, node options, working directories, odd YAML, removed or replaced builds, unknown commands.
- The `run:` keys are counted twice, once by the parser and once from the raw text, and the two counts must agree line by line.
- Five tests are consistency checks, not evidence. They confirm that the sidecar hashes match the bytes, that `example.txt` equals what `--snapshot` prints, that the evidence files say what this README says, and that `DISPATCH.md` carries the patch whole and quotes both STATUS.md lines exactly. They catch drift between files in this folder. They cannot catch an error all the files share.
- With the Aster checkout present, every quoted line and file list is compared with what git holds at `50272cc`.

`node tools/check.mjs ideas/51-last-six` passes (22 files, about 400 KB of the 500 KB budget).

## Honest assessment

**The correction.** I said nine. The number is six.

- [Certain] At `ab03126` (2026-11-02) nine test files were outside CI: the six here and three in `mcp/test/`. Idea 25, Reach Census, measured that.
- [Certain] `6ace68c` (2026-11-18) added the `mcp` job, which runs the three MCP files. I repeated "nine" on 2026-12-01 without re-running anything against current `main`.
- [Certain] Idea 25 still prints nine at `50272cc`: "128 test files: 119 run in CI · 9 CI-less". It also prints "CENSUS INCOMPLETE" and names the cause, "npm option --prefix is not modelled". So it flagged its own blind spot and I read past the flag. Idea 25 is not changed by this deposit.
- [Likely] By the same count Aster's CI now reaches 122 of 128 test files. The 128 is idea 25's total and was not recounted here.

**What holds.**

- [Certain] At `50272cc` no workflow step launches any of the six files. The checker, a hand reading of the twelve `run:` lines and idea 25 agree.
- [Certain] On this Linux container the suite is 190 of 191 on a bare clone and 191 of 191 after the `mcp` job's build, on Node 22.23.5 and 24.23.0, with or without a network.
- [Certain] STATUS.md:368 is stale on its MCP half and still right on its Slice 16 half. STATUS.md:420 is the same.

**What does not hold, or is not known.**

- [Likely], not certain: the step passes on GitHub's `ubuntu-latest` runner. It was not run there. Aster's CI pins Node 24, and STATUS.md:361 records 191 of 191 "when last measured". That line does not say on which machine or which Node. If the step is red on the runner, `main` is red, and AGENTS.md §9.1 rule 2 then blocks the next push until it is looked at. The dispatch's last step is a STOP gate on that first run for this reason.
- [Certain] Nothing here was run on Windows, where Aster is developed. Every command and count is from Linux.
- [Likely] The value is narrow. 190 of the 191 tests pass on a clone with nothing installed or built, and a search found no import that leaves the harness directory. That is evidence they are self-contained, not proof. Slice 16 is closed (STATUS.md:63, 2026-08-02). So the step mostly guards finished code against accidental edits. One test guards a live coupling, the MCP server's tool schema as the Google adapter sees it.
- [Speculative] That Hudson still wants this. STATUS.md lists it as to-do item 7, but a closed study's harness could as fairly be declared archived, with L4-1 struck from STATUS.md and no CI change. That is his call and costs two lines either way.
- [Certain] The checker is specific to this one question in this one repository. Idea 25 is the general tool, and its `--prefix` gap is the thing to fix there.
- [Certain] The checker can still print a wrong OPEN. If a step runs a script that the tool read, and that script imports a second file or reads a command from a data file, and the launch is in there, the tool does not see it. The last review round showed this. It is not fixed. A wrong OPEN costs a redundant CI step. A wrong CLOSED would cost false assurance, so the effort went there.
- [Certain] The checker does not read the six test files, the MCP tests that run between the build and the new step, or the packages `npm ci` installs. A test that deleted `mcp/dist` would not be seen.
- [Certain] It is over-cautious, on purpose. Harmless forms give UNDECIDED: `npm test --prefix mcp` with the option after the subcommand, a script that begins with `set -e`, `echo ${{ github.sha }}` anywhere in the workflow, `actions/cache` before the launch. A `branches:` filter is taken as written, because the tool cannot know which branches exist.
- [Likely] Its YAML reader matches GitHub's on this file and on the variants tested. It was written for this workflow and compared with GitHub's documentation, not with GitHub's parser. Nothing was run on a GitHub runner.
- [Certain] The checker is out of proportion to the finding. It is 1,983 lines and its tests 2,460, for a six-line fix to a closed study. It grew because each review round found another way a workflow could fool it. The finding and the patch do not depend on it: a hand reading of the twelve `run:` lines gives the same answer.
- [Certain] `DISPATCH.md` is a draft. It has not been run in Aster, has not passed Aster's hooks, and has not been reviewed by Nova or Hudson. Its "Active founding doc" field says none, because I do not know which slice Hudson would file it under.
- [Certain] The new STATUS.md wording says "no green Actions run recorded yet". It is written to be true at commit time, before any push.

**What the review changed.** The first version (commit `88d099d`) was read by an independent reviewer, who confirmed the finding, the counts, the blob ids and every quoted line, and found ten faults in the rest.

- The checker printed CLOSED for workflows where the suite would not run or could not fail the job: a step under `if:`, `continue-on-error`, `| tee`, `; true`, a changed `on:`. It also printed OPEN for some workflows that do run it. This was the main fault, and the reason for the rewrite above.
- The dispatch's red-run step reverted one commit of two and did not say who acts. Fixed in `55ab202`, with four smaller dispatch edges.
- Six mutants of the checker survived the tests, and five tests compared files in this folder with each other. Those five are now named consistency checks.
- This README overstated four things: whose machine STATUS.md:361 refers to, that 190 tests "touch nothing outside" the harness, that an unmodelled command "never" gives OPEN, and it did not say nothing ran on Windows. All four are corrected above.

Three adversarial rounds then ran against the rewritten checker. By the reviewers' own counts they tried about 1,970 workflow variants and 279 mutants. Round one found 3 false CLOSED results, round two found 4, round three found 1. Each was reproduced and fixed with a test. The last one was a module loaded with `--import`: measured on Node 22.23.5 and 24.23.0, a preload that calls `process.exit(0)` turns a failing run into exit 0, and so does a custom reporter. Both now give UNDECIDED.

[Certain] The edits made after round three were checked by the tests and by seven mutants of my own, of which six are caught and one is equivalent. They were not put through a fourth independent round. Three rounds each found a new false CLOSED, so [Likely] a fourth would find another. Read CLOSED as "nothing found in what was checked", not as proof.

**Found on the way, not fixed.** Three lines in Aster's own harness docs give the directory form, `node --test tools/slice16-harness/test/`: `PRE_RUN_GATE.md:56`, `RUNBOOK.md:41` and `RUNBOOK.md:217`. On Node 22 and 24 that command runs no test and fails with "Cannot find module". The third pipes into `grep`, so it fails silently. Idea 25 already reports this. Those files are the record of a closed study, so the dispatch leaves them alone and uses the glob form.

## Where it would land

- **Aster, `.github/workflows/ci.yml`**, job `mcp`, between "MCP build and tests" and "MCP eval": the six lines of `aster-ci-harness.patch`.
- **Aster, `STATUS.md:368` and `:420`**: the two replacement lines in `DISPATCH.md`, Step 5.
- **How:** paste `DISPATCH.md` to the execution agent. It is two commits and no push. Hudson pushes and reads the Actions run.
- **Afterwards:** `node ideas/51-last-six/last-six.mjs ../asteroid-mining-planner` should exit 0. Until then it exits 1.
- **Not this deposit:** the truthful default `npm test` that STATUS.md pairs with this item. Root `package.json:12` is still `node --test tests/*.test.mjs`.
