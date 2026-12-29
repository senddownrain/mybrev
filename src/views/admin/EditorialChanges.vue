<template>
  <v-container class="changes-page">
    <header class="changes-head">
      <h1>Змены на публікацыю</h1>
      <p>Тут захоўваюцца праўкі, якія чытачы яшчэ не бачаць. Пасля публікацыі яны з’явяцца на сайце і ў праграмах без абнаўлення.</p>
    </header>

    <v-alert v-if="message" :type="message.type" variant="tonal" class="mb-5" closable role="status" @click:close="message = null">
      {{ message.text }}
    </v-alert>

    <div v-if="loading" class="changes-loading"><v-progress-circular indeterminate /> <span>Загружаем змены…</span></div>
    <v-alert v-else-if="loadError" type="error" variant="tonal">
      {{ loadError }}
      <template #append><v-btn variant="text" @click="load">Паўтарыць</v-btn></template>
    </v-alert>

    <template v-else>
      <section v-for="release in active" :key="release.id" class="changes-release" :aria-label="`Публікацыя ${release.id}`" data-test="active-release">
        <h2>{{ release.status === 'publishing' ? 'Публікацыя выконваецца' : release.queuedAt ? 'Публікацыя ў чарзе' : 'Перададзена на публікацыю' }}</h2>
        <p>{{ changesCount(release.count) }}, {{ formatDate(release.submittedAt) }}</p>
        <p v-if="release.queuedAt && STEPS[release.step]" data-test="release-step"><strong>{{ STEPS[release.step] }}</strong></p>
        <p v-if="release.queuedAt">Нічога рабіць не трэба. Стан абнаўляецца сам, старонку можна закрыць.</p>
        <p v-else-if="publisher && release.status === 'submitted'">Праверце змены і апублікуйце іх або адклічыце.</p>
        <ol v-else-if="release.status === 'submitted'" class="changes-steps">
          <li>Скапіруйце код публікацыі.</li>
          <li>Адкрыйце <a :href="workflowUrl" target="_blank" rel="noopener">Production Release V2</a>, выберыце галіну <strong>main</strong> і ўстаўце код у поле <strong>content_patch</strong>.</li>
          <li>Праверце план і пацвердзіце выпуск. Стан на гэтай старонцы зменіцца сам пасля публікацыі.</li>
        </ol>
        <p v-else>Калі выпуск спыніўся з памылкай, запусціце той жа выпуск зноў. Змены застануцца тут, пакуль публікацыя не завершыцца.</p>
        <code v-if="!release.queuedAt && !publisher" class="changes-code" data-test="release-code">{{ releaseCode(release.id) }}</code>
        <div class="changes-actions">
          <v-btn v-if="publisher && release.status === 'submitted' && !release.queuedAt" color="primary" variant="flat" class="text-none" :loading="busy" data-test="publish-submitted" @click="publishSubmitted(release)">Апублікаваць</v-btn>
          <v-btn v-else-if="!release.queuedAt" color="primary" variant="flat" class="text-none" @click="copyCode(release.id)">Скапіраваць код</v-btn>
          <v-btn variant="text" class="text-none" :loading="loading" @click="load">Праверыць стан</v-btn>
          <v-btn v-if="release.status === 'submitted'" variant="text" class="text-none" :disabled="busy" @click="withdraw(release)">Адклікаць</v-btn>
        </div>
      </section>

      <section class="changes-section" aria-labelledby="ready-title">
        <div class="changes-section__head">
          <h2 id="ready-title">Падрыхтаваныя</h2>
          <v-btn v-if="ready.length > 1" variant="text" class="text-none" @click="toggleAll">
            {{ selected.length === selectable.length ? 'Зняць выбар' : 'Выбраць усе' }}
          </v-btn>
        </div>
        <p v-if="!ready.length" class="changes-empty">
          Падрыхтаваных змен няма. Адкрыйце малітву, чытанне або літургічны дзень, выпраўце тэкст і захавайце яго.
        </p>
        <ul v-else class="changes-list">
          <li v-for="change in ready" :key="change.id" class="changes-item" data-test="pending-change">
            <div class="changes-item__row">
              <v-checkbox-btn v-model="selected" :value="change.id" :disabled="isDraft(change)" :aria-label="`Выбраць: ${change.title}`" />
              <button type="button" class="changes-item__main" :aria-expanded="opened === change.id" @click="toggle(change)">
                <strong>{{ change.title }}</strong>
                <span>{{ ACTION_LABELS[change.action] }} · {{ COLLECTION_LABELS[change.collection] }}<template v-if="isDraft(change)"> · чарнавік, яшчэ не вычытаны</template><template v-if="change.group"> · звязаныя дакументы</template></span>
              </button>
              <v-btn v-if="editorRoute(change)" :to="editorRoute(change)" variant="text" class="text-none">Выправіць</v-btn>
              <v-btn variant="text" class="text-none" :disabled="busy" @click="discard(change)">Скасаваць</v-btn>
            </div>
            <div v-if="opened === change.id" class="changes-diff">
              <p v-if="change.action === 'delete'" class="changes-note">Запіс знікне з новай публікацыі. Папярэдняя публікацыя захаваецца для вяртання.</p>
              <p v-if="change.type === 'tag'" class="changes-note">Змена закране ўсе малітвы і катэгорыі з гэтым тэгам. Яе трэба публікаваць асобна ад іншых малітваў.</p>
              <div v-if="inheritedFields(change).length" class="changes-context" data-test="inherited-context">
                <p class="changes-note">Без уласнага тэксту чытач бачыць агульны. Ён залежыць ад даты і дыяцэзіі.</p>
                <div class="changes-context__fields">
                  <v-text-field v-model="contextDate" type="date" label="Дата" density="compact" variant="outlined" hide-details @update:model-value="loadPreview(change)" />
                  <v-select v-model="contextDiocese" :items="ORDO_DIOCESES" item-title="label" item-value="value" label="Дыяцэзія" density="compact" variant="outlined" hide-details @update:model-value="loadPreview(change)" />
                </div>
                <p v-if="preview?.variant" class="changes-note">Варыянт: {{ preview.variant }}</p>
              </div>
              <div v-for="row in diffRows(change)" :key="row.field" class="changes-diff__field" :data-diff="row.field">
                <h3>{{ row.label }}</h3>
                <div class="changes-diff__pair">
                  <div v-if="row.before !== null"><span>Было</span><p>{{ row.before || 'Пуста' }}</p></div>
                  <div v-if="row.inherited" data-test="inherited-text"><span>Стане</span>
                    <p v-if="!preview" class="changes-diff__source">Збіраем тэкст…</p>
                    <p v-else-if="preview.status !== 'ready'" class="changes-diff__source">{{ PREVIEW_STATES[preview.status] }}</p>
                    <template v-else>
                      <p class="changes-diff__source">{{ preview.fields[row.field].note }}</p>
                      <p v-if="plainValue(preview.fields[row.field].value)">{{ plainValue(preview.fields[row.field].value) }}</p>
                    </template>
                  </div>
                  <div v-else-if="row.after !== null"><span>Стане</span><p>{{ row.after || (row.removed ? 'Поле будзе прыбрана' : 'Пуста') }}</p></div>
                </div>
              </div>
            </div>
          </li>
        </ul>
        <div v-if="ready.length" class="changes-submit">
          <v-btn v-if="publisher" color="primary" variant="flat" size="large" class="text-none" :disabled="!selected.length" :loading="busy" data-test="publish-content" @click="publish">
            Апублікаваць{{ selected.length ? ` (${selected.length})` : '' }}
          </v-btn>
          <div v-else-if="publisher === null" role="status" data-test="publish-unchecked">
            <p>Не атрымалася праверыць доступ да публікацыі. Вашы праўкі захаваныя. Паўтарыце праверку, а калі не дапаможа, абнавіце старонку.</p>
            <v-btn variant="tonal" class="text-none mt-3" :loading="checking" data-test="recheck-publish" @click="recheck">Праверыць яшчэ раз</v-btn>
          </div>
          <p v-else-if="!manager">Апублікаваць змены можа рэдактар з правам публікацыі. Вашы праўкі захаваныя.</p>
          <v-btn v-if="manager && publisher !== true" color="primary" variant="flat" size="large" class="text-none" :disabled="!selected.length" :loading="busy" data-test="submit-release" @click="submit">
            Перадаць на публікацыю{{ selected.length ? ` (${selected.length})` : '' }}
          </v-btn>
        </div>
      </section>

      <section v-if="history.length" class="changes-section" aria-labelledby="history-title">
        <h2 id="history-title">Апошнія публікацыі</h2>
        <ul class="changes-list">
          <li v-for="release in history" :key="release.id" class="changes-item" data-test="release-history">
            <div class="changes-item__row">
              <div class="changes-item__main">
                <strong>{{ release.status === 'published' ? publishedLabel(release) : release.status === 'failed' ? 'Не апублікавана' : 'Адклікана' }}</strong>
                <span>{{ formatDate(release.publishedAt || release.cancelledAt || release.submittedAt) }} · {{ (release.titles || []).map(({ title }) => title).join(', ') }}</span>
                <span v-if="release.status === 'failed'">{{ problemText(release) }} Праўкі зноў у спісе падрыхтаваных.</span>
              </div>
              <v-btn v-if="release.status === 'published' && revertible(release)" variant="text" class="text-none" :disabled="busy" @click="revert(release)">Вярнуць як было</v-btn>
            </div>
          </li>
        </ul>
      </section>
    </template>
  </v-container>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  canPublishContent, canSubmitRelease, discardChanges, editorialErrorMessage, publishRelease, readPendingChanges, readReleases, stageRevert, submitRelease, withdrawRelease,
} from '@/services/editorialService';
import { PLAN_ORDER, planOf } from '@/utils/biblePlans/changes.mjs';
import { daysCount } from '@/utils/biblePlans/editor.mjs';
import { openPublishedReader } from '@/services/editorialReader';
import { useLiturgicalStore } from '@/stores/liturgical';
import { inheritedFields, previewInherited, publishedTogether } from '@/utils/editorial/changePreview.mjs';
import { isDraft, splitReleases } from '@/utils/editorial/changes.mjs';
import { fieldLabel, isServiceField, plainValue } from '@/utils/editorial/labels.mjs';
import { logger } from '@/utils/logger';
import moment from '@/utils/moment-be';
import { currentOrdoDiocese, ORDO_DIOCESES } from '@/utils/ordoDiocese';

