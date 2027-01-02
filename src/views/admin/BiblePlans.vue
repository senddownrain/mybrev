<template>
  <v-container class="plans">
    <h1>Біблійныя планы</h1>
    <p class="muted mb-4">Планы чытання Бібліі для праграм на Android і iOS. Праўкі бачныя толькі тут, пакуль вы не апублікуеце іх у раздзеле <router-link :to="{ name: 'AdminEditorialChanges' }">«Змены на публікацыю»</router-link>.</p>
    <v-progress-linear v-if="loading" indeterminate />
    <v-alert v-if="message" :type="message.type" variant="tonal" class="mb-4" closable role="status" @click:close="message = null">{{ message.text }}</v-alert>

    <template v-if="state">
      <div class="actions">
        <v-btn color="primary" variant="flat" rounded="pill" class="text-none" prepend-icon="mdi-plus" :to="{ name: 'AdminBiblePlanEditor', params: { id: 'new' } }">Новы план</v-btn>
        <v-btn variant="tonal" rounded="pill" class="text-none" @click="fileInput.click()">Імпарт з файла</v-btn>
        <v-btn v-if="legacyDev" :loading="checking" variant="tonal" @click="checkPackage()">Каталог DEV v2</v-btn>
        <v-btn v-if="legacyDev" variant="tonal" class="text-none" @click="previewLegacy">Чарнавікі BIBLE-08</v-btn>
        <v-btn v-if="missingBundled.length" variant="tonal" rounded="pill" class="text-none" :loading="busy" data-test="import-bundled" @click="importBundled">Узяць планы з праграмы ({{ missingBundled.length }})</v-btn>
        <v-btn v-if="rows.length" variant="text" class="text-none" @click="exportAll">Экспарт</v-btn>
        <input ref="fileInput" type="file" accept="application/json,.json" hidden data-test="import-file" @change="readFile">
      </div>

      <section v-if="legacyDev && channel" class="panel" aria-label="DEV v2">
        <h2>DEV v2 · {{ channel.seq }}</h2>
        <div v-for="entry in channel.entries" :key="entry.id" class="row">
          <span class="row__main">{{ entry.title }} · r{{ entry.revision }}</span>
          <v-btn variant="text" :disabled="checking" @click="checkPackage(entry.id)">Праверыць пакет</v-btn>
        </div>
        <p v-if="verified" role="status">{{ verified.title }} · Правераны ўсе дні ({{ verified.days.length }}) і SHA-256 усіх частак.</p>
      </section>

      <section v-if="incoming" class="panel" aria-label="Імпарт" data-test="import-diff">
        <h2>Што зменіць файл</h2>
        <ul>
          <li v-for="item in incoming" :key="item.next.id"><strong>{{ item.next.title }}</strong>: {{ item.text }}</li>
        </ul>
        <p class="muted">Планы захаваюцца як чарнавікі. Перад публікацыяй адкрыйце і вычытайце кожны.</p>
        <div class="actions">
          <v-btn color="primary" variant="flat" class="text-none" :loading="busy" :disabled="!incoming.some(({ changed }) => changed)" data-test="import-confirm" @click="confirmImport">Захаваць як чарнавікі</v-btn>
          <v-btn variant="text" class="text-none" @click="incoming = null">Скасаваць</v-btn>
        </div>
      </section>

      <p v-if="!rows.length" class="muted">Планаў яшчэ няма. Стварыце новы або вазьміце тыя, што ўжо ёсць у праграме.</p>
      <ol class="list">
        <li v-for="(row, index) in rows" :key="row.id" class="panel" data-test="plan-row">
          <div class="row">
            <div class="row__main">
              <h2><router-link :to="{ name: 'AdminBiblePlanEditor', params: { id: row.id } }">{{ row.plan.title || row.id }}</router-link></h2>
              <p class="muted">{{ row.plan.kind === 'cyclic' ? 'Бестэрміновы план' : daysCount(row.plan.days.length) }} · {{ row.status }}</p>
            </div>
            <v-btn icon="mdi-arrow-up" size="small" variant="text" :disabled="busy || !index" :aria-label="`${row.plan.title}: вышэй`" @click="reorder(index, -1)" />
            <v-btn icon="mdi-arrow-down" size="small" variant="text" :disabled="busy || index === rows.length - 1" :aria-label="`${row.plan.title}: ніжэй`" @click="reorder(index, 1)" />
          </div>
          <div class="season">
            <v-text-field v-model="seasons[row.id].from" label="Прапаноўваць першым з (ММ-ДД)" placeholder="12-28" variant="outlined" density="compact" hide-details />
            <v-text-field v-model="seasons[row.id].through" label="па (ММ-ДД)" placeholder="01-07" variant="outlined" density="compact" hide-details />
          </div>
          <div class="actions">
            <v-btn variant="text" class="text-none" :to="{ name: 'AdminBiblePlanEditor', params: { id: 'new' }, query: { copy: row.id } }">Стварыць копію</v-btn>
            <v-btn v-if="row.change && !row.change.releaseId" variant="text" class="text-none" :disabled="busy" @click="discard(row.change, row.plan.title)">{{ row.live ? 'Скасаваць праўкі' : 'Выдаліць чарнавік' }}</v-btn>
            <v-btn v-if="row.live && !row.change" variant="text" color="error" class="text-none" :disabled="busy" @click="archive(row)">У архіў</v-btn>
          </div>
        </li>
      </ol>
      <div v-if="orderDirty || orderPending" class="actions">
        <v-btn v-if="orderDirty" color="primary" variant="flat" class="text-none" :loading="busy" :disabled="!seasonsValid" data-test="save-order" @click="saveOrder">Захаваць парадак і час</v-btn>
        <span v-if="!seasonsValid" class="muted" role="alert">Дату пішыце як ММ-ДД і запаўняйце абодва полі.</span>
        <span v-else-if="orderPending && !orderDirty" class="muted">Новы парадак чакае публікацыі.</span>
        <v-btn v-if="orderPending && !orderPending.releaseId" variant="text" class="text-none" :disabled="busy" @click="discard(orderPending, 'Парадак і час планаў')">Скасаваць новы парадак</v-btn>
      </div>

      <section v-if="archived.length" class="panel" aria-label="Архіў">
        <h2>Архіў</h2>
        <p class="muted">Тыя, хто ўжо чытае такі план, працягваюць яго ў сваёй праграме.</p>
        <div v-for="row in archived" :key="row.id" class="row">
          <p class="row__main">{{ row.title }}</p>
          <v-btn variant="text" class="text-none" :disabled="busy" @click="restore(row)">Вярнуць</v-btn>
        </div>
      </section>
    </template>
  </v-container>
