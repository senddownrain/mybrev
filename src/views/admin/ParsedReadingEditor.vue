<template>
  <v-container class="reading-editor">
    <header class="reading-editor__header">
      <v-btn
        icon="mdi-arrow-left"
        variant="text"
        aria-label="Назад да чытанняў"
        @click="goBack"
      />
      <div>
        <h1>{{ isNew ? 'Новыя чытанні' : 'Чытанні Імшы' }}</h1>
      </div>
      <v-spacer />
      <v-btn
        color="primary"
        rounded="pill"
        :loading="saving"
        :disabled="!editable || !dirty"
        class="text-none"
        data-test="save-reading"
        @click="save"
      >
        Захаваць праўкі
      </v-btn>
    </header>

    <div v-if="loading" class="reading-editor__loading">
      <v-progress-circular indeterminate color="primary" size="54" />
      <span>Загрузка чытанняў...</span>
    </div>

    <v-alert v-else-if="loadError" type="error" variant="tonal">
      {{ loadError }}
    </v-alert>

    <template v-else>
      <EditorialStatus :pending="pending" :conflict="conflict" :busy="saving" class="mb-5" @discard="discard" />
      <v-alert v-if="projectionOf" type="info" variant="tonal" class="mb-5">
        Гэтыя тэксты паўтараюць адзін з набораў іншага запісу. Праўце іх там, і тут яны абновяцца самі.
        <template #append><v-btn variant="text" class="text-none" :to="{ name: 'AdminParsedReadingEditor', params: { id: projectionOf } }">Адкрыць</v-btn></template>
      </v-alert>
      <v-alert v-if="validationErrors.length" type="warning" variant="tonal" class="mb-5" closable @click:close="validationErrors = []">
        <div class="font-weight-bold mb-2">Праверце палі</div>
        <ul class="pl-5"><li v-for="message in validationErrors" :key="message">{{ message }}</li></ul>
      </v-alert>
      <div v-if="hasData" class="reading-editor__toolbar">
        <v-btn-toggle v-model="mode" mandatory variant="outlined" density="comfortable" aria-label="Рэжым">
          <v-btn value="edit" class="text-none">Рэдагаваць</v-btn>
          <v-btn value="preview" class="text-none" data-test="preview-reading">Як убачыць чытач</v-btn>
        </v-btn-toggle>
        <v-spacer />
        <v-btn v-if="!isNew && editable" variant="text" color="error" class="text-none" data-test="delete-reading" @click="openDelete">Выдаліць чытанні</v-btn>
      </div>

    <div v-if="hasData && mode === 'preview'" class="reading-editor__preview">
      <v-btn-toggle v-if="previewCycles.length" v-model="previewCycle" mandatory variant="outlined" density="compact" class="mb-4" aria-label="Цыкл">
        <v-btn v-for="cycle in previewCycles" :key="cycle" :value="cycle" class="text-none">Цыкл {{ cycle }}</v-btn>
      </v-btn-toggle>
      <v-btn-toggle v-if="setsDraft?.sets.length > 1" v-model="activeSetIndex" mandatory variant="outlined" density="compact" class="mb-4 ml-2" aria-label="Набор">
        <v-btn v-for="(set, index) in setsDraft.sets" :key="set.id" :value="index" class="text-none">{{ set.label || set.id }}</v-btn>
      </v-btn-toggle>
      <ParsedReadingCard :key="previewKey" :reading="previewReading" />
    </div>

    <fieldset v-else-if="hasData" class="reading-editor__fields" :disabled="!editable" :inert="!editable">
      <v-card class="reading-editor__card mb-5" elevation="0">
        <v-card-title>Для якога дня</v-card-title>
        <v-card-subtitle>
          Чытач убачыць чытанні ў гэты дзень.
        </v-card-subtitle>
        <v-card-text>
          <v-row>
            <v-col cols="12" md="8">
              <v-text-field
                v-model="draft.title"
                label="Назва дня або святкавання"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
            <v-col cols="12" md="4">
              <v-select
                v-model="draft.year"
                :items="cycleOptions"
                label="Літургічны цыкл"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
            <v-col cols="12" md="6">
              <v-select
                v-model="draft.sourceType"
                :items="sourceOptions"
                label="Тып дня"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
            <v-col cols="12" md="6">
              <v-text-field
                v-model="draft.variant"
                label="Асобны варыянт (неабавязкова)"
                placeholder="Напрыклад: vigil"
                variant="outlined"
                hint="Патрэбна толькі калі ў аднаго святкавання ёсць асобныя наборы чытанняў."
                persistent-hint
              />
            </v-col>
          </v-row>

          <v-alert v-if="draft.sourceType === 'linked'" type="info" variant="tonal" class="mt-3">
            Чытанні прывязаны да дня, з якога вы адкрылі рэдактар. 
          </v-alert>

          <v-row v-else-if="draft.sourceType === 'period'" class="mt-1">
            <v-col cols="12" md="4">
              <v-select
                v-model="draft.periodType"
                :items="periodOptions"
                label="Літургічны перыяд"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
            <v-col cols="12" md="4">
              <v-text-field
                v-model.number="draft.periodWeekNumber"
                label="Тыдзень"
                type="number"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
            <v-col cols="12" md="4">
              <v-select
                v-model="draft.dayOfWeek"
                :items="dayOptions"
                label="Дзень тыдня"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
          </v-row>

          <v-row v-else-if="draft.sourceType === 'date'" class="mt-1">
            <v-col cols="12" md="6">
              <v-text-field
                v-model="draft.date"
                label="Каляндарная дата"
                placeholder="ДД.ММ"
                variant="outlined"
                hint="Напрыклад: 25.12"
                persistent-hint
              />
            </v-col>
          </v-row>

          <v-row v-else-if="draft.sourceType === 'feast'" class="mt-1">
            <v-col cols="12" md="8">
              <v-select
                v-model="draft.feast"
                :items="feastOptions"
                label="Рухомае свята"
                variant="outlined"
                hide-details="auto"
              />
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>

    <div v-if="setsDraft">
      <section class="reading-editor__section-heading">
        <div>
          <h2>Наборы чытанняў Імшы</h2>
        </div>
      </section>
      <MassReadingSetsEditor
        v-model:active="activeSetIndex"
        :model-value="setsDraft"
        :original="setsOriginal"
        @reset-set="resetSet"
      />
    </div>

    <v-form v-else @submit.prevent="save">
      <section class="reading-editor__section-heading">
        <div>
          <h2>Чытанні</h2>
        </div>
        <v-btn
          variant="tonal"
          rounded="pill"
          prepend-icon="mdi-plus"
          class="text-none"
          @click="addReadingSection"
        >
          Дадаць яшчэ адно
        </v-btn>
        <v-btn variant="text" class="text-none" @click="startStructuredSets">Некалькі набораў (вігілія, ноч, дзень)</v-btn>
      </section>

      <v-expansion-panels v-model="openReadingPanels" multiple class="reading-editor__panels mb-5">
        <v-expansion-panel
          v-for="section in sortedReadingSections"
          :key="section.key"
          :value="section.key"
          class="reading-editor__panel"
          elevation="0"
        >
          <v-expansion-panel-title>
            <div class="reading-editor__panel-title">
              <span>{{ readingSectionLabel(section.key) }}</span>
              <span v-if="section.bible" class="reading-editor__reference">{{ section.bible }}</span>
            </div>
          </v-expansion-panel-title>
          <v-expansion-panel-text>
            <v-row>
              <v-col cols="12" md="4">
                <v-text-field v-model="section.bible" label="Біблійная спасылка" variant="outlined" />
              </v-col>
              <v-col cols="12" md="8">
                <v-text-field
                  v-model="section.comment"
                  label="Кароткі сэнсавы загаловак"
                  variant="outlined"
                />
              </v-col>
              <v-col cols="12">
                <v-text-field
                  v-model="section.title"
                  label="Літургічны ўступ"
                  placeholder="Чытанне кнігі..."
                  variant="outlined"
                />
              </v-col>
              <v-col cols="12">
                <label class="reading-editor__field-label">Тэкст</label>
                <CheckedQuillEditor
                  v-model:content="section.text"
                  profile="reading"
                />
              </v-col>
            </v-row>
            <div v-for="(alternative, index) in section.alternatives || []" :key="index" class="mt-5">
              <div class="d-flex align-center justify-space-between mb-3">
                <strong>Альтэрнатыўнае чытанне {{ index + 1 }}</strong>
                <v-btn variant="text" color="error" @click="section.alternatives.splice(index, 1)">Прыбраць</v-btn>
              </div>
              <v-text-field v-model="alternative.bible" label="Біблійная спасылка" variant="outlined" />
              <v-text-field v-model="alternative.comment" label="Кароткі сэнсавы загаловак" variant="outlined" />
              <v-text-field v-model="alternative.title" label="Літургічны ўступ" variant="outlined" />
              <v-textarea v-model="alternative.text" label="Тэкст" rows="5" auto-grow variant="outlined" />
            </div>
            <v-btn variant="text" prepend-icon="mdi-plus" class="mt-3" @click="addAlternative(section)">Дадаць альтэрнатыўнае чытанне</v-btn>
            <div v-if="section.key !== 'reading1'" class="d-flex justify-end mt-3">
              <v-btn
                color="error"
                variant="text"
                prepend-icon="mdi-delete-outline"
                class="text-none"
                @click="removeReadingSection(section.key)"
              >
                Прыбраць гэта чытанне
              </v-btn>
            </div>
          </v-expansion-panel-text>
        </v-expansion-panel>
      </v-expansion-panels>

      <v-card class="reading-editor__card mb-5" elevation="0">
        <v-card-title>Секвенцыя</v-card-title>
        <v-card-text>
          <v-textarea v-model="draft.sequence.text" label="Тэкст секвенцыі (калі ёсць)" rows="6" auto-grow variant="outlined" />
        </v-card-text>
      </v-card>

      <v-card class="reading-editor__card mb-5" elevation="0">
        <v-card-title>Рэспансарыйны псальм</v-card-title>
        <v-card-text>
          <v-row>
            <v-col cols="12" md="5">
              <v-text-field v-model="draft.psalm.bible" label="Спасылка на псальм" variant="outlined" />
            </v-col>
            <v-col cols="12" md="7">
              <v-text-field v-model="draft.psalm.chorus" label="Рэфрэн" variant="outlined" />
            </v-col>
            <v-col cols="12">
              <v-text-field
                v-model="draft.psalm.altChorus"
                label="Альтэрнатыўны рэфрэн (неабавязкова)"
                variant="outlined"
              />
            </v-col>
          </v-row>

          <div class="reading-editor__verses">
            <div v-for="(verse, index) in draft.psalm.verses" :key="index" class="reading-editor__verse">
              <v-textarea
                v-model="draft.psalm.verses[index]"
                :label="`Страфа ${index + 1}`"
                rows="3"
                auto-grow
                variant="outlined"
                hide-details="auto"
              />
              <v-btn
                v-if="draft.psalm.verses.length > 1"
                icon="mdi-close"
                size="small"
                variant="text"
                aria-label="Прыбраць страфу"
                @click="draft.psalm.verses.splice(index, 1)"
              />
            </div>
          </div>
          <v-btn variant="text" prepend-icon="mdi-plus" class="text-none" @click="draft.psalm.verses.push('')">
            Дадаць страфу
          </v-btn>
        </v-card-text>
      </v-card>

      <v-card class="reading-editor__card mb-5" elevation="0">
        <v-card-title>Спеў перад Евангеллем</v-card-title>
        <v-card-text>
          <v-row>
            <v-col cols="12" md="4">
              <v-text-field
                v-model="draft.alleluia.bible"
                label="Біблійная спасылка (неабавязкова)"
                variant="outlined"
              />
            </v-col>
            <v-col cols="12" md="8">
              <v-textarea v-model="draft.alleluia.verse" label="Верш" rows="3" auto-grow variant="outlined" />
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>

      <v-card class="reading-editor__card mb-5" elevation="0">
        <v-card-title>Евангелле</v-card-title>
        <v-card-text>
          <v-row>
            <v-col cols="12" md="4">
              <v-text-field v-model="draft.gospel.bible" label="Біблійная спасылка" variant="outlined" />
            </v-col>
            <v-col cols="12" md="8">
              <v-text-field
                v-model="draft.gospel.comment"
                label="Кароткі сэнсавы загаловак"
                variant="outlined"
              />
            </v-col>
            <v-col cols="12">
              <v-text-field
                v-model="draft.gospel.title"
                label="Літургічны ўступ"
                placeholder="+ Чытанне святога Евангелля паводле..."
                variant="outlined"
              />
            </v-col>
            <v-col cols="12">
              <label class="reading-editor__field-label">Тэкст Евангелля</label>
              <v-textarea
                v-if="draft.gospel.italicLines?.length"
                v-model="draft.gospel.text"
                rows="12"
                auto-grow
                variant="outlined"
              />
              <CheckedQuillEditor
                v-else
                v-model:content="draft.gospel.text"
                profile="reading"
              />
            </v-col>
            <v-col v-if="draft.gospel.italicLines?.length" cols="12">
              <v-textarea v-model="gospelItalicLines" label="Радкі курсівам (па адным у радку)" rows="5" auto-grow variant="outlined" />
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>

    </v-form>
    </fieldset>
    </template>

    <v-dialog v-model="deleteOpen" max-width="560">
      <v-card data-test="delete-reading-dialog">
        <v-card-title class="text-wrap">Выдаліць чытанні «{{ draft.title }}»?</v-card-title>
        <v-card-text>
          <p>Пасля публікацыі гэтыя чытанні знікнуць з сайта і праграм. Калі іншых чытанняў на гэты дзень няма, чытач іх не ўбачыць.</p>
          <template v-if="linked.length">
            <p class="mt-3">Тэксты адсюль выкарыстоўваюць:</p>
            <ul class="pl-5"><li v-for="row in linked" :key="row.id">{{ row.data.title || row.id }}</li></ul>
            <v-checkbox v-model="deleteLinked" label="Выдаліць і гэтыя звязаныя чытанні" hide-details />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn class="text-none" @click="deleteOpen = false">Не выдаляць</v-btn>
          <v-btn color="error" variant="flat" class="text-none" :disabled="linked.length > 0 && !deleteLinked" :loading="saving" data-test="confirm-delete-reading" @click="confirmDelete">Падрыхтаваць выдаленне</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { collection, doc, getDocsFromServer, query as firestoreQuery, where } from 'firebase/firestore';
