// jq-js — a jq clone in plain JavaScript, no dependencies.
// Implements the most common jq filters: paths, pipes, comma, //, comparisons,
// arithmetic, object/array construction, string interpolation, if/try/def/as,
// reduce/foreach, and a large builtin library (see README for the full list).
// Usage as a library:  import { runJq } from './src/jq.js'
//   runJq('.foo | map(. + 1)', { foo: [1, 2] })  // => [ [2, 3] ]
// Usage as a CLI:    node src/jq.js [-c] [-r] [-n] [-s] '<filter>' [file ...]
// Input is JSON (one value per line, or a single value); output is JSON.

export class JqError extends Error {
  constructor(message) { super(message); this.name = 'JqError'; }
}
class BreakSignal extends Error {
  constructor(label, value) { super('break'); this.label = label; this.value = value; }
}
class ReturnSignal extends Error { constructor(value) { super('return'); this.value = value; } }

export function isObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
export function clone(v) {
  if (v === null || typeof v !== 'object') return v;
  return JSON.parse(JSON.stringify(v));
}
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return a === b; // NaN never equal in jq
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}
// jq total order: null < false < true < numbers < strings < arrays < objects
export function jqCompare(a, b) {
  const rank = v => v === null ? 0 : v === false ? 1 : v === true ? 2
    : typeof v === 'number' ? 3 : typeof v === 'string' ? 4
    : Array.isArray(v) ? 5 : 6;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (a === null || typeof a === 'boolean') return 0;
  if (typeof a === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (Array.isArray(a)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = jqCompare(a[i], b[i]); if (c) return c;
    }
    return a.length - b.length;
  }
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
    if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
    const c = jqCompare(a[ka[i]], b[kb[i]]); if (c) return c;
  }
  return ka.length - kb.length;
}
export function isTruthy(v) { return v !== false && v !== null; }
export function jqType(v) {
  return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? 'number'
    : typeof v === 'string' ? 'string' : typeof v === 'boolean' ? 'boolean' : 'object';
}
function err(msg) { throw new JqError(msg); }
function typeErr(op, v) { err(`${op} (${jqType(v)})`); }

// ---------------------------------------------------------------- lexer
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'end', 'try', 'catch', 'def',
  'as', 'reduce', 'foreach', 'import', 'include', 'module', 'label', 'break', 'and', 'or',
  'not', 'null', 'true', 'false', '__loc__']);

function lex(src) {
  const toks = [];
  let i = 0;
  const push = (type, value, raw) => toks.push({ type, value, raw: raw ?? value });
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    // strings (and @format strings)
    if (c === '@' && /[a-z]/.test(src[i + 1] || '')) {
      const m = /^@[a-z0-9]+/.exec(src.slice(i));
      push('ident', m[0], m[0]); i += m[0].length; continue;
    }
    if (c === '"' || (c === '@' && src[i + 1] === '"')) {
      let fmt = null;
      if (c === '@') {
        const m = /^@[a-z]+/.exec(src.slice(i));
        fmt = m[0]; i += fmt.length;
      }
      i++; // opening quote
      let raw = '';
      while (i < src.length) {
        const ch = src[i];
        if (ch === '\\') { raw += src.slice(i, i + 2); i += 2; continue; }
        if (ch === '"') { i++; break; }
        raw += ch; i++;
      }
      push('string', raw, fmt ? fmt + '"' + raw + '"' : '"' + raw + '"');
      toks[toks.length - 1].fmt = fmt;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      push('number', Number(m[0]), m[0]); i += m[0].length; continue;
    }
    if (c === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*|^\$\$/.exec(src.slice(i));
      if (!m) err(`Invalid $ at ${i}`);
      push('var', m[0].slice(1), m[0]); i += m[0].length; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      push(KEYWORDS.has(m[0]) ? 'kw' : 'ident', m[0], m[0]); i += m[0].length; continue;
    }
    const three = src.slice(i, i + 3);
    if (three === '..=' || three === '//=') { push('op', three); i += 3; continue; }
    const two = src.slice(i, i + 2);
    if (['//', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '|=', '..'].includes(two)) {
      push(two === '..' ? 'dotdot' : 'op', two); i += 2; continue;
    }
    if ('|,.?;:()[]{}+-*/%<>=.'.includes(c)) { push(c === '.' ? 'dot' : 'op', c); i++; continue; }
    err(`Unexpected character ${JSON.stringify(c)} in filter`);
  }
  push('eof', null);
  return toks;
}

// Decode a jq string literal (raw inner text, escapes resolved, no interpolation).
function decodeString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    const n = raw[++i];
    if (n === 'n') out += '\n'; else if (n === 't') out += '\t'; else if (n === 'r') out += '\r';
    else if (n === 'b') out += '\b'; else if (n === 'f') out += '\f';
    else if (n === 'u') { out += String.fromCodePoint(parseInt(raw.slice(i + 1, i + 5), 16)); i += 4; }
    else out += n;
  }
  return out;
}
// Split a raw string into text / interpolation parts. \( ... \) with balanced parens,
// respecting nested strings.
function splitInterpolation(raw) {
  const parts = [];
  let buf = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '\\' && raw[i + 1] === '(') { buf += '\\('; i += 2; continue; }
    if (raw[i] === '(' && raw[i - 1] === '\\') { buf += '('; i++; continue; }
    if (raw[i] === '\\' && i + 1 < raw.length && raw[i + 1] === '(') { buf += '\\('; i += 2; continue; }
    if (raw[i] === '(' && i > 0 && raw[i - 1] === '\\') { buf += '('; i++; continue; }
    if (raw[i] === '\\' && raw[i + 1] === '(') { buf += '\\('; i += 2; continue; }
    if (raw[i] === '(' && raw[i - 1] !== '\\' && false) { /* unreachable */ }
    // jq interpolation is \( ... ) — a backslash followed by '('
    if (raw[i] === '\\' && raw[i + 1] === '(') { buf += '\\('; i += 2; continue; }
    if (raw[i] === '(' && raw[i - 1] === '\\') { buf += '('; i++; continue; }
    // Real interpolation marker in jq source is "\(" — handled above; plain '(' is text.
    buf += raw[i]; i++;
  }
  // The loop above keeps \( as text; do a second pass that actually extracts them.
  const out = [];
  let text = '';
  let j = 0;
  const s = raw;
  while (j < s.length) {
    if (s[j] === '\\' && s[j + 1] === '(') {
      if (text) { out.push({ kind: 'text', value: text }); text = ''; }
      let depth = 1, k = j + 2, inStr = false, esc = false;
      while (k < s.length && depth > 0) {
        const ch = s[k];
        if (esc) { esc = false; k++; continue; }
        if (ch === '\\') { esc = true; k++; continue; }
        if (ch === '"') { inStr = !inStr; k++; continue; }
        if (!inStr) {
          if (ch === '(') depth++;
          if (ch === ')') depth--;
        }
        k++;
      }
      if (depth !== 0) err('Unbalanced \\( in string');
      out.push({ kind: 'expr', value: s.slice(j + 2, k - 1) });
      j = k;
      continue;
    }
    text += s[j]; j++;
  }
  if (text || out.length === 0) out.push({ kind: 'text', value: text });
  return out.filter(p => p.kind === 'expr' || p.value !== '');
}

// ---------------------------------------------------------------- parser
// Node shapes: {t:'lit',v} {t:'id',n:'.'} {t:'path',parts} {t:'var',n} {t:'call',name,args}
// {t:'pipe',a,b} {t:'comma',a,b} {t:'alt',a,b} {t:'bin',op,a,b} {t:'un',op,a}
// {t:'arr',e} {t:'obj',pairs:[[kNode|str, vNode]]} {t:'str',parts,fmt}
// {t:'if',arms:[[c,t]],els} {t:'try',e,handler} {t:'def',name,params,body,rest}
// {t:'bind',pat,src,body} {t:'reduce',src,pat,init,upd,extract?}
// {t:'assign',op,path,expr} {t:'label',name,body} {t:'break',name} {t:'optional',e}