</template>

<script setup>
import { computed, onMounted, reactive, ref, shallowRef } from 'vue';
import { discardChanges, editorialErrorMessage } from '@/services/editorialService';
import { readCatalog, readPlans, stageOrder, stagePlans } from '@/services/biblePlansService';
import { emptyCatalog, PLAN_ORDER, planOf } from '@/utils/biblePlans/changes.mjs';
import { daysCount, diffText, downloadJson, moveItem, nextRevision, plansFromFile, samePlanContent } from '@/utils/biblePlans/editor.mjs';
import bundled from '../../../shared/bible-plans/bundled-catalog.json';

const state = shallowRef(null);
const loading = ref(true);
const busy = ref(false);
const message = ref(null);
const incoming = shallowRef(null);
const fileInput = ref(null);
const order = ref([]);
const seasons = reactive({});

const live = computed(() => new Map((state.value?.catalog?.plans ?? []).map((plan) => [plan.id, plan])));
const changes = computed(() => state.value?.changes ?? new Map());
const orderPending = computed(() => changes.value.get(PLAN_ORDER));
const missingBundled = computed(() => bundled.plans.filter(({ id }) => !live.value.has(id) && !changes.value.has(id) && !archived.value.some((row) => row.id === id)));

function statusOf(change, plan) {
  if (change?.releaseId) return 'перададзены на публікацыю';
  if (change?.action === 'delete') return 'пойдзе ў архіў пасля публікацыі';
  if (change) return `${change.review ? 'гатовы да публікацыі' : 'чарнавік'}${plan ? ', апублікавана папярэдняя рэдакцыя' : ''}`;
  return `апублікаваны, рэдакцыя ${plan.revision}`;
}
const rows = computed(() => order.value.map((id) => {
  const [change, published] = [changes.value.get(id), live.value.get(id)];
  return { id, change, live: published, plan: planOf(change) ?? published, status: statusOf(change, published) };
}).filter(({ plan }) => plan));

