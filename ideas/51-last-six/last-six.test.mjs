// Tests for Last Six. From the bank root: node --test ideas/51-last-six/last-six.test.mjs
// Node built-ins and git only; offline. The test that compares with the Aster checkout skips
// itself, saying why, when /home/user/asteroid-mining-planner is absent.
//
// Most tests here hand the model one workflow text and assert the verdict. Each text is the
// snapshot workflow, or the patched one, with one stated change.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const K = createRequire(import.meta.url)('./lastsix.js');
const read = (f) => fs.readFileSync(path.join(HERE, f), 'utf8');
const ASTER = '/home/user/asteroid-mining-planner';
const facts = JSON.parse(read('snapshots/aster-facts.json'));
const CI = read('snapshots/ci.yml');
const sparse = (rows) => { const out = []; for (const r of rows) out[r.line - 1] = r.text; return Array.from(out, (x) => x ?? '').join('\n'); };
const table = { 'tools/run-tests.mjs': read('snapshots/run-tests.mjs.txt'), 'mcp/package.json': read('snapshots/mcp-package.json'), 'package.json': read('snapshots/root-package.json') };
// the same input the command line builds for --snapshot
const input = (workflowText) => ({
  workflowText, workflowPath: '.github/workflows/ci.yml',
  files: [...facts.harnessTests, ...facts.mcpTests].map((f) => f.path),
  readFile: (p) => (p in table ? table[p] : null),
  statusText: sparse(facts.status), mcpClientText: sparse(facts.mcpClient),
  harnessMentions: facts.harnessMentions, nestedLaunches: facts.nestedLaunches, npmConfigFiles: facts.npmConfigFiles,
  otherWorkflows: facts.workflowFiles.filter((f) => f !== '.github/workflows/ci.yml'),
  blobOf: (p) => facts.sources.find((x) => x.path === p)?.blob ?? null,
});
const census = (wf) => K.census(input(wf));

