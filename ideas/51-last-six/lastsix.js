// Last Six: is Aster's Slice 16 harness suite run by CI?
//
// A pure kernel (no fs, no child processes, no clock). It is given the text of a GitHub
// workflow, the text of the files that workflow's commands lead to (package.json scripts,
// Aster's own test runner), and the list of tracked files, and it says which CI step, if
// any, launches each test file of two suites: tools/slice16-harness/test/ and mcp/test/.
//
// It models the command shapes Aster's workflow and package scripts use, and says so when
// it meets one it does not model, instead of counting it as "not run".
//
// Loads as a classic script (window.LastSix) and with require().
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LastSix = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HARNESS_DIR = 'tools/slice16-harness/test';
  var MCP_TEST_DIR = 'mcp/test';
  // Aster AGENTS.md §2.2: "Compiled mcp layout: tests at mcp/dist/mcp/test/*.js". The MCP
  // package's test script runs the compiled files; this maps each one back to its source.
  var COMPILED = [{ dist: 'mcp/dist/mcp/test/', src: 'mcp/test/', from: '.js', to: '.ts' }];
  // The harness's MCP client refuses with this text when the server build is absent.
  var BUILD_NEEDED_TEXT = 'MCP server build not found';
  var MAX_DEPTH = 5;

  // ------------------------------------------------------------------ paths and globs
  function normalize(p) {
    var out = [];
    String(p).split('/').forEach(function (seg) {
      if (seg === '' || seg === '.') return;
      if (seg === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else out.push('..'); return; }
      out.push(seg);
    });
    return out.join('/') || '.';
  }
  function join(a, b) {
    if (b.charAt(0) === '/') return normalize(b);
    return normalize((a === '.' ? '' : a + '/') + b);
  }
  function expandBraces(pat) {
    var m = /\{([^{}]*)\}/.exec(pat);
    if (!m) return [pat];
    var out = [];
    m[1].split(',').forEach(function (alt) {
      expandBraces(pat.slice(0, m.index) + alt + pat.slice(m.index + m[0].length)).forEach(function (x) { out.push(x); });
    });
    return out;
  }
  function globToRegExp(pat) {
    var re = '';
    for (var i = 0; i < pat.length; i++) {
      var c = pat.charAt(i);
      if (c === '*') {
        if (pat.charAt(i + 1) === '*') {
          if (pat.charAt(i + 2) === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
        } else re += '[^/]*';
      } else if (c === '?') re += '[^/]';
      else if ('\\^$+.()|[]{}'.indexOf(c) >= 0) re += '\\' + c;
      else re += c;
    }
    return new RegExp('^' + re + '$');
  }
  function matchGlob(pattern, files) {
    var hits = [];
    expandBraces(pattern).forEach(function (p) {
      var re = globToRegExp(normalize(p));
      files.forEach(function (f) { if (re.test(f) && hits.indexOf(f) < 0) hits.push(f); });
    });
    return hits;
  }
  // What `node --test` with no file argument discovers (Node's documented default patterns),
  // under one directory, node_modules excluded.
  function defaultDiscovery(cwd, files) {
    var prefix = cwd === '.' ? '' : cwd + '/';
    return files.filter(function (f) {
      if (f.indexOf(prefix) !== 0) return false;
      var rel = f.slice(prefix.length);
      if (/(^|\/)node_modules\//.test(rel)) return false;
      if (!/\.(c|m)?js$/.test(rel)) return false;
      var base = rel.split('/').pop();
      return /(^|\/)test\//.test(rel) || /[.\-_]test\.(c|m)?js$/.test(base) || /^test-.*\.(c|m)?js$/.test(base) || /^test\.(c|m)?js$/.test(base);
    });
  }

  // ------------------------------------------------------------------ the workflow
  function stripComment(line) {
    var q = null;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (q) { if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#' && (i === 0 || /\s/.test(line.charAt(i - 1)))) return line.slice(0, i);
    }
    return line;
  }
  function unquote(s) {
    s = s.trim();
    if (s.length >= 2 && ((s.charAt(0) === '"' && s.slice(-1) === '"') || (s.charAt(0) === "'" && s.slice(-1) === "'"))) return s.slice(1, -1);
    return s;
  }
  function indentOf(line) { return /^ */.exec(line)[0].length; }

  // Parses the part of a GitHub workflow this question needs: jobs, their `if`, and each
  // step's name, `run`, `if` and `working-directory`. It is not a YAML parser. Lines it
  // cannot place are returned in `notUnderstood`, never dropped.
  function parseWorkflow(text) {
    var lines = String(text).split(/\r?\n/);
    var jobs = [], notUnderstood = [];
    var inJobs = false, jobIndent = -1, job = null, keyIndent = -1;
    var stepsIndent = -1, itemIndent = -1, step = null, block = null;

    function setStepKey(body, lineNo, rawIndent) {
      var m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(body);
      if (!m) { notUnderstood.push({ line: lineNo, text: body, why: 'not a key: value line inside a step' }); return; }
      var key = m[1], val = m[2];
      if (key === 'run') {
        step.runLine = lineNo;
        var bm = /^([|>])([+-]?)\s*$/.exec(val);
        if (bm) block = { step: step, kind: bm[1], indent: rawIndent, contentIndent: -1, buf: [] };
        else step.run = unquote(val);
      } else if (key === 'name') step.name = unquote(val);
      else if (key === 'if') step.if = unquote(val);
      else if (key === 'uses') step.uses = unquote(val);
      else if (key === 'working-directory') step.workingDirectory = unquote(val);
    }
    function closeBlock() {
      if (!block) return;
      while (block.buf.length && block.buf[block.buf.length - 1] === '') block.buf.pop();
      block.step.run = block.kind === '>' ? block.buf.join(' ') : block.buf.join('\n');
      block = null;
    }

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i], lineNo = i + 1;
      if (block) {
        if (raw.trim() === '') { block.buf.push(''); continue; }
        var ind = indentOf(raw);
        if (ind > block.indent) {
          if (block.contentIndent < 0) block.contentIndent = ind;
          block.buf.push(raw.slice(Math.min(ind, block.contentIndent)));
          continue;
        }
        closeBlock();
      }
      var line = stripComment(raw);
      if (line.trim() === '') continue;
      var indent = indentOf(line), body = line.trim();
      if (indent === 0) {
        inJobs = /^jobs:\s*$/.test(body);
        job = null; step = null; jobIndent = -1; stepsIndent = -1;
        continue;
      }
      if (!inJobs) continue;
      if (jobIndent < 0) jobIndent = indent;
      if (indent === jobIndent) {
        var jm = /^([A-Za-z0-9_-]+):\s*$/.exec(body);
        step = null; stepsIndent = -1; keyIndent = -1; itemIndent = -1;
        if (jm) { job = { id: jm[1], name: null, if: null, line: lineNo, steps: [] }; jobs.push(job); }
        else { job = null; notUnderstood.push({ line: lineNo, text: body, why: 'expected a job id' }); }
        continue;
      }
      if (!job) continue;
      if (keyIndent < 0) keyIndent = indent;
      if (indent === keyIndent && body.slice(0, 2) !== '- ') {
        step = null;
        stepsIndent = /^steps:\s*$/.test(body) ? indent : -1;
        itemIndent = -1;
        var nm = /^name:\s*(.+)$/.exec(body); if (nm) job.name = unquote(nm[1]);
        var im = /^if:\s*(.+)$/.exec(body); if (im) job.if = unquote(im[1]);
        continue;
      }
      if (stepsIndent < 0) continue;
      if (body.slice(0, 2) === '- ' && (itemIndent < 0 || indent === itemIndent)) {
        itemIndent = indent;
        step = { name: null, run: null, uses: null, if: null, workingDirectory: null, line: lineNo, runLine: null };
        job.steps.push(step);
        setStepKey(body.slice(2).trim(), lineNo, indent + 2);
        continue;
      }
      if (step && indent === itemIndent + 2) { setStepKey(body, lineNo, indent); continue; }
      // deeper lines are children of with:/env: and do not launch anything
    }
    closeBlock();
    return { jobs: jobs, notUnderstood: notUnderstood };
  }

  // ------------------------------------------------------------------ shell commands
  function splitCommands(script) {
    var out = [], cur = '', q = null;
    function push() { if (cur.trim()) out.push(cur.trim()); cur = ''; }
    for (var i = 0; i < script.length; i++) {
      var c = script.charAt(i), two = script.substr(i, 2);
      if (q) { cur += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (two === '&&' || two === '||') { push(); i++; continue; }
      if (c === ';' || c === '\n' || c === '|') { push(); continue; }
      cur += c;
    }
    push();
    return out;
  }
  function tokenize(cmd) {
    var out = [], cur = '', q = null, has = false;
    for (var i = 0; i < cmd.length; i++) {
      var c = cmd.charAt(i);
      if (q) { if (c === q) q = null; else cur += c; continue; }
      if (c === '"' || c === "'") { q = c; has = true; continue; }
      if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; continue; }
      cur += c;
    }
    if (cur || has) out.push(cur);
    return out;
  }
  var NODE_VALUE_FLAGS = ['--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern',
    '--test-concurrency', '--test-shard', '--test-timeout', '--import', '--require', '-r', '--loader',
    '--experimental-loader', '--conditions', '-C', '--env-file'];

  // ------------------------------------------------------------------ what a script launches
  // ctx: { files, readFile(path) -> text|null }. Returns launches and what was not understood.
  function evaluateScript(script, cwd, ctx, chain, depth, acc) {
    if (depth > MAX_DEPTH) { acc.notUnderstood.push({ text: script, why: 'script nesting deeper than ' + MAX_DEPTH, chain: chain }); return; }
    splitCommands(script).forEach(function (cmd) {
      var t = tokenize(cmd.replace(/^\(+\s*/, '').replace(/\s*\)+$/, ''));
      while (t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0])) t.shift(); // VAR=value prefixes
      if (!t.length) return;
      var here = chain.concat([cmd]);
      if (t[0] === 'cd' && t[1]) { cwd = join(cwd, t[1]); return; }
      if (t[0] === 'node') return evalNode(t, cwd, ctx, here, depth, acc);
      if (t[0] === 'npm') return evalNpm(t, cwd, ctx, here, depth, acc);
      if (cmd.indexOf('slice16-harness') >= 0 || cmd.indexOf(MCP_TEST_DIR) >= 0) {
        acc.notUnderstood.push({ text: cmd, why: 'names a test directory in a command this tool does not model', chain: chain });
      }
    });
  }
  function evalNode(t, cwd, ctx, chain, depth, acc) {
    var isTest = false, positional = [];
    for (var i = 1; i < t.length; i++) {
      var a = t[i];
      if (a === '--test') { isTest = true; continue; }
      if (a.charAt(0) === '-') { if (a.indexOf('=') < 0 && NODE_VALUE_FLAGS.indexOf(a) >= 0) i++; continue; }
      positional.push(a);
    }
    if (isTest) {
      var hits = [];
      if (!positional.length) {
        hits = defaultDiscovery(cwd, ctx.files);
        acc.launches.push({ files: hits, cwd: cwd, chain: chain, how: 'node --test with no file argument (Node default discovery under ' + cwd + ')' });
        return;
      }
      positional.forEach(function (p) {
        var abs = join(cwd, p);
        // A file or a glob. A bare directory matches no file here, which is what Node does:
        // measured on 22.23.5 and 24.23.0, `node --test some/dir/` fails with "Cannot find
        // module" and runs nothing inside it.
        matchGlob(abs, ctx.files).forEach(function (f) { if (hits.indexOf(f) < 0) hits.push(f); });
        // compiled files that exist only after a build map back to their sources
        COMPILED.forEach(function (m) {
          var virtual = ctx.files.filter(function (f) { return f.indexOf(m.src) === 0 && f.slice(-m.to.length) === m.to; })
            .map(function (f) { return { dist: m.dist + f.slice(m.src.length, -m.to.length) + m.from, src: f }; });
          var re = expandBraces(abs).map(globToRegExp);
          virtual.forEach(function (v) {
            if (re.some(function (r) { return r.test(v.dist); }) && hits.indexOf(v.src) < 0) hits.push(v.src);
          });
        });
      });
      acc.launches.push({ files: hits, cwd: cwd, chain: chain, how: 'node --test ' + positional.join(' '), patterns: positional.map(function (p) { return join(cwd, p); }) });
      return;
    }
    if (!positional.length) return;
    var script = join(cwd, positional[0]);
    if (script === 'tools/run-tests.mjs') {
      var src = ctx.readFile(script);
      var roots = src == null ? null : runnerRoots(src);
      if (!roots) { acc.notUnderstood.push({ text: chain[chain.length - 1], why: 'tools/run-tests.mjs: searchRoots could not be read', chain: chain }); return; }
      var suffix = runnerSuffix(src);
      var found = ctx.files.filter(function (f) {
        return roots.some(function (r) { return f.indexOf(r + '/') === 0; }) && f.slice(-suffix.length) === suffix;
      });
      acc.launches.push({ files: found, cwd: cwd, chain: chain, how: 'node tools/run-tests.mjs (walks ' + roots.join(', ') + ' for *' + suffix + ')', runnerRoots: roots });
      return;
    }
    var last = chain[chain.length - 1];
    if (last.indexOf('slice16-harness') >= 0) acc.notUnderstood.push({ text: last, why: 'a node script under the harness that this tool does not model', chain: chain });
  }
  function evalNpm(t, cwd, ctx, chain, depth, acc) {
    var dir = cwd, i = 1, name = null;
    for (; i < t.length; i++) {
      var a = t[i];
      if (a === '--prefix' || a === '-C') { dir = join(cwd, t[++i] || '.'); continue; }
      if (a.indexOf('--prefix=') === 0) { dir = join(cwd, a.slice(9)); continue; }
      if (a === '--workspace' || a === '-w' || a.indexOf('--workspace=') === 0 || a === '--workspaces' || a === '-ws') {
        acc.notUnderstood.push({ text: chain[chain.length - 1], why: 'npm workspaces are not modelled', chain: chain }); return;
      }
      if (a.charAt(0) === '-') continue;
      break;
    }
    var sub = t[i];
    if (sub === 'test' || sub === 't' || sub === 'tst') name = 'test';
    else if (sub === 'run' || sub === 'run-script' || sub === 'rum' || sub === 'urn') {
      for (var k = i + 1; k < t.length; k++) { if (t[k].charAt(0) !== '-') { name = t[k]; break; } }
    } else return; // ci, install and the rest launch no tests
    if (!name) return;
    var pkgPath = join(dir, 'package.json'), text = ctx.readFile(pkgPath), pkg = null;
    try { pkg = text == null ? null : JSON.parse(text); } catch (e) { pkg = null; }
    if (!pkg || !pkg.scripts) { acc.notUnderstood.push({ text: chain[chain.length - 1], why: pkgPath + ' could not be read', chain: chain }); return; }
    ['pre' + name, name, 'post' + name].forEach(function (s) {
      if (typeof pkg.scripts[s] !== 'string') {
        if (s === name) acc.notUnderstood.push({ text: chain[chain.length - 1], why: 'no "' + name + '" script in ' + pkgPath, chain: chain });
        return;
      }
      if (s === 'build') acc.builds.push({ dir: dir, chain: chain });
      evaluateScript(pkg.scripts[s], dir, ctx, chain.concat(['[' + pkgPath + ' "' + s + '"]']), depth + 1, acc);
    });
  }
  function runnerRoots(src) {
    var m = /const\s+searchRoots\s*=\s*\[([^\]]*)\]/.exec(src);
    if (!m) return null;
    var roots = [], re = /path\.join\(([^)]*)\)|'([^']*)'|"([^"]*)"/g, x;
    while ((x = re.exec(m[1]))) {
      if (x[1] != null) roots.push(normalize((x[1].match(/'[^']*'|"[^"]*"/g) || []).map(function (s) { return s.slice(1, -1); }).join('/')));
      else roots.push(normalize(x[2] != null ? x[2] : x[3]));
    }
    return roots.length ? roots : null;
  }
  function runnerSuffix(src) {
    var m = /entry\.name\.endsWith\('([^']+)'\)/.exec(src);
    return m ? m[1] : '.test.mjs';
  }

  // ------------------------------------------------------------------ the question
  // input: { workflowText, workflowPath, files[], readFile(path), statusText?, mcpClientText? }
  function census(input) {
    var wf = parseWorkflow(input.workflowText);
    var files = input.files.map(normalize);
    var ctx = { files: files, readFile: input.readFile || function () { return null; } };
    var harness = files.filter(function (f) { return f.indexOf(HARNESS_DIR + '/') === 0 && /\.test\.mjs$/.test(f); }).sort();
    var mcp = files.filter(function (f) { return f.indexOf(MCP_TEST_DIR + '/') === 0 && /\.test\.ts$/.test(f); }).sort();
    var needsBuild = typeof input.mcpClientText === 'string' ? input.mcpClientText.indexOf(BUILD_NEEDED_TEXT) >= 0 : null;
    var reach = {}, notUnderstood = wf.notUnderstood.map(function (n) { return { where: (input.workflowPath || 'workflow') + ':' + n.line, text: n.text, why: n.why }; });
    var runner = null, steps = [];

    wf.jobs.forEach(function (job) {
      var builtMcp = false;
      job.steps.forEach(function (step) {
        if (step.run == null) return;
        var acc = { launches: [], builds: [], notUnderstood: [] };
        evaluateScript(step.run, step.workingDirectory ? normalize(step.workingDirectory) : '.', ctx, [], 0, acc);
        var builtBefore = builtMcp;
        // a build inside this step counts for launches that follow it in the same step
        var buildsHere = acc.builds.some(function (b) { return b.dir === 'mcp'; });
        acc.notUnderstood.forEach(function (n) {
          notUnderstood.push({ where: (input.workflowPath || 'workflow') + ':' + step.runLine, job: job.id, step: step.name, text: n.text, why: n.why });
        });
        var where = { job: job.id, jobName: job.name, jobIf: job.if, step: step.name, stepIf: step.if, line: step.runLine, run: step.run };
        steps.push(where);
        acc.launches.forEach(function (l) {
          if (l.runnerRoots) runner = { roots: l.runnerRoots, job: job.id, line: step.runLine, coversHarness: l.runnerRoots.some(function (r) { return (HARNESS_DIR + '/').indexOf(r + '/') === 0; }) };
          l.files.forEach(function (f) {
            (reach[f] = reach[f] || []).push({
              job: job.id, step: step.name, line: step.runLine, how: l.how, chain: l.chain,
              conditional: !!(job.if || step.if), mcpBuiltEarlierInJob: builtBefore, mcpBuiltInThisStep: buildsHere,
            });
          });
        });
        if (buildsHere) builtMcp = true;
      });
    });

    function suite(list, needs) {
      var rows = list.map(function (f) { return { file: f, by: reach[f] || [] }; });
      var reached = rows.filter(function (r) { return r.by.length; }).length;
      var built = rows.filter(function (r) { return r.by.some(function (b) { return b.mcpBuiltEarlierInJob; }); }).length;
      var state;
      if (!list.length) state = 'NO_FILES';
      else if (reached === 0) state = 'OPEN';
      else if (reached < list.length) state = 'PARTIAL';
      else if (needs === true && built < list.length) state = 'RUN_BEFORE_BUILD';
      else state = 'CLOSED';
      return { files: rows, total: list.length, reached: reached, state: state };
    }
    var h = suite(harness, needsBuild);
    var m = suite(mcp, false);
    var mentions = notUnderstood.filter(function (n) { return /slice16-harness/.test(n.text); });
    if (h.state === 'OPEN' && mentions.length) h.state = 'UNDECIDED';

    var claims = [];
    if (typeof input.statusText === 'string') {
      input.statusText.split(/\r?\n/).forEach(function (line, i) {
        if (/CI runs neither the MCP package tests nor the Slice 16 suite/.test(line)) {
          claims.push({
            line: i + 1, claim: 'CI runs neither the MCP package tests nor the Slice 16 suite',
            mcpHalf: m.state === 'CLOSED' ? 'stale: a CI step runs the MCP package tests' : 'holds',
            harnessHalf: h.state === 'OPEN' ? 'holds' : (h.state === 'UNDECIDED' ? 'undecided' : 'stale: a CI step runs the Slice 16 suite'),
          });
        }
        if (/MCP \+ Slice 16 suites into Actions/.test(line)) {
          claims.push({
            line: i + 1, claim: 'to do: MCP + Slice 16 suites into Actions',
            mcpHalf: m.state === 'CLOSED' ? 'done: a CI step runs the MCP package tests' : 'open',
            harnessHalf: h.state === 'OPEN' ? 'open' : (h.state === 'UNDECIDED' ? 'undecided' : 'done: a CI step runs the Slice 16 suite'),
          });
        }
      });
    }
    return {
      jobs: wf.jobs.map(function (j) { return { id: j.id, name: j.name, if: j.if, line: j.line, runs: j.steps.filter(function (s) { return s.run != null; }).map(function (s) { return { name: s.name, line: s.runLine, run: s.run }; }) }; }),
      harness: h, mcp: m, runner: runner, harnessNeedsMcpBuild: needsBuild, statusClaims: claims, notUnderstood: notUnderstood,
    };
  }

  // exit status for a command line: 0 the suite is run by CI after the build it needs,
  // 1 it is not (open, partial, or run before the build), 2 undecided.
  function exitCode(result) {
    var s = result.harness.state;
    if (s === 'CLOSED') return 0;
    if (s === 'UNDECIDED' || s === 'NO_FILES') return 2;
    return 1;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function report(result, meta) {
    var L = [], h = result.harness, m = result.mcp;
    L.push('Last Six: is the Slice 16 harness suite run by CI?');
    if (meta && meta.source) L.push('source   ' + meta.source);
    if (meta && meta.commit) L.push('commit   ' + meta.commit);
    L.push('');
    L.push('workflow ' + (meta && meta.workflowPath ? meta.workflowPath : '') + ': ' + plural(result.jobs.length, 'job', 'jobs'));
    result.jobs.forEach(function (j) {
      L.push('  ' + j.id + (j.if ? '  [if: ' + j.if + ']' : ''));
      j.runs.forEach(function (r) { L.push('    :' + r.line + '  ' + r.run.split('\n').join(' ; ')); });
    });
    L.push('');
    function block(title, s) {
      L.push(title + ': ' + s.reached + ' of ' + s.total + ' test files launched by a CI step  ->  ' + s.state);
      s.files.forEach(function (f) {
        if (!f.by.length) { L.push('  -  ' + f.file + '   no CI step'); return; }
        var b = f.by[0];
        L.push('  ok ' + f.file + '   job ' + b.job + ', :' + b.line + (b.conditional ? ' (conditional)' : '') + (f.by.length > 1 ? ' (+' + (f.by.length - 1) + ' more)' : ''));
      });
      var first = s.files.filter(function (f) { return f.by.length; })[0];
      if (first) L.push('  via ' + first.by[0].chain.join('  >  '));
    }
    block('Slice 16 harness (' + HARNESS_DIR + ')', h);
    if (result.harnessNeedsMcpBuild === true) {
      L.push('  prerequisite: the harness MCP client refuses without mcp/dist ("' + BUILD_NEEDED_TEXT + '"), so the step must follow an MCP build in the same job');
      if (h.state === 'RUN_BEFORE_BUILD') L.push('  the step that runs the suite has no MCP build before it in its job: one test will fail there');
    } else if (result.harnessNeedsMcpBuild === false) {
      L.push('  prerequisite: none found (the harness MCP client no longer carries its build-missing refusal)');
    } else L.push('  prerequisite: not checked (the harness MCP client was not given)');
    L.push('');
    block('MCP package (' + MCP_TEST_DIR + ')', m);
    L.push('');
    if (result.runner) {
      L.push('full-tests runner (tools/run-tests.mjs, job ' + result.runner.job + ', :' + result.runner.line + ') walks: ' + result.runner.roots.join(', ') +
        (result.runner.coversHarness ? '  -> includes the harness directory' : '  -> does not include ' + HARNESS_DIR));
    } else L.push('full-tests runner: no CI step runs tools/run-tests.mjs');
    if (result.statusClaims.length) {
      L.push('');
      L.push('what STATUS.md says');
      result.statusClaims.forEach(function (c) {
        L.push('  STATUS.md:' + c.line + '  "' + c.claim + '"');
        L.push('      MCP half: ' + c.mcpHalf);
        L.push('      Slice 16 half: ' + c.harnessHalf);
      });
    }
    if (result.notUnderstood.length) {
      L.push('');
      L.push('not understood (' + result.notUnderstood.length + '); nothing below was counted either way');
      result.notUnderstood.forEach(function (n) { L.push('  ' + n.where + '  ' + n.text + '  (' + n.why + ')'); });
    }
    L.push('');
    var verdict = {
      OPEN: 'OPEN: no CI step runs the Slice 16 harness suite.',
      PARTIAL: 'PARTIAL: CI runs some of the harness test files, not all.',
      RUN_BEFORE_BUILD: 'RUN BEFORE BUILD: a CI step runs the suite, but not after an MCP build in the same job.',
      CLOSED: 'CLOSED: a CI step runs every harness test file, after the MCP build it needs.',
      UNDECIDED: 'UNDECIDED: a command this tool does not model names the harness; read it by hand.',
      NO_FILES: 'NO FILES: no test files found under ' + HARNESS_DIR + '.',
    }[h.state];
    L.push(verdict);
    return L.join('\n') + '\n';
  }

  return {
    HARNESS_DIR: HARNESS_DIR, MCP_TEST_DIR: MCP_TEST_DIR, BUILD_NEEDED_TEXT: BUILD_NEEDED_TEXT,
    normalize: normalize, join: join, matchGlob: matchGlob, globToRegExp: globToRegExp, defaultDiscovery: defaultDiscovery,
    parseWorkflow: parseWorkflow, splitCommands: splitCommands, tokenize: tokenize, runnerRoots: runnerRoots,
    evaluateScript: evaluateScript, census: census, exitCode: exitCode, report: report,
  };
});
