// Last Six: does Aster's CI gate the Slice 16 harness suite?
//
// A pure kernel (no fs, no child processes, no clock). It is given the text of a GitHub
// workflow, a way to read the files that workflow's commands lead to (package.json scripts,
// Aster's own test runner), and the paths of the test files of two suites,
// tools/slice16-harness/test/ and mcp/test/. For each of those files it says which CI step
// launches it and whether that launch can fail the job.
//
// It is a model, not a runner, and a narrow one. The rule it is built to: a verdict other than
// UNDECIDED is given only when nothing in the workflow was left unplaced. What it cannot place
// goes into `notUnderstood` with its line, and anything in that list makes the verdict UNDECIDED.
//
// The rule has limits, and the report prints each of them:
//   - A command it does not follow is listed in `trusted`. It is taken not to launch the suite.
//     It is taken to leave files alone only if it is on a short list of programs this tool
//     knows (QUIET, FS_COMMANDS with paths it can resolve, a few git subcommands, npm installs,
//     `tsc --noEmit`, a script read by hand). After any other command, or a remote action other
//     than actions/checkout and actions/setup-node, a launch in the same job is unclear.
//   - Five files of Aster are relied on without being followed (READ_BY_HAND). Each is relied on
//     only while it is the same file, by git blob id, that was read at the commit named there.
//   - Which files name the harness, hold a quoted --test, or are an .npmrc is told to it by the
//     caller (git grep, git ls-files); it cannot list a tree itself.
//   - The code of test files that a followed launch runs, of what a script that was read goes
//     on to import, and of the packages `npm ci` installs is not read.
// It was measured against Node 22.23.5 and 24.23.0, bash 5.2 and npm 10.9.9, and read against
// GitHub's documentation; nothing here was run on a GitHub runner.
//
// Loads as a classic script (window.LastSix) and with require().
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LastSix = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HARNESS_WORD = 'slice16-harness';
  var HARNESS_ROOT = 'tools/' + HARNESS_WORD;
  var HARNESS_DIR = HARNESS_ROOT + '/test';
  var MCP_DIR = 'mcp';
  var MCP_TEST_DIR = MCP_DIR + '/test';
  var RUNNER_SCRIPT = 'tools/run-tests.mjs';
  // Aster AGENTS.md §2.2: "Compiled mcp layout: tests at mcp/dist/mcp/test/*.js". The MCP
  // package's test script runs the compiled files; this maps each one back to its source.
  var COMPILED = [{ dist: 'mcp/dist/mcp/test/', src: 'mcp/test/', from: '.js', to: '.ts' }];
  // The harness's MCP client refuses with this text when the server build is absent.
  var BUILD_NEEDED_TEXT = 'MCP server build not found';
  var MAX_DEPTH = 5;
  // the Node release lines this tool's reading of `node --test` was measured on (22.23.5 and 24.23.0)
  var NODE_LINES = [22, 24];
  // Files of Aster that this tool relies on without following them line by line. Each was read
  // in full at commit READ_AT when this list was written, and `says` is what was found there
  // that the tool leans on. A run relies on one only while the file it meets has this git blob
  // id; a file that differs is not read again here, and the report says which one it was.
  var READ_AT = '50272cc';
  var MCP_TSCONFIG = MCP_DIR + '/tsconfig.json';
  var READ_BY_HAND = [
    { path: RUNNER_SCRIPT, blob: 'c7009c1758a14532e34d68a87a80215d1b066151',
      says: 'walks tests and src/v2 from the directory it is started in, runs each *.test.mjs there with node --test, and reads no argument' },
    { path: MCP_TSCONFIG, blob: '6abb375fd25b662a7091a1b9d068d828e65ece74',
      says: 'outDir dist, rootDir ..: `tsc -p .` in mcp/ writes mcp/dist/mcp/src/index.js, or fails' },
    { path: 'mcp/scripts/bake-provenance.mjs', blob: 'becc8241bfd47be2d1aead200287439707fb0548', script: true,
      says: 'adds files under mcp/dist/mcp/src/generated and removes only its own repo-assets directory there' },
    { path: 'tools/setup-hooks.mjs', blob: '9322683e109cf4fbb67385a4a7557d111c10651a', script: true,
      says: 'sets git core.hooksPath and writes no file in the working tree' },
    // a test file the runner reaches, which starts a test run of its own
    { path: 'tests/v2-slice5-cutover.test.mjs', blob: '6a3dc8cfc8610c8053d533fdba824a39cdd8143b',
      says: 'starts one run of its own, `node --test tests/v2-slice4-cutover.test.mjs`, by that name' },
  ];
  function readByHand(p) {
    for (var i = 0; i < READ_BY_HAND.length; i++) if (READ_BY_HAND[i].path === p) return READ_BY_HAND[i];
    return null;
  }

  // ------------------------------------------------------------------ git blob ids
  // The id git gives a file's content: SHA-1 of "blob <bytes>\0" and the bytes. Computed here
  // from the text a caller read as UTF-8, so a file that is not valid UTF-8 gets another id
  // than git's and is then treated as a file that differs.
  function utf8(s) {
    var out = [], i, c, d;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
        d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function sha1(bytes) {
    var h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], msg = bytes.slice(), w = [], n = bytes.length, i, j, t, f, k, a, b, c, d, e;
    msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    var hi = Math.floor(n / 0x20000000), lo = (n * 8) % 0x100000000;
    [hi, lo].forEach(function (x) { msg.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255); });
    for (i = 0; i < msg.length; i += 64) {
      for (j = 0; j < 16; j++) w[j] = ((msg[i + 4 * j] << 24) | (msg[i + 4 * j + 1] << 16) | (msg[i + 4 * j + 2] << 8) | msg[i + 4 * j + 3]) >>> 0;
      for (j = 16; j < 80; j++) { t = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16]; w[j] = ((t << 1) | (t >>> 31)) >>> 0; }
      a = h[0]; b = h[1]; c = h[2]; d = h[3]; e = h[4];
      for (j = 0; j < 80; j++) {
        if (j < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (j < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        t = ((((a << 5) | (a >>> 27)) >>> 0) + (f >>> 0) + e + k + w[j]) % 0x100000000;
        e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = t;
      }
      h = [(h[0] + a) % 0x100000000, (h[1] + b) % 0x100000000, (h[2] + c) % 0x100000000, (h[3] + d) % 0x100000000, (h[4] + e) % 0x100000000];
    }
    return h.map(function (x) { return ('0000000' + x.toString(16)).slice(-8); }).join('');
  }
  function blobId(text) {
    var body = utf8(String(text));
    return sha1(utf8('blob ' + body.length + '\u0000').concat(body));
  }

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
  // Callers refuse absolute and home paths before they get here: the model knows the
  // repository, not the runner's file system.
  function join(a, b) {
    if (b.charAt(0) === '/') return normalize(b);
    return normalize((a === '.' ? '' : a + '/') + b);
  }
  function inside(dir, p) { return p === dir || p.indexOf(dir + '/') === 0; }
  function expandBraces(pat) {
    var m = /\{([^{}]*)\}/.exec(pat);
    if (!m) return [pat];
    var out = [];
    m[1].split(',').forEach(function (alt) {
      expandBraces(pat.slice(0, m.index) + alt + pat.slice(m.index + m[0].length)).forEach(function (x) { out.push(x); });
    });
    return out;
  }
  // *, ** and ? only. A pattern with [ ] is refused by the caller, not expanded here.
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
  // Could a path or glob name `place`, something inside it, or a directory it sits in? Compared
  // one segment at a time; a ** anywhere is taken to reach everything below where it stands.
  function aims(pattern, place) {
    var want = place === '.' ? [] : place.split('/');
    return expandBraces(pattern).some(function (p) {
      var segs = normalize(p).split('/'), i;
      if (segs[0] === '.' || segs[0] === '..') return true; // the root, or a path that climbs out of it
      for (i = 0; i < segs.length && i < want.length; i++) {
        if (segs[i].indexOf('**') >= 0) return true;
        if (!globToRegExp(segs[i]).test(want[i])) return false;
      }
      return true;
    });
  }
  // The directory `p` leads to from `from`, taken one segment at a time, or null as soon as a
  // step is not a directory this run knows to exist. Measured with bash 5.2: `cd nonexistent/..`
  // fails, although the path written out is the directory the script is already in (dash, and
  // so an npm script, accepts it). A path is therefore never shortened before it is checked.
  function walk(ctx, from, p) {
    var cur = from, segs = String(p).split('/'), i;
    for (i = 0; i < segs.length; i++) {
      if (segs[i] === '' || segs[i] === '.') continue;
      cur = join(cur, segs[i]);
      if (inside('..', cur) || !ctx.isDir(cur)) return null;
    }
    return cur;
  }
  // What `node --test` with no file argument discovers under one directory (Node's documented
  // default patterns, node_modules excluded). With `typescript` it answers for the .ts, .mts
  // and .cts forms of the same patterns, which Node adds only when it strips types.
  function defaultDiscovery(cwd, files, typescript) {
    var prefix = cwd === '.' ? '' : cwd + '/';
    var ext = typescript ? '\\.(c|m)?ts$' : '\\.(c|m)?js$';
    var any = new RegExp(ext), dotted = new RegExp('[.\\-_]test' + ext), dashed = new RegExp('^test-.*' + ext), bare = new RegExp('^test' + ext);
    return files.filter(function (f) {
      if (f.indexOf(prefix) !== 0) return false;
      var rel = f.slice(prefix.length);
      if (/(^|\/)node_modules\//.test(rel)) return false;
      if (!any.test(rel)) return false;
      var base = rel.split('/').pop();
      return /(^|\/)test\//.test(rel) || dotted.test(base) || dashed.test(base) || bare.test(base);
    });
  }

  // ------------------------------------------------------------------ the YAML this tool reads
  // A reader for the block-style subset of YAML that a workflow like Aster's is written in:
  // mappings, lists, one-line plain and quoted values, | and > block scalars, and flow values
  // ({ } and [ ]) kept as raw text for the caller to accept or refuse. It is not a YAML parser.
  // What it meets outside that subset it reports in `problems` with its line: tab indentation,
  // anchors, aliases, tags, merge keys, quoted or complex keys, a second document, a value
  // continued on the next line, a line that is not "key: value", a key given twice.
  // Only spaces separate a key, its colon and its value here. PyYAML refuses a tab after the
  // colon (measured); whatever another parser does with one, this reader reports it.
  var KEY_RE = /^([A-Za-z0-9_][A-Za-z0-9_.\/-]*) *:(?: +(.*))?$/;

  function readValue(v) {
    var s = String(v).replace(/^ +/, '');
    function bad(why) { return { kind: 'bad', why: why }; }
    if (s.charAt(0) === '\t') return bad('a tab where a value should start');
    if (s === '' || s.charAt(0) === '#') return { kind: 'empty' };
    var c = s.charAt(0), i, ch, rest;
    if (c === '"' || c === "'") {
      var out = '', esc = { '"': '"', '\\': '\\', '/': '/', n: '\n', t: '\t', ' ': ' ' };
      for (i = 1; i < s.length; i++) {
        ch = s.charAt(i);
        if (c === '"' && ch === '\\') {
          var nx = s.charAt(i + 1);
          if (!Object.prototype.hasOwnProperty.call(esc, nx)) return bad('a double-quoted value with an escape this reader does not decode (\\' + nx + ')');
          out += esc[nx]; i++; continue;
        }
        if (ch === c) {
          if (c === "'" && s.charAt(i + 1) === "'") { out += "'"; i++; continue; }
          break;
        }
        out += ch;
      }
      if (i >= s.length) return bad('a quoted value that does not close on its line');
      rest = s.slice(i + 1);
      if (!/^[ \t]*$/.test(rest) && !/^[ \t]+#/.test(rest)) return bad('text after the closing quote of a value');
      return { kind: 'scalar', value: out, quoted: true };
    }
    if (c === '|' || c === '>') {
      var bm = /^([|>])([+-]?)(?:[ \t]+#.*|[ \t]*)$/.exec(s);
      if (!bm) return bad('a block scalar header this reader does not follow (an indentation indicator, or text after | or >)');
      return { kind: 'block', style: bm[1] };
    }
    if (c === '[' || c === '{') {
      var depth = 0, q = null, items = '';
      for (i = 0; i < s.length; i++) {
        ch = s.charAt(i);
        if (q) { if (q === '"' && ch === '\\') { i++; continue; } if (ch === q) q = null; continue; }
        if (ch === '"' || ch === "'") { q = ch; continue; }
        items += ch;
        if (ch === '[' || ch === '{') depth++;
        else if (ch === ']' || ch === '}') { depth--; if (depth === 0) break; }
      }
      if (i >= s.length) return bad('a flow value ({ } or [ ]) that does not close on its line');
      rest = s.slice(i + 1);
      if (!/^[ \t]*$/.test(rest) && !/^[ \t]+#/.test(rest)) return bad('text after the end of a flow value');
      if (/(^|[\[{,:])[ \t]*[&*!]/.test(items)) return bad('an anchor, alias or tag inside a flow value');
      return { kind: 'flow', raw: s.slice(0, i + 1) };
    }
    if (c === '&') return bad('a YAML anchor (&)');
    if (c === '*') return bad('a YAML alias (*)');
    if (c === '!') return bad('a YAML tag (!)');
    if (c === '%' || c === '@' || c === '`') return bad('a value that starts with a character YAML reserves (' + c + ')');
    if ((c === '-' || c === '?') && (s.length === 1 || /[ \t]/.test(s.charAt(1)))) return bad('a list item or complex key on the same line as its key');
    var cut = s.search(/[ \t]#/);
    if (cut >= 0) s = s.slice(0, cut);
    s = s.replace(/[ \t]+$/, '');
    if (/:[ \t]/.test(s) || /:$/.test(s)) return bad('": " inside an unquoted value');
    return { kind: 'scalar', value: s, quoted: false };
  }

  // The items of a one-line flow list of plain or quoted scalars, or null if it is anything else.
  function flowList(raw) {
    if (raw.charAt(0) !== '[' || raw.slice(-1) !== ']') return null;
    var inner = raw.slice(1, -1), parts = [], cur = '', q = null, i, c, out = [];
    for (i = 0; i < inner.length; i++) {
      c = inner.charAt(i);
      if (q) { cur += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if ('[]{}'.indexOf(c) >= 0) return null;
      if (c === ',') { parts.push(cur); cur = ''; continue; }
      cur += c;
    }
    if (q) return null;
    if (cur.trim() !== '') parts.push(cur);
    for (i = 0; i < parts.length; i++) {
      var v = readValue(parts[i]);
      if (v.kind !== 'scalar') return null;
      out.push(v.value);
    }
    return out;
  }

  function readYaml(text) {
    var raw = String(text).split(/\r?\n/), pos = 0, cache = null, seen = false, problems = [];
    function problem(line, t, why) { problems.push({ line: line, text: String(t).trim(), why: why }); }
    function isDash(body) { return body === '-' || body.slice(0, 2) === '- '; }

    // the next line that carries structure: not blank, not a comment
    function peek() {
      if (cache) return cache;
      while (pos < raw.length) {
        var line = raw[pos], lead = /^[ \t]*/.exec(line)[0], body = line.slice(lead.length);
        if (body === '' || body.charAt(0) === '#') { pos++; continue; }
        if (lead.indexOf('\t') >= 0) { problem(pos + 1, line, 'tab indentation'); pos++; continue; }
        if (lead === '' && /^(---|\.\.\.)([ \t]|$)/.test(body)) {
          if (!seen && /^---[ \t]*(#.*)?$/.test(body)) { pos++; continue; }
          problem(pos + 1, body, 'a second YAML document or a document marker; nothing from this line on was read');
          pos = raw.length;
          return null;
        }
        seen = true;
        cache = { n: pos + 1, indent: lead.length, body: body, virtual: false };
        return cache;
      }
      return null;
    }
    function take() { var L = cache; if (!L.virtual) pos++; cache = null; return L; }
    // lines deeper than `indent` that no rule above placed: reported once, with their count
    function swallow(indent, why) {
      var first = null, k = 0, L;
      while ((L = peek()) && L.indent > indent) { if (!first) first = L; take(); k++; }
      if (first) problem(first.n, first.body, why + (k > 1 ? ' (' + k + ' lines from here)' : ''));
    }
    // the content of a | or > scalar whose key sits at column `parent`
    function block(parent, style, at) {
      var buf = [], ci = -1, line, sp;
      while (pos < raw.length) {
        line = raw[pos];
        if (/^[ \t]*$/.test(line)) { buf.push(''); pos++; continue; }
        sp = /^ */.exec(line)[0].length;
        if (ci < 0) { if (sp <= parent) break; ci = sp; }
        if (sp < ci) {
          if (sp <= parent) break;
          problem(pos + 1, line, 'a block scalar line indented less than the first line of its block');
          pos++; continue;
        }
        buf.push(line.slice(ci)); pos++;
      }
      while (buf.length && buf[buf.length - 1] === '') buf.pop();
      if (style === '|') return buf.join('\n');
      // folded: lines join with a space, a blank line becomes a newline
      var value = '', gap = 0, started = false, odd = false;
      buf.forEach(function (l) {
        if (l === '') { gap++; return; }
        if (/^[ \t]/.test(l)) odd = true;
        value += !started ? l : (gap ? new Array(gap + 1).join('\n') : ' ') + l;
        started = true; gap = 0;
      });
      if (odd) problem(at.n, at.body, 'a folded scalar (>) with more-indented lines, which fold in a way this reader does not reproduce');
      return value;
    }
    function fill(v, L, indent, flush) {
      var N;
      if (v.kind === 'empty') {
        N = peek();
        if (N && N.indent > indent) return node(N.indent);
        if (flush && N && N.indent === indent && isDash(N.body)) return seq(indent);
        return { type: 'null', line: L.n };
      }
      if (v.kind === 'block') return { type: 'scalar', line: L.n, value: block(indent, v.style, L), quoted: false, block: v.style };
      if (v.kind === 'bad') {
        problem(L.n, L.body, v.why);
        swallow(indent, 'lines under a value that was not read');
        return { type: 'bad', line: L.n };
      }
      swallow(indent, 'a line indented under a one-line value (a value continued on the next line, which this reader does not join)');
      if (v.kind === 'flow') return { type: 'flow', line: L.n, raw: v.raw };
      return { type: 'scalar', line: L.n, value: v.value, quoted: v.quoted, block: null };
    }
    function map(indent) {
      var out = { type: 'map', line: peek().n, entries: [] }, have = [], L, m;
      while ((L = peek()) && L.indent >= indent) {
        if (L.indent > indent) { swallow(indent, 'indented deeper than the block it sits in'); continue; }
        m = isDash(L.body) ? null : KEY_RE.exec(L.body);
        if (!m) {
          take();
          problem(L.n, L.body, isDash(L.body) ? 'a list item where a key was expected' : /^<</.test(L.body) ? 'a YAML merge key (<<)' :
            /^["']/.test(L.body) ? 'a quoted key' : 'not a "key: value" line');
          swallow(indent, 'lines under a line that was not read');
          continue;
        }
        take();
        if (have.indexOf(m[1]) >= 0) problem(L.n, L.body, 'the key "' + m[1] + '" appears twice in one mapping');
        have.push(m[1]);
        var e = { key: m[1], line: L.n, col: indent, node: null };
        out.entries.push(e);
        e.node = fill(readValue(m[2] || ''), L, indent, true);
      }
      return out;
    }
    function seq(indent) {
      var out = { type: 'seq', line: peek().n, items: [] }, L, m, rest, col, N;
      while ((L = peek()) && L.indent >= indent) {
        if (L.indent > indent) { swallow(indent, 'indented deeper than the list it sits in'); continue; }
        if (!isDash(L.body)) break;
        take();
        m = /^-( +)(.*)$/.exec(L.body);
        rest = m ? m[2] : '';
        col = indent + 1 + (m ? m[1].length : 1);
        if (rest === '' || rest.charAt(0) === '#') {
          N = peek();
          out.items.push(N && N.indent > indent ? node(N.indent) : { type: 'null', line: L.n });
        } else if (isDash(rest)) {
          problem(L.n, L.body, 'a list inside a list on one line');
          swallow(indent, 'lines under a line that was not read');
          out.items.push({ type: 'bad', line: L.n });
        } else if (KEY_RE.test(rest)) {
          // "- key: value" opens a mapping whose keys sit at the column of `key`, however many spaces follow the dash
          cache = { n: L.n, indent: col, body: rest, virtual: true };
          out.items.push(map(col));
        } else out.items.push(fill(readValue(rest), L, indent, false));
      }
      return out;
    }
    function node(indent) { return isDash(peek().body) ? seq(indent) : map(indent); }

    var first = peek(), top = null, L;
    if (first) {
      top = node(first.indent);
      while ((L = peek())) { take(); problem(L.n, L.body, 'outside the top-level block'); }
    }
    return { root: top, problems: problems };
  }

  // every scalar and flow text under a node, joined: for values this tool only searches
  function textOf(n) {
    if (!n) return '';
    if (n.type === 'scalar') return n.value;
    if (n.type === 'flow') return n.raw;
    if (n.type === 'seq') return n.items.map(textOf).join(' ');
    if (n.type === 'map') return n.entries.map(function (e) { return e.key + ': ' + textOf(e.node); }).join(' ');
    return '';
  }

  // The lines that carry a `run:` key, counted from the raw text by a second, simpler method than
  // the reader above: outside comments, outside block scalars, at the start of a line or inside
  // a one-line flow mapping. The workflow parser compares its own count with this one.
  function runKeyLines(text) {
    var lines = String(text).split(/\r?\n/), out = [], blockCol = -1, i, j;
    for (i = 0; i < lines.length; i++) {
      var raw = lines[i], sp = /^[ \t]*/.exec(raw)[0].length;
      if (blockCol >= 0) { if (raw.trim() === '' || sp > blockCol) continue; blockCol = -1; }
      var m = /^([ \t]*(?:-[ \t]+)*)([\s\S]*)$/.exec(raw), body = m[2], q = null, end = body.length;
      if (body === '' || body.charAt(0) === '#') continue;
      if (/^run[ \t]*:([ \t]|$)/.test(body)) out.push(i + 1);
      for (j = 0; j < body.length; j++) {
        var c = body.charAt(j);
        if (q) { if (c === q) q = null; continue; }
        if (c === '#' && j > 0 && /[ \t]/.test(body.charAt(j - 1))) { end = j; break; }
        if (c === '"' || c === "'") { q = c; continue; }
        if ((c === '{' || c === ',') && /^[ \t]*["']?run["']?[ \t]*:/.test(body.slice(j + 1))) out.push(i + 1);
      }
      if (/(^|:[ \t]+|-[ \t]+)[|>][+-]?[0-9]*[ \t]*$/.test(m[1].replace(/^[ \t]+/, '') + body.slice(0, end))) blockCol = m[1].length;
    }
    return out;
  }

  // R1f. The two readings of `run:` compared, line by line: the lines the raw count found and
  // the lines the parser placed (in steps, and as the `run` key under defaults:). Each line one
  // reading has and the other lacks is returned with both totals. No workflow text is known
  // that makes the parser place a line the raw count misses; that half is here in case one exists.
  function runKeyCheck(inText, placed, underDefaults) {
    var left = placed.slice(), out = [];
    var say = 'the text has ' + inText.length + ' run: key' + (inText.length === 1 ? '' : 's') + ' outside comments and block scalars; the parser placed ' +
      placed.length + ' (' + (placed.length - underDefaults) + ' in steps, ' + underDefaults + ' under defaults:)';
    inText.forEach(function (n) {
      var k = left.indexOf(n);
      if (k >= 0) left.splice(k, 1);
      else out.push({ line: n, why: 'a run: key the parser did not place: ' + say });
    });
    left.forEach(function (n) { out.push({ line: n, why: 'a run: key the parser placed and the raw count did not find: ' + say }); });
    return out;
  }

  // Characters this reader does not expect on a workflow line. The YAML 1.1 specification makes
  // U+0085, U+2028 and U+2029 line breaks and the 1.2 specification does not; a carriage return
  // on its own is a line break in both, and this reader splits lines at a line feed only. Which
  // reading GitHub's parser makes was not measured, so a line that holds one of them, or another
  // control character or a byte order mark, is reported, wherever on the line it stands.
  var ODD_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\ufeff]/;
  function visible(t) {
    return String(t).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\ufeff]/g, function (c) {
      return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4);
    });
  }

  // ------------------------------------------------------------------ the workflow
  var WORKFLOW_KEYS = ['name', 'run-name', 'on', 'permissions', 'env', 'defaults', 'concurrency', 'jobs'];
  var JOB_KEYS = ['name', 'runs-on', 'needs', 'if', 'permissions', 'environment', 'concurrency', 'outputs', 'env', 'defaults', 'steps',
    'timeout-minutes', 'strategy', 'continue-on-error'];
  var STEP_KEYS = ['id', 'if', 'name', 'uses', 'run', 'shell', 'with', 'env', 'continue-on-error', 'timeout-minutes', 'working-directory'];
  var TRIGGER_FILTERS = ['branches', 'branches-ignore', 'paths', 'paths-ignore', 'tags', 'tags-ignore', 'types'];
  // event names this tool knows, typed here from GitHub's documentation; a name outside the list is reported, not guessed at
  var EVENTS = ('branch_protection_rule check_run check_suite create delete deployment deployment_status discussion discussion_comment fork gollum ' +
    'issue_comment issues label merge_group milestone page_build project project_card project_column public pull_request pull_request_comment ' +
    'pull_request_review pull_request_review_comment pull_request_target push registry_package release repository_dispatch schedule status watch ' +
    'workflow_call workflow_dispatch workflow_run').split(' ');

  // Reads what this question needs from a GitHub workflow: `on`, `defaults.run`, and per job and
  // per step the keys listed above. A key outside those lists, a flow-style job or step, a
  // reusable workflow, a container, a local or docker action: each is a `notUnderstood` entry.
  function parseWorkflow(text) {
    var src = String(text).split(/\r?\n/), y = readYaml(text), nu = y.problems.slice(), placed = [], underDefaults = 0;
    var wf = { on: null, defaults: { shell: null, workingDirectory: null }, env: [], envText: '', jobs: [], notUnderstood: nu, runKeys: null };
    function lineText(n) { return visible((src[n - 1] || '').trim()); }
    function no(line, why) { nu.push({ line: line, text: lineText(line), why: why }); }
    function flowOr(n, flowWhy, otherWhy) { return n.type === 'flow' ? flowWhy : otherWhy; }
    function str(e, where) {
      if (e.node.type === 'scalar') return e.node.value;
      if (e.node.type !== 'bad') no(e.line, where + ' "' + e.key + '" is not a text value');
      return null;
    }
    function scalarInfo(e, where) {
      if (e.node.type === 'scalar') return { value: e.node.value, quoted: e.node.quoted };
      if (e.node.type !== 'bad') no(e.line, where + ' "' + e.key + '" is not a text value');
      return { value: textOf(e.node), quoted: true };
    }
    function list(e, where) {
      var n = e.node, out = null;
      if (n.type === 'scalar') out = [n.value];
      else if (n.type === 'flow') out = flowList(n.raw);
      else if (n.type === 'seq' && n.items.every(function (it) { return it.type === 'scalar'; })) out = n.items.map(function (it) { return it.value; });
      if (!out && n.type !== 'bad') no(e.line, where + ' "' + e.key + '" is not a name or a list of names');
      return out;
    }
    function env(e, into, where) {
      into.envText += ' ' + textOf(e.node);
      if (e.node.type === 'null') return;
      if (e.node.type !== 'map') { if (e.node.type !== 'bad') no(e.line, where + ' env is not a block mapping, so its variable names were not read'); return; }
      e.node.entries.forEach(function (x) { into.env.push(x.key); });
    }
    function defaults(e, into, where) {
      if (e.node.type !== 'map') { if (e.node.type !== 'bad') no(e.line, where + ' defaults: is not a block mapping'); return; }
      e.node.entries.forEach(function (k) {
        if (k.key !== 'run') return no(k.line, 'a key under defaults: that this tool does not know');
        placed.push(k.line); underDefaults++;
        if (k.node.type !== 'map') { if (k.node.type !== 'bad') no(k.line, where + ' defaults.run is not a block mapping'); return; }
        k.node.entries.forEach(function (d) {
          if (d.key === 'shell') into.shell = str(d, where + ' defaults.run');
          else if (d.key === 'working-directory') into.workingDirectory = str(d, where + ' defaults.run');
          else no(d.line, 'a key under defaults.run that this tool does not know');
        });
      });
    }
    function readOn(e) {
      var on = { line: e.line, events: [] }, n = e.node, names;
      function ev(name, line) {
        var x = { name: name, line: line, filters: [], unread: false };
        on.events.push(x);
        if (EVENTS.indexOf(name) < 0) no(line, 'an on: entry that is not an event name this tool knows');
        return x;
      }
      if (n.type === 'scalar' && !n.block) ev(n.value, e.line);
      else if (n.type === 'scalar') no(e.line, 'on: written as a block scalar');
      else if (n.type === 'flow') {
        names = flowList(n.raw);
        if (names) names.forEach(function (x) { ev(x, e.line); });
        else no(e.line, 'on: is a flow value this reader cannot split into event names');
      } else if (n.type === 'seq') {
        n.items.forEach(function (it) {
          if (it.type === 'scalar') ev(it.value, it.line);
          else if (it.type !== 'bad') no(it.line, 'an item of on: that is not an event name');
        });
      } else if (n.type === 'map') {
        n.entries.forEach(function (x) {
          var v = ev(x.key, x.line);
          if (x.key !== 'push' && x.key !== 'pull_request') return; // what other events carry does not change this question
          if (x.node.type === 'null') return;
          if (x.node.type !== 'map') { v.unread = true; if (x.node.type !== 'bad') no(x.line, 'the filters of ' + x.key + ' are not a block mapping'); return; }
          x.node.entries.forEach(function (f) {
            v.filters.push({ key: f.key, line: f.line, raw: f.node.type === 'seq' ? '[' + f.node.items.map(textOf).join(', ') + ']' : textOf(f.node) });
            if (TRIGGER_FILTERS.indexOf(f.key) < 0) no(f.line, 'a ' + x.key + ' filter this tool does not know');
          });
        });
      } else if (n.type !== 'bad') no(e.line, 'on: has no value');
      wf.on = on;
    }
    function readStep(job, it) {
      var step = { line: it.line, name: null, run: null, runLine: null, uses: null, if: null, workingDirectory: null, shell: null,
        continueOnError: null, timeoutMinutes: null, env: [], envText: '', withText: '', with: {}, withKeys: [] };
      job.steps.push(step);
      if (it.type !== 'map') {
        if (it.type !== 'bad') no(it.line, flowOr(it, 'a step written flow-style ({ }), which this reader does not follow', 'a step that is not a mapping'));
        step.unread = true;
        return;
      }
      var sawRun = false;
      it.entries.forEach(function (k) {
        if (STEP_KEYS.indexOf(k.key) < 0) return no(k.line, 'a step key this tool does not know ("' + k.key + '")');
        if (k.key === 'name') step.name = str(k, 'step');
        else if (k.key === 'if') step.if = str(k, 'step');
        else if (k.key === 'shell') step.shell = str(k, 'step');
        else if (k.key === 'working-directory') step.workingDirectory = str(k, 'step');
        else if (k.key === 'continue-on-error') step.continueOnError = scalarInfo(k, 'step');
        else if (k.key === 'timeout-minutes') step.timeoutMinutes = scalarInfo(k, 'step').value;
        else if (k.key === 'env') env(k, step, 'step');
        else if (k.key === 'with') {
          step.withText = textOf(k.node);
          step.withKeys = k.node.type === 'map' ? k.node.entries.map(function (x) { return x.key; }) : k.node.type === 'null' ? [] : null;
          if (k.node.type === 'map') k.node.entries.forEach(function (x) { if (x.node.type === 'scalar' && x.key !== '__proto__') step.with[x.key] = x.node.value; });
        }
        else if (k.key === 'uses') step.uses = str(k, 'step');
        else if (k.key === 'run') {
          sawRun = true;
          step.runLine = k.line;
          if (k.node.type === 'scalar') { step.run = k.node.value; placed.push(k.line); }
          else if (k.node.type !== 'bad') no(k.line, 'a run: whose value is not text');
        }
      });
      if (step.uses != null) {
        if (/^\.\.?(\/|$)/.test(step.uses)) no(step.line, 'a local action (uses: ' + step.uses + '), whose steps this tool does not read');
        else if (/^docker:\/\//.test(step.uses)) no(step.line, 'a docker action (uses: ' + step.uses + '), which this tool does not read');
        else if (!/^[^\/\s@]+\/[^\s@]+@\S+$/.test(step.uses)) no(step.line, 'a uses: value that is not owner/repo@ref');
        else if (step.withText.indexOf(HARNESS_WORD) >= 0) no(step.line, 'a remote action that is handed the harness path in with:');
        if (sawRun) no(step.line, 'a step with both uses: and run:');
      } else if (!sawRun) no(step.line, 'a step with neither run: nor uses:');
    }
    function readJob(e) {
      var job = { id: e.key, line: e.line, name: null, if: null, continueOnError: null, timeoutMinutes: null, needs: [], runsOn: null,
        uses: null, strategyText: null, hasExclude: false, environment: null, env: [], envText: '', defaults: { shell: null, workingDirectory: null }, steps: [] };
      wf.jobs.push(job);
      if (e.node.type !== 'map') {
        if (e.node.type !== 'bad') no(e.line, flowOr(e.node, 'a job written flow-style ({ }), which this reader does not follow', 'a job with no block mapping under it'));
        return;
      }
      var hasSteps = false;
      e.node.entries.forEach(function (k) {
        var n = k.node, labels;
        if (k.key === 'uses') { job.uses = textOf(n); return no(k.line, 'a job that calls a reusable workflow (uses:), whose jobs this tool does not read'); }
        if (k.key === 'container' || k.key === 'services') return no(k.line, 'a job ' + k.key + ':, inside which this tool does not follow commands');
        if (JOB_KEYS.indexOf(k.key) < 0) return no(k.line, 'a job key this tool does not know ("' + k.key + '")');
        if (k.key === 'name') job.name = str(k, 'job');
        else if (k.key === 'if') job.if = str(k, 'job');
        else if (k.key === 'continue-on-error') job.continueOnError = scalarInfo(k, 'job');
        else if (k.key === 'timeout-minutes') job.timeoutMinutes = scalarInfo(k, 'job').value;
        else if (k.key === 'needs') job.needs = list(k, 'job') || [];
        else if (k.key === 'env') env(k, job, 'job');
        else if (k.key === 'defaults') defaults(k, job.defaults, 'job');
        else if (k.key === 'environment') job.environment = textOf(n);
        else if (k.key === 'strategy') {
          job.strategyText = textOf(n);
          job.hasExclude = /(^|[\s{,])exclude[ \t]*:/.test(job.strategyText);
        } else if (k.key === 'runs-on') {
          labels = n.type === 'scalar' ? [n.value] : n.type === 'flow' ? flowList(n.raw) :
            n.type === 'seq' && n.items.every(function (it) { return it.type === 'scalar'; }) ? n.items.map(function (it) { return it.value; }) : null;
          job.runsOn = { text: textOf(n), labels: labels };
        } else if (k.key === 'steps') {
          hasSteps = true;
          if (n.type !== 'seq') { if (n.type !== 'bad') no(k.line, flowOr(n, 'steps: written flow-style ([ ]), which this reader does not follow', 'steps: is not a block list')); return; }
          n.items.forEach(function (it) { readStep(job, it); });
        }
      });
      if (!hasSteps && job.uses == null) no(e.line, 'a job with no steps:');
    }

    if (!y.root || y.root.type !== 'map') {
      if (!y.root) nu.push({ line: 1, text: '', why: 'the workflow has no content this reader could place' });
      else no(y.root.line, 'the workflow does not start with a mapping');
    } else {
      var sawJobs = false;
      y.root.entries.forEach(function (e) {
        if (WORKFLOW_KEYS.indexOf(e.key) < 0) return no(e.line, 'a workflow key this tool does not know ("' + e.key + '")');
        if (e.key === 'on') readOn(e);
        else if (e.key === 'env') env(e, wf, 'workflow');
        else if (e.key === 'defaults') defaults(e, wf.defaults, 'workflow');
        else if (e.key === 'jobs') {
          sawJobs = true;
          if (e.node.type !== 'map') { if (e.node.type !== 'bad') no(e.line, flowOr(e.node, 'jobs: written flow-style ({ }), which this reader does not follow', 'jobs: is not a block mapping')); return; }
          e.node.entries.forEach(readJob);
        }
      });
      if (!wf.on) nu.push({ line: y.root.line, text: lineText(y.root.line), why: 'the workflow has no on: key, so what starts it is unknown' });
      if (!sawJobs) nu.push({ line: y.root.line, text: lineText(y.root.line), why: 'the workflow has no jobs: key' });
    }

    // R1f, the completeness cross-check: the run: keys in the text and the ones the parser placed
    var inText = runKeyLines(text);
    runKeyCheck(inText, placed, underDefaults).forEach(function (x) { no(x.line, x.why); });
    wf.runKeys = { inText: inText.length, placed: placed.length, steps: placed.length - underDefaults, underDefaults: underDefaults };
    src.forEach(function (line, i) {
      var m = ODD_CHARS.exec(line);
      if (!m) return;
      var code = 'U+' + ('000' + m[0].charCodeAt(0).toString(16).toUpperCase()).slice(-4);
      no(i + 1, /[\r\u0085\u2028\u2029]/.test(m[0]) ? 'the character ' + code + ', which some YAML readers take as a line break: what stands after it may be a line of its own' :
        'the character ' + code + ', which this reader does not expect in a workflow');
    });
    nu.forEach(function (n) { n.text = visible(n.text); });
    return wf;
  }

  // ------------------------------------------------------------------ shell
  // R4. First words that stop a script from being read as a list of simple commands. The first
  // row is the shell's own control flow; the second row is this tool's addition, builtins that
  // change what later lines do (`shopt -u -o errexit` turns off the -e the runner relies on;
  // `false` on a line of its own ends a `bash -e` script before the lines after it).
  var SHELL_WORDS = ('if then else elif fi for while until do done case esac function select time exit return exec eval set trap source . break continue wait ' +
    '{ } [[ ]] shopt alias unalias enable builtin command declare typeset export readonly local unset let hash kill bg fg jobs disown suspend logout read mapfile readarray pushd popd dirs ulimit umask getopts shift false coproc').split(' ');
  // in a script that is already not plain, these are skipped to find a launch behind them
  var LENIENT_PREFIX = ['if', 'then', 'else', 'elif', 'do', 'while', 'until', 'time', 'exec', '!', '{', 'command', 'builtin'];
  // and after any of these the directory later commands run in is no longer known: a cd inside
  // ( ), behind || or in a pipe does not move the script, and this tool does not tell those apart
  var MOVES = ['cd', 'pushd', 'popd', 'eval', 'source', '.'];
  // the three of them that run code from somewhere else
  var RUNS_CODE = ['eval', 'source', '.'];
  // Shell words that end a script with a failing status on purpose. A step that holds one, earlier
  // in the job or in a job this one needs, may stop the job before the launch is reached; whether
  // it does is control flow this tool does not follow. `exit 0` ends its own step and nothing else.
  var STOPS = ['exit', 'return', 'false'];
  function stops(words) { return STOPS.indexOf(words[0].v) >= 0 && !(words[0].v === 'exit' && words.length === 2 && words[1].v === '0'); }
  // Variables that bash, node and npm read for themselves. Measured on Node 22.23.5 and 24.23.0:
  // NODE_OPTIONS=--test-name-pattern=ZZZ, NODE_OPTIONS=--test-only and NODE_TEST_CONTEXT=child
  // each make `node --test` exit 0 on a file whose test fails.
  var ENV_EXACT = ['NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'NODE_PATH', 'BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS', 'PATH', 'CDPATH', 'GLOBIGNORE',
    'IFS', 'HOME', 'PWD', 'POSIXLY_CORRECT', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES'];
  function envMatters(name) { return ENV_EXACT.indexOf(name) >= 0 || /^npm_config_/i.test(name); }

  // R4: blank lines and comment lines go; a line ending in a backslash is joined with the next.
  function logicalLines(script) {
    var src = String(script).split('\n'), out = [], odd = [], i, line;
    function skip(l) { return /^\s*(#.*)?$/.test(l); }
    for (i = 0; i < src.length; i++) {
      line = src[i];
      if (skip(line)) continue;
      while (/(^|[^\\])\\$/.test(line)) {
        if (i + 1 >= src.length) { odd.push('a backslash at the end of the script'); line = line.slice(0, -1); break; }
        // inside single quotes bash keeps the backslash and the newline as text
        if (line.replace(/"[^"]*"/g, '').split("'").length % 2 === 0) odd.push('a backslash at the end of a line inside single quotes');
        if (skip(src[i + 1])) odd.push('a backslash continuation into a blank or comment line');
        line = line.slice(0, -1) + src[++i];
      }
      out.push(line);
    }
    return { lines: out, odd: odd };
  }

  // One logical line into commands and words. Anything but `&&` between commands, and any
  // redirection, grouping, expansion or escape, is noted in `odd`; scanning goes on regardless
  // (the operator is treated as a separator) so that a launch can still be found and reported
  // as unclear. A word keeps its value `v`, whether it carried quotes `q`, the part written
  // outside quotes `bare` (quoted stretches as \u0001), and `bad` when it holds $, ` or \.
  // The word after a < or > is the file of a redirection: it goes to the command's `redirs`
  // with its operator, not to its words. `opaque` names the first construct on the line that
  // runs commands this scan cannot tell apart from words: $( ), backticks, ( ), a heredoc.
  function scanLine(line) {
    var cmds = [], odd = [], cur = null, tok = null, q = null, sep = null, redir = null, opaque = null, i, c, d;
    function note(w) { if (odd.indexOf(w) < 0) odd.push(w); }
    function hide(w) { if (!opaque) opaque = w; }
    function cmd() {
      if (!cur) cur = { toks: [], redirs: [], sep: sep, from: i, text: '' };
      return cur;
    }
    function word() {
      cmd();
      if (!tok) { tok = { v: '', bare: '', q: false, bad: false, redir: redir }; redir = null; }
      return tok;
    }
    function endTok() { if (tok) { (tok.redir ? cur.redirs : cur.toks).push(tok); tok = null; } }
    function flush(op) {
      endTok();
      redir = null;
      if (cur) { cur.text = line.slice(cur.from, i).trim().replace(/\s*\)+$/, ''); cmds.push(cur); cur = null; }
      else if (op !== null) note('an operator with no command before it (' + op + ')');
      else if (sep === '&&' || sep === '||' || sep === '|') note('a line that ends in ' + sep);
      sep = op;
    }
    for (i = 0; i < line.length; i++) {
      c = line.charAt(i); d = line.charAt(i + 1);
      if (q === "'") { if (c === "'") q = null; else tok.v += c; continue; }
      if (q === '"') {
        if (c === '"') { q = null; continue; }
        if (c === '$' || c === '`' || c === '\\') {
          note(c === '$' ? 'an expansion ($) inside double quotes' : c === '`' ? 'a command substitution (`)' : 'a backslash escape');
          if (c === '`' || (c === '$' && d === '(')) hide('a command substitution');
          tok.bad = true;
        }
        tok.v += c; continue;
      }
      if (c === "'" || c === '"') { q = c; word().q = true; tok.bare += '\u0001'; continue; }
      if (c === ' ' || c === '\t') { endTok(); continue; }
      if (c === '#' && !tok) break; // a comment to the end of the line
      if (c === '&' && d === '&') { flush('&&'); i++; continue; }
      if (c === '|' && d === '|') { note('||'); flush('||'); i++; continue; }
      if (c === '|') { note('a pipe (|)'); flush('|'); continue; }
      if (c === '<' || c === '>' || (c === '&' && d === '>')) {
        var heredoc = c === '<' && d === '<', op = c === '<' ? '<' : '>';
        note(heredoc ? 'a heredoc (<<)' : 'a redirection (' + op + ')');
        if (heredoc) hide('a heredoc (<<)');
        // a number written against the operator is the descriptor it applies to, not a word
        if (tok && !tok.q && !tok.redir && /^[0-9]+$/.test(tok.v)) tok = null; else endTok();
        cmd();
        while (i + 1 < line.length && '<>|'.indexOf(line.charAt(i + 1)) >= 0) i++; // >>, <<, <<<, &>, >|
        if (line.charAt(i + 1) === '&') {
          // >&2 and 2>&1 copy a descriptor and name no file; `>& file` does name one
          i++;
          if (/[0-9-]/.test(line.charAt(i + 1))) { while (/[0-9-]/.test(line.charAt(i + 1))) i++; continue; }
        }
        redir = op;
        continue;
      }
      if (c === '&') { note('a background &'); flush('&'); continue; }
      if (c === ';') { note(';'); flush(';'); continue; }
      if (c === '(' || c === ')') { note('a subshell or grouping ( )'); hide('a subshell or grouping ( )'); endTok(); continue; }
      if (c === '$' || c === '`' || c === '\\') {
        note(c === '$' ? 'an expansion ($)' : c === '`' ? 'a command substitution (`)' : 'a backslash escape');
        if (c === '`' || (c === '$' && d === '(')) hide('a command substitution');
        word().bad = true;
      }
      word().v += c; tok.bare += c;
    }
    if (q) note('a quote left open at the end of a line');
    flush(null);
    return { cmds: cmds, odd: odd, opaque: opaque };
  }

  // Why this tool will not expand a path or glob, or null when it will. It expands *, ?, ** and
  // {a,b} over plain path characters, from inside the repository: forms that Node 22.23.5 and
  // 24.23.0, given the pattern in quotes, were measured to expand as bash does. It refuses the
  // rest: [ ], which it has no matcher for; {a..z}, which bash expands to a sequence; a {single}
  // pair of braces, which bash leaves as text; and any other character, ( ) forms among them.
  // How Node reads those inside a quoted pattern was not measured.
  function unreadable(w) {
    if (w.bad) return 'it holds a $, a backtick or a backslash';
    if (w.v === '') return 'it is empty';
    if (/^[\/~]/.test(w.v)) return 'an absolute or home path';
    if (/[\[\]]/.test(w.v)) return 'a [ ] glob';
    if (/[^A-Za-z0-9_.\/*?{},@+=:~-]/.test(w.v)) return 'a character this tool does not expand';
    if (/\{[^{}]*\.\.[^{}]*\}/.test(w.v)) return 'a {a..b} sequence';
    if (/\{[^{},]*\}/.test(w.v) || (w.v.split('{').length !== w.v.split('}').length)) return 'braces that are not a list';
    return null;
  }
  // the directory a `cd` command names, or null when this tool cannot follow it
  function cdTarget(words) {
    if (words.length !== 2 || words[0].v !== 'cd') return null;
    var a = words[1];
    if (unreadable(a) !== null || a.v.charAt(0) === '-' || /[*?{}]/.test(a.v)) return null;
    return a.v;
  }

  // R4. A step's script is PLAIN when every line is simple commands joined only by &&, and every
  // command before a && is `cd <path>`. Under `bash -e` a failing command before && does not end
  // the script, so anything other than a cd there could skip the launch and leave the step green.
  // A package.json script (`pkg`) is one line, and a failure before && fails the whole script
  // (measured with npm 10.9.9: `false && echo x` exits 1, `cd nowhere && echo x` exits 2), so
  // any simple command may stand before a && there.
  function analyse(script, pkg) {
    var ll = logicalLines(script), odd = ll.odd.slice(), lines = [];
    function add(w) { if (odd.indexOf(w) < 0) odd.push(w); }
    if (pkg && ll.lines.length > 1) add('a package script of more than one line');
    ll.lines.forEach(function (line) {
      var s = scanLine(line);
      s.odd.forEach(add);
      s.cmds.forEach(function (c, ci) {
        c.assigns = []; c.words = c.toks.slice(); c.opaque = s.opaque;
        while (c.words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(c.words[0].bare)) c.assigns.push(c.words.shift().v.split('=')[0]);
        var w0 = c.words.length ? c.words[0].v : null, next = s.cmds[ci + 1];
        c.assigns.forEach(function (n) { if (envMatters(n)) add('the variable ' + n + ' set on the command line'); });
        // a redirection with no command (`> file`) was noted by the scanner already
        if (w0 === null) { if (c.assigns.length) add('a variable assignment with no command (' + c.assigns.join(', ') + ')'); }
        else if (SHELL_WORDS.indexOf(w0) >= 0) add('the shell word "' + w0 + '"');
        else if (w0.charAt(0) === '!') add('a negation (!)');
        else if (w0 === 'cd' && cdTarget(c.words) === null) add('a cd this tool cannot follow (' + c.text + ')');
        if (!pkg && next && next.sep === '&&' && !(c.assigns.length === 0 && cdTarget(c.words) !== null)) add('a && after a command other than cd (' + c.text + ' && ...)');
      });
      lines.push(s.cmds);
    });
    return { plain: odd.length === 0, odd: odd, lines: lines };
  }
  // the two below are views of the scanner, kept for tests and for callers that want them
  function splitCommands(script) {
    var out = [];
    logicalLines(script).lines.forEach(function (l) { scanLine(l).cmds.forEach(function (c) { out.push(c.text); }); });
    return out;
  }
  function tokenize(cmd) {
    var out = [];
    scanLine(String(cmd)).cmds.forEach(function (c) { c.toks.forEach(function (t) { out.push(t.v); }); });
    return out;
  }

  // ------------------------------------------------------------------ what a script launches
  // R5. Options before the first positional argument of a `node --test` command that leave the
  // run and its exit status alone: measured together on Node 22.23.5 and 24.23.0, a passing file
  // exits 0 and a failing one exits 1. Any other option makes the launch unclear.
  var NODE_FLAGS = ['--test', '--test-force-exit', '--experimental-strip-types', '--experimental-test-coverage', '--no-warnings', '--enable-source-maps'];
  var NODE_VALUE_FLAGS = ['--test-reporter', '--test-reporter-destination', '--test-timeout', '--test-concurrency', '--import', '--require', '--loader'];
  var PRELOADS = ['--import', '--require', '--loader'];
  var REPORTERS = ['spec', 'tap', 'dot', 'junit', 'lcov'];
  // node options that hand it code on the command line
  var NODE_INLINE = /^(-e|-p|-pe|--eval|--print)(=|$)/;
  var NPM_QUIET = ['--silent', '-s', '--quiet', '-q', '--no-audit', '--no-fund', '--no-progress', '--no-update-notifier', '--no-color'];
  var NPM_TEST = ['test', 't', 'tst'];
  var NPM_RUN = ['run', 'run-script', 'rum', 'urn'];
  var NPM_INSTALL = ['ci', 'clean-install', 'ic', 'install-clean', 'install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add'];
  var NPM_LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
  // Commands that run other files as programs. Script runners run scripts this tool does not read,
  // test runners find test files by rules of their own (several would pick up *.test.mjs), and a
  // container runs whatever it is given, on a tree it may have been handed. A command whose
  // program is one of these is not understood. The lists are this tool's own; a program on none
  // of them is "not known" (see `unfollowed`), which is the safe reading for a launch after it.
  var INTERPRETERS = ['bash', 'sh', 'zsh', 'dash', 'python', 'python3', 'node', 'tsx', 'ts-node', 'ruby', 'perl', 'pwsh', 'powershell', 'php'];
  var SCRIPT_RUNNERS = ['yarn', 'pnpm', 'bun', 'deno', 'make', 'just', 'task', 'turbo', 'nx', 'lerna', 'gulp', 'grunt', 'rake'];
  var TEST_RUNNERS = ['vitest', 'jest', 'mocha', 'ava', 'tap', 'uvu', 'jasmine', 'borp', 'c8', 'nyc'];
  var CONTAINERS = ['docker', 'podman', 'nerdctl', 'buildah'];
  // the option with which each interpreter takes its program from the command line
  var INLINE = { bash: /^-[a-z]*c[a-z]*$/, sh: /^-[a-z]*c[a-z]*$/, zsh: /^-[a-z]*c[a-z]*$/, dash: /^-[a-z]*c[a-z]*$/, python: /^-c/, python3: /^-c/,
    node: NODE_INLINE, tsx: NODE_INLINE, 'ts-node': NODE_INLINE, ruby: /^-[A-Za-z0-9]*e$/, perl: /^-[A-Za-z0-9]*[eE]$/, php: /^-r$/, pwsh: /^-(c|command|e|ec|encodedcommand)$/i, powershell: /^-(c|command|e|ec|encodedcommand)$/i };
  // The words of a command that name a program: the first, and the one behind each wrapper
  // (`sudo rm`, `/bin/rm`, `npx --yes rimraf@5`, `timeout 60 x`, `npm exec x`). Options, numbers
  // and NAME=value words after a wrapper are stepped over; an option that takes a value is not known as such.
  // `at` is where the last of them stands among the words.
  var WRAPPERS = ['npx', 'bunx', 'sudo', 'doas', 'env', 'time', 'nice', 'nohup', 'command', 'exec', 'timeout', 'xargs', 'corepack', 'npm', 'x', 'dlx', 'xvfb-run', 'stdbuf', 'setsid', 'shx'];
  // behind one of these the program is a package's, not the system's: `npx echo` is not echo
  var PACKAGE_WRAPPERS = ['npx', 'bunx', 'corepack', 'npm', 'x', 'dlx'];
  function programs(words) {
    var out = [], i = 0, name;
    out.at = 0;
    while (i < words.length) {
      name = words[i].v.split('/').pop().replace(/(.)@[^@]*$/, '$1');
      out.push(name); out.at = i;
      if (WRAPPERS.indexOf(name) < 0) break;
      for (i++; i < words.length && /^(-|[0-9.]+[smhd]?$|[A-Za-z_][A-Za-z0-9_]*=)/.test(words[i].v); i++);
    }
    return out;
  }
  // What this tool knows about a command it does not follow.
  // QUIET: programs that read and print, and write no file unless redirected (a redirection is
  // looked at on its own, in `runScript`). SHELL_QUIET: shell words that change only the script
  // they stand in; each step is a shell of its own.
  var QUIET = ['echo', 'printf', 'true', ':', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'date', 'whoami', 'uname', 'which', 'env', 'printenv', 'sleep',
    'test', '[', 'df', 'du', 'nproc', 'grep', 'diff', 'stat', 'basename', 'dirname', 'realpath'];
  var SHELL_QUIET = ['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', '{', '}', '[[', ']]', '!', 'time',
    'exec', 'set', 'shopt', 'export', 'local', 'declare', 'typeset', 'readonly', 'unset', 'shift', 'break', 'continue', 'wait', 'exit', 'return', 'false', 'umask', 'let', 'read'];
  // (`function` and `alias` are not among them: either can give a quiet program's name to other code.)
  // the ones that set variables; a variable bash, node or npm reads for itself is another matter (see `envMatters`)
  var SETS_VARIABLES = ['export', 'local', 'declare', 'typeset', 'readonly'];
  // a quoted --test in a file's text: the mark of a file that starts a test run of its own
  var NESTED_LAUNCH = /['"`]--test['"`]/;
  // FS_COMMANDS: programs that move, remove or write files where their arguments say. Measured
  // on Node 22.23.5 and 24.23.0: `node --test` given a glob that matches no file runs 0 tests and
  // exits 0 (a named file that is not there is an error, exit 1). So a launch that follows one
  // of these, aimed at the harness directory, at something in it or at a directory it sits in,
  // could run nothing and still leave the step green; aimed at mcp/, it can remove the build
  // the harness needs. One whose every path this tool can resolve, and which is aimed at
  // neither, is taken to leave both alone. The program is looked for behind wrappers too (see
  // `programs`), so that `sudo rm`, `/bin/rm` and `npx rimraf` are seen.
  var FS_COMMANDS = ['rm', 'rmdir', 'unlink', 'mv', 'cp', 'rsync', 'find', 'truncate', 'shred', 'tar', 'unzip', 'ln', 'chmod', 'chown', 'sed', 'mkdir',
    'install', 'dd', 'tee', 'touch', 'patch', 'rimraf', 'del', 'del-cli', 'trash'];
  // these write into the directory they are started in, whatever their arguments name
  var CWD_WRITERS = ['tar', 'unzip', 'patch'];
  // the ones that are packages; behind npx any other name on the list is some package of that name
  var PACKAGE_FS = ['rimraf', 'del', 'del-cli', 'trash', 'shx'];
  // git: the subcommands that change the checked-out tree, and the ones that only read
  var GIT_TREE = ['checkout', 'switch', 'reset', 'clean', 'stash', 'restore', 'rm', 'mv', 'sparse-checkout', 'read-tree', 'worktree', 'apply', 'am',
    'merge', 'rebase', 'pull', 'cherry-pick', 'revert', 'submodule', 'lfs'];
  var GIT_READS = ['log', 'status', 'diff', 'show', 'rev-parse', 'describe', 'ls-files', 'ls-tree', 'cat-file', 'rev-list', 'blame', 'grep', 'shortlog', 'fetch', 'version', '--version'];
  var VERSION_FLAGS = ['--version', '-v', '-V'];
  // R8. The one command this tool takes to make the MCP build: `tsc` in mcp/ on the tsconfig
  // there, as the "build" script of mcp/package.json, with no other option.
  var RECIPE_PROJECTS = ['.', './', 'tsconfig.json', './tsconfig.json'];
  function isRecipe(words) {
    if (words[0].v !== 'tsc' || words.some(function (w) { return w.bad; })) return false;
    if (words.length === 1) return true;
    return words.length === 3 && (words[1].v === '-p' || words[1].v === '--project') && RECIPE_PROJECTS.indexOf(words[2].v) >= 0;
  }
  // files that can be run or imported
  var CODE_FILE = /\.((c|m)?[jt]sx?|sh|bash|py)$/;
  // Inputs of actions/checkout that, as its README describes them, leave the whole tree of the
  // commit at the workspace root. path, sparse-checkout, ref and repository do not, and any
  // other input is treated as unknown. None of this was run on a GitHub runner.
  var CHECKOUT_PLAIN = ['fetch-depth', 'fetch-tags', 'persist-credentials', 'token', 'ssh-key', 'ssh-known-hosts', 'ssh-strict', 'ssh-user',
    'show-progress', 'clean', 'set-safe-directory', 'github-server-url', 'lfs', 'submodules'];

  var TEST_FLAG = /(^|[^A-Za-z0-9_-])--test($|[^A-Za-z0-9_-])/;
  function runnerSignature(text) {
    return TEST_FLAG.test(text) ||
      /(^|[^A-Za-z0-9_.\/-])npm(\s+\S+)*?\s+(test|t|tst|run|run-script|rum|urn)($|[\s"'])/.test(text) ||
      text.indexOf(RUNNER_SCRIPT.split('/').pop()) >= 0;
  }
  function isHarnessFile(f) { return inside(HARNESS_ROOT, f); }

  // env: { ctx, acc, chain, depth, pkg, why[], scope, label, cwdKnown, nodeMajor, recipe }
  //   ctx   { files, dirs, readFile(path), look(path) -> { read, harness, launch, build }, isDir(path),
  //           pinned(path) -> { ok, why }, suspects(dirs[]) -> paths[] or null }
  //   acc   { events[], notUnderstood[], trusted[], definiteNothing }
  //   why   reasons already known that make anything launched here unclear
  //   scope set when something outside the script (an env value) names the harness
  //   recipe set while the "build" script of mcp/package.json is being read
  function runScript(script, start, env) {
    var a = analyse(script, env.pkg), cwd = start, known = env.cwdKnown !== false, lost = '', why = env.why.concat(a.odd), acc = env.acc;
    if (env.depth > MAX_DEPTH) {
      acc.notUnderstood.push({ text: String(script).split('\n')[0], why: 'script nesting deeper than ' + MAX_DEPTH, chain: env.chain });
      return a;
    }
    // GitHub replaces ${{ ... }} in a step's script with text before the shell reads it, so the
    // script this tool sees is not the one that runs.
    if (/\$\{\{/.test(String(script))) {
      acc.notUnderstood.push({ text: String(script).split('\n')[0], why: 'the script holds a ${{ }} expression, which GitHub replaces with text this tool does not have before the shell reads it', chain: env.chain });
    }
    a.lines.forEach(function (cmds, li) {
      var lineWhy = why, unsure = false;
      cmds.forEach(function (c, ci) {
        var words = c.words.slice(), here = env.chain.concat([c.text]), next = cmds[ci + 1], t;
        if (!a.plain) while (words.length > 1 && LENIENT_PREFIX.indexOf(words[0].v) >= 0) words.shift();
        // what stands on the line besides the command's own words
        if (c.opaque) notKnown(acc, c.text, 'stands on a line with ' + c.opaque + ', inside which this tool does not look');
        var tainted = c.assigns.filter(envMatters)[0];
        if (tainted) notKnown(acc, c.text, 'sets ' + tainted + ', which changes how commands are found or run');
        c.redirs.forEach(function (r) { writesTo(r, c.text, known ? cwd : null, acc); });
        if (!words.length) return;
        var sub = { ctx: env.ctx, acc: acc, chain: env.chain, depth: env.depth, pkg: env.pkg, why: lineWhy, scope: env.scope, label: env.label, nodeMajor: env.nodeMajor,
          recipe: env.recipe, tainted: tainted, text: c.text, here: here };
        if (stops(words)) acc.events.push({ type: 'stop', text: c.text });
        if (!a.plain && (MOVES.indexOf(words[0].v) >= 0 || words[0].bad)) {
          if (RUNS_CODE.indexOf(words[0].v) >= 0 || words[0].bad) notKnown(acc, c.text, 'runs code this tool does not read');
          known = false;
          return;
        }
        if (words[0].v === 'cd') {
          // a cd that cdTarget cannot read makes the script not plain, and was dealt with on the line above
          t = cdTarget(words);
          // The model knows the repository, not what lies above it on the runner, and inside it
          // only the directories this run was told of. A cd it cannot place leaves the rest of
          // the script without a directory: under bash -e a failed cd on its own line ends the script.
          var to = known ? walk(env.ctx, cwd, t) : null;
          if (to === null) {
            if (known) lost = ': `cd ' + t + '` from ' + cwd + ' passes through a directory this tool does not know to exist';
            known = false;
            return;
          }
          cwd = to;
          // Measured with bash 5.2 and dash: `cd nowhere && echo RAN` followed by another line
          // exits 0 under -e, and the lines after it run from the directory the script was in.
          // Whether the directory is there when the line runs is not something this tool can
          // settle (an earlier command may have removed it), so only on the last line, where a
          // failed cd is the script's own exit status, does a launch behind `cd X &&` count.
          if (!env.pkg && next && next.sep === '&&' && li < a.lines.length - 1) {
            lineWhy = lineWhy.concat(['`cd ' + t + ' &&` on a line that is not the last: if the cd fails, the rest of the line is skipped and the step goes on']);
            unsure = true;
          }
          return;
        }
        if (!known) {
          acc.notUnderstood.push({ text: c.text, why: 'runs in a directory this tool cannot resolve' + lost, chain: env.chain });
          notKnown(acc, c.text, 'runs in a directory this tool cannot resolve');
          return;
        }
        if (env.recipe && cwd === MCP_DIR && isRecipe(words)) return buildCommand(sub);
        if (words[0].v === 'node') return evalNode(words, cwd, sub);
        if (words[0].v === 'npm') return evalNpm(words, cwd, sub);
        unfollowed(words, cwd, sub);
      });
      if (unsure && known) { known = false; lost = ': the `cd` before a && on the line above may not have happened'; }
    });
    return a;
  }

  // A command about which this tool knows too little to say that it leaves files alone. Two
  // events mark what comes after it in the job: the launch's files may have been moved or
  // removed (touch), and a build may have been made, changed or removed (unbuild).
  function notKnown(acc, text, why) {
    acc.events.push({ type: 'touch', text: text + ' ' + why });
    acc.events.push({ type: 'unbuild', text: text, why: why });
  }
  // The file an output redirection writes. The runner's own files and the null device are not
  // in the tree; a path this tool can resolve is compared with the harness and with mcp/.
  function writesTo(r, text, cwd, acc) {
    if (r.redir !== '>') return;
    if (!r.bad && /^\/dev\/(null|stdout|stderr|tty)$/.test(r.v)) return;
    if (/^\$\{?GITHUB_(ENV|OUTPUT|PATH|STATE|STEP_SUMMARY)\}?$/.test(r.v)) return;
    if (cwd === null || unreadable(r) !== null) return notKnown(acc, text, 'writes to a file this tool cannot place (' + r.v + ')');
    var p = join(cwd, r.v);
    if (aims(p, HARNESS_ROOT)) acc.events.push({ type: 'touch', text: text + ' writes to ' + r.v + ': the harness directory, something in it, or a directory above it' });
    if (aims(p, MCP_DIR)) acc.events.push({ type: 'unbuild', text: text, why: 'writes to ' + r.v + ': ' + MCP_DIR + '/, something in it, or a directory above it' });
  }

  // R8. The build command itself. It is a build only while mcp/tsconfig.json is the file read by hand.
  function buildCommand(env) {
    var pin = env.ctx.pinned(MCP_TSCONFIG);
    if (!pin.ok) {
      env.acc.events.push({ type: 'unbuild', text: env.text, why: 'is the MCP build command, but ' + pin.why + ', so where it writes is not known' });
      env.acc.trusted.push({ text: env.text, chain: env.chain, known: false, note: 'the MCP build command; ' + pin.why });
      return;
    }
    env.acc.events.push({ type: 'build', dir: MCP_DIR, issues: env.why.slice(), chain: env.here });
    env.acc.trusted.push({ text: env.text, chain: env.chain, known: true, note: 'the MCP build: taken to write ' + MCP_DIR + '/dist, as ' + MCP_TSCONFIG + ' directs' });
  }

  // A command this tool does not follow. It is listed as taken on trust, unless something
  // about it says it could be a launch after all, in which case it is not understood. Taken on
  // trust means: taken not to launch the suite. Whether it leaves files alone is a second
  // question, answered only for the programs listed above; any other command leaves two events
  // behind (see `notKnown`), which mark the launches that come after it in the job.
  // opt: { note, buildScript, script } from a caller that has looked at the script a node command runs
  function unfollowed(words, cwd, env, opt) {
    var text = env.text, ctx = env.ctx, i, p, prog = null, note = opt && opt.note, buildScript = opt && opt.buildScript, script = opt && opt.script;
    function nu(why) { env.acc.notUnderstood.push({ text: text, why: why, chain: env.chain }); }
    if (text.indexOf(HARNESS_WORD) >= 0) return nu('names the harness in a command this tool does not follow');
    if (inside(HARNESS_ROOT, cwd)) return nu('runs inside the harness directory, in a command this tool does not follow');
    if (env.scope) return nu(env.scope + ', and this is a command this tool does not follow');
    if (runnerSignature(text)) return nu('carries a test-runner command (node --test, npm test, npm run) in a form this tool does not follow');
    var progs = programs(words), name = progs[progs.length - 1], rest = words.slice(progs.at + 1);
    function has(list) { return progs.some(function (n) { return list.indexOf(n) >= 0; }); }
    for (i = 0; i < progs.length; i++) {
      if (SCRIPT_RUNNERS.indexOf(progs[i]) >= 0) return nu(progs[i] + ' runs scripts this tool does not read');
      if (TEST_RUNNERS.indexOf(progs[i]) >= 0) return nu(progs[i] + ' is a test runner this tool does not follow; which files it finds is not known');
      if (CONTAINERS.indexOf(progs[i]) >= 0) return nu(progs[i] + ' runs commands in a container, which this tool does not follow');
    }
    var version = progs.length === 1 && ['node', 'npm', 'npx'].indexOf(name) >= 0 && words.length === 2 && VERSION_FLAGS.indexOf(words[1].v) >= 0;
    // the file it runs as a program, when there is one: ./x.sh, or the first argument of an interpreter
    if (version) prog = null;
    else if (INTERPRETERS.indexOf(name) >= 0) {
      // its own options come before the script; -o and -O take a word (in bash; elsewhere the word after is skipped all the same)
      for (i = 0; i < rest.length; i++) {
        if (INLINE[name] && INLINE[name].test(rest[i].v)) return nu(name + ' runs code given on the command line, which this tool does not read');
        if (/^[-+][oO]$/.test(rest[i].v)) { i++; continue; }
        if (!/^[-+]/.test(rest[i].v)) { prog = rest[i]; break; }
      }
      if (!prog) return nu(name + ' is given no script file: what it runs is not known');
    } else if (words[progs.at].v.indexOf('/') >= 0) prog = words[progs.at];
    if (prog && unreadable(prog) === null) {
      p = join(cwd, prog.v);
      var seen = ctx.look(p);
      if (seen.harness) return nu('runs ' + p + ', a file whose text names ' + HARNESS_WORD + '; this tool has no reader for it');
      if (seen.launch) return nu('runs ' + p + ', a file that itself carries a --test launch; this tool has no reader for it');
      if (seen.build) buildScript = p;
      note = note || (seen.read ? 'script read: it names neither the harness nor a --test launch' : 'script not read');
    }
    // every word that could be a path: the arguments, and the value of an --option=value or a name=value
    var args = [], reach = null, unbuilt = null, strange = null;
    words.slice(1).forEach(function (w) {
      var eq = w.v.indexOf('=');
      if (w.v.charAt(0) !== '-') args.push(w);
      if (eq >= 0) args.push({ v: w.v.slice(eq + 1), bad: w.bad });
    });
    // a path or glob among them that reaches harness files is as good as naming them
    for (i = 0; i < args.length; i++) {
      if (unreadable(args[i]) !== null) continue;
      if (matchGlob(join(cwd, args[i].v), ctx.files).some(isHarnessFile)) return nu('the argument ' + args[i].v + ' reaches harness files, in a command this tool does not follow');
    }
    var viaPackage = progs.slice(0, -1).some(function (n) { return PACKAGE_WRAPPERS.indexOf(n) >= 0; });
    // a script read by hand is relied on as `node <script>` and nothing more
    var pin = script && words.length === 2 && readByHand(script) && readByHand(script).script ? ctx.pinned(script) : null, writes = true;
    if (has(FS_COMMANDS)) {
      if (has(['xargs'])) reach = unbuilt = 'takes its targets from standard input (xargs)';
      args.forEach(function (w) {
        if (unreadable(w) !== null) { reach = reach || 'is aimed at a path this tool cannot resolve (' + w.v + ')'; unbuilt = unbuilt || reach; return; }
        if (aims(join(cwd, w.v), HARNESS_ROOT)) reach = reach || 'is aimed at ' + w.v + ': the harness directory, something in it, or a directory above it';
        if (aims(join(cwd, w.v), MCP_DIR)) unbuilt = unbuilt || 'is aimed at ' + w.v + ': ' + MCP_DIR + '/, something in it, or a directory above it';
      });
      if (has(CWD_WRITERS)) {
        if (aims(cwd, HARNESS_ROOT)) reach = reach || 'writes into the directory it runs in (' + cwd + '), which the harness is in or under';
        if (aims(cwd, MCP_DIR)) unbuilt = unbuilt || 'writes into the directory it runs in (' + cwd + '), which ' + MCP_DIR + '/ is in or under';
      }
      if (viaPackage && !has(PACKAGE_FS)) strange = 'is a package run under the name of a system program';
    } else if (name === 'git') {
      var gitSub = rest.length ? rest[0].v : '';
      if (GIT_READS.indexOf(gitSub) < 0) {
        if (words.some(function (w) { return GIT_TREE.indexOf(w.v) >= 0; })) reach = unbuilt = 'changes the checked-out tree';
        else strange = 'is a git command this tool does not know to leave the tree alone';
      }
    } else if (!viaPackage && (QUIET.indexOf(name) >= 0 || SHELL_QUIET.indexOf(name) >= 0)) {
      writes = false;
    } else if (name === 'tsc') {
      // without --noEmit the compiler writes where its configuration says, and this tool reads that for the MCP build only
      if (!rest.some(function (w) { return w.v === '--noEmit' || VERSION_FLAGS.indexOf(w.v) >= 0; })) strange = 'writes and removes files where its configuration says, which this tool does not read';
    } else if (version) {
      writes = false; // prints a version
    } else if (pin) {
      if (pin.ok) { writes = false; note = [note, 'read by hand at ' + READ_AT + ': it ' + pin.says].filter(function (x) { return x; }).join('; '); }
      else strange = 'runs a script that is relied on only as read by hand, and ' + pin.why;
    } else strange = prog || script ? 'runs a script this tool has not followed' : 'is not a program this tool knows';
    // a variable that bash, node or npm reads for itself, set by a wrapper (`env PATH=x ls`) or exported for the rest of the script
    // (or before the command itself: `PATH=x ls`, which the caller has marked already and the list should show)
    var sets = (env.tainted ? [env.tainted] : []).concat(words.slice(1, progs.at).concat(SETS_VARIABLES.indexOf(name) >= 0 ? rest : []).map(function (w) { return w.v.split('=')[0]; }).filter(envMatters));
    if (sets.length) { strange = strange || 'sets ' + sets[0] + ', which changes how commands are found or run'; writes = true; }
    if (reach) env.acc.events.push({ type: 'touch', text: text + ' ' + reach });
    // R8: a command this tool does not follow that runs inside mcp/ or names a path there may
    // make a build, remove one or change one, unless it is one of those known to write nothing
    // there. `tsc -p mcp --build --clean` is one such.
    if (!unbuilt && buildScript) unbuilt = 'runs ' + buildScript + ', a file whose text names ' + MCP_DIR + '/dist';
    if (strange) {
      env.acc.events.push({ type: 'touch', text: text + ' ' + strange });
      unbuilt = unbuilt || strange;
    }
    if (!unbuilt && writes) {
      if (inside(MCP_DIR, cwd)) unbuilt = 'runs inside ' + cwd;
      else args.forEach(function (w) { if (unreadable(w) === null && inside(MCP_DIR, join(cwd, w.v))) unbuilt = unbuilt || 'names ' + w.v + ', which is ' + MCP_DIR + '/ or a path in it'; });
    }
    if (unbuilt) env.acc.events.push({ type: 'unbuild', text: text, why: unbuilt });
    env.acc.trusted.push({ text: text, chain: env.chain, known: !strange, note: [env.label, note,
      strange ? 'not known: ' + strange : reach ? 'known, and it ' + reach : unbuilt ? 'known, and it ' + unbuilt : '', !env.label && env.why.length ? 'in a script this tool does not fully follow' : '']
      .filter(function (x) { return x; }).join('; ') });
  }

  // What is wrong with the word a node option takes as its value, or null. Measured on Node
  // 22.23.5 and 24.23.0 with `node --test <option> tools/slice16-harness/test/*.test.mjs`: the
  // shell expands the glob, node takes the first file as the value and runs the other five.
  // With --test-concurrency and --test-timeout the step exits 0; with --import it exits 1 and
  // with --test-reporter 7, in both cases without the six being run as written.
  function valueProblem(name, w, cwd, ctx) {
    if (w.bad) return 'holds a $, a backtick or a backslash';
    if (w.v === '') return 'is empty';
    if (w.v.charAt(0) === '-') return 'is itself written as an option';
    if (/[*?\[\]{}]/.test(w.v)) return 'is a glob or a brace list, of which node takes one match as the value and the rest as files';
    if (matchGlob(join(cwd, w.v), ctx.files).length) return 'is one of the test files';
    if ((name === '--test-timeout' || name === '--test-concurrency') && !/^[1-9][0-9]*$/.test(w.v)) return 'is not a whole number above zero';
    if (name === '--test-reporter-destination' && w.v !== 'stdout' && w.v !== 'stderr') {
      if (unreadable(w) !== null) return 'is a file this tool cannot place';
      if (aims(join(cwd, w.v), HARNESS_ROOT) || aims(join(cwd, w.v), MCP_DIR)) return 'is a file the reporter writes, in or above the harness directory or ' + MCP_DIR + '/';
    }
    return null;
  }
  // the directory a path or glob stays under: its leading segments that hold no glob character
  function scopeOf(p) {
    var segs = p.split('/'), out = [], i;
    for (i = 0; i < segs.length - 1 && !/[*?{}\[\]]/.test(segs[i]); i++) out.push(segs[i]);
    return out.join('/') || '.';
  }

  function evalNode(words, cwd, env) {
    var acc = env.acc, ctx = env.ctx, text = env.text, issues = env.why.slice(), isTest = false, unknown = [], preload = [], i, a, name, val, vp;
    function nu(why) { acc.notUnderstood.push({ text: text, why: why, chain: env.chain }); }
    // A file that names the harness and can be run or imported, in a directory a launch reaches,
    // may launch the suite itself. The suite's own files are not in question.
    function suspect(dirs, ran, what) {
      var open = dirs.filter(function (d) { return !inside(HARNESS_ROOT, d); }), sus = ctx.suspects(dirs, ran);
      if (sus === null) nu(what + ' ' + open.join(', ') + ', and the lists of files that name ' + HARNESS_WORD + ' or start a test run of their own were not given: one of them may launch the suite itself');
      else if (sus.length) nu(what + ' ' + open.join(', ') + ', where ' + sus.join('; ') + ': a file there may launch the suite itself');
    }
    for (i = 1; i < words.length; i++) {
      a = words[i].v;
      if (a.charAt(0) !== '-') break; // the first positional argument: what follows is not node's
      if (a === '--test') { isTest = true; continue; }
      name = a.split('=')[0];
      if (NODE_VALUE_FLAGS.indexOf(name) >= 0) {
        val = a.indexOf('=') >= 0 ? { v: a.slice(name.length + 1), bad: words[i].bad } : i + 1 < words.length ? words[++i] : null;
        if (!val) { issues.push('the node option ' + a + ' with no value'); continue; }
        vp = valueProblem(name, val, cwd, ctx);
        if (vp) issues.push('the node option ' + name + ' takes ' + (a.indexOf('=') >= 0 ? 'what follows the =' : 'the next word') + ' as its value, and that (' + val.v + ') ' + vp);
        // Measured on Node 22.23.5 and 24.23.0: a preload that calls process.exit(0), and a reporter
        // that does so on the first failure, each turn a failing run into exit 0. So code node is
        // told to load, and that this tool does not read, leaves the launch unclear.
        else if (PRELOADS.indexOf(name) >= 0) {
          preload.push([name + ' ' + val.v, 'a module node loads before the tests; not read']);
          issues.push('the node option ' + name + ' loads a module (' + val.v + ') into each test process before the tests, and this tool does not read it');
        } else if (name === '--test-reporter' && REPORTERS.indexOf(val.v) < 0) {
          preload.push([name + ' ' + val.v, 'a reporter module node loads; not read']);
          issues.push('the node option --test-reporter names a module (' + val.v + ') that this tool does not read');
        }
        continue;
      }
      if (NODE_FLAGS.indexOf(a) >= 0) continue;
      unknown.push(a);
      issues.push('the node option ' + a + ', which this tool does not know to be harmless');
    }
    var pos = words.slice(i), named = text.indexOf(HARNESS_WORD) >= 0 || inside(HARNESS_ROOT, cwd);
    // Node 22 and later: `node --run name` runs a package.json script, as `npm run name` does. This tool follows the npm form only.
    if (unknown.some(function (u) { return u === '--run' || u.indexOf('--run=') === 0; })) return nu('node --run runs a package script; this tool follows `npm run`, not this form');
    if (!isTest) {
      // R5: a --test that is not among the options before the first positional argument starts
      // no test run this tool will vouch for. After the script it is the script's argument; after
      // an option this tool does not know, that option may or may not have taken a word as its value.
      var stray = words.some(function (w, k) { return k > 0 && w.v === '--test'; });
      if (named) return nu(!stray ? 'node runs a script with the harness named; this tool has no reader for it' :
        unknown.length ? 'a --test after the node option ' + unknown[0] + ', which this tool does not know and which may take the next word as its value, on a command that names the harness' :
          'a --test after the first positional argument, where node hands it to the script, on a command that names the harness');
      if (env.scope) return nu(env.scope + ', and this node command is not one this tool reads');
      var inline = unknown.filter(function (u) { return NODE_INLINE.test(u); })[0];
      if (inline) return nu('node runs code given on the command line (' + inline + '), which this tool does not read');
      if (!pos.length) {
        if (words.length === 2 && VERSION_FLAGS.indexOf(words[1].v) >= 0) return unfollowed(words, cwd, env);
        return nu('node is given no script file: what it runs is not known');
      }
      if (unreadable(pos[0]) !== null) return unfollowed(words, cwd, env);
      var script = join(cwd, pos[0].v);
      if (script === RUNNER_SCRIPT && !stray) {
        var src = ctx.readFile(script), roots = src == null ? null : runnerRoots(src);
        if (!roots) return nu(RUNNER_SCRIPT + ': searchRoots could not be read');
        // the runner walks its roots from the directory it is started in
        var suffix = runnerSuffix(src), walked = roots.map(function (r) { return join(cwd, r); }), pin = ctx.pinned(RUNNER_SCRIPT);
        // The reader takes two things from the runner's text by pattern, its roots and its suffix.
        // That is the whole of what the file walks only for the file read by hand; in any other,
        // a second list, a push or an environment variable could add a directory unseen.
        if (!pin.ok) nu(pin.why + '; its searchRoots line reads ' + roots.join(', ') + ', and what else the file walks was not established');
        else suspect(walked, function (f) { return f.slice(-suffix.length) === suffix; }, RUNNER_SCRIPT + ' runs the test files under');
        if (i > 1 || pos.length > 1) issues.push('options or arguments on ' + RUNNER_SCRIPT + ' that this tool does not read');
        acc.events.push({ type: 'launch', files: ctx.files.filter(function (f) {
          return walked.some(function (r) { return inside(r, f); }) && f.slice(-suffix.length) === suffix;
        }), compiled: [], issues: issues, chain: env.here, how: 'node ' + RUNNER_SCRIPT + ' (walks ' + walked.join(', ') + ' for *' + suffix + ')', runnerRoots: walked });
        return;
      }
      // R10: read the script when it can be read
      var seen = ctx.look(script);
      if (seen.harness) return nu('runs ' + script + ', a file whose text names ' + HARNESS_WORD + '; this tool has no reader for it');
      if (seen.launch) return nu('runs ' + script + ', a file that itself carries a --test launch; this tool has no reader for it');
      return unfollowed(words, cwd, env, { note: seen.read ? 'script read: it names neither the harness nor a --test launch' : 'script not read', buildScript: seen.build ? script : null, script: script });
    }

    // a module node loads before the tests is code this tool does not read: accepted, and listed
    preload.forEach(function (x) { acc.trusted.push({ text: 'node ' + x[0], chain: env.chain, known: true, note: x[1] }); });
    var hits = [], compiled = [], patterns = [], refused = [];
    if (!pos.length) {
      patterns.push(cwd);
      acc.events.push({ type: 'launch', files: defaultDiscovery(cwd, ctx.files, false), compiled: [], issues: issues, chain: env.here,
        how: 'node --test with no file argument (Node default discovery under ' + cwd + ')' });
      var ts = defaultDiscovery(cwd, ctx.files, true);
      // Measured: Node 22.23.5 and 24.23.0 also discover .ts test files, with no flag. A Node
      // that does not strip types would not, so those files are a separate launch, marked unclear.
      if (ts.length) acc.events.push({ type: 'launch', files: ts, compiled: [], chain: env.here,
        issues: issues.concat(['default discovery of .ts test files depends on the Node version']), how: 'node --test with no file argument, .ts files' });
      hits = defaultDiscovery(cwd, ctx.files, false).concat(ts);
    } else {
      pos.forEach(function (w) {
        if (w.v.charAt(0) === '-') { issues.push('an option-like argument after the first file (' + w.v + ')'); return; }
        if (unreadable(w) !== null) { refused.push(w.v + ' (' + unreadable(w) + ')'); return; }
        if (inside('..', join(cwd, w.v))) { refused.push(w.v + ' (a path that climbs out of the repository)'); return; }
        // bash without globstar reads an unquoted ** as *, so what reaches node is not what is written
        if (/\*\*/.test(w.bare)) issues.push('an unquoted ** (' + w.v + '), which bash reads as *');
        var abs = join(cwd, w.v);
        // A file or a glob. A directory matches no file here, which is what Node 22 and 24 do:
        // measured on 22.23.5 and 24.23.0, `node --test some/dir/`, and a quoted glob that
        // matches a directory, fail with "Cannot find module" and run nothing inside it.
        // Measured on 20.20.2: the same command searches the directory and runs the test files
        // in it. So a directory is a definite "nothing" only in a job whose actions/setup-node
        // step pins Node 22 or 24.
        if ((/\/$/.test(w.v) || matchGlob(abs, ctx.dirs).length || (!/[*?{}]/.test(w.v) && ctx.isDir(abs))) && NODE_LINES.indexOf(env.nodeMajor) < 0) {
          refused.push(w.v + ' (a directory: Node 22 and 24 run nothing in it, older Node searches it, and this job does not pin Node 22 or 24)');
          return;
        }
        patterns.push(abs);
        matchGlob(abs, ctx.files).forEach(function (f) { if (hits.indexOf(f) < 0) hits.push(f); });
        // compiled files that exist only after a build map back to their sources
        COMPILED.forEach(function (m) {
          var re = expandBraces(abs).map(globToRegExp);
          ctx.files.forEach(function (f) {
            if (f.indexOf(m.src) !== 0 || f.slice(-m.to.length) !== m.to) return;
            var dist = m.dist + f.slice(m.src.length, -m.to.length) + m.from;
            if (re.some(function (r) { return r.test(dist); }) && hits.indexOf(f) < 0) { hits.push(f); compiled.push(f); }
          });
        });
      });
      if (refused.length) nu('a node --test argument this tool cannot expand: ' + refused.join(', '));
      acc.events.push({ type: 'launch', files: hits, compiled: compiled, issues: issues, chain: env.here,
        how: 'node --test ' + pos.map(function (w) { return w.v; }).join(' '), patterns: patterns });
    }
    suspect((pos.length ? patterns.map(scopeOf) : [cwd]).concat(compiled.length ? [MCP_DIR] : []), function (f) {
      if (compiled.length && inside(MCP_DIR, f)) return true; // a source of the compiled tests
      return pos.length ? patterns.some(function (p) { return matchGlob(p, [f]).length > 0; }) : defaultDiscovery(cwd, [f], false).concat(defaultDiscovery(cwd, [f], true)).length > 0;
    }, 'launches test files under');
    // R4: the harness is named and none of its files is launched. That is a definite "launches
    // nothing" only when the path points into the harness directory itself (a wrong extension,
    // the directory form); from anywhere else the command and this model disagree about where it runs.
    if (named && !hits.some(isHarnessFile) && !refused.length) {
      if (patterns.some(function (p) { return inside(HARNESS_ROOT, p); })) acc.definiteNothing = true;
      else nu('names the harness, but run from ' + cwd + ' the path resolves to ' + patterns.join(', ') + ', which is outside ' + HARNESS_ROOT);
    }
  }

  function evalNpm(words, cwd, env) {
    var acc = env.acc, ctx = env.ctx, text = env.text, issues = env.why.slice(), dir = cwd, i, a, w, name = null, unknown = false;
    function nu(why) { acc.notUnderstood.push({ text: text, why: why, chain: env.chain }); }
    for (i = 1; i < words.length; i++) {
      a = words[i].v;
      if (a === '--prefix' || a === '-C' || a.indexOf('--prefix=') === 0) {
        w = a.indexOf('--prefix=') === 0 ? { v: a.slice(9), bad: words[i].bad } : words[++i];
        if (!w || unreadable(w) !== null || /[*?{}]/.test(w.v)) return nu('an npm --prefix this tool cannot resolve');
        dir = join(cwd, w.v);
        continue;
      }
      if (a === '--workspace' || a === '-w' || a.indexOf('--workspace=') === 0 || a === '--workspaces' || a === '-ws') return nu('npm workspaces are not modelled');
      if (a.charAt(0) !== '-') break;
      if (NPM_QUIET.indexOf(a) < 0) { unknown = true; issues.push('the npm option ' + a + ', which this tool does not know to be harmless'); }
    }
    var sub = words[i] ? words[i].v : null, rest = words.slice(i + 1), runs = NPM_TEST.indexOf(sub) >= 0 || NPM_RUN.indexOf(sub) >= 0;
    var rc = ctx.npmConfig(dir);
    if (rc) issues.push(rc);
    // npm takes --prefix and the workspace options wherever they stand; this tool reads them before the subcommand only
    if (rest.some(function (x) { return /^(--prefix|-C|--workspace|-w|--workspaces|-ws)(=|$)/.test(x.v); })) return nu('an npm --prefix or workspace option after the subcommand, where this tool does not read it');
    var later = rest.some(function (x) { return NPM_TEST.indexOf(x.v) >= 0 || NPM_RUN.indexOf(x.v) >= 0; });
    var pkgPath = join(dir, 'package.json'), raw = ctx.readFile(pkgPath), pkg = null;
    try { pkg = raw == null ? null : JSON.parse(raw); } catch (e) { pkg = null; }
    if (!runs && NPM_INSTALL.indexOf(sub) < 0) {
      // an option this tool does not know may have taken the next word as its value
      if (unknown && later) return nu('an npm option this tool does not know stands before the subcommand');
      // start, stop, restart, publish, pack, version and others run package scripts of their own;
      // this tool follows none of them, and says so when the package has a script that launches tests
      var risky = pkg && pkg.scripts ? Object.keys(pkg.scripts).filter(function (k) {
        return typeof pkg.scripts[k] === 'string' && (pkg.scripts[k].indexOf(HARNESS_WORD) >= 0 || TEST_FLAG.test(pkg.scripts[k]));
      }) : [];
      if (sub !== null && risky.length) return nu('npm ' + sub + ' may run package scripts, and ' + pkgPath + ' has scripts that launch tests (' + risky.join(', ') + '); this tool does not follow npm ' + sub);
      return unfollowed(words, cwd, env, { note: sub !== null && !pkg ? pkgPath + ' not read' : '' });
    }
    if (runs && words.some(function (x, k) { return k > 0 && x.bad; })) return nu('an npm command with a $, a backtick or a backslash in it');

    if (!runs) {
      // npm ci and npm install also run the package's own install scripts (measured with npm
      // 10.9.9: `npm ci` runs "prepare", and not under --ignore-scripts). They are listed, and a
      // launch found in one is never counted as gating: this tool does not model when npm runs each.
      if (text.indexOf(HARNESS_WORD) >= 0 || inside(HARNESS_ROOT, dir)) return nu('an npm install that names the harness');
      // An install is taken to write node_modules and nothing else; the install scripts of the
      // packages it brings are not read. The package's own install scripts are, just below.
      var odd = words.some(function (x, k) { return k > 0 && x.bad; }) ? 'holds a $, a backtick or a backslash' : !pkg ? 'runs the install scripts of ' + pkgPath + ', which could not be read' :
        rc ? 'runs under ' + rc : '';
      // (a variable set in front of it, `PATH=x npm ci`, was marked by the caller; here it is only shown)
      var shown = odd || (env.tainted ? 'sets ' + env.tainted + ', which changes how commands are found or run' : '');
      acc.trusted.push({ text: text, chain: env.chain, known: !shown, note: pkg ? (shown ? 'not known: ' + shown : '') : pkgPath + ' not read, so its install scripts are not known' });
      if (odd) notKnown(acc, text, odd);
      if (!pkg || !pkg.scripts || rest.some(function (x) { return x.v === '--ignore-scripts'; })) return;
      NPM_LIFECYCLE.forEach(function (s) {
        if (typeof pkg.scripts[s] !== 'string') return;
        runScript(pkg.scripts[s], dir, { ctx: ctx, acc: acc, chain: env.here.concat(['[' + pkgPath + ' "' + s + '"]']), depth: env.depth + 1, pkg: true, scope: env.scope, nodeMajor: env.nodeMajor,
          label: 'an install script, run by ' + text, why: issues.concat(['run by npm as an install script ("' + s + '"), which this tool does not count as a launch']) });
      });
      return;
    }

    if (sub === 'test' || NPM_TEST.indexOf(sub) >= 0) name = 'test';
    else {
      for (i = 0; i < rest.length; i++) { if (rest[i].v.charAt(0) !== '-') { name = rest[i].v; rest = rest.slice(0, i).concat(rest.slice(i + 1)); break; } }
      if (!name) return unfollowed(words, cwd, env); // `npm run` alone lists the scripts
    }
    // what follows the script name goes to npm or to the script itself
    rest.forEach(function (x) { if (NPM_QUIET.indexOf(x.v) < 0) issues.push('"' + x.v + '" on an npm ' + sub + ' command, which this tool does not know to be harmless'); });
    if (!pkg || !pkg.scripts) return nu(pkgPath + ' could not be read');
    if (typeof pkg.scripts[name] !== 'string') return nu('no "' + name + '" script in ' + pkgPath);
    // R8: the "build" script of mcp/package.json is the MCP build only if it holds the one
    // command this tool knows to write mcp/dist (see `isRecipe`). The build event is left where
    // that command stands, so that what the script, or its postbuild, does after it still counts.
    var recipe = name === 'build' && dir === MCP_DIR;
    ['pre' + name, name, 'post' + name].forEach(function (s) {
      if (typeof pkg.scripts[s] !== 'string') return;
      // A "build" script in which that command is not written at all is said to be no build before
      // its own commands are read, so that this is the reason a reader sees first. (Written but run
      // from another directory, the command is a tsc this tool does not know, which says as much.)
      var mine = recipe && s === name;
      if (mine && !analyse(pkg.scripts[s], true).lines.some(function (cmds) { return cmds.some(function (c) { return c.words.length > 0 && isRecipe(c.words); }); })) {
        acc.events.push({ type: 'unbuild', text: pkg.scripts[s],
          why: 'is the "build" script of ' + pkgPath + ', and holds no `tsc -p .`, the one command this tool takes to write ' + MCP_DIR + '/dist' });
      }
      runScript(pkg.scripts[s], dir, { ctx: ctx, acc: acc, chain: env.here.concat(['[' + pkgPath + ' "' + s + '"]']), depth: env.depth + 1, pkg: true, scope: env.scope, nodeMajor: env.nodeMajor,
        label: env.label, why: issues, recipe: mine });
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
  // R2. push and pull_request are the events that put a commit through this workflow.
  function triggerState(on) {
    if (!on) return { state: 'unknown', events: [], gating: [], text: 'no on: key was read', note: '' };
    var gating = on.events.filter(function (e) { return e.name === 'push' || e.name === 'pull_request'; });
    var text = on.events.map(function (e) {
      return e.name + (e.filters.length ? ' (' + e.filters.map(function (f) { return f.key + ': ' + f.raw; }).join('; ') + ')' : '') + (e.unread ? ' (filters not read)' : '');
    }).join(', ') || 'none';
    var open = gating.filter(function (e) { return !e.unread && e.filters.every(function (f) { return f.key === 'branches'; }); });
    var state = !gating.length ? 'not-triggered' : open.length ? 'triggered' : 'conditional', note;
    if (state === 'not-triggered') note = 'neither push nor pull_request is among them, so nothing here gates a push';
    else if (state === 'conditional') note = 'push and pull_request start it only under a filter this tool does not evaluate';
    else note = open.map(function (e) { return e.name; }).join(' and ') + (open.length > 1 ? ' start' : ' starts') + ' it' +
      (open.some(function (e) { return e.filters.length; }) ? '; a branches: filter is taken as written, since this tool cannot know which branches exist' : '');
    return { state: state, events: on.events, gating: gating.map(function (e) { return e.name; }), text: text, note: note };
  }

  // R3. The shell a step's script runs in, and whether this tool follows it.
  function shellOf(step, job, wf) {
    var s = step.shell != null ? step.shell : job.defaults.shell != null ? job.defaults.shell : wf.defaults.shell;
    if (s != null) return { name: s, followed: s === 'bash' || s === 'sh', why: 'shell: ' + s + ' (only bash and sh are followed)' };
    var ro = job.runsOn;
    if (!ro) return { name: null, followed: false, why: 'the job has no runs-on, so its default shell is not known' };
    if (/\$\{\{/.test(ro.text)) return { name: null, followed: false, why: 'runs-on is an expression (' + ro.text + '), so the default shell is not known' };
    if (/windows/i.test(ro.text)) return { name: 'pwsh', followed: false, why: 'runs-on ' + ro.text + ': the default shell there is pwsh, which this tool does not follow' };
    if (ro.labels && ro.labels.length && ro.labels.every(function (l) { return /^(ubuntu|macos)-[A-Za-z0-9.-]+$/.test(l); })) return { name: 'bash', followed: true, why: '' };
    return { name: null, followed: false, why: 'runs-on ' + ro.text + ' is not a GitHub-hosted Linux or macOS label, so the default shell is not known' };
  }
  // R6. 'no', 'yes', or 'unknown' for anything that is not the unquoted word true or false. The
  // three spellings of each are the ones GitHub's workflow reader takes for a boolean (read in
  // actions/runner, YamlObjectReader.cs: true, True, TRUE and false, False, FALSE).
  function continues(v) {
    if (v == null) return 'no';
    if (!v.quoted && /^(false|False|FALSE)$/.test(v.value)) return 'no';
    if (!v.quoted && /^(true|True|TRUE)$/.test(v.value)) return 'yes';
    return 'unknown';
  }

  // One launch of one file is as good as the worst thing known about it.
  function classify(issues) {
    var has = {};
    issues.forEach(function (i) { has[i.kind] = true; });
    if (has.unclear) return 'unclear';
    if (has.conditional) return 'conditional';
    if (has['not-triggered']) return 'not-triggered';
    if (has['cannot-fail']) return 'cannot-fail';
    if (has['before-build']) return 'before-build';
    return 'gated';
  }
  // R9, with one change made on purpose: an unclear or conditional launch ranks above the
  // definite "does not gate" kinds. A file with one launch that cannot fail and another under an
  // `if:` might be gated by the second, so its state is unclear, not CANNOT_FAIL.
  var RANK = { gated: 5, unclear: 4, conditional: 4, 'cannot-fail': 3, 'before-build': 2, 'not-triggered': 1, none: 0 };

  // The Node a step runs on, as far as the workflow says. Every launch here goes through node, and
  // how node reads `--test`, the options in NODE_FLAGS and NODE_VALUE_FLAGS, a glob and a
  // directory was measured on 22.23.5 and 24.23.0 only. Measured on 20.20.2 for contrast:
  // --experimental-strip-types is a bad option (exit 9), a quoted glob is taken as a file name
  // ("Could not find", exit 1), a directory is searched. So a launch is followed only where an
  // actions/setup-node step earlier in the job pins the bare major version 22 or 24. The tool
  // takes that to select a current release of the line (an assumption about the runner's tool
  // cache); an exact release, a range, an alias, a file or an expression is not worked out.
  function nodePin(step) {
    var spec = step.with['node-version'], m = /^v?([1-9][0-9]*)(\.[xX*]){0,2}$/.exec(spec == null ? '' : spec), sc = continues(step.continueOnError);
    function no(why) { return { major: null, why: 'the Node version is not known: the actions/setup-node step before it ' + why }; }
    if (step.if != null) return no('has if: ' + step.if);
    if (sc !== 'no') return no('has continue-on-error: ' + step.continueOnError.value);
    if (step.withKeys === null) return no('has a with: this tool could not read');
    if (spec == null) return no('names no node-version' + (step.withKeys.indexOf('node-version-file') >= 0 ? ' (it reads one from a file, which this tool does not open)' : ''));
    if (!m) return no('has node-version: ' + spec + ', which is not a bare major version such as 22 or 24.x');
    if (NODE_LINES.indexOf(Number(m[1])) < 0) return { major: Number(m[1]), why: 'the job pins Node ' + m[1] + '; this tool reads `node --test` as Node 22 and 24 were measured to run it, ' +
      (Number(m[1]) < NODE_LINES[0] ? 'and older Node differs' : 'and was not measured on that line') };
    return { major: Number(m[1]), why: null };
  }

  // input: { workflowText, workflowPath, files[], readFile(path), statusText?, mcpClientText?,
  //          harnessMentions?[] files whose text names the harness,
  //          nestedLaunches?[] files whose text holds a quoted --test (NESTED_LAUNCH),
  //          npmConfigFiles?[] the .npmrc files of the tree,
  //          blobOf?(path) the git blob id of a file readFile cannot return,
  //          otherWorkflows?[] workflow files beside this one, isDir?(path) }
  // It does not throw: if reading fails part way, the failure is the one thing not understood.
  function census(input) {
    try { return censusOf(input); } catch (e) { return unread(input, 'the model stopped while reading: ' + (e && e.message ? e.message : String(e))); }
  }
  function unread(input, why) {
    function none() { return { files: [], total: 0, reached: 0, gated: 0, state: 'UNDECIDED', reason: 'not-understood' }; }
    return {
      triggers: { state: 'unknown', events: [], gating: [], text: 'not read', note: 'the workflow was not read to the end' },
      jobs: [], harness: none(), mcp: none(), runner: null, harnessNeedsMcpBuild: null, statusClaims: [], trusted: { commands: [], actions: [] },
      harnessMentions: null, nestedLaunches: null, npmConfigFiles: null, otherWorkflows: [], readByHand: [], readAt: READ_AT, runKeys: null, failed: true,
      notUnderstood: [{ where: ((input && input.workflowPath) || 'workflow') + ':1', text: '', why: visible(why) }],
    };
  }
  function censusOf(input) {
    var wf = parseWorkflow(input.workflowText), wfPath = input.workflowPath || 'workflow';
    var files = input.files.map(normalize);
    var mentions = Array.isArray(input.harnessMentions) ? input.harnessMentions.map(normalize) : null;
    var nested = Array.isArray(input.nestedLaunches) ? input.nestedLaunches.map(normalize) : null;
    var npmrc = Array.isArray(input.npmConfigFiles) ? input.npmConfigFiles.map(normalize) : null;
    var readFile = input.readFile || function () { return null; };
    var known = files.concat(mentions || []), pins = Object.create(null);
    var ctx = {
      files: files, readFile: readFile,
      // Is the file at `p` the one read by hand? By the git blob id of its text when it can be
      // read, else by the id the caller gives for it (the snapshot knows some files only so).
      pinned: function (p) {
        if (pins[p]) return pins[p];
        var want = readByHand(p), t = readFile(p), given = typeof input.blobOf === 'function' ? input.blobOf(p) : null;
        var id = typeof t === 'string' ? blobId(t) : typeof given === 'string' ? given : null;
        pins[p] = { path: p, blob: want.blob, found: id, ok: id === want.blob, says: want.says,
          why: id === want.blob ? '' : id === null ? p + ' could not be read, so it was not compared with the file read by hand at ' + READ_AT :
            p + ' is not the file read by hand at ' + READ_AT + ' (its blob id begins ' + id.slice(0, 7) + ', not ' + want.blob.slice(0, 7) + ')' };
        return pins[p];
      },
      // What stands in the way of saying that a launch reaching `dirs` runs no harness file: a
      // file there that names the harness, and a file the launch itself runs (`ran`) that starts
      // a test run of its own, unless that file is one read by hand. Only files that can be run
      // or imported count, and the harness's own never do. null when either list was not given.
      suspects: function (dirs, ran) {
        var open = dirs.filter(function (d) { return !inside(HARNESS_ROOT, d); });
        if (!open.length) return [];
        if (!mentions || !nested) return null;
        function reached(f) { return CODE_FILE.test(f) && !inside(HARNESS_ROOT, f) && open.some(function (d) { return d === '.' || inside(d, f); }); }
        var out = mentions.filter(reached).map(function (f) { return f + ' names ' + HARNESS_WORD; });
        nested.filter(function (f) { return reached(f) && ran(f); }).forEach(function (f) {
          var pin = readByHand(f) ? ctx.pinned(f) : null;
          if (!pin) out.push(f + ' starts a test run of its own (its text holds a quoted --test)');
          else if (!pin.ok) out.push(f + ' starts a test run of its own, and ' + pin.why);
        });
        return out;
      },
      // An .npmrc in the directory npm runs in, or above it, can change what npm runs and how
      // (node-options, script-shell, ignore-scripts). This tool reads none: a reason, or ''.
      npmConfig: function (dir) {
        if (!npmrc) return 'whether an .npmrc is tracked was not given, and one can change what npm runs';
        var hit = npmrc.filter(function (f) { var d = f.split('/').slice(0, -1).join('/') || '.'; return d === '.' || inside(d, dir); })[0];
        return hit ? 'an npm configuration file (' + hit + ') that this tool does not read, and that can change what npm runs' : '';
      },
      // what is known of a file a command runs: its text when it can be read, else only whether
      // it is on the list of files that name the harness, or on the list of those that hold a quoted --test
      look: function (p) {
        var t = readFile(p);
        if (typeof t === 'string') return { read: true, harness: t.indexOf(HARNESS_WORD) >= 0, launch: TEST_FLAG.test(t), build: t.indexOf(MCP_DIR + '/dist') >= 0 };
        return { read: false, harness: !!mentions && mentions.indexOf(p) >= 0, launch: !!nested && nested.indexOf(p) >= 0, build: false };
      },
      isDir: input.isDir || function (d) { return d === '.' || known.some(function (f) { return f.indexOf(d + '/') === 0; }); },
      dirs: [],
    };
    // every directory that holds a file this run knows of
    known.forEach(function (f) {
      var parts = f.split('/'), k;
      for (k = 1; k < parts.length; k++) { var d = parts.slice(0, k).join('/'); if (ctx.dirs.indexOf(d) < 0) ctx.dirs.push(d); }
    });
    var harness = files.filter(function (f) { return f.indexOf(HARNESS_DIR + '/') === 0 && /\.test\.mjs$/.test(f); }).sort();
    var mcp = files.filter(function (f) { return f.indexOf(MCP_TEST_DIR + '/') === 0 && /\.test\.ts$/.test(f); }).sort();
    var needsBuild = typeof input.mcpClientText === 'string' ? input.mcpClientText.indexOf(BUILD_NEEDED_TEXT) >= 0 : null;
    var notUnderstood = wf.notUnderstood.map(function (n) { return { where: wfPath + ':' + n.line, text: n.text, why: n.why }; });
    var trig = triggerState(wf.on), reach = Object.create(null), runner = null, trusted = [], actions = [], byId = Object.create(null), jobsOut = [], ends = Object.create(null);
    var others = Array.isArray(input.otherWorkflows) ? input.otherWorkflows.slice() : [];
    wf.jobs.forEach(function (j) { byId[j.id] = j; });

    // R7: the jobs a job waits for, transitively
    function upstream(job, quiet) {
      var seen = [], out = [], queue = job.needs.slice(), id;
      function no(why) { if (!quiet) notUnderstood.push({ where: wfPath + ':' + job.line, job: job.id, text: 'needs: ' + id, why: why }); }
      while (queue.length) {
        id = queue.shift();
        if (seen.indexOf(id) >= 0) continue;
        seen.push(id);
        if (!byId[id]) { no('needs: names a job that is not in this workflow'); continue; }
        if (id === job.id) { no('needs: leads back to the job itself'); continue; }
        out.push(byId[id]);
        byId[id].needs.forEach(function (n) { queue.push(n); });
      }
      return out;
    }
    function badEnv(names) { return names.filter(envMatters); }
    function oddTimeout(v) { return v != null && !/^[1-9][0-9]*(\.[0-9]+)?$/.test(v); }

    wf.jobs.forEach(function (job) {
      // what is true of every launch in this job
      var base = [], built = false, dirty = null, envFile = null, touched = null, stopped = null;
      if (trig.state === 'not-triggered') base.push({ kind: 'not-triggered', text: 'the workflow is not started by push or pull_request' });
      else if (trig.state !== 'triggered') base.push({ kind: 'conditional', text: 'the workflow starts only under a filter: ' + trig.text });
      if (job.if != null) base.push({ kind: 'conditional', text: 'job if: ' + job.if });
      upstream(job).forEach(function (u) { if (u.if != null) base.push({ kind: 'conditional', text: 'needs job ' + u.id + ', which has if: ' + u.if }); });
      var jc = continues(job.continueOnError);
      if (jc === 'yes') base.push({ kind: 'cannot-fail', text: 'continue-on-error: true on the job' });
      else if (jc === 'unknown') base.push({ kind: 'unclear', text: 'continue-on-error: ' + job.continueOnError.value + ' on the job' });
      badEnv(wf.env).forEach(function (n) { base.push({ kind: 'unclear', text: 'the workflow env sets ' + n }); });
      badEnv(job.env).forEach(function (n) { base.push({ kind: 'unclear', text: 'the job env sets ' + n }); });
      if (oddTimeout(job.timeoutMinutes)) base.push({ kind: 'unclear', text: 'timeout-minutes: ' + job.timeoutMinutes + ' on the job' });
      if (job.strategyText != null && (/\$\{\{/.test(job.strategyText) || job.hasExclude)) base.push({ kind: 'unclear', text: 'a strategy whose matrix is computed or has exclusions' });
      if (job.environment != null) base.push({ kind: 'conditional', text: 'the job waits on environment ' + job.environment + ', whose protection rules this tool cannot see' });
      var node = { major: null, why: 'the Node version is not known: no actions/setup-node step before it in the job, so it is whatever the runner image has' };
      // R8: `built` after a clean MCP build; `dirty` says why a build may be there, or may be gone, without this tool knowing
      // the reason kept is that of the last build that was not clean, or else the first thing to happen since a clean one
      function unbuild(why, aBuild) { if (built || !dirty || aBuild) dirty = why; built = false; }
      // Measured: `node --test` on a pattern that matches no file exits 0. So a launch counts only
      // after a plain actions/checkout in the same job has put the files there.
      var checkout = 'no actions/checkout step before it in the job, so the files may not be there';
      var jobOut = { id: job.id, name: job.name, if: job.if, line: job.line, needs: job.needs, continueOnError: job.continueOnError ? job.continueOnError.value : null,
        runsOn: job.runsOn ? job.runsOn.text : null, runs: [] };
      jobsOut.push(jobOut);

      job.steps.forEach(function (step) {
        if (step.uses != null) {
          var read = /^actions\/(checkout|setup-node)@/.test(step.uses);
          actions.push({ uses: step.uses, job: job.id, line: step.line, read: read });
          if (/^actions\/checkout@/.test(step.uses)) {
            var odd = step.withKeys === null ? ['with: not read'] : step.withKeys.filter(function (k) { return CHECKOUT_PLAIN.indexOf(k) < 0; });
            checkout = step.if != null ? 'the checkout before it has if: ' + step.if :
              odd.length ? 'the checkout before it is not the whole tree at the workspace root (' + odd.join(', ') + ')' : null;
            // its README gives `clean` a default of true: git clean -ffdx, which removes an untracked mcp/dist
            if (built) unbuild('actions/checkout runs again after it (:' + step.line + '), and by default that cleans the workspace');
          } else if (/^actions\/setup-node@/.test(step.uses)) node = nodePin(step);
          else {
            // Any other action is code this tool does not read. It may bring a build (an artifact
            // or cache restored without mcp/dist being spelled out), change one or remove one,
            // and it may move the files a launch needs: what follows it in the job is unclear.
            unbuild('a remote action (:' + step.line + ' ' + step.uses + ') ' + (step.withText.indexOf(MCP_DIR + '/dist') >= 0 ?
              'is handed ' + MCP_DIR + '/dist, and what it leaves there is not known' : 'runs before it, and this tool does not read what it brings, changes or removes'));
            touched = touched || 'a remote action earlier in this job (:' + step.line + ' ' + step.uses + ') is not one this tool reads: it may move or remove files the launch needs';
          }
        }
        if (step.run == null) return;
        var here = wfPath + ':' + step.runLine, mine = [], local = [];
        // `local` is what would make a build in this step not guaranteed (R8); `mine` adds the job's share
        var sh = shellOf(step, job, wf);
        if (!sh.followed) local.push({ kind: 'unclear', text: sh.why });
        if (step.if != null) local.push({ kind: 'conditional', text: 'step if: ' + step.if });
        var sc = continues(step.continueOnError);
        if (sc === 'yes') local.push({ kind: 'cannot-fail', text: 'continue-on-error: true on the step' });
        else if (sc === 'unknown') local.push({ kind: 'unclear', text: 'continue-on-error: ' + step.continueOnError.value + ' on the step' });
        badEnv(step.env).forEach(function (n) { local.push({ kind: 'unclear', text: 'the step env sets ' + n }); });
        if (oddTimeout(step.timeoutMinutes)) local.push({ kind: 'unclear', text: 'timeout-minutes: ' + step.timeoutMinutes + ' on the step' });
        if (envFile) local.push({ kind: 'unclear', text: envFile });
        mine = base.concat(local);
        if (checkout) mine.push({ kind: 'unclear', text: checkout });
        if (node.why) mine.push({ kind: 'unclear', text: node.why });

        // R1b: step value, else job default, else workflow default, else the repository root.
        // A directory that is not there fails the step, so each one on the way must be known.
        var wdRaw = step.workingDirectory != null ? step.workingDirectory : job.defaults.workingDirectory != null ? job.defaults.workingDirectory : wf.defaults.workingDirectory;
        var wdTo = wdRaw == null ? '.' : /\$/.test(wdRaw) || /^[\/~]/.test(wdRaw) || wdRaw === '' ? null : walk(ctx, '.', wdRaw);
        var wdKnown = wdTo !== null, wd = wdKnown ? wdTo : '.';
        var scope = (wf.envText + ' ' + job.envText + ' ' + step.envText).indexOf(HARNESS_WORD) >= 0 ? 'an env value in scope names the harness' : null;
        var acc = { events: [], notUnderstood: [], trusted: [], definiteNothing: false };
        var a = runScript(step.run, wd, { ctx: ctx, acc: acc, chain: [], depth: 0, pkg: false, why: [], scope: scope, cwdKnown: wdKnown, nodeMajor: node.major });
        var stepClean = a.plain && !local.length;
        var marks = local.map(function (x) { return x.text; }).concat(a.odd.map(function (o) { return 'not plain: ' + o; }));
        if (wdRaw != null) marks.unshift('in ' + wdRaw);
        jobOut.runs.push({ name: step.name, line: step.runLine, run: step.run, plain: a.plain, shell: sh.name, workingDirectory: wd, nodeMajor: node.major, marks: marks });

        acc.events.forEach(function (ev) {
          if (ev.type === 'touch') { touched = touched || 'an earlier command in this job (:' + step.runLine + ' ' + ev.text + ') may move or remove files the launch needs'; return; }
          if (ev.type === 'stop') { stopped = stopped || { line: step.runLine, text: ev.text }; return; }
          if (ev.type === 'unbuild') { unbuild('a command this tool does not follow (:' + step.runLine + ' ' + ev.text + ') ' + ev.why + ', and may have made, changed or removed a build'); return; }
          if (ev.type === 'build') {
            // R8: a build counts from a clean step, reached through npm commands and package scripts that are clean too
            if (!ev.issues.length && stepClean) built = true;
            else unbuild(!a.plain ? 'its script is not plain (' + a.odd[0] + ')' : local.length ? local[0].text :
              'the npm command that runs it is not one this tool fully follows (' + ev.issues[0] + ')', true);
            return;
          }
          if (ev.runnerRoots) runner = { roots: ev.runnerRoots, job: job.id, line: step.runLine,
            coversHarness: ev.runnerRoots.some(function (r) { return inside(r, HARNESS_DIR); }) };
          ev.files.forEach(function (f) {
            var issues = mine.concat(ev.issues.map(function (t) { return { kind: 'unclear', text: t }; }));
            if (touched) issues.push({ kind: 'unclear', text: touched });
            if (stopped) issues.push({ kind: 'unclear', text: 'an earlier command in this job (:' + stopped.line + ' ' + stopped.text + ') may end the job before this one runs' });
            var need = harness.indexOf(f) >= 0 ? needsBuild : (ev.compiled.indexOf(f) >= 0);
            if (need !== false && !built) {
              // R8: a build that is there but not guaranteed leaves the launch unclear, not "before the build"
              if (dirty) issues.push({ kind: 'unclear', text: 'the MCP build earlier in the job is not guaranteed: ' + dirty });
              else if (need === true) issues.push({ kind: 'before-build', text: 'no MCP build before it in its job' });
              else issues.push({ kind: 'unclear', text: 'whether the harness needs the MCP build was not checked, and no build runs before it' });
            }
            var cls = classify(issues);
            (reach[f] = reach[f] || []).push({
              job: job.id, step: step.name, line: step.runLine, how: ev.how, chain: ev.chain, state: cls,
              issues: issues, conditional: issues.some(function (x) { return x.kind === 'conditional'; }), mcpBuiltEarlierInJob: built,
            });
          });
        });

        // R4, the backstop. A script that names the harness, and nothing above accounted for it.
        // And a script that is not plain and carries a test-runner command without a launch of
        // harness files: what such a command reaches depends on shell state this tool did not
        // follow (measured: after `shopt -s nullglob`, `node --test wrong/path/*.mjs` loses its
        // argument and Node falls back to discovering every test file under the directory).
        var said = [];
        a.lines.forEach(function (cmds) { cmds.forEach(function (c) { said.push(c.text); }); });
        var text = said.join('\n'), first = said[0] || step.run.split('\n')[0];
        var hit = acc.events.some(function (ev) { return ev.type === 'launch' && ev.files.some(isHarnessFile); });
        if (!hit && !acc.notUnderstood.length) {
          if (!a.plain && (text.indexOf(HARNESS_WORD) >= 0 || runnerSignature(text))) {
            acc.notUnderstood.push({ text: first, why: 'a script that is not plain (' + a.odd.join(', ') + ') ' +
              (text.indexOf(HARNESS_WORD) >= 0 ? 'names the harness' : 'carries a test-runner command') + ', and no launch of harness files could be resolved in it' });
          } else if (a.plain && text.indexOf(HARNESS_WORD) >= 0 && !acc.definiteNothing) {
            acc.notUnderstood.push({ text: first, why: 'the script names the harness and no launch of harness files could be resolved in it' });
          }
        }
        acc.notUnderstood.forEach(function (n) {
          // in a script that is not plain, say so: the construct is often the reason the command could not be followed
          var why = a.plain || /not plain/.test(n.why) ? n.why : n.why + ' (the script is not plain: ' + a.odd.join(', ') + ')';
          notUnderstood.push({ where: here, job: job.id, step: step.name, text: n.text, why: why });
        });
        acc.trusted.forEach(function (t) { trusted.push({ text: t.text, via: t.chain, note: t.note, known: t.known !== false, job: job.id, line: step.runLine }); });
        // a later step sees whatever this one appends to these files
        if (/GITHUB_(ENV|PATH)/.test(step.run)) envFile = 'an earlier step (:' + step.runLine + ') writes $GITHUB_ENV or $GITHUB_PATH, which can change what later commands mean';
      });
      if (stopped) ends[job.id] = stopped;
    });
    // R7 has a second half that needs every job read first: a job this one waits for may end early
    wf.jobs.forEach(function (job) {
      upstream(job, true).forEach(function (u) {
        if (!ends[u.id]) return;
        Object.keys(reach).forEach(function (f) {
          reach[f].forEach(function (b) {
            if (b.job !== job.id) return;
            b.issues = b.issues.concat([{ kind: 'unclear', text: 'needs job ' + u.id + ', where a command (:' + ends[u.id].line + ' ' + ends[u.id].text + ') may end that job' }]);
            b.state = classify(b.issues);
          });
        });
      });
    });

    function suite(list) {
      var count = { gated: 0, unclear: 0, 'cannot-fail': 0, 'before-build': 0, 'not-triggered': 0, none: 0 };
      var rows = list.map(function (f) {
        var by = (reach[f] || []).slice().sort(function (x, y) { return RANK[y.state] - RANK[x.state]; });
        var st = by.length ? (by[0].state === 'conditional' ? 'unclear' : by[0].state) : 'none';
        count[st]++;
        return { file: f, state: st, by: by };
      });
      var state, reached = list.length - count.none;
      // R0 first; then R9 in its order
      if (notUnderstood.length) state = 'UNDECIDED';
      else if (!list.length) state = 'NO_FILES';
      else if (count.gated === list.length) state = 'CLOSED';
      else if (count.unclear) state = 'UNDECIDED';
      // a workflow file this run did not read could gate what this one does not
      else if (others.length) state = 'UNDECIDED';
      else if (trig.state === 'not-triggered') state = 'NOT_TRIGGERED';
      else if (reached === 0) state = 'OPEN';
      else if (count.none) state = 'PARTIAL';
      else if (count['before-build']) state = 'RUN_BEFORE_BUILD';
      else state = 'CANNOT_FAIL';
      return { files: rows, total: list.length, reached: reached, gated: count.gated, state: state,
        reason: state !== 'UNDECIDED' ? null : notUnderstood.length ? 'not-understood' : count.unclear ? 'unclear-launch' : 'other-workflows' };
    }
    var h = suite(harness), m = suite(mcp);

    function half(s, done, open) {
      if (s === 'CLOSED') return done;
      if (s === 'OPEN') return open;
      if (s === 'UNDECIDED' || s === 'NO_FILES') return 'undecided';
      if (s === 'NOT_TRIGGERED') return open + ' (the workflow is not started by push or pull_request)';
      return open + ' in effect (' + s + ': a step launches test files, but does not gate all of them)';
    }
    var claims = [];
    if (typeof input.statusText === 'string') {
      input.statusText.split(/\r?\n/).forEach(function (line, i) {
        if (/CI runs neither the MCP package tests nor the Slice 16 suite/.test(line)) {
          claims.push({ line: i + 1, claim: 'CI runs neither the MCP package tests nor the Slice 16 suite',
            mcpHalf: half(m.state, 'stale: a CI step runs the MCP package tests', 'holds'),
            harnessHalf: half(h.state, 'stale: a CI step runs the Slice 16 suite', 'holds') });
        }
        if (/MCP \+ Slice 16 suites into Actions/.test(line)) {
          claims.push({ line: i + 1, claim: 'to do: MCP + Slice 16 suites into Actions',
            mcpHalf: half(m.state, 'done: a CI step runs the MCP package tests', 'open'),
            harnessHalf: half(h.state, 'done: a CI step runs the Slice 16 suite', 'open') });
        }
      });
    }
    return {
      triggers: { state: trig.state, events: trig.events, gating: trig.gating, text: trig.text, note: trig.note },
      jobs: jobsOut, harness: h, mcp: m, runner: runner, harnessNeedsMcpBuild: needsBuild, statusClaims: claims,
      trusted: { commands: trusted, actions: actions }, otherWorkflows: others,
      // how long each list the caller gave is, or null for one it did not give
      harnessMentions: mentions ? mentions.length : null, nestedLaunches: nested ? nested.length : null, npmConfigFiles: npmrc ? npmrc.length : null,
      // every file read by hand, compared with the one this run met, whether or not the workflow reached it
      readByHand: READ_BY_HAND.map(function (x) { var pin = ctx.pinned(x.path); return { path: x.path, blob: x.blob, found: pin.found, same: pin.ok, says: x.says }; }),
      readAt: READ_AT, runKeys: wf.runKeys, notUnderstood: notUnderstood,
    };
  }

  // exit status for a command line: 0 CLOSED; 1 a definite "not gated" (OPEN, PARTIAL,
  // RUN_BEFORE_BUILD, CANNOT_FAIL, NOT_TRIGGERED); 2 UNDECIDED or NO_FILES.
  function exitCode(result) {
    var s = result.harness.state;
    if (s === 'CLOSED') return 0;
    if (s === 'UNDECIDED' || s === 'NO_FILES') return 2;
    return 1;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  var MARK = { gated: 'ok', unclear: '??', conditional: '??', 'cannot-fail': 'no', 'before-build': 'no', 'not-triggered': 'no' };

  function report(result, meta) {
    var L = [], h = result.harness, m = result.mcp;
    L.push('Last Six: is the Slice 16 harness suite run by CI?');
    if (meta && meta.source) L.push('source   ' + meta.source);
    if (meta && meta.commit) L.push('commit   ' + meta.commit);
    L.push('');
    L.push('triggers ' + result.triggers.text);
    L.push('         ' + result.triggers.note);
    L.push('');
    L.push('workflow ' + (meta && meta.workflowPath ? meta.workflowPath : '') + ': ' + plural(result.jobs.length, 'job', 'jobs'));
    if (result.otherWorkflows.length) L.push('  other workflow files, not read: ' + result.otherWorkflows.join(', '));
    result.jobs.forEach(function (j) {
      L.push('  ' + j.id + (j.if != null ? '  [if: ' + j.if + ']' : '') + (j.continueOnError != null ? '  [continue-on-error: ' + j.continueOnError + ']' : '') +
        (j.needs.length ? '  [needs: ' + j.needs.join(', ') + ']' : ''));
      j.runs.forEach(function (r) {
        L.push('    :' + r.line + '  ' + r.run.split('\n').join(' ; ') + r.marks.map(function (x) { return '  [' + x + ']'; }).join(''));
      });
    });
    L.push('');
    function block(title, s) {
      L.push(title + ': ' + s.reached + ' of ' + s.total + ' test files launched by a CI step, ' + s.gated + ' in a step that gates the job  ->  ' + s.state);
      s.files.forEach(function (f) {
        if (!f.by.length) { L.push('  -  ' + f.file + '   no CI step'); return; }
        var b = f.by[0];
        L.push('  ' + MARK[b.state] + ' ' + f.file + '   job ' + b.job + ', :' + b.line + (f.by.length > 1 ? ' (+' + (f.by.length - 1) + ' more)' : '') +
          b.issues.map(function (x) { return '   ' + x.kind + ': ' + x.text; }).join(''));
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
      L.push('full-tests runner (' + RUNNER_SCRIPT + ', job ' + result.runner.job + ', :' + result.runner.line + ') walks: ' + result.runner.roots.join(', ') +
        (result.runner.coversHarness ? '  -> includes the harness directory' : '  -> does not include ' + HARNESS_DIR));
    } else L.push('full-tests runner: no CI step runs ' + RUNNER_SCRIPT);
    if (result.statusClaims.length) {
      L.push('');
      L.push('what STATUS.md says');
      result.statusClaims.forEach(function (c) {
        L.push('  STATUS.md:' + c.line + '  "' + c.claim + '"');
        L.push('      MCP half: ' + c.mcpHalf);
        L.push('      Slice 16 half: ' + c.harnessHalf);
      });
    }
    L.push('');
    L.push('taken on trust: not followed, and treated as not launching the harness and as letting the job go on');
    var seen = Object.create(null), order = [];
    result.trusted.commands.forEach(function (t) {
      var label = (t.via.length > 1 ? t.via[t.via.length - 1] + ' ' : '') + t.text + (t.note ? '   (' + t.note + ')' : '');
      if (!seen[label]) { seen[label] = []; order.push(label); }
      if (seen[label].indexOf(':' + t.line) < 0) seen[label].push(':' + t.line);
    });
    order.forEach(function (label) { L.push('  ' + seen[label].join(' ') + '  ' + label); });
    if (!order.length) L.push('  no command');
    var acts = Object.create(null), names = [], unread = false;
    result.trusted.actions.forEach(function (a) { if (!acts[a.uses]) { acts[a.uses] = { n: 0, read: a.read }; names.push(a.uses); } acts[a.uses].n++; if (!a.read) unread = true; });
    L.push('  remote actions: ' + (names.length ? names.map(function (n) { return n + ' (' + plural(acts[n].n, 'step', 'steps') + (acts[n].read ? '' : ', not known') + ')'; }).join(', ') : 'none'));
    if (unread || result.trusted.commands.some(function (t) { return !t.known; })) {
      L.push('  "not known" is a command or action this tool cannot say leaves files alone: a launch after one, in the same job, is marked unclear');
    }
    L.push('  not read: the test files a launch runs, what a script that was read goes on to import, and what npm installs');
    if (result.readByHand.length) {
      L.push('');
      L.push('read by hand at ' + result.readAt + ', and relied on only while each is that same file (git blob id)');
      result.readByHand.forEach(function (x) {
        L.push('  ' + x.path + '  ' + x.blob.slice(0, 7) + '  ' + (x.same ? 'same' : x.found ? 'CHANGED (' + x.found.slice(0, 7) + ')' : 'NOT COMPARED (could not be read)') + '   ' + x.says);
      });
    }
    function given(n) { return n == null ? 'not given' : String(n); }
    L.push('');
    L.push('files that name ' + HARNESS_WORD + ': ' + given(result.harnessMentions) + '; files that hold a quoted --test: ' + given(result.nestedLaunches) + '; .npmrc files: ' + given(result.npmConfigFiles));
    L.push('  one of the first run as a program, or where a launch reaches it; one of the second run by a launch and not read by hand; an .npmrc where npm runs: each would be listed above');
    if (result.notUnderstood.length) {
      L.push('');
      L.push('not understood (' + result.notUnderstood.length + '); no verdict is given while this list is not empty');
      result.notUnderstood.forEach(function (n) { L.push('  ' + n.where + '  ' + n.text + '  (' + n.why + ')'); });
    }
    L.push('');
    L.push({
      OPEN: 'OPEN: no CI step runs the Slice 16 harness suite.',
      PARTIAL: 'PARTIAL: CI runs some of the harness test files, not all.',
      RUN_BEFORE_BUILD: 'RUN BEFORE BUILD: a CI step runs the suite, but not after an MCP build in the same job.',
      CANNOT_FAIL: 'CANNOT FAIL: a CI step runs the suite, but under continue-on-error, so a failing test does not fail the run.',
      NOT_TRIGGERED: 'NOT TRIGGERED: the workflow is not started by push or pull_request, so nothing in it gates a push.',
      CLOSED: 'CLOSED: a CI step runs every harness test file, after the MCP build it needs.',
      UNDECIDED: h.reason === 'not-understood' ?
        'UNDECIDED: ' + plural(result.notUnderstood.length, 'thing in the workflow or its scripts was', 'things in the workflow or its scripts were') + ' not understood (listed above); read by hand.' :
        h.reason === 'other-workflows' ? 'UNDECIDED: this workflow does not gate the suite, but another workflow file exists that this run did not read.' :
        'UNDECIDED: a CI step launches harness test files, but under something this tool does not evaluate (marked ?? above); read it by hand.',
      NO_FILES: 'NO FILES: no test files found under ' + HARNESS_DIR + '.',
    }[h.state]);
    // a run text or a quoted line can hold a character that would break a line of this report: shown as an escape
    return visible(L.join('\n')) + '\n';
  }

  return {
    HARNESS_DIR: HARNESS_DIR, MCP_TEST_DIR: MCP_TEST_DIR, BUILD_NEEDED_TEXT: BUILD_NEEDED_TEXT,
    normalize: normalize, join: join, matchGlob: matchGlob, globToRegExp: globToRegExp, defaultDiscovery: defaultDiscovery,
    HARNESS_WORD: HARNESS_WORD, NESTED_LAUNCH: NESTED_LAUNCH, READ_AT: READ_AT, READ_BY_HAND: READ_BY_HAND.map(function (x) { return { path: x.path, blob: x.blob, says: x.says }; }),
    readYaml: readYaml, parseWorkflow: parseWorkflow, runKeyLines: runKeyLines, runKeyCheck: runKeyCheck, analyse: analyse, splitCommands: splitCommands,
    tokenize: tokenize, runnerRoots: runnerRoots, blobId: blobId, census: census, exitCode: exitCode, report: report,
  };
});