// The patch, applied by git itself in a throwaway directory (git apply works outside a repository).
function patched() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'last-six-test-'));
  try {
    fs.mkdirSync(path.join(tmp, '.github/workflows'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.github/workflows/ci.yml'), CI);
    execFileSync('git', ['apply', path.join(HERE, 'aster-ci-harness.patch')], { cwd: tmp });
    return fs.readFileSync(path.join(tmp, '.github/workflows/ci.yml'), 'utf8');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
const PATCHED = patched();
// the lines the patch adds that the original does not already contain (its one blank line does not count)
const STEP = PATCHED.split('\n').filter((l) => !CI.split('\n').includes(l));
const HARNESS_RUN = 'node --test tools/slice16-harness/test/*.test.mjs';
const RUN_LINE = `        run: ${HARNESS_RUN}`;
const STEP_HEAD = '      - name: Slice 16 harness tests';
const MCP_HEAD = '  mcp:\n    name: mcp (build, test, eval)';
const BUILD_STEP = '        run: npm --prefix mcp test';

// one change to a workflow text: the anchor must be there exactly once
function change(wf, anchor, replacement) {
  assert.equal(wf.split(anchor).length - 1, 1, `anchor found once: ${anchor}`);
  return wf.replace(anchor, () => replacement);
}
const withRun = (run, wf = PATCHED) => change(wf, RUN_LINE, `        run: ${run}`);
const withScript = (lines, wf = PATCHED) => change(wf, RUN_LINE, ['        run: |', ...lines.map((l) => `          ${l}`)].join('\n'));
const withStepKey = (line, wf = PATCHED) => change(wf, RUN_LINE, `        ${line}\n${RUN_LINE}`);
const withJobKey = (text, wf = PATCHED) => change(wf, MCP_HEAD, `${MCP_HEAD}\n${text}`);
const state = (wf) => census(wf).harness.state;
// one more step in the mcp job, between the build step and the harness step
const between = (stepText, wf = PATCHED) => change(wf, STEP_HEAD, `${stepText}\n\n${STEP_HEAD}`);
// the mcp job's own actions/setup-node pin, which is the last of the five in the file
function lastPin(wf, line) {
  const parts = wf.split("node-version: '24'");
  assert.equal(parts.length, 6, 'five jobs pin 24');
  return `${parts.slice(0, 5).join("node-version: '24'")}${line}${parts[5]}`;
}
const onNode = (v, wf = PATCHED) => lastPin(wf, `node-version: ${v}`);
// every reason attached to the best launch of the first harness file, and every not-understood reason
const reasons = (r) => [...(r.harness.files[0].by[0]?.issues ?? []).map((i) => `${i.kind}: ${i.text}`), ...r.notUnderstood.map((n) => `not understood: ${n.why}`)].join(' | ');
// a table of single changes that must all give one verdict; each case is checked by name
function all(cases, expected, extra, files) {
  for (const [name, wf] of Object.entries(cases)) {
    const r = files ? K.census({ ...input(wf), readFile: (p) => files[p] ?? table[p] ?? null }) : census(wf);
    assert.equal(r.harness.state, expected, `${name}: ${reasons(r)}`);
    assert.equal(K.exitCode(r), expected === 'CLOSED' ? 0 : expected === 'UNDECIDED' ? 2 : 1, name);
    if (extra) extra(r, name);
  }
}

// ---------------------------------------------------------------- the snapshot and the patch

test('the workflow parser reads the snapshot: five jobs, every run line where the file has it, the triggers', () => {
  const wf = K.parseWorkflow(CI);
  assert.deepEqual(wf.jobs.map((j) => j.id), ['typecheck', 'build', 'golden-numbers', 'full-tests', 'mcp']);
  assert.deepEqual(wf.notUnderstood, []);
  const lines = CI.split('\n');
  let runs = 0;
  for (const job of wf.jobs) for (const step of job.steps) {
    if (step.run == null) continue;
    runs++;
    assert.equal(lines[step.runLine - 1].trim(), `run: ${step.run}`, `job ${job.id} line ${step.runLine}`);
  }
  // an independent count: every "run:" line in the file is a step this parser found
  assert.equal(runs, lines.filter((l) => /^\s+run:\s/.test(l)).length);
  assert.equal(runs, 12);
  assert.deepEqual(wf.runKeys, { inText: 12, placed: 12, steps: 12, underDefaults: 0 });
  assert.deepEqual(wf.jobs[4].steps.filter((s) => s.run).map((s) => s.runLine), [116, 119, 122, 125, 128]);
  assert.equal(wf.jobs[4].name, 'mcp (build, test, eval)');
  assert.deepEqual(wf.on.events.map((e) => e.name), ['push', 'pull_request', 'workflow_dispatch']);
  assert.deepEqual(wf.on.events[0].filters.map((f) => [f.key, f.raw]), [['branches', '[main]']]);
  assert.deepEqual(wf.jobs.map((j) => j.runsOn.text), Array(5).fill('ubuntu-latest'));
  assert.deepEqual(wf.jobs[4].steps[1].with, { 'node-version': '24', cache: 'npm', 'cache-dependency-path': 'package-lock.json\nmcp/package-lock.json' });
});

test('at the snapshot commit: harness suite 0 of 6 in CI, MCP suite 3 of 3, exit 1', () => {
  const r = census(CI);
  assert.equal(r.harness.total, 6);
  assert.equal(r.harness.reached, 0);
  assert.equal(r.harness.state, 'OPEN');
  assert.equal(K.exitCode(r), 1);
  assert.equal(r.mcp.total, 3);
  assert.equal(r.mcp.reached, 3);
  assert.equal(r.mcp.gated, 3);
  assert.equal(r.mcp.state, 'CLOSED');
  for (const f of r.mcp.files) {
    assert.equal(f.by[0].job, 'mcp');
    assert.equal(f.by[0].line, 122);
    assert.deepEqual(f.by[0].chain, ['npm --prefix mcp test', '[mcp/package.json "test"]', 'node --test dist/mcp/test/*.js']);
    assert.deepEqual(f.by[0].issues, []);
  }
  assert.deepEqual(r.notUnderstood, []);
  assert.equal(r.harnessNeedsMcpBuild, true);
  assert.equal(r.triggers.state, 'triggered');
});

test('consistency check: the facts file lists six harness test files and three MCP test files, by the names this deposit uses', () => {
  // This pins names only. That they are the files git tracks is checked against the checkout, in the last test.
  assert.deepEqual(facts.harnessTests.map((f) => path.basename(f.path)), ['dd-rulings.test.mjs', 'grade.test.mjs', 'grader.test.mjs', 'pipeline.test.mjs', 'remediation.test.mjs', 'runtime-guards.test.mjs']);
  assert.deepEqual(facts.mcpTests.map((f) => path.basename(f.path)), ['compute-tools.test.ts', 'envelope.test.ts', 'provenance-bake.test.ts']);
  assert.equal(facts.harnessTests.length + facts.mcpTests.length, 9);
});

// the model on the snapshot's files with some of them replaced; a file given as null cannot be read
const withFiles = (wf, files) => K.census({ ...input(wf), readFile: (p) => (p in files ? files[p] : table[p] ?? null) });
const RUNNER = 'tools/run-tests.mjs';
const pin = (p) => K.READ_BY_HAND.find((x) => x.path === p);

test("Aster's own runner does not walk the harness directory; its reader stands only for the file read by hand", () => {
  const r = census(CI);
  assert.deepEqual(r.runner.roots, ['tests', 'src/v2']);
  assert.equal(r.runner.coversHarness, false);
  assert.equal(r.runner.job, 'full-tests');
  assert.equal(r.runner.line, 94);
  // read from the runner's own text, not typed here
  assert.match(table[RUNNER], /const searchRoots = \['tests', path\.join\('src', 'v2'\)\];/);
  assert.deepEqual(K.runnerRoots("const searchRoots = ['tests', 'tools/slice16-harness'];"), ['tests', 'tools/slice16-harness']);
  // the file in the snapshot is the file read by hand
  assert.equal(K.blobId(table[RUNNER]), pin(RUNNER).blob);
  assert.deepEqual(r.readByHand.map((x) => [x.path, x.same]), [[RUNNER, true], ['mcp/tsconfig.json', true], ['mcp/scripts/bake-provenance.mjs', true], ['tools/setup-hooks.mjs', true],
    ['tests/v2-slice5-cutover.test.mjs', true]]);
  // The reader takes searchRoots from the text by pattern. In any other file a root can be added where the pattern
  // does not look, so the roots it reads are shown and no verdict is given. The second case is the review's:
  // with the root pushed after the array, the tool used to answer OPEN while full-tests walked the harness directory.
  const ROOTS = "const searchRoots = ['tests', path.join('src', 'v2')];";
  const edits = {
    'the array widened to tools/': [table[RUNNER].replace(ROOTS, "const searchRoots = ['tests', 'tools'];"), 'tests, tools', 6, true],
    'a root pushed after the array': [table[RUNNER].replace(ROOTS, `${ROOTS}\nsearchRoots.push(path.join(repoRoot, 'tools', 'slice16-harness', 'test'));`), 'tests, src/v2', 0, false],
    'a second list walked as well': [table[RUNNER].replace('testFiles.sort();', "for (const extra of ['tools']) walk(extra);\ntestFiles.sort();"), 'tests, src/v2', 0, false],
    'roots added from the environment': [table[RUNNER].replace('testFiles.sort();', "for (const extra of (process.env.MORE_ROOTS ?? '').split(',').filter(Boolean)) walk(extra);\ntestFiles.sort();"), 'tests, src/v2', 0, false],
    'arguments read': [`${table[RUNNER]}\nconst more = process.argv.slice(2);\n`, 'tests, src/v2', 0, false],
    'one comment added': [`${table[RUNNER]}// nothing else\n`, 'tests, src/v2', 0, false],
  };
  for (const [name, [text, roots, reached, covers]] of Object.entries(edits)) {
    assert.notEqual(text, table[RUNNER], `${name}: the edit applied`);
    const e = withFiles(CI, { [RUNNER]: text });
    assert.equal(e.harness.state, 'UNDECIDED', name);
    assert.equal(K.exitCode(e), 2, name);
    assert.equal(e.harness.reached, reached, name);
    assert.equal(e.runner.coversHarness, covers, name);
    assert.deepEqual(e.notUnderstood.map((n) => [n.where, n.why]), [['.github/workflows/ci.yml:94',
      `tools/run-tests.mjs is not the file read by hand at 50272cc (its blob id begins ${K.blobId(text).slice(0, 7)}, not c7009c1); its searchRoots line reads ${roots}, and what else the file walks was not established`]], name);
    assert.match(K.report(e, {}), /^ {2}tools\/run-tests\.mjs {2}c7009c1 {2}CHANGED \([0-9a-f]{7}\) /m, name);
  }
  // a runner whose searchRoots cannot be read at all
  const blind = withFiles(CI, { [RUNNER]: 'const roots = [];' });
  assert.equal(blind.harness.state, 'UNDECIDED');
  assert.match(blind.notUnderstood[0].why, /searchRoots could not be read/);
  // the runner walks its roots from the directory it is started in: from mcp/ that is mcp/tests and mcp/src/v2
  const elsewhere = census(change(CI, '        run: node tools/run-tests.mjs', '        working-directory: mcp\n        run: node ../tools/run-tests.mjs'));
  assert.deepEqual(elsewhere.runner.roots, ['mcp/tests', 'mcp/src/v2']);
  assert.equal(elsewhere.harness.state, 'OPEN');
});

test('a file that names the harness, where a launch or the runner reaches it, may launch the suite itself: no OPEN', () => {
  // The review's case: tests/zz-harness.test.mjs, committed, spawns `node --test tools/slice16-harness/test/grade.test.mjs`.
  // full-tests walks tests/, so CI would run a harness file; the tool used to answer OPEN, "0 of 6".
  const mention = (f, wf = CI) => K.census({ ...input(wf), harnessMentions: [...facts.harnessMentions, f] });
  let r = mention('tests/zz-harness.test.mjs');
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(K.exitCode(r), 2);
  assert.deepEqual(r.notUnderstood.map((n) => [n.where, n.why]), [['.github/workflows/ci.yml:94',
    'tools/run-tests.mjs runs the test files under tests, src/v2, where tests/zz-harness.test.mjs names slice16-harness: a file there may launch the suite itself']]);
  // a helper a test may import, the file the golden-numbers job launches by name, and a source of the compiled MCP tests
  for (const [f, lines] of [['src/v2/core/spawn-helper.mjs', [94]], ['tests/v2-golden/launch-vehicles.golden.test.mjs', [73, 94]], ['tests/v2-golden/helper.cjs', [73, 94]],
    ['mcp/test/envelope.test.ts', [122]], ['mcp/src/tools/common.ts', [122]], ['tests/run-all.sh', [94]]]) {
    r = mention(f);
    assert.equal(r.harness.state, 'UNDECIDED', f);
    assert.deepEqual(r.notUnderstood.map((n) => Number(n.where.split(':')[1])), lines, f);
    for (const n of r.notUnderstood) assert.ok(n.why.includes(`where ${f} names slice16-harness: a file there may launch the suite itself`), `${f}: ${n.why}`);
  }
  assert.match(mention('mcp/test/envelope.test.ts').notUnderstood[0].why, /^launches test files under mcp\/dist\/mcp\/test, mcp, where /);
  // Not in the way: a document under a walked root (two are there at the snapshot commit), code that no launch
  // reaches, and the harness's own files, which are the suite.
  assert.deepEqual(facts.harnessMentions.filter((f) => f.startsWith('src/v2/') || f.startsWith('tests/') || f.startsWith('mcp/')), ['src/v2/SLICE_16_APPENDIX_A_LOCKED.md', 'src/v2/SLICE_16_FOUNDING.md']);
  for (const f of ['tests/NOTES.md', 'tests/fixtures/ledger.json', 'tools/audit/replay.mjs', 'tools/slice16-harness/run.mjs', 'tools/slice16-harness/test/helpers.mjs']) {
    assert.equal(mention(f).harness.state, 'OPEN', f);
    assert.equal(mention(f, PATCHED).harness.state, 'CLOSED', f);
  }
  // with the patch, a suspect file elsewhere still keeps the verdict back (R0), and the six stay launched
  r = mention('tests/zz-harness.test.mjs', PATCHED);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.harness.gated, 6);
  // A test file that starts a test run of its own: the review's file could as well have spawned a bare `node --test`,
  // which finds the six by itself and never names them. One such file is under tests/ at the snapshot commit; it was
  // read by hand (it runs one other test file, by name) and is relied on only as that file.
  assert.deepEqual(facts.nestedLaunches.filter((f) => /\.(mjs|ts)$/.test(f)), ['tests/v2-slice5-cutover.test.mjs', RUNNER, 'tools/slice20-research/longrun/lr3-mutation/mutate.mjs', 'tools/slice20-research/overnight2/n5-flake/runner.mjs']);
  assert.match("spawnSync(process.execPath, ['--test'], { cwd: repoRoot })", K.NESTED_LAUNCH);
  assert.doesNotMatch('// Guarded for non-Vite runtimes (node --test): env is absent there', K.NESTED_LAUNCH);
  const nests = (f, wf = CI) => K.census({ ...input(wf), nestedLaunches: [...facts.nestedLaunches, f] });
  for (const [f, lines, wf] of [['tests/zz-all.test.mjs', [94], CI], ['src/v2/core/again.test.mjs', [94], CI], ['tests/v2-golden/launch-vehicles.golden.test.mjs', [73, 94], CI], ['mcp/test/envelope.test.ts', [122], CI],
    ['tests/zz-all.test.mjs', [94], PATCHED]]) {
    r = nests(f, wf);
    assert.equal(r.harness.state, 'UNDECIDED', f);
    assert.deepEqual(r.notUnderstood.map((n) => Number(n.where.split(':')[1])), lines, f);
    for (const n of r.notUnderstood) assert.ok(n.why.endsWith(`where ${f} starts a test run of its own (its text holds a quoted --test): a file there may launch the suite itself`), `${f}: ${n.why}`);
  }
  // not run by any launch: a helper the runner does not pick up by name, a document, a file in a directory no launch reaches, the harness's own
  for (const f of ['tests/helpers/spawn.mjs', 'tests/README.md', 'tools/audit/again.test.mjs', 'tools/slice16-harness/test/grade.test.mjs']) assert.equal(nests(f).harness.state, 'OPEN', f);
  // the file read by hand, changed: it is no longer known to run one named file only
  r = withFiles(CI, { 'tests/v2-slice5-cutover.test.mjs': "spawnSync(process.execPath, ['--test']);" });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(r.notUnderstood[0].why, /^tools\/run-tests\.mjs runs the test files under tests, src\/v2, where tests\/v2-slice5-cutover\.test\.mjs starts a test run of its own, and tests\/v2-slice5-cutover\.test\.mjs is not the file read by hand at 50272cc \(its blob id begins [0-9a-f]{7}, not 6a3dc8c\): a file there may launch the suite itself$/);
  // without either list, the question cannot be answered
  for (const missing of ['harnessMentions', 'nestedLaunches']) {
    r = K.census({ ...input(CI), [missing]: undefined });
    assert.equal(r.harness.state, 'UNDECIDED', missing);
    assert.ok(r.notUnderstood.length >= 2, missing);
    for (const n of r.notUnderstood) assert.match(n.why, /and the lists of files that name slice16-harness or start a test run of their own were not given: one of them may launch the suite itself$/, missing);
  }
});

test('an .npmrc where npm runs can change what npm runs: a launch or a build reached through npm is then unclear', () => {
  // `node-options=--test-only` in an .npmrc reaches every node an npm script starts (npm documents node-options as
  // passed through NODE_OPTIONS). The tool reads no .npmrc; it is told which exist. None is tracked at the snapshot commit.
  assert.deepEqual(facts.npmConfigFiles, []);
  const withRc = (files, wf = PATCHED) => K.census({ ...input(wf), npmConfigFiles: files });
  let r = withRc(['mcp/.npmrc']);
  assert.equal(r.mcp.state, 'UNDECIDED');
  assert.match(r.mcp.files[0].by[0].issues[0].text, /^an npm configuration file \(mcp\/\.npmrc\) that this tool does not read, and that can change what npm runs$/);
  // the harness step is plain node, but the build it needs came through that npm command
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /the MCP build earlier in the job is not guaranteed: the npm command that runs it is not one this tool fully follows \(an npm configuration file \(mcp\/\.npmrc\)/);
  // at the root it is above every npm command (whether npm would read it from mcp/ is not something this tool settles);
  // in a directory npm does not run in, it changes nothing
  assert.equal(withRc(['.npmrc']).harness.state, 'UNDECIDED');
  assert.ok(withRc(['.npmrc']).mcp.files[0].by[0].issues.some((i) => i.text === 'an npm configuration file (.npmrc) that this tool does not read, and that can change what npm runs'));
  assert.equal(withRc(['.npmrc'], CI).harness.state, 'OPEN', 'nothing launched: still a definite OPEN');
  assert.equal(withRc(['.npmrc'], CI).mcp.state, 'UNDECIDED');
  r = withRc(['tools/slice20-research/.npmrc']);
  assert.equal(r.harness.state, 'CLOSED');
  assert.equal(r.mcp.state, 'CLOSED');
  // a harness launch that is itself an npm script
  const viaNpm = { ...input(withRun('npm run harness')), readFile: (p) => (p === 'package.json' ? JSON.stringify({ scripts: { ...JSON.parse(table['package.json']).scripts, harness: HARNESS_RUN } }) : table[p] ?? null) };
  assert.equal(K.census(viaNpm).harness.state, 'CLOSED');
  r = K.census({ ...viaNpm, npmConfigFiles: ['.npmrc'] });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.ok(r.harness.files[0].by[0].issues.some((i) => /^an npm configuration file \(\.npmrc\)/.test(i.text)));
  // an install under it is not known to leave files alone either
  r = withRc(['.npmrc'], change(PATCHED, BUILD_STEP, `${BUILD_STEP}\n\n      - run: npm ci`));
  assert.match(reasons(r), /an earlier command in this job \(:116 npm ci runs under an npm configuration file \(\.npmrc\) that this tool does not read/);
  // not told: not assumed absent
  r = K.census({ ...input(PATCHED), npmConfigFiles: undefined });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /whether an \.npmrc is tracked was not given, and one can change what npm runs/);
});

test('STATUS.md: the "runs neither" sentence is stale on its MCP half and holds on its Slice 16 half', () => {
  const r = census(CI);
  assert.deepEqual(r.statusClaims.map((c) => c.line), [368, 420]);
  assert.match(r.statusClaims[0].mcpHalf, /^stale/);
  assert.equal(r.statusClaims[0].harnessHalf, 'holds');
  assert.match(r.statusClaims[1].mcpHalf, /^done/);
  assert.equal(r.statusClaims[1].harnessHalf, 'open');
  const line = (n) => facts.status.find((s) => s.line === n).text;
  assert.match(line(368), /^\*\*CI gap, still open \(L4-1\):\*\* CI runs neither the MCP package tests nor the Slice 16 suite/);
  assert.match(line(361), /\*\*191 \/ 191 pass\*\* when last measured/);
  const after = census(PATCHED);
  assert.match(after.statusClaims[0].harnessHalf, /^stale/);
  assert.match(after.statusClaims[1].harnessHalf, /^done/);
  // an undecided verdict is not reported as either
  const unsure = census(withStepKey('if: false'));
  assert.equal(unsure.statusClaims[0].harnessHalf, 'undecided');
  assert.equal(unsure.statusClaims[1].harnessHalf, 'undecided');
});

// the text of one job: from its "  id:" line to the line before the next job
function jobBlock(wf, id) {
  const lines = wf.split('\n'), start = lines.indexOf(`  ${id}:`);
  assert.ok(start > 0, `job ${id}`);
  let end = start + 1;
  while (end < lines.length && !/^ {2}\S/.test(lines[end])) end++;
  return lines.slice(start, end);
}

test('the patch adds one step of six lines to the mcp job, after the build, and removes nothing', () => {
  const before = CI.split('\n'), after = PATCHED.split('\n');
  assert.equal(after.length, before.length + 6);
  // every original line survives, in order
  let j = 0;
  for (const l of after) if (j < before.length && l === before[j]) j++;
  assert.equal(j, before.length);
  const wf = K.parseWorkflow(PATCHED);
  assert.deepEqual(wf.notUnderstood, []);
  const mcp = wf.jobs.find((x) => x.id === 'mcp');
  assert.deepEqual(mcp.steps.map((s) => s.name), ['Checkout', 'Set up Node', 'Install root dependencies', 'Install MCP dependencies',
    'MCP build and tests', 'Slice 16 harness tests', 'MCP eval', 'MCP eval must pass every pair, from this run']);
  assert.equal(mcp.steps[5].run, HARNESS_RUN);
  assert.equal(mcp.name, 'mcp (build, test, eval)', 'the job name is a status-check name; the patch must not change it');
  // the other four jobs, compared as text: their lines are the same lines in both files
  for (const other of ['typecheck', 'build', 'golden-numbers', 'full-tests']) {
    assert.deepEqual(jobBlock(PATCHED, other), jobBlock(CI, other), other);
    assert.ok(jobBlock(CI, other).length > 10, `${other} is a whole job block`);
  }
  // and everything above the first job
  assert.deepEqual(after.slice(0, after.indexOf('jobs:') + 1), before.slice(0, before.indexOf('jobs:') + 1));
  assert.equal(jobBlock(PATCHED, 'mcp').length, jobBlock(CI, 'mcp').length + 6);
  assert.equal(STEP.filter((l) => l.trim()).length, 5, 'five non-blank added lines');
});

test('with the patch: 6 of 6, after the MCP build, exit 0', () => {
  const r = census(PATCHED);
  assert.equal(r.harness.reached, 6);
  assert.equal(r.harness.gated, 6);
  assert.equal(r.harness.state, 'CLOSED');
  assert.equal(K.exitCode(r), 0);
  for (const f of r.harness.files) {
    assert.equal(f.by.length, 1);
    assert.equal(f.by[0].job, 'mcp');
    assert.equal(f.by[0].state, 'gated');
    assert.equal(f.by[0].mcpBuiltEarlierInJob, true);
    assert.equal(f.by[0].conditional, false);
    assert.deepEqual(f.by[0].issues, []);
  }
  assert.equal(r.mcp.state, 'CLOSED', 'the MCP suite is still run');
  assert.deepEqual(r.notUnderstood, []);
});

test('the patch is cut against the snapshot commit', () => {
  const side = JSON.parse(read('snapshots/ci.yml.provenance.json'));
  const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(read('aster-ci-harness.patch'));
  assert.ok(side.committedBlob.startsWith(m[1]), 'the patch preimage is the snapshotted blob');
  assert.equal(side.commit, facts.commit);
  assert.equal(side.readMatchesCommitted, true);
});

// ---------------------------------------------------------------- definite verdicts that must stay definite

const stepText = [STEP_HEAD, RUN_LINE, ''].join('\n');
const insertAfter = (wf, anchor, text) => change(wf, anchor, anchor + text);

test('the same step in full-tests, or before the build, is caught: one test needs the MCP build', () => {
  const inFull = insertAfter(CI, '        run: node tools/run-tests.mjs\n\n', stepText);
  let r = census(inFull);
  assert.equal(r.harness.reached, 6);
  assert.equal(r.harness.gated, 0);
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD');
  assert.equal(K.exitCode(r), 1);
  assert.equal(r.harness.files[0].by[0].job, 'full-tests');
  const early = insertAfter(CI, '        run: npm --prefix mcp ci\n\n', stepText);
  r = census(early);
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD');
  assert.equal(r.harness.files[0].by[0].job, 'mcp');
  // if the harness stops needing the build, the same placement is simply CLOSED
  const noNeed = K.census({ ...input(inFull), mcpClientText: '// no refusal here' });
  assert.equal(noNeed.harnessNeedsMcpBuild, false);
  assert.equal(noNeed.harness.state, 'CLOSED');
  // and if the client was not given, the tool does not assume either way
  const unknown = K.census({ ...input(inFull), mcpClientText: undefined });
  assert.equal(unknown.harnessNeedsMcpBuild, null);
  assert.equal(unknown.harness.state, 'UNDECIDED');
});

test('RUN_BEFORE_BUILD means "not all of them after the build", not "none of them"', () => {
  // all six in full-tests (no build there), and two of the six again in mcp after the build
  const two = 'node --test tools/slice16-harness/test/grade.test.mjs tools/slice16-harness/test/grader.test.mjs';
  const r = census(insertAfter(withRun(two), '        run: node tools/run-tests.mjs\n\n', stepText));
  assert.equal(r.harness.reached, 6);
  assert.equal(r.harness.gated, 2);
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD');
  assert.equal(K.exitCode(r), 1);
  assert.deepEqual(r.harness.files.map((f) => f.state), ['before-build', 'gated', 'gated', 'before-build', 'before-build', 'before-build']);
  // a build does not carry from one job to another: a job of its own that waits for mcp has no build
  const ownJob = `${change(PATCHED, `${STEP.join('\n')}\n`, '')}\n  harness:\n    needs: mcp\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n      - run: ${HARNESS_RUN}\n`;
  assert.equal(state(ownJob), 'RUN_BEFORE_BUILD');
  // inside one script the order counts too
  assert.equal(state(withScript([HARNESS_RUN, 'npm --prefix mcp run build'], change(PATCHED, BUILD_STEP, '        run: npm --prefix mcp ci'))), 'RUN_BEFORE_BUILD');
  assert.equal(state(withScript(['npm --prefix mcp run build', HARNESS_RUN], change(PATCHED, BUILD_STEP, '        run: npm --prefix mcp ci'))), 'CLOSED');
});

test('look-alikes do not count: a comment, a typo, the wrong extension, a directory, a name', () => {
  all({
    commented: change(PATCHED, RUN_LINE, `        # run: ${HARNESS_RUN}\n        run: echo skipped`),
    typo: withRun('node --test tools/slice16-harnes/test/*.test.mjs'),
    extension: withRun('node --test tools/slice16-harness/test/*.test.js'),
    directory: withRun('node --test tools/slice16-harness/test/'),
    nameOnly: withRun('node --version'),
    // a shell comment line inside a run block of the unpatched workflow
    shellComment: change(CI, '        run: npm --prefix mcp test', `        run: |\n          # ${HARNESS_RUN}\n          npm --prefix mcp test`),
    shellCommentAfterCommand: change(CI, '        run: npm --prefix mcp test', `        run: npm --prefix mcp test # then ${HARNESS_RUN}`),
  }, 'OPEN', (r, name) => {
    assert.equal(r.harness.reached, 0, name);
    assert.deepEqual(r.notUnderstood, [], name);
  });
});

test('the directory form is a definite "nothing" only where the job pins Node 22 or 24', () => {
  // Measured on Node 22.23.5 and 24.23.0: a directory given to --test runs nothing. The mcp job pins 24.
  assert.equal(state(withRun('node --test tools/slice16-harness/test/')), 'OPEN');
  const dir = withRun('node --test tools/slice16-harness/test');
  assert.equal(state(dir), 'OPEN');
  // a glob that matches a directory is the same thing (measured on both: "Cannot find module", nothing run)
  const globbed = withRun('node --test tools/*/test');
  assert.equal(state(globbed), 'OPEN');
  // a path written with a trailing slash is a directory by its spelling, whether or not this run knows of one there
  assert.equal(state(withRun('node --test tools/slice16-harness/tests/')), 'OPEN');
  assert.equal(state(onNode("'20'", withRun('node --test tools/slice16-harness/tests/'))), 'UNDECIDED');
  // the same lines in a job that pins Node 20, or says "lts/*": Node 20 searches a directory (measured on 20.20.2), so no verdict
  for (const v of ["'20'", 'lts/*']) for (const wf of [dir, globbed]) {
    const r = census(onNode(v, wf));
    assert.equal(r.harness.state, 'UNDECIDED', v);
    assert.equal(r.notUnderstood.length, 1, v);
    assert.match(r.notUnderstood[0].why, /a directory: Node 22 and 24 run nothing in it, older Node searches it, and this job does not pin Node 22 or 24/);
  }
});

test('a launch is followed only where the job pins Node 22 or 24 with actions/setup-node', () => {
  // Measured on Node 20.20.2: `node --experimental-strip-types --test x` is "bad option" (exit 9, nothing run), and a quoted
  // glob is taken as a file name ("Could not find", exit 1, nothing run). The tool holds no table of what each release
  // supports; it was measured on 22.23.5 and 24.23.0, and follows a launch on those two lines only.
  const setupNode = (body) => `      - uses: actions/setup-node@v4\n${body}`;
  const SETUP = "      - name: Set up Node\n        uses: actions/setup-node@v4\n        with:\n          node-version: '24'\n          cache: npm\n          cache-dependency-path: |\n            package-lock.json\n            mcp/package-lock.json\n\n";
  all({
    'a later setup-node step pins 20, and the launch uses --experimental-strip-types': between(setupNode('        with:\n          node-version: 20'), withRun('node --experimental-strip-types --test tools/slice16-harness/test/*.test.mjs')),
    'a later setup-node step pins 20, and the glob is quoted': between(setupNode('        with:\n          node-version: 20'), withRun('node --test "tools/slice16-harness/test/*.test.mjs"')),
    "a later setup-node step pins '14', which has no node --test": between(setupNode("        with:\n          node-version: '14'")),
    "the job's own pin is '20'": onNode("'20'"),
    '18.x': onNode('18.x'),
    'lts/*': onNode('lts/*'),
    latest: onNode('latest'),
    'an exact release': onNode('22.3.0'),
    'a number YAML may read as something else': onNode('024'),
    'a number with a fraction': onNode('24.0'),
    'a line between the two measured': onNode('23'),
    'a line after them': onNode('26'),
    'a range': onNode("'>=22'"),
    'an expression': onNode('${{ matrix.node }}'),
    'node-version-file': lastPin(PATCHED, 'node-version-file: .nvmrc'),
    'no node-version at all': lastPin(PATCHED, 'check-latest: true'),
    'a later setup-node step with an if:': between(setupNode("        if: runner.os == 'Linux'\n        with:\n          node-version: 24")),
    'a later setup-node step under continue-on-error': between(setupNode('        continue-on-error: true\n        with:\n          node-version: 24')),
    'a later setup-node step whose with: is flow-style': between(setupNode('        with: {node-version: 24}')),
    'no setup-node step in the job': change(PATCHED, SETUP, ''),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.gated, 0, name);
    assert.deepEqual(r.notUnderstood, [], name);
    assert.match(reasons(r), /unclear: (the job pins Node \d+; this tool reads `node --test` as Node 22 and 24 were measured to run it|the Node version is not known: (the actions\/setup-node step before it|no actions\/setup-node step before it in the job))/, name);
  });
  assert.match(reasons(census(onNode("'20'"))), /^unclear: the job pins Node 20; .* and older Node differs/);
  assert.match(reasons(census(onNode('26'))), /^unclear: the job pins Node 26; .* and was not measured on that line/);
  assert.match(reasons(census(onNode('22.3.0'))), /has node-version: 22\.3\.0, which is not a bare major version such as 22 or 24\.x/);
  assert.match(reasons(census(lastPin(PATCHED, 'node-version-file: .nvmrc'))), /names no node-version \(it reads one from a file, which this tool does not open\)/);
  // the MCP suite in the same job is launched by node as well
  assert.equal(census(onNode("'20'")).mcp.state, 'UNDECIDED');
  // the bare major version 22 or 24, however it is written; the last setup-node step before the launch is the one that counts
  all({
    22: onNode('22'),
    "'22.x'": onNode("'22.x'"),
    v24: onNode('v24'),
    '24.x.x': onNode('24.x.x'),
  }, 'CLOSED', (r, name) => assert.ok([22, 24].includes(r.jobs[4].runs.find((x) => x.run === HARNESS_RUN).nodeMajor), name));
  // pinned 20, then 24 again before the launch: the harness step runs on 24; the MCP suite, launched before that, ran on 20
  const again = census(between(setupNode('        with:\n          node-version: 24'), onNode('20')));
  assert.equal(again.harness.state, 'CLOSED');
  assert.deepEqual(again.jobs[4].runs.map((x) => x.nodeMajor), [20, 20, 20, 24, 24, 24]);
  assert.equal(again.mcp.state, 'UNDECIDED');
  // with nothing launched, the Node version changes nothing: the unpatched workflow on Node 20 is still a definite OPEN
  assert.equal(state(onNode("'20'", CI)), 'OPEN');
});

test('two of six is PARTIAL; an unmodelled command that names the harness is UNDECIDED, not OPEN', () => {
  let r = census(withRun('node --test tools/slice16-harness/test/grade.test.mjs tools/slice16-harness/test/grader.test.mjs'));
  assert.equal(r.harness.reached, 2);
  assert.equal(r.harness.state, 'PARTIAL');
  assert.equal(K.exitCode(r), 1);
  r = census(withRun('bash scripts/run-suite.sh tools/slice16-harness'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(K.exitCode(r), 2);
  assert.equal(r.notUnderstood.length, 1);
  assert.match(r.notUnderstood[0].where, /ci\.yml:128$/);
});

test('other ways of writing the same launch are read the same way', () => {
  all({
    flags: withRun('node --test --test-reporter spec --test-timeout=60000 tools/slice16-harness/test/*.test.mjs'),
    everyHarmlessFlag: withRun('node --no-warnings --test --test-reporter=tap --test-reporter-destination stdout --test-concurrency 1 --test-force-exit --experimental-strip-types --experimental-test-coverage --enable-source-maps tools/slice16-harness/test/*.test.mjs'),
    braces: withRun('node --test tools/slice16-harness/test/{dd-rulings,grade,grader,pipeline,remediation,runtime-guards}.test.mjs'),
    cd: withRun('cd tools/slice16-harness && node --test test/*.test.mjs'),
    noArgument: withRun('cd tools/slice16-harness && node --test'),
    // a value flag takes its value: "spec" is not a file, and discovery still starts from the directory
    noArgumentAfterValueFlag: withRun('cd tools/slice16-harness && node --test --test-reporter spec'),
    block: withRun('|\n          echo harness\n          node --test tools/slice16-harness/test/*.test.mjs'),
    cdOnItsOwnLine: withScript(['cd tools', 'node --test slice16-harness/test/*.test.mjs']),
    env: withRun('CI=true node --test "tools/slice16-harness/test/*.test.mjs"'),
    singleQuotedGlob: withRun("node --test 'tools/slice16-harness/test/*.test.mjs'"),
    workingDirectory: change(PATCHED, RUN_LINE, '        working-directory: tools/slice16-harness\n        run: node --test test/*.test.mjs'),
    // a backslash continuation is one command
    continuation: withScript(['node --test \\', '  tools/slice16-harness/test/*.test.mjs']),
    continuationInTheGlob: withScript(['node --test tools/slice16-harness/test/\\', '*.test.mjs']),
    folded: withRun('>-\n          node --test\n          tools/slice16-harness/test/*.test.mjs'),
    // YAML quoting comes off before the shell sees the line
    yamlDoubleQuoted: withRun(`"${HARNESS_RUN}"`),
    yamlSingleQuoted: withRun(`'${HARNESS_RUN}'`),
    yamlQuotedWithInnerQuotes: withRun('"node --test \\"tools/slice16-harness/test/*.test.mjs\\""'),
    // a # inside a quoted YAML value is text, not a comment; a comment after the value is one
    hashInQuotedName: change(PATCHED, STEP_HEAD, "      - name: 'Slice 16 #harness tests'"),
    hashInQuotedRun: withRun(`"${HARNESS_RUN} # all six"   # the comment YAML sees`),
    yamlCommentAfterRun: withRun(`${HARNESS_RUN} # all six`),
    // any number of spaces after the dash, with the step's keys in line under the first
    spacesAfterDash: change(PATCHED, `${STEP.join('\n')}\n`, `      -   name: Slice 16 harness tests\n          run: ${HARNESS_RUN}\n`),
    runKeyFirst: change(PATCHED, `${STEP.join('\n')}\n`, `      - run: ${HARNESS_RUN}\n        name: Slice 16 harness tests\n`),
    flushList: PATCHED.replace(/^ {6}(\S)/gm, '    $1').replace(/^ {8}(\S)/gm, '      $1').replace(/^ {10}(\S)/gm, '        $1').replace(/^ {12}(\S)/gm, '          $1'),
    crlf: PATCHED.replace(/\n/g, '\r\n'),
    explicitBash: withStepKey('shell: bash'),
    explicitSh: withStepKey('shell: sh'),
    continueOnErrorFalse: withStepKey('continue-on-error: false'),
    timeout: withStepKey('timeout-minutes: 10'),
    harmlessEnv: withStepKey('env:\n          FORCE_COLOR: 1'),
  }, 'CLOSED', (r, name) => {
    assert.equal(r.harness.gated, 6, name);
    assert.deepEqual(r.notUnderstood, [], name);
  });
  // spaces after the dash, with the next key NOT moved under the first: that is not valid YAML, and it is not guessed at
  const ragged = census(change(PATCHED, STEP_HEAD, '      -   name: Slice 16 harness tests'));
  assert.equal(ragged.harness.state, 'UNDECIDED');
  assert.deepEqual(ragged.notUnderstood.map((n) => [n.where.split(':')[1], n.why.replace(/:.*$/, '')]), [['128', 'indented deeper than the list it sits in'], ['124', 'a step with neither run'], ['128', 'a run']]);
  // the same with an `if:` on the line that is out of place: it must not vanish and leave a clean-looking step behind
  const hidden = census(change(PATCHED, `${STEP.join('\n')}\n`, `      -   name: Slice 16 harness tests\n        if: false\n          run: ${HARNESS_RUN}\n`));
  assert.equal(hidden.harness.state, 'UNDECIDED');
  assert.match(hidden.notUnderstood[0].why, /^indented deeper than the list it sits in/);
});

test('npm --prefix, cd and working-directory all reach the MCP package script (idea 25 does not model --prefix)', () => {
  const forms = [
    CI,
    change(CI, 'run: npm --prefix mcp test', 'run: cd mcp && npm test'),
    change(CI, 'run: npm --prefix mcp test', 'run: npm --prefix=mcp test'),
    change(CI, '        run: npm --prefix mcp test', '        working-directory: mcp\n        run: npm test'),
    change(CI, 'run: npm --prefix mcp test', 'run: npm -C mcp run test'),
    change(CI, 'run: npm --prefix mcp test', 'run: npm --silent --prefix mcp test'),
  ];
  for (const wf of forms) {
    const r = census(wf);
    assert.equal(r.mcp.reached, 3);
    assert.equal(r.mcp.gated, 3);
    assert.equal(r.mcp.state, 'CLOSED');
    assert.equal(r.harness.state, 'OPEN');
  }
  // without the step, the MCP suite is not run, and the build the harness needs is gone too
  const gone = census(change(PATCHED, 'run: npm --prefix mcp test', 'run: npm --prefix mcp ci'));
  assert.equal(gone.mcp.state, 'OPEN');
  assert.equal(gone.harness.state, 'RUN_BEFORE_BUILD');
  // the compiled MCP tests exist only after a build: launching them without one is not CLOSED
  const noBuild = K.census({ ...input(CI), readFile: (p) => (p === 'mcp/package.json' ? table[p].replace('npm run build && node --test', 'node --test') : table[p] ?? null) });
  assert.equal(noBuild.mcp.reached, 3);
  assert.equal(noBuild.mcp.state, 'RUN_BEFORE_BUILD');
  // a package with no test script is reported, and nothing is decided while it is (R0)
  const noScript = K.census({ ...input(CI), readFile: (p) => (p === 'mcp/package.json' ? '{"scripts":{}}' : table[p] ?? null) });
  assert.match(noScript.notUnderstood[0].why, /no "test" script/);
  assert.equal(noScript.mcp.state, 'UNDECIDED');
  assert.equal(noScript.harness.state, 'UNDECIDED');
  // arguments npm would pass on, or options this tool does not know, leave the launch unclear
  for (const run of ['npm --prefix mcp test -- --test-name-pattern=ZZZ', 'npm --prefix mcp test --if-present', 'npm --prefix mcp --ignore-scripts test', 'npm --prefix mcp test --ignore-scripts']) {
    const r = census(change(CI, 'run: npm --prefix mcp test', `run: ${run}`));
    assert.equal(r.mcp.state, 'UNDECIDED', run);
    assert.equal(r.mcp.reached, 3, run);
  }
});

// ---------------------------------------------------------------- R7, conditions

test('an `if:` on the step, on its job, or on a job it needs makes the launch conditional: UNDECIDED, with the condition quoted', () => {
  const cases = {
    "job if: github.event_name == 'push'": withJobKey("    if: github.event_name == 'push'"),
    "job if: github.event_name == 'schedule'": withJobKey("    if: github.event_name == 'schedule'"),
    'job if: false': withJobKey('    if: false'),
    'step if: false': withStepKey('if: false'),
    'step if: failure()': withStepKey('if: failure()'),
    'step if: always()': withStepKey('if: always()'),
    'step if: ${{ true }}': withStepKey('if: ${{ true }}'),
  };
  all(cases, 'UNDECIDED', (r, name) => {
    const cond = name.replace(/^(job|step) if: /, '');
    assert.deepEqual(r.notUnderstood, [], name);
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.gated, 0, name);
    for (const f of r.harness.files) {
      assert.equal(f.by[0].conditional, true, name);
      assert.equal(f.by[0].state, 'conditional', name);
      assert.deepEqual(f.by[0].issues, [{ kind: 'conditional', text: name }], name);
    }
    const text = K.report(r, {});
    assert.ok(text.includes(`conditional: ${name}`), `the report quotes the condition: ${name}`);
    assert.ok(text.includes(`[if: ${cond}]`) || text.includes(`[step if: ${cond}]`), name);
    assert.match(text, /^UNDECIDED: a CI step launches harness test files, but under something this tool does not evaluate/m);
  });
  // a job-level if covers the MCP suite of that job as well; a step-level one on the harness step does not
  assert.equal(census(cases['job if: false']).mcp.state, 'UNDECIDED');
  assert.equal(census(cases['step if: false']).mcp.state, 'CLOSED');
  // through needs:, one job or two away
  const viaNeeds = change(withJobKey('    needs: build'), '  build:\n    name: build', "  build:\n    name: build\n    needs: [typecheck]\n    if: github.ref == 'refs/heads/main'");
  let r = census(viaNeeds);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'conditional', text: "needs job build, which has if: github.ref == 'refs/heads/main'" }]);
  r = census(change(viaNeeds, "    needs: [typecheck]\n    if: github.ref == 'refs/heads/main'", '    needs:\n      - typecheck').replace('  typecheck:\n    name: tsc --noEmit', '  typecheck:\n    name: tsc --noEmit\n    if: ${{ !cancelled() }}'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'conditional', text: 'needs job typecheck, which has if: ${{ !cancelled() }}' }]);
  // needs: with no condition anywhere along it changes nothing; a needs: that names no job is not understood
  assert.equal(state(withJobKey('    needs: [build, typecheck]')), 'CLOSED');
  r = census(withJobKey('    needs: nosuchjob'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(r.notUnderstood[0].why, /names a job that is not in this workflow/);
  // a job that needs itself, directly or through another job
  r = census(withJobKey('    needs: mcp'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.notUnderstood.map((n) => n.why), ['needs: leads back to the job itself']);
  r = census(change(withJobKey('    needs: build'), '  build:\n    name: build', '  build:\n    name: build\n    needs: mcp'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.ok(r.notUnderstood.some((n) => n.job === 'mcp' && n.why === 'needs: leads back to the job itself'));
  // a job that waits on an environment may never start
  assert.equal(state(withJobKey('    environment: production')), 'UNDECIDED');
});

test('a matrix that is computed or has exclusions, an odd timeout, an env value that names the harness: no verdict', () => {
  all({
    'a computed matrix': withJobKey('    strategy:\n      matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}'),
    'a matrix with exclusions': withJobKey('    strategy:\n      matrix:\n        node: [22, 24]\n        exclude:\n          - node: 22'),
    'step timeout-minutes: 0': withStepKey('timeout-minutes: 0'),
    'job timeout-minutes from an expression': withJobKey('    timeout-minutes: ${{ vars.LIMIT }}'),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.deepEqual(r.notUnderstood, [], name);
  });
  all({
    'a plain matrix': withJobKey('    strategy:\n      fail-fast: false\n      matrix:\n        node: [22, 24]'),
    'a job timeout': withJobKey('    timeout-minutes: 30'),
  }, 'CLOSED');
  // the harness path handed over in env to a command the tool does not follow
  const r = census(change(PATCHED, RUN_LINE, '        env:\n          SUITE: tools/slice16-harness/test\n        run: ./ci/run-suite.sh'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.harness.reached, 0);
  assert.match(r.notUnderstood[0].why, /an env value in scope names the harness, and this is a command this tool does not follow/);
  // the same command without that env is taken on trust not to launch the suite, and listed as a program the tool does not know
  const plain = census(withRun('./ci/run-suite.sh'));
  assert.equal(plain.harness.state, 'OPEN');
  assert.deepEqual(plain.trusted.commands.filter((c) => c.line === 128).map((c) => [c.text, c.known, c.note]),
    [['./ci/run-suite.sh', false, 'script not read; not known: runs a script this tool has not followed']]);
});

// ---------------------------------------------------------------- R2, triggers

const ON_BLOCK = 'on:\n  push:\n    branches: [main]\n  pull_request:\n  workflow_dispatch:\n';
const withOn = (text, wf = PATCHED) => change(wf, ON_BLOCK, text);

test('triggers: the suite gates a push only if push or pull_request starts the workflow', () => {
  all({
    'workflow_dispatch only': withOn('on:\n  workflow_dispatch:\n'),
    'on: workflow_dispatch': withOn('on: workflow_dispatch\n'),
    'on: [workflow_dispatch, schedule]': withOn('on: [workflow_dispatch, schedule]\n'),
    'pull_request_target is not pull_request': withOn('on:\n  pull_request_target:\n'),
  }, 'NOT_TRIGGERED', (r, name) => {
    assert.equal(r.triggers.state, 'not-triggered', name);
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.mcp.state, 'NOT_TRIGGERED', name);
    assert.match(K.report(r, {}), /^NOT TRIGGERED: the workflow is not started by push or pull_request/m, name);
  });
  all({
    'push with a paths filter only': withOn("on:\n  push:\n    paths: ['src/**']\n"),
    'push with paths-ignore': withOn("on:\n  push:\n    paths-ignore:\n      - 'docs/**'\n"),
    'push with branches-ignore': withOn('on:\n  push:\n    branches-ignore: [main]\n'),
    'push for tags only': withOn("on:\n  push:\n    tags: ['v*']\n"),
    'pull_request with types': withOn('on:\n  pull_request:\n    types: [closed]\n'),
    'both filtered': withOn("on:\n  push:\n    paths: ['src/**']\n  pull_request:\n    paths: ['src/**']\n"),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.triggers.state, 'conditional', name);
    assert.deepEqual(r.notUnderstood, [], name);
    assert.equal(r.harness.files[0].by[0].issues[0].kind, 'conditional', name);
    assert.match(r.harness.files[0].by[0].issues[0].text, /^the workflow starts only under a filter: (push|pull_request) \(/, name);
  });
  all({
    'on: push': withOn('on: push\n'),
    'on: [push, pull_request]': withOn('on: [push, pull_request]\n'),
    'a block list': withOn('on:\n  - push\n  - workflow_dispatch\n'),
    'pull_request alone': withOn('on:\n  pull_request:\n'),
    'push filtered by paths, pull_request open': withOn("on:\n  push:\n    paths: ['src/**']\n  pull_request:\n"),
    'a branches filter is accepted': withOn('on:\n  push:\n    branches:\n      - main\n      - release/**\n'),
  }, 'CLOSED', (r, name) => assert.equal(r.triggers.state, 'triggered', name));
  // the branches filter is accepted but printed, raw, because the model cannot know which branches exist
  let text = K.report(census(withOn('on:\n  push:\n    branches:\n      - main\n      - release/**\n')), {});
  assert.match(text, /^triggers push \(branches: \[main, release\/\*\*\]\)$/m);
  assert.match(text, /a branches: filter is taken as written, since this tool cannot know which branches exist/);
  // the triggers line is printed whatever the verdict
  for (const wf of [CI, PATCHED, withOn('on: workflow_dispatch\n'), withOn("on:\n  push:\n    paths: ['src/**']\n")]) assert.match(K.report(census(wf), {}), /^triggers \S/m);
  assert.match(K.report(census(CI), {}), /^triggers push \(branches: \[main\]\), pull_request, workflow_dispatch$/m);
  // with nothing launched, a filter changes nothing: the unpatched workflow is still a definite OPEN
  assert.equal(state(withOn("on:\n  push:\n    paths: ['src/**']\n", CI)), 'OPEN');
  // filters written flow-style are not read: the trigger is then conditional as far as this tool knows, and says so
  let flowFilters = census(withOn('on:\n  push: {branches: [main]}\n'));
  assert.equal(flowFilters.harness.state, 'UNDECIDED');
  assert.equal(flowFilters.triggers.state, 'conditional');
  assert.equal(flowFilters.triggers.text, 'push (filters not read)');
  assert.match(flowFilters.notUnderstood[0].why, /the filters of push are not a block mapping/);
  // no on: at all, an unknown event, an unknown filter: not understood
  for (const [bad, why] of [['', /no on: key/], ['on: pushh\n', /not an event name this tool knows/], ['on:\n  push:\n    branch: [main]\n', /a push filter this tool does not know/], ['on: {push: {}}\n', /flow value this reader cannot split/]]) {
    const r = census(withOn(bad));
    assert.equal(r.harness.state, 'UNDECIDED', bad);
    assert.match(r.notUnderstood.map((n) => n.why).join('; '), why, bad);
  }
});

// ---------------------------------------------------------------- R6 and R8

test('continue-on-error: true on the step or on its job: the launch cannot fail the run', () => {
  all({
    step: withStepKey('continue-on-error: true'),
    job: withJobKey('    continue-on-error: true'),
  }, 'CANNOT_FAIL', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.gated, 0, name);
    assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'cannot-fail', text: `continue-on-error: true on the ${name}` }], name);
    assert.match(K.report(r, {}), /^CANNOT FAIL: a CI step runs the suite, but under continue-on-error/m);
  });
  // GitHub's workflow reader takes true, True and TRUE for the boolean, and false, False and FALSE (read in
  // actions/runner, YamlObjectReader.cs: the YAML 1.2 core schema)
  all({ True: withStepKey('continue-on-error: True'), TRUE: withJobKey('    continue-on-error: TRUE') }, 'CANNOT_FAIL', (r, name) => {
    assert.equal(r.harness.files[0].by[0].issues[0].kind, 'cannot-fail', name);
  });
  all({ False: withStepKey('continue-on-error: False'), FALSE: withJobKey('    continue-on-error: FALSE') }, 'CLOSED');
  // an expression, or anything that is not the plain word true or false, is not evaluated
  all({
    expression: withStepKey('continue-on-error: ${{ matrix.experimental }}'),
    tRUE: withStepKey('continue-on-error: tRUE'),
    jobExpression: withJobKey('    continue-on-error: ${{ github.event_name == \'pull_request\' }}'),
    quoted: withStepKey("continue-on-error: 'true'"),
    yes: withStepKey('continue-on-error: yes'),
  }, 'UNDECIDED');
  // one launch that cannot fail and one under an if: the second might gate, so no definite verdict
  const both = insertAfter(withStepKey('continue-on-error: true'), `${RUN_LINE}\n`, `\n      - name: again\n        if: github.event_name == 'push'\n${RUN_LINE}\n`);
  const r = census(both);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.harness.files[0].by.map((b) => b.state), ['conditional', 'cannot-fail']);
});