const workflowUrl = 'https://github.com/senddownrain/mybrev/actions/workflows/deploy-firebase-hosting.yml';
const ACTION_LABELS = { create: 'Новы запіс', update: 'Праўка', delete: 'Выдаленне' };
const COLLECTION_LABELS = {
  prayers: 'малітва', prayerCategories: 'катэгорыя', prayerTags: 'тэг', readings: 'чытанні', days: 'літургічны дзень',
  liturgicalProperTexts: 'уласныя тэксты свята', liturgicalTemplates: 'агульныя тэксты', invitatoriums: 'псальм Закліку', completoriums: 'Камплета',
  biblePlans: 'біблійны план', novenaDefinitions: 'навэнна', liturgicalYearOverrides: 'выключэнне года',
};
const STEPS = {
  plan: 'Чытаем матэрыялы і збіраем выпуск.', prepare: 'Рыхтуем файлы для чытачоў.', reserve: 'Замацоўваем выпуск.', apply: 'Публікуем.', resume: 'Працягваем публікацыю пасля перапынку.',
  retry: 'Публікацыя перапынілася і паўторыцца сама. Праўкі захаваныя.',
  stopped: 'Публікацыя не завяршылася пасля некалькіх спроб. Праўкі захаваныя. Паведаміце адміністратару: ён працягне гэты ж выпуск.',
};