import CheckedQuillEditor from '@/components/admin/CheckedQuillEditor.vue';
import EditorialStatus from '@/components/admin/EditorialStatus.vue';
import MassReadingSetsEditor from '@/components/admin/MassReadingSetsEditor.vue';
import ParsedReadingCard from '@/components/readings/ParsedReadingCard.vue';
import { discardChanges, editorialErrorMessage, readEditorialDocument, readPendingChanges, stageDocuments } from '@/services/editorialService';
import { useUnsavedGuard } from '@/composables/useUnsavedGuard';
import { hasMassReadingSets, readingViewOfSet, setCycles } from '@/utils/massReadingSets';
import {
  buildSetsPayload,
  createSetsDraft,
  emptySet,
  linkedProjectionUpdates,
  sanitizeSetsDraft,
  setFromLegacy,
  validateSetsDraft,
} from '@/utils/massReadingSetsEditor';
import { overlayRows } from '@/utils/editorial/dependencies.mjs';
import { db } from '@/plugins/firebase';
import { FEAST_NAME_MAP } from '@/constants/liturgicalFeastsMap';
import { useNotifier } from '@/composables/useNotifier';
import {
  applyReadingIdentity,
  buildParsedReadingPayload,
  createAdditionalReadingSection,
  createParsedReadingDraft,
  suggestParsedReadingDocumentId,
  validateParsedReadingDraft,
  validateReadingIdentity,
} from '@/utils/parsedReadingEditor';
import { readingBinding } from '@/utils/editorial/readingBinding.mjs';
import { currentOrdoDiocese } from '@/utils/ordoDiocese';
import moment from '@/utils/moment-be';

