// Tests for Last Six. From the bank root: node --test ideas/51-last-six/last-six.test.mjs
// Node built-ins and git only; offline. The tests that compare with the Aster checkout skip
// themselves, saying why, when /home/user/asteroid-mining-planner is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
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
const input = (workflowText) => ({
  workflowText, workflowPath: '.github/workflows/ci.yml',
  files: [...facts.harnessTests, ...facts.mcpTests].map((f) => f.path),
  readFile: (p) => (p in table ? table[p] : null),
  statusText: sparse(facts.status), mcpClientText: sparse(facts.mcpClient),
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

test('the workflow parser reads the snapshot: five jobs, every run line where the file has it', () => {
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
  assert.deepEqual(wf.jobs[4].steps.filter((s) => s.run).map((s) => s.runLine), [116, 119, 122, 125, 128]);
  assert.equal(wf.jobs[4].name, 'mcp (build, test, eval)');
});

test('at the snapshot commit: harness suite 0 of 6 in CI, MCP suite 3 of 3, exit 1', () => {
  const r = census(CI);
  assert.equal(r.harness.total, 6);
  assert.equal(r.harness.reached, 0);
  assert.equal(r.harness.state, 'OPEN');
  assert.equal(K.exitCode(r), 1);
  assert.equal(r.mcp.total, 3);
  assert.equal(r.mcp.reached, 3);
  assert.equal(r.mcp.state, 'CLOSED');
  for (const f of r.mcp.files) {
    assert.equal(f.by[0].job, 'mcp');
    assert.equal(f.by[0].line, 122);
    assert.deepEqual(f.by[0].chain, ['npm --prefix mcp test', '[mcp/package.json "test"]', 'node --test dist/mcp/test/*.js']);
  }
  assert.deepEqual(r.notUnderstood, []);
  assert.equal(r.harnessNeedsMcpBuild, true);
});

test('the six and the three are the files git tracks (names pinned; six plus three is the nine the census of idea 25 prints)', () => {
  assert.deepEqual(facts.harnessTests.map((f) => path.basename(f.path)), ['dd-rulings.test.mjs', 'grade.test.mjs', 'grader.test.mjs', 'pipeline.test.mjs', 'remediation.test.mjs', 'runtime-guards.test.mjs']);
  assert.deepEqual(facts.mcpTests.map((f) => path.basename(f.path)), ['compute-tools.test.ts', 'envelope.test.ts', 'provenance-bake.test.ts']);
  assert.equal(facts.harnessTests.length + facts.mcpTests.length, 9);
});

test("Aster's own runner does not walk the harness directory", () => {
  const r = census(CI);
  assert.deepEqual(r.runner.roots, ['tests', 'src/v2']);
  assert.equal(r.runner.coversHarness, false);
  assert.equal(r.runner.job, 'full-tests');
  assert.equal(r.runner.line, 94);
  // read from the runner's own text, not typed here
  assert.match(table['tools/run-tests.mjs'], /const searchRoots = \['tests', path\.join\('src', 'v2'\)\];/);
  assert.deepEqual(K.runnerRoots("const searchRoots = ['tests', 'tools/slice16-harness'];"), ['tests', 'tools/slice16-harness']);
  // a runner that did walk tools/ would close the gap for the .test.mjs files
  const widened = { ...input(CI), readFile: (p) => (p === 'tools/run-tests.mjs' ? table[p].replace("['tests', path.join('src', 'v2')]", "['tests', 'tools']") : table[p] ?? null) };
  const w = K.census(widened);
  assert.equal(w.harness.reached, 6);
  assert.equal(w.runner.coversHarness, true);
  assert.equal(w.harness.state, 'RUN_BEFORE_BUILD', 'full-tests has no MCP build, so one test would fail there');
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
});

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
  for (const other of ['typecheck', 'build', 'golden-numbers', 'full-tests']) {
    assert.deepEqual(wf.jobs.find((x) => x.id === other), K.parseWorkflow(CI).jobs.find((x) => x.id === other));
  }
  assert.equal(STEP.filter((l) => l.trim()).length, 5, 'five non-blank added lines');
});