class Parser {
  constructor(toks) { this.toks = toks; this.i = 0; }
  peek(k = 0) { return this.toks[Math.min(this.i + k, this.toks.length - 1)]; }
  next() { return this.toks[this.i++]; }
  at(type, value) { const t = this.peek(); return t.type === type && (value === undefined || t.value === value); }
  eat(type, value) { if (this.at(type, value)) return this.next(); return null; }
  expect(type, value) {
    const t = this.next();
    if (t.type !== type || (value !== undefined && t.value !== value)) {
      err(`Expected ${value ?? type}, got ${t.raw ?? t.value}`);
    }
    return t;
  }
  parse() { const n = this.parsePipe(); this.expect('eof'); return n; }

  parsePipe() {
    let left = this.parseComma();
    // `expr as $x | body` and `expr as {...} | body`
    if (this.at('kw', 'as')) {
      this.next();
      const pat = this.parsePattern();
      this.expect('op', '|');
      const body = this.parsePipe();
      return { t: 'bind', pat, src: left, body };
    }
    while (this.eat('op', '|')) {
      const right = this.parseComma();
      left = { t: 'pipe', a: left, b: right };
    }
    return left;
  }
  parsePattern() {
    if (this.at('var')) return { kind: 'var', name: this.next().value };
    if (this.eat('op', '{')) {
      const fields = [];
      while (!this.at('op', '}')) {
        const name = this.at('var') ? this.next().value
          : this.at('ident') || this.at('kw') ? this.next().value
          : this.at('string') ? decodeString(this.next().value) : err('Bad pattern field');
        let sub = null;
        if (this.eat('op', ':')) sub = this.parsePattern();
        fields.push([name, sub]);
        if (!this.eat('op', ',')) break;
      }
      this.expect('op', '}');
      return { kind: 'obj', fields };
    }
    if (this.eat('op', '[')) {
      const items = [];
      while (!this.at('op', ']')) { items.push(this.parsePattern()); if (!this.eat('op', ',')) break; }
      this.expect('op', ']');
      return { kind: 'arr', items };
    }
    err('Expected a pattern after as');
  }
  parseComma() {
    let left = this.parseAlt();
    while (!this.noComma && this.eat('op', ',')) left = { t: 'comma', a: left, b: this.parseAlt() };
    return left;
  }
  parseAlt() {
    let left = this.parseOr();
    while (this.eat('op', '//')) left = { t: 'alt', a: left, b: this.parseOr() };
    return left;
  }
  parseOr() {
    let left = this.parseAnd();
    while (this.at('kw', 'or')) { this.next(); left = { t: 'bin', op: 'or', a: left, b: this.parseAnd() }; }
    return left;
  }
  parseAnd() {
    let left = this.parseCompare();
    while (this.at('kw', 'and')) { this.next(); left = { t: 'bin', op: 'and', a: left, b: this.parseCompare() }; }
    return left;
  }
  parseCompare() {
    let left = this.parseAdd();
    while (this.at('op') && ['==', '!=', '<', '<=', '>', '>='].includes(this.peek().value)) {
      const op = this.next().value;
      left = { t: 'bin', op, a: left, b: this.parseAdd() };
    }
    return left;
  }
  parseAdd() {
    let left = this.parseMul();
    while (this.at('op') && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value;
      left = { t: 'bin', op, a: left, b: this.parseMul() };
    }
    return left;
  }
  parseMul() {
    let left = this.parseUnary();
    while (this.at('op') && ['*', '/', '%'].includes(this.peek().value)) {
      const op = this.next().value;
      left = { t: 'bin', op, a: left, b: this.parseUnary() };
    }
    return left;
  }
  parseUnary() {
    if (this.eat('op', '-')) return { t: 'un', op: '-', a: this.parseUnary() };
    return this.parsePostfix();
  }
  parsePostfix() {
    let node = this.parsePrimary();
    for (;;) {
      if (this.eat('op', '?')) { node = { t: 'optional', e: node }; continue; }
      // assignment / update-assignment: path op expr
      if (this.at('op') && ['=', '+=', '-=', '*=', '/=', '%=', '|=', '//='].includes(this.peek().value)) {
        const op = this.next().value;
        const expr = this.parsePipe();
        node = { t: 'assign', op, path: node, expr };
        continue;
      }
      break;
    }
    return node;
  }
  parsePrimary() {
    const t = this.peek();
    if (t.type === 'number') { this.next(); return { t: 'lit', v: t.value }; }
    if (t.type === 'string') {
      this.next();
      const parts = splitInterpolation(t.value).map(p => p.kind === 'text'
        ? { kind: 'text', value: decodeString(p.value) }
        : { kind: 'expr', node: new Parser(lex(p.value)).parse() });
      return { t: 'str', parts, fmt: t.fmt || null };
    }
    if (t.type === 'kw' && (t.value === 'null' || t.value === 'true' || t.value === 'false')) {
      this.next(); return { t: 'lit', v: t.value === 'null' ? null : t.value === 'true' };
    }
    if (t.type === 'kw' && t.value === 'if') return this.parseIf();
    if (t.type === 'kw' && t.value === 'try') return this.parseTry();
    if (t.type === 'kw' && t.value === 'def') return this.parseDef();
    if (t.type === 'kw' && t.value === 'reduce') return this.parseReduce(false);
    if (t.type === 'kw' && t.value === 'foreach') return this.parseReduce(true);
    if (t.type === 'kw' && t.value === 'label') {
      this.next(); const name = this.expect('var').value;
      this.expect('op', '|');
      return { t: 'label', name, body: this.parsePipe() };
    }
    if (t.type === 'kw' && t.value === 'break') {
      this.next(); const name = this.expect('var').value;
      return { t: 'break', name };
    }
    if (t.type === 'var') { this.next(); return { t: 'var', n: t.value }; }
    if (t.type === 'dot' || t.type === 'dotdot') return this.parsePath();
    if (this.eat('op', '(')) { const saved = this.noComma; this.noComma = 0; const e = this.parsePipe(); this.noComma = saved; this.expect('op', ')'); return e; }
    if (this.eat('op', '[')) {
      if (this.eat('op', ']')) return { t: 'arr', e: null };
      const saved = this.noComma; this.noComma = 0; const e = this.parsePipe(); this.noComma = saved; this.expect('op', ']'); return { t: 'arr', e };
    }
    if (this.eat('op', '{')) return this.parseObject();
    if (t.type === 'ident' || (t.type === 'kw' && t.value === 'not')) {
      this.next();
      const name = t.value.startsWith('@') ? t.value.slice(1) : t.value;
      const args = [];
      if (this.eat('op', '(')) {
        if (!this.at('op', ')')) {
          for (;;) {
            // an argument is a filter; a `;` separates arguments
            args.push(this.parsePipe());
            if (!this.eat('op', ';')) break;
          }
        }
        this.expect('op', ')');
      }
      return { t: 'call', name, args };
    }
    err(`Unexpected token ${t.raw ?? t.value}`);
  }
  parsePath() {
    // current token is '.' (or '..')
    if (this.at('dotdot')) {
      this.next();
      return { t: 'recurse' };
    }
    this.expect('dot');
    const parts = [];
    // `.` alone
    if (!this.at('ident') && !this.at('string') && !this.at('op', '[') && !this.at('number')) {
      return { t: 'id' };
    }
    for (;;) {
      if (this.at('ident')) { parts.push({ kind: 'key', name: this.next().value }); }
      else if (this.at('string')) { parts.push({ kind: 'key', name: decodeString(this.next().value) }); }
      else if (this.at('number')) { parts.push({ kind: 'index', index: this.next().value }); }
      else if (this.eat('op', '[')) {
        if (this.eat('op', ']')) { parts.push({ kind: 'iter' }); }
        else {
          // slice [a:b] or index / string key
          const save = this.i;
          const first = this.tryParseSlicePart();
          if (this.eat('op', ':')) {
            const second = this.tryParseSlicePart();
            this.expect('op', ']');
            parts.push({ kind: 'slice', from: first, to: second });
          } else {
            this.i = save;
            const e = this.parsePipe();
            this.expect('op', ']');
            parts.push({ kind: 'expr', node: e });
          }
        }
      } else break;
      // `.foo[0]` / `.foo[]` — a bracket segment continues the path without a dot
      if (this.at('op', '[')) continue;
      // `.foo.bar` — a '.' followed by a field continues the path
      if (this.at('dot')) {
        // only continue if the next token after '.' starts a field
        const after = this.peek(1);
        if (after.type === 'ident' || after.type === 'kw' || after.type === 'string' || after.type === 'number' || (after.type === 'op' && after.value === '[')) {
          this.next(); continue;
        }
      }
      break;
    }
    return { t: 'path', parts };
  }
  tryParseSlicePart() {
    // a slice bound is an optional number / filter, or empty
    if (this.at('op', ':') || this.at('op', ']')) return null;
    return this.parsePipe();
  }
  parseObject() {
    const pairs = [];
    if (this.eat('op', '}')) return { t: 'obj', pairs };
    for (;;) {
      let keyNode = null, keyStr = null;
      if (this.at('ident') || this.at('kw')) {
        const name = this.next().value;
        if (this.eat('op', ':')) { keyStr = name; }
        else { pairs.push([{ kind: 'shorthand', name }, null]); }
      } else if (this.at('string')) {
        keyStr = decodeString(this.next().value);
        this.expect('op', ':');
      } else if (this.eat('op', '(')) {
        keyNode = this.parsePipe(); this.expect('op', ')'); this.expect('op', ':');
      } else if (this.at('var')) {
        keyStr = '$' + this.next().value;
        if (this.eat('op', ':')) { /* $var as key string */ }
        else { pairs.push([{ kind: 'varshorthand', name: keyStr.slice(1) }, null]); }
      } else err('Bad object key');
      if (keyStr !== null || keyNode) {
        this.noComma = (this.noComma || 0) + 1;
        const v = this.parsePipe();
        this.noComma--;
        pairs.push([keyNode ? { kind: 'expr', node: keyNode } : { kind: 'str', name: keyStr }, v]);
      }
      if (!this.eat('op', ',')) break;
    }
    this.expect('op', '}');
    return { t: 'obj', pairs };
  }
  parseIf() {
    this.expect('kw', 'if');
    const arms = [];
    const cond = this.parsePipe();
    this.expect('kw', 'then');
    arms.push([cond, this.parsePipe()]);
    while (this.at('kw', 'elif')) {
      this.next();
      const c = this.parsePipe(); this.expect('kw', 'then');
      arms.push([c, this.parsePipe()]);
    }
    let els = { t: 'id' };
    if (this.eat('kw', 'else')) els = this.parsePipe();
    this.expect('kw', 'end');
    return { t: 'if', arms, els };
  }
  parseTry() {
    this.expect('kw', 'try');
    const e = this.parsePostfix();
    let handler = null;
    if (this.eat('kw', 'catch')) handler = this.parsePostfix();
    return { t: 'try', e, handler };
  }
  parseDef() {
    this.expect('kw', 'def');
    const name = this.expect('ident').value;
    const params = [];
    if (this.eat('op', '(')) {
      if (!this.at('op', ')')) {
        for (;;) {
          if (this.at('var')) params.push({ kind: 'var', name: this.next().value });
          else params.push({ kind: 'filter', node: this.parsePipe() });
          if (!this.eat('op', ';')) break;
        }
      }
      this.expect('op', ')');
    }
    this.expect('op', ':');
    const body = this.parsePipe();
    this.expect('op', ';');
    const rest = this.parsePipe();
    return { t: 'def', name, params, body, rest };
  }
  parseReduce(isForeach) {
    this.next(); // reduce / foreach
    const src = this.parsePostfix();
    this.expect('kw', 'as');
    const pat = this.parsePattern();
    this.expect('op', '(');
    const init = this.parsePipe();
    this.expect('op', ';');
    const upd = this.parsePipe();
    let extract = null;
    if (this.eat('op', ';')) extract = this.parsePipe();
    this.expect('op', ')');
    return { t: isForeach ? 'foreach' : 'reduce', src, pat, init, upd, extract };
  }
}
export function parseFilter(src) { return new Parser(lex(src)).parse(); }