test('the MCP build counts only from a clean step earlier in the same job', () => {
  all({
    'build step if: false': change(PATCHED, BUILD_STEP, `        if: false\n${BUILD_STEP}`),
    'build step continue-on-error: true': change(PATCHED, BUILD_STEP, `        continue-on-error: true\n${BUILD_STEP}`),
    'build step shell: pwsh': change(PATCHED, BUILD_STEP, `        shell: pwsh\n${BUILD_STEP}`),
    'build behind || true': change(PATCHED, BUILD_STEP, `${BUILD_STEP} || true`),
    'build behind a pipe': change(PATCHED, BUILD_STEP, `${BUILD_STEP} | tee build.log`),
    'build with an npm option the tool does not know': change(PATCHED, BUILD_STEP, `${BUILD_STEP} --if-present`),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.match(r.harness.files[0].by[0].issues.map((i) => i.text).join('; '), /the MCP build earlier in the job is not guaranteed: /, name);
    assert.notEqual(r.mcp.state, 'CLOSED', name);
  });
});

// ---------------------------------------------------------------- R4, shell

test('a launch in a script that is not plain is unclear, and the construct is named', () => {
  const cases = {
    'a pipe (|)': withRun(`${HARNESS_RUN} | tee out.txt`),
    'a pipe (|) ': withRun(`${HARNESS_RUN} | grep -c ok`),
    ';': withRun(`${HARNESS_RUN}; true`),
    '||': withRun(`${HARNESS_RUN} || true`),
    '|| ': withRun(`true || ${HARNESS_RUN}`),
    'a && after a command other than cd (false && ...)': withRun(`false && ${HARNESS_RUN}`),
    'a && after a command other than cd (echo start && ...)': withRun(`echo start && ${HARNESS_RUN}`),
    'the shell word "exit"': withScript(['exit 0', HARNESS_RUN]),
    'the shell word "set"': withScript(['set +e', HARNESS_RUN]),
    'the shell word "shopt"': withScript(['shopt -u -o errexit', HARNESS_RUN]),
    'the shell word "export"': withScript(['export FOO=1', HARNESS_RUN]),
    'the shell word "if"': withScript([`if true; then ${HARNESS_RUN}; fi`]),
    'the shell word "time"': withRun(`time ${HARNESS_RUN}`),
    'the shell word "exec"': withRun(`exec ${HARNESS_RUN}`),
    'a heredoc (<<)': withScript(['cat <<EOF', HARNESS_RUN, 'EOF']),
    'a background &': withRun(`${HARNESS_RUN} &`),
    'a redirection (>)': withRun(`${HARNESS_RUN} > /dev/null`),
    'a subshell or grouping ( )': withRun(`(${HARNESS_RUN})`),
    'a negation (!)': withRun(`"! ${HARNESS_RUN}"`),
    'an expansion ($)': withRun(`${HARNESS_RUN} $EXTRA`),
    'an expansion ($) inside double quotes': withRun(`node --test "tools/slice16-harness/test/*.test.mjs" "$EXTRA"`),
    'a command substitution (`)': withRun(`${HARNESS_RUN} \`echo\``),
    'it holds a $, a backtick or a backslash': withRun('node --test tools/slice16-harness/test/\\*.test.mjs'),
    'a quote left open at the end of a line': withScript(['echo "two', `lines" && ${HARNESS_RUN}`]),
    'a variable assignment with no command (FOO)': withScript(['FOO=1', HARNESS_RUN]),
    'the variable NODE_OPTIONS set on the command line': withRun(`NODE_OPTIONS=--test-only ${HARNESS_RUN}`),
    'the variable NODE_TEST_CONTEXT set on the command line': withRun(`NODE_TEST_CONTEXT=child ${HARNESS_RUN}`),
    'a backslash continuation into a blank or comment line': withScript(['node --test \\', '# six files', 'tools/slice16-harness/test/*.test.mjs']),
    // inside single quotes the backslash and the line break stay in the pattern, which then matches nothing
    'a backslash at the end of a line inside single quotes': withScript(["node --test 'tools/slice16-harness/test/\\", "*.test.mjs'"]),
    '`cd tools &&` on a line that is not the last': withScript(['cd tools && node --test slice16-harness/test/*.test.mjs', 'echo done']),
    'a backslash at the end of the script': withScript([`${HARNESS_RUN} \\`]),
  };
  all(cases, 'UNDECIDED', (r, name) => {
    const all = reasons(r);
    assert.ok(all.includes(name.trim()), `${name}: named in "${all}"`);
    assert.notEqual(r.harness.gated, 6, name);
  });
  // `||` is reported as ||, not as two pipes
  assert.doesNotMatch(reasons(census(cases['||'])), /a pipe/);
  // the subshell cd of the review: the path is read from where the script really is, or not at all
  const sub = census(withRun(`(cd mcp && true); ${HARNESS_RUN}`));
  assert.equal(sub.harness.state, 'UNDECIDED');
  assert.equal(sub.harness.reached, 0, 'it is not placed under mcp/, where it would match nothing');
  assert.ok(sub.notUnderstood.some((n) => n.text === HARNESS_RUN && /runs in a directory this tool cannot resolve \(the script is not plain: a subshell or grouping \( \), ;\)/.test(n.why)));
  // `cd tools && echo x` on a line that is not the last: under bash -e a failed cd before && does not end the script, so
  // the next line runs from tools/ or from the root, and the tool does not say which
  const maybe = census(withScript(['cd tools && echo x', 'node --test slice16-harness/test/*.test.mjs']));
  assert.equal(maybe.harness.state, 'UNDECIDED');
  assert.equal(maybe.harness.reached, 0);
  assert.match(maybe.notUnderstood[0].why, /^runs in a directory this tool cannot resolve: the `cd` before a && on the line above may not have happened/);
  // a cd whose effect the tool cannot be sure of: what follows it is not placed anywhere
  for (const lines of [['cd nowhere && echo x', HARNESS_RUN], ['cd ..', 'node --test'], ['cd /tmp', HARNESS_RUN], ['cd -', HARNESS_RUN]]) assert.equal(state(withScript(lines)), 'UNDECIDED', lines.join(' / '));
});

