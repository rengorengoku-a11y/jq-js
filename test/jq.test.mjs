// Local tests for jq-js. Run: node --test test/jq.test.mjs
// Expected values are taken from the jq manual's public examples (jq 1.7/1.8
// behaviour for the common filters), not from make.fun's hidden cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runJq } from '../src/jq.js';

function q(filter, input, opts) { return runJq(filter, input, opts); }
function one(filter, input, opts) {
  const out = q(filter, input, opts);
  assert.equal(out.length, 1, `${filter} on ${JSON.stringify(input)} gave ${JSON.stringify(out)}`);
  return out[0];
}
function eq(filter, input, expected, opts) {
  assert.deepEqual(q(filter, input, opts), expected, `${filter} on ${JSON.stringify(input)}`);
}

test('identity and field access', () => {
  eq('.', { a: 1 }, [{ a: 1 }]);
  eq('.foo', { foo: 2 }, [2]);
  eq('.foo.bar', { foo: { bar: 3 } }, [3]);
  eq('.[0]', [10, 20], [10]);
  eq('.[1:3]', [0, 1, 2, 3, 4], [[1, 2]]);
  eq('.foo?', { foo: 1 }, [1]);
  eq('.missing', {}, [null]);
  eq('.[]', [1, 2, 3], [1, 2, 3]);
  eq('.a, .b', { a: 1, b: 2 }, [1, 2]);
  eq('..', { a: { b: 1 } }, [{ a: { b: 1 } }, { b: 1 }, 1]);
});

test('pipe, comma, alternative', () => {
  eq('.a | .b', { a: { b: 5 } }, [5]);
  eq('.a // "x"', { a: null }, ['x']);
  eq('.a // "x"', { a: 0 }, [0]);
  eq('.a // .b // "z"', { b: false }, ['z']);
});

test('literals and construction', () => {
  eq('1 + 2 * 3', null, [7]);
  eq('"a" + "b"', null, ['ab']);
  eq('[.a, .b]', { a: 1, b: 2 }, [[1, 2]]);
  eq('[.[] | . * 2]', [1, 2, 3], [[2, 4, 6]]);
  eq('{x: .a, y: .b}', { a: 1, b: 2 }, [{ x: 1, y: 2 }]);
  eq('{a}', { a: 9 }, [{ a: 9 }]);
  eq('{"a b": 1}', null, [{ 'a b': 1 }]);
  eq('{(.a): 1}', { a: 'k' }, [{ k: 1 }]);
  eq('"hello \\(.name)!"', { name: 'Alvin' }, ['hello Alvin!']);
  eq('"\\(1 + 2)"', null, ['3']);
  eq('@json', { a: 1 }, ['{"a":1}']);
  eq('@csv', ['a', 'b, c', 1], ['"a","b, c",1']);
});

test('comparison and logic', () => {
  eq('.a == 1', { a: 1 }, [true]);
  eq('.a != 1', { a: 2 }, [true]);
  eq('1 < 2', null, [true]);
  eq('"b" > "a"', null, [true]);
  eq('true and false', null, [false]);
  eq('false or 3', null, [3]);
  eq('not', true, [false]);
  eq('1, 2 | . > 1', null, [false, true]);
});

test('if / try / optional', () => {
  eq('if .a then "yes" else "no" end', { a: true }, ['yes']);
  eq('if .a then "yes" end', { a: false }, [{ a: false }]); // no else: input passes through
  eq('if .a == 1 then "one" elif .a == 2 then "two" else "other" end', { a: 2 }, ['two']);
  eq('try .a catch .', { a: 1 }, [1]);
  eq('try error("oops") catch .', null, ['oops']);
  eq('.a[0]?', { a: 1 }, []);
  eq('.a[]?', null, []);
});

test('map, select, sort', () => {
  eq('map(. + 1)', [1, 2, 3], [[2, 3, 4]]);
  eq('map_values(. * 2)', { a: 1, b: 2 }, [{ a: 2, b: 4 }]);
  eq('map(select(. > 1))', [1, 2, 3], [[2, 3]]);
  eq('sort', [3, 1, 2], [[1, 2, 3]]);
  eq('sort_by(.a)', [{ a: 2 }, { a: 1 }], [[{ a: 1 }, { a: 2 }]]);
  eq('group_by(.a)', [{ a: 1, b: 1 }, { a: 1, b: 2 }, { a: 2, b: 3 }], [[[{ a: 1, b: 1 }, { a: 1, b: 2 }], [{ a: 2, b: 3 }]]]);
  eq('unique', [1, 2, 1, 3, 2], [[1, 2, 3]]);
  eq('unique_by(.a)', [{ a: 1 }, { a: 1 }, { a: 2 }], [[{ a: 1 }, { a: 2 }]]);
  eq('reverse', [1, 2, 3], [[3, 2, 1]]);
  eq('min', [3, 1, 2], [1]);
  eq('max', [3, 1, 2], [3]);
  eq('add', [1, 2, 3], [6]);
  eq('add', ['a', 'b'], ['ab']);
  eq('flatten', [[1, [2]], 3], [[1, 2, 3]]);
  eq('flatten(1)', [[1, [2]], 3], [[1, [2], 3]]);
});

