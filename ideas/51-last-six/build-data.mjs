#!/usr/bin/env node
// Derives snapshots/aster-facts.json from an Aster checkout: the tracked test files of the two
// suites with their blob ids, and the lines of STATUS.md, AGENTS.md, package.json and the
// harness's MCP client that this deposit quotes, each with its line number. Reads the committed
// blobs (git show HEAD:path), never the working copy, so line endings cannot change a quote.
//
//   node ideas/51-last-six/build-data.mjs /path/to/asteroid-mining-planner [--check]
//
// --check re-derives and compares with the committed file; exit 1 if it is stale.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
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

const sources = ['STATUS.md', 'AGENTS.md', 'package.json', 'tools/slice16-harness/mcp-client.mjs', 'tools/slice16-harness/test/pipeline.test.mjs'];
const facts = {
  about: 'Derived by ideas/51-last-six/build-data.mjs from committed blobs of the Aster checkout. Every quoted line carries its line number; every source its blob id.',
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
};
const text = `${JSON.stringify(facts, null, 1)}\n`;
if (check) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have === text) { console.log('aster-facts.json is current for ' + facts.commit.slice(0, 7)); process.exit(0); }
  console.log('aster-facts.json is STALE against ' + facts.commit.slice(0, 7)); process.exit(1);
}
fs.writeFileSync(OUT, text);
console.log(`wrote snapshots/aster-facts.json (${text.length} bytes) from ${facts.commit.slice(0, 7)}: ${facts.harnessTests.length} harness tests, ${facts.mcpTests.length} MCP tests, ${facts.status.length} STATUS lines`);