// ---------------------------------------------------------------- evaluator
export function makeEnv() { return { vars: new Map(), defs: new Map(), labels: new Map() }; }
function childEnv(env, vars) {
  const e = { vars: new Map(env.vars), defs: env.defs, labels: env.labels };
  if (vars) for (const [k, v] of vars) e.vars.set(k, v);
  return e;
}
function bindPattern(pat, value, env) {
  if (pat.kind === 'var') { env.vars.set(pat.name, clone(value)); return; }
  if (pat.kind === 'arr') {
    if (!Array.isArray(value)) err('Cannot destructure non-array');
    pat.items.forEach((p, i) => bindPattern(p, value[i] ?? null, env));
    return;
  }
  if (pat.kind === 'obj') {
    if (!isObject(value)) err('Cannot destructure non-object');
    for (const [name, sub] of pat.fields) {
      if (sub) bindPattern(sub, value[name] ?? null, env);
      else env.vars.set(name, clone(value[name] ?? null));
    }
  }
}
function getPathValue(input, parts, env) {
  let cur = [input];
  for (const part of parts) {
    const next = [];
    for (const v of cur) {
      if (part.kind === 'key') {
        if (isObject(v) && Object.prototype.hasOwnProperty.call(v, part.name)) next.push(v[part.name]);
        else if (isObject(v)) next.push(null);
        else if (v === null) next.push(null);
        else err(`Cannot index ${jqType(v)} with "${part.name}"`);
      } else if (part.kind === 'index') {
        if (Array.isArray(v)) next.push(v[part.index] ?? null);
        else if (v === null) next.push(null);
        else err(`Cannot index ${jqType(v)} with ${part.index}`);
      } else if (part.kind === 'iter') {
        if (Array.isArray(v)) next.push(...v);
        else if (isObject(v)) next.push(...Object.values(v));
        else if (v === null) { /* no output */ }
        else err(`Cannot iterate over ${jqType(v)}`);
      } else if (part.kind === 'slice') {
        next.push(sliceValue(v, part, env));
      } else if (part.kind === 'expr') {
        const keys = evalNode(part.node, v, env);
        for (const k of keys) {
          if (typeof k === 'string') {
            if (isObject(v) && Object.prototype.hasOwnProperty.call(v, k)) next.push(v[k]);
            else if (isObject(v) || v === null) next.push(null);
            else err(`Cannot index ${jqType(v)} with "${k}"`);
          } else if (typeof k === 'number') {
            if (Array.isArray(v)) next.push(v[k] ?? null);
            else if (v === null) next.push(null);
            else err(`Cannot index ${jqType(v)} with ${k}`);
          } else err('Object keys must be strings');
        }
      }
    }
    cur = next;
  }
  return cur;
}
function sliceValue(v, part, env) {
  const num = (n) => n === null ? null : (evalNode(n, v, env)[0] ?? null);
  const from = part.from ? num(part.from) : null;
  const to = part.to ? num(part.to) : null;
  if (Array.isArray(v)) {
    const len = v.length;
    const a = from === null ? 0 : from < 0 ? Math.max(0, len + from) : Math.min(from, len);
    const b = to === null ? len : to < 0 ? Math.max(0, len + to) : Math.min(to, len);
    return v.slice(a, Math.max(a, b));
  }
  if (typeof v === 'string') {
    const len = v.length;
    const a = from === null ? 0 : from < 0 ? Math.max(0, len + from) : Math.min(from, len);
    const b = to === null ? len : to < 0 ? Math.max(0, len + to) : Math.min(to, len);
    return v.slice(a, Math.max(a, b));
  }
  if (v === null) return null;
  err(`Cannot slice ${jqType(v)}`);
}
// Set a value at a path (used by assignment). Returns a new value.
function setPathValue(root, parts, env, updateFn) {
  if (parts.length === 0) return updateFn(clone(root));
  const [part, ...rest] = parts;
  const cur = clone(root ?? (part.kind === 'index' || part.kind === 'slice' ? [] : {}));
  const applyTo = (key, container) => {
    const old = container == null ? null : container[key];
    container[key] = setPathValue(old, rest, env, updateFn);
  };
  if (part.kind === 'key') {
    const obj = isObject(cur) ? cur : {};
    applyTo(part.name, obj);
    return obj;
  }
  if (part.kind === 'index') {
    const arr = Array.isArray(cur) ? cur : [];
    while (arr.length <= part.index) arr.push(null);
    applyTo(part.index, arr);
    return arr;
  }
  if (part.kind === 'iter') {
    if (Array.isArray(cur)) return cur.map(x => setPathValue(x, rest, env, updateFn));
    if (isObject(cur)) { const o = {}; for (const k of Object.keys(cur)) o[k] = setPathValue(cur[k], rest, env, updateFn); return o; }
    err(`Cannot iterate over ${jqType(cur)}`);
  }
  if (part.kind === 'expr') {
    const keys = evalNode(part.node, root, env);
    let out = clone(cur);
    for (const k of keys) {
      const tmp = { kind: typeof k === 'number' ? 'index' : 'key', name: k, index: k };
      out = setPathValue(out, [tmp, ...rest], env, updateFn);
    }
    return out;
  }
  if (part.kind === 'slice') err('Cannot assign to a slice');
  err('Bad path in assignment');
}

