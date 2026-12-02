import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { prayerFeedbackLink, feedbackLocationForRoute, contextFromQuery } from '../src/utils/feedbackContext.js';

const vue = fs.readFileSync(new URL('../src/components/prayers/PrayerView.vue', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../src/styles/prayer-reading.css', import.meta.url), 'utf8');
const drawer = fs.readFileSync(new URL('../src/layouts/default/NavigationDrawer.vue', import.meta.url), 'utf8');

// The block is the shared FeedbackPrompt component; PrayerView passes the hooks.
const usage = vue.match(/<FeedbackPrompt[\s\S]*?\/>/)?.[0] || '';
const component = fs.readFileSync(new URL('../src/components/common/FeedbackPrompt.vue', import.meta.url), 'utf8');
const rule = (sel) => component.match(new RegExp(`\n${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] || '';

test('prayer report block: prompt text, flag icon, compact action, same data-test hook', () => {
  assert.match(usage, /class="prayer-report"/);
  assert.match(usage, /\sreader\s/);
  assert.match(usage, /:to="feedbackTo"/);
  assert.match(usage, /label-id="prayer-report-label"/);
  assert.match(usage, /action-test="prayer-report-error"/);
  assert.match(component, /default: 'Заўважылі памылку ў тэксце\?'/);
  assert.match(component, /<PhFlag[^>]*aria-hidden="true"/);
  assert.match(component, /<span>Паведаміць<\/span>/);
  assert.match(component, /:aria-describedby="labelId \|\| undefined"/);
  assert.ok(!/fixed|sticky/.test(rule('.feedback-prompt')));
  assert.ok(!/prayer-report__/.test(css), 'no second set of styles in the reader sheet');
});

test('prayer report styles: thin rule, wrapping, touch target, no overflow, visible focus', () => {
  assert.match(rule('.feedback-prompt'), /border-top:\s*1px solid/);
  assert.match(rule('.feedback-prompt--reader'), /border-color:\s*var\(--reader-border\)/);
  assert.match(rule('.feedback-prompt__action'), /min-height:\s*42px/);
  assert.match(rule('.feedback-prompt__text'), /overflow-wrap:\s*anywhere/);
  assert.match(component, /\.feedback-prompt__action:focus-visible\s*\{\s*outline:\s*2px solid/);
});

test('footer link keeps prayer context: id, title, kind, return path', () => {
  const route = { name: 'PrayerView', path: '/prayer/abc-1', params: { id: 'abc-1' }, query: {} };
  const link = prayerFeedbackLink(route, ' Ойча наш ');
  assert.equal(link.name, 'Feedback');
  assert.deepEqual(link.query, { ctx_kind: 'prayer', ctx_id: 'abc-1', ctx_path: '/prayer/abc-1', ctx_title: 'Ойча наш' });
  const ctx = contextFromQuery(link.query, { lang: 'be' });
  assert.deepEqual({ kind: ctx.kind, id: ctx.id, title: ctx.title, path: ctx.path }, { kind: 'prayer', id: 'abc-1', title: 'Ойча наш', path: '/prayer/abc-1' });
});

test('footer link matches the side-menu location apart from the title', () => {
  const route = { name: 'PrayerView', path: '/prayer/abc-1', params: { id: 'abc-1' }, query: { lang: 'la' } };
  const { ctx_title, ...rest } = prayerFeedbackLink(route, 'T').query;
  assert.equal(ctx_title, 'T');
  assert.deepEqual(rest, feedbackLocationForRoute(route).query);
  // the return path never carries the query string (Mass language etc. stay private to the route)
  assert.ok(!rest.ctx_path.includes('?'));
});

test('footer link degrades safely: unsafe id dropped, no title, unknown route', () => {
  const bad = prayerFeedbackLink({ name: 'PrayerView', path: '/prayer/x', params: { id: '<x>' } }, '');
  assert.equal(bad.query.ctx_kind, 'prayer');
  assert.equal(bad.query.ctx_id, undefined);
  assert.equal(bad.query.ctx_title, undefined);
  const other = prayerFeedbackLink({ name: 'Elsewhere', path: '/x', params: { id: 'a1' } }, 'T');
  assert.deepEqual(other.query, { ctx_kind: 'prayer', ctx_id: 'a1', ctx_title: 'T' });
});

test('side-menu entry stays untouched', () => {
  assert.match(drawer, /Памылка ў тэксце/);
  assert.match(drawer, /feedbackLocationForRoute\(route\)/);
});