const route = useRoute();
const router = useRouter();
const { notifySuccess, notifyError } = useNotifier();

const documentId = computed(() => String(route.params.id || 'new'));
const isNew = computed(() => documentId.value === 'new');
const loading = ref(true);
const saving = ref(false);
const loadError = ref('');
const validationErrors = ref([]);
const original = ref(null);
const draft = ref(createParsedReadingDraft());
const gospelItalicLines = computed({
  get: () => (draft.value.gospel.italicLines || []).join('\n'),
  set: (value) => { draft.value.gospel.italicLines = String(value).split('\n').map((line) => line.trim()).filter(Boolean); },
});
const openReadingPanels = ref(['reading1']);

// Structured Mass reading sets (`massReadings`): edited as a whole draft;
// «Адмяніць» drops it, «Адмяніць змены набору» restores one set.
const setsDraft = ref(null);
const setsOriginal = ref(null);
const activeSetIndex = ref(0);
const mode = ref('edit');
const pending = ref(null);
const conflict = ref(false);
const source = ref(null);
const savedState = ref('');
const linked = ref([]);
const deleteOpen = ref(false);
const deleteLinked = ref(false);
const previewCycle = ref('');

const stateOf = () => JSON.stringify([draft.value, setsDraft.value]);
const dirty = computed(() => !loading.value && hasData.value && stateOf() !== savedState.value);
const hasData = computed(() => isNew.value || Boolean(original.value));
const projectionOf = computed(() => (original.value?._massReadingsRef?.projected ? original.value._massReadingsRef.doc : ''));
const editable = computed(() => !loading.value && !loadError.value && hasData.value && !pending.value?.releaseId && !projectionOf.value);
useUnsavedGuard(() => dirty.value);