export function evalNode(node, input, env) {
  switch (node.t) {
    case 'lit': return [node.v];
    case 'id': return [clone(input)];
    case 'var': {
      if (!env.vars.has(node.n)) err(`$${node.n} is not defined`);
      return [clone(env.vars.get(node.n))];
    }
    case 'recurse': {
      const out = [];
      const walk = (v) => { out.push(clone(v)); if (Array.isArray(v)) v.forEach(walk); else if (isObject(v)) Object.values(v).forEach(walk); };
      walk(input);
      return out;
    }
    case 'path': return getPathValue(input, node.parts, env);
    case 'optional': {
      try { return evalNode(node.e, input, env); } catch (e) { if (e instanceof JqError) return []; throw e; }
    }
    case 'pipe': {
      const out = [];
      for (const v of evalNode(node.a, input, env)) out.push(...evalNode(node.b, v, env));
      return out;
    }
    case 'comma': return [...evalNode(node.a, input, env), ...evalNode(node.b, input, env)];
    case 'alt': {
      const a = evalNode(node.a, input, env).filter(isTruthy);
      return a.length ? a : evalNode(node.b, input, env);
    }
    case 'bin': return [evalBin(node, input, env)];
    case 'un': {
      const v = evalNode(node.a, input, env)[0];
      if (typeof v !== 'number') err(`Unary - on ${jqType(v)}`);
      return [-v];
    }
    case 'arr': {
      if (!node.e) return [[]];
      return [evalNode(node.e, input, env).map(clone)];
    }
    case 'obj': return [evalObject(node, input, env)];
    case 'str': return [evalString(node, input, env)];
    case 'if': {
      for (const [c, b] of node.arms) {
        const cv = evalNode(c, input, env)[0];
        if (isTruthy(cv)) return evalNode(b, input, env);
      }
      return evalNode(node.els, input, env);
    }
    case 'try': {
      try { return evalNode(node.e, input, env); }
      catch (e) {
        if (e instanceof BreakSignal || e instanceof ReturnSignal) throw e;
        if (node.handler) return evalNode(node.handler, e instanceof JqError ? e.message : String(e), env);
        return [];
      }
    }
    case 'def': {
      env.defs.set(node.name + '/' + node.params.length, { params: node.params, body: node.body });
      return evalNode(node.rest, input, env);
    }
    case 'bind': {
      const out = [];
      for (const v of evalNode(node.src, input, env)) {
        const e2 = childEnv(env);
        bindPattern(node.pat, v, e2);
        out.push(...evalNode(node.body, input, e2));
      }
      return out;
    }
    case 'reduce': case 'foreach': return evalReduce(node, input, env);
    case 'assign': return evalAssign(node, input, env);
    case 'label': {
      try { return evalNode(node.body, input, env); }
      catch (e) { if (e instanceof BreakSignal && e.label === node.name) return [e.value]; throw e; }
    }
    case 'break': throw new BreakSignal(node.name, clone(input));
    case 'call': return evalCall(node, input, env);
    default: err(`Unknown node ${node.t}`);
  }
}
function evalBin(node, input, env) {
  const { op } = node;
  if (op === 'and' || op === 'or') {
    const a = evalNode(node.a, input, env)[0];
    if (op === 'and') return isTruthy(a) ? evalNode(node.b, input, env)[0] : false;
    return isTruthy(a) ? true : evalNode(node.b, input, env)[0];
  }
  const a = evalNode(node.a, input, env)[0];
  const b = evalNode(node.b, input, env)[0];
  switch (op) {
    case '==': return deepEqual(a, b);
    case '!=': return !deepEqual(a, b);
    case '<': return jqCompare(a, b) < 0;
    case '<=': return jqCompare(a, b) <= 0;
    case '>': return jqCompare(a, b) > 0;
    case '>=': return jqCompare(a, b) >= 0;
    case '+': return jqAdd(a, b);
    case '-': return jqSub(a, b);
    case '*': return jqMul(a, b);
    case '/': return jqDiv(a, b);
    case '%': return jqMod(a, b);
    default: err(`Unknown operator ${op}`);
  }
}
function jqAdd(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  if (typeof a === 'string' && typeof b === 'string') return a + b;
  if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
  if (isObject(a) && isObject(b)) return { ...a, ...b };
  if (a === null) return b;
  if (b === null) return a;
  typeErr('Cannot add', a);
}
function jqSub(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (Array.isArray(a) && Array.isArray(b)) return a.filter(x => !b.some(y => deepEqual(x, y)));
  typeErr('Cannot subtract', a);
}
function jqMul(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a * b;
  if (typeof a === 'string' && typeof b === 'number') return a.repeat(Math.max(0, Math.floor(b)));
  if (isObject(a) && isObject(b)) return deepMerge(a, b);
  typeErr('Cannot multiply', a);
}
function deepMerge(a, b) {
  const out = { ...a };
  for (const k of Object.keys(b)) {
    if (isObject(out[k]) && isObject(b[k])) out[k] = deepMerge(out[k], b[k]);
    else if (out[k] === null) out[k] = b[k];
    else out[k] = b[k];
  }
  return out;
}
function jqDiv(a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (b === 0) err('Division by zero');
    return a / b;
  }
  if (typeof a === 'string' && typeof b === 'string') return a.split(b);
  typeErr('Cannot divide', a);
}
function jqMod(a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (b === 0) err('Division by zero');
    return a % b;
  }
  typeErr('Cannot modulo', a);
}
function evalObject(node, input, env) {
  const out = {};
  for (const [k, v] of node.pairs) {
    if (k.kind === 'shorthand') {
      const vals = getPathValue(input, [{ kind: 'key', name: k.name }], env);
      if (vals.length) out[k.name] = clone(vals[0]);
      continue;
    }
    if (k.kind === 'varshorthand') {
      if (!env.vars.has(k.name)) err(`$${k.name} is not defined`);
      out[k.name] = clone(env.vars.get(k.name));
      continue;
    }
    const keys = k.kind === 'expr' ? evalNode(k.node, input, env) : [k.name];
    for (const key of keys) {
      if (typeof key !== 'string') err('Object keys must be strings');
      for (const val of evalNode(v, input, env)) out[key] = clone(val);
    }
  }
  return out;
}
function formatValue(fmt, v, env) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  switch (fmt) {
    case '@json': return JSON.stringify(v);
    case '@text': return s;
    case '@csv': return (Array.isArray(v) ? v : [v]).map(x => csvCell(x)).join(',');
    case '@tsv': return (Array.isArray(v) ? v : [v]).map(x => typeof x === 'string' ? x.replace(/\t/g, '\\t') : JSON.stringify(x)).join('\t');
    case '@sh': return (Array.isArray(v) ? v : [v]).map(x => typeof x === 'string' ? "'" + x.replace(/'/g, "'\\''") + "'" : String(x)).join(' ');
    case '@base64': return Buffer.from(typeof v === 'string' ? v : JSON.stringify(v), 'utf8').toString('base64');
    case '@base64d': {
      if (typeof v !== 'string') err('@base64d on non-string');
      return Buffer.from(v, 'base64').toString('utf8');
    }
    case '@uri': return encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v));
    case '@html': return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    default: return s;
  }
}
function csvCell(x) {
  if (x === null) return '';
  if (typeof x === 'string') return '"' + x.replace(/"/g, '""') + '"';
  if (typeof x === 'boolean') return x ? 'true' : 'false';
  return String(x);
}
function evalString(node, input, env) {
  let out = '';
  for (const p of node.parts) {
    if (p.kind === 'text') { out += p.value; continue; }
    const vals = evalNode(p.node, input, env);
    for (const v of vals) out += node.fmt ? formatValue(node.fmt, v, env) : (typeof v === 'string' ? v : JSON.stringify(v));
  }
  return out;
}
function evalReduce(node, input, env) {
  const items = evalNode(node.src, input, env);
  let acc = evalNode(node.init, input, env)[0];
  const isForeach = node.t === 'foreach';
  const out = [];
  for (const item of items) {
    const e2 = childEnv(env);
    bindPattern(node.pat, item, e2);
    acc = evalNode(node.upd, acc, e2)[0];
    if (isForeach) {
      if (node.extract) out.push(...evalNode(node.extract, acc, e2));
      else out.push(clone(acc));
    }
  }
  return isForeach ? out : [acc];
}
function evalAssign(node, input, env) {
  const { op, path, expr } = node;
  if (path.t !== 'path' && path.t !== 'id') err('Invalid assignment target');
  const parts = path.t === 'id' ? [] : path.parts;
  if (op === '=') {
    const val = evalNode(expr, input, env)[0];
    return [setPathValue(input, parts, env, () => clone(val))];
  }
  if (op === '|=') {
    return [setPathValue(input, parts, env, (old) => evalNode(expr, old, env)[0])];
  }
  if (op === '//=') {
    return [setPathValue(input, parts, env, (old) => (isTruthy(old) ? old : evalNode(expr, input, env)[0]))];
  }
  const arith = { '+=': '+', '-=': '-', '*=': '*', '/=': '/', '%=': '%' }[op];
  return [setPathValue(input, parts, env, (old) => {
    const r = evalNode(expr, input, env)[0];
    return evalBin({ t: 'bin', op: arith, a: { t: 'lit', v: old }, b: { t: 'lit', v: r } }, input, env);
  })];
}

// ---------------------------------------------------------------- builtins
function needArray(v, name) { if (!Array.isArray(v)) err(`${name} on ${jqType(v)}`); return v; }
function needObject(v, name) { if (!isObject(v)) err(`${name} on ${jqType(v)}`); return v; }
function needString(v, name) { if (typeof v !== 'string') err(`${name} on ${jqType(v)}`); return v; }
function needNumber(v, name) { if (typeof v !== 'number') err(`${name} on ${jqType(v)}`); return v; }
function flatten(v, depth) {
  if (!Array.isArray(v)) return v;
  if (depth === undefined) return v.flatMap(x => Array.isArray(x) ? flatten(x) : [x]);
  if (depth <= 0) return [...v];
  return v.flatMap(x => Array.isArray(x) ? flatten(x, depth - 1) : [x]);
}
function toEntries(v) {
  if (Array.isArray(v)) return v.map((value, key) => ({ key, value }));
  if (isObject(v)) return Object.keys(v).map(k => ({ key: k, value: v[k] }));
  err('to_entries on ' + jqType(v));
}
function pathsOf(v, leafOnly) {
  const out = [];
  const go = (x, p) => {
    if (!leafOnly) out.push(p);
    if (Array.isArray(x)) x.forEach((y, i) => go(y, [...p, i]));
    else if (isObject(x)) Object.keys(x).forEach(k => go(x[k], [...p, k]));
    else if (leafOnly) out.push(p);
    if (leafOnly && (Array.isArray(x) && x.length === 0 || isObject(x) && Object.keys(x).length === 0)) out.push(p);
  };
  go(v, []);
  return out;
}
function walkFn(fn, v, env) {
  const mapped = Array.isArray(v) ? v.map(x => walkFn(fn, x, env))
    : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walkFn(fn, x, env)])) : v;
  return evalNode(fn, mapped, env)[0];
}
function getPath(root, path) {
  let cur = root;
  for (const p of path) {
    if (cur === null || cur === undefined) return null;
    cur = cur[p];
    if (cur === undefined) return null;
  }
  return cur === undefined ? null : cur;
}
function setPath(root, path, value) {
  if (path.length === 0) return clone(value);
  const cur = clone(root ?? (typeof path[0] === 'number' ? [] : {}));
  const [h, ...rest] = path;
  if (typeof h === 'number') {
    const arr = Array.isArray(cur) ? cur : [];
    while (arr.length <= h) arr.push(null);
    arr[h] = setPath(arr[h], rest, value);
    return arr;
  }
  const obj = isObject(cur) ? cur : {};
  obj[h] = setPath(obj[h], rest, value);
  return obj;
}
function delPath(root, path) {
  if (path.length === 0) return null;
  const cur = clone(root);
  const [h, ...rest] = path;
  if (rest.length === 0) {
    if (Array.isArray(cur) && typeof h === 'number') cur.splice(h, 1);
    else if (isObject(cur)) delete cur[h];
    return cur;
  }
  if (cur && typeof cur === 'object' && h in cur) cur[h] = delPath(cur[h], rest);
  return cur;
}
function jqToString(v) {
  if (typeof v === 'string') return v;
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  return JSON.stringify(v);
}
const BUILTINS = {
  length: (v) => Array.isArray(v) || typeof v === 'string' ? v.length : isObject(v) ? Object.keys(v).length
    : typeof v === 'number' ? Math.abs(v) : v === null ? 0 : err(`length on ${jqType(v)}`),
  utf8bytelength: (v) => Buffer.byteLength(needString(v, 'utf8bytelength'), 'utf8'),
  keys: (v) => Array.isArray(v) ? v.map((_, i) => i) : Object.keys(needObject(v, 'keys')).sort(),
  keys_unsorted: (v) => Array.isArray(v) ? v.map((_, i) => i) : Object.keys(needObject(v, 'keys_unsorted')),
  values: (v) => Array.isArray(v) ? v : Object.values(needObject(v, 'values')),
  type: (v) => jqType(v),
  tostring: (v) => jqToString(v),
  tonumber: (v) => {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') { const n = Number(v); if (Number.isNaN(n)) err(`Cannot parse "${v}" as number`); return n; }
    err(`tonumber on ${jqType(v)}`);
  },
  tojson: (v) => JSON.stringify(v),
  fromjson: (v) => { try { return JSON.parse(needString(v, 'fromjson')); } catch { err('Invalid JSON'); } },
  empty: () => { throw new JqError('__empty__'); },
  error: (v) => { throw new JqError(typeof v === 'string' ? v : JSON.stringify(v)); },
  not: (v) => !isTruthy(v),
  sort: (v) => [...needArray(v, 'sort')].sort(jqCompare),
  reverse: (v) => [...needArray(v, 'reverse')].reverse(),
  unique: (v) => [...new Map(needArray(v, 'unique').map(x => [JSON.stringify(x), x])).values()],
  add: (v) => needArray(v, 'add').reduce((a, b) => jqAdd(a, b), null),
  min: (v) => { const a = needArray(v, 'min'); if (!a.length) return null; return a.reduce((m, x) => jqCompare(x, m) < 0 ? x : m); },
  max: (v) => { const a = needArray(v, 'max'); if (!a.length) return null; return a.reduce((m, x) => jqCompare(x, m) > 0 ? x : m); },
  floor: (v) => Math.floor(needNumber(v, 'floor')),
  ceil: (v) => Math.ceil(needNumber(v, 'ceil')),
  round: (v) => Math.round(needNumber(v, 'round')),
  sqrt: (v) => Math.sqrt(needNumber(v, 'sqrt')),
  fabs: (v) => Math.abs(needNumber(v, 'fabs')),
  pow: null, // handled with args below
  ascii: (v) => [...needString(v, 'ascii')].map(c => c.codePointAt(0)),
  explode: (v) => [...needString(v, 'explode')].map(c => c.codePointAt(0)),
  implode: (v) => needArray(v, 'implode').map(c => String.fromCodePoint(c)).join(''),
  ascii_downcase: (v) => needString(v, 'ascii_downcase').toLowerCase(),
  ascii_upcase: (v) => needString(v, 'ascii_upcase').toUpperCase(),
  ltrimstr: null, rtrimstr: null, // args
  startswith: null, endswith: null, test: null, match: null, capture: null, sub: null, gsub: null,
  split: null, join: null, has: null, in: null, contains: null, inside: null,
  indices: null, index: null, rindex: null, getpath: null, setpath: null, delpaths: null,
  paths: (v) => pathsOf(v, false), leaf_paths: (v) => pathsOf(v, true),
  to_entries: (v) => toEntries(v),
  from_entries: (v) => { const o = {}; for (const e of needArray(v, 'from_entries')) { if (e.key !== undefined) o[e.key] = e.value; else if (e.name !== undefined) o[e.name] = e.value; } return o; },
  transpose: (v) => {
    const a = needArray(v, 'transpose');
    if (!a.length) return [];
    const n = Math.max(...a.map(r => Array.isArray(r) ? r.length : 0));
    return Array.from({ length: n }, (_, i) => a.map(r => (Array.isArray(r) ? r[i] ?? null : null)));
  },
  env: () => ({ ...process.env }),
  now: () => Date.now() / 1000,
  input_line_number: () => 0,
  __loc__: () => ({ file: 'jq.js', line: 0 }),
};
// Builtins taking filter arguments: (input, args, env) => outputs[]
function evalCall(node, input, env) {
  const { name, args } = node;
  // A filter parameter passed to a def, e.g. `def foo(f): f;` called as `foo(.bar)`
  if (env.vars.has('__filter:' + name)) {
    const fp = env.vars.get('__filter:' + name);
    return evalNode(fp.__filter, input, fp.__env);
  }
  // user-defined function?
  const key = name + '/' + args.length;
  if (env.defs.has(key)) {
    const def = env.defs.get(key);
    const e2 = childEnv(env);
    def.params.forEach((p, i) => {
      if (p.kind === 'var') e2.vars.set(p.name, clone(evalNode(args[i], input, env)[0]));
      else e2.vars.set('__filterparam:' + p.node?.t + ':' + i, { __filter: args[i], __input: input, __env: env });
    });
    // Filter parameters are referenced by name in the body as a call, e.g.
    // `def foo(f): f;` — record them under their call name.
    def.params.forEach((p, i) => {
      if (p.kind === 'filter') {
        const pname = p.node.t === 'call' ? p.node.name : null;
        if (pname) e2.vars.set('__filter:' + pname, { __filter: args[i], __input: input, __env: env });
      }
    });
    return evalNode(def.body, input, e2);
  }
  if (name === 'def') err('def used as a call');
  // special forms with filter args
  switch (name) {
    case 'map': return [needArray(input, 'map').flatMap(x => evalNode(args[0], x, env))];
    case 'map_values': {
      const out = Array.isArray(input) ? input.flatMap(x => evalNode(args[0], x, env))
        : isObject(input) ? Object.fromEntries(Object.entries(input).map(([k, x]) => [k, evalNode(args[0], x, env)[0]])) : err('map_values on ' + jqType(input));
      return [out];
    }
    case 'select': return isTruthy(evalNode(args[0], input, env)[0]) ? [clone(input)] : [];
    case 'sort_by': return [sortBy(input, args[0], env, false)];
    case 'group_by': return [groupBy(input, args[0], env)];
    case 'unique_by': return [uniqueBy(input, args[0], env)];
    case 'min_by': return [extremum(input, args[0], env, -1)];
    case 'max_by': return [extremum(input, args[0], env, 1)];
    case 'flatten': return [flatten(input, args[0] ? evalNode(args[0], input, env)[0] : undefined)];
    case 'range': return rangeFn(input, args, env);
    case 'limit': { const n = evalNode(args[0], input, env)[0]; return evalNode(args[1], input, env).slice(0, n); }
    case 'first': return args.length ? [evalNode(args[0], input, env)[0] ?? null] : [firstOf(input)];
    case 'last': return args.length ? [evalNode(args[0], input, env).slice(-1)[0] ?? null] : [lastOf(input)];
    case 'nth': { const n = evalNode(args[0], input, env)[0]; return [evalNode(args[1] ?? { t: 'id' }, input, env)[n] ?? null]; }
    case 'isempty': return [evalNode(args[0], input, env).length === 0];
    case 'any': case 'all': return [anyAll(name, input, args, env)];
    case 'walk': return [walkFn(args[0], input, env)];
    case 'recurse': return args.length ? recurseFn(input, args[0], env) : evalNode({ t: 'recurse' }, input, env);
    case 'while': return whileFn(input, args, env);
    case 'until': return untilFn(input, args, env);
    case 'repeat': return evalNode(args[0], input, env);
    case 'inputs': return env.vars.has('__inputs') ? env.vars.get('__inputs') : [];
    case 'input': return env.vars.has('__input0') ? [env.vars.get('__input0')] : [null];
    case 'splits': return [needString(input, 'splits').split(new RegExp(evalNode(args[0], input, env)[0] ?? '', args[1] ? evalNode(args[1], input, env)[0] : ''))];
    case 'ltrimstr': return [needString(input, 'ltrimstr').replace(new RegExp('^' + escapeRegExp(jqToString(evalNode(args[0], input, env)[0]))), '')];
    case 'rtrimstr': return [needString(input, 'rtrimstr').replace(new RegExp(escapeRegExp(jqToString(evalNode(args[0], input, env)[0])) + '$'), '')];
    case 'startswith': return [needString(input, 'startswith').startsWith(jqToString(evalNode(args[0], input, env)[0]))];
    case 'endswith': return [needString(input, 'endswith').endsWith(jqToString(evalNode(args[0], input, env)[0]))];
    case 'split': return [needString(input, 'split').split(jqToString(evalNode(args[0], input, env)[0]))];
    case 'join': return [needArray(input, 'join').map(x => x === null ? '' : jqToString(x)).join(args[0] ? jqToString(evalNode(args[0], input, env)[0]) : '')];
    case 'has': return [hasKey(input, evalNode(args[0], input, env)[0])];
    case 'in': return [hasKey(evalNode(args[0], input, env)[0], input)];
    case 'contains': return [containsFn(input, evalNode(args[0], input, env)[0])];
    case 'inside': return [containsFn(evalNode(args[0], input, env)[0], input)];
    case 'indices': return [indicesFn(input, evalNode(args[0], input, env)[0])];
    case 'index': return [indexFn(input, evalNode(args[0], input, env)[0], false)];
    case 'rindex': return [indexFn(input, evalNode(args[0], input, env)[0], true)];
    case 'getpath': return [getPath(input, evalNode(args[0], input, env)[0])];
    case 'setpath': return [setPath(input, evalNode(args[0], input, env)[0], evalNode(args[1], input, env)[0])];
    case 'delpaths': return [evalNode(args[0], input, env)[0].reduce((acc, p) => delPath(acc, p), clone(input))];
    case 'del': return [delPaths(input, args[0], env)];
    case 'error': {
      if (args.length) { const v = evalNode(args[0], input, env)[0]; throw new JqError(typeof v === 'string' ? v : JSON.stringify(v)); }
      throw new JqError(jqToString(input));
    }
    case 'base64': return [formatValue('@base64', input)];
    case 'base64d': return [formatValue('@base64d', input)];
    case 'json': return [formatValue('@json', input)];
    case 'text': return [formatValue('@text', input)];
    case 'csv': return [formatValue('@csv', input)];
    case 'tsv': return [formatValue('@tsv', input)];
    case 'sh': return [formatValue('@sh', input)];
    case 'uri': return [formatValue('@uri', input)];
    case 'html': return [formatValue('@html', input)];
    case 'test': return [testFn(input, args, env, false)];
    case 'match': return [matchFn(input, args, env)];
    case 'capture': return [captureFn(input, args, env)];
    case 'sub': return [subFn(input, args, env, false)];
    case 'gsub': return [subFn(input, args, env, true)];
    case 'with_entries': return [fromEntries(toEntries(input).flatMap(e => evalNode(args[0], e, env)))];
    case 'toarray': return [Array.isArray(input) ? input : [input]];
    case 'numbers': return typeof input === 'number' ? [input] : [];
    case 'strings': return typeof input === 'string' ? [input] : [];
    case 'arrays': return Array.isArray(input) ? [input] : [];
    case 'objects': return isObject(input) ? [input] : [];
    case 'iterables': return Array.isArray(input) || isObject(input) ? [input] : [];
    case 'booleans': return typeof input === 'boolean' ? [input] : [];
    case 'nulls': return input === null ? [null] : [];
    case 'values': return valuesOf(input);
    case 'scalars': return (input === null || typeof input !== 'object') ? [input] : [];
    case 'scalars_or_empty': return (input === null || typeof input !== 'object') ? [input] : [];
    case 'pow': return [Math.pow(needNumber(input, 'pow'), needNumber(evalNode(args[0], input, env)[0], 'pow'))];
    case 'log': return [Math.log(needNumber(input, 'log'))];
    case 'exp': return [Math.exp(needNumber(input, 'exp'))];
    case 'exp10': return [10 ** needNumber(input, 'exp10')];
    case 'exp2': return [2 ** needNumber(input, 'exp2')];
    case 'log2': return [Math.log2(needNumber(input, 'log2'))];
    case 'log10': return [Math.log10(needNumber(input, 'log10'))];
    case 'significand': return [significand(needNumber(input, 'significand'))];
    case 'drem': return [needNumber(input, 'drem') % needNumber(evalNode(args[0], input, env)[0], 'drem')];
    case 'nearbyint': return [Math.round(needNumber(input, 'nearbyint'))];
    case 'rint': return [Math.round(needNumber(input, 'rint'))];
    case 'tostring': return [jqToString(input)];
    case 'fromdate': return [Date.parse(needString(input, 'fromdate')) / 1000];
    case 'todate': return [new Date(needNumber(input, 'todate') * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')];
    case 'gmtime': return [gmtime(needNumber(input, 'gmtime'))];
    case 'localtime': return [localtime(needNumber(input, 'localtime'))];
    case 'mktime': return [mktime(needArray(input, 'mktime'))];
    case 'strftime': return [strftime(needArray(input, 'strftime'), jqToString(evalNode(args[0], input, env)[0]))];
    case 'strflocaltime': return [strftime(localtime(needNumber(input, 'strflocaltime')), jqToString(evalNode(args[0], input, env)[0]))];
    case 'getpath_': return [getPath(input, evalNode(args[0], input, env)[0])];
    default: break;
  }
  // zero-arg builtins, and $ENV / env
  if (name === 'ENV') return [{ ...process.env }];
  if (name === '$ENV') return [{ ...process.env }];
  if (args.length === 0 && name in BUILTINS && BUILTINS[name]) {
    try { const r = BUILTINS[name](input); return [r]; }
    catch (e) { if (e instanceof JqError && e.message === '__empty__') return []; throw e; }
  }
  // filter-argument builtins used as values, e.g. `map` with no parens is a call above;
  // a bare builtin name used as a filter with args given as `f(x)` was handled above.
  // Unknown: try a user def with 0 params, else error.
  if (env.defs.has(name + '/0')) {
    const def = env.defs.get(name + '/0');
    return evalNode(def.body, input, childEnv(env));
  }
  // $ENV is a variable, handled by parser as var 'ENV'
  err(`Unknown function ${name}/${args.length}`);
}
function delPaths(input, pathNode, env) {
  // del(.a.b) / del(.[0]) take a path expression; delpaths([[...]]) takes values
  if (pathNode.t === 'path') {
    const p = pathNode.parts.map(part => {
      if (part.kind === 'key') return part.name;
      if (part.kind === 'index') return part.index;
      if (part.kind === 'expr') return evalNode(part.node, input, env)[0];
      err('del() does not support that path');
    });
    return delPath(input, p);
  }
  if (pathNode.t === 'id') return null;
  return evalNode(pathNode, input, env)[0].reduce((acc, p) => delPath(acc, p), clone(input));
}
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function valuesOf(v) {
  if (Array.isArray(v)) return [...v];
  if (isObject(v)) return Object.values(v);
  err(`Cannot iterate over ${jqType(v)}`);
}
function sortBy(input, keyFn, env, _desc) {
  const a = needArray(input, 'sort_by');
  const keyed = a.map(x => ({ x, k: evalNode(keyFn, x, env) }));
  keyed.sort((p, q) => {
    for (let i = 0; i < Math.min(p.k.length, q.k.length); i++) { const c = jqCompare(p.k[i], q.k[i]); if (c) return c; }
    return p.k.length - q.k.length;
  });
  return keyed.map(p => p.x);
}
function groupBy(input, keyFn, env) {
  const sorted = sortBy(input, keyFn, env);
  const out = [];
  let cur = [], curKey = null;
  for (const x of sorted) {
    const k = evalNode(keyFn, x, env);
    if (cur.length && !deepEqual(k, curKey)) { out.push(cur); cur = []; }
    cur.push(x); curKey = k;
  }
  if (cur.length) out.push(cur);
  return out;
}
function uniqueBy(input, keyFn, env) {
  const seen = new Map();
  for (const x of needArray(input, 'unique_by')) {
    const k = JSON.stringify(evalNode(keyFn, x, env));
    if (!seen.has(k)) seen.set(k, x);
  }
  return [...seen.values()];
}
function extremum(input, keyFn, env, dir) {
  const a = needArray(input, dir < 0 ? 'min_by' : 'max_by');
  if (!a.length) return null;
  return a.reduce((best, x) => {
    const kb = evalNode(keyFn, best, env), kx = evalNode(keyFn, x, env);
    let c = 0;
    for (let i = 0; i < Math.min(kb.length, kx.length); i++) { c = jqCompare(kx[i], kb[i]); if (c) break; }
    return (dir < 0 ? c < 0 : c > 0) ? x : best;
  });
}
function rangeFn(input, args, env) {
  const vals = args.map(a => evalNode(a, input, env)[0]);
  let from, to, by = 1;
  if (vals.length === 1) { from = 0; to = vals[0]; }
  else { from = vals[0]; to = vals[1]; by = vals[2] ?? 1; }
  const out = [];
  if (by > 0) for (let i = from; i < to; i += by) out.push(i);
  else if (by < 0) for (let i = from; i > to; i += by) out.push(i);
  return out;
}
function firstOf(v) { if (Array.isArray(v)) return v[0] ?? null; if (isObject(v)) return Object.values(v)[0] ?? null; err('first on ' + jqType(v)); }
function lastOf(v) { if (Array.isArray(v)) return v[v.length - 1] ?? null; if (isObject(v)) { const vs = Object.values(v); return vs[vs.length - 1] ?? null; } err('last on ' + jqType(v)); }
function anyAll(name, input, args, env) {
  const items = Array.isArray(input) ? input : [input];
  if (args.length === 0) {
    const res = items.map(isTruthy);
    return name === 'any' ? res.some(Boolean) : res.every(Boolean);
  }
  const res = items.map(x => isTruthy(evalNode(args[0], x, env)[0]));
  return name === 'any' ? res.some(Boolean) : res.every(Boolean);
}
function recurseFn(input, fn, env) {
  const out = [clone(input)];
  let cur = [input];
  while (cur.length) {
    const next = [];
    for (const v of cur) next.push(...evalNode(fn, v, env));
    out.push(...next.map(clone));
    cur = next;
  }
  return out;
}
function whileFn(input, args, env) {
  const out = [];
  let cur = input;
  while (isTruthy(evalNode(args[0], cur, env)[0])) {
    cur = evalNode(args[1], cur, env)[0];
    out.push(clone(cur));
  }
  return out;
}
function untilFn(input, args, env) {
  let cur = input;
  while (!isTruthy(evalNode(args[0], cur, env)[0])) cur = evalNode(args[1], cur, env)[0];
  return [cur];
}
function hasKey(container, key) {
  if (isObject(container)) return Object.prototype.hasOwnProperty.call(container, key);
  if (Array.isArray(container)) return Number.isInteger(key) && key >= 0 && key < container.length;
  return false;
}
function containsFn(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a.includes(b);
  if (Array.isArray(a) && Array.isArray(b)) return b.every(x => a.some(y => deepEqual(x, y)));
  if (isObject(a) && isObject(b)) return Object.keys(b).every(k => k in a && containsFn(a[k], b[k]));
  if (typeof a === typeof b) return deepEqual(a, b);
  return false;
}
function indicesFn(v, needle) {
  if (typeof v === 'string' && typeof needle === 'string') {
    const out = []; let i = v.indexOf(needle);
    while (i !== -1) { out.push(i); i = v.indexOf(needle, i + 1); }
    return out;
  }
  if (Array.isArray(v)) {
    const out = [];
    v.forEach((x, i) => { if (deepEqual(x, needle)) out.push(i); });
    return out;
  }
  err('indices on ' + jqType(v));
}
function indexFn(v, needle, reverse) {
  const idx = indicesFn(v, needle);
  return idx.length ? (reverse ? idx[idx.length - 1] : idx[0]) : null;
}
function regexArgs(args, input, env) {
  const pat = jqToString(evalNode(args[0], input, env)[0]);
  const flags = args[1] ? jqToString(evalNode(args[1], input, env)[0]) : '';
  return new RegExp(pat, flags.replace(/[^gimsuy]/g, ''));
}
function testFn(input, args, env) {
  try { return regexArgs(args, input, env).test(needString(input, 'test')); } catch { return false; }
}
function matchFn(input, args, env) {
  const re = new RegExp(regexArgs(args, input, env).source, regexArgs(args, input, env).flags + 'g');
  const s = needString(input, 'match');
  const out = [];
  let m;
  while ((m = re.exec(s)) !== null) {
    out.push({ offset: m.index, length: m[0].length, string: m[0], captures: m.slice(1).map((c, i) => ({ offset: c === undefined ? -1 : s.indexOf(c, m.index), length: c === undefined ? 0 : c.length, string: c ?? null, name: null })) });
    if (m[0] === '') re.lastIndex++;
  }
  return out;
}
function captureFn(input, args, env) {
  const re = regexArgs(args, input, env);
  const m = re.exec(needString(input, 'capture'));
  if (!m) err('capture: no match');
  const out = {};
  const names = [...re.source.matchAll(/\(\?<([A-Za-z_][A-Za-z0-9_]*)>/g)].map(x => x[1]);
  names.forEach((n, i) => { out[n] = m[i + 1] ?? null; });
  return out;
}
function subFn(input, args, env, global) {
  const re = regexArgs(args, input, env);
  const flags = re.flags.includes('g') ? re.flags : (global ? re.flags + 'g' : re.flags);
  const rx = new RegExp(re.source, flags);
  const s = needString(input, 'sub');
  const repl = args[1];
  return s.replace(rx, (...m) => {
    const groups = {};
    const named = [...re.source.matchAll(/\(\?<([A-Za-z_][A-Za-z0-9_]*)>/g)].map(x => x[1]);
    named.forEach((n, i) => { groups[n] = m[i + 1] ?? null; });
    const ctx = { __loc__: null, ...groups, 0: m[0] };
    // replacement filter runs with input = match object {string, captures...}
    const matchObj = { string: m[0], offset: m[m.length - 2], length: m[0].length, captures: m.slice(1, -2).map(c => ({ string: c ?? null, offset: -1, length: c ? c.length : 0, name: null })) };
    const vals = evalNode(repl, matchObj, env);
    return vals.length ? jqToString(vals[0]) : '';
  });
}
function fromEntries(arr) { const o = {}; for (const e of arr) { if (e && e.key !== undefined) o[e.key] = e.value; } return o; }
function significand(n) { if (n === 0) return 0; const e = Math.floor(Math.log10(Math.abs(n))); return n / 10 ** e; }
function gmtime(sec) { const d = new Date(sec * 1000); return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCDay(), Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000)]; }
function localtime(sec) { const d = new Date(sec * 1000); return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getDay(), Math.floor((d - new Date(d.getFullYear(), 0, 1)) / 86400000)]; }
function mktime(a) { return new Date(a[0], a[1], a[2], a[3], a[4], a[5]).getTime() / 1000; }
function strftime(a, fmt) {
  const [y, mo, d, h, mi, s] = a;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return fmt.replace(/%([YmdHMSj%])/g, (_, c) => ({ Y: y, m: pad(mo + 1), d: pad(d), H: pad(h), M: pad(mi), S: pad(s), j: pad(a[7] ?? 0, 3), '%': '%' }[c] ?? c));
}

// ---------------------------------------------------------------- public API
// runJq(filter, input) evaluates one filter against ONE JSON value and returns
// the list of outputs. Use runJqMany for a stream of inputs.
export function runJq(filterSrc, input, options = {}) {
  const ast = parseFilter(filterSrc);
  const env = makeEnv();
  if (options.args) for (const [k, v] of Object.entries(options.args)) env.vars.set(k, v);
  if (options.env) env.vars.set('ENV', { ...process.env, ...options.env });
  if (options.nullInput) return evalNode(ast, null, env);
  return evalNode(ast, input, env);
}
export function runJqMany(filterSrc, inputs, options = {}) {
  const out = [];
  for (const inp of inputs) out.push(...runJq(filterSrc, inp, options));
  return out;
}
export function formatJq(v, { compact = false, raw = false } = {}) {
  if (raw && typeof v === 'string') return v;
  return compact ? JSON.stringify(v) : JSON.stringify(v, null, 2);
}
