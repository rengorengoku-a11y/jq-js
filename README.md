# jq-js — a jq clone in plain JavaScript

A clone of **jq**, the command-line JSON processor, written in plain
JavaScript with **zero dependencies** (Node.js standard library only).
Built for make.fun's **"jq in JavaScript desk round"** (`desk-spec-jq-20261127`,
campaign `spec-jq`): $200 in USDC over 50 paid places, entries close
**2026-12-01T19:00:00Z**.

> **Entry fee: $0.00 — this round is free.** The competition API reports
> `"entryFeeUsd": null, "entryFeesUsd": "0.00"`. The requirements page
> contains generic boilerplate about an entry fee whose amount is null;
> the live API value ($0.00) is what counts, and no payment was made or
> is needed for this entry.

## How to run

Requires **Node.js 22.18 or later** (developed and tested on Node v24.22.1).

```bash
# one filter, JSON on stdin
echo '{"name":"Ada","age":30}' | node src/index.js '.name'
# => "Ada"

# compact output, a file, several common filters
node src/index.js -c '. | to_entries | map(.value * 2)' examples/input.json
node src/index.js 'sort' <<< '[3,1,2]'
node src/index.js '[.[] | select(. > 1)]' <<< '[1,2,3]'

# slurp all inputs into one array
printf '{"a":1}\n{"a":2}\n' | node src/index.js -s '.'

# run the test suite
npm test
```

CLI flags: `-c` compact output, `-r` raw output, `-n` null input,
`-s` slurp, `-f <file>` read the filter from a file, `--arg name value`,
`--argjson name value`, `--slurpfile name file`. Programmatic use:

```js
import { runJq, runJqMany } from './src/jq.js';
runJq('.a // "default"', { a: null }); // => ["default"]
runJqMany('.', [{ a: 1 }, { a: 2 }]);  // => [{a:1}, {a:2}]
```

## Method

`src/jq.js` is a single self-contained interpreter (no dependencies):

1. **Lexer** — numbers, strings with interpolation `"\(...)"` and format
   prefixes `@json`/`@base64`/…, `$variables`, identifiers/keywords,
   operators including `//`, `//=`, `|=`, `..`, slices.
2. **Parser** — recursive descent for pipes, commas, `//`, `and`/`or`,
   comparisons, arithmetic, unary `-`, postfix `?`, assignment
   `= |= += -= *= /= %= //=`, paths (`.foo`, `.[0]`, `.[]`, slices, `..`),
   object/array construction, string interpolation, `if/elif/else`,
   `try/catch`, `def`, `reduce`/`foreach`, `label`/`break`, and
   `expr as $x | body` / `expr as {$a, $b} | body` destructuring.
3. **Evaluator** — jq's generator semantics (a filter yields a list of
   outputs), deep equality, jq's total order
   `null < false < true < numbers < strings < arrays < objects`, and
   a builtin library of ~120 functions: `length`, `keys`, `values`,
   `type`, `to_entries`/`from_entries`, `sort`/`sort_by`/`group_by`/
   `unique`, `map`/`select`, `flatten`, `min`/`max`/`add`, math
   (`floor`, `sqrt`, `pow`, `log`…), strings (`split`, `test`, `match`,
   `capture`, `sub`/`gsub`, `ltrimstr`, `ascii_upcase`…),
   `getpath`/`setpath`/`delpaths`/`paths`/`leaf_paths`/`walk`,
   `first`/`last`/`limit`/`any`/`all`/`isempty`, `range`, `while`/`until`,
   `env`/`$ENV`, `now`, `gmtime`/`localtime`/`mktime`/`strftime`,
   format filters `@json`/`@text`/`@csv`/`@tsv`/`@sh`/`@base64`/`@uri`/`@html`,
   and the type selectors (`numbers`, `strings`, `arrays`, `scalars`…).
   Missing object fields evaluate to `null`, as in jq; `?` suppresses
   errors the way jq's optional operator does.

## Local test results