const previewCycles = computed(() => {
  const set = setsDraft.value?.sets[activeSetIndex.value];
  return set ? setCycles(set) : [];
});
const previewReading = computed(() => {
  if (!setsDraft.value) return { ...buildParsedReadingPayload(draft.value, original.value || {}), id: documentId.value };
  const set = sanitizeSetsDraft(setsDraft.value).sets[activeSetIndex.value];
  return readingViewOfSet({ id: documentId.value, title: draft.value.title }, set, previewCycle.value || String(route.query.year || ''));
});
const previewKey = computed(() => JSON.stringify(previewReading.value));

function resetSet(index) {
  const source = setsOriginal.value?.sets?.[index];
  if (source) setsDraft.value.sets[index] = JSON.parse(JSON.stringify(source));
}

function startStructuredSets() {
  const payload = buildParsedReadingPayload(draft.value, original.value || {});
  const hasText = payload.reading1 || payload.gospel?.text;
  const set = hasText ? setFromLegacy(payload) : { ...emptySet(), id: 'mass' };
  setsDraft.value = { schema: 1, flatSet: set.id, sets: [set] };
  setsOriginal.value = { schema: 1, flatSet: set.id, sets: [] };
  activeSetIndex.value = 0;
}

const sourceOptions = computed(() => [
  ...(!isNew.value && draft.value.sourceType === 'linked'
    ? [{ title: 'Дзень, з якога адкрыты рэдактар', value: 'linked' }]
    : []),
  { title: 'Дзень літургічнага перыяду', value: 'period' },
  { title: 'Каляндарная дата', value: 'date' },
  { title: 'Рухомае свята', value: 'feast' },
]);

