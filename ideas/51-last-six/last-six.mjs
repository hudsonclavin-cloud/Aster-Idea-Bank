#!/usr/bin/env node
// Last Six, command line. Says whether Aster's CI gates the Slice 16 harness suite, and whether
// the bundled one-step patch still applies. It reads; it never writes to the checkout.
//
//   node ideas/51-last-six/last-six.mjs <aster-checkout> [--json] [--ci FILE] [--no-patch-check]
//   node ideas/51-last-six/last-six.mjs --snapshot [--json] [--ci FILE]
//
// Exit: 0 CLOSED; 1 a definite "not gated" (OPEN, PARTIAL, RUN_BEFORE_BUILD, CANNOT_FAIL,
// NOT_TRIGGERED); 2 refused or UNDECIDED; 3 usage. Exit 1 is never an error: a file that cannot
// be read, or a failure inside this tool, is a refusal (exit 2).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const K = createRequire(import.meta.url)('./lastsix.js');
const WORKFLOW = '.github/workflows/ci.yml';
const PATCH = path.join(HERE, 'aster-ci-harness.patch');
// git status may rewrite .git/index to refresh it; with this set it takes no such lock and writes nothing
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };

const HELP = `Last Six: is Aster's Slice 16 harness suite run by CI?

  node last-six.mjs <aster-checkout>   read a checkout's working tree (nothing is written to it)
  node last-six.mjs --snapshot         read the copies in this folder (Aster at the snapshot commit)

  --ci FILE           read this workflow file in place of ${WORKFLOW}
  --json              print the result as JSON
  --no-patch-check    skip "does aster-ci-harness.patch still apply" (checkout mode only)
  --help

The verdict is about the six test files in ${K.HARNESS_DIR}.
Exit 0: CLOSED. A step the tool followed line by line launches all six, after the MCP build,
        on push or pull_request, and the tool found nothing that would let a failing test
        leave the job green. Every command before that step in its job is one the tool
        follows or knows; what it relies on without following is printed (taken on trust,
        read by hand).
Exit 1: a definite "not gated":
        OPEN              no CI step launches any of them
        PARTIAL           some are launched, some are not
        RUN_BEFORE_BUILD  launched, but with no MCP build before them in the job
        CANNOT_FAIL       launched under continue-on-error: true
        NOT_TRIGGERED     the workflow is not started by push or pull_request
Exit 2: UNDECIDED, or refused (not an Aster checkout, a --ci file that cannot be read, a
        failure inside this tool). UNDECIDED means the tool met something it does not follow:
        YAML or shell it cannot place, an if:, a trigger filter, a shell other than bash or sh,
        a Node version other than a pinned 22 or 24, a node option it does not know, a module
        or reporter node is told to load, a ${{ }} expression in a script, a command
        or remote action it does not know before the launch in the same job, a build that is
        not guaranteed, a command that may end the job before the launch, a file it relies on
        that is no longer the one read by hand, a file that names the harness where a launch
        reaches it, or a second workflow file. The report lists each with its line.
Exit 3: usage.`;

function refuse(code, reason, help) {
  const r = { refusal: { code, reason, what_would_help: help } };
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else console.error(`refused (${code}): ${reason}\n  what would help: ${help}`);
  process.exit(2);
}

function parseArgs(argv) {
  const o = { json: false, snapshot: false, ci: null, patchCheck: true, target: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
    else if (a === '--json') o.json = true;
    else if (a === '--snapshot') o.snapshot = true;
    else if (a === '--no-patch-check') o.patchCheck = false;
    else if (a === '--ci') { o.ci = argv[++i]; if (!o.ci) { console.error('--ci needs a file'); process.exit(3); } }
    else if (a.startsWith('-')) { console.error(`unknown option ${a}\n\n${HELP}`); process.exit(3); }
    else if (o.target) { console.error('give one checkout'); process.exit(3); }
    else o.target = a;
  }
  if (o.snapshot === !!o.target) { console.error(`give a checkout or --snapshot (not both)\n\n${HELP}`); process.exit(3); }
  return o;
}

// the --ci file, or a refusal: a path that is not a readable file must not end as exit 1
function workflowText(file, shown) {
  let st = null;
  try { st = fs.statSync(file); } catch { /* reported below */ }
  if (!st) refuse('not_found', `${shown} does not exist`, 'pass --ci the path of a workflow file');
  if (!st.isFile()) refuse('not_a_file', `${shown} is not a file`, 'pass --ci the path of a workflow file');
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return refuse('unreadable', `${shown} could not be read (${e.code || e.message})`, 'pass --ci the path of a workflow file this user can read'); }
}

