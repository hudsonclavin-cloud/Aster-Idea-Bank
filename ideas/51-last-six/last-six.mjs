#!/usr/bin/env node
// Last Six, command line. Says whether Aster's CI runs the Slice 16 harness suite, and whether
// the bundled one-step patch still applies. It reads; it never writes to the checkout.
//
//   node ideas/51-last-six/last-six.mjs <aster-checkout> [--json] [--ci FILE] [--no-patch-check]
//   node ideas/51-last-six/last-six.mjs --snapshot [--json] [--ci FILE]
//
// Exit: 0 the suite is run by CI after the MCP build it needs; 1 it is not; 2 refused or
// undecided; 3 usage.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const K = createRequire(import.meta.url)('./lastsix.js');
const WORKFLOW = '.github/workflows/ci.yml';
const PATCH = path.join(HERE, 'aster-ci-harness.patch');

const HELP = `Last Six: is Aster's Slice 16 harness suite run by CI?

  node last-six.mjs <aster-checkout>   read a checkout's working tree (nothing is written to it)
  node last-six.mjs --snapshot         read the copies in this folder (Aster at the snapshot commit)

  --ci FILE           read this workflow file in place of ${WORKFLOW}
  --json              print the result as JSON
  --no-patch-check    skip "does aster-ci-harness.patch still apply" (checkout mode only)
  --help

Exit 0: a CI step runs every harness test file after the MCP build it needs.
Exit 1: it does not (open, partial, or run before the build).
Exit 2: refused (not an Aster checkout) or undecided (an unmodelled command names the harness).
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
      workflowText: fs.readFileSync(o.ci || snap('ci.yml'), 'utf8'), workflowPath: WORKFLOW,
      files: [...facts.harnessTests, ...facts.mcpTests].map((f) => f.path),
      readFile: (p) => (p in table ? table[p] : null),
      statusText: sparse(facts.status), mcpClientText: sparse(facts.mcpClient),
    },
    meta: { source: `this folder's snapshots${o.ci ? ` (workflow from ${o.ci})` : ''}`, commit: `${facts.commit.slice(0, 7)} (${facts.commitDate})`, workflowPath: WORKFLOW },
  };
}

function fromCheckout(o) {
  const repo = path.resolve(o.target);
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) refuse('not_found', `${o.target} is not a directory`, 'pass the path of an asteroid-mining-planner checkout');
  const wfPath = o.ci ? path.resolve(o.ci) : path.join(repo, WORKFLOW);
  if (!fs.existsSync(wfPath)) refuse('not_found', `no ${WORKFLOW} in ${o.target}`, 'pass an Aster checkout, or --ci FILE');
  if (!fs.existsSync(path.join(repo, K.HARNESS_DIR))) refuse('not_found', `no ${K.HARNESS_DIR} in ${o.target}`, 'this question is about Aster (asteroid-mining-planner); pass that checkout');
  const git = (...a) => { try { return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  let files = (git('ls-files', K.HARNESS_DIR, K.MCP_TEST_DIR) || '').split('\n').filter(Boolean);
  let listing = 'git ls-files';
  if (!files.length) {
    listing = 'directory listing (not a git checkout)';
    for (const d of [K.HARNESS_DIR, K.MCP_TEST_DIR]) {
      const abs = path.join(repo, d);
      if (fs.existsSync(abs)) for (const f of fs.readdirSync(abs)) files.push(`${d}/${f}`);
    }
  }
  const read = (p) => { const abs = path.join(repo, p); return fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : null; };
  const head = git('log', '-1', '--format=%h (%cI)');
  const dirty = git('status', '--porcelain', '--', WORKFLOW, 'STATUS.md', 'mcp/package.json', 'tools/run-tests.mjs');
  return {
    repo,
    input: {
      workflowText: fs.readFileSync(wfPath, 'utf8'), workflowPath: WORKFLOW, files, readFile: read,
      statusText: read('STATUS.md') ?? undefined, mcpClientText: read('tools/slice16-harness/mcp-client.mjs') ?? undefined,
    },
    meta: {
      source: `${o.target} (working tree; files from ${listing}${dirty ? '; the files read have uncommitted changes' : ''})${o.ci ? `, workflow from ${o.ci}` : ''}`,
      commit: head || 'unknown (not a git checkout)', workflowPath: WORKFLOW,
    },
  };
}

// `git apply --check` reads the working tree and the patch and writes nothing.
function patchCheck(repo) {
  const run = (...extra) => { try { execFileSync('git', ['-C', repo, 'apply', '--check', ...extra, PATCH], { stdio: 'ignore' }); return true; } catch { return false; } };
  if (run()) return { state: 'applies', text: 'aster-ci-harness.patch applies cleanly to this working tree' };
  if (run('--reverse')) return { state: 'already-applied', text: 'aster-ci-harness.patch is already applied here (it reverse-applies cleanly)' };
  return { state: 'does-not-apply', text: `aster-ci-harness.patch does not apply: ${WORKFLOW} has changed around the mcp job since the snapshot; insert the step by hand (DISPATCH.md, Step 3)` };
}

const o = parseArgs(process.argv.slice(2));
const src = o.snapshot ? fromSnapshot(o) : fromCheckout(o);
const result = K.census(src.input);
const patch = !o.snapshot && o.patchCheck && !o.ci ? patchCheck(src.repo) : null;
if (o.json) console.log(JSON.stringify({ meta: src.meta, result, patch }, null, 2));
else {
  process.stdout.write(K.report(result, src.meta));
  if (patch) console.log(`patch    ${patch.text}`);
}
process.exit(K.exitCode(result));
