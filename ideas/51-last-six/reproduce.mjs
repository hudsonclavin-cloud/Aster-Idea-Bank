#!/usr/bin/env node
// Runs the evidence behind this deposit, in a throwaway clone, never in the checkout it is given:
//   A. the harness suite on a clean clone with nothing installed or built (what a new CI step
//      would see if it were put in a job without the MCP build);
//   B. the `mcp` job of the PATCHED workflow, one `run:` line after another, as CI would.
//   C. the new step once more with the network removed (Linux `unshare -rn`), when permitted.
// It needs the network for `npm ci` (the page and the tests of this deposit do not).
//
//   node ideas/51-last-six/reproduce.mjs /path/to/asteroid-mining-planner > evidence/reproduction-nodeNN.txt
//
// The steps run on the Node that runs this script, so run it under each Node you care about.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const K = createRequire(import.meta.url)('./lastsix.js');
const repo = process.argv[2];
if (!repo) { console.error('usage: node reproduce.mjs <aster-checkout>'); process.exit(3); }
const HARNESS_CMD = 'node --test tools/slice16-harness/test/*.test.mjs';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'last-six-'));
const clone = path.join(tmp, 'aster');
const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, CI: 'true' };
const sh = (cmd, cwd) => {
  const t0 = process.hrtime.bigint();
  const r = spawnSync('bash', ['-c', cmd], { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, seconds: Number(process.hrtime.bigint() - t0) / 1e9 };
};
// node --test prints "# pass N" (TAP, Node 22 when piped) or "ℹ pass N" (spec, Node 24).
const counts = (out) => Object.fromEntries(['tests', 'pass', 'fail', 'skipped'].map((k) => {
  const m = new RegExp(`^(?:#|ℹ) ${k} (\\d+)`, 'm').exec(out); return [k, m ? Number(m[1]) : null];
}));
const failures = (out) => [...out.matchAll(/^(?:not ok \d+ - |✖ )(.+?)(?: \(\d[\d.]*ms\))?$/gm)].map((m) => m[1]).filter((v, i, a) => v !== 'failing tests:' && a.indexOf(v) === i);

try {
  execFileSync('git', ['clone', '-q', path.resolve(repo), clone]);
  const head = execFileSync('git', ['-C', clone, 'log', '-1', '--format=%H (%cI)'], { encoding: 'utf8' }).trim();
  console.log('Last Six: reproduction');
  console.log(`aster     ${head}`);
  console.log(`node      ${process.version} on ${os.platform()} ${os.arch()}`);
  console.log(`clone     a throwaway directory under the system temp folder; the checkout given was only read`);
  console.log('');

  console.log('A. clean clone, nothing installed, nothing built');
  const a = sh(HARNESS_CMD, clone);
  const ac = counts(a.out);
  console.log(`   $ ${HARNESS_CMD}`);
  console.log(`   exit ${a.code}; tests ${ac.tests}, pass ${ac.pass}, fail ${ac.fail}, skipped ${ac.skipped}`);
  for (const f of failures(a.out)) console.log(`   failed: ${f}`);
  const why = /MCP server build not found at [^\n]*/.exec(a.out);
  if (why) console.log(`   reason printed: ${why[0].replace(clone, '<clone>')}`);
  console.log('');

  console.log('B. the mcp job of the patched workflow, run line by run line');
  execFileSync('git', ['-C', clone, 'apply', path.join(HERE, 'aster-ci-harness.patch')]);
  const wf = K.parseWorkflow(fs.readFileSync(path.join(clone, '.github/workflows/ci.yml'), 'utf8'));
  const job = wf.jobs.find((j) => j.id === 'mcp');
  if (!job) throw new Error('the patched workflow has no mcp job');
  let ok = true;
  // `git status --porcelain`, one entry per changed or new unignored path
  const status = () => execFileSync('git', ['-C', clone, 'status', '--porcelain'], { encoding: 'utf8' }).split('\n').map((l) => l.trim()).filter(Boolean);
  for (const step of job.steps.filter((s) => s.run != null)) {
    if (!ok) { console.log(`   -    ${step.name}: not run (an earlier step failed, as on a runner)`); continue; }
    const before = status();
    const r = sh(step.run, clone);
    const touched = status().filter((l) => !before.includes(l));
    const c = step.run.includes('--test') || /npm --prefix mcp test/.test(step.run) ? counts(r.out) : null;
    console.log(`   ${r.code === 0 ? 'ok  ' : 'FAIL'} ${step.name}  [${r.seconds.toFixed(1)} s]`);
    console.log(`        $ ${step.run}`);
    if (c && c.tests != null) console.log(`        tests ${c.tests}, pass ${c.pass}, fail ${c.fail}, skipped ${c.skipped}`);
    if (touched.length || step.run === HARNESS_CMD) console.log(`        files this step changed (git status): ${touched.length ? touched.join(', ') : 'none'}`);
    if (r.code !== 0) { ok = false; console.log(r.out.split('\n').slice(-12).map((l) => `        | ${l}`).join('\n')); }
  }
  // C. the new step once more with the network taken away, where this machine can do that
  if (ok) {
    console.log('');
    console.log('C. the new step again, in a network namespace with no interfaces');
    if (sh('unshare -rn true', clone).code !== 0) console.log('   not run: `unshare -rn` is not permitted on this machine');
    else {
      const c = sh(`unshare -rn ${HARNESS_CMD}`, clone);
      const cc = counts(c.out);
      console.log(`   $ unshare -rn ${HARNESS_CMD}`);
      console.log(`   exit ${c.code}; tests ${cc.tests}, pass ${cc.pass}, fail ${cc.fail}, skipped ${cc.skipped}`);
    }
  }
  console.log('');
  const dirty = status();
  console.log(`changed in the clone after the job (the first is the patch itself): ${dirty.length ? dirty.join(', ') : 'none'}`);
  console.log(ok ? 'RESULT: every run line of the patched mcp job exited 0.' : 'RESULT: a run line of the patched mcp job failed.');
  process.exitCode = ok ? 0 : 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