const cycleOptions = [
  { title: 'Агульныя для ўсіх цыклаў', value: null },
  { title: 'Нядзельны цыкл A', value: 'A' },
  { title: 'Нядзельны цыкл B', value: 'B' },
  { title: 'Нядзельны цыкл C', value: 'C' },
  { title: 'Будні — год I', value: '1' },
  { title: 'Будні — год II', value: '2' },
];

const periodOptions = [
  { title: 'Адвэнт', value: 'advent' },
  { title: 'Калядны перыяд', value: 'christmas' },
  { title: 'Звычайны перыяд', value: 'ordinary' },
  { title: 'Вялікі пост', value: 'lent' },
  { title: 'Вялікі тыдзень', value: 'holyweek' },
  { title: 'Велікодны перыяд', value: 'easter' },
];

const dayOptions = [
  { title: 'Нядзеля', value: 1 },
  { title: 'Панядзелак', value: 2 },
  { title: 'Аўторак', value: 3 },
  { title: 'Серада', value: 4 },
  { title: 'Чацвер', value: 5 },
  { title: 'Пятніца', value: 6 },
  { title: 'Субота', value: 7 },
];

const feastLabels = {
  holyFamily: 'Святая Сям’я',
  baptismOfLord: 'Хрост Пана',
  holyTrinity: 'Найсвяцейшая Тройца',
  christKing: 'Хрыстус, Валадар Сусвету',
  sacredHeartOfJesus: 'Найсвяцейшае Сэрца Езуса',
  immaculateHeartOfMary: 'Беззаганнае Сэрца Марыі',
  christTheHighPriest: 'Хрыстус, Найвышэйшы і Вечны Святар',
  ashWednesday: 'Папяльцовая серада',
  easterSunday: 'Велікодная нядзеля',
  pentecost: 'Спасланне Духа Святога',
  maryMotherChurch: 'Марыя, Маці Касцёла',
  palmSunday: 'Пальмовая нядзеля',
  corpusChristi: 'Найсвяцейшае Цела і Кроў Хрыста',
  ascension: 'Унебаўшэсце Пана',
};

const feastOptions = Object.entries(FEAST_NAME_MAP).map(([key, value]) => ({
  title: feastLabels[key] || key,
  value,
}));

const sortedReadingSections = computed(() => [...draft.value.readingSections].sort(
  (left, right) => Number(left.key.replace('reading', '')) - Number(right.key.replace('reading', '')),
));