/** Plans that were public and are not in the current catalog. */
const archived = computed(() => {
  const found = new Map();
  for (const release of state.value?.releases ?? []) {
    for (const { planId } of release.plans ?? []) {
      if (!found.has(planId) && !live.value.has(planId) && !changes.value.has(planId)) {
        found.set(planId, { id: planId, catalogSha: release.catalogSha, title: bundled.plans.find(({ id }) => id === planId)?.title ?? planId });
      }
    }
  }
  return [...found.values()];
});

const baseline = computed(() => ({
  order: orderPending.value?.order ?? [...live.value.keys()],
  recommendations: orderPending.value?.recommendations ?? state.value?.catalog?.recommendations ?? [],
}));
const wantedSeasons = computed(() => order.value.filter((id) => seasons[id]?.from || seasons[id]?.through)
  .map((id) => ({ planId: id, from: seasons[id].from.trim(), through: seasons[id].through.trim() })));
const seasonsValid = computed(() => wantedSeasons.value.every(({ from, through }) => [from, through].every((value) => /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/u.test(value))));
const placed = computed(() => [...baseline.value.order, ...order.value.filter((id) => !baseline.value.order.includes(id))].filter((id) => order.value.includes(id)));
const orderDirty = computed(() => JSON.stringify(order.value) !== JSON.stringify(placed.value)
  || JSON.stringify([...wantedSeasons.value].sort(byPlan)) !== JSON.stringify([...baseline.value.recommendations].map(({ planId, from, through }) => ({ planId, from, through })).sort(byPlan)));
const byPlan = (a, b) => a.planId.localeCompare(b.planId);

async function load() {
  loading.value = true;
  try {
    const next = await readPlans();
    const ids = [...(next.changes.get(PLAN_ORDER)?.order ?? []), ...(next.catalog?.plans ?? []).map(({ id }) => id), ...next.changes.keys()].filter((id) => id !== PLAN_ORDER);
    const saved = next.changes.get(PLAN_ORDER)?.recommendations ?? next.catalog?.recommendations ?? [];
    for (const id of ids) seasons[id] = { from: '', through: '', ...saved.find(({ planId }) => planId === id) };
    order.value = [...new Set(ids)];
    state.value = next;
  } catch (error) {
    message.value = { type: 'error', text: editorialErrorMessage(error, 'Не атрымалася загрузіць планы. Праверце злучэнне.') };
  } finally { loading.value = false; }
}
async function run(task, text) {
  busy.value = true;
  message.value = null;
  try {
    await task();
    await load();
    message.value = { type: 'success', text };
  } catch (error) {
    message.value = { type: 'error', text: editorialErrorMessage(error) };
  } finally { busy.value = false; }
}

const reorder = (index, step) => {
  const visible = moveItem(rows.value.map(({ id }) => id), index, index + step);
  order.value = [...visible, ...order.value.filter((id) => !visible.includes(id))];
};
/** A plan that is only a draft is left out: it takes its place when it is published. */
const saveOrder = () => run(() => {
  const known = new Set(rows.value.filter(({ change, live: published }) => change?.action !== 'delete' && (published || change?.review)).map(({ id }) => id));
  return stageOrder(state.value.catalog, order.value.filter((id) => known.has(id)), wantedSeasons.value.filter(({ planId }) => known.has(planId)), orderPending.value?.version);
}, 'Парадак захаваны. Апублікуйце яго ў раздзеле «Змены на публікацыю».');