test('with the patch: 6 of 6, after the MCP build, exit 0', () => {
  const r = census(PATCHED);
  assert.equal(r.harness.reached, 6);
  assert.equal(r.harness.state, 'CLOSED');
  assert.equal(K.exitCode(r), 0);
  for (const f of r.harness.files) {
    assert.equal(f.by.length, 1);
    assert.equal(f.by[0].job, 'mcp');
    assert.equal(f.by[0].mcpBuiltEarlierInJob, true);
    assert.equal(f.by[0].conditional, false);
  }
  assert.equal(r.mcp.state, 'CLOSED', 'the MCP suite is still run');
});

test('the patch is cut against the snapshot commit', () => {
  const side = JSON.parse(read('snapshots/ci.yml.provenance.json'));
  const m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/m.exec(read('aster-ci-harness.patch'));
  assert.ok(side.committedBlob.startsWith(m[1]), 'the patch preimage is the snapshotted blob');
  assert.equal(side.commit, facts.commit);
  assert.equal(side.readMatchesCommitted, true);
});

// ---- a step in the wrong place, or one that only looks like it runs the suite
const stepText = ['      - name: Slice 16 harness tests', `        run: ${HARNESS_RUN}`, ''].join('\n');
const withoutStep = CI;
const insertAfter = (wf, anchor, text) => { assert.ok(wf.includes(anchor), anchor); return wf.replace(anchor, anchor + text); };

test('the same step in full-tests, or before the build, is caught: one test needs the MCP build', () => {
  const inFull = insertAfter(withoutStep, '        run: node tools/run-tests.mjs\n\n', stepText);
  let r = census(inFull);
  assert.equal(r.harness.reached, 6);
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD');
  assert.equal(K.exitCode(r), 1);
  assert.equal(r.harness.files[0].by[0].job, 'full-tests');
  const early = insertAfter(withoutStep, '        run: npm --prefix mcp ci\n\n', stepText);
  r = census(early);
  assert.equal(r.harness.state, 'RUN_BEFORE_BUILD');
  assert.equal(r.harness.files[0].by[0].job, 'mcp');
  // if the harness stops needing the build, the same placement is simply CLOSED
  const noNeed = K.census({ ...input(inFull), mcpClientText: '// no refusal here' });
  assert.equal(noNeed.harnessNeedsMcpBuild, false);
  assert.equal(noNeed.harness.state, 'CLOSED');
});

test('look-alikes do not count: a comment, a typo, the wrong extension, a directory, a name', () => {
  const variants = {
    commented: PATCHED.replace(`        run: ${HARNESS_RUN}`, `        # run: ${HARNESS_RUN}\n        run: echo skipped`),
    typo: PATCHED.replace(HARNESS_RUN, 'node --test tools/slice16-harnes/test/*.test.mjs'),
    extension: PATCHED.replace(HARNESS_RUN, 'node --test tools/slice16-harness/test/*.test.js'),
    directory: PATCHED.replace(HARNESS_RUN, 'node --test tools/slice16-harness/test/'),
    nameOnly: PATCHED.replace(`        run: ${HARNESS_RUN}`, '        run: node --version'),
  };
  for (const [name, wf] of Object.entries(variants)) {
    const r = census(wf);
    assert.equal(r.harness.reached, 0, name);
    assert.equal(r.harness.state, 'OPEN', name);
    assert.equal(K.exitCode(r), 1, name);
  }
});

test('two of six is PARTIAL; an unmodelled command that names the harness is UNDECIDED, not OPEN', () => {
  const two = PATCHED.replace(HARNESS_RUN, 'node --test tools/slice16-harness/test/grade.test.mjs tools/slice16-harness/test/grader.test.mjs');
  let r = census(two);
  assert.equal(r.harness.reached, 2);
  assert.equal(r.harness.state, 'PARTIAL');
  assert.equal(K.exitCode(r), 1);
  const script = PATCHED.replace(HARNESS_RUN, 'bash scripts/run-suite.sh tools/slice16-harness');
  r = census(script);
  assert.equal(r.harness.state, 'UNDECIDED');
  assert.equal(K.exitCode(r), 2);
  assert.equal(r.notUnderstood.length, 1);
  assert.match(r.notUnderstood[0].where, /ci\.yml:128$/);
});

