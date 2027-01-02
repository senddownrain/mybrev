<template>
  <v-container class="editor">
    <v-btn variant="text" rounded="pill" prepend-icon="mdi-arrow-left" class="text-none mb-2" :to="{ name: 'AdminBiblePlans' }">Усе планы</v-btn>
    <v-progress-linear v-if="loading" indeterminate />
    <v-alert v-if="message" :type="message.type" variant="tonal" class="mb-3" closable role="status" @click:close="message = null">{{ message.text }}</v-alert>

    <template v-if="plan">
      <h1>{{ plan.title || 'Новы план' }}</h1>
      <p class="muted" data-test="plan-status">
        {{ published ? `Апублікаваны, рэдакцыя ${published.revision}` : 'Не апублікаваны' }}
        <template v-if="pending"> · {{ pending.releaseId ? 'перададзены на публікацыю' : pending.review ? 'гатовы да публікацыі' : 'чарнавік захаваны' }}</template>
        <template v-if="dirty"> · ёсць незахаваныя змены</template>
      </p>
      <v-alert v-if="stale" type="warning" variant="tonal" class="mb-3">Апублікаваны план змяніўся пасля гэтага чарнавіка. Параўнайце іх: захаванне заменіць апублікаваны змест вашым.</v-alert>

      <section class="panel" aria-label="Агульныя звесткі">
        <h2>Агульныя звесткі</h2>
        <v-text-field v-if="isNew" v-model="plan.id" label="Ідэнтыфікатар (лацінскія літары, лічбы, злучок)" hint="Пасля захавання яго нельга змяніць" persistent-hint v-bind="field" :error-messages="idError" class="mb-3" />
        <v-text-field v-model="plan.title" label="Назва" v-bind="field" hide-details class="mb-3" />
        <v-textarea v-model="plan.description" label="Апісанне" rows="2" auto-grow v-bind="field" hide-details class="mb-3" />
        <v-select v-model="plan.kind" :items="KINDS" label="Від плана" v-bind="field" hide-details />
      </section>

      <section v-if="plan.kind !== 'cyclic'" class="panel" aria-label="Стварыць дні аўтаматычна">
        <h2>Стварыць дні з кніг</h2>
        <div class="generate">
          <v-autocomplete v-model="chosen" :items="books" multiple chips closable-chips label="Кнігі, у гэтым парадку" v-bind="field" hide-details />
          <v-text-field v-model.number="perDay" type="number" min="1" max="32" label="Раздзелаў на дзень" v-bind="field" hide-details />
          <v-btn variant="tonal" class="text-none" :disabled="!chosen.length || !(perDay >= 1 && perDay <= 32)" @click="generate">Размеркаваць</v-btn>
        </div>
      </section>

      <section class="panel" aria-label="Дні">
        <div class="panel__head">
          <h2>{{ plan.kind === 'cyclic' ? 'Пазіцыі закладак' : daysCount(plan.days.length) }}</h2>
          <v-btn v-if="plan.kind !== 'cyclic'" size="small" variant="tonal" rounded="pill" prepend-icon="mdi-plus" class="text-none" data-test="add-day" @click="addDay">Дадаць дзень</v-btn>
        </div>
        <div class="day-nav">
          <v-btn icon="mdi-chevron-left" size="small" variant="text" :disabled="!at" aria-label="Папярэдні дзень" @click="at -= 1" />
          <v-autocomplete v-model="at" :items="dayItems" label="Дзень" v-bind="field" hide-details />
          <v-btn icon="mdi-chevron-right" size="small" variant="text" :disabled="at >= plan.days.length - 1" aria-label="Наступны дзень" @click="at += 1" />
        </div>
        <template v-if="day">
          <p v-if="plan.kind === 'cyclic'">Закладка {{ day.id.split('-')[0].slice(1) }} · {{ day.id }}</p>
          <div v-else class="actions">
            <v-text-field :model-value="at + 1" type="number" min="1" :max="plan.days.length" label="Месца ў плане" v-bind="field" hide-details class="place" @change="(event) => moveDay(Number(event.target.value) - 1)" />
            <v-btn variant="text" class="text-none" @click="copyDay">Паўтарыць дзень</v-btn>
            <v-btn variant="text" color="error" class="text-none" :disabled="plan.days.length === 1" @click="removeDay">Выдаліць дзень</v-btn>
          </div>
          <v-text-field :model-value="day.title" label="Назва дня (неабавязкова)" v-bind="field" hide-details class="mb-3" @update:model-value="(value) => setDay({ title: value })" />
          <v-textarea :model-value="day.before" label="Уступ перад чытаннем" rows="2" auto-grow v-bind="field" hide-details class="mb-3" @update:model-value="(value) => setDay({ before: value })" />
          <h3>Чытанні</h3>
          <p v-if="day.rest">Дзень адпачынку</p>
          <PlanReadings v-else :readings="day.readings" :corpus="corpus" @update="(readings) => replaceDay(setReadings(day, readings))" />
          <template v-if="!day.rest && plan.kind !== 'cyclic'">
          <h3>Групы чытанняў</h3>
          <div v-for="(group, index) in day.groups ?? []" :key="index" class="group">
            <v-select :model-value="group.kind" :items="GROUPS" label="Група" v-bind="field" hide-details @update:model-value="(kind) => setGroup(index, { ...group, kind })" />
            <v-text-field :model-value="group.count" type="number" min="1" label="Колькі чытанняў" v-bind="field" hide-details @update:model-value="(count) => setGroup(index, { ...group, count: Number(count) })" />
            <v-btn icon="mdi-close" size="small" variant="text" :aria-label="`Прыбраць групу ${index + 1}`" @click="setGroup(index, null)" />
          </div>
          <v-btn size="small" variant="text" class="text-none mb-3" prepend-icon="mdi-plus" @click="setGroup(day.groups?.length ?? 0, { kind: 'oldTestament', count: 1 })">Дадаць групу</v-btn>
          </template>
          <v-textarea v-for="[name, label] in AFTER" :key="name" :model-value="day[name]" :label="label" rows="2" auto-grow v-bind="field" hide-details class="mb-3" @update:model-value="(value) => setDay({ [name]: value })" />
          <v-btn variant="tonal" class="text-none" :aria-expanded="previewing" data-test="toggle-preview" @click="previewing = !previewing">{{ previewing ? 'Схаваць перадпрагляд' : 'Паглядзець дзень як чытач' }}</v-btn>
          <PlanDayPreview v-if="previewing" :day="day" :number="at + 1" />
        </template>
      </section>

      <section class="panel" :class="{ 'panel--review': blockers.length }" aria-label="Праверка">
        <h2>Праверка</h2>
        <p v-if="published" class="muted">{{ diffText(published, tidy) }}</p>
        <p v-if="!check">Правяраем…</p>
        <template v-else>
          <p v-if="!blockers.length" data-test="plan-valid">Усе спасылкі ёсць у абодвух перакладах.</p>
          <ul v-else data-test="plan-issues">
            <li v-for="(item, index) in blockers.slice(0, 30)" :key="index">
              <button v-if="dayOf(item) !== null" type="button" @click="at = dayOf(item)">{{ issueText(item, tidy) }}</button>
              <template v-else>{{ issueText(item, tidy) }}</template>
            </li>
          </ul>
          <template v-if="!blockers.length">
            <p v-if="check.verified.length" class="muted">Прапушчаныя ў беларускім выданні нумары вершаў ужо звераны: {{ check.verified.length }}.</p>
            <v-checkbox v-for="gap in check.gaps" :key="gapId(gap)" v-model="approvedGaps" :value="gapId(gap)" density="compact" hide-details :label="`${gap.version === 'ru' ? 'Рускі' : 'Беларускі'} пераклад, ${bookName(gap.bookId, gap.version)} ${verseRange(gap)}: нумара няма і ў друкаванай кнізе`" />
            <v-checkbox v-if="repeats && plan.kind !== 'thematic'" v-model="approvedRepeats" density="compact" hide-details :label="`Паўторы ўрыўкаў наўмысныя (${repeats})`" />
            <v-checkbox v-model="proofread" density="compact" hide-details data-test="proofread" label="План вычытаны цалкам: чытанні, уступы, разважанні і пытанні" />
          </template>
        </template>
      </section>

      <div class="actions">
        <v-btn variant="tonal" rounded="pill" class="text-none" :loading="busy" :disabled="locked || !canSave || (!dirty && !(pending && pending.review))" data-test="save-draft" @click="save(false)">Захаваць чарнавік</v-btn>
        <v-btn color="primary" variant="flat" rounded="pill" class="text-none" :loading="busy" :disabled="locked || !canSave || !ready" data-test="save-ready" @click="save(true)">Падрыхтаваць да публікацыі</v-btn>
        <v-btn variant="text" class="text-none" @click="downloadJson(`${plan.id || 'plan'}.json`, tidy)">Экспарт</v-btn>
      </div>
      <p v-if="locked" class="muted">План перададзены на публікацыю. Правіць яго можна будзе пасля выніку.</p>

      <section v-if="versions.length" class="panel mt-4" aria-label="Папярэднія рэдакцыі">
        <h2>Папярэднія рэдакцыі</h2>
        <div v-for="row in versions" :key="row.planSha256" class="panel__head">
          <span>Рэдакцыя {{ row.revision }}, {{ formatDate(row.publishedAt) }}</span>
          <v-btn variant="text" class="text-none" :disabled="busy || locked" @click="openVersion(row)">Вярнуць гэты змест</v-btn>
        </div>
      </section>
    </template>
  </v-container>