function normalizedSeedDate(value) {
  const parsed = moment(String(value || ''), ['YYYY-MM-DD', 'DD.MM', 'D.M'], true);
  return parsed.isValid() ? parsed.format('DD.MM') : '';
}

function querySeed() {
  const query = route.query;
  const day = moment(String(query.date || query._date || ''), 'YYYY-MM-DD', true);
  const binding = day.isValid() && readingBinding(day.format('YYYY-MM-DD'), currentOrdoDiocese(), String(query.dayId || query.returnDayId || ''));
  if (binding) return binding;
  return {
    type: String(query.type || ''),
    dayId: String(query.dayId || query.returnDayId || ''),
    date: normalizedSeedDate(query._date),
    feast: String(query.feastName || query.feast || ''),
    periodType: String(query._periodType || query.periodType || 'ordinary'),
    periodWeekNumber: Number(query._periodWeekNumber || query.periodWeekNumber || 1),
    dayOfWeek: Number(query._dayOfWeek || query.dayOfWeek || 1),
    year: String(query.year || ''),
  };
}

async function load() {
  loading.value = true;
  loadError.value = '';
  validationErrors.value = [];
  original.value = null;
  source.value = null;
  pending.value = null;
  conflict.value = false;
  setsDraft.value = null;
  setsOriginal.value = null;
  mode.value = 'edit';
  try {
    if (isNew.value) {
      const seed = querySeed();
      draft.value = createParsedReadingDraft({}, seed);
      // Never by a day ID alone: readers look readings up by date, feast or period.
      draft.value.sourceType = ['period', 'date', 'feast'].includes(seed.type) ? seed.type : seed.date ? 'date' : seed.feast ? 'feast' : 'period';
      draft.value.variant = seed.variant || '';
    } else {
      const row = await readEditorialDocument('readings', documentId.value);
      if (!row.source && !row.pending) throw new Error('Гэты набор чытанняў не знойдзены. Магчыма, яго выдалілі.');
      source.value = row.source;
      pending.value = row.pending;
      conflict.value = row.conflict;
      original.value = row.data;
      draft.value = createParsedReadingDraft(row.data || row.source || {});
      if (hasMassReadingSets(original.value)) {
        setsDraft.value = createSetsDraft(original.value);
        setsOriginal.value = createSetsDraft(original.value);
        const requested = setsDraft.value.sets.findIndex((set) => set.id === String(route.query.set || ''));
        activeSetIndex.value = Math.max(requested, 0);
      }
      openReadingPanels.value = ['reading1'];
    }
    savedState.value = stateOf();
  } catch (error) {
    loadError.value = error.code ? editorialErrorMessage(error, 'Не атрымалася загрузіць чытанні. Праверце злучэнне.') : error.message;
  } finally {
    loading.value = false;
  }
}

function readingSectionLabel(key) {
  const number = Number(String(key).replace('reading', ''));
  if (number === 1) return 'Першае чытанне';
  if (number === 2) return 'Другое чытанне';
  return `Чытанне ${number}`;
}

function addReadingSection() {
  const section = createAdditionalReadingSection(draft.value.readingSections);
  draft.value.readingSections.push(section);
  openReadingPanels.value.push(section.key);
}

function addAlternative(section) {
  if (!Array.isArray(section.alternatives)) section.alternatives = [];
  section.alternatives.push({ bible: '', comment: '', title: '', text: '' });
}

function removeReadingSection(key) {
  draft.value.readingSections = draft.value.readingSections.filter((section) => section.key !== key);
  openReadingPanels.value = openReadingPanels.value.filter((value) => value !== key);
}

function readingsRoute(targetId = '') {
  const requestedDate = moment(String(route.query.date || route.query._date || ''), [
    'YYYY-MM-DD',
    'DD.MM',
    'D.M',
  ], true);
  const date = requestedDate.isValid()
    ? requestedDate.format('YYYY-MM-DD')
    : moment().format('YYYY-MM-DD');
  const query = {};
  const dayId = draft.value.linkedDayId || String(route.query.dayId || route.query.returnDayId || '');
  if (dayId) query.dayId = dayId;
  if (targetId) query.readingId = targetId;
  if (draft.value.year) query.year = draft.value.year;
  if (setsDraft.value?.sets?.[activeSetIndex.value]) query.set = setsDraft.value.sets[activeSetIndex.value].id;
  return { name: 'ReadingsByDate', params: { date }, query };
}

function goBack() {
  router.push(readingsRoute(isNew.value ? '' : documentId.value));
}