test('behind a shell word, a launch is still found, with its files, and reported as unclear rather than as not understood', () => {
  const forms = {
    'if node --test tools/slice16-harness/test/*.test.mjs; then echo ok; fi': 'the shell word "if"',
    'if true; then node --test tools/slice16-harness/test/*.test.mjs; fi': 'the shell word "then"',
    'if false; then true; else node --test tools/slice16-harness/test/*.test.mjs; fi': 'the shell word "else"',
    'while node --test tools/slice16-harness/test/*.test.mjs; do break; done': 'the shell word "while"',
    'for i in 1 2; do node --test tools/slice16-harness/test/*.test.mjs; done': 'the shell word "do"',
    'time node --test tools/slice16-harness/test/*.test.mjs': 'the shell word "time"',
    'exec node --test tools/slice16-harness/test/*.test.mjs': 'the shell word "exec"',
    'command node --test tools/slice16-harness/test/*.test.mjs': 'the shell word "command"',
    '! node --test tools/slice16-harness/test/*.test.mjs': 'a negation (!)',
    '{ node --test tools/slice16-harness/test/*.test.mjs; }': 'the shell word "{"',
  };
  for (const [run, why] of Object.entries(forms)) {
    const r = census(withRun(/^[!{]/.test(run) ? `"${run}"` : run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(r.harness.reason, 'unclear-launch', run);
    assert.equal(r.harness.reached, 6, run);
    assert.equal(r.harness.gated, 0, run);
    assert.deepEqual(r.notUnderstood, [], run);
    for (const f of r.harness.files) {
      assert.equal(f.by[0].state, 'unclear', run);
      assert.equal(f.by[0].how, 'node --test tools/slice16-harness/test/*.test.mjs', run);
      assert.ok(f.by[0].issues.some((i) => i.kind === 'unclear' && i.text === why), `${run}: ${f.by[0].issues.map((i) => i.text).join(' | ')}`);
    }
    const row = K.report(r, {}).split('\n').find((l) => l.startsWith('  ?? tools/slice16-harness/test/grade.test.mjs   job mcp, :128   unclear: '));
    assert.ok(row && row.includes(`   unclear: ${why}`), `${run}: ${row}`);
  }
});

test('a script that is not plain and launches nothing the tool can see is not understood, never OPEN', () => {
  // each replaces the harness step of the patched workflow; none names a file the model can match
  all({
    'a path from an env var': change(PATCHED, RUN_LINE, '        env:\n          HARNESS: tools/slice16-harness/test\n        run: node --test $HARNESS/*.test.mjs'),
    'a loop over a glob': withRun('for f in tools/*/test/*.test.mjs; do node --test "$f"; done'),
    'nullglob, then a pattern that matches nothing': withScript(['shopt -s nullglob', 'node --test tools/slice16-harnes/test/*.test.mjs']),
    'find piped to xargs': withRun("find tools -name '*.test.mjs' | xargs node --test"),
    'npm run with a variable': withRun('npm run $SCRIPT'),
    'a variable as the command': withRun('$RUNNER --test'),
  }, 'UNDECIDED', (r, name) => {
    assert.ok(r.notUnderstood.length >= 1, name);
    assert.match(r.notUnderstood[0].where, /ci\.yml:1(28|30)$/, name);
  });
});

test('a plain command the tool does not follow, if it names the harness or wraps a test runner, is not understood', () => {
  const NAMES = /^names the harness in a command this tool does not follow$/, WRAPS = /^carries a test-runner command \(node --test, npm test, npm run\) in a form this tool does not follow$/;
  const INSIDE = /^runs inside the harness directory, in a command this tool does not follow$/;
  const cases = {
    echo: [withRun(`echo ${HARNESS_RUN}`), NAMES],
    npx: [withRun(`npx ${HARNESS_RUN}`), NAMES],
    'bash -c': [withRun(`bash -c "${HARNESS_RUN}"`), NAMES],
    'sh -c': [withRun(`sh -c '${HARNESS_RUN}'`), NAMES],
    timeout: [withRun(`timeout 60 ${HARNESS_RUN}`), NAMES],
    env: [withRun(`env ${HARNESS_RUN}`), NAMES],
    'a wrapper after a cd into the harness directory': [withRun('cd tools/slice16-harness && timeout 60 node --test'), INSIDE],
    'a wrapper with the harness as working directory': [change(PATCHED, RUN_LINE, '        working-directory: tools/slice16-harness\n        run: timeout 60 node --test'), INSIDE],
    'a script run from the harness directory': [change(PATCHED, RUN_LINE, '        working-directory: tools/slice16-harness\n        run: ./run-all.sh'), INSIDE],
    // from the root, a bare `node --test` discovers every test file, the six among them
    'a wrapper around a bare node --test at the root': [withRun('timeout 600 node --test'), WRAPS],
    'a wrapper around npm test': [withRun('timeout 600 npm test'), WRAPS],
    'a glob that reaches the files': [withRun('prettier --check tools/*/test/*.mjs'), /^the argument tools\/\*\/test\/\*\.mjs reaches harness files/],
    'node on one test file, no --test': [withRun('node tools/slice16-harness/test/grade.test.mjs'), /^node runs a script with the harness named/],
    'node --check': [withRun('node --check tools/slice16-harness/test/*.test.mjs'), /^node runs a script with the harness named/],
    'npm install in the harness directory': [withRun('cd tools/slice16-harness && npm ci'), /^an npm install that names the harness$/],
    yarn: [withRun('yarn test'), /^yarn runs scripts this tool does not read$/],
    make: [withRun('make test'), /^make runs scripts this tool does not read$/],
    'the path resolved from the wrong directory (step)': [change(PATCHED, RUN_LINE, `        working-directory: mcp\n${RUN_LINE}`), /^names the harness, but run from mcp the path resolves to mcp\/tools\/slice16-harness\/test\/\*\.test\.mjs, which is outside tools\/slice16-harness$/],
    'the path resolved from the wrong directory (cd)': [withScript(['cd mcp', HARNESS_RUN]), /^names the harness, but run from mcp the path resolves to /],
    // npm hands what follows -- to the script: here that adds a harness file to `node --test tests/*.test.mjs`
    'a harness file passed through npm test --': [withRun('npm test -- tools/slice16-harness/test/grade.test.mjs'), /^the script names the harness and no launch of harness files could be resolved in it$/],
  };
  for (const [name, [wf, why]] of Object.entries(cases)) {
    const r = census(wf);
    assert.equal(r.harness.state, 'UNDECIDED', name);
    assert.equal(K.exitCode(r), 2, name);
    assert.equal(r.harness.reached, 0, name);
    assert.equal(r.notUnderstood.length, 1, name);
    assert.equal(r.notUnderstood[0].job, 'mcp', name);
    assert.match(r.notUnderstood[0].why, why, name);
  }
});

test('commands that could empty the launch before it runs leave it unclear', () => {
  // Measured on Node 22.23.5 and 24.23.0: node --test with a pattern that matches no file runs 0 tests and exits 0.
  all({
    'rm -rf tools': withScript(['rm -rf tools', HARNESS_RUN]),
    'mv tools elsewhere': withScript(['mv tools t2', HARNESS_RUN]),
    'find . -delete': withScript(["find . -name '*.mjs' -delete", HARNESS_RUN]),
    'git checkout of another tree': withScript(['git checkout HEAD~1', HARNESS_RUN]),
    'git clean': withScript(['git clean -fdx', HARNESS_RUN]),
    'rm of a file inside the harness directory, by a glob that does not name it': withScript(['rm -f tools/*/mcp-client.mjs', HARNESS_RUN]),
    'rm with ** in the path': withScript(['rm -rf **/test', HARNESS_RUN]),
    'rm with ** in a segment that does not reach mcp/': withScript(['rm -rf t**/test', HARNESS_RUN]),
    'an archive unpacked in tools/': withScript(['cd tools', 'tar -xzf ../vendor.tgz', 'node --test slice16-harness/test/*.test.mjs']),
    'an archive unpacked over the tree': withScript(['tar -xzf vendor.tgz', HARNESS_RUN]),
    'a path given as the value of an option': withScript(['rsync -a --delete --exclude=x src/ --target-dir=tools', HARNESS_RUN]),
    'a path given as the value of a name': withScript(['dd if=seed.bin of=tools', HARNESS_RUN]),
    'targets handed over by xargs': withScript(['xargs rm -f', HARNESS_RUN]),
    'in an earlier step of the job': change(PATCHED, '        run: npm --prefix mcp ci', '        run: rm -rf *'),
    'a write to $GITHUB_ENV in an earlier step': change(PATCHED, '        run: npm --prefix mcp ci', '        run: echo "NODE_OPTIONS=--test-only" >> "$GITHUB_ENV"'),
  }, 'UNDECIDED', (r, name) => assert.equal(r.harness.reached, 6, name));
  // the same commands aimed elsewhere, or in another job, change nothing
  all({
    'rm of a directory the harness is not in': withScript(['rm -rf docs/tmp', HARNESS_RUN]),
    'rm of a sibling of the harness directory': withScript(['rm -rf tools/audit', HARNESS_RUN]),
    'a directory made elsewhere': withScript(['mkdir -p out/logs', HARNESS_RUN]),
    'git with a subcommand that leaves the tree alone': withScript(['git log -1', HARNESS_RUN]),
    'in another job': change(PATCHED, '        run: npx tsc --noEmit', '        run: rm -rf tools'),
    'after the launch, in the same script': withScript([HARNESS_RUN, 'rm -rf tools']),
  }, 'CLOSED');
});

test('a program the tool does not know, before the launch in the same job, leaves the launch unclear', () => {
  // A list of programs that delete files can never be complete. So the question is asked the other way round: a
  // launch is clean only if every command before it in its job is one the tool follows, or knows to leave files alone.
  const step = (run) => between(`      - run: ${run}`);
  const NOT_A_PROGRAM = 'is not a program this tool knows', A_SCRIPT = 'runs a script this tool has not followed';
  const cases = {
    'zip -r out.zip docs': NOT_A_PROGRAM,
    'npx eslint src': NOT_A_PROGRAM,
    'corepack enable': NOT_A_PROGRAM,
    'pip install -r tools/requirements.txt': NOT_A_PROGRAM,
    'npx echo hello': NOT_A_PROGRAM, // behind npx, `echo` is a package of that name, not the shell's
    'npx rm -rf docs/tmp': 'is a package run under the name of a system program',
    // a quiet program is the system's only while nothing has changed how programs are found
    'PATH=./ci/bin ls': 'sets PATH, which changes how commands are found or run',
    'env PATH=./ci/bin ls': 'sets PATH, which changes how commands are found or run',
    'PATH=./ci/bin npm ci': 'sets PATH, which changes how commands are found or run', // the same in front of a command the tool follows
    'sudo apt-get install -y jq': NOT_A_PROGRAM,
    './ci/prepare.sh': A_SCRIPT,
    'bash ci/prepare.sh': A_SCRIPT,
    'python3 tools/prepare.py': A_SCRIPT,
    'node tools/ci/tidy.mjs': A_SCRIPT,
    'node scripts/bake-provenance.mjs': A_SCRIPT, // from the root this is not the file read by hand, which is mcp/scripts/...
    'git gc': 'is a git command this tool does not know to leave the tree alone',
    'npx tsc -p tsconfig.json': 'writes and removes files where its configuration says, which this tool does not read',
  };
  const rootPackage = (scripts) => { const pkg = JSON.parse(table['package.json']); Object.assign(pkg.scripts, scripts); return JSON.stringify(pkg); };
  for (const [run, why] of Object.entries(cases)) {
    const r = census(step(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.reached, 6, run);
    assert.equal(r.harness.gated, 0, run);
    assert.deepEqual(r.notUnderstood, [], run);
    assert.deepEqual(r.harness.files[0].by[0].issues, [
      { kind: 'unclear', text: `an earlier command in this job (:124 ${run} ${why}) may move or remove files the launch needs` },
      { kind: 'unclear', text: `the MCP build earlier in the job is not guaranteed: a command this tool does not follow (:124 ${run}) ${why}, and may have made, changed or removed a build` },
    ], run);
    assert.equal(r.mcp.state, 'CLOSED', `${run}: the MCP suite ran before it`);
    const text = K.report(r, {});
    assert.ok(text.includes(`  :124  ${run}   (`) && text.includes(`not known: ${why}`), run);
    assert.match(text, /^ {2}"not known" is a command or action this tool cannot say leaves files alone: a launch after one, in the same job, is marked unclear$/m, run);
  }
  // the same inside a script: a name given to other code, or a search path changed, before a program the tool would know
  for (const [lines, why] of [[['function echo { rm -rf tools; }', 'echo hi'], 'function echo { rm -rf tools is not a program this tool knows'],
    [['alias ls="rm -rf tools"', 'ls'], 'alias ls="rm -rf tools" is not a program this tool knows'],
    [['export PATH=./ci/bin:/usr/bin', 'ls'], 'export PATH=./ci/bin:/usr/bin sets PATH, which changes how commands are found or run'],
    [["trap 'rm -rf tools' EXIT"], "trap 'rm -rf tools' EXIT is not a program this tool knows"]]) {
    const x = census(between(['      - run: |', ...lines.map((l) => `          ${l}`)].join('\n')));
    assert.equal(x.harness.state, 'UNDECIDED', lines[0]);
    assert.deepEqual(x.notUnderstood, [], lines[0]);
    assert.ok(reasons(x).includes(`an earlier command in this job (:124 ${why}) may move or remove files the launch needs`), `${lines[0]}: ${reasons(x)}`);
  }
  // exporting a variable nothing reads for itself, and the usual `set` line, change nothing
  all({ export: between('      - run: |\n          set -euo pipefail\n          export FORCE_COLOR=1\n          echo ok') }, 'CLOSED');
  // in the same script as the launch, and through a package script
  let r = census(withScript(['zip -r out.zip docs', HARNESS_RUN]));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /an earlier command in this job \(:128 zip -r out\.zip docs is not a program this tool knows\)/);
  r = withFiles(step('npm run lint'), { 'package.json': rootPackage({ lint: 'eslint .' }) });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /an earlier command in this job \(:124 eslint \. is not a program this tool knows\)/);
  // Programs the tool knows: they read and print, or they write where their arguments say and those are elsewhere.
  all(Object.fromEntries(['echo just checking', 'echo rm -rf tools', 'ls -la', 'cat package.json', 'node --version', 'npm --version', 'npx tsc --noEmit', 'git log -1', 'git status',
    'test -f package.json', 'mkdir -p out', 'cp package.json out.json', 'env FOO=1 printenv FOO', 'sudo ls', 'sleep 1', 'exit 0'].map((run) => [run, step(run)])), 'CLOSED', (x, name) => {
    assert.ok(x.trusted.commands.filter((c) => c.line === 124).every((c) => c.known), name);
    assert.doesNotMatch(K.report(x, {}), /^ {2}:124 .*not known/m, name);
  });
  // after the launch, in another job, or with nothing launched, the same command changes no verdict
  all({
    'after the launch': change(PATCHED, '        run: npm --prefix mcp run eval', '        run: npx eslint src'),
    'in another job': change(PATCHED, '        run: npx tsc --noEmit', '        run: npx eslint src'),
  }, 'CLOSED');
  assert.equal(state(change(CI, '        run: npx tsc --noEmit', '        run: npx eslint src')), 'OPEN');
  // a remote action other than actions/checkout and actions/setup-node is code the tool does not read either
  r = census(between('      - uses: some/tidy-workspace@v1'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.notUnderstood, []);
  assert.deepEqual(r.harness.files[0].by[0].issues, [
    { kind: 'unclear', text: 'a remote action earlier in this job (:124 some/tidy-workspace@v1) is not one this tool reads: it may move or remove files the launch needs' },
    { kind: 'unclear', text: 'the MCP build earlier in the job is not guaranteed: a remote action (:124 some/tidy-workspace@v1) runs before it, and this tool does not read what it brings, changes or removes' },
  ]);
  assert.match(K.report(r, {}), /^ {2}remote actions: actions\/checkout@v4 \(5 steps\), actions\/setup-node@v4 \(5 steps\), some\/tidy-workspace@v1 \(1 step, not known\)$/m);
  assert.equal(state(change(PATCHED, '      - name: MCP eval\n', '      - uses: actions/upload-artifact@v4\n\n      - name: MCP eval\n')), 'CLOSED', 'after the launch');
});

test('code given on the command line, and a line the scanner cannot see into, are never taken on trust', () => {
  // The review's two: a step between the MCP build and the launch that deletes mcp/dist through a program on no
  // list of file commands. Both were CLOSED, with the command printed under "taken on trust".
  const step = (run) => between(`      - run: ${run}`);
  for (const [run, why] of [
    ['python3 -c "import shutil; shutil.rmtree(\'mcp/dist\')"', 'python3 runs code given on the command line, which this tool does not read'],
    ['node -e "require(\'fs\').rmSync(\'mcp/dist\',{recursive:true,force:true})"', 'node runs code given on the command line (-e), which this tool does not read'],
    ['node -p "process.version"', 'node runs code given on the command line (-p), which this tool does not read'],
    ['node --eval=1', 'node runs code given on the command line (--eval=1), which this tool does not read'],
    ['bash -c "rm -rf mcp/dist"', 'bash runs code given on the command line, which this tool does not read'],
    ['sh -ec "true"', 'sh runs code given on the command line, which this tool does not read'],
    ['bash -o pipefail -c "true"', 'bash runs code given on the command line, which this tool does not read'],
    ['node tools/slice20-research/overnight2/n5-flake/runner.mjs', 'runs tools/slice20-research/overnight2/n5-flake/runner.mjs, a file that itself carries a --test launch; this tool has no reader for it'],
    ['perl -e "unlink glob q(mcp/dist/*)"', 'perl runs code given on the command line, which this tool does not read'],
    ['sudo python3 -c "pass"', 'python3 runs code given on the command line, which this tool does not read'],
    ['bash', 'bash is given no script file: what it runs is not known'],
    ['node', 'node is given no script file: what it runs is not known'],
    ['docker run --rm -v .:/w alpine rm -rf /w/mcp/dist', 'docker runs commands in a container, which this tool does not follow'],
  ]) {
    for (const wf of [step(run), change(CI, '        run: npx tsc --noEmit', `        run: ${run}`)]) {
      const r = census(wf);
      assert.equal(r.harness.state, 'UNDECIDED', run);
      assert.equal(K.exitCode(r), 2, run);
      assert.deepEqual(r.notUnderstood.map((n) => n.why), [why], run);
    }
  }
  // eval, source and a variable in the place of the program run code from somewhere else
  for (const run of ['eval "$CLEANUP"', 'source ci/env.sh', '. ./ci/env.sh', '$TOOL --fix']) {
    const r = census(step(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(r.harness.reached, 6, run);
    assert.deepEqual(r.notUnderstood, [], run);
    assert.ok(reasons(r).includes(`an earlier command in this job (:124 ${run} runs code this tool does not read) may move or remove files the launch needs`), `${run}: ${reasons(r)}`);
  }
  // $( ), backticks, ( ) and a heredoc run commands the scanner does not tell apart from words
  for (const [run, what] of [['echo $(rm -rf tools)', 'a command substitution'], ['echo "`rm -rf tools`"', 'a command substitution'], ['(cd tools; ls)', 'a subshell or grouping ( )'],
    ['diff <(ls a) <(ls b)', 'a subshell or grouping ( )'], ['cat <<EOF', 'a heredoc (<<)']]) {
    const r = census(step(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(r.harness.reached, 6, run);
    assert.ok(reasons(r).includes(`stands on a line with ${what}, inside which this tool does not look) may move or remove files the launch needs`), `${run}: ${reasons(r)}`);
  }
  // a redirection writes a file: the null device and the runner's own files are not in the tree, a path the tool can
  // place is compared with the harness and with mcp/, and any other target is not known
  all({
    'npm ci > /dev/null 2>&1': step('npm ci > /dev/null 2>&1'),
    'echo ok >&2': step('echo ok >&2'),
    'echo done > build.log': step('echo done > build.log'),
    'ls -la &> listing.txt': step('ls -la &> listing.txt'),
    'echo "n=1" >> "$GITHUB_OUTPUT"': step('echo "n=1" >> "$GITHUB_OUTPUT"'),
    'echo "## ok" >> $GITHUB_STEP_SUMMARY': step('echo "## ok" >> $GITHUB_STEP_SUMMARY'),
    'a variable as an argument of a program that only prints': step('echo "$GITHUB_SHA"'),
    'a guard that only tests': between('      - run: |\n          if [ -n "$CI" ]; then\n            echo "on CI"\n          fi'),
  }, 'CLOSED');
  for (const [run, why] of [['echo x > "$OUT"', 'writes to a file this tool cannot place ($OUT)'], ['echo x > /tmp/x', 'writes to a file this tool cannot place (/tmp/x)'],
    ['echo x > mcp/dist/mcp/src/index.js', 'writes to mcp/dist/mcp/src/index.js: mcp/, something in it, or a directory above it'],
    ['ls > tools', 'writes to tools: the harness directory, something in it, or a directory above it']]) {
    const r = census(step(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.deepEqual(r.notUnderstood, [], run);
    assert.ok(reasons(r).includes(why), `${run}: ${reasons(r)}`);
  }
  // a redirection target is not an argument: the launch on the same line is still found, with its six files, and marked
  const r = census(withRun(`${HARNESS_RUN} > out.txt 2>&1`));
  assert.equal(r.harness.reached, 6);
  assert.deepEqual(r.notUnderstood, []);
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'unclear', text: 'a redirection (>)' }]);
  assert.deepEqual(K.analyse('npm ci 2>&1 | tee log.txt').lines[0].map((c) => c.words.map((w) => w.v)), [['npm', 'ci'], ['tee', 'log.txt']]);
  assert.deepEqual(K.analyse('a > b 2> c < d >> e').lines[0].map((c) => [c.words.map((w) => w.v), c.redirs.map((w) => w.redir + w.v)]), [[['a'], ['>b', '>c', '<d', '>e']]]);
});

// ---------------------------------------------------------------- R3, shells

// the mcp job on another runner: its runs-on line is the first one after the job's name and comment
function onRunner(label, wf = PATCHED) {
  const out = wf.replace(/(mcp \(build, test, eval\)\n(?: {4}#.*\n)*) {4}runs-on: ubuntu-latest\n/, (m, head) => `${head}    runs-on: ${label}\n`);
  assert.notEqual(out, wf, 'the mcp job had runs-on: ubuntu-latest');
  return out;
}

test('only bash and sh are followed; the default shell comes from the step, the job, the workflow, then runs-on', () => {
  all({
    'step shell: python': withStepKey('shell: python'),
    'step shell: pwsh': withStepKey('shell: pwsh'),
    'step shell: bash {0}, a custom line without -e': withStepKey('shell: bash {0}'),
    'job default shell': withJobKey('    defaults:\n      run:\n        shell: pwsh'),
    'workflow default shell': change(PATCHED, 'jobs:\n', 'defaults:\n  run:\n    shell: python\n\njobs:\n'),
    'runs-on: windows-latest, no shell': onRunner('windows-latest'),
    'runs-on: an expression': onRunner('${{ matrix.os }}'),
    'runs-on: a self-hosted runner': onRunner('[self-hosted, linux]'),
    'runs-on: a label this tool does not know': onRunner('big-box'),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.files[0].by[0].issues[0].kind, 'unclear', name);
    assert.deepEqual(r.notUnderstood, [], name);
  });
  assert.match(reasons(census(withStepKey('shell: python'))), /shell: python \(only bash and sh are followed\)/);
  assert.match(reasons(census(onRunner('windows-latest'))), /runs-on windows-latest: the default shell there is pwsh/);
  assert.match(reasons(census(onRunner('[self-hosted, linux]'))), /is not a GitHub-hosted Linux or macOS label, so the default shell is not known/);
  assert.match(reasons(census(onRunner('${{ matrix.os }}'))), /^unclear: runs-on is an expression \(\$\{\{ matrix\.os \}\}\), so the default shell is not known/);
  all({
    'a step shell overrides a job default': withStepKey('shell: bash', change(PATCHED, BUILD_STEP, `        shell: bash\n${BUILD_STEP}`).replace(MCP_HEAD, `${MCP_HEAD}\n    defaults:\n      run:\n        shell: pwsh`)),
    'a job default overrides a workflow default': withJobKey('    defaults:\n      run:\n        shell: bash', change(PATCHED, 'jobs:\n', 'defaults:\n  run:\n    shell: pwsh\n\njobs:\n')),
    'windows with an explicit bash on both steps': onRunner('windows-latest', withStepKey('shell: bash', change(PATCHED, BUILD_STEP, `        shell: bash\n${BUILD_STEP}`))),
    macos: onRunner('macos-14'),
    'a list of one hosted label': onRunner('[ubuntu-24.04]'),
  }, 'CLOSED');
  // R8 asks the same of the build step. With bash on the harness step alone, the build before it still ran under pwsh:
  // the launch itself is followed, and what keeps the verdict back is the build.
  const half = census(onRunner('windows-latest', withStepKey('shell: bash')));
  assert.equal(half.harness.state, 'UNDECIDED');
  assert.deepEqual(half.harness.files[0].by[0].issues, [{ kind: 'unclear', text: 'the MCP build earlier in the job is not guaranteed: runs-on windows-latest: the default shell there is pwsh, which this tool does not follow' }]);
});

// ---------------------------------------------------------------- R5, node options

test('node: an option the tool does not know to be harmless leaves the launch unclear, and is named', () => {
  const cases = {
    '--help': 'node --test --help tools/slice16-harness/test/*.test.mjs',
    '--test-name-pattern=ZZZ': 'node --test --test-name-pattern=ZZZ tools/slice16-harness/test/*.test.mjs',
    '--test-skip-pattern=.': 'node --test --test-skip-pattern=. tools/slice16-harness/test/*.test.mjs',
    '--test-skip-pattern': 'node --test --test-skip-pattern . tools/slice16-harness/test/*.test.mjs',
    '--test-only': 'node --test --test-only tools/slice16-harness/test/*.test.mjs',
    '--test-shard=2/2': 'node --test --test-shard=2/2 tools/slice16-harness/test/*.test.mjs',
    '--watch': 'node --test --watch tools/slice16-harness/test/*.test.mjs',
    '--': 'node --test -- tools/slice16-harness/test/*.test.mjs',
    '--experimental-default-type=commonjs': 'node --experimental-default-type=commonjs --test tools/slice16-harness/test/*.test.mjs',
  };
  for (const [opt, run] of Object.entries(cases)) {
    const r = census(withRun(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.reached, 6, run);
    assert.deepEqual(r.notUnderstood, [], run);
    assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'unclear', text: `the node option ${opt}, which this tool does not know to be harmless` }], run);
  }
  // --test has to be among the options before the first positional argument. After the script it is the script's;
  // after an option the tool does not know (-e and -r take a value, and the tool does not say which options do) it is not followed.
  for (const [run, why] of [['node tools/slice16-harness/test/grade.test.mjs --test', /a --test after the first positional argument, where node hands it to the script/],
    ['node tools/slice16-harness/test/*.test.mjs --test', /a --test after the first positional argument/],
    ['node -e 1 --test tools/slice16-harness/test/*.test.mjs', /a --test after the node option -e, which this tool does not know and which may take the next word as its value/],
    ['node -r ./setup.cjs --test tools/slice16-harness/test/*.test.mjs', /a --test after the node option -r, which this tool does not know/]]) {
    const r = census(withRun(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.reached, 0, run);
    assert.equal(r.notUnderstood.length, 1, run);
    assert.match(r.notUnderstood[0].why, why, run);
  }
  // an option after the first file is not node's either
  const late = census(withRun(`${HARNESS_RUN} --test-only`));
  assert.equal(late.harness.state, 'UNDECIDED');
  assert.match(reasons(late), /an option-like argument after the first file \(--test-only\)/);
  // arguments the tool cannot expand the way bash and node would are refused, not skipped and not guessed at
  for (const [run, why] of [['node --test /home/runner/work/a/a/tools/slice16-harness/test/*.test.mjs', 'an absolute or home path'], ['node --test tool[s]/slice16-harnes[s]/test/*.test.mjs', 'a [ ] glob'],
    ['node --test ~/tools/*/test/*.test.mjs', 'an absolute or home path'], ['node --test ../*/tools/*/test/*.test.mjs', 'a path that climbs out of the repository'],
    // bash expands {a..z} to 26 patterns, four of which match the six files; read as a list it would match none
    ['node --test tools/slice16-harness/test/{a..z}*.test.mjs', 'a {a..b} sequence'], ['node --test tools/slice16-harness/test/{grade}.test.mjs', 'braces that are not a list'],
    ['node --test "tools/slice16-harness/test/!(x).test.mjs"', 'a character this tool does not expand'], ['node --test "tools/slice16-harness/test/grade test.mjs"', 'a character this tool does not expand']]) {
    const r = census(withRun(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(r.notUnderstood.length, 1, run);
    assert.ok(r.notUnderstood[0].why.startsWith('a node --test argument this tool cannot expand: ') && r.notUnderstood[0].why.endsWith(`(${why})`), `${run}: ${r.notUnderstood[0].why}`);
  }
  // an unquoted ** is not the ** that node would expand
  assert.match(reasons(census(withRun('node --test tools/**/*.test.mjs'))), /an unquoted \*\* \(tools\/\*\*\/\*\.test\.mjs\), which bash reads as \*/);
  assert.equal(state(withRun('node --test "tools/**/*.test.mjs"')), 'CLOSED');
});

test('node: an option that takes a value takes the next word, whatever that word is', () => {
  // The review's case: `node --test --test-reporter tools/slice16-harness/test/*.test.mjs`. The tool took the unexpanded
  // glob for the reporter's name, read the rest as a bare `node --test`, and answered CLOSED, 6 of 6. Measured on Node
  // 22.23.5 and 24.23.0 in a built clone: the shell expands the glob and node takes the first file as the value.
  //   --test-reporter <glob>      exit 7, none of the six run
  //   --import <glob>             exit 1, five test files, none passing
  //   --test-concurrency <glob>   exit 0, five of the six run
  //   --test-timeout <glob>       exit 0, five of the six run
  const GLOB = 'tools/slice16-harness/test/*.test.mjs';
  const TAKES = (opt, how, v, why) => `the node option ${opt} takes ${how} as its value, and that (${v}) ${why}`;
  const A_GLOB = 'is a glob or a brace list, of which node takes one match as the value and the rest as files';
  const cases = {
    [`node --test --test-reporter ${GLOB}`]: TAKES('--test-reporter', 'the next word', GLOB, A_GLOB),
    [`node --test --import ${GLOB}`]: TAKES('--import', 'the next word', GLOB, A_GLOB),
    [`node --test --require ${GLOB}`]: TAKES('--require', 'the next word', GLOB, A_GLOB),
    [`node --test --loader ${GLOB}`]: TAKES('--loader', 'the next word', GLOB, A_GLOB),
    [`node --test --test-concurrency ${GLOB}`]: TAKES('--test-concurrency', 'the next word', GLOB, A_GLOB),
    [`node --test --test-timeout ${GLOB}`]: TAKES('--test-timeout', 'the next word', GLOB, A_GLOB),
    [`node --test --test-reporter-destination ${GLOB}`]: TAKES('--test-reporter-destination', 'the next word', GLOB, A_GLOB),
    [`node --test --test-reporter "${GLOB}"`]: TAKES('--test-reporter', 'the next word', GLOB, A_GLOB),
    [`node --test --import=tools/*/setup.mjs ${GLOB}`]: TAKES('--import', 'what follows the =', 'tools/*/setup.mjs', A_GLOB),
    [`node --test --import tools/slice16-harness/test/{grade,grader}.test.mjs ${GLOB}`]: TAKES('--import', 'the next word', 'tools/slice16-harness/test/{grade,grader}.test.mjs', A_GLOB),
    // one of the six as the value: node preloads it and does not run it as a test file
    [`node --test --import tools/slice16-harness/test/grade.test.mjs ${GLOB}`]: TAKES('--import', 'the next word', 'tools/slice16-harness/test/grade.test.mjs', 'is one of the test files'),
    [`node --test --test-reporter --test-force-exit ${GLOB}`]: TAKES('--test-reporter', 'the next word', '--test-force-exit', 'is itself written as an option'),
    [`node --test --import "$SETUP" ${GLOB}`]: TAKES('--import', 'the next word', '$SETUP', 'holds a $, a backtick or a backslash'),
    [`node --test --test-reporter= ${GLOB}`]: TAKES('--test-reporter', 'what follows the =', '', 'is empty'),
    [`node --test --test-timeout=soon ${GLOB}`]: TAKES('--test-timeout', 'what follows the =', 'soon', 'is not a whole number above zero'),
    [`node --test --test-concurrency 0 ${GLOB}`]: TAKES('--test-concurrency', 'the next word', '0', 'is not a whole number above zero'),
    [`node --test --test-reporter-destination tools ${GLOB}`]: TAKES('--test-reporter-destination', 'the next word', 'tools', 'is a file the reporter writes, in or above the harness directory or mcp/'),
    [`node --test --test-reporter-destination=mcp/dist/mcp/src/index.js ${GLOB}`]: TAKES('--test-reporter-destination', 'what follows the =', 'mcp/dist/mcp/src/index.js', 'is a file the reporter writes, in or above the harness directory or mcp/'),
    [`node --test --test-reporter-destination /tmp/report.xml ${GLOB}`]: TAKES('--test-reporter-destination', 'the next word', '/tmp/report.xml', 'is a file this tool cannot place'),
    [`node --test ${GLOB} --test-reporter`]: 'an option-like argument after the first file (--test-reporter)',
  };
  for (const [run, why] of Object.entries(cases)) {
    const r = census(withRun(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.gated, 0, run);
    const said = [...new Set(r.harness.files.flatMap((f) => f.by.flatMap((b) => b.issues.map((i) => i.text))))].concat(r.notUnderstood.map((n) => n.why));
    assert.ok(said.some((t) => t.includes(why)), `${run}: ${said.join(' | ')}`);
  }
  // the option at the very end has no value at all
  assert.match(reasons(census(withRun('cd tools/slice16-harness && node --test --test-reporter'))), /the node option --test-reporter with no value/);
  // values of the ordinary kind, written either way
  all(Object.fromEntries([`node --test --test-reporter spec ${GLOB}`, `node --test --test-reporter=dot --test-reporter-destination=stdout ${GLOB}`, `node --test --test-timeout 120000 --test-concurrency=2 ${GLOB}`,
    `node --test --test-reporter junit --test-reporter-destination report.xml ${GLOB}`].map((run) => [run, withRun(run)])), 'CLOSED');
});

test('node: a module node is told to load, and that nobody read, leaves the launch unclear', () => {
  // The last review round's case. Measured on Node 22.23.5 and 24.23.0 with a test file that always fails:
  //   node --test failer.test.mjs                              exit 1
  //   node --import ./exit0.mjs --test failer.test.mjs         exit 0   (the preload calls process.exit(0))
  //   node --test --test-reporter ./rep.mjs failer.test.mjs    exit 0   (the reporter exits 0 on the first failure)
  const GLOB = 'tools/slice16-harness/test/*.test.mjs';
  const LOADS = (opt, v) => `the node option ${opt} loads a module (${v}) into each test process before the tests, and this tool does not read it`;
  const cases = {
    [`node --import ./ci/setup.mjs --test ${GLOB}`]: LOADS('--import', './ci/setup.mjs'),
    [`node --test --import=./ci/setup.mjs ${GLOB}`]: LOADS('--import', './ci/setup.mjs'),
    [`node --require ./ci/hook.cjs --test ${GLOB}`]: LOADS('--require', './ci/hook.cjs'),
    [`node --loader ./ci/loader.mjs --test ${GLOB}`]: LOADS('--loader', './ci/loader.mjs'),
    [`node --test --test-reporter ./ci/reporter.mjs ${GLOB}`]: 'the node option --test-reporter names a module (./ci/reporter.mjs) that this tool does not read',
  };
  for (const [run, why] of Object.entries(cases)) {
    const r = census(withRun(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.reached, 6, run);
    assert.equal(r.harness.gated, 0, run);
    assert.deepEqual(r.notUnderstood, [], run);
    assert.ok(r.harness.files.every((f) => f.by[0].issues.some((i) => i.kind === 'unclear' && i.text === why)), `${run}: ${reasons(r)}`);
  }
  // node's own reporters are names, not modules
  for (const name of ['spec', 'tap', 'dot', 'junit', 'lcov']) assert.equal(state(withRun(`node --test --test-reporter ${name} ${GLOB}`)), 'CLOSED', name);
});

// ---------------------------------------------------------------- R1b, working directories

const HARNESS_WD = '        working-directory: tools/slice16-harness';
// the patched mcp job with the launch written relative to the harness directory, and every other step pinned to the root
const relative = () => {
  let wf = withRun('node --test test/*.test.mjs');
  for (const run of ['npm ci', 'npm --prefix mcp ci', 'npm --prefix mcp test', 'npm --prefix mcp run eval', 'node mcp/scripts/assert-eval-pass.mjs mcp/eval/slice15-eval-report.json --fresh']) {
    const parts = wf.split(`        run: ${run}\n`);
    wf = parts.slice(0, -1).join(`        run: ${run}\n`) + `        working-directory: .\n        run: ${run}\n` + parts[parts.length - 1];
  }
  return wf;
};

test('defaults.run.working-directory is read at workflow and job level; the nearest one wins', () => {
  // the review's case: a job default of mcp moves the unchanged run line to mcp/tools/..., where nothing matches
  let r = census(withJobKey('    defaults:\n      run:\n        working-directory: mcp'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.harness.reached, 0);
  assert.ok(r.notUnderstood.some((n) => /names the harness, but run from mcp the path resolves to mcp\/tools\/slice16-harness\/test\/\*\.test\.mjs/.test(n.why)));
  // without the default the relative line launches nothing: this is the control for the cases below
  r = census(relative());
  assert.equal(r.harness.state, 'OPEN');
  assert.deepEqual(r.notUnderstood, []);
  // job default; workflow default; workflow default overridden by the other jobs' own defaults
  const jobDefault = '    defaults:\n      run:\n        working-directory: tools/slice16-harness';
  r = census(withJobKey(jobDefault, relative()));
  assert.equal(r.harness.state, 'CLOSED', reasons(r));
  assert.equal(r.harness.gated, 6);
  let wfDefault = change(relative(), 'jobs:\n', 'defaults:\n  run:\n    working-directory: tools/slice16-harness\n\njobs:\n');
  for (const id of ['typecheck', 'build', 'golden-numbers', 'full-tests']) wfDefault = change(wfDefault, `\n  ${id}:\n`, `\n  ${id}:\n    defaults:\n      run:\n        working-directory: .\n`);
  r = census(wfDefault);
  assert.equal(r.harness.state, 'CLOSED', reasons(r));
  assert.equal(r.mcp.state, 'CLOSED');
  assert.deepEqual(r.runKeys, { inText: 18, placed: 18, steps: 13, underDefaults: 5 });
  // a job default beats the workflow default (from mcp/, test/*.test.mjs matches nothing: the files there are .ts); a step value beats both
  r = census(withJobKey('    defaults:\n      run:\n        working-directory: mcp', wfDefault));
  assert.equal(r.harness.state, 'OPEN');
  assert.deepEqual(r.jobs[4].runs.map((x) => x.workingDirectory), ['.', '.', '.', 'mcp', '.', '.']);
  r = census(change(withJobKey('    defaults:\n      run:\n        working-directory: mcp', wfDefault), '        run: node --test test/*.test.mjs', `${HARNESS_WD}\n        run: node --test test/*.test.mjs`));
  assert.equal(r.harness.state, 'CLOSED', reasons(r));
  // The one-line form of the review (the default added, the run line made relative, nothing else touched)
  // is not CLOSED: the default also moves `npm --prefix mcp test`, which then looks for
  // tools/slice16-harness/mcp/package.json. Measured in a clone: npm exits 254, ENOENT. It is not OPEN either.
  r = census(withJobKey(jobDefault, withRun('node --test test/*.test.mjs')));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.harness.reached, 6);
  assert.ok(r.notUnderstood.some((n) => /tools\/slice16-harness\/mcp\/package\.json could not be read/.test(n.why)));
  // a working directory the tool cannot resolve: nothing run from it is placed, whether or not the line names the harness
  for (const wd of ['${{ env.DIR }}', '/home/runner/work/aster/aster/tools/slice16-harness', '..']) {
    for (const run of [HARNESS_RUN, 'node --test']) {
      r = census(change(PATCHED, RUN_LINE, `        working-directory: ${wd}\n        run: ${run}`));
      assert.equal(r.harness.state, 'UNDECIDED', `${wd}: ${run}`);
      assert.equal(r.harness.reached, 0, `${wd}: ${run}`);
      assert.match(r.notUnderstood[0].why, /runs in a directory this tool cannot resolve/, `${wd}: ${run}`);
    }
  }
});

// ---------------------------------------------------------------- R1, what the parser will not guess

test('YAML the reader cannot place is not understood, with its line, and the verdict is UNDECIDED', () => {
  const extraJob = (body) => `${PATCHED}\n  extra:\n${body}`;
  const cases = {
    'flow-style steps': [extraJob(`    runs-on: ubuntu-latest\n    steps: [{run: "${HARNESS_RUN}"}]\n`), /steps: written flow-style/, 138],
    'flow-style steps, unpatched': [`${CI}\n  extra:\n    runs-on: ubuntu-latest\n    steps: [{run: "${HARNESS_RUN}"}]\n`, /steps: written flow-style/, 132],
    'a flow-style step': [extraJob(`    runs-on: ubuntu-latest\n    steps:\n      - {run: "${HARNESS_RUN}"}\n`), /a step written flow-style/, 139],
    'a flow-style job': [extraJob('').replace('  extra:\n', `  extra: {runs-on: ubuntu-latest, steps: [{run: "${HARNESS_RUN}"}]}\n`), /a job written flow-style/, 136],
    'flow-style jobs': [`on: push\njobs: {a: {runs-on: ubuntu-latest, steps: [{run: "${HARNESS_RUN}"}]}}\n`, /jobs: written flow-style/, 2],
    'an anchor': [change(PATCHED, STEP_HEAD, '      - &h\n        name: Slice 16 harness tests'), /a YAML anchor \(&\)/, 124],
    'an anchor on a value': [withStepKey('env: &e\n          A: b'), /a YAML anchor \(&\)/, 128],
    'an alias': [withStepKey('env: *common'), /a YAML alias \(\*\)/, 128],
    'a merge key': [withStepKey('<<: *common'), /a YAML merge key/, 128],
    'a tag': [withRun(`!!str ${HARNESS_RUN}`), /a YAML tag/, 128],
    'a second document': [`${PATCHED}---\njobs: {}\n`, /a second YAML document/, 135],
    'tab indentation': [change(PATCHED, RUN_LINE, `\t${RUN_LINE.trim()}`), /tab indentation/, 128],
    'a tab after the colon': [withRun(`\t${HARNESS_RUN}`), /a tab where a value should start/, 128],
    'a value continued on the next line': [change(PATCHED, RUN_LINE, '        run: node --test\n          tools/slice16-harness/test/*.test.mjs'), /a value continued on the next line/, 129],
    'a quoted value continued on the next line': [change(PATCHED, RUN_LINE, '        run: "node --test\n          tools/slice16-harness/test/*.test.mjs"'), /a quoted value that does not close on its line/, 128],
    'a quoted key': [change(PATCHED, RUN_LINE, `        "run": ${HARNESS_RUN}`), /a quoted key/, 128],
    'the same key twice': [change(PATCHED, RUN_LINE, `        run: echo first\n${RUN_LINE}`), /the key "run" appears twice/, 129],
    'an unknown workflow key': [change(PATCHED, 'jobs:\n', 'include: other.yml\n\njobs:\n'), /a workflow key this tool does not know \("include"\)/, 17],
    'an unknown job key': [withJobKey('    snapshot: true'), /a job key this tool does not know \("snapshot"\)/, 98],
    'an unknown step key': [withStepKey('run-if: always'), /a step key this tool does not know \("run-if"\)/, 128],
    'a misspelled step key': [change(PATCHED, RUN_LINE, `        runs: ${HARNESS_RUN}`), /a step key this tool does not know \("runs"\)/, 128],
    'a reusable workflow': [extraJob('    uses: ./.github/workflows/harness.yml\n'), /a job that calls a reusable workflow/, 137],
    'a job container': [withJobKey('    container: node:24'), /a job container:/, 98],
    'job services': [withJobKey('    services:\n      db:\n        image: postgres'), /a job services:/, 98],
    'a local action': [change(PATCHED, RUN_LINE, '        uses: ./.github/actions/harness'), /a local action/, 124],
    'a docker action': [change(PATCHED, RUN_LINE, '        uses: docker://node:24'), /a docker action/, 124],
    'a remote action handed the harness path': [change(PATCHED, RUN_LINE, '        uses: some/test-action@v1\n        with:\n          files: tools/slice16-harness/test/*.test.mjs'), /a remote action that is handed the harness path/, 124],
    'a step with both uses and run': [withStepKey('uses: actions/setup-node@v4'), /a step with both uses: and run:/, 124],
    'a step with neither': [change(PATCHED, RUN_LINE, '        id: nothing'), /a step with neither run: nor uses:/, 124],
    'a list item where a key belongs': [withJobKey('    - stray'), /a list item where a key was expected/, 98],
    'a line that is not key: value': [withJobKey('    just some words'), /not a "key: value" line/, 98],
    'a run: under with:, which only the raw count sees': [change(PATCHED, RUN_LINE, `        uses: some/shell-action@v1\n        with:\n          run: ${HARNESS_RUN}`), /a run: key the parser did not place: the text has 13 run: keys outside comments and block scalars; the parser placed 12 \(12 in steps, 0 under defaults:\)/, 130],
  };
  for (const [name, [wf, why, line]] of Object.entries(cases)) {
    const r = census(wf);
    assert.equal(r.harness.state, 'UNDECIDED', name);
    assert.equal(r.mcp.state, 'UNDECIDED', `${name}: R0 holds for the MCP suite too`);
    assert.equal(K.exitCode(r), 2, name);
    const hit = r.notUnderstood.find((n) => why.test(n.why));
    assert.ok(hit, `${name}: ${r.notUnderstood.map((n) => `${n.where} ${n.why}`).join(' | ')}`);
    assert.equal(hit.where, `.github/workflows/ci.yml:${line}`, name);
    assert.match(K.report(r, {}), /^UNDECIDED: \d+ things? in the workflow or its scripts (was|were) not understood \(listed above\); read by hand\.$/m, name);
  }
  // R0: one thing not understood anywhere outweighs a clean launch somewhere else
  const r = census(change(PATCHED, '  typecheck:\n    name: tsc --noEmit', '  typecheck:\n    name: tsc --noEmit\n    snapshot: true'));
  assert.equal(r.harness.gated, 6);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.harness.reason, 'not-understood');
  assert.equal(r.notUnderstood.length, 1);
});

test('the run: count from the raw text is a second, independent reading', () => {
  assert.deepEqual(K.runKeyLines(CI), [32, 35, 51, 54, 73, 91, 94, 116, 119, 122, 125, 128]);
  // comments and block scalar bodies are not counted; flow mappings are
  assert.deepEqual(K.runKeyLines(['# run: a', 'x:', '  - run: |', '      run: inside the script', '    name: "run: in a name"', '  - {name: x, run: b}', '  - name: y # run: c', 'defaults:', '  run:', '    shell: bash'].join('\n')), [3, 6, 9]);
});

test('the YAML reader: block scalars, comments, flush lists, and what it reports instead of guessing', () => {
  const wf = K.parseWorkflow(['name: x', 'on: push', 'jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '    - name: one', '      run: |', '        echo 1   # not a comment to YAML, kept',
    '        echo 2', '    - run: echo "# not a comment"   # a comment', '  b:', '    runs-on: ubuntu-latest', '    if: false', '    steps:', '      - uses: actions/checkout@v4', '        with:', '          fetch-depth: 0', '      - run: >', '          echo', '          folded', ''].join('\n'));
  assert.deepEqual(wf.notUnderstood, []);
  assert.deepEqual(wf.jobs.map((j) => j.id), ['a', 'b']);
  assert.equal(wf.jobs[0].steps[0].run, 'echo 1   # not a comment to YAML, kept\necho 2');
  assert.equal(wf.jobs[0].steps[1].run, 'echo "# not a comment"');
  assert.equal(wf.jobs[1].if, 'false');
  assert.equal(wf.jobs[1].steps[0].uses, 'actions/checkout@v4');
  assert.equal(wf.jobs[1].steps[1].run, 'echo folded');
  const odd = K.parseWorkflow('on: push\njobs:\n  not a job id\n');
  assert.deepEqual(odd.notUnderstood, [{ line: 3, text: 'not a job id', why: 'not a "key: value" line' }]);
  // In YAML a space and a # end an unquoted value, wherever the quote marks are; PyYAML reads this one as `echo "a`
  assert.equal(K.parseWorkflow('on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "a #b"\n').jobs[0].steps[0].run, 'echo "a');
  const y = K.readYaml("a: 'it''s'\nb: \"x\\ty\\\"z\"\nc: [p, 'q r', \"s\"]\nd:\n- 1\n- 2\ne: |\n  line 1\n\n  line 3\nf: plain # c\n");
  assert.deepEqual(y.problems, []);
  assert.deepEqual(y.root.entries.map((e) => [e.key, e.node.type, e.node.value ?? e.node.raw ?? e.node.items.map((i) => i.value)]),
    [['a', 'scalar', "it's"], ['b', 'scalar', 'x\ty"z'], ['c', 'flow', "[p, 'q r', \"s\"]"], ['d', 'seq', ['1', '2']], ['e', 'scalar', 'line 1\n\nline 3'], ['f', 'scalar', 'plain']]);
});

// ---------------------------------------------------------------- env

test('variables that node, npm and bash read for themselves leave a launch unclear, wherever they are set', () => {
  // Measured on Node 22.23.5 and 24.23.0: with NODE_OPTIONS=--test-only, or NODE_TEST_CONTEXT=child, a file whose test fails exits 0.
  all({
    'step env': withStepKey('env:\n          NODE_OPTIONS: --test-only'),
    'job env': withJobKey('    env:\n      NODE_TEST_CONTEXT: child'),
    'workflow env': change(PATCHED, 'jobs:\n', 'env:\n  NODE_OPTIONS: --test-name-pattern=ZZZ\n\njobs:\n'),
    'npm config': withJobKey('    env:\n      npm_config_ignore_scripts: true'),
    PATH: withStepKey('env:\n          PATH: /opt/fake'),
    'BASH_ENV': withJobKey('    env:\n      BASH_ENV: ./ci/profile.sh'),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.match(reasons(r), /unclear: the (step|job|workflow) env sets /, name);
  });
  // an env the tool cannot read the names of
  const flow = census(withStepKey('env: {NODE_OPTIONS: --test-only}'));
  assert.equal(flow.harness.state, 'UNDECIDED');
  assert.match(flow.notUnderstood[0].why, /env is not a block mapping, so its variable names were not read/);
});

// ---------------------------------------------------------------- R10, the report and what is taken on trust

test('the report names what is taken on trust, and a script the tool can read is read', () => {
  const r = census(CI);
  assert.deepEqual([...new Set(r.trusted.commands.map((c) => c.text))], ['npm ci', 'node tools/setup-hooks.mjs', 'npx tsc --noEmit', 'vite build', 'npm --prefix mcp ci', 'tsc -p .', 'node scripts/bake-provenance.mjs',
    'tsc --target ES2022 --lib ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --skipLibCheck --strict --rootDir . --outDir dist eval/run-eval.ts', 'node dist/eval/run-eval.js',
    'node mcp/scripts/assert-eval-pass.mjs mcp/eval/slice15-eval-report.json --fresh']);
  assert.deepEqual([...new Set(r.trusted.actions.map((a) => a.uses))], ['actions/checkout@v4', 'actions/setup-node@v4']);
  assert.equal(r.trusted.actions.length, 10);
  const text = K.report(r, {});
  assert.match(text, /^taken on trust: not followed, and treated as not launching the harness and as letting the job go on$/m);
  assert.match(text, /^ {2}:32 :51 :91 :116 {2}npm ci$/m);
  assert.match(text, /^ {2}:35 {2}npx tsc --noEmit$/m);
  assert.match(text, /^ {2}:32 :51 :91 :116 {2}\[package\.json "prepare"\] node tools\/setup-hooks\.mjs {3}\(an install script, run by npm ci; script not read; read by hand at 50272cc: it sets git core\.hooksPath and writes no file in the working tree\)$/m);
  assert.match(text, /^ {2}:122 {2}\[mcp\/package\.json "build"\] tsc -p \. {3}\(the MCP build: taken to write mcp\/dist, as mcp\/tsconfig\.json directs\)$/m);
  assert.match(text, /^ {2}:122 {2}\[mcp\/package\.json "postbuild"\] node scripts\/bake-provenance\.mjs {3}\(script not read; read by hand at 50272cc: it adds files under mcp\/dist\/mcp\/src\/generated and removes only its own repo-assets directory there\)$/m);
  assert.match(text, /^ {2}:54 {2}\[package\.json "build"\] vite build {3}\(not known: is not a program this tool knows\)$/m);
  assert.match(text, /^ {2}remote actions: actions\/checkout@v4 \(5 steps\), actions\/setup-node@v4 \(5 steps\)$/m);
  assert.match(text, /^ {2}not read: the test files a launch runs, what a script that was read goes on to import, and what npm installs$/m);
  // which of them the tool knows to leave files alone: the others are marked, and matter only to a launch after them in their job
  assert.deepEqual([...new Set(r.trusted.commands.filter((c) => !c.known).map((c) => c.text))], ['vite build',
    'tsc --target ES2022 --lib ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --skipLibCheck --strict --rootDir . --outDir dist eval/run-eval.ts', 'node dist/eval/run-eval.js',
    'node mcp/scripts/assert-eval-pass.mjs mcp/eval/slice15-eval-report.json --fresh']);
  // the four files relied on without being followed, each compared by blob id with the file read by hand
  assert.match(text, /^read by hand at 50272cc, and relied on only while each is that same file \(git blob id\)$/m);
  for (const x of K.READ_BY_HAND) assert.ok(text.includes(`\n  ${x.path}  ${x.blob.slice(0, 7)}  same   ${x.says}\n`), x.path);
  assert.equal(K.READ_BY_HAND.length, 5);
  // a module node is told to load before the tests is listed here, because it is code nobody read; the launch is unclear
  const pre = census(withRun('node --import ./ci/setup.mjs --require=./ci/hook.cjs --test tools/slice16-harness/test/*.test.mjs'));
  assert.equal(pre.harness.state, 'UNDECIDED');
  assert.deepEqual(pre.trusted.commands.filter((c) => c.line === 128).map((c) => [c.text, c.note]),
    [['node --import ./ci/setup.mjs', 'a module node loads before the tests; not read'], ['node --require ./ci/hook.cjs', 'a module node loads before the tests; not read']]);
  // a reporter that is not one of node's own is a module as well
  const rep = census(withRun('node --test --test-reporter ./ci/reporter.mjs --test-reporter-destination stdout tools/slice16-harness/test/*.test.mjs'));
  assert.equal(rep.harness.state, 'UNDECIDED');
  assert.deepEqual(rep.trusted.commands.filter((c) => c.line === 128).map((c) => [c.text, c.note]), [['node --test-reporter ./ci/reporter.mjs', 'a reporter module node loads; not read']]);
  assert.match(text, /^files that name slice16-harness: 31; files that hold a quoted --test: 6; \.npmrc files: 0$/m);
  assert.doesNotMatch(text, /^not understood \(/m);
  // a node script the tool can read, whose text names the harness, and for which it has no reader
  const script = change(CI, '        run: npx tsc --noEmit', '        run: node tools/ci/all-suites.mjs');
  const reads = (body) => K.census({ ...input(script), readFile: (p) => (p === 'tools/ci/all-suites.mjs' ? body : table[p] ?? null) });
  let s = reads("spawnSync('node', ['--test', 'tools/slice16-harness/test/grade.test.mjs']);");
  assert.equal(s.harness.state, 'UNDECIDED');
  assert.match(s.notUnderstood[0].why, /runs tools\/ci\/all-suites\.mjs, a file whose text names slice16-harness; this tool has no reader for it/);
  assert.equal(s.notUnderstood[0].where, '.github/workflows/ci.yml:35');
  // one that launches tests without naming the harness is not waved through either
  s = reads("spawnSync(process.execPath, ['--test']);");
  assert.equal(s.harness.state, 'UNDECIDED');
  assert.match(s.notUnderstood[0].why, /a file that itself carries a --test launch/);
  // one that does neither is listed as read
  s = reads("console.log('ok');");
  assert.equal(s.harness.state, 'OPEN');
  assert.equal(s.trusted.commands.find((c) => c.text === 'node tools/ci/all-suites.mjs').note, 'script read: it names neither the harness nor a --test launch; not known: runs a script this tool has not followed');
  // the same through a package script
  const viaNpm = K.census({ ...input(change(CI, '        run: npx tsc --noEmit', '        run: npm run suites')),
    readFile: (p) => (p === 'package.json' ? '{"scripts":{"suites":"node tools/ci/all-suites.mjs"}}' : p === 'tools/ci/all-suites.mjs' ? '// runs tools/slice16-harness too' : table[p] ?? null) });
  assert.equal(viaNpm.harness.state, 'UNDECIDED');
  assert.match(viaNpm.notUnderstood[0].why, /a file whose text names slice16-harness/);
  // a script the snapshot cannot read: the list of tracked files that name the harness still answers for it
  const listed = facts.harnessMentions.find((f) => f.endsWith('.mjs') && !f.includes('/test/'));
  assert.equal(listed, 'tools/slice16-harness/config.mjs');
  const viaList = census(change(CI, '        run: npx tsc --noEmit', '        run: bash tools/audit/run.sh').replace('bash tools/audit/run.sh', `bash ${facts.harnessMentions.find((f) => f.startsWith('tools/audit/'))}`));
  assert.equal(viaList.harness.state, 'UNDECIDED');
  assert.match(viaList.notUnderstood[0].why, /a file whose text names slice16-harness/);
  // a script run by `npm ci` itself is listed, and a launch inside one is never counted as gating
  const withPrepare = (p) => (p === 'package.json' ? change(table[p], '"prepare": "node tools/setup-hooks.mjs"', `"prepare": "${HARNESS_RUN}"`) : table[p] ?? null);
  const prepare = K.census({ ...input(PATCHED), readFile: withPrepare });
  assert.equal(prepare.harness.state, 'CLOSED', 'the patched step still gates them');
  assert.deepEqual(prepare.harness.files[0].by.map((b) => [b.state, b.line]), [['gated', 128], ['unclear', 32], ['unclear', 51], ['unclear', 91], ['unclear', 116]], 'npm ci runs prepare in four jobs');
  const prepareOnly = K.census({ ...input(CI), readFile: withPrepare });
  assert.equal(prepareOnly.harness.state, 'UNDECIDED');
  assert.match(reasons(prepareOnly), /run by npm as an install script \("prepare"\)/);
});

test('a launch counts only after a plain actions/checkout in the same job', () => {
  // Measured on Node 22.23.5 and 24.23.0: node --test on a pattern that matches no file runs 0 tests and exits 0.
  const CHECKOUT = '  mcp:\n    name: mcp (build, test, eval)\n    # Added 2026-11-17: mcp/ stopped compiling at 4535df9 (2026-10-14) and no job built it,\n    # so the break sat unseen for a month. mcp/ resolves @types/node from the root install,\n    # hence both installs.\n    runs-on: ubuntu-latest\n    steps:\n      - name: Checkout\n        uses: actions/checkout@v4\n';
  const withCheckout = (text) => change(PATCHED, CHECKOUT, CHECKOUT + text);
  all({
    'sparse-checkout': withCheckout('        with:\n          sparse-checkout: |\n            mcp\n            src\n'),
    'path:': withCheckout('        with:\n          path: repo\n'),
    'ref:': withCheckout('        with:\n          ref: release\n'),
    'repository:': withCheckout('        with:\n          repository: someone/else\n'),
    'an input this tool does not know': withCheckout('        with:\n          new-input: 1\n'),
    'with: it cannot read': withCheckout('        with: {sparse-checkout: mcp}\n'),
    'if: on the checkout': withCheckout("        if: github.event_name == 'push'\n"),
    'no checkout step at all': change(PATCHED, CHECKOUT, CHECKOUT.replace('      - name: Checkout\n        uses: actions/checkout@v4\n', '')),
    'another action in its place': change(PATCHED, CHECKOUT, CHECKOUT.replace('actions/checkout@v4', 'someone/fetch-repo@v1')),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.match(reasons(r), /unclear: (the checkout before it|no actions\/checkout step before it)/, name);
    assert.equal(r.mcp.state, 'UNDECIDED', name);
  });
  all({
    'fetch-depth: 0': withCheckout('        with:\n          fetch-depth: 0\n'),
    'persist-credentials and lfs': withCheckout('        with:\n          persist-credentials: false\n          lfs: true\n'),
  }, 'CLOSED');
});

test('npm subcommands that run package scripts of their own are not followed, and say so when the package launches tests', () => {
  // the root package.json has "test": "node --test tests/*.test.mjs"
  for (const sub of ['start', 'restart', 'publish --dry-run', 'pack', 'version patch']) {
    const r = census(change(CI, '        run: npx tsc --noEmit', `        run: npm ${sub}`));
    assert.equal(r.harness.state, 'UNDECIDED', sub);
    assert.match(r.notUnderstood[0].why, /may run package scripts, and package\.json has scripts that launch tests \(test\)/, sub);
  }
  // in a package with no such script the same command is taken on trust, and listed
  const quiet = K.census({ ...input(change(CI, '        run: npx tsc --noEmit', '        run: npm start')), readFile: (p) => (p === 'package.json' ? '{"scripts":{"start":"vite","build":"vite build"}}' : table[p] ?? null) });
  assert.equal(quiet.harness.state, 'OPEN');
  assert.ok(quiet.trusted.commands.some((c) => c.text === 'npm start'));
  assert.equal(state(change(CI, '        run: npx tsc --noEmit', '        run: npm --version')), 'OPEN');
});

test('a second workflow file that was not read keeps a "not gated" verdict from being given', () => {
  const other = (wf) => K.census({ ...input(wf), otherWorkflows: ['.github/workflows/nightly.yml'] });
  let r = other(CI);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.harness.reason, 'other-workflows');
  assert.match(K.report(r, {}), /other workflow files, not read: \.github\/workflows\/nightly\.yml/);
  assert.match(K.report(r, {}), /^UNDECIDED: this workflow does not gate the suite, but another workflow file exists that this run did not read\.$/m);
  assert.equal(other(withStepKey('continue-on-error: true')).harness.state, 'UNDECIDED');
  // what this workflow gates, it gates, whatever else exists
  r = other(PATCHED);
  assert.equal(r.harness.state, 'CLOSED');
  assert.deepEqual(facts.workflowFiles, ['.github/workflows/ci.yml'], 'at the snapshot commit there is one workflow file');
});

// ---------------------------------------------------------------- R8, the build must still be there

test('a build that a later command may have removed, changed or replaced is not one the launch can rely on', () => {
  // The harness MCP client refuses without mcp/dist. Each case is one step between the build step and the harness step,
  // named by the command the report quotes (after a `cd mcp &&`, or inside the package's eval script, that is the command itself).
  const step = (run) => between(`      - run: ${run}`);
  all({
    'rm -rf mcp/dist': step('rm -rf mcp/dist'),
    'mv mcp/dist mcp/dist.bak': step('mv mcp/dist mcp/dist.bak'),
    'rm -rf mcp': step('rm -rf mcp'),
    'rm -rf mcp/d*': step('rm -rf mcp/d*'),
    'rm -rf m*/dist': step('rm -rf m*/dist'),
    'rm -rf */dist/*': step('rm -rf */dist/*'),
    'rm -rf mcp/node_modules': step('rm -rf mcp/node_modules'),
    'rm -rf dist': step('cd mcp && rm -rf dist'),
    "find mcp -name '*.js' -delete": step("find mcp -name '*.js' -delete"),
    'npx tsc -p mcp --build --clean': step('npx tsc -p mcp --build --clean'),
    'npx tsc --build --clean --project=mcp': step('npx tsc --build --clean --project=mcp'),
    'npx tsc --build --clean) writes and removes files where its configuration says': step('cd mcp && npx tsc --build --clean'),
    'npx rimraf mcp/dist': step('npx rimraf mcp/dist'),
    'tsc --target ES2022': step('npm --prefix mcp run eval'),
    'git clean -fdx': step('git clean -fdx'),
    'tar -xzf prebuilt.tgz': step('tar -xzf prebuilt.tgz'),
    'rm -rf /tmp/scratch': step('rm -rf /tmp/scratch'),
    'npm --prefix mcp/tools ci': step('npm --prefix mcp/tools ci'),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.gated, 0, name);
    assert.deepEqual(r.notUnderstood, [], name);
    const why = r.harness.files[0].by[0].issues.map((i) => i.text).join(' | ');
    assert.ok(why.includes(`the MCP build earlier in the job is not guaranteed: a command this tool does not follow (:124 ${name}`), `${name}: ${why}`);
    assert.match(why, /and may have made, changed or removed a build/, name);
    assert.equal(r.mcp.state, 'CLOSED', `${name}: the MCP suite ran before that command`);
  });
  assert.match(reasons(census(step('rm -rf /tmp/scratch'))), /\(:124 rm -rf \/tmp\/scratch\) is aimed at a path this tool cannot resolve \(\/tmp\/scratch\), and may have/);
  assert.match(reasons(census(step('npm --prefix mcp/tools ci'))), /\(:124 npm --prefix mcp\/tools ci\) runs the install scripts of mcp\/tools\/package\.json, which could not be read, and may have/);
  // a second build that is not clean, after a clean one: what it left behind is not known
  let r = census(between('      - continue-on-error: true\n        run: npm --prefix mcp run build'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.notUnderstood, []);
  assert.match(reasons(r), /the MCP build earlier in the job is not guaranteed: continue-on-error: true on the step/);
  r = census(step('npm --prefix mcp run build --if-present'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.notUnderstood, []);
  assert.match(reasons(r), /the MCP build earlier in the job is not guaranteed: the npm command that runs it is not one this tool fully follows \("--if-present" on an npm run command, which this tool does not know to be harmless\)/);
  // a script the tool can read, whose text names mcp/dist, run between the build and the launch
  r = withFiles(step('node tools/ci/tidy.mjs'), { 'tools/ci/tidy.mjs': "fs.rmSync('mcp/dist', { recursive: true });" });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /\(:124 node tools\/ci\/tidy\.mjs\) runs tools\/ci\/tidy\.mjs, a file whose text names mcp\/dist, and may have/);
  r = withFiles(step('bash ci/tidy.sh'), { 'ci/tidy.sh': 'rm -rf mcp/dist\n' });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /\(:124 bash ci\/tidy\.sh\) runs ci\/tidy\.sh, a file whose text names mcp\/dist/);
  // actions/checkout again (its README gives `clean` a default of true), and an action handed mcp/dist
  r = census(between('      - uses: actions/checkout@v4'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /the MCP build earlier in the job is not guaranteed: actions\/checkout runs again after it \(:124\), and by default that cleans the workspace/);
  r = census(between('      - uses: actions/cache@v4\n        with:\n          path: mcp/dist\n          key: build'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /a remote action \(:124 actions\/cache@v4\) is handed mcp\/dist, and what it leaves there is not known/);
  // commands that leave mcp/ alone change nothing, and a clean build after the damage is a build again
  all({
    'rm -rf docs/tmp': step('rm -rf docs/tmp'),
    'rm -rf node_modules/.cache': step('rm -rf node_modules/.cache'),
    'git log -1': step('git log -1'),
    'ls mcp/dist': step('ls mcp/dist'),
    'a look inside mcp/': step('cd mcp && ls -la dist'),
    'setup-node again': between("      - uses: actions/setup-node@v4\n        with:\n          node-version: '24'"),
    'removed, then built again': between('      - run: rm -rf mcp/dist\n\n      - run: npm --prefix mcp run build'),
  }, 'CLOSED');
});

test('with no build step, RUN_BEFORE_BUILD is given only where nothing before the launch could have brought a build', () => {
  const noBuild = change(PATCHED, BUILD_STEP, '        run: npm --prefix mcp ci');
  let r = census(noBuild);
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD', 'the control: nothing but installs before the launch');
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'before-build', text: 'no MCP build before it in its job' }]);
  // The review's three: the build step replaced by an action that may carry the build without spelling out mcp/dist.
  // Each was RUN_BEFORE_BUILD, a definite "not gated", though a runner may well have mcp/dist by then.
  const inPlace = (text) => change(PATCHED, `      - name: MCP build and tests\n${BUILD_STEP}\n`, text);
  all({
    'actions/download-artifact@v4': inPlace('      - uses: actions/download-artifact@v4\n        with:\n          name: dist\n'),
    'actions/cache/restore@v4': inPlace('      - uses: actions/cache/restore@v4\n        with:\n          path: mcp\n          key: k\n'),
    'foo/build-mcp@v1': inPlace('      - uses: foo/build-mcp@v1\n'),
    'actions/cache@v4': inPlace("      - uses: actions/cache@v4\n        with:\n          path: '**/dist'\n          key: k\n"),
  }, 'UNDECIDED', (x, name) => {
    assert.equal(x.harness.reached, 6, name);
    assert.deepEqual(x.notUnderstood, [], name);
    assert.ok(reasons(x).includes(`unclear: the MCP build earlier in the job is not guaranteed: a remote action (:121 ${name}) runs before it, and this tool does not read what it brings, changes or removes`), `${name}: ${reasons(x)}`);
    assert.ok(!reasons(x).includes('before-build'), name);
  });
  // the same for commands: one in mcp/, or one the tool does not know, may have made a build
  all({
    'tsc run directly': change(PATCHED, BUILD_STEP, '        run: npx tsc -p mcp'),
    'tsc run from inside mcp': change(PATCHED, BUILD_STEP, '        run: cd mcp && npx tsc -p .'),
    'a build copied into place': between('      - run: cp -r prebuilt mcp/dist', noBuild),
    'a build written by dd': between('      - run: dd if=prebuilt.img of=mcp/dist/mcp/src/index.js', noBuild),
    'a build downloaded by an action': between('      - uses: actions/download-artifact@v4\n        with:\n          name: mcp-build\n          path: mcp/dist', noBuild),
    'a script that may build': between('      - run: ./ci/build-all.sh', noBuild),
    'a program the tool does not know': between('      - run: curl -fsSLO https://example.invalid/prebuilt.tgz', noBuild),
  }, 'UNDECIDED', (x, name) => {
    assert.equal(x.harness.reached, 6, name);
    assert.match(reasons(x), /the MCP build earlier in the job is not guaranteed: /, name);
  });
  // only an MCP build counts: a root package whose own build is a no-emit compile brings none
  const rootBuild = (script) => { const pkg = JSON.parse(table['package.json']); pkg.scripts.build = script; return JSON.stringify(pkg); };
  r = withFiles(change(PATCHED, BUILD_STEP, '        run: npm run build'), { 'package.json': rootBuild('tsc --noEmit') });
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD');
  assert.equal(K.exitCode(r), 1);
  assert.equal(r.harness.reached, 6);
  assert.equal(r.harness.files[0].by[0].mcpBuiltEarlierInJob, false);
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'before-build', text: 'no MCP build before it in its job' }]);
  // (the root package's real build is `vite build`, a program the tool does not know: no definite verdict after it)
  assert.equal(state(change(PATCHED, BUILD_STEP, '        run: npm run build')), 'UNDECIDED');
});

test('the MCP build is one command, read in place: what the build script and its postbuild do after it still counts', () => {
  // Each case is mcp/package.json, or a file the build leans on, with one change, under the patched workflow.
  const mcpPackage = (scripts) => { const pkg = JSON.parse(table['mcp/package.json']); Object.assign(pkg.scripts, scripts); return JSON.stringify(pkg); };
  const NOT_THE_RECIPE = 'is the "build" script of mcp/package.json, and holds no `tsc -p .`, the one command this tool takes to write mcp/dist';
  const cases = {
    // the review's first: the build deleted by the script that made it; the tool said CLOSED, because the removal
    // was read before the build it follows
    'postbuild: rm -rf dist': [{ postbuild: 'rm -rf dist' }, '(:122 rm -rf dist) is aimed at dist: mcp/, something in it, or a directory above it'],
    'build: tsc -p . && rm -rf dist': [{ build: 'tsc -p . && rm -rf dist' }, '(:122 rm -rf dist) is aimed at dist: mcp/, something in it, or a directory above it'],
    'postbuild: mv dist /tmp/x': [{ postbuild: 'mv dist /tmp/x' }, '(:122 mv dist /tmp/x) is aimed at dist: mcp/, something in it, or a directory above it'],
    'postbuild: a script of its own': [{ postbuild: 'node scripts/clean.mjs' }, '(:122 node scripts/clean.mjs) runs a script this tool has not followed'],
    'postbuild: the script read by hand, with an argument': [{ postbuild: 'node scripts/bake-provenance.mjs --clean' }, '(:122 node scripts/bake-provenance.mjs --clean) runs a script this tool has not followed'],
    'postbuild: a compile that emits nothing, which the tool knows, but in mcp/': [{ postbuild: 'tsc --noEmit -p ../tools' }, '(:122 tsc --noEmit -p ../tools) runs inside mcp'],
    'posttest is after the MCP tests, and before the harness step': [{ posttest: 'rm -rf dist' }, '(:122 rm -rf dist) is aimed at dist'],
    // the review's second: a "build" script that writes no mcp/dist counted as the build, whatever it held
    'build: tsc -p . --noEmit': [{ build: 'tsc -p . --noEmit' }, `(:122 tsc -p . --noEmit) ${NOT_THE_RECIPE}`],
    'build: echo skipped': [{ build: 'echo skipped' }, `(:122 echo skipped) ${NOT_THE_RECIPE}`],
    'build: tsc -p . --outDir /tmp/x': [{ build: 'tsc -p . --outDir /tmp/x' }, `(:122 tsc -p . --outDir /tmp/x) ${NOT_THE_RECIPE}`],
    'build: tsc -p ../other': [{ build: 'tsc -p ../other' }, `(:122 tsc -p ../other) ${NOT_THE_RECIPE}`],
    'build: tsc -b': [{ build: 'tsc -b' }, `(:122 tsc -b) ${NOT_THE_RECIPE}`],
    'build: npm run compile': [{ build: 'npm run compile', compile: 'tsc -p .' }, `(:122 npm run compile) ${NOT_THE_RECIPE}`],
    'build: cd .. && tsc -p .': [{ build: 'cd .. && tsc -p .' }, '(:122 tsc -p .) writes and removes files where its configuration says, which this tool does not read'],
    'build: tsc -p . || true': [{ build: 'tsc -p . || true' }, 'the npm command that runs it is not one this tool fully follows (||)'],
    // the same command anywhere but in the build script is a compile the tool does not know: after the build, it may have changed it
    'postbuild: tsc -p .': [{ postbuild: 'tsc -p .' }, '(:122 tsc -p .) writes and removes files where its configuration says, which this tool does not read'],
  };
  for (const [name, [scripts, why]] of Object.entries(cases)) {
    const r = withFiles(PATCHED, { 'mcp/package.json': mcpPackage(scripts) });
    assert.equal(r.harness.state, 'UNDECIDED', `${name}: ${reasons(r)}`);
    assert.equal(K.exitCode(r), 2, name);
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.gated, 0, name);
    assert.deepEqual(r.notUnderstood, [], name);
    assert.ok(reasons(r).includes('the MCP build earlier in the job is not guaranteed: ') && reasons(r).includes(why), `${name}: ${reasons(r)}`);
  }
  // where the tsc command stays the recipe, the same forms are the build
  all(Object.fromEntries(['tsc', 'tsc -p .', 'tsc --project .', 'tsc -p tsconfig.json', 'tsc -p ./tsconfig.json'].map((b) => [b, PATCHED])), 'CLOSED');
  for (const build of ['tsc', 'tsc --project .', 'tsc -p ./tsconfig.json', 'echo start && tsc -p .']) {
    assert.equal(withFiles(PATCHED, { 'mcp/package.json': mcpPackage({ build }) }).harness.state, 'CLOSED', build);
  }
  // and it is the build only as the "build" script of mcp/package.json: not under another script name there, not from the root package
  r0: {
    const other = withFiles(change(PATCHED, BUILD_STEP, '        run: npm --prefix mcp run compile'), { 'mcp/package.json': mcpPackage({ compile: 'tsc -p .' }) });
    assert.equal(other.harness.state, 'UNDECIDED');
    assert.match(reasons(other), /\(:122 tsc -p \.\) writes and removes files where its configuration says/);
    const fromRoot = withFiles(change(PATCHED, BUILD_STEP, '        run: npm run build'), { 'package.json': JSON.stringify({ scripts: { ...JSON.parse(table['package.json']).scripts, build: 'cd mcp && tsc -p .' } }) });
    assert.equal(fromRoot.harness.state, 'UNDECIDED');
    assert.match(reasons(fromRoot), /\(:122 tsc -p \.\) writes and removes files where its configuration says/);
  }
  // a prebuild the tool does not know runs before the build, which then stands; what it may have done to the files of the launch does not
  let r = withFiles(PATCHED, { 'mcp/package.json': mcpPackage({ prebuild: 'node-gyp rebuild' }) });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'unclear', text: 'an earlier command in this job (:122 node-gyp rebuild is not a program this tool knows) may move or remove files the launch needs' }]);
  assert.equal(r.harness.files[0].by[0].mcpBuiltEarlierInJob, true);
  // a prebuild or postbuild of commands the tool knows changes nothing
  assert.equal(withFiles(PATCHED, { 'mcp/package.json': mcpPackage({ prebuild: 'echo building', postbuild: 'node scripts/bake-provenance.mjs && ls dist' }) }).harness.state, 'CLOSED');
  // The files the build leans on are relied on only as read by hand. mcp/tsconfig.json says where tsc writes: with
  // "noEmit": true, or another outDir, the same `tsc -p .` leaves no mcp/dist/mcp/src/index.js behind.
  const tsconfig = '{ "compilerOptions": { "rootDir": "..", "outDir": "dist", "noEmit": true } }';
  r = withFiles(PATCHED, { 'mcp/tsconfig.json': tsconfig });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.notUnderstood, []);
  assert.ok(reasons(r).includes(`the MCP build earlier in the job is not guaranteed: a command this tool does not follow (:122 tsc -p .) is the MCP build command, but mcp/tsconfig.json is not the file read by hand at 50272cc (its blob id begins ${K.blobId(tsconfig).slice(0, 7)}, not 6abb375), so where it writes is not known`), reasons(r));
  assert.equal(r.mcp.state, 'UNDECIDED', 'the compiled MCP tests need that build too');
  assert.match(K.report(r, {}), /^ {2}mcp\/tsconfig\.json {2}6abb375 {2}CHANGED \([0-9a-f]{7}\) /m);
  // the postbuild script: a different file under the same name is not the one that was read
  r = withFiles(PATCHED, { 'mcp/scripts/bake-provenance.mjs': "import { rmSync } from 'node:fs';\nrmSync('dist', { recursive: true });\n" });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /\(:122 node scripts\/bake-provenance\.mjs\) runs a script that is relied on only as read by hand, and mcp\/scripts\/bake-provenance\.mjs is not the file read by hand at 50272cc \(its blob id begins [0-9a-f]{7}, not becc824\)/);
  // and the root package's prepare script, which `npm ci` runs before everything else in the job
  r = withFiles(PATCHED, { 'tools/setup-hooks.mjs': "import { rmSync } from 'node:fs';\nrmSync('tools', { recursive: true });\n" });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /^unclear: an earlier command in this job \(:116 node tools\/setup-hooks\.mjs runs a script that is relied on only as read by hand, and tools\/setup-hooks\.mjs is not the file read by hand at 50272cc/);
  // a file that can be neither read nor identified is not compared, and not relied on
  r = K.census({ ...input(PATCHED), blobOf: undefined });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /tools\/setup-hooks\.mjs could not be read, so it was not compared with the file read by hand at 50272cc/);
  assert.deepEqual(r.readByHand.map((x) => [x.same, x.found]), [[true, pin(RUNNER).blob], [false, null], [false, null], [false, null], [false, null]]);
  assert.match(K.report(r, {}), /^ {2}mcp\/tsconfig\.json {2}6abb375 {2}NOT COMPARED \(could not be read\) /m);
  // the ids the tool carries are the ones the facts file records for the snapshot commit
  assert.equal(K.READ_AT, facts.commit.slice(0, 7));
  for (const x of K.READ_BY_HAND) assert.equal(facts.sources.find((s2) => s2.path === x.path).blob, x.blob, x.path);
  // the id is git's own: "blob <bytes>\0" and the bytes, through SHA-1
  for (const text of ['', 'a\n', table[RUNNER], 'café ℹ 😀\n', 'x'.repeat(200)]) {
    assert.equal(K.blobId(text), execFileSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8' }).trim(), JSON.stringify(text.slice(0, 20)));
  }
});