function discard(change, title) {
  if (!window.confirm(`Скасаваць праўкі «${title}»? Апублікаваны план не зменіцца.`)) return undefined;
  return run(() => discardChanges([change]), 'Праўкі скасаваны.');
}
function archive(row) {
  if (!window.confirm(`Прыбраць «${row.plan.title}» са спіса ў праграме? План можна будзе вярнуць.`)) return undefined;
  return run(() => stagePlans([{ current: row.live, next: null }]), 'План пойдзе ў архіў пасля публікацыі.');
}
const restore = (row) => run(async () => {
  const next = (await readCatalog(row.catalogSha)).plans.find(({ id }) => id === row.id);
  await stagePlans([{ current: null, next }]);
}, 'План вернуты як чарнавік. Адкрыйце яго, праверце і падрыхтуйце да публікацыі.');

/** The texts of these plans are approved and already in the app, byte for byte. */
const importBundled = () => run(async () => {
  const added = missingBundled.value;
  await stagePlans(added.map((next) => ({ current: null, next, ready: true })));
  await stageOrder(state.value.catalog, [...baseline.value.order, ...added.map(({ id }) => id)], baseline.value.recommendations, orderPending.value?.version);
},
  'Планы падрыхтаваны. Апублікуйце іх у раздзеле «Змены на публікацыю».');

const legacyDev = import.meta.env.MODE === 'malitounik-dev';
const channel = shallowRef(null);
const verified = shallowRef(null);
const checking = ref(false);
async function checkPackage(id) {
  if (import.meta.env.MODE !== 'malitounik-dev' || checking.value) return;
  checking.value = true;
  verified.value = null;
  message.value = null;
  try {
    if (id) verified.value = await channel.value.open(id);
    else {
      channel.value = null;
      const { inspectDevChannel } = await import('@/utils/biblePlans/devPackages.mjs');
      channel.value = await inspectDevChannel();
    }
  } catch {
    message.value = { type: 'error', text: 'Не ўдалося загрузіць або праверыць дадзеныя DEV v2.' };
  } finally { checking.value = false; }
}

async function previewLegacy() {
  if (import.meta.env.MODE === 'malitounik-dev') {
    const { default: plans } = await import('../../../docs/bible-plans/08/dev-plans.json');
    previewImport(plans.filter(p => !live.value.has(p.id) && !changes.value.has(p.id)));
  }
}

async function readFile(event) {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  const plans = file.size > 4_000_000 ? null : plansFromFile(await file.text());
  if (!plans) { message.value = { type: 'error', text: 'Гэта не файл біблійных планаў.' }; return; }
  previewImport(plans);
}

function previewImport(plans) {
  message.value = null;
  incoming.value = plans.map((plan) => {
    const [change, current] = [changes.value.get(plan.id), live.value.get(plan.id) ?? null];
    const before = planOf(change) ?? current;
    const next = { ...plan, revision: nextRevision(plan, current, state.value.history) };
    return { next, current, change, changed: !samePlanContent(before, next), text: diffText(before, next) };
  });
}
const confirmImport = () => run(async () => {
  await stagePlans(incoming.value.filter(({ changed }) => changed).map(({ next, current, change }) => ({ next, current, version: change?.version })));
  incoming.value = null;
}, 'Планы захаваны як чарнавікі.');
const exportAll = () => downloadJson('bible-plans.json', { ...emptyCatalog(), plans: rows.value.map(({ plan }) => plan) });

onMounted(load);
</script>

<style scoped>
.plans { width: min(100%, 860px); padding: 28px 20px 80px !important; color: var(--nav-on-surface); }
h1 { margin: 0 0 6px; font-size: 1.75rem; line-height: 1.2; }
h2 { margin: 0; font-size: 1.08rem; line-height: 1.3; overflow-wrap: anywhere; }
h2 a { color: inherit; }
.muted { max-width: 65ch; margin: 0; color: var(--nav-muted); font-size: .9rem; line-height: 1.5; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 14px 0; }
.list { display: grid; gap: 12px; margin: 18px 0; padding: 0; list-style: none; }
.panel { padding: 16px 18px; border: 1px solid var(--nav-border); border-radius: 16px; background: var(--nav-surface); }
.panel .actions { margin: 10px 0 0; }
.panel ul { margin: 10px 0; padding-left: 20px; }
.row { display: flex; align-items: center; gap: 4px; }
.row__main { flex: 1; min-width: 0; }
.season { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-top: 14px; }
</style>