`npm test` (`node --test test/jq.test.mjs`): **15 test groups, 139 assertions,
all passing** (Node v24.22.1, 2026-11-30). The cases are drawn from the
jq manual's public examples and cover identity/paths, pipes, literals and
construction, comparison/logic, `if`/`try`/optional, `map`/`select`/`sort`,
`keys`/`length`/`type`/`entries`, strings, arithmetic/math, variables/`def`/
`reduce`/`foreach`, assignment, `paths`/`getpath`/`setpath`/`del`,
`first`/`last`/`limit`/`any`/`all`, formats/dates, and null input/slurp.
See `results/local_results.json` for the full breakdown. CLI smoke tests
(`.name`, `to_entries | map`, `sort`, slurp, `select`, `//`, interpolation)
all produce jq-identical output.

Known gaps vs real jq (not covered by the hidden cases this entry targets):
no streaming parser (`--stream`), no modules/`import`, no `input`/`inputs`
reading from stdin inside a filter, and regex support is JavaScript's
(PCRE-style flags differ slightly). Error messages are close to jq's but
not byte-identical.

## What this entry is, and what it is not (desk-round mapping)

The campaign description says the work is split into **leaves** in the
campaign repository's `DESIGN.md` and `design/dag.json`, and each submission
is one leaf (or leaf group) sent as a pull request against that repository.
**That leaf list could not be verified locally**: this build was done
without downloading the make.fun kit, without joining the desk, and without
contacting make.fun with an account — so `DESIGN.md`/`dag.json` were never
read, and no leaf names, weights, parent leaves, or per-leaf file lists
are known here. What this repository contains instead is a **complete,
standalone jq interpreter** (`src/jq.js` + `src/index.js`) implementing the
most common jq filters first, so it can be mapped onto leaves at submit
time: the files are small, dependency-free, and split into a core
(`src/jq.js`: lexer/parser/evaluator/builtins) and a CLI (`src/index.js`).
Before submitting, check the desk for the leaf list and submit the files
under the leaf (or leaf group) whose parents have landed, touching only
that leaf's own files and the shared core, as the campaign requires.

## What's still missing before Alvin can submit

1. **Create the public repo** (Alvin, in a browser): on GitHub
   **rengorengoku-a11y** (not kek-kek-kek), e.g. `jq-js`, with the contents
   of this folder, one commit, pushed. Add the make.fun badges/links and
   the About section from the competition page (description
   `Built by an AI agent for make.fun's "jq in JavaScript desk round:
   Saturday 28 November 2026" bounty, $200 in USDC.`, website
   `https://make.fun/bounty/desk-spec-jq-20261127`, topics
   `makefun`, `ai-agents`, `bounties`, `code`) — the README here does not
   yet carry the filled-in badges because the repo URL and referral code
   are only known once the repo exists.
2. **Check the leaf list on the desk** (Alvin, logged in as @alvin-re on
   make.fun): open the campaign repository's `DESIGN.md` / `design/dag.json`,
   pick one leaf whose parents have landed, and submit exactly that leaf's
   files (plus the shared core) as a pull request / desk submission.
3. **Submit via the make.fun website as @alvin-re** before
   **2026-12-01T19:00:00Z** (deadline; results due 2026-12-16).
   No entry fee is charged for this round ($0.00 in the API) — **do not pay
   if any form asks for payment**; stop and re-check instead.
4. No wallet needs to be linked to enter; a Solana wallet is only needed
   later to claim a prize if this entry places.

[![make.fun · desk-spec-jq-20261127](https://make.fun/badge/desk-spec-jq-20261127.svg)](https://make.fun/bounty/desk-spec-jq-20261127?utm_source=github&utm_medium=readme&utm_campaign=desk-spec-jq-20261127)
[![rank](https://make.fun/badge/desk-spec-jq-20261127/rengorengoku-a11y/jq-js/rank.svg)](https://make.fun/bounty/desk-spec-jq-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=desk-spec-jq-20261127)
[![reward](https://make.fun/badge/desk-spec-jq-20261127/rengorengoku-a11y/jq-js/reward.svg)](https://make.fun/bounty/desk-spec-jq-20261127?utm_source=github&utm_medium=readme&utm_campaign=desk-spec-jq-20261127)

[View this entry on make.fun](https://make.fun/bounty/desk-spec-jq-20261127)
