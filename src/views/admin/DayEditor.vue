<template>
  <div class="day-editor">
    <header class="day-editor__bar">
      <v-btn icon="mdi-arrow-left" variant="text" aria-label="Назад" @click="goBack" />
      <div class="day-editor__identity">
        <h1>{{ title || 'Літургічны дзень' }}</h1>
        <p v-if="row" aria-live="polite">{{ subtitle }}</p>
      </div>
      <v-btn color="primary" variant="flat" class="text-none" :disabled="!editable || !dirty" :loading="saving" data-test="save-day" @click="save">
        <span class="day-editor__wide">Захаваць праўкі</span><span class="day-editor__narrow">Захаваць</span>
      </v-btn>
      <v-menu v-if="row">
        <template #activator="{ props: menu }"><v-btn v-bind="menu" icon="mdi-dots-vertical" variant="text" aria-label="Іншыя дзеянні" data-test="day-menu" /></template>
        <v-list>
          <v-list-item v-if="editable && isDay" title="Звесткі пра дзень" @click="detailsOpen = true" />
          <v-list-item v-if="isDay" title="Скапіраваць тэксты ў іншы дзень" @click="copyTexts" />
          <v-list-item v-if="editable && dirty" title="Адкінуць незахаваныя праўкі" @click="reset" />
          <v-list-item v-if="editable && canDelete" title="Выдаліць" base-color="error" data-test="delete-day" @click="openDelete" />
        </v-list>
      </v-menu>
    </header>

    <div v-if="loading" class="day-editor__state"><v-progress-circular indeterminate /> <span>Загружаем тэксты…</span></div>
    <div v-else-if="loadError" class="day-editor__state">
      <v-alert type="error" variant="tonal">{{ loadError }}
        <template #append><v-btn variant="text" class="text-none" @click="load">Паўтарыць</v-btn></template>
      </v-alert>
    </div>

    <template v-else>
      <div class="day-editor__status"><EditorialStatus :pending="pending" :conflict="conflict" :busy="saving" @discard="discard" /></div>
      <template v-if="row">
        <p v-if="sharedNotice" class="day-editor__scope" data-test="shared-scope">{{ sharedNotice }}</p>
        <nav v-if="hours.length > 1" class="day-editor__hours" aria-label="Гадзіны">
          <button v-for="item in hours" :key="item.key" type="button" :aria-current="hour === item.key ? 'true' : undefined" :data-hour="item.key" @click="selectHour(item.key)">{{ item.title }}</button>
        </nav>
        <v-btn-toggle v-model="mobileMode" mandatory variant="outlined" density="comfortable" class="day-editor__mode" aria-label="Рэжым">
          <v-btn value="edit" class="text-none">Рэдагаваць</v-btn>
          <v-btn value="preview" class="text-none" data-test="mode-preview">Прагляд</v-btn>
        </v-btn-toggle>

        <div class="day-editor__columns" :class="`day-editor__columns--${mobileMode}`">
          <section class="day-editor__parts" :aria-label="hourTitle">
            <div class="day-editor__parts-head">
              <h2>{{ hourTitle }}</h2>
              <v-select v-if="seasonItems.length" v-model="season" :items="seasonItems" label="Літургічны перыяд" density="compact" variant="outlined" hide-details class="day-editor__season" />
            </div>
            <ul>
              <OfficePart
                v-for="item in parts" :key="`${hour}-${season}-${item.part.field}`" :part="item.part" :source="item.source" :open="openField === item.part.field"
                :editable="editable" :changed="item.changed" :inherits="item.inherits" :season="season" :rules="season ? null : ruleSource" :influence="influenceOf(item.source)"
                @toggle="togglePart(item.part.field)" @update="updatePart(item.part.field, $event)" @undo="undoPart(item.part.field)" @remove="removePart(item.part.field)"
                @own="ownPart(item)" @open-source="openSource(item.source)" @goto="goToField" @rule="setRule(item.part.field, $event)"
              />
              <li v-for="shared in linkedDocuments" :key="shared.id" class="day-editor__linked">
                <div><strong>{{ shared.title }}</strong><p>{{ shared.influence }}</p></div>
                <v-btn variant="tonal" class="text-none" :data-test="`open-${shared.collection}`" @click="openSource(shared)">Змяніць агульны тэкст</v-btn>
              </li>
            </ul>
          </section>

          <section class="day-editor__preview" aria-label="Прагляд">
            <div class="day-editor__preview-head">
              <h2>Як бачыць чытач</h2>
              <div class="day-editor__preview-controls">
                <v-text-field v-model="previewDate" type="date" label="Дата" density="compact" variant="outlined" hide-details />
                <v-select v-model="previewDiocese" :items="ORDO_DIOCESES" item-title="label" item-value="value" label="Дыяцэзія" density="compact" variant="outlined" hide-details />
                <v-select v-if="view?.variants.length > 1" :model-value="view.dayId" :items="view.variants" item-title="label" item-value="id" label="Варыянт" density="compact" variant="outlined" hide-details @update:model-value="variant = $event" />
              </div>
            </div>
            <p v-if="!place" class="day-editor__empty">{{ previewDate ? 'У гэты дзень тэкст не чытаецца. Выберыце іншую дату.' : 'У бліжэйшыя два гады каляндар не выкарыстоўвае гэты запіс.' }}</p>
            <v-alert v-else-if="shadow" type="warning" variant="tonal" data-test="shadowed">
              Чытач не бярэ тэксты з гэтага старога запісу. Дзейнічае запіс «{{ shadow.title }}», і правіць трэба яго.
              <div class="mt-3"><v-btn variant="tonal" class="text-none" @click="openSource(shadow)">Адкрыць дзейны запіс</v-btn></div>
            </v-alert>
            <v-alert v-else-if="viewError" type="warning" variant="tonal">{{ viewError }}</v-alert>
            <div v-else ref="previewBox" class="day-editor__reader"><div :style="{ minHeight: previewHeight }">
              <p v-if="view && !view.preview" class="day-editor__empty">На гэтую дату першыя Нешпары гэтага дня не чытаюцца.</p>
              <OfficePreview v-else-if="view" :key="view.key" v-bind="view.preview" />
              <div v-else class="day-editor__state"><v-progress-circular indeterminate size="28" /></div>
            </div></div>
          </section>
        </div>
      </template>
    </template>

    <DayDetails v-if="row && isDay" v-model:open="detailsOpen" :row="row" :kind="kind" :templates="templates" @change="row = $event" />
    <v-dialog v-model="deleteOpen" max-width="560">
      <v-card data-test="delete-day-dialog">
        <v-card-title class="text-wrap">Выдаліць «{{ title }}»?</v-card-title>
        <v-card-text>
          <template v-if="dependents.length">
            <p>Гэты запіс пакуль нельга выдаліць. Яго выкарыстоўваюць:</p>
            <ul class="pl-5 my-3"><li v-for="item in dependents.slice(0, 8)" :key="`${item.collection}-${item.id}`">{{ item.label }}: {{ item.reason }}</li></ul>
            <p v-if="dependents.length > 8">І яшчэ {{ dependents.length - 8 }}.</p>
            <p class="mt-3">{{ dependents.some(({ collection }) => collection.startsWith('liturgical') && collection.endsWith('s') && !['liturgicalProperTexts', 'liturgicalTemplates'].includes(collection)) ? 'Спачатку трэба змяніць каляндар. Каб прыбраць толькі памылковы тэкст, выберыце яго частку і прыбярыце ўласны тэкст.' : 'Спачатку змяніце або выдаліце гэтыя запісы.' }}</p>
          </template>
          <p v-else>{{ deleteConsequence }}</p>
          <p v-if="!dependents.length && source" class="mt-3">Выдаленне трапіць у «Змены на публікацыю». Да публікацыі яго можна скасаваць.</p>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn class="text-none" @click="deleteOpen = false">{{ dependents.length ? 'Зразумела' : 'Не выдаляць' }}</v-btn>
          <v-btn v-if="!dependents.length" color="error" variant="flat" class="text-none" :loading="saving" data-test="confirm-delete-day" @click="confirmDelete">Выдаліць</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import DayDetails from '@/components/admin/day/DayDetails.vue';