</template>

<script setup>
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { isId } from '../../../shared/bible-plans/profile.mjs';
import PlanDayPreview from '@/components/admin/biblePlans/PlanDayPreview.vue';
import PlanReadings from '@/components/admin/biblePlans/PlanReadings.vue';
import { BIBLE_BOOKS } from '@/constants/bible';
import { loadCorpus, readCatalog, readPlans, stagePlans } from '@/services/biblePlansService';
import { editorialErrorMessage } from '@/services/editorialService';
import { planOf, planSha } from '@/utils/biblePlans/changes.mjs';
import {
  checkPlan, daysCount, diffText, downloadJson, generateDays, issueText, moveItem, newDay, newPlan, nextRevision, samePlan, setReadings, tidyPlan, verseRange,
} from '@/utils/biblePlans/editor.mjs';
import moment from '@/utils/moment-be';

const route = useRoute();
const router = useRouter();
const field = { variant: 'outlined', density: 'compact' };
const KINDS = [{ value: 'cyclic', title: 'Восем закладак' }, { value: 'thematic', title: 'Тэматычны' }, { value: 'sequential', title: 'Паслядоўнае чытанне' }];
const GROUPS = [{ value: 'oldTestament', title: 'Стары Запавет' }, { value: 'wisdom', title: 'Кнігі мудрасці' }, { value: 'newTestament', title: 'Новы Запавет' }];
const AFTER = [['after', 'Разважанне пасля чытання'], ['question', 'Пытанне'], ['prayer', 'Малітва']];
const books = BIBLE_BOOKS.bel.map(({ id, name }) => ({ value: id, title: name }));