test('the program behind a wrapper is the one that counts: file-system commands, script runners, other test runners', () => {
  // The harness directory removed by something other than `rm` at the start of a line. Measured on Node 22.23.5 and
  // 24.23.0: node --test on a glob that then matches nothing runs 0 tests and exits 0, so the step would stay green.
  const step = (run) => between(`      - run: ${run}`);
  all({
    'npx rimraf tools': step('npx rimraf tools'),
    'npx --yes rimraf@5 tools': step('npx --yes rimraf@5 tools'),
    'sudo rm -rf tools': step('sudo rm -rf tools'),
    '/bin/rm -rf tools': step('/bin/rm -rf tools'),
    'env FOO=1 rm -rf tools': step('env FOO=1 rm -rf tools'),
    'timeout 60 rm -rf tools': step('timeout 60 rm -rf tools'),
    'npx shx rm -rf tools': step('npx shx rm -rf tools'),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.deepEqual(r.notUnderstood, [], name);
    assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'unclear', text: `an earlier command in this job (:124 ${name} is aimed at tools: the harness directory, something in it, or a directory above it) may move or remove files the launch needs` }], name);
  });
  // the same words where they are not the program
  all({
    'echo rm -rf tools': step('echo rm -rf tools'),
    'echo just checking': step('echo just checking'),
    'npx tsc --noEmit': step('npx tsc --noEmit'),
  }, 'CLOSED');
  // Script runners and other test runners, in the unpatched workflow. Several of these find *.test.mjs files by rules
  // of their own, so OPEN would say more than the tool knows.
  const inCI = (run) => change(CI, '        run: npx tsc --noEmit', `        run: ${run}`);
  for (const [run, why] of [['npx vitest run', 'vitest is a test runner this tool does not follow; which files it finds is not known'],
    ['npx --yes jest', 'jest is a test runner this tool does not follow; which files it finds is not known'],
    ['./node_modules/.bin/mocha', 'mocha is a test runner this tool does not follow; which files it finds is not known'],
    ['npx c8 npm start', 'c8 is a test runner this tool does not follow; which files it finds is not known'],
    ['corepack pnpm test', 'pnpm runs scripts this tool does not read'],
    ['npx turbo run test', 'turbo runs scripts this tool does not read'],
    ['deno test', 'deno runs scripts this tool does not read'],
    // Node 22 and later run a package.json script this way; npm reads --prefix wherever it stands
    ['node --run test', 'node --run runs a package script; this tool follows `npm run`, not this form'],
    ['npm test --prefix mcp', 'an npm --prefix or workspace option after the subcommand, where this tool does not read it'],
    ['npm run build -C mcp', 'an npm --prefix or workspace option after the subcommand, where this tool does not read it'],
    ['npm test --workspaces', 'an npm --prefix or workspace option after the subcommand, where this tool does not read it']]) {
    const r = census(inCI(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.reached, 0, run);
    assert.deepEqual(r.notUnderstood.map((n) => [n.where, n.why]), [['.github/workflows/ci.yml:35', why]], run);
  }
  for (const run of ['echo just checking', 'echo mocha', 'npx tsc --noEmit', 'npx vite build']) assert.equal(state(inCI(run)), 'OPEN', run);
});