import EditorialStatus from '@/components/admin/EditorialStatus.vue';
import OfficePart from '@/components/admin/day/OfficePart.vue';
import OfficePreview from '@/components/admin/day/OfficePreview.vue';
import { useNotifier } from '@/composables/useNotifier';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { getCompletoriumId } from '@/composables/useCompletorium';
import { discardChanges, editorialErrorMessage, readEditorialDocument, readPendingChanges, stageDocuments } from '@/services/editorialService';
import { openEditorialReader, readCorpus } from '@/services/editorialReader';
import { useLiturgicalStore } from '@/stores/liturgical';
import { DEPENDENCY_SOURCES, dependentsOf } from '@/utils/editorial/dependencies.mjs';
import { overlayReader, withRow } from '@/utils/editorial/overlayReader.mjs';
import {
  calendarEntries, COMPLINE, copyableFields, DAY, documentTitle, hasOwnTexts, hourOfField, hourParts, hoursFor, influenceText, inheritsTexts, INVITATORY,
  isBlankText, isSparse, nextPlace, officeKindOf, partSource, periodSeed, placeOn, PROPER, readPart, seasonOn, TEMPLATE, temporalSources, writePart, writeRule,
} from '@/utils/editorial/officeEditor.mjs';
import { sameValue } from '@/utils/editorial/changes.mjs';
import { loadDayEditorDocument } from '@/utils/dayEditorPersistence';
import { getDefaultInvitatoriumId } from '@/utils/invitatorium';
import { resolveDayAgainstPeriod } from '@/utils/liturgicalDayResolution';
import { eveningVespersModel } from '@/utils/liturgicalVespers';
import { FIRST_VESPER_FIELDS } from '@/constants/officeFields';
import { assembleOffice, CURRENT_DAY_CHOICE } from '@/utils/ordo/officeAssembly';
import { editableRuleOptions } from '@/utils/ordo/fieldRules';
import { getPeriodDayDocumentId } from '@/utils/ordo/periods';
import { officeDescriptorOf, resolveRuntimeDay } from '@/utils/ordo/runtime';
import { findOptionByDayId, findResolvedDayById } from '@/utils/ordoDayOptions';
import { currentOrdoDiocese, normalizeOrdoDiocese, ORDO_DIOCESES } from '@/utils/ordoDiocese';
import { logger } from '@/utils/logger';
import moment from '@/utils/moment-be';