const corpus = shallowRef(null);
const plan = ref(null);
const published = shallowRef(null);
const pending = shallowRef(null);
const releases = shallowRef([]);
const history = shallowRef([]);
const taken = shallowRef(new Set());
const baseline = shallowRef(null);
const stale = ref(false);
const isNew = ref(false);
const loading = ref(true);
const busy = ref(false);
const message = ref(null);
const at = ref(0);
const previewing = ref(false);
const chosen = ref([]);
const perDay = ref(3);
const check = shallowRef(null);
const approvedGaps = ref([]);
const approvedRepeats = ref(false);
const proofread = ref(false);

const day = computed(() => plan.value?.days[at.value]);
const dayItems = computed(() => plan.value.days.map(({ id, title }, index) => ({ value: index, title: `${plan.value.kind === 'cyclic' ? id : index + 1}${title ? `. ${title}` : ''}` })));
/** The exact plan that would be saved, with the revision its content needs. */
const tidy = computed(() => {
  if (!plan.value) return null;
  const next = tidyPlan(plan.value);
  return { ...next, revision: nextRevision(next, published.value, history.value) };
});
const dirty = computed(() => Boolean(tidy.value) && !samePlan(tidy.value, baseline.value));
const locked = computed(() => Boolean(pending.value?.releaseId));
const idError = computed(() => {
  const id = plan.value?.id;
  if (!isNew.value || !id) return '';
  if (!isId(id) || id === 'new') return 'Патрэбны лацінскія літары, лічбы і злучок, першая літара.';
  return taken.value.has(id) ? 'Такі план ужо ёсць або быў апублікаваны.' : '';
});
const canSave = computed(() => Boolean(plan.value?.id) && !idError.value);
const blockers = computed(() => check.value?.issues.filter(({ severity }) => severity === 'blocker') ?? []);
const repeats = computed(() => check.value?.report.plans?.[0]?.coverage?.repeats.length ?? 0);
const gapId = ({ version, bookId, chapter, firstVerse, lastVerse }) => [version, bookId, chapter, firstVerse, lastVerse].join('/');
const ready = computed(() => Boolean(check.value) && !blockers.value.length && proofread.value
  && check.value.gaps.every((gap) => approvedGaps.value.includes(gapId(gap)))
  && (!repeats.value || plan.value.kind === 'thematic' || approvedRepeats.value));