function fromSnapshot(o) {
  const snap = (f) => path.join(HERE, 'snapshots', f);
  const facts = JSON.parse(fs.readFileSync(snap('aster-facts.json'), 'utf8'));
  const table = {
    'tools/run-tests.mjs': fs.readFileSync(snap('run-tests.mjs.txt'), 'utf8'),
    'mcp/package.json': fs.readFileSync(snap('mcp-package.json'), 'utf8'),
    'package.json': fs.readFileSync(snap('root-package.json'), 'utf8'),
  };
  // STATUS.md and the MCP client are rebuilt from the quoted lines, at their own line numbers.
  const sparse = (rows) => { const out = []; for (const r of rows) out[r.line - 1] = r.text; return Array.from(out, (x) => x ?? '').join('\n'); };
  return {
    input: {
      workflowText: o.ci ? workflowText(o.ci, o.ci) : fs.readFileSync(snap('ci.yml'), 'utf8'), workflowPath: WORKFLOW,
      files: [...facts.harnessTests, ...facts.mcpTests].map((f) => f.path),
      readFile: (p) => (p in table ? table[p] : null),
      statusText: sparse(facts.status), mcpClientText: sparse(facts.mcpClient),
      // the snapshot holds three of Aster's files; for the rest it knows which tracked files name the harness,
      // which hold a quoted --test, which are .npmrc files, and the git blob id of each file
      // build-data.mjs recorded as a source
      harnessMentions: facts.harnessMentions, nestedLaunches: facts.nestedLaunches, npmConfigFiles: facts.npmConfigFiles,
      blobOf: (p) => facts.sources.find((s) => s.path === p)?.blob ?? null,
      otherWorkflows: facts.workflowFiles.filter((f) => f !== WORKFLOW),
    },
    meta: { source: `this folder's snapshots${o.ci ? ` (workflow from ${o.ci})` : ''}`, commit: `${facts.commit.slice(0, 7)} (${facts.commitDate})`, workflowPath: WORKFLOW },
  };
}