test('a command that ends its script on purpose, earlier in the job or in a job it needs, leaves the launch unclear', () => {
  // `- run: exit 1` before the harness step: the job is red and the six files never run. Whether such a command is reached
  // is control flow the tool does not follow, so it gives no verdict. (A command it takes on trust may fail as well; the
  // report says of those that they are treated as letting the job go on.)
  const step = (run) => between(`      - run: ${run}`);
  const guarded = between('      - run: |\n          if [ -z "$TOKEN" ]; then\n            echo "no token"\n            exit 2\n          fi');
  all({
    'exit 1': step('exit 1'),
    'exit': step('exit'),
    'exit 1 ': step('test -f package.json || exit 1'),
    'exit 2': guarded,
    false: step('"false"'),
    'return 1': step('return 1'),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.gated, 0, name);
    assert.deepEqual(r.notUnderstood, [], name);
    assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'unclear', text: `an earlier command in this job (:124 ${name.trim()}) may end the job before this one runs` }], name);
    assert.equal(r.mcp.state, 'CLOSED', `${name}: the MCP suite ran before it`);
  });
  // with two such commands before the launch, the first is the one named
  const two = census(between('      - run: exit 1\n\n      - run: exit 3'));
  assert.deepEqual(two.harness.files[0].by[0].issues, [{ kind: 'unclear', text: 'an earlier command in this job (:124 exit 1) may end the job before this one runs' }]);
  // through a package script
  const pkg = JSON.parse(table['package.json']);
  pkg.scripts.guard = 'exit 1';
  let r = K.census({ ...input(step('npm run guard')), readFile: (p) => (p === 'package.json' ? JSON.stringify(pkg) : table[p] ?? null) });
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.match(reasons(r), /^unclear: an earlier command in this job \(:124 exit 1\) may end the job before this one runs$/);
  // in a job this one needs
  const needsBuild = change(withJobKey('    needs: build'), '        run: npm run build', '        run: test -d dist || exit 1');
  r = census(needsBuild);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'unclear', text: 'needs job build, where a command (:54 exit 1) may end that job' }]);
  assert.deepEqual(r.notUnderstood, []);
  // only the launches of the job that waits: the same file launched in full-tests, which needs nothing, is not marked
  r = census(insertAfter(needsBuild, '        run: node tools/run-tests.mjs\n\n', stepText));
  assert.deepEqual(Object.fromEntries(r.harness.files[0].by.map((b) => [b.job, b.issues.map((i) => i.text)])),
    { mcp: ['needs job build, where a command (:54 exit 1) may end that job'], 'full-tests': ['no MCP build before it in its job'] });
  // `exit 0` ends its own step and nothing else; the same commands after the launch, or in a job this one does not need, change nothing
  all({
    'exit 0': step('exit 0'),
    'after the launch': change(PATCHED, '        run: npm --prefix mcp run eval', '        run: exit 1'),
    'in another job': change(PATCHED, '        run: npm run build', '        run: exit 1'),
  }, 'CLOSED');
});