const versions = computed(() => {
  const seen = new Set();
  return releases.value.flatMap(({ plans, catalogSha, publishedAt }) => (plans ?? []).filter(({ planId }) => planId === plan.value?.id)
    .map((row) => ({ ...row, catalogSha, publishedAt }))).reverse().filter(({ planSha256 }) => !seen.has(planSha256) && seen.add(planSha256))
    .filter(({ revision }) => revision !== published.value?.revision).reverse().slice(0, 10);
});

const bookName = (id, version) => BIBLE_BOOKS[version].find((book) => book.id === id)?.name ?? id;
const formatDate = (value) => (value?.toDate ? moment(value.toDate()).format('D MMMM YYYY') : '');
const dayOf = ({ path }) => { const found = /\/days\/(\d+)/u.exec(path ?? ''); return found ? Number(found[1]) : null; };

// Any edit takes the confirmation back: it is about exactly the text on the screen.
let timer;
let turn = 0;
watch(() => JSON.stringify(tidy.value), () => {
  if (!tidy.value || !corpus.value) return;
  proofread.value = false;
  check.value = null;
  clearTimeout(timer);
  const mine = ++turn;
  timer = setTimeout(async () => {
    const result = await checkPlan(tidy.value, corpus.value);
    if (mine === turn) check.value = result;
  }, 300);
});

const replaceDay = (next) => { plan.value.days = plan.value.days.map((row, index) => (index === at.value ? next : row)); };
const setDay = (values) => replaceDay({ ...day.value, ...values });
function setGroup(index, group) {
  const groups = [...day.value.groups ?? []];
  groups.splice(index, 1, ...(group ? [group] : []));
  setDay({ groups });
}
function addDay() {
  plan.value.days = [...plan.value.days, newDay(plan.value.days)];
  at.value = plan.value.days.length - 1;
}
function copyDay() {
  const next = { ...JSON.parse(JSON.stringify(day.value)), id: newDay(plan.value.days).id };
  plan.value.days = [...plan.value.days.slice(0, at.value + 1), next, ...plan.value.days.slice(at.value + 1)];
  at.value += 1;
}
function moveDay(to) {
  if (!Number.isInteger(to) || to < 0 || to >= plan.value.days.length) return;
  plan.value.days = moveItem(plan.value.days, at.value, to);
  at.value = to;
}
function removeDay() {
  if (!window.confirm(`Выдаліць дзень ${at.value + 1} разам з яго тэкстамі?`)) return;
  plan.value.days = plan.value.days.filter((_, index) => index !== at.value);
  at.value = Math.min(at.value, plan.value.days.length - 1);
}
function generate() {
  const { days, lost } = generateDays(chosen.value, perDay.value, corpus.value, plan.value.days);
  const texts = plan.value.days.filter((row) => ['title', 'before', 'after', 'question', 'prayer'].some((name) => row[name])).length;
  const notes = [`Будзе ${daysCount(days.length)}. Чытанні ва ўсіх днях заменяцца.`,
    texts && `Тэксты ёсць у днях: ${texts}. Яны застануцца на сваіх месцах, але побач будуць іншыя чытанні.`,
    lost.length && `Дні з тэкстамі, якія знікнуць: ${lost.length}.`].filter(Boolean);
  if (!window.confirm(notes.join('\n'))) return;
  plan.value.days = days;
  at.value = 0;
}