test('keys, length, type, entries', () => {
  eq('length', [1, 2, 3], [3]);
  eq('length', 'hello', [5]);
  eq('length', { a: 1, b: 2 }, [2]);
  eq('length', -5, [5]);
  eq('keys', { b: 1, a: 2 }, [['a', 'b']]);
  eq('keys', [10, 20], [[0, 1]]);
  eq('values', { a: 1 }, [1]);
  eq('type', 1, ['number']);
  eq('type', 'x', ['string']);
  eq('type', null, ['null']);
  eq('type', [1], ['array']);
  eq('to_entries', { a: 1 }, [[{ key: 'a', value: 1 }]]);
  eq('from_entries', [{ key: 'a', value: 1 }], [{ a: 1 }]);
  eq('with_entries(.value += 1)', { a: 1 }, [{ a: 2 }]);
  eq('has("a")', { a: 1 }, [true]);
  eq('has(1)', [1, 2], [true]);
  eq('contains([2])', [1, 2, 3], [true]);
  eq('"abc" | contains("b")', null, [true]);
});

test('strings', () => {
  eq('ascii_downcase', 'AbC', ['abc']);
  eq('ascii_upcase', 'AbC', ['ABC']);
  eq('split(",")', 'a,b,c', [['a', 'b', 'c']]);
  eq('join("-")', ['a', 'b'], ['a-b']);
  eq('test("a+")', 'aaa', [true]);
  eq('test("z")', 'aaa', [false]);
  eq('ltrimstr("ab")', 'abc', ['c']);
  eq('startswith("he")', 'hello', [true]);
  eq('endswith("lo")', 'hello', [true]);
  eq('sub("a"; "b")', 'aaa', ['baa']);
  eq('gsub("a"; "b")', 'aaa', ['bbb']);
  eq('capture("(?<x>[0-9]+)")', 'abc123', [{ x: '123' }]);
  eq('tostring', 42, ['42']);
  eq('tonumber', '42', [42]);
  eq('tojson', [1, 2], ['[1,2]']);
  eq('fromjson', '[1,2]', [[1, 2]]);
  eq('explode', 'ab', [[97, 98]]);
  eq('implode', [97, 98], ['ab']);
});

test('arithmetic and math', () => {
  eq('1 - 2', null, [-1]);
  eq('2 * 3', null, [6]);
  eq('7 / 2', null, [3.5]);
  eq('7 % 3', null, [1]);
  eq('floor', 3.7, [3]);
  eq('sqrt', 9, [3]);
  eq('range(3)', null, [0, 1, 2]);
  eq('range(1; 4)', null, [1, 2, 3]);
  eq('[range(0; 10; 3)]', null, [[0, 3, 6, 9]]);
  eq('-5 | fabs', null, [5]);
});

test('variables, def, reduce, foreach', () => {
  eq('.a as $x | $x + 1', { a: 4 }, [5]);
  eq('. as {$a, $b} | $a + $b', { a: 1, b: 2 }, [3]);
  eq('def inc: . + 1; inc', 4, [5]);
  eq('def add($x): . + $x; add(10)', 5, [15]);
  eq('def twice(f): f | f; twice(. + 1)', 1, [3]);
  eq('reduce .[] as $x (0; . + $x)', [1, 2, 3, 4], [10]);
  eq('[foreach .[] as $x (0; . + $x)]', [1, 2, 3], [[1, 3, 6]]);
  eq('[foreach .[] as $x (0; . + $x; . * 2)]', [1, 2, 3], [[2, 6, 12]]);
});

test('assignment', () => {
  eq('.a = 5', { a: 1 }, [{ a: 5 }]);
  eq('.a |= . + 1', { a: 1 }, [{ a: 2 }]);
  eq('.a.b = 2', { a: {} }, [{ a: { b: 2 } }]);
  eq('.a += 10', { a: 1 }, [{ a: 11 }]);
  eq('.a //= 7', { a: null }, [{ a: 7 }]);
  eq('.a //= 7', { a: 3 }, [{ a: 3 }]);
});

test('paths, getpath, setpath, del', () => {
  eq('getpath(["a", 0])', { a: [42] }, [42]);
  eq('setpath(["a", "b"]; 9)', { a: {} }, [{ a: { b: 9 } }]);
  eq('del(.a)', { a: 1, b: 2 }, [{ b: 2 }]);
  eq('delpaths([["a"]])', { a: 1, b: 2 }, [{ b: 2 }]);
  eq('paths', { a: { b: 1 } }, [[[], ['a'], ['a', 'b']]]);
  eq('leaf_paths', { a: { b: 1 } }, [[['a', 'b']]]);
  eq('walk(if type == "number" then . + 1 else . end)', { a: 1, b: [2] }, [{ a: 2, b: [3] }]);
  eq('[.. | numbers]', { a: 1, b: [2, 'x'] }, [[1, 2]]);
});

test('first, last, limit, any, all', () => {
  eq('first', [5, 6], [5]);
  eq('last', [5, 6], [6]);
  eq('[limit(2; .[])]', [1, 2, 3, 4], [[1, 2]]);
  eq('any(. > 2)', [1, 3], [true]);
  eq('all(. > 2)', [1, 3], [false]);
  eq('isempty(empty)', null, [true]);
  eq('[1, 2] | first(.[] | select(. > 1))', null, [2]);
});

test('format and dates', () => {
  eq('@base64', 'hi', ['aGk=']);
  eq('@uri', 'a b', ['a%20b']);
  eq('now | type', null, ['number']);
  eq('[0 | gmtime]', null, [[[1970, 0, 1, 0, 0, 0, 4, 0]]]);
  eq('env | type', null, ['object']);
});

test('null input and slurp via API', () => {
  eq('1 + 2', null, [3], { nullInput: true });
  eq('.', [1, 2, 3], [[1, 2, 3]]);
  eq('[.[] | . * 2]', [1, 2], [[2, 4]]);
});