/** Linked documents repeat the texts of a set. They are read with their own prepared changes. */
async function readLinked() {
  if (isNew.value) return [];
  const [published, changes] = await Promise.all([
    getDocsFromServer(firestoreQuery(collection(db, 'readings'), where('_massReadingsRef.doc', '==', documentId.value))),
    readPendingChanges(),
  ]);
  const own = changes.filter((row) => row.collection === 'readings');
  const rows = overlayRows('readings', published.docs.map((item) => ({ ...item.data(), id: item.id })), own);
  return Promise.all(rows.filter((row) => row._massReadingsRef?.doc === documentId.value)
    .map(async ({ id }) => ({ id, ...await readEditorialDocument('readings', id) })));
}

const itemOf = (row, next) => ({ collection: 'readings', documentId: row.id, source: row.source, next, title: row.data?.title || row.id, version: row.pending?.version });

async function newDocumentId() {
  const suggested = suggestParsedReadingDocumentId(draft.value);
  if (suggested) {
    const existing = await readEditorialDocument('readings', suggested);
    if (existing.source || existing.pending) return { id: suggested, exists: true };
    return { id: suggested };
  }
  // A calendar date has no canonical ID: compare the date, cycle and variant instead.
  const wanted = applyReadingIdentity({}, draft.value);
  const same = await getDocsFromServer(firestoreQuery(collection(db, 'readings'), where('_date', '==', wanted._date)));
  const twin = same.docs.find((item) => (item.data().year || null) === (wanted.year || null) && (item.data()._variant || '') === (wanted._variant || '')
    && !item.data()._dayId);
  return twin ? { id: twin.id, exists: true } : { id: doc(collection(db, 'readings')).id };
}

async function save() {
  if (saving.value || !editable.value) return;
  validationErrors.value = setsDraft.value
    ? [...validateReadingIdentity(draft.value), ...validateSetsDraft(setsDraft.value)] : validateParsedReadingDraft(draft.value);
  if (validationErrors.value.length) {
    mode.value = 'edit';
    window.scrollTo({ top: 0 });
    return;
  }
  saving.value = true;
  try {
    let targetId = documentId.value;
    if (isNew.value) {
      const target = await newDocumentId();
      if (target.exists) {
        validationErrors.value = ['Чытанні для гэтага дня, цыкла і варыянта ўжо ёсць. Адкрыйце іх з раздзела «Чытанні» або ўкажыце іншы варыянт.'];
        window.scrollTo({ top: 0 });
        return;
      }
      targetId = target.id;
    }
    const items = [];
    if (setsDraft.value) {
      const rows = await readLinked();
      const ids = new Set(setsDraft.value.sets.map((set) => set.id));
      const orphan = rows.filter((row) => row.data && !ids.has(row.data._massReadingsRef.set));
      if (orphan.length) {
        validationErrors.value = [`Набор нельга прыбраць або перайменаваць: яго выкарыстоўваюць ${orphan.map((row) => `«${row.data.title || row.id}»`).join(', ')}. Спачатку выдаліце гэтыя чытанні.`];
        window.scrollTo({ top: 0 });
        return;
      }
      if (setsDraft.value.flatSet && !ids.has(setsDraft.value.flatSet)) setsDraft.value.flatSet = setsDraft.value.sets[0].id;
      const updates = linkedProjectionUpdates(setsDraft.value, rows.map((row) => row.data).filter(Boolean));
      items.push(...updates.map(({ id, data }) => itemOf(rows.find((row) => row.id === id), data)));
    }
    const base = applyReadingIdentity(original.value || {}, draft.value);
    const next = setsDraft.value ? buildSetsPayload(base, setsDraft.value) : buildParsedReadingPayload(draft.value, original.value || {});
    items.unshift({ collection: 'readings', documentId: targetId, source: source.value, next, title: draft.value.title, version: pending.value?.version });
    await stageDocuments(items, { group: items.length > 1 ? `readings-${targetId}` : undefined });
    savedState.value = stateOf();
    notifySuccess('Захавана ў «Зменах на публікацыю»');
    if (isNew.value) await router.replace({ name: 'AdminParsedReadingEditor', params: { id: targetId }, query: route.query });
    else await load();
  } catch (error) {
    notifyError(editorialErrorMessage(error));
  } finally {
    saving.value = false;
  }
}