const PROBLEMS = {
  staleSource: 'Апублікаваны тэкст за гэты час змяніўся. Адкрыйце праўку і параўнайце яе з новым тэкстам.',
  invalid: 'Змены не прайшлі праверку.',
  budgetExceeded: 'Занадта вялікая публікацыя. Падзяліце яе на часткі.',
  noChange: 'Гэтыя праўкі нічога не мяняюць для чытачоў. Іх можна скасаваць.',
  stopped: 'Публікацыя некалькі разоў спынілася да запісу. Паўтарыце пазней, а калі не дапаможа, паведаміце адміністратару.',
};
const PREVIEW_STATES = {
  'no-date': 'Агульны тэкст нельга вылічыць: для гэтага запісу няма даты ў календары.',
  'not-read': 'На гэту дату чытач не адкрывае гэты запіс. Выберыце іншую дату.',
  error: 'Тэкст не сабраўся. Праверце злучэнне і адкрыйце змену зноў.',
};
const problemText = ({ problem, problemAt }) => (problem === 'invalid' && problemAt
  ? `Змены не прайшлі праверку: поле «${fieldLabel(problemAt.split('.')[1])}».` : PROBLEMS[problem] || PROBLEMS.invalid);
const POLL = [5, 10, 20, 30];

const changes = ref([]);
const releases = ref([]);
const manager = ref(false);
const publisher = ref(false); // null: the server has not confirmed or denied the right
const checking = ref(false);
const loading = ref(true);
const loadError = ref('');
const busy = ref(false);
const message = ref(null);
const selected = ref([]);
const opened = ref('');