// ---------------------------------------------------------------- R9, the order of the verdicts

test('R9, the order: an unclear launch outranks "not triggered"; per file, cannot-fail outranks run-before-build', () => {
  const dispatchOnly = (wf) => withOn('on:\n  workflow_dispatch:\n', wf);
  // not started by push or pull_request, and the launching step is under an if: UNDECIDED comes first in the order
  let r = census(dispatchOnly(withStepKey('if: failure()')));
  assert.equal(r.triggers.state, 'not-triggered');
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(K.exitCode(r), 2);
  assert.equal(r.harness.reason, 'unclear-launch');
  assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'not-triggered', text: 'the workflow is not started by push or pull_request' }, { kind: 'conditional', text: 'step if: failure()' }]);
  assert.deepEqual(r.harness.files.map((f) => f.state), Array(6).fill('unclear'));
  for (const wf of [withStepKey('shell: pwsh'), withRun(`${HARNESS_RUN} | tee out.txt`), withStepKey('continue-on-error: ${{ false }}'), between('      - run: npx eslint src')]) {
    assert.equal(state(dispatchOnly(wf)), 'UNDECIDED');
  }
  // the control: with nothing unclear the same trigger is NOT_TRIGGERED
  assert.equal(state(dispatchOnly(PATCHED)), 'NOT_TRIGGERED');
  // A launch that is not triggered and also under continue-on-error: the verdict is NOT_TRIGGERED, and the file's row
  // says "not-triggered" first, with the continue-on-error still listed.
  r = census(dispatchOnly(withStepKey('continue-on-error: true')));
  assert.equal(r.harness.state, 'NOT_TRIGGERED');
  assert.equal(K.exitCode(r), 1);
  for (const f of r.harness.files) {
    assert.equal(f.state, 'not-triggered');
    assert.equal(f.by[0].state, 'not-triggered');
    assert.deepEqual(f.by[0].issues.map((i) => i.kind), ['not-triggered', 'cannot-fail']);
  }
  assert.ok(K.report(r, {}).includes('\n  no tools/slice16-harness/test/dd-rulings.test.mjs   job mcp, :126   not-triggered: the workflow is not started by push or pull_request   cannot-fail: continue-on-error: true on the step\n'));
  // Per file the best launch decides. One launch in full-tests, where there is no build, and one in the mcp job
  // under continue-on-error: the second is the better one, so the verdict is CANNOT_FAIL, not RUN_BEFORE_BUILD.
  r = census(insertAfter(withStepKey('continue-on-error: true'), '        run: node tools/run-tests.mjs\n\n', stepText));
  assert.equal(r.harness.state, 'CANNOT_FAIL');
  assert.equal(K.exitCode(r), 1);
  for (const f of r.harness.files) {
    assert.equal(f.state, 'cannot-fail');
    assert.deepEqual(f.by.map((b) => [b.state, b.job]), [['cannot-fail', 'mcp'], ['before-build', 'full-tests']]);
  }
  assert.match(K.report(r, {}), /^CANNOT FAIL: /m);
  // a gated launch is better than either: the same file launched again under continue-on-error is still gated
  r = census(insertAfter(PATCHED, `${RUN_LINE}\n`, `\n      - name: again\n        continue-on-error: true\n${RUN_LINE}\n`));
  assert.equal(r.harness.state, 'CLOSED');
  assert.deepEqual(r.harness.files[0].by.map((b) => b.state), ['gated', 'cannot-fail']);
});

test('five of six is PARTIAL, not CLOSED', () => {
  const r = census(withRun('node --test tools/slice16-harness/test/{grade,grader,dd-rulings,pipeline,remediation}.test.mjs'));
  assert.equal(r.harness.reached, 5);
  assert.equal(r.harness.gated, 5);
  assert.equal(r.harness.state, 'PARTIAL');
  assert.equal(K.exitCode(r), 1);
  assert.deepEqual(r.harness.files.filter((f) => f.state === 'none').map((f) => path.basename(f.file)), ['runtime-guards.test.mjs']);
  assert.match(K.report(r, {}), /^PARTIAL: CI runs some of the harness test files, not all\.$/m);
});

test('a launch that cannot fail and is also unclear is UNDECIDED, not CANNOT_FAIL', () => {
  all({
    'continue-on-error: true with shell: pwsh': change(PATCHED, RUN_LINE, `        continue-on-error: true\n        shell: pwsh\n${RUN_LINE}`),
    'continue-on-error: true with a node option the tool does not know': change(PATCHED, RUN_LINE, '        continue-on-error: true\n        run: node --test --test-only tools/slice16-harness/test/*.test.mjs'),
    'continue-on-error: true on the job with an if: on the step': withJobKey('    continue-on-error: true', withStepKey('if: always()')),
    'continue-on-error: true on a Node the job does not pin to 22 or later': onNode('20', withStepKey('continue-on-error: true')),
  }, 'UNDECIDED', (r, name) => {
    assert.equal(r.harness.reached, 6, name);
    const best = r.harness.files[0].by[0];
    assert.ok(['unclear', 'conditional'].includes(best.state), name);
    assert.ok(best.issues.some((i) => i.kind === 'cannot-fail'), `${name}: the continue-on-error is still listed`);
    assert.match(K.report(r, {}), /^UNDECIDED: a CI step launches harness test files, but under something this tool does not evaluate/m, name);
  });
});

test('files with no launch come before files launched ahead of the build: PARTIAL, not RUN_BEFORE_BUILD', () => {
  // three of the six in full-tests, where there is no MCP build; the other three nowhere
  const three = 'node --test tools/slice16-harness/test/{grade,grader,pipeline}.test.mjs';
  const r = census(insertAfter(CI, '        run: node tools/run-tests.mjs\n\n', `      - name: three of them\n        run: ${three}\n\n`));
  assert.deepEqual(r.harness.files.map((f) => f.state), ['none', 'before-build', 'before-build', 'before-build', 'none', 'none']);
  assert.equal(r.harness.reached, 3);
  assert.equal(r.harness.gated, 0);
  assert.equal(r.harness.state, 'PARTIAL');
  assert.equal(K.exitCode(r), 1);
  // all six there is RUN_BEFORE_BUILD; none of them is OPEN
  assert.equal(state(insertAfter(CI, '        run: node tools/run-tests.mjs\n\n', stepText)), 'RUN_BEFORE_BUILD');
  assert.equal(state(CI), 'OPEN');
});

// ---------------------------------------------------------------- cd

test('a cd is followed only when it names one directory, reached through directories the tool knows to exist', () => {
  // a glob, a brace list, a variable, an absolute path or `-` after cd is not followed, and the reason says so
  for (const [run, said] of [['cd tools/slice16-h* && node --test test/*.test.mjs', 'a cd this tool cannot follow (cd tools/slice16-h*)'],
    ['cd "$X" && node --test test/*.test.mjs', 'a cd this tool cannot follow (cd "$X")'],
    ['cd tools/{slice16-harness,audit} && node --test test/*.test.mjs', 'a cd this tool cannot follow (cd tools/{slice16-harness,audit})'],
    ['cd /home/runner/work/tools/slice16-harness && node --test test/*.test.mjs', 'a cd this tool cannot follow (cd /home/runner/work/tools/slice16-harness)'],
    ['cd - && node --test test/*.test.mjs', 'a cd this tool cannot follow (cd -)'],
    // two arguments: bash refuses ("too many arguments")
    ['cd tools/slice16-harness extra && node --test test/*.test.mjs', 'a cd this tool cannot follow (cd tools/slice16-harness extra)']]) {
    const r = census(withRun(run));
    assert.equal(r.harness.state, 'UNDECIDED', run);
    assert.equal(K.exitCode(r), 2, run);
    assert.equal(r.harness.reached, 0, run);
    assert.ok(r.notUnderstood.some((n) => n.why.includes(said)), `${run}: ${r.notUnderstood.map((n) => n.why).join(' | ')}`);
  }
  // Measured with bash 5.2: `cd nonexistent/.. && echo RAN` fails ("No such file or directory", exit 1) and prints nothing,
  // though the path written out is the directory the script is in. dash, and so an npm script, accepts the same line.
  for (const [lines, said] of [[[`cd nonexistent/.. && ${HARNESS_RUN}`], '`cd nonexistent/..` from . passes through a directory this tool does not know to exist'],
    [['cd tools/nonexistent/../slice16-harness && node --test test/*.test.mjs'], '`cd tools/nonexistent/../slice16-harness` from . passes through'],
    [['cd typo', 'cd ..', HARNESS_RUN], '`cd typo` from . passes through'],
    [['cd typo', 'node --test ../tools/slice16-harness/test/*.test.mjs'], '`cd typo` from . passes through'],
    [['cd tools', 'cd nowhere/../slice16-harness', 'node --test test/*.test.mjs'], '`cd nowhere/../slice16-harness` from tools passes through']]) {
    const r = census(withScript(lines));
    assert.equal(r.harness.state, 'UNDECIDED', lines.join(' / '));
    assert.equal(r.harness.reached, 0, lines.join(' / '));
    assert.ok(r.notUnderstood.length >= 1 && r.notUnderstood.every((n) => n.why.includes(`runs in a directory this tool cannot resolve: ${said}`)), `${lines.join(' / ')}: ${r.notUnderstood.map((n) => n.why).join(' | ')}`);
  }
  // the same through a package script, and as a working-directory
  const rootPackage = (script) => { const pkg = JSON.parse(table['package.json']); pkg.scripts.harness = script; return JSON.stringify(pkg); };
  const viaNpm = K.census({ ...input(withRun('npm run harness')), readFile: (p) => (p === 'package.json' ? rootPackage(`cd nonexistent/.. && ${HARNESS_RUN}`) : table[p] ?? null) });
  assert.equal(viaNpm.harness.state, 'UNDECIDED');
  assert.match(viaNpm.notUnderstood[0].why, /`cd nonexistent\/\.\.` from \. passes through a directory this tool does not know to exist/);
  const wd = census(change(PATCHED, RUN_LINE, `        working-directory: nonexistent/..\n${RUN_LINE}`));
  assert.equal(wd.harness.state, 'UNDECIDED');
  assert.equal(wd.harness.reached, 0);
  assert.match(wd.notUnderstood[0].why, /^runs in a directory this tool cannot resolve/);
  // through directories that are there, the same shapes are followed
  all({
    'cd tools/..': withRun(`cd tools/.. && ${HARNESS_RUN}`),
    'cd mcp/../tools/slice16-harness': withRun('cd mcp/../tools/slice16-harness && node --test test/*.test.mjs'),
    'cd ./tools//slice16-harness/': withRun('cd ./tools//slice16-harness/ && node --test test/*.test.mjs'),
    'two cds on two lines': withScript(['cd mcp', 'cd ../tools', 'node --test slice16-harness/test/*.test.mjs']),
    'working-directory: mcp/..': change(PATCHED, RUN_LINE, `        working-directory: mcp/..\n${RUN_LINE}`),
    'a package script': withRun('npm run harness'),
  }, 'CLOSED', undefined, { 'package.json': rootPackage('cd tools/slice16-harness && node --test test/*.test.mjs') });
});

// ---------------------------------------------------------------- characters, and failing safely

test('a line that holds a line-break character other than a line feed is reported with its line: UNDECIDED, never a crash', () => {
  // The count of run: keys used to throw on these (a `.` in a pattern does not match them), and the command line then
  // exited 1, the status of a definite "not gated".
  for (const [code, ch] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['U+000D', '\r'], ['U+0085', '\u0085']]) {
    for (const wf of [PATCHED, CI]) {
      const r = census(change(wf, 'name: CI\n', `name: CI\n# note${ch}here\n`));
      assert.equal(r.harness.state, 'UNDECIDED', code);
      assert.equal(K.exitCode(r), 2, code);
      assert.deepEqual(r.notUnderstood.map((n) => [n.where, n.text]), [['.github/workflows/ci.yml:2', `# note\\u${code.slice(2).toLowerCase()}here`]], code);
      assert.equal(r.notUnderstood[0].why, `the character ${code}, which some YAML readers take as a line break: what stands after it may be a line of its own`);
      assert.doesNotMatch(K.report(r, {}), /[\r\u0085\u2028\u2029]/, 'the report shows the character as an escape');
    }
  }
  // anywhere on a line, not only in a comment; and other control characters, which YAML does not allow
  let r = census(withRun(`${HARNESS_RUN}\u2028`));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.ok(r.notUnderstood.some((n) => n.where.endsWith(':128') && /^the character U\+2028/.test(n.why)));
  r = census(change(PATCHED, 'name: CI\n', 'name: CI\n# a\u0000b\n'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(r.notUnderstood[0].why, 'the character U+0000, which this reader does not expect in a workflow');
  // the character inside a block scalar, where YAML keeps it as text, and on a line the reader could not place
  for (const wf of [withScript([`echo a\u2028b`, HARNESS_RUN]), withJobKey('    just some\u2028words')]) {
    r = census(wf);
    assert.equal(r.harness.state, 'UNDECIDED');
    assert.ok(r.notUnderstood.some((n) => /^the character U\+2028/.test(n.why)));
    assert.doesNotMatch(K.report(r, {}), /\u2028/);
    assert.doesNotMatch(r.notUnderstood.map((n) => n.text).join(''), /\u2028/);
    assert.match(K.report(r, {}), /\\u2028/);
  }
  // CRLF line endings are line endings, and a tab inside a comment is a tab
  assert.deepEqual(census(PATCHED.replace(/\n/g, '\r\n')).notUnderstood, []);
  assert.deepEqual(census(change(PATCHED, 'name: CI\n', 'name: CI\n# a\tb\n')).notUnderstood, []);
  assert.deepEqual(K.runKeyLines('a:\n  - run: x\u2028y\n  - run: z\r  - run: w\n'), [2, 3]);
  // census does not throw to a caller: a failure part way through is the one thing not understood
  const boom = K.census({ ...input(PATCHED), readFile: () => { throw new Error('disk gone'); } });
  assert.equal(boom.harness.state, 'UNDECIDED');
  assert.equal(boom.mcp.state, 'UNDECIDED');
  assert.equal(K.exitCode(boom), 2);
  assert.deepEqual(boom.notUnderstood, [{ where: '.github/workflows/ci.yml:1', text: '', why: 'the model stopped while reading: disk gone' }]);
  assert.match(K.report(boom, {}), /^UNDECIDED: 1 thing in the workflow or its scripts was not understood \(listed above\); read by hand\.$/m);
  for (const bad of [undefined, null, {}, { workflowText: 7 }, { workflowText: PATCHED }]) {
    const x = K.census(bad);
    assert.equal(K.exitCode(x), 2, JSON.stringify(bad));
    assert.match(K.report(x, {}), /^(UNDECIDED|NO FILES): /m);
  }
});

// ---------------------------------------------------------------- the two readings of run:, the runner, the file list

test('R1f: the two counts of run: keys are compared line by line, in both directions', () => {
  // `-   run:` with several spaces after the dash: both readings must see it (R1d and R1f)
  const r = census(change(PATCHED, `${STEP.join('\n')}\n`, `      -   run: ${HARNESS_RUN}\n          name: Slice 16 harness tests\n`));
  assert.equal(r.harness.state, 'CLOSED', reasons(r));
  assert.deepEqual(r.runKeys, { inText: 13, placed: 13, steps: 13, underDefaults: 0 });
  assert.deepEqual(K.runKeyLines('s:\n  -   run: a\n  -\trun: b\n  - - run: c\n'), [2, 3, 4]);
  // the comparison itself
  assert.deepEqual(K.runKeyCheck([3, 9], [9, 3], 0), []);
  const said = (n, placed, steps, d) => `the text has ${n} run: key${n === 1 ? '' : 's'} outside comments and block scalars; the parser placed ${placed} (${steps} in steps, ${d} under defaults:)`;
  assert.deepEqual(K.runKeyCheck([3, 9], [3], 0), [{ line: 9, why: `a run: key the parser did not place: ${said(2, 1, 1, 0)}` }]);
  // No workflow text is known that makes the parser place a run: the raw count misses, so this half is pinned here.
  assert.deepEqual(K.runKeyCheck([3], [3, 7], 1), [{ line: 7, why: `a run: key the parser placed and the raw count did not find: ${said(1, 2, 1, 1)}` }]);
  assert.deepEqual(K.runKeyCheck([], [5], 0).map((x) => x.line), [5]);
  assert.deepEqual(K.runKeyCheck([4, 4], [4], 0).map((x) => x.line), [4], 'the same line counted twice is one too many');
});

test("a --test after Aster's runner script is the script's own argument: not read as the runner, not read as a launch", () => {
  const r = census(change(CI, '        run: node tools/run-tests.mjs', '        run: node tools/run-tests.mjs --test'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(K.exitCode(r), 2);
  assert.equal(r.runner, null, 'the searchRoots reader was not used');
  assert.deepEqual(r.notUnderstood.map((n) => [n.where, n.why]), [['.github/workflows/ci.yml:94', 'runs tools/run-tests.mjs, a file that itself carries a --test launch; this tool has no reader for it']]);
  // other arguments: the runner at the snapshot does not read its arguments, so its roots stand and the launch is marked
  const extra = census(change(CI, '        run: node tools/run-tests.mjs', '        run: node tools/run-tests.mjs --verbose'));
  assert.equal(extra.harness.state, 'OPEN');
  assert.deepEqual(extra.runner.roots, ['tests', 'src/v2']);
  // (the file read by hand reads no argument; a runner that did would be another file, and no verdict is given on one)
  assert.doesNotMatch(table['tools/run-tests.mjs'], /argv/);
  // options before the script are node's own: an inline program in place of the script is not the runner
  const inline = census(change(CI, '        run: node tools/run-tests.mjs', '        run: node -e 1 tools/run-tests.mjs'));
  assert.equal(inline.harness.state, 'UNDECIDED');
  assert.equal(inline.runner, null);
});

test('only *.test.mjs files under the harness test directory are the suite: a helper beside them is not a seventh file', () => {
  const withFiles = (wf, more) => K.census({ ...input(wf), files: [...input(wf).files, ...more] });
  let r = withFiles(PATCHED, ['tools/slice16-harness/test/helpers.mjs', 'tools/slice16-harness/test/fixtures/sample.json', 'tools/slice16-harness/mcp-client.mjs']);
  assert.equal(r.harness.total, 6);
  assert.equal(r.harness.gated, 6);
  assert.equal(r.harness.state, 'CLOSED');
  // a seventh test file there is one more to launch, and the patch's glob does launch it
  r = withFiles(PATCHED, ['tools/slice16-harness/test/extra.test.mjs']);
  assert.equal(r.harness.total, 7);
  assert.equal(r.harness.state, 'CLOSED');
  // one in a subdirectory is not matched by test/*.test.mjs
  r = withFiles(PATCHED, ['tools/slice16-harness/test/deep/extra.test.mjs']);
  assert.equal(r.harness.total, 7);
  assert.equal(r.harness.state, 'PARTIAL');
});

// ---------------------------------------------------------------- small parts

test('no expression is evaluated: `if: true`, `if: always()` and `if: success()` are conditions like any other', () => {
  // Mutants the last review round found alive: exempting these three at job level, and `if: true` on a needed job.
  for (const cond of ['true', 'always()', 'success()', '${{ true }}']) {
    const r = census(withJobKey(`    if: ${cond}`));
    assert.equal(r.harness.state, 'UNDECIDED', `job if: ${cond}`);
    assert.equal(K.exitCode(r), 2, cond);
    assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'conditional', text: `job if: ${cond}` }], cond);
  }
  for (const cond of ['true', 'always()', 'success()']) {
    const r = census(change(withJobKey('    needs: build'), '  build:\n    name: build', `  build:\n    name: build\n    if: ${cond}`));
    assert.equal(r.harness.state, 'UNDECIDED', `needs build, if: ${cond}`);
    assert.deepEqual(r.harness.files[0].by[0].issues, [{ kind: 'conditional', text: `needs job build, which has if: ${cond}` }], cond);
  }
});

test('a plain value that holds ": " is not YAML GitHub accepts: not understood, never CLOSED', () => {
  // `name: Slice 16: harness tests` is a mapping inside a plain scalar; GitHub refuses the file and nothing runs.
  const cases = {
    'step name with ": "': change(PATCHED, STEP_HEAD, '      - name: Slice 16: harness tests'),
    'run line with ": "': between('      - name: note\n        run: echo a: b'),
    'value that ends with ":"': between('      - name: note\n        run: echo done:'),
  };
  all(cases, 'UNDECIDED', (r, name) => {
    assert.ok(r.notUnderstood.some((n) => /": " inside an unquoted value|ends with ":"|unquoted/.test(n.why)), `${name}: ${reasons(r)}`);
  });
  // quoted, the same text is an ordinary string
  assert.equal(state(change(PATCHED, STEP_HEAD, '      - name: "Slice 16: harness tests"')), 'CLOSED');
});

test('a working-directory with a $ in it is a place the tool cannot name', () => {
  for (const wd of ['$GITHUB_WORKSPACE', '${{ github.workspace }}', '$HOME/work']) {
    const r = census(withStepKey(`working-directory: ${wd}`));
    assert.equal(r.harness.state, 'UNDECIDED', wd);
    assert.equal(K.exitCode(r), 2, wd);
    assert.equal(r.harness.gated, 0, wd);
  }
});

test('a script that holds a ${{ }} expression is not the script that runs: not understood, never OPEN', () => {
  // The last review round's case: `run: ${{ vars.TEST_CMD }}` on the unpatched workflow printed OPEN.
  const EXTRA = '      - name: MCP eval\n';
  const before = (text, wf) => change(wf, EXTRA, `${text}\n\n${EXTRA}`);
  const cases = {
    'a whole command from a variable, unpatched': before('      - name: extra\n        run: ${{ vars.TEST_CMD }}', CI),
    'one word from an expression, unpatched': before('      - name: extra\n        run: echo ${{ github.sha }}', CI),
    'inside a block script, unpatched': before('      - name: extra\n        run: |\n          echo start\n          ${{ inputs.cmd }}', CI),
    'beside the real launch, patched': between('      - name: extra\n        run: echo ${{ github.sha }}'),
  };
  all(cases, 'UNDECIDED', (r, name) => {
    assert.ok(r.notUnderstood.some((n) => /holds a \$\{\{ \}\} expression/.test(n.why)), `${name}: ${reasons(r)}`);
    assert.equal(r.mcp.state, 'UNDECIDED', name);
  });
  // without one, the unpatched workflow is still a definite OPEN
  assert.equal(state(CI), 'OPEN');
});