const COPY_KEY = 'dayEditorCopyTexts';
const COLLECTIONS = [DAY, PROPER, TEMPLATE, INVITATORY, COMPLINE];
const NOT_DELETABLE = ['office-for-dead'];

const route = useRoute();
const router = useRouter();
const store = useLiturgicalStore();
const { success, error: notifyError } = useNotifier();

const loading = ref(true);
const saving = ref(false);
const loadError = ref('');
const collection = ref(DAY);
const documentId = ref('');
const source = shallowRef(null);
const pending = shallowRef(null);
const conflict = ref(false);
const row = shallowRef(null);
const saved = shallowRef(null);
const session = shallowRef(null);
const templates = shallowRef([]);
const hour = ref('laudes');
const season = ref('');
const openField = ref('');
const mobileMode = ref('edit');
const detailsOpen = ref(false);
const deleteOpen = ref(false);
const dependents = shallowRef([]);

const kind = computed(() => officeKindOf(collection.value, row.value));
const isDay = computed(() => [DAY, PROPER].includes(collection.value));
const title = computed(() => documentTitle(collection.value, row.value || source.value));
const dirty = computed(() => Boolean(row.value) && !sameValue(row.value, saved.value));
const editable = computed(() => Boolean(row.value) && !loading.value && !pending.value?.releaseId);
const canDelete = computed(() => (source.value || pending.value) && !NOT_DELETABLE.includes(documentId.value));
const subtitle = computed(() => {
  if (dirty.value) return 'Ёсць незахаваныя праўкі';
  if (!source.value && !pending.value) return 'Новы запіс';
  return place.value ? moment(place.value.date).format('D MMMM YYYY, dddd') : 'Без даты ў календары';
});
const sharedNotice = computed(() => (inheritsTexts(collection.value, row.value) ? '' : influenceText(collection.value, row.value)));
useUnsavedGuard(() => dirty.value);

/* ── Parts of the hour ── */
const hours = computed(() => hoursFor(collection.value, row.value, view.value?.resolved));
const hourTitle = computed(() => hours.value.find(({ key }) => key === hour.value)?.title || '');
const seasonItems = computed(() => (collection.value === TEMPLATE && row.value?._kind === 'common' ? [
  { value: '', title: 'Асноўны тэкст' }, { value: 'advent', title: 'Адвэнт' }, { value: 'christmas', title: 'Перыяд Нараджэння' },
  { value: 'lent', title: 'Вялікі пост' }, { value: 'easter', title: 'Велікодны перыяд' }] : []));
const ruleSource = computed(() => (isSparse(row.value) || collection.value === TEMPLATE ? row.value._fieldRules || {} : null));
const parts = computed(() => (row.value ? hourParts(hour.value, collection.value, row.value).map((part) => {
  const context = { ...view.value?.context, document: { collection: collection.value, row: row.value }, resolved: view.value?.resolved || null, season: season.value };
  let partFrom = partSource(part.field, context);
  // An own part being emptied stays in the editor until it is closed.
  if (editingField.value === part.field && partFrom.kind !== 'own') partFrom = { kind: 'own', label: 'Уласны тэкст', value: readPart(row.value, part.field, season.value) ?? '' };
  if (partFrom.kind === 'own' && !inheritsTexts(collection.value, row.value) && !season.value) partFrom = { ...partFrom, label: '' };
  return { part, source: partFrom, inherits: Boolean(season.value) || inheritsTexts(collection.value, row.value),
    changed: !sameValue(readPart(row.value, part.field, season.value) ?? null, readPart(saved.value, part.field, season.value) ?? null) };
}) : []));
const editingField = ref('');