const ready = computed(() => changes.value.filter((row) => !row.releaseId).sort((a, b) => String(a.title).localeCompare(String(b.title), 'be')));
const active = computed(() => releases.value.filter(({ status }) => ['submitted', 'publishing'].includes(status)));
const history = computed(() => releases.value.filter(({ status }) => ['published', 'cancelled', 'failed'].includes(status)).slice(0, 10));
const releaseCode = (id) => JSON.stringify({ schemaVersion: 1, release: id });
const formatDate = (value) => (value?.toDate ? moment(value.toDate()).format('D MMMM YYYY, HH:mm') : '');
const revertible = (release) => !(release.titles || []).some(({ collection }) => ['prayerTags', 'biblePlans'].includes(collection));
const publishedLabel = ({ kind, releaseSeq }) => (kind === 'novenas' ? 'Навэнны апублікаваны, у праграму трапяць з новым наборам тэкстаў'
  : `${kind === 'bible-plans' ? 'Біблійныя планы апублікаваны' : 'Апублікавана'}, выпуск ${releaseSeq}`);
const selectable = computed(() => ready.value.filter((row) => !isDraft(row)));

function changesCount(count) {
  const last = count % 10;
  const teen = count % 100 > 10 && count % 100 < 20;
  return `${count} ${!teen && last === 1 ? 'змена' : !teen && last > 1 && last < 5 ? 'змены' : 'змен'}`;
}

function editorRoute(change) {
  if (change.action === 'delete') return null;
  const id = change.documentId;
  if (change.collection === 'biblePlans') return id === PLAN_ORDER ? { name: 'AdminBiblePlans' } : { name: 'AdminBiblePlanEditor', params: { id } };
  if (change.collection === 'prayers') return { name: 'PrayerEdit', params: { id } };
  if (change.collection === 'prayerCategories') return { name: 'AdminPrayerCategories' };
  if (change.collection === 'readings') return { name: 'AdminParsedReadingEditor', params: { id } };
  if (change.collection === 'prayerTags') return null;
  if (change.collection === 'novenaDefinitions') return { name: 'AdminNovenaEditor', params: { id } };
  if (change.collection === 'liturgicalYearOverrides') return { name: 'AdminYearOverrides' };
  return { name: 'AdminDayEditor', params: { id }, query: { source: change.collection } };
}

function planRows(change) {
  const plan = planOf(change);
  const rows = plan ? [['title', 'Назва', plan.title], ['description', 'Апісанне', plan.description], ['days', 'Аб’ём', daysCount(plan.days.length)]]
    : change.order ? [['order', 'Парадак', change.order.join('\n')], ['season', 'Прапаноўваць першым', change.recommendations.map(({ planId, from, through }) => `${planId}: ${from} – ${through}`).join('\n')]] : [];
  return rows.map(([field, label, after]) => ({ field, label, before: null, after }));
}

function diffRows(change) {
  if (change.type === 'plan') return planRows(change);
  const after = change.type === 'document' ? change.set : change.type === 'catalog' ? change.patch || {} : change.tagChange;
  const before = change.before || {};
  const inherited = inheritedFields(change);
  return [...new Set([...Object.keys(before), ...Object.keys(after), ...(change.remove || []), ...inherited])]
    .filter((field) => !isServiceField(field))
    .map((field) => ({ field, label: fieldLabel(field), inherited: inherited.includes(field), removed: (change.remove || []).includes(field),
      before: change.action === 'create' || change.type === 'tag' || (inherited.includes(field) && !Object.hasOwn(before, field)) ? null : plainValue(before[field]),
      after: change.action === 'delete' ? null : plainValue(after[field]) }))
    .filter((row) => row.before || row.after || row.inherited);
}