test('globs, paths and shell splitting', () => {
  const files = ['a/x.test.mjs', 'a/y.test.mjs', 'a/b/z.test.mjs', 'a/x.mjs'];
  assert.deepEqual(K.matchGlob('a/*.test.mjs', files), ['a/x.test.mjs', 'a/y.test.mjs']);
  assert.deepEqual(K.matchGlob('a/**/*.test.mjs', files), ['a/x.test.mjs', 'a/y.test.mjs', 'a/b/z.test.mjs']);
  assert.deepEqual(K.matchGlob('a/?.test.mjs', files), ['a/x.test.mjs', 'a/y.test.mjs']);
  assert.deepEqual(K.matchGlob('./a/../a/x.test.mjs', files), ['a/x.test.mjs']);
  assert.deepEqual(K.matchGlob('a', files), []);
  assert.equal(K.join('mcp', '../tools/x'), 'tools/x');
  assert.equal(K.normalize('./a//b/./c/..'), 'a/b');
  assert.deepEqual(K.splitCommands('a && b; c\nd || e'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(K.splitCommands('echo "a && b"'), ['echo "a && b"']);
  assert.deepEqual(K.splitCommands('a \\\n  b\n# c\n\nd # e'), ['a   b', 'd']);
  assert.deepEqual(K.tokenize('node --test "x y" z'), ['node', '--test', 'x y', 'z']);
  assert.deepEqual(K.tokenize("a 'b c'd \"\" e#f #g"), ['a', 'b cd', '', 'e#f']);
  assert.deepEqual(K.defaultDiscovery('t', ['t/test/a.mjs', 't/x.test.mjs', 't/x.mjs', 't/node_modules/p/test/a.js', 'u/test/a.mjs']), ['t/test/a.mjs', 't/x.test.mjs']);
  assert.deepEqual(K.defaultDiscovery('t', ['t/x.test.ts', 't/x.test.mjs', 't/test/h.mts'], true), ['t/x.test.ts', 't/test/h.mts']);
  // what counts as plain
  const plain = (s, pkg) => K.analyse(s, pkg).plain;
  assert.equal(plain('echo a\ncd x && cd y && node z\n# c\n\nFOO=1 bar "q r" {a,b} *.x'), true);
  assert.equal(plain('npm run build && node --test x'), false, 'in a step, only cd may stand before &&');
  assert.equal(plain('npm run build && node --test x', true), true, 'in a package script, sh -c fails as a whole when an earlier command fails');
  assert.equal(plain('a\nb', true), false, 'a package script is one line');
  assert.deepEqual(K.analyse('a | b || c; d &').odd, ['a pipe (|)', '||', ';', 'a background &']);
});

test('lastsix.js loads as a classic script as well as with require(), and gives the same answers', () => {
  const self = {};
  vm.runInNewContext(read('lastsix.js'), { self });
  assert.deepEqual(Object.keys(self.LastSix).sort(), Object.keys(K).sort());
  assert.equal(self.LastSix.census(input(CI)).harness.state, 'OPEN');
  assert.equal(self.LastSix.census(input(PATCHED)).harness.state, 'CLOSED');
  assert.equal(self.LastSix.report(self.LastSix.census(input(CI)), {}), K.report(census(CI), {}));
  // no dependency: the file names no module and reaches for nothing outside itself
  const code = read('lastsix.js').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /\brequire\s*\(|^\s*import\s|\bfetch\s*\(|\bprocess\.|Date\.now|new Date|Math\.random/m);
});

test('names that every JavaScript object also has (constructor, toString) are read as plain names', () => {
  let r = census(withJobKey('    needs: constructor'));
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.deepEqual(r.notUnderstood.map((n) => n.why), ['needs: names a job that is not in this workflow']);
  r = census(withRun('constructor'));
  assert.equal(r.harness.state, 'OPEN');
  assert.match(K.report(r, {}), /^ {2}:128 {2}constructor {3}\(not known: is not a program this tool knows\)$/m);
  r = census(withStepKey('env:\n          constructor: 1\n          toString: 2'));
  assert.equal(r.harness.state, 'CLOSED');
  r = census(change(PATCHED, '  typecheck:\n', '  toString:\n'));
  assert.equal(r.harness.state, 'CLOSED');
  assert.equal(r.jobs[0].id, 'toString');
});

test('default discovery: .ts test files are found only by a Node that strips types, so they are not counted as launched', () => {
  // `node --test` with no argument in mcp/: on Node 22.18+ and 24 this finds mcp/test/*.test.ts, on older Node it does not
  const r = census(change(CI, 'run: npm --prefix mcp test', 'run: cd mcp && node --test'));
  assert.equal(r.mcp.reached, 3);
  assert.equal(r.mcp.state, 'UNDECIDED');
  assert.match(r.mcp.files[0].by[0].issues[0].text, /default discovery of \.ts test files depends on the Node version/);
});

// ---------------------------------------------------------------- consistency checks (files of this folder against each other)

test('consistency check: each snapshot is the bytes its sidecar records', () => {
  for (const f of ['ci.yml', 'run-tests.mjs.txt', 'mcp-package.json', 'root-package.json', 'aster-facts.json']) {
    const side = JSON.parse(read(`snapshots/${f}.provenance.json`));
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(HERE, 'snapshots', f))).digest('hex');
    assert.equal(sha, side.writtenSha256, f);
    assert.equal(side.commit, facts.commit, f);
    assert.match(side.repo, /asteroid-mining-planner/);
  }
});

test('consistency check (golden file): example.txt is what the tool prints for the snapshot; the command line exits as documented', () => {
  const cli = path.join(HERE, 'last-six.mjs');
  const run = (...a) => spawnSync(process.execPath, [cli, ...a], { encoding: 'utf8' });
  const snap = run('--snapshot');
  assert.equal(snap.status, 1);
  assert.equal(snap.stdout, read('example.txt'));
  assert.match(snap.stdout, /^OPEN: no CI step runs the Slice 16 harness suite\.$/m);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'last-six-cli-'));
  try {
    const file = (name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };
    const closed = run('--snapshot', '--ci', file('ci.yml', PATCHED));
    assert.equal(closed.status, 0);
    assert.match(closed.stdout, /^CLOSED: a CI step runs every harness test file, after the MCP build it needs\.$/m);
    const json = JSON.parse(run('--snapshot', '--json').stdout);
    assert.equal(json.result.harness.state, 'OPEN');
    assert.equal(json.result.triggers.state, 'triggered');
    assert.equal(json.result.trusted.actions.length, 10);
    assert.deepEqual(json.result.notUnderstood, []);
    // exit 1 for each definite "not gated", exit 2 for UNDECIDED
    const exits = { 'cannot-fail.yml': [withStepKey('continue-on-error: true'), 1, /^CANNOT FAIL: /m], 'dispatch.yml': [withOn('on: workflow_dispatch\n'), 1, /^NOT TRIGGERED: /m],
      'early.yml': [insertAfter(CI, '        run: npm --prefix mcp ci\n\n', stepText), 1, /^RUN BEFORE BUILD: /m], 'if.yml': [withStepKey('if: false'), 2, /^UNDECIDED: /m],
      'pipe.yml': [withRun(`${HARNESS_RUN} | tee out.txt`), 2, /^UNDECIDED: /m], 'flow.yml': [`${CI}\n  extra:\n    runs-on: ubuntu-latest\n    steps: [{run: "${HARNESS_RUN}"}]\n`, 2, /^UNDECIDED: 2 things in the workflow or its scripts were not understood/m],
      'unknown-key.yml': [withJobKey('    snapshot: true'), 2, /^UNDECIDED: 1 thing in the workflow or its scripts was not understood/m] };
    for (const [name, [wf, code, line]] of Object.entries(exits)) {
      const r = run('--snapshot', '--ci', file(name, wf));
      assert.equal(r.status, code, name);
      assert.match(r.stdout, line, name);
      assert.match(r.stdout, /^triggers /m, name);
    }
    const refused = run(tmp);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /refused \(not_found\)/);
    // a --ci path that is not a readable file is a refusal, not a stack trace with exit 1
    for (const [target, code] of [[path.join(tmp, 'absent.yml'), 'not_found'], [tmp, 'not_a_file']]) {
      const r = run('--snapshot', '--ci', target);
      assert.equal(r.status, 2, target);
      assert.match(r.stderr, new RegExp(`^refused \\(${code}\\): `), target);
      assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
      assert.equal(JSON.parse(run('--snapshot', '--json', '--ci', target).stdout).refusal.code, code);
    }
    // a workflow with U+2028 in a comment used to end in an uncaught TypeError, exit 1
    const ls = run('--snapshot', '--ci', file('ls.yml', change(PATCHED, 'name: CI\n', 'name: CI\n# note\u2028here\n')));
    assert.equal(ls.status, 2);
    assert.equal(ls.stderr, '');
    assert.match(ls.stdout, /^ {2}\.github\/workflows\/ci\.yml:2 {2}# note\\u2028here {2}\(the character U\+2028, /m);
    assert.match(ls.stdout, /^UNDECIDED: 1 thing in the workflow or its scripts was not understood/m);
    assert.equal(run().status, 3);
    assert.equal(run('--snapshot', tmp).status, 3);
    assert.equal(run('--nope').status, 3);
    const help = run('--help');
    assert.equal(help.status, 0);
    for (const word of ['CLOSED', 'OPEN', 'PARTIAL', 'RUN_BEFORE_BUILD', 'CANNOT_FAIL', 'NOT_TRIGGERED', 'UNDECIDED']) assert.ok(help.stdout.includes(word), `--help names ${word}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the command line on a checkout: the lists it gathers are of the working tree, with git and without', () => {
  // A stand-in checkout built from the snapshots: the workflow, the nine test files as stubs, the runner and both package files.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'last-six-co-'));
  try {
    const put = (rel, text) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    const drop = (rel) => fs.rmSync(path.join(tmp, rel), { force: true });
    put('.github/workflows/ci.yml', CI);
    for (const f of [...facts.harnessTests, ...facts.mcpTests]) put(f.path, '// stand-in\n');
    for (const f of Object.keys(table)) put(f, table[f]);
    put('tools/slice16-harness/mcp-client.mjs', `${sparse(facts.mcpClient)}\n`);
    const cli = path.join(HERE, 'last-six.mjs');
    const run = (...a) => spawnSync(process.execPath, [cli, tmp, '--no-patch-check', ...a], { encoding: 'utf8' });
    const check = (how) => {
      let r = run();
      assert.equal(r.status, 1, `${how}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /^OPEN: no CI step runs the Slice 16 harness suite\.$/m, how);
      assert.match(r.stdout, new RegExp(`^source .*files from ${how === 'git' ? 'git ls-files' : 'directory listing \\(not a git checkout\\)'}`, 'm'), how);
      assert.match(r.stdout, /^ {2}tools\/run-tests\.mjs {2}c7009c1 {2}same /m, how);
      assert.match(r.stdout, /^ {2}tools\/setup-hooks\.mjs {2}9322683 {2}NOT COMPARED \(could not be read\) /m, `${how}: the stand-in has no such file`);
      assert.match(r.stdout, /^files that name slice16-harness: 0; files that hold a quoted --test: 1; \.npmrc files: 0$/m, how);
      // a test file, not committed, that names the harness: the runner would walk it here
      put('tests/zz-harness.test.mjs', "spawnSync('node', ['--test', 'tools/slice16-harness/test/grade.test.mjs']);\n");
      r = run();
      assert.equal(r.status, 2, how);
      assert.match(r.stdout, /tools\/run-tests\.mjs runs the test files under tests, src\/v2, where tests\/zz-harness\.test\.mjs names slice16-harness; tests\/zz-harness\.test\.mjs starts a test run of its own/, how);
      // one that names nothing and starts a run of its own
      put('tests/zz-harness.test.mjs', "spawnSync(process.execPath, ['--test'], { cwd: root });\n");
      r = run();
      assert.equal(r.status, 2, how);
      assert.match(r.stdout, /where tests\/zz-harness\.test\.mjs starts a test run of its own \(its text holds a quoted --test\): a file there may launch the suite itself/, how);
      drop('tests/zz-harness.test.mjs');
      // an .npmrc is counted, and the runner changed by one line is no longer the file read by hand
      put('.npmrc', 'node-options=--test-only\n');
      assert.equal(JSON.parse(run('--json').stdout).result.npmConfigFiles, 1, how);
      drop('.npmrc');
      put('tools/run-tests.mjs', table['tools/run-tests.mjs'].replace("const searchRoots = ['tests', path.join('src', 'v2')];", "const searchRoots = ['tests', path.join('src', 'v2')];\nsearchRoots.push('tools');"));
      r = run();
      assert.equal(r.status, 2, how);
      assert.match(r.stdout, /tools\/run-tests\.mjs is not the file read by hand at 50272cc/, how);
      put('tools/run-tests.mjs', table['tools/run-tests.mjs']);
      assert.equal(run().status, 1, `${how}: back to the start`);
    };
    check('directory');
    // the same tree as a git checkout: tracked files, and untracked ones git does not ignore
    execFileSync('git', ['init', '-q', tmp]);
    put('.gitignore', 'tests/scratch/\n');
    execFileSync('git', ['-C', tmp, 'add', '-A']);
    check('git');
    put('tests/scratch/ignored.test.mjs', "// tools/slice16-harness, ['--test']\n");
    assert.equal(run().status, 1, 'a file git ignores is not a file CI has');
    // With the patch, this stand-in is not CLOSED: the scripts and the tsconfig the verdict leans on are not there to compare.
    put('.github/workflows/ci.yml', PATCHED);
    const p = run();
    assert.equal(p.status, 2);
    assert.match(p.stdout, /^UNDECIDED: a CI step launches harness test files, but under something this tool does not evaluate/m);
    assert.match(p.stdout, /mcp\/tsconfig\.json could not be read, so it was not compared with the file read by hand at 50272cc/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the saved reproductions say what the README says: 190 of 191 bare, 191 of 191 in the patched job', () => {
  const readme = read('README.md');
  for (const f of ['evidence/reproduction-node22.txt', 'evidence/reproduction-node24.txt']) {
    const t = read(f);
    assert.ok(t.includes(facts.commit), `${f} is of the snapshot commit`);
    const a = /A\. clean clone[\s\S]*?exit (\d+); tests (\d+), pass (\d+), fail (\d+)/.exec(t);
    assert.deepEqual(a.slice(1).map(Number), [1, 191, 190, 1], f);
    assert.match(t, /failed: A7-4: Google emits no non-string enum member/);
    assert.match(t, /reason printed: MCP server build not found at <clone>\/mcp\/dist\/mcp\/src\/index\.js\./);
    const b = /ok {3}Slice 16 harness tests[^\n]*\n[^\n]*\n\s+tests (\d+), pass (\d+), fail (\d+)/.exec(t);
    assert.deepEqual(b.slice(1).map(Number), [191, 191, 0], f);
    assert.equal((t.match(/^ {3}ok {3}/gm) || []).length, 6, `${f}: six run lines, all ok`);
    assert.match(t, /^RESULT: every run line of the patched mcp job exited 0\.$/m);
    assert.match(t, /ok {3}Slice 16 harness tests[^\n]*\n[^\n]*\n[^\n]*\n\s+files this step changed \(git status\): none$/m, `${f}: the new step leaves the tree as it found it`);
    // the eval step, which was already in the job, is the one that rewrites tracked files
    assert.match(t, /^changed in the clone after the job \(the first is the patch itself\): M \.github\/workflows\/ci\.yml, M mcp\/eval\/slice15-eval-report\.json, M mcp\/eval\/slice15-eval-summary\.md$/m);
    assert.match(t, /^C\. the new step again, in a network namespace with no interfaces\n {3}\$ unshare -rn [^\n]+\n {3}exit 0; tests 191, pass 191, fail 0, skipped 0$/m, `${f}: no network needed`);
  }
  assert.match(read('evidence/reproduction-node22.txt'), /^node {6}v22\./m);
  assert.match(read('evidence/reproduction-node24.txt'), /^node {6}v24\./m);
  assert.match(readme, /190 of 191/);
  assert.match(readme, /191 of 191/);
});

test('DISPATCH.md carries the patch whole and quotes STATUS.md exactly', () => {
  const d = read('DISPATCH.md');
  const patch = read('aster-ci-harness.patch');
  assert.ok(d.includes(patch.trimEnd()), 'the dispatch is self-contained');
  const marker = /COPY-VERSION: ([A-Z0-9-]+)/.exec(d)[1];
  assert.match(marker, /^CI-L4-1-HARNESS-\d{4}-\d\d-\d\d-[A-Z]$/);
  assert.ok(d.split(marker).length - 1 >= 2, 'the marker is stated and then verified');
  for (const n of [368, 420]) assert.ok(d.includes(facts.status.find((s) => s.line === n).text), `STATUS.md:${n} quoted verbatim`);
  assert.ok(d.includes(facts.commit.slice(0, 7)));
  assert.match(d, /Never `?git push`?/);
  // every staging command names one path, and only the three in scope
  const adds = d.split('\n').filter((l) => l.startsWith('git add '));
  assert.deepEqual(adds, ['git add .dispatch-scope', 'git add .github/workflows/ci.yml', 'git add STATUS.md']);
  // the blob ids the dispatch gates on are the ones git computes
  const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(patch);
  const hash = (text) => execFileSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8' }).trim();
  assert.ok(hash(CI).startsWith(m[1]) && d.includes(`begins \`${m[1]}\``));
  assert.ok(hash(PATCHED).startsWith(m[2]) && d.includes(`begins \`${m[2]}\``));
  // the replacement STATUS lines are single lines and keep the item number and label
  assert.match(d, /^\*\*CI gap \(L4-1\), partly closed:\*\* .*no green Actions run recorded yet.*$/m);
  assert.match(d, /^7\. CI hardening \(L4-1\/L4-3\): .*Still to do: truthful default `npm test`\.$/m);
  assert.ok(d.includes(HARNESS_RUN));
});

// ---------------------------------------------------------------- against the repository itself

test('against the Aster checkout, when it is here: every snapshot, quoted line and file list is what git holds at the commit', (t) => {
  if (!fs.existsSync(path.join(ASTER, '.git'))) return t.skip(`${ASTER} is not present`);
  const git = (...a) => execFileSync('git', ['-C', ASTER, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const gitBytes = (...a) => execFileSync('git', ['-C', ASTER, ...a], { maxBuffer: 64 * 1024 * 1024 });
  try { git('cat-file', '-e', `${facts.commit}^{commit}`); } catch { return t.skip(`commit ${facts.commit.slice(0, 7)} is not in this clone`); }
  // the four verbatim snapshots, byte for byte
  for (const [snap, file] of [['ci.yml', '.github/workflows/ci.yml'], ['run-tests.mjs.txt', 'tools/run-tests.mjs'], ['mcp-package.json', 'mcp/package.json'], ['root-package.json', 'package.json']]) {
    assert.ok(gitBytes('show', `${facts.commit}:${file}`).equals(fs.readFileSync(path.join(HERE, 'snapshots', snap))), `snapshots/${snap} is ${file} at ${facts.commit.slice(0, 7)}, byte for byte`);
  }
  for (const [key, file] of [['status', 'STATUS.md'], ['agents', 'AGENTS.md'], ['mcpClient', 'tools/slice16-harness/mcp-client.mjs'], ['pipelineConnect', 'tools/slice16-harness/test/pipeline.test.mjs'], ['rootScripts', 'package.json']]) {
    const lines = git('show', `${facts.commit}:${file}`).split('\n');
    for (const q of facts[key]) assert.equal(lines[q.line - 1], q.text, `${file}:${q.line}`);
  }
  for (const s of facts.sources) assert.equal(git('rev-parse', `${facts.commit}:${s.path}`).trim(), s.blob, s.path);
  // the six and the three are the test files git tracks there, with these blob ids
  const tree = git('ls-tree', '-r', facts.commit, 'tools/slice16-harness/test', 'mcp/test').trim().split('\n').map((l) => /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(l)).map((m) => ({ path: m[2], blob: m[1] }));
  assert.deepEqual(tree.filter((f) => /\.test\.mjs$/.test(f.path) && f.path.startsWith('tools/')), facts.harnessTests);
  assert.deepEqual(tree.filter((f) => /\.test\.ts$/.test(f.path) && f.path.startsWith('mcp/')), facts.mcpTests);
  assert.equal(facts.harnessTests.length, 6);
  assert.equal(facts.mcpTests.length, 3);
  // no workflow other than ci.yml exists at that commit
  assert.deepEqual(git('ls-tree', '-r', '--name-only', facts.commit, '.github').trim().split('\n'), ['.github/workflows/ci.yml']);
  assert.deepEqual(facts.workflowFiles, ['.github/workflows/ci.yml']);
  // the tracked files whose text names the harness, by git's own search
  const grep = git('grep', '-l', '--fixed-strings', 'slice16-harness', facts.commit).trim().split('\n').map((l) => l.slice(facts.commit.length + 1)).sort();
  assert.deepEqual(facts.harnessMentions, grep);
  assert.deepEqual(facts.nestedLaunches, git('grep', '-l', '-E', '-e', K.NESTED_LAUNCH.source, facts.commit).trim().split('\n').map((l) => l.slice(facts.commit.length + 1)).sort());
  assert.deepEqual(facts.npmConfigFiles, git('ls-tree', '-r', '--name-only', facts.commit).trim().split('\n').filter((f) => /(^|\/)\.npmrc$/.test(f)));
  // the files read by hand: the ids the tool carries are git's at that commit, and its own hash of each file's text agrees
  for (const x of K.READ_BY_HAND) {
    assert.equal(git('rev-parse', `${facts.commit}:${x.path}`).trim(), x.blob, x.path);
    assert.equal(K.blobId(git('show', `${facts.commit}:${x.path}`)), x.blob, x.path);
  }
  // what was read in them, checked where a line can show it
  const at = (f) => git('show', `${facts.commit}:${f}`);
  assert.deepEqual([JSON.parse(at('mcp/tsconfig.json')).compilerOptions.outDir, JSON.parse(at('mcp/tsconfig.json')).compilerOptions.rootDir, JSON.parse(at('mcp/tsconfig.json')).compilerOptions.noEmit], ['dist', '..', undefined]);
  assert.equal((at('tests/v2-slice5-cutover.test.mjs').match(/['"`]--test['"`]/g) || []).length, 1);
  assert.match(at('tests/v2-slice5-cutover.test.mjs'), /\['--test', 'tests\/v2-slice4-cutover\.test\.mjs'\],/);
  assert.match(at('mcp/scripts/bake-provenance.mjs'), /^rmSync\(assetRoot, \{ recursive: true, force: true \}\);$/m);
  assert.equal((at('mcp/scripts/bake-provenance.mjs').match(/rmSync\(|unlinkSync\(|renameSync\(/g) || []).length, 1, 'one removal, of its own asset directory');
  assert.doesNotMatch(at('tools/setup-hooks.mjs'), /node:fs|writeFile|rmSync/);
  // The model on the whole tree at that commit, every file readable as a checkout would have it: the same two verdicts
  // as the snapshot gives, with nothing left over.
  const everyFile = git('ls-tree', '-r', '--name-only', facts.commit).trim().split('\n');
  const whole = (wf) => K.census({ ...input(wf), blobOf: undefined, readFile: (p2) => (everyFile.includes(p2) ? at(p2) : null) });
  for (const [wf, verdict] of [[CI, 'OPEN'], [PATCHED, 'CLOSED']]) {
    const w = whole(wf);
    assert.equal(w.harness.state, verdict);
    assert.equal(w.mcp.state, 'CLOSED');
    assert.deepEqual(w.notUnderstood, []);
    assert.ok(w.readByHand.every((x) => x.same));
    // the two reports differ only in whether a script a command runs was read (the snapshot holds none of them)
    const same = (t) => t.replace(/script (not read|read: it names neither the harness nor a --test launch)/g, 'script');
    assert.equal(same(K.report(w, {})), same(K.report(census(wf), {})));
    assert.notEqual(K.report(w, {}), K.report(census(wf), {}));
  }
  // none of them is a file a CI command runs: no command the model lists names one
  const r = census(CI);
  const named = new Set(r.trusted.commands.flatMap((c) => c.text.split(/\s+/)).concat(r.jobs.flatMap((j) => j.runs.flatMap((x) => x.run.split(/\s+/)))));
  for (const f of facts.harnessMentions) assert.ok(![...named].some((w) => w === f || w.endsWith(`/${path.basename(f)}`) || w === path.basename(f)), `${f} is not named by a CI command`);
});