async function openDelete() {
  saving.value = true;
  try {
    linked.value = (await readLinked()).filter((row) => row.data);
    deleteLinked.value = false;
    deleteOpen.value = true;
  } catch (error) {
    notifyError(editorialErrorMessage(error, 'Не атрымалася праверыць звязаныя чытанні. Паўтарыце.'));
  } finally {
    saving.value = false;
  }
}

async function confirmDelete() {
  saving.value = true;
  try {
    const items = [itemOf({ id: documentId.value, source: source.value, pending: pending.value, data: original.value }, null),
      ...linked.value.map((row) => itemOf(row, null))];
    await stageDocuments(items, { group: items.length > 1 ? `readings-${documentId.value}` : undefined });
    savedState.value = stateOf();
    deleteOpen.value = false;
    const published = Boolean(source.value);
    notifySuccess(published ? 'Выдаленне захавана ў «Зменах на публікацыю»' : 'Неапублікаваныя чытанні выдалены');
    if (published) await load();
    else await router.push({ name: 'AdminEditorialChanges' });
  } catch (error) {
    notifyError(editorialErrorMessage(error));
  } finally {
    saving.value = false;
  }
}

async function discard() {
  if (!window.confirm('Скасаваць падрыхтаваную змену? Апублікаваны тэкст застанецца ранейшым.')) return;
  saving.value = true;
  try {
    const all = pending.value.group ? (await readPendingChanges()).filter((row) => row.group === pending.value.group) : [pending.value];
    await discardChanges(all);
    savedState.value = stateOf();
    notifySuccess('Змена скасавана');
    if (source.value) await load();
    else await router.push({ name: 'AdminEditorialChanges' });
  } catch (error) {
    notifyError(editorialErrorMessage(error));
  } finally {
    saving.value = false;
  }
}

watch(documentId, load, { immediate: true });
</script>

<style scoped>
.reading-editor {
  width: min(100%, 1050px);
  padding: 22px 16px 80px !important;
}

.reading-editor__header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}

.reading-editor__header h1,
.reading-editor__section-heading h2,
.reading-editor__eyebrow {
  margin: 0;
}

.reading-editor__header h1 {
  font-size: clamp(1.45rem, 4vw, 2rem);
  line-height: 1.15;
}

.reading-editor__eyebrow {
  margin-bottom: 4px;
  color: rgb(var(--v-theme-primary));
  font-size: 0.7rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.reading-editor__loading {
  display: grid;
  min-height: 45vh;
  place-items: center;
  align-content: center;
  gap: 16px;
  color: var(--nav-muted);
}

.reading-editor__card,
.reading-editor__panel {
  border: 1px solid var(--nav-border);
  border-radius: 20px !important;
  background: var(--nav-surface);
}

.reading-editor__card :deep(.v-card-title) {
  padding: 20px 20px 4px;
  font-weight: 750;
}

.reading-editor__card :deep(.v-card-subtitle) {
  padding: 0 20px 10px;
  white-space: normal;
}

.reading-editor__card :deep(.v-card-text) {
  padding: 18px 20px 20px;
}

.reading-editor__section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 28px 4px 14px;
}

.reading-editor__panels {
  display: grid;
  gap: 12px;
}

.reading-editor__panel-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  width: 100%;
  gap: 18px;
  padding-right: 12px;
  font-weight: 720;
}

.reading-editor__reference {
  color: var(--nav-muted);
  font-size: 0.78rem;
  font-weight: 600;
}

.reading-editor__field-label {
  display: block;
  margin: 0 0 7px 2px;
  color: var(--nav-muted);
  font-size: 0.78rem;
  font-weight: 650;
}

.reading-editor :deep(.ql-container) {
  min-height: 230px;
  border-color: var(--nav-border);
  border-radius: 0 0 8px 8px;
  font-family: var(--reader-font-family);
  font-size: 1rem;
}

.reading-editor :deep(.ql-toolbar) {
  border-color: var(--nav-border);
  border-radius: 8px 8px 0 0;
}

.reading-editor__verses {
  display: grid;
  gap: 12px;
}

.reading-editor__verse {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 40px;
  gap: 6px;
  align-items: start;
}

.reading-editor__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 20px;
}

.reading-editor__fields {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

@media (max-width: 600px) {
  .reading-editor__header {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .reading-editor__header .v-spacer {
    display: none;
  }

  .reading-editor__header > .v-btn:last-child {
    width: 100%;
  }

  .reading-editor__section-heading {
    align-items: flex-start;
    flex-direction: column;
  }

  .reading-editor__section-heading .v-btn {
    max-width: 100%;
  }
}
</style>
