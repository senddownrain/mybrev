import test from 'node:test';
import assert from 'node:assert/strict';
import { findIncompatibilities } from '../scripts/check-browser-compat.mjs';

const problems = (code, file) => findIncompatibilities(code, file).map(({ problem }) => problem);

test('lookbehind is found in literals, constructor strings and templates', () => {
  for (const code of ['/(?<=a)b/', 'new RegExp("(?<!a)b")', 'const x = 1; new RegExp(`(?<=a)${x}`)']) {
    assert.deepEqual(problems(code), ['regex lookbehind (Safari 16.4)'], code);
  }
  assert.deepEqual(problems('/(?<name>a)(?=b)/u; "a?<=b"'), []);
});

test('newer methods and syntax are found', () => {
  assert.deepEqual(problems('a.isWellFormed(); AbortSignal.timeout(1); class A { static { } }'),
    ['isWellFormed()', 'AbortSignal.timeout()', 'class static block (Safari 16.4)']);
  assert.deepEqual(problems('config.timeout(1); promises.any(); ({ isWellFormed: 1 })'), []);
});

test('only the Vue vendor chunk may wrap the newer array methods', () => {
  assert.deepEqual(problems('a.toSorted()', 'assets/vendor-vue-abc.js'), []);
  assert.deepEqual(problems('a.toSorted()', 'assets/index-abc.js'), ['toSorted()']);
});