test('other ways of writing the same launch are read the same way', () => {
  const forms = {
    flags: 'node --test --test-reporter spec --test-timeout=60000 tools/slice16-harness/test/*.test.mjs',
    braces: 'node --test tools/slice16-harness/test/{dd-rulings,grade,grader,pipeline,remediation,runtime-guards}.test.mjs',
    cd: 'cd tools/slice16-harness && node --test test/*.test.mjs',
    noArgument: 'cd tools/slice16-harness && node --test',
    block: '|\n          echo harness\n          node --test tools/slice16-harness/test/*.test.mjs',
    env: 'CI=true node --test "tools/slice16-harness/test/*.test.mjs"',
  };
  for (const [name, run] of Object.entries(forms)) {
    const r = census(PATCHED.replace(`run: ${HARNESS_RUN}`, `run: ${run}`));
    assert.equal(r.harness.reached, 6, name);
    assert.equal(r.harness.state, 'CLOSED', name);
  }
  const wd = PATCHED.replace(`        run: ${HARNESS_RUN}`, '        working-directory: tools/slice16-harness\n        run: node --test test/*.test.mjs');
  assert.equal(census(wd).harness.state, 'CLOSED');
});

test('npm --prefix, cd and working-directory all reach the MCP package script (idea 25 does not model --prefix)', () => {
  const base = CI;
  const forms = [
    base,
    base.replace('run: npm --prefix mcp test', 'run: cd mcp && npm test'),
    base.replace('run: npm --prefix mcp test', 'run: npm --prefix=mcp test'),
    base.replace('        run: npm --prefix mcp test', '        working-directory: mcp\n        run: npm test'),
    base.replace('run: npm --prefix mcp test', 'run: npm -C mcp run test'),
  ];
  for (const wf of forms) {
    const r = census(wf);
    assert.equal(r.mcp.reached, 3);
    assert.equal(r.mcp.state, 'CLOSED');
  }
  // without the step, the MCP suite is not run, and the build the harness needs is gone too
  const gone = census(PATCHED.replace('run: npm --prefix mcp test', 'run: npm --prefix mcp ci'));
  assert.equal(gone.mcp.state, 'OPEN');
  assert.equal(gone.harness.state, 'RUN_BEFORE_BUILD');
  // a package with no test script is reported, not counted
  const noScript = K.census({ ...input(CI), readFile: (p) => (p === 'mcp/package.json' ? '{"scripts":{}}' : table[p] ?? null) });
  assert.equal(noScript.mcp.state, 'OPEN');
  assert.match(noScript.notUnderstood[0].why, /no "test" script/);
});

test('a job or step under `if:` is marked conditional', () => {
  const r = census(PATCHED.replace('  mcp:\n    name: mcp (build, test, eval)', '  mcp:\n    name: mcp (build, test, eval)\n    if: github.event_name == \'push\''));
  assert.equal(r.harness.state, 'CLOSED');
  assert.equal(r.harness.files[0].by[0].conditional, true);
  assert.match(K.report(r, {}), /\(conditional\)/);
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
  assert.deepEqual(K.tokenize('node --test "x y" z'), ['node', '--test', 'x y', 'z']);
  assert.deepEqual(K.defaultDiscovery('t', ['t/test/a.mjs', 't/x.test.mjs', 't/x.mjs', 't/node_modules/p/test/a.js', 'u/test/a.mjs']), ['t/test/a.mjs', 't/x.test.mjs']);
});

