#!/usr/bin/env node
// Derives snapshots/aster-facts.json from an Aster checkout: the tracked test files of the two
// suites with their blob ids, the lines of STATUS.md, AGENTS.md, package.json and the harness's
// MCP client that this deposit quotes, each with its line number, the blob ids of the files the
// checker relies on as read by hand, the workflow files, the .npmrc files, and the tracked files
// whose text names the harness directory or holds a quoted --test. Reads the committed blobs and tree
// (git show, git ls-tree, git grep at HEAD), never the working copy, so line endings cannot
// change a quote. The sidecar beside the output is written by tools/snapshot.mjs (see README).
//
//   node ideas/51-last-six/build-data.mjs /path/to/asteroid-mining-planner [--check]
//
// --check re-derives and compares with the committed file; exit 1 if it is stale.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// the two patterns searched for are the checker's own
const K = createRequire(import.meta.url)('./lastsix.js');
const OUT = path.join(HERE, 'snapshots', 'aster-facts.json');
const args = process.argv.slice(2);
const check = args.includes('--check');
const repo = args.find((a) => !a.startsWith('--'));
if (!repo) { console.error('usage: node build-data.mjs <aster-checkout> [--check]'); process.exit(3); }
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const show = (p) => git('show', `HEAD:${p}`);
const blob = (p) => git('rev-parse', `HEAD:${p}`).trim();
const linesOf = (p, re) => show(p).split('\n').map((text, i) => ({ line: i + 1, text })).filter((l) => re.test(l.text));
const tree = (dir, re) => git('ls-tree', '-r', 'HEAD', dir).trim().split('\n').filter(Boolean)
  .map((l) => { const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(l); return { path: m[2], blob: m[1] }; })
  .filter((f) => re.test(f.path));

// The first five are quoted below, line by line. The rest are not quoted: lastsix.js relies on
// each as read by hand (its READ_BY_HAND list) and compares blob ids, and for those that are
// not snapshotted whole, this id is all the snapshot knows of them.
const sources = ['STATUS.md', 'AGENTS.md', 'package.json', 'tools/slice16-harness/mcp-client.mjs', 'tools/slice16-harness/test/pipeline.test.mjs',
  ...K.READ_BY_HAND.map((x) => x.path)];
// git grep exits 1 when nothing matches: that is an empty list, not a failure
const grep = (...a) => { try { return git('grep', '-l', ...a, 'HEAD').trim().split('\n').filter(Boolean).map((l) => l.replace(/^HEAD:/, '')).sort(); } catch (e) { if (e.status === 1) return []; throw e; } };
const facts = {
  about: 'Derived by ideas/51-last-six/build-data.mjs from committed blobs of the Aster checkout. Every quoted line carries its line number; every source its blob id (the last four sources are not quoted: the checker compares their blob ids with the files it relies on as read by hand). workflowFiles, harnessMentions, nestedLaunches and npmConfigFiles are lists of paths at the commit (git ls-tree, git grep -l).',
  commit: git('rev-parse', 'HEAD').trim(),
  commitDate: git('log', '-1', '--format=%cI').trim(),
  sources: sources.map((p) => ({ path: p, blob: blob(p) })),
  harnessTests: tree('tools/slice16-harness/test', /\.test\.mjs$/),
  mcpTests: tree('mcp/test', /\.test\.ts$/),
  status: linesOf('STATUS.md', /Slice 16 harness \| `node --test|CI runs neither the MCP package tests nor the Slice 16 suite|MCP \+ Slice 16 suites into Actions/),
  agents: linesOf('AGENTS.md', /Compiled mcp layout/),
  rootScripts: linesOf('package.json', /^\s*"(test|test:all|verify)":/),
  mcpClient: linesOf('tools/slice16-harness/mcp-client.mjs', /MCP server build not found|Build it first|never installs dependencies/),
  pipelineConnect: linesOf('tools/slice16-harness/test/pipeline.test.mjs', /A7-4: Google emits no non-string enum member/),
  // every workflow file at the commit: the checker reads one, and says so if there are more
  workflowFiles: git('ls-tree', '-r', '--name-only', 'HEAD', '.github/workflows').trim().split('\n').filter(Boolean).sort(),
  // tracked files whose text contains "slice16-harness" (git grep -l at the commit). A CI command
  // that ran one of these as a program could launch the suite without naming it on its own line.
  harnessMentions: grep('--fixed-strings', '-e', K.HARNESS_WORD),
  // tracked files whose text holds a quoted --test: the mark of a file that starts a test run of
  // its own. One of them where a CI launch runs it could reach test files the workflow never names.
  nestedLaunches: grep('-E', '-e', K.NESTED_LAUNCH.source),
  // tracked .npmrc files: one can change what `npm test` and `npm run` do
  npmConfigFiles: git('ls-tree', '-r', '--name-only', 'HEAD').trim().split('\n').filter((f) => /(^|\/)\.npmrc$/.test(f)).sort(),
};
const text = `${JSON.stringify(facts, null, 1)}\n`;
if (check) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have === text) { console.log('aster-facts.json is current for ' + facts.commit.slice(0, 7)); process.exit(0); }
  console.log('aster-facts.json is STALE against ' + facts.commit.slice(0, 7)); process.exit(1);
}
fs.writeFileSync(OUT, text);
console.log(`wrote snapshots/aster-facts.json (${text.length} bytes) from ${facts.commit.slice(0, 7)}: ${facts.harnessTests.length} harness tests, ${facts.mcpTests.length} MCP tests, ${facts.status.length} STATUS lines, ${facts.workflowFiles.length} workflow file(s), ${facts.harnessMentions.length} files that name the harness, ${facts.nestedLaunches.length} with a quoted --test, ${facts.npmConfigFiles.length} .npmrc`);