function influenceOf(from) {
  return from.collection ? influenceText(from.collection, view.value?.rows.get(`${from.collection}/${from.id}`) || { id: from.id }) : '';
}
/** Whole shared texts of this hour: the Invitatory psalm and Compline. */
const linkedDocuments = computed(() => {
  if (!isDay.value || !view.value) return [];
  const linked = hour.value === 'invitatory' ? view.value.invitatory && { collection: INVITATORY, row: view.value.invitatory }
    : hour.value === 'compline' ? view.value.compline && { collection: COMPLINE, row: view.value.compline } : null;
  return linked ? [{ collection: linked.collection, id: linked.row.id, title: documentTitle(linked.collection, linked.row), influence: influenceText(linked.collection, linked.row) }] : [];
});

function selectHour(key) {
  hour.value = key;
  openField.value = '';
  editingField.value = '';
  nextTick(() => document.querySelector(`[data-hour="${key}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' }));
}
function togglePart(field) {
  openField.value = openField.value === field ? '' : field;
  editingField.value = '';
  showInPreview(openField.value);
}
function goToField(field) {
  selectHour(hourOfField(field));
  openField.value = field;
  nextTick(() => document.querySelector(`[data-field="${field}"]`)?.scrollIntoView({ block: 'center' }));
}
function updatePart(field, value) {
  editingField.value = field;
  row.value = writePart(row.value, field, value, season.value);
}
function undoPart(field) {
  editingField.value = '';
  row.value = writePart(row.value, field, readPart(saved.value, field, season.value), season.value);
}
function removePart(field) {
  editingField.value = '';
  // In an old date document the marker, not a missing field, asks for the text of the day.
  row.value = writePart(row.value, field, kind.value === 'date' && !season.value ? 'from-day' : undefined, season.value);
}
function ownPart({ part, source: from }) {
  let next = writePart(row.value, part.field, JSON.parse(JSON.stringify(from.value || '')), season.value);
  if (!season.value && next._fieldRules?.[part.field]?.omit) next = writeRule(next, part.field, null);
  row.value = next;
  editingField.value = part.field;
}
function setRule(field, value) {
  if (value === 'stored') return;
  row.value = writeRule(row.value, field, editableRuleOptions(field).find((option) => option.value === value)?.rule);
}
function openSource({ collection: name, id, field = '', season: variantSeason = '' }) {
  router.push({ name: 'AdminDayEditor', params: { id }, query: { source: name, hour: field ? hourOfField(field) : undefined, field: field || undefined,
    season: variantSeason || undefined, date: previewDate.value || undefined, diocese: previewDiocese.value } });
}

/* ── Preview: the public reader over the edited corpus ── */
const previewDate = ref('');
const previewDiocese = ref(currentOrdoDiocese());
const variant = ref('');
const view = shallowRef(null);
const viewError = ref('');
const shadow = shallowRef(null);
const previewBox = ref(null);
const previewHeight = ref('');
let viewSequence = 0;
let viewTimer;
const words = (text) => String(text || '').replace(/\s+/gu, ' ').trim();
/** Bring the part being edited into view beside its editor. */
function showInPreview(field) {
  const box = previewBox.value;
  if (!field || !box || box.scrollHeight <= box.clientHeight) return;
  const from = parts.value.find(({ part }) => part.field === field)?.source.value;
  const paragraphs = new window.DOMParser().parseFromString(String([].concat(from || '')[0]), 'text/html').querySelectorAll('p, div, li');
  const lines = [...paragraphs].map((node) => words(node.textContent)).filter((line) => line.length > 12);
  const blocks = [...box.querySelectorAll('p, li, span')];
  const found = lines.slice(0, 4).reduce((result, line) => result || blocks.find((node) => words(node.textContent).startsWith(line.slice(0, 40))), null);
  if (found) box.scrollTo({ top: box.scrollTop + found.getBoundingClientRect().top - box.getBoundingClientRect().top - 72 });
}
const place = computed(() => {
  if (!row.value || !/^\d{4}-\d{2}-\d{2}$/u.test(previewDate.value)) return null;
  try { return placeOn(previewDate.value, previewDiocese.value, collection.value, { ...row.value, id: documentId.value }); } catch { return null; }
});
const stored = () => ({ ...Object.fromEntries(Object.entries(row.value).filter(([, value]) => value !== '' && value !== undefined)), id: documentId.value });

async function buildView() {
  const target = place.value;
  if (!target || !session.value) { view.value = null; return; }
  const sequence = ++viewSequence;
  const draft = stored();
  const reader = overlayReader(session.value.base, withRow(session.value.rows, collection.value, documentId.value, draft));
  try {
    const day = resolveRuntimeDay(target.date, { diocese: target.diocese });
    const options = { release: reader, diocese: target.diocese, periodOnly: target.query.view === 'period', referenceOptionId: target.query.reference || '' };
    const [content, commons, invitatories, ...days] = await Promise.all([
      store.fetchContentByDate(moment(target.date).toDate(), options), reader.all(TEMPLATE), reader.all(INVITATORY),
      ...temporalSources(target).map((id) => reader.get(DAY, id))]);
    const option = (target.dayId && findOptionByDayId(content, target.dayId)) || content.dayOptions.find((item) => item.ordo?.optionId === target.optionId) || (target.dayId ? null : content.dayOptions[0]);
    const variants = target.template ? [] : (option?.templates || []).map(({ id, label }) => ({ id, label }));
    const templateDay = target.template && option?.templates?.find(({ id }) => id.endsWith(`--${target.template}`))?.id;
    let dayId = variants.some(({ id }) => id === variant.value) ? variant.value : templateDay || option?.dayId || target.dayId;
    if (!option && target.dayId) dayId = target.dayId;
    const selected = findResolvedDayById(content, dayId);
    // An old date document stays in the database after the feast got its own Proper. The reader never opens it.
    const shadowId = ['date', 'movable'].includes(kind.value) && (await reader.get(PROPER, documentId.value) ? documentId.value
      : !selected && String(content.dayOptions[0]?.dayId || '').split('--')[0]);
    if (shadowId) {
      const from = await reader.get(PROPER, content.dayOptions[0]?.dayId) || await reader.get(PROPER, shadowId) ? PROPER : DAY;
      const id = await reader.get(from, content.dayOptions[0]?.dayId) ? content.dayOptions[0].dayId : shadowId;
      if (sequence === viewSequence) { view.value = null; viewError.value = ''; shadow.value = { collection: from, id, title: documentTitle(from, await reader.get(from, id)) }; }
      return;
    }
    shadow.value = null;
    if (!selected) throw Object.assign(new Error('missing'), { code: 'day-missing' });
    const periodDay = content.itemsDays?.find(({ id }) => id === getPeriodDayDocumentId(day.period, day.week, day.dayOfWeek));
    let resolved = periodDay ? resolveDayAgainstPeriod(selected, periodDay) : selected;
    const temporal = days.filter((item) => item && item.id !== documentId.value);
    const choice = selected._assembly?.choice || '';
    const chosen = [selected._assembly?.template, choice, ...(draft._templates || [])].filter(Boolean);
    const rank = (item) => (chosen.includes(item.id) ? chosen.indexOf(item.id) : 99);
    let provenance = {};
    if (isSparse(draft)) {
      const currentDay = temporalSources(target).map((id) => content.itemsDays?.find((item) => item.id === id)).find(Boolean) || temporal[0] || {};
      ({ provenance } = assembleOffice({ proper: draft, office: officeDescriptorOf(day, draft._celebrationId), templates: new Map(commons.map((item) => [item.id, item])),
        choice: choice || CURRENT_DAY_CHOICE, currentDay, season: { period: day.period, periodPhase: day.periodPhase } }));
    }
    const complineId = getCompletoriumId(day.period, day.dayOfWeek, { ...selected, _ordo: option?.ordo });
    const compline = complineId ? await reader.get(COMPLINE, complineId) : null;
    const invitatory = invitatories.find(({ id }) => id === getDefaultInvitatoriumId(invitatories, day.period)) || null;
    let previewTarget = { date: target.date, diocese: target.diocese, dayId, query: target.query };
    if (hour.value === 'vesper1') {
      const eve = moment(target.date).subtract(1, 'day').format('YYYY-MM-DD');
      const eveContent = await store.fetchContentByDate(moment(eve).toDate(), { release: reader, diocese: target.diocese });
      const eveDay = resolveRuntimeDay(eve, { diocese: target.diocese });
      const evePeriod = eveContent.itemsDays?.find(({ id }) => id === getPeriodDayDocumentId(eveDay.period, eveDay.week, eveDay.dayOfWeek));
      const eveOption = eveContent.dayOptions[0];
      const eveOffice = eveOption?.day && { ...(evePeriod ? resolveDayAgainstPeriod(eveOption.day, evePeriod) : eveOption.day), _ordo: eveOption.ordo };
      // The same choice as on the public page: the eve decides whether its Vespers are of the next day.
      const first = eveningVespersModel(eveOffice, content, { isoWeekday: moment(eve).isoWeekday(), requestedDayId: dayId, periodDay: evePeriod }).firstVespers;
      const read = first && (first.sourceDayId === option?.dayId || variants.some(({ id }) => id === first.sourceDayId) || first.sourceDayId === dayId);
      previewTarget = read ? { date: eve, diocese: target.diocese, dayId: eveOption.dayId || '', query: { firstVespersDayId: dayId } } : null;
      if (read) {
        const parts = FIRST_VESPER_FIELDS.map((field) => [field, field.replace('vesper1', 'vesper')]);
        resolved = { ...resolved, ...Object.fromEntries(parts.map(([field, shown]) => [field, first.day[shown]])),
          _fieldSources: { ...resolved._fieldSources, ...Object.fromEntries(parts.map(([field, shown]) => [field, first.day._fieldSources?.[shown]])) } };
        if (evePeriod) temporal.push(await reader.get(DAY, evePeriod.id));
      }
    }
    const documents = new Map([...commons.map((item) => [`${TEMPLATE}/${item.id}`, item]), ...temporal.map((item) => [`${DAY}/${item.id}`, item])]);
    const cited = [...new Set(Object.values(resolved._fieldSources || {}).map((item) => item?.document))]
      .filter((id) => id && id !== documentId.value && !documents.has(`${DAY}/${id}`) && !documents.has(`${TEMPLATE}/${id}`));
    (await Promise.all(cited.flatMap((id) => [PROPER, DAY].map(async (name) => [`${name}/${id}`, await reader.get(name, id)]))))
      .forEach(([key, item]) => { if (item) documents.set(key, item); });
    if (sequence !== viewSequence) return;
    if (previewBox.value) previewHeight.value = `${previewBox.value.firstElementChild.offsetHeight}px`;
    templates.value = commons;
    view.value = {
      key: sequence, dayId, resolved, variants, invitatory, compline,
      context: { provenance, templates: [...commons].sort((a, b) => rank(a) - rank(b)), temporal, documents, hints: resolved._fieldSources },
      rows: documents,
      preview: previewTarget && { reader, hour: hour.value, ...previewTarget },
    };
    viewError.value = '';
    window.setTimeout(() => { if (sequence === viewSequence) { previewHeight.value = ''; showInPreview(openField.value); } }, 900);
  } catch (error) {
    if (sequence !== viewSequence) return;
    logger.error('[DayEditor] preview failed:', { code: error?.code });
    view.value = null;
    viewError.value = error?.code === 'day-missing' ? 'На гэтую дату чытач не паказвае гэты дзень. Выберыце іншую дату.' : 'Прагляд не сабраўся. Праверце злучэнне; праўкі засталіся ў рэдактары.';
  }
}
watch([row, place, variant, session, hour], () => {
  window.clearTimeout(viewTimer);
  viewTimer = window.setTimeout(buildView, view.value && !loading.value ? 350 : 0);
});
onBeforeUnmount(() => { window.clearTimeout(viewTimer); viewSequence += 1; });

/* ── Loading, saving, deleting ── */
function seedFor(name, id) {
  const entry = route.query.date ? calendarEntries(String(route.query.date), normalizeOrdoDiocese(route.query.diocese || currentOrdoDiocese()))
    .find((item) => item.collection === name && item.id === id) : null;
  return entry?.seed || (name === DAY ? periodSeed(id) : null);
}

async function load() {
  loading.value = true;
  loadError.value = '';
  row.value = null;
  source.value = null;
  pending.value = null;
  saved.value = null;
  view.value = null;
  viewError.value = '';
  shadow.value = null;
  openField.value = '';
  editingField.value = '';
  variant.value = '';
  try {
    const { query } = route;
    let id = String(route.params.id || '');
    if (id === 'new') {
      const wanted = getPeriodDayDocumentId(query._periodType, query._periodWeekNumber || NaN, query._dayOfWeek);
      await router.replace(wanted ? { name: 'AdminDayEditor', params: { id: wanted }, query: { source: DAY, create: '1' } } : { name: 'AdminOffice', query: { date: query.date } });
      return;
    }
    let name = COLLECTIONS.includes(query.source) ? query.source : '';
    if (!name) {
      const found = await loadDayEditorDocument(id, async (from, key) => {
        const item = await readEditorialDocument(from, key);
        return item.data || (item.pending ? item.source : null);
      });
      name = found.collection;
      if (found.choice) variant.value = id;
      id = found.id;
    }
    const item = await readEditorialDocument(name, id);
    let next = item.data;
    if (!item.source && !item.pending) {
      const seed = query.create ? seedFor(name, id) : null;
      if (!seed) throw new Error('Гэты запіс не знойдзены. Магчыма, яго выдалілі.');
      const copied = JSON.parse(sessionStorage.getItem(COPY_KEY) || 'null');
      sessionStorage.removeItem(COPY_KEY);
      next = { ...seed, ...copied, id };
      saved.value = { ...seed, id };
    } else saved.value = next && { ...next };
    collection.value = name;
    documentId.value = id;
    source.value = item.source;
    pending.value = item.pending;
    conflict.value = item.conflict;
    row.value = next && { ...next };
    season.value = name === TEMPLATE && ['advent', 'christmas', 'lent', 'easter'].includes(query.season) ? query.season : '';
    const shown = next || item.source;
    const available = hoursFor(name, shown, null);
    hour.value = available.find(({ key }) => key === (query.hour || (query.field && hourOfField(String(query.field))) || 'laudes'))?.key || available[0].key;
    openField.value = String(query.field || '');
    const diocese = normalizeOrdoDiocese(query.diocese || [].concat(shown._place || [])[0] || currentOrdoDiocese());
    const asked = /^\d{4}-\d{2}-\d{2}$/u.test(query.date) && placeOn(query.date, diocese, name, { ...shown, id });
    const target = asked || nextPlace(name, { ...shown, id }, { diocese });
    previewDiocese.value = target?.diocese || diocese;
    previewDate.value = target?.date || '';
    if (name === TEMPLATE && target && !query.season && seasonOn(target) && shown._seasonalVariants?.[seasonOn(target)]) season.value = seasonOn(target);
    try {
      session.value = await openEditorialReader();
    } catch (error) {
      logger.error('[DayEditor] reader failed:', { code: error?.code });
      viewError.value = 'Прагляд недаступны. Праверце злучэнне. Уласныя тэксты можна правіць.';
    }
  } catch (error) {
    logger.error('[DayEditor] load failed:', { code: error?.code });
    loadError.value = error?.code ? editorialErrorMessage(error, 'Не атрымалася загрузіць тэксты. Праверце злучэнне.') : error.message;
  } finally {
    loading.value = false;
  }
}

async function run(action) {
  if (saving.value) return;
  saving.value = true;
  try { await action(); } catch (error) {
    logger.error('[DayEditor] action failed:', { code: error?.code });
    notifyError(editorialErrorMessage(error));
  } finally { saving.value = false; }
}

/** A cleared part is absent in the stored document, never an empty string. */
function payload() {
  const next = { ...row.value };
  for (const [field, value] of Object.entries(next)) {
    if (value === undefined || (isBlankText(value) && typeof value !== 'boolean' && value !== null && !String(value).includes('from-day')
      && !sameValue(source.value?.[field] ?? null, value))) delete next[field];
  }
  return next;
}
const change = (next) => ({ collection: collection.value, documentId: documentId.value, source: source.value, next, title: title.value, version: pending.value?.version });

const save = () => run(async () => {
  const next = payload();
  if (!source.value && !hasOwnTexts(next)) { notifyError('Дадайце хаця б адзін тэкст, каб захаваць новы дзень.'); return; }
  await stageDocuments([change(next)]);
  saved.value = row.value;
  success('Захавана ў «Зменах на публікацыю»');
  const keep = { hour: hour.value, field: openField.value || undefined, season: season.value || undefined, date: previewDate.value || undefined, diocese: previewDiocese.value, source: collection.value };
  await router.replace({ name: 'AdminDayEditor', params: { id: documentId.value }, query: keep });
  await load();
});

function reset() {
  if (!window.confirm('Адкінуць незахаваныя праўкі?')) return;
  editingField.value = '';
  row.value = { ...saved.value };
}

const discard = () => {
  if (!window.confirm('Скасаваць падрыхтаваную змену? Апублікаваны тэкст застанецца ранейшым.')) return undefined;
  return run(async () => {
    const linked = pending.value.group ? (await readPendingChanges()).filter((item) => item.group === pending.value.group) : [pending.value];
    await discardChanges(linked);
    saved.value = row.value;
    success('Змена скасавана');
    if (source.value) await load(); else await router.replace({ name: 'AdminOffice' });
  });
};

const deleteConsequence = computed(() => {
  if (!source.value) return 'Гэты запіс яшчэ не апублікаваны. Падрыхтаваныя тэксты знікнуць.';
  if (kind.value === 'proper') return 'Пасля публікацыі ўласныя тэксты свята знікнуць. Замест іх чытач убачыць агульныя тэксты або тэксты дня. Само свята застанецца ў календары.';
  if (kind.value === 'period') return 'Пасля публікацыі ў гэты дзень не будзе літургічных тэкстаў, а святы не змогуць браць іх адсюль.';
  return 'Пасля публікацыі гэты запіс знікне з сайта і праграм. Папярэдняя публікацыя захаваецца для вяртання.';
});
const openDelete = () => run(async () => {
  const names = DEPENDENCY_SOURCES[collection.value];
  const reader = session.value?.reader || (await openEditorialReader()).reader;
  dependents.value = source.value ? dependentsOf(collection.value, documentId.value, await readCorpus(reader, names)) : [];
  deleteOpen.value = true;
});
const confirmDelete = () => run(async () => {
  await stageDocuments([change(null)]);
  saved.value = row.value;
  deleteOpen.value = false;
  success(source.value ? 'Выдаленне захавана ў «Зменах на публікацыю»' : 'Неапублікаваны запіс выдалены');
  if (source.value) await load(); else await router.replace({ name: 'AdminOffice' });
});

function copyTexts() {
  sessionStorage.setItem(COPY_KEY, JSON.stringify(copyableFields(row.value)));
  router.push({ name: 'AdminOffice', query: { copy: title.value } });
}
function goBack() {
  if (window.history.state?.back) router.back(); else router.push({ name: 'AdminOffice' });
}

watch(() => [route.name, route.params.id, route.query.source, route.query.create].join('|'), () => {
  if (route.name === 'AdminDayEditor' && !saving.value) load();
}, { immediate: true });
</script>

<style scoped>
.day-editor { max-width: 1440px; margin: 0 auto; padding: 0 20px 80px; }
.day-editor__bar { position: sticky; top: 0; z-index: 6; display: flex; align-items: center; gap: 8px; margin: 0 -20px; padding: 10px 20px; border-bottom: 1px solid var(--nav-border); background: rgb(var(--v-theme-background)); }
.day-editor__identity { flex: 1; min-width: 0; }
.day-editor__identity h1 { margin: 0; overflow: hidden; font-size: 1.2rem; font-weight: 700; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
.day-editor__identity p { margin: 0; color: var(--nav-muted); overflow: hidden; font-size: 0.875rem; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
.day-editor__narrow { display: none; }
.day-editor__state { display: flex; align-items: center; justify-content: center; gap: 14px; min-height: 40vh; }
.day-editor__status { margin-top: 14px; }
.day-editor__status:empty { display: none; }
.day-editor__scope { max-width: 75ch; margin: 14px 0 0; color: var(--nav-muted); line-height: 1.5; }
.day-editor__hours { position: sticky; top: 64px; z-index: 5; display: flex; gap: 4px; margin: 8px -20px 0; padding: 6px 20px; overflow-x: auto; background: rgb(var(--v-theme-background)); scrollbar-width: none; }
.day-editor__hours button { flex: none; min-height: 44px; padding: 0 12px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--nav-muted); font: inherit; font-size: 0.9375rem; cursor: pointer; }
.day-editor__hours button[aria-current] { border-bottom-color: rgb(var(--v-theme-primary)); color: var(--nav-on-surface); font-weight: 650; }
.day-editor__hours button:focus-visible { outline: 2px solid var(--chrome-accent); outline-offset: -2px; border-radius: 8px; }
.day-editor__mode { display: none; margin-top: 12px; }
.day-editor__columns { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 40px; margin-top: 16px; }
.day-editor__parts ul { margin: 0; padding: 0; list-style: none; }
.day-editor__parts-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; min-height: 40px; }
.day-editor h2 { margin: 0; font-size: 1.1rem; line-height: 1.3; }
.day-editor__season { flex: 0 1 240px; }
.day-editor__linked { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 4px; }
.day-editor__linked div { flex: 1 1 260px; }
.day-editor__linked p { margin: 4px 0 0; color: var(--nav-muted); font-size: 0.875rem; line-height: 1.45; }
.day-editor__preview { position: sticky; top: 124px; display: flex; flex-direction: column; max-height: calc(100dvh - 140px); }
.day-editor__preview-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 12px 0; }
.day-editor__reader { padding: 20px; overflow-y: auto; border: 1px solid var(--nav-border); border-radius: 12px; }
.day-editor__empty { color: var(--nav-muted); line-height: 1.5; }
@media (max-width: 1099px) {
  .day-editor__mode { display: inline-flex; }
  .day-editor__columns { grid-template-columns: minmax(0, 1fr); }
  .day-editor__columns--edit .day-editor__preview, .day-editor__columns--preview .day-editor__parts { display: none; }
  .day-editor__preview { position: static; max-height: none; }
  .day-editor__reader { overflow: visible; }
}
@media (max-width: 600px) {
  .day-editor { padding: 0 14px 64px; }
  .day-editor__bar { flex-wrap: nowrap; margin: 0 -14px; padding: 8px 6px; gap: 2px; }
  .day-editor__identity h1 { font-size: 1.05rem; }
  .day-editor__hours { top: 61px; margin-inline: -14px; padding-inline: 10px; }
  .day-editor__wide { display: none; }
  .day-editor__narrow { display: inline; }
  .day-editor__reader { padding: 8px 2px; border: 0; }
}
</style>