function open(value) {
  plan.value = JSON.parse(JSON.stringify(value));
  at.value = Math.min(at.value, value.days.length - 1);
}

async function load(id) {
  loading.value = true;
  try {
    const [index, state] = await Promise.all([loadCorpus(), readPlans()]);
    corpus.value = index;
    releases.value = state.releases;
    history.value = state.history;
    taken.value = new Set([...state.changes.keys(), ...state.history.map(({ planId }) => planId)]);
    const find = (planId) => state.catalog?.plans.find((row) => row.id === planId) ?? null;
    isNew.value = id === 'new';
    if (isNew.value) {
      const source = route.query.copy && (planOf(state.changes.get(route.query.copy)) ?? find(route.query.copy));
      open(source ? { ...source, id: '', title: `${source.title} (копія)` } : newPlan(''));
      baseline.value = null;
      return;
    }
    published.value = find(id);
    pending.value = state.changes.get(id) ?? null;
    const saved = planOf(pending.value) ?? published.value;
    if (!saved) { message.value = { type: 'error', text: 'Такога плана няма.' }; return; }
    stale.value = Boolean(pending.value) && (pending.value.before?.planSha256 ?? null) !== (published.value ? await planSha(published.value) : null);
    baseline.value = saved;
    open(saved);
  } catch (error) {
    message.value = { type: 'error', text: editorialErrorMessage(error, 'Не атрымалася загрузіць план. Праверце злучэнне.') };
  } finally { loading.value = false; }
}

async function save(isReady) {
  busy.value = true;
  message.value = null;
  const next = tidy.value;
  try {
    await stagePlans([{ current: published.value, next, ready: isReady, version: pending.value?.version }]);
    baseline.value = next;
    if (isNew.value) await router.replace({ name: 'AdminBiblePlanEditor', params: { id: next.id } });
    await load(next.id);
    message.value = { type: 'success', text: isReady ? 'План гатовы. Апублікуйце яго ў раздзеле «Змены на публікацыю».' : 'Чарнавік захаваны.' };
  } catch (error) {
    message.value = { type: 'error', text: editorialErrorMessage(error) };
  } finally { busy.value = false; }
}

async function openVersion(row) {
  if (dirty.value && !window.confirm('Замяніць незахаваныя змены?')) return;
  busy.value = true;
  try {
    const old = (await readCatalog(row.catalogSha)).plans.find(({ id }) => id === plan.value.id);
    open(old);
    message.value = { type: 'success', text: `Адкрыты змест рэдакцыі ${row.revision}. Праверце яго і падрыхтуйце да публікацыі: гэта будзе новая рэдакцыя.` };
  } catch (error) { message.value = { type: 'error', text: editorialErrorMessage(error) }; } finally { busy.value = false; }
}

onBeforeRouteLeave(() => !dirty.value || window.confirm('Пакінуць старонку без захавання змен?'));
onMounted(() => load(String(route.params.id)));
</script>

<style scoped>
.editor { width: min(100%, 980px); padding: 28px 20px 80px !important; color: var(--nav-on-surface); }
h1 { margin: 0 0 6px; font-size: 1.75rem; line-height: 1.2; overflow-wrap: anywhere; }
.muted { margin: 0 0 12px; color: var(--nav-muted); font-size: .88rem; line-height: 1.5; }
.panel { margin-bottom: 14px; padding: 18px 20px; border: 1px solid var(--nav-border); border-radius: 16px; background: var(--nav-surface); }
.panel--review { border-color: rgb(var(--v-theme-warning)); }
.panel h2 { margin: 0 0 12px; font-size: 1.05rem; }
.panel h3 { margin: 16px 0 6px; font-size: .95rem; }
.panel ul { margin: 0; padding-left: 18px; line-height: 1.6; }
.panel li button { color: inherit; font: inherit; text-align: left; text-decoration: underline; }
.panel__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.generate { display: grid; grid-template-columns: 2fr 1fr auto; align-items: center; gap: 10px; }
.day-nav { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 6px; }
.group { display: grid; grid-template-columns: 2fr 1fr auto; align-items: center; gap: 8px; margin-bottom: 8px; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 14px 0; }
.place { flex: 0 0 130px; }
@media (max-width: 600px) { .panel { padding: 14px; } .generate { grid-template-columns: 1fr; } }
</style>
