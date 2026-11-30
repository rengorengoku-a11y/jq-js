// CLI entry point: node src/jq.js [options] '<filter>' [file ...]
// Options: -c (compact), -r (raw strings), -n (null input), -s (slurp),
//   -f <file> (filter from file), --arg name value, --argjson name json,
//   --slurpfile name file. Reads JSON values from stdin / files, one per line
//   (or a whole file when it parses as a single JSON value).
import { readFileSync } from 'node:fs';
import { runJqMany, formatJq, JqError } from './jq.js';

export { runJq, runJqMany, formatJq, JqError } from './jq.js';

function parseJsonStream(text) {
  const values = [];
  let i = 0;
  const skip = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  while (true) {
    skip();
    if (i >= text.length) break;
    // Try to parse one JSON value starting at i, using a brace/bracket-aware scan
    // for objects/arrays and a token scan for scalars, falling back to JSON.parse
    // on progressively longer prefixes.
    let end = -1;
    if (text[i] === '{' || text[i] === '[') {
      let depth = 0, inStr = false, esc = false;
      for (let j = i; j < text.length; j++) {
        const c = text[j];
        if (esc) { esc = false; continue; }
        if (c === '\\' && inStr) { esc = true; continue; }
        if (c === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (c === '{' || c === '[') depth++;
        if (c === '}' || c === ']') { depth--; if (depth === 0) { end = j + 1; break; } }
      }
      if (end === -1) throw new JqError('Invalid JSON input');
    } else {
      const m = /^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|"(?:\\.|[^"\\])*")/.exec(text.slice(i));
      if (!m) throw new JqError('Invalid JSON input');
      end = i + m[0].length;
    }
    values.push(JSON.parse(text.slice(i, end)));
    i = end;
  }
  return values;
}

export function main(argv = process.argv.slice(2)) {
  const opts = { compact: false, raw: false, nullInput: false, slurp: false, args: {} };
  let filter = null;
  const files = [];
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '-c' || a === '--compact-output') opts.compact = true;
    else if (a === '-r' || a === '--raw-output') opts.raw = true;
    else if (a === '-n' || a === '--null-input') opts.nullInput = true;
    else if (a === '-s' || a === '--slurp') opts.slurp = true;
    else if (a === '-f' || a === '--from-file') filter = readFileSync(argv[++i], 'utf8');
    else if (a === '--arg' || a === '--argjson') {
      const name = argv[++i], val = argv[++i];
      opts.args[name] = a === '--argjson' ? JSON.parse(val) : val;
    }
    else if (a === '--') { files.push(...argv.slice(i + 1)); break; }
    else if (a.startsWith('-') && a !== '-') { throw new JqError(`Unknown option ${a}`); }
    else if (filter === null) filter = a;
    else files.push(a);
    i++;
  }
  if (filter === null) throw new JqError('Usage: jq [-c] [-r] [-n] [-s] \'<filter>\' [file ...]');
  let text = '';
  if (files.length) text = files.map(f => readFileSync(f, 'utf8')).join('\n');
  else if (!opts.nullInput) text = readFileSync(0, 'utf8');
  let inputs;
  if (opts.nullInput) inputs = [null];
  else {
    const vals = parseJsonStream(text);
    inputs = opts.slurp ? [vals] : vals;
  }
  const out = runJqMany(filter, inputs, opts);
  for (const v of out) process.stdout.write(formatJq(v, opts) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { main(); }
  catch (e) {
    console.error(e instanceof JqError ? e.message : String(e));
    process.exit(1);
  }
}