/* What readers get where an own text of the Hours goes away. */
const preview = ref(null);
const contextDate = ref('');
const contextDiocese = ref(currentOrdoDiocese());
let published = null;
let previewRun = 0;
async function loadPreview(change) {
  const run = ++previewRun;
  preview.value = null;
  if (!inheritedFields(change).length) return;
  try {
    published ??= openPublishedReader();
    const result = await previewInherited({ change, together: publishedTogether(change, changes.value, selected.value), base: await published,
      fetchContent: useLiturgicalStore().fetchContentByDate, date: contextDate.value || '', diocese: contextDiocese.value });
    if (run !== previewRun) return;
    preview.value = result;
    if (result.date) contextDate.value = result.date;
  } catch (error) {
    published = null;
    if (run !== previewRun) return;
    logger.error('[EditorialChanges] preview failed:', { code: error?.code });
    preview.value = { status: 'error' };
  }
}

function toggle(change) {
  opened.value = opened.value === change.id ? '' : change.id;
  contextDate.value = '';
  if (opened.value) loadPreview(change);
}
watch(selected, () => {
  const change = changes.value.find(({ id }) => id === opened.value);
  if (change) loadPreview(change);
});
const toggleAll = () => { selected.value = selected.value.length === selectable.value.length ? [] : selectable.value.map(({ id }) => id); };

async function load() {
  loading.value = true;
  loadError.value = '';
  published = null; // a new publication may have come out
  try {
    [changes.value, releases.value, manager.value, publisher.value] = await Promise.all([
      readPendingChanges(), readReleases(), canSubmitRelease(), canPublishContent()]);
    selected.value = selected.value.filter((id) => selectable.value.some((row) => row.id === id));
  } catch (error) {
    logger.error('[EditorialChanges] load failed:', { code: error?.code });
    loadError.value = editorialErrorMessage(error, 'Не атрымалася загрузіць змены. Праверце злучэнне.');
  } finally {
    loading.value = false;
  }
}

async function recheck() {
  checking.value = true;
  try { publisher.value = await canPublishContent(); } catch { publisher.value = null; } finally { checking.value = false; }
}

async function run(action, done) {
  if (busy.value) return;
  busy.value = true;
  message.value = null;
  try {
    await action();
    await load();
    message.value = { type: 'success', text: done };
  } catch (error) {
    logger.error('[EditorialChanges] action failed:', { code: error?.code });
    await load();
    message.value = { type: 'error', text: editorialErrorMessage(error) };
  } finally {
    busy.value = false;
  }
}

const batches = () => splitReleases(changes.value.filter((row) => selected.value.includes(row.id)));
const submit = () => run(async () => {
  for (const batch of batches()) await submitRelease(batch, ready.value);
  selected.value = [];
}, 'Змены перададзены. Засталося запусціць выпуск.');
const publish = () => run(async () => {
  const ids = [];
  for (const batch of batches()) ids.push(await submitRelease(batch, ready.value));
  selected.value = [];
  for (const id of ids) await publishRelease(id);
  follow();
}, 'Публікацыя ў чарзе. Чытачы ўбачаць змены праз некалькі хвілін.');
const publishSubmitted = (release) => run(async () => { await publishRelease(release.id); follow(); }, 'Публікацыя ў чарзе.');

// Only while something is on its way, less and less often: one small query per check.
let timer = null;
function follow(step = 0) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try {
      releases.value = await readReleases();
      if (active.value.some(({ queuedAt }) => queuedAt)) follow(Math.min(step + 1, POLL.length - 1));
      else await load();
    } catch { follow(POLL.length - 1); }
  }, POLL[step] * 1000);
}
onBeforeUnmount(() => clearTimeout(timer));

const withdraw = (release) => run(() => withdrawRelease(release.id), 'Публікацыя адклікана. Змены зноў можна правіць.');
const revert = (release) => run(() => stageRevert(release.id), 'Адваротныя змены падрыхтаваны. Праверце іх і перадайце на публікацыю.');

