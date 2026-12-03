import test from 'node:test';
import assert from 'node:assert/strict';
import { cadenceBindingEdits } from '../src/utils/psalmodyDisplay.js';

function bind(text, continuation) {
  const offsets = new Set(continuation == null ? [] : [continuation]);
  const edits = cadenceBindingEdits(text, offsets);
  return text.split('').map((ch, index) => edits.get(index) ?? ch).join('');
}
test('ordinary signs attach to previous word including punctuation', () => {
  assert.equal(bind('войска, * далей † канец'), 'войска,\u00a0\u2060* далей\u00a0\u2060† канец');
});
test('continuation dagger binds forward and retains original preceding dagger', () => {
  const text = 'мая. † † Пан';
  assert.equal(bind(text, text.lastIndexOf('†')), 'мая.\u00a0\u2060† †\u2060\u00a0\u2060Пан');
});
test('standalone leading continuation binds to its next word', () => {
  const expected = '†\u2060\u00a0\u2060Пан';
  assert.equal(bind('† Пан', 0), expected);
  assert.equal(bind('†Пан', 0), expected);
  assert.equal(bind(expected, 0), expected);
});

test('binding handles source newlines, missing spaces and repeated rendering', () => {
  const expected = 'войска,\u00a0\u2060* далей\u2060† канец';
  assert.equal(bind('войска,\n* далей† канец'), expected);
  assert.equal(bind(expected), expected);
});