test('the workflow parser: block scalars, comments, list items flush with steps:, and what it will not guess', () => {
  const wf = K.parseWorkflow(['name: x', 'jobs:', '  a:', '    steps:', '    - name: one', '      run: |', '        echo 1   # not a comment to YAML, kept',
    '        echo 2', '    - run: echo "# not a comment"   # a comment', '  b:', '    if: false', '    steps:', '      - uses: actions/checkout@v4', '        with:', '          fetch-depth: 0', '      - run: >', '          echo', '          folded', ''].join('\n'));
  assert.deepEqual(wf.jobs.map((j) => j.id), ['a', 'b']);
  assert.equal(wf.jobs[0].steps[0].run, 'echo 1   # not a comment to YAML, kept\necho 2');
  assert.equal(wf.jobs[0].steps[1].run, 'echo "# not a comment"');
  assert.equal(wf.jobs[1].if, 'false');
  assert.equal(wf.jobs[1].steps[0].uses, 'actions/checkout@v4');
  assert.equal(wf.jobs[1].steps[1].run, 'echo folded');
  const odd = K.parseWorkflow('jobs:\n  not a job id\n');
  assert.equal(odd.notUnderstood.length, 1);
});

test('snapshots are the bytes their sidecars record', () => {
  for (const f of ['ci.yml', 'run-tests.mjs.txt', 'mcp-package.json', 'root-package.json', 'aster-facts.json']) {
    const side = JSON.parse(read(`snapshots/${f}.provenance.json`));
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(HERE, 'snapshots', f))).digest('hex');
    assert.equal(sha, side.writtenSha256, f);
    assert.equal(side.commit, facts.commit, f);
    assert.match(side.repo, /asteroid-mining-planner/);
  }
});

test('example.txt is what the tool prints for the snapshot, and the command line exits as documented', () => {
  const cli = path.join(HERE, 'last-six.mjs');
  const run = (...a) => spawnSync(process.execPath, [cli, ...a], { encoding: 'utf8' });
  const snap = run('--snapshot');
  assert.equal(snap.status, 1);
  assert.equal(snap.stdout, read('example.txt'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'last-six-cli-'));
  try {
    const p = path.join(tmp, 'ci.yml'); fs.writeFileSync(p, PATCHED);
    const closed = run('--snapshot', '--ci', p);
    assert.equal(closed.status, 0);
    assert.match(closed.stdout, /^CLOSED: a CI step runs every harness test file, after the MCP build it needs\.$/m);
    const json = JSON.parse(run('--snapshot', '--json').stdout);
    assert.equal(json.result.harness.state, 'OPEN');
    const refused = run(tmp);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /refused \(not_found\)/);
    assert.equal(run().status, 3);
    assert.equal(run('--snapshot', tmp).status, 3);
    assert.equal(run('--nope').status, 3);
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

test('against the Aster checkout, when it is here: the quoted lines and files are the committed ones', (t) => {
  if (!fs.existsSync(path.join(ASTER, '.git'))) return t.skip(`${ASTER} is not present`);
  const git = (...a) => execFileSync('git', ['-C', ASTER, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  try { git('cat-file', '-e', `${facts.commit}^{commit}`); } catch { return t.skip(`commit ${facts.commit.slice(0, 7)} is not in this clone`); }
  assert.equal(git('show', `${facts.commit}:.github/workflows/ci.yml`), CI);
  for (const [key, file] of [['status', 'STATUS.md'], ['agents', 'AGENTS.md'], ['mcpClient', 'tools/slice16-harness/mcp-client.mjs'], ['pipelineConnect', 'tools/slice16-harness/test/pipeline.test.mjs'], ['rootScripts', 'package.json']]) {
    const lines = git('show', `${facts.commit}:${file}`).split('\n');
    for (const q of facts[key]) assert.equal(lines[q.line - 1], q.text, `${file}:${q.line}`);
  }
  const tracked = git('ls-tree', '-r', '--name-only', facts.commit, 'tools/slice16-harness/test', 'mcp/test').trim().split('\n');
  assert.deepEqual(tracked.filter((f) => /\.test\.(mjs|ts)$/.test(f)).sort(), [...facts.harnessTests, ...facts.mcpTests].map((f) => f.path).sort());
  // no workflow other than ci.yml exists at that commit
  assert.deepEqual(git('ls-tree', '-r', '--name-only', facts.commit, '.github').trim().split('\n'), ['.github/workflows/ci.yml']);
});