function fromCheckout(o) {
  const repo = path.resolve(o.target);
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) refuse('not_found', `${o.target} is not a directory`, 'pass the path of an asteroid-mining-planner checkout');
  const wfPath = o.ci ? path.resolve(o.ci) : path.join(repo, WORKFLOW);
  if (!o.ci && !fs.existsSync(wfPath)) refuse('not_found', `no ${WORKFLOW} in ${o.target}`, 'pass an Aster checkout, or --ci FILE');
  if (!fs.existsSync(path.join(repo, K.HARNESS_DIR))) refuse('not_found', `no ${K.HARNESS_DIR} in ${o.target}`, 'this question is about Aster (asteroid-mining-planner); pass that checkout');
  const git = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: GIT_ENV }).trim(); } catch { return null; } };
  let files = (git('ls-files', K.HARNESS_DIR, K.MCP_TEST_DIR) || '').split('\n').filter(Boolean);
  let listing = 'git ls-files';
  if (!files.length) {
    listing = 'directory listing (not a git checkout)';
    for (const d of [K.HARNESS_DIR, K.MCP_TEST_DIR]) {
      const abs = path.join(repo, d);
      if (fs.existsSync(abs)) for (const f of fs.readdirSync(abs)) files.push(`${d}/${f}`);
    }
  }
  // paths that climb out of the checkout are not read
  const within = (p) => { const abs = path.resolve(repo, p); return abs === repo || abs.startsWith(repo + path.sep) ? abs : null; };
  const read = (p) => { const abs = within(p); return abs && fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : null; };
  const isDir = (p) => { const abs = within(p); return !!abs && fs.existsSync(abs) && fs.statSync(abs).isDirectory(); };
  const wfDir = path.join(repo, path.dirname(WORKFLOW));
  const otherWorkflows = fs.existsSync(wfDir) ? fs.readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => `${path.dirname(WORKFLOW)}/${f}`).filter((f) => f !== WORKFLOW).sort() : [];
  // Three lists the model cannot make for itself: the files whose text names the harness, the
  // files whose text holds a quoted --test, and the .npmrc files. Tracked files, and untracked
  // ones git does not ignore (a file added to tests/ and not yet committed is still a file the
  // runner would walk here). Outside a git checkout the tree is walked instead.
  // `git grep` exits 1 when nothing matches, which is an empty list; any other failure leaves the list unknown.
  const inGit = listing === 'git ls-files';
  const grepList = (...a) => {
    try { return execFileSync('git', ['-C', repo, 'grep', '-l', '--untracked', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: GIT_ENV, maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean); }
    catch (e) { return e.status === 1 ? [] : undefined; }
  };
  const mentions = inGit ? grepList('--fixed-strings', '-e', K.HARNESS_WORD) : walkFor(repo, (t) => t.includes(K.HARNESS_WORD));
  const nested = inGit ? grepList('-E', '-e', K.NESTED_LAUNCH.source) : walkFor(repo, (t) => K.NESTED_LAUNCH.test(t));
  const rcs = inGit ? git('ls-files', '-co', '--exclude-standard', '--', ':(glob)**/.npmrc') : null;
  const npmrc = inGit ? (rcs == null ? undefined : rcs.split('\n').filter(Boolean)) : walkFor(repo, () => true).filter((f) => /(^|\/)\.npmrc$/.test(f));
  const head = git('log', '-1', '--format=%h (%cI)');
  const dirty = git('status', '--porcelain', '--', WORKFLOW, 'STATUS.md', 'package.json', 'mcp/package.json', ...K.READ_BY_HAND.map((x) => x.path));
  return {
    repo,
    input: {
      workflowText: workflowText(wfPath, o.ci || `${WORKFLOW} in ${o.target}`), workflowPath: WORKFLOW, files, readFile: read, isDir, otherWorkflows,
      statusText: read('STATUS.md') ?? undefined, mcpClientText: read('tools/slice16-harness/mcp-client.mjs') ?? undefined,
      harnessMentions: mentions, nestedLaunches: nested, npmConfigFiles: npmrc,
    },
    meta: {
      source: `${o.target} (working tree; files from ${listing}${dirty ? '; the files read have uncommitted changes' : ''})${o.ci ? `, workflow from ${o.ci}` : ''}`,
      commit: head || 'unknown (not a git checkout)', workflowPath: WORKFLOW,
    },
  };
}

// every file under `dir` whose text passes `test`; node_modules, .git and dist are left out, and files over 4 MB are not opened
function walkFor(dir, test) {
  const out = [];
  const visit = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!['node_modules', '.git', 'dist'].includes(e.name)) visit(p); continue; }
      if (!e.isFile() || fs.statSync(path.join(dir, p)).size > 4 * 1024 * 1024) continue;
      if (test(fs.readFileSync(path.join(dir, p), 'utf8'))) out.push(p);
    }
  };
  visit('');
  return out.sort();
}

// `git apply --check` reads the working tree and the patch and writes nothing.
function patchCheck(repo) {
  const run = (...extra) => { try { execFileSync('git', ['-C', repo, 'apply', '--check', ...extra, PATCH], { stdio: 'ignore', env: GIT_ENV }); return true; } catch { return false; } };
  if (run()) return { state: 'applies', text: 'aster-ci-harness.patch applies cleanly to this working tree' };
  if (run('--reverse')) return { state: 'already-applied', text: 'aster-ci-harness.patch is already applied here (it reverse-applies cleanly)' };
  return { state: 'does-not-apply', text: `aster-ci-harness.patch does not apply: ${WORKFLOW} has changed around the mcp job since the snapshot; insert the step by hand (DISPATCH.md, Step 3)` };
}

const o = parseArgs(process.argv.slice(2));
let code = 2;
try {
  const src = o.snapshot ? fromSnapshot(o) : fromCheckout(o);
  const result = K.census(src.input);
  const patch = !o.snapshot && o.patchCheck && !o.ci ? patchCheck(src.repo) : null;
  if (o.json) console.log(JSON.stringify({ meta: src.meta, result, patch }, null, 2));
  else {
    process.stdout.write(K.report(result, src.meta));
    if (patch) console.log(`patch    ${patch.text}`);
  }
  code = K.exitCode(result);
} catch (e) {
  // Node ends an uncaught error with status 1, which here means a definite "not gated"
  refuse('internal_error', `this tool failed before it could answer: ${e && e.message ? e.message : e}`, 'read the workflow by hand, and report this with the file that caused it');
}
process.exit(code);