function discard(change) {
  const linked = change.group ? ready.value.filter((row) => row.group === change.group) : [change];
  const note = linked.length > 1 ? ` Разам будуць скасаваны звязаныя змены: ${linked.length}.` : '';
  if (!window.confirm(`Скасаваць змену «${change.title}»?${note} Апублікаваны тэкст не зменіцца.`)) return undefined;
  return run(() => discardChanges(linked), 'Змена скасавана.');
}

async function copyCode(id) {
  try {
    await navigator.clipboard.writeText(releaseCode(id));
    message.value = { type: 'success', text: 'Код скапіраваны.' };
  } catch {
    message.value = { type: 'error', text: 'Не атрымалася скапіраваць. Вылучыце код і скапіруйце яго ўручную.' };
  }
}

onMounted(async () => {
  await load();
  if (active.value.some(({ queuedAt }) => queuedAt)) follow();
});
</script>

<style scoped>
.changes-page { width: min(100%, 860px); padding: 32px 20px 80px !important; }
.changes-head { margin-bottom: 28px; }
.changes-head h1 { margin: 0 0 8px; font-size: 1.75rem; line-height: 1.2; }
.changes-head p, .changes-empty, .changes-note, .changes-submit p { max-width: 62ch; margin: 0; color: var(--nav-muted); line-height: 1.5; }
.changes-loading { display: flex; align-items: center; gap: 14px; padding: 40px 0; }
.changes-section { margin-top: 32px; }
.changes-section h2, .changes-release h2 { margin: 0; font-size: 1.15rem; line-height: 1.3; }
.changes-section__head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; margin-bottom: 8px; }
.changes-release { margin-top: 20px; padding: 20px; border: 1px solid var(--nav-border); border-radius: 16px; background: var(--nav-surface); }
.changes-release p { margin: 6px 0 12px; color: var(--nav-muted); }
.changes-steps { margin: 0 0 14px; padding-left: 20px; line-height: 1.55; }
.changes-code { display: block; overflow-wrap: anywhere; padding: 10px 12px; border-radius: 8px; background: rgba(var(--v-theme-on-surface), 0.06); font-size: 0.85rem; user-select: all; }
.changes-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.changes-list { margin: 0; padding: 0; border-top: 1px solid var(--nav-border); list-style: none; }
.changes-item { border-bottom: 1px solid var(--nav-border); }
.changes-item__row { display: flex; align-items: center; gap: 4px; min-height: 64px; }
.changes-item__row > .v-selection-control { flex: none; }
.changes-item__main { display: grid; flex: 1; gap: 2px; min-width: 0; padding: 10px 6px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; overflow-wrap: anywhere; }
button.changes-item__main { cursor: pointer; }
button.changes-item__main:focus-visible { outline: 2px solid var(--chrome-accent); outline-offset: -2px; border-radius: 8px; }
.changes-item__main span { color: var(--nav-muted); font-size: 0.875rem; }
.changes-diff { padding: 4px 6px 18px 46px; }
.changes-diff__field { margin-top: 14px; }
.changes-diff__field h3 { margin: 0 0 6px; font-size: 0.9rem; }
.changes-diff__pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
.changes-diff__pair span { color: var(--nav-muted); font-size: 0.8rem; }
.changes-diff__pair p { max-height: 260px; margin: 2px 0 0; overflow: auto; white-space: pre-line; overflow-wrap: anywhere; line-height: 1.5; }
.changes-diff__pair .changes-diff__source { color: var(--nav-muted); font-size: 0.875rem; }
.changes-context { margin-top: 14px; }
.changes-context__fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; max-width: 520px; margin-top: 10px; }
.changes-submit { margin-top: 20px; }
@media (max-width: 600px) {
  .changes-page { padding: 20px 14px 64px !important; }
  .changes-item__row { flex-wrap: wrap; padding-block: 4px; }
  .changes-item__main { flex-basis: calc(100% - 52px); }
  .changes-item__row > .v-btn { margin-left: 34px; }
  .changes-item__row > .v-btn + .v-btn { margin-left: 0; }
  .changes-diff { padding-left: 6px; }
  .changes-submit .v-btn { width: 100%; }
}
</style>
