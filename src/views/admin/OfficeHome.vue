<template>
  <v-container class="office-home">
    <h1>Літургія гадзін</h1>
    <v-alert v-if="route.query.copy" type="info" variant="tonal" class="mb-5">Тэксты з «{{ route.query.copy }}» скапіраваны. Выберыце дзень, які яшчэ не створаны, і яны трапяць у новы запіс.</v-alert>
    <div class="office-home__controls">
      <v-text-field v-model="date" type="date" label="Дата" variant="outlined" hide-details data-test="office-date" />
      <v-select v-model="diocese" :items="ORDO_DIOCESES" item-title="label" item-value="value" label="Дыяцэзія" variant="outlined" hide-details />
    </div>

    <section aria-labelledby="day-title">
      <h2 id="day-title">{{ dateLabel }}</h2>
      <v-alert v-if="error" type="error" variant="tonal">{{ error }}<template #append><v-btn variant="text" class="text-none" @click="open">Паўтарыць</v-btn></template></v-alert>
      <div v-else-if="!entries" class="office-home__loading"><v-progress-circular indeterminate size="28" /></div>
      <ul v-else>
        <li v-for="entry in entries" :key="`${entry.collection}-${entry.id}`">
          <div><strong>{{ entry.title }}</strong><p>{{ describe(entry) }}</p></div>
          <v-btn v-if="entry.exists || entry.seed" :to="routeOf(entry)" :variant="entry.exists ? 'tonal' : 'outlined'" class="text-none" :data-test="`${entry.exists ? 'edit' : 'create'}-${entry.id}`">{{ entry.exists ? 'Рэдагаваць' : 'Стварыць' }}</v-btn>
        </li>
      </ul>
    </section>

    <section aria-labelledby="period-title">
      <h2 id="period-title">Дзень літургічнага перыяду</h2>
      <div class="office-home__controls">
        <v-select v-model="period" :items="periods" label="Перыяд" variant="outlined" hide-details />
        <v-text-field v-model.number="week" type="number" min="0" max="34" label="Тыдзень" variant="outlined" hide-details />
        <v-select v-model="weekday" :items="weekdays" label="Дзень тыдня" variant="outlined" hide-details />
        <v-btn size="large" variant="tonal" class="text-none" :disabled="!periodId" :to="{ name: 'AdminDayEditor', params: { id: periodId || 'new' }, query: { source: 'days', create: '1' } }">Адкрыць</v-btn>
      </div>
    </section>

    <section aria-labelledby="shared-title">
      <h2 id="shared-title">Агульныя тэксты</h2>
      <p class="office-home__note">Праўка тут змяняе ўсе дні, якія бяруць гэты тэкст.</p>
      <ul>
        <li v-for="item in shared" :key="`${item.collection}-${item.id}`">
          <strong>{{ item.title }}</strong>
          <v-btn variant="tonal" class="text-none" :to="{ name: 'AdminDayEditor', params: { id: item.id }, query: { source: item.collection } }">Рэдагаваць</v-btn>
        </li>
      </ul>
    </section>
  </v-container>
</template>

<script setup>
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { openEditorialReader } from '@/services/editorialReader';
import { editorialErrorMessage } from '@/services/editorialService';
import { PERIOD_LABEL_MAP, RANK_LABEL_MAP, WEEKDAY_LABEL_MAP } from '@/constants/liturgical';
import { calendarEntries, COMPLINE, documentTitle, INVITATORY, TEMPLATE } from '@/utils/editorial/officeEditor.mjs';
import { getPeriodDayDocumentId } from '@/utils/ordo/periods';
import { currentOrdoDiocese, ORDO_DIOCESES } from '@/utils/ordoDiocese';
import { logger } from '@/utils/logger';
import moment from '@/utils/moment-be';

const route = useRoute();
const date = ref(/^\d{4}-\d{2}-\d{2}$/u.test(route.query.date) ? route.query.date : moment().format('YYYY-MM-DD'));
const diocese = ref(currentOrdoDiocese());
const session = shallowRef(null);
const entries = shallowRef(null);
const shared = shallowRef([]);
const error = ref('');
const period = ref('ordinary');
const week = ref(1);
const weekday = ref(1);
const periods = Object.entries(PERIOD_LABEL_MAP).map(([value, title]) => ({ value, title }));
const weekdays = Object.entries(WEEKDAY_LABEL_MAP).map(([value, title]) => ({ value: Number(value), title }));
const periodId = computed(() => getPeriodDayDocumentId(period.value, week.value === '' ? NaN : week.value, weekday.value));
const dateLabel = computed(() => (date.value ? moment(date.value).format('D MMMM YYYY, dddd') : 'Выберыце дату'));
const routeOf = ({ collection, id, exists }) => ({ name: 'AdminDayEditor', params: { id },
  query: { source: collection, date: date.value, diocese: diocese.value, ...(!exists && { create: '1' }) } });
const describe = ({ kind, rank, exists }) => [kind === 'period' ? 'Дзень перыяду' : kind === 'date' ? 'Тэксты на гэтую дату' : kind === 'template' ? 'Бярэцца з агульных тэкстаў' : RANK_LABEL_MAP[rank] || 'Свята',
  exists ? '' : 'уласных тэкстаў яшчэ няма'].filter(Boolean).join(' · ');

let sequence = 0;
async function list() {
  const current = ++sequence;
  entries.value = null;
  if (!session.value || !date.value) return;
  try {
    const found = await Promise.all(calendarEntries(date.value, diocese.value)
      .map(async (entry) => ({ ...entry, exists: Boolean(await session.value.reader.get(entry.collection, entry.id)) })));
    if (current === sequence) entries.value = found;
  } catch (cause) {
    logger.error('[OfficeHome] day failed:', { code: cause?.code });
    if (current === sequence) error.value = editorialErrorMessage(cause, 'Не атрымалася загрузіць дзень. Праверце злучэнне.');
  }
}

async function open() {
  error.value = '';
  try {
    session.value = await openEditorialReader();
    const lists = await Promise.all([TEMPLATE, INVITATORY, COMPLINE].map(async (collection) => (await session.value.reader.all(collection))
      .map((row) => ({ collection, id: row.id, title: documentTitle(collection, row) }))));
    shared.value = lists.flat();
    await list();
  } catch (cause) {
    logger.error('[OfficeHome] load failed:', { code: cause?.code });
    error.value = editorialErrorMessage(cause, 'Не атрымалася загрузіць тэксты. Праверце злучэнне.');
  }
}
watch([date, diocese], list);
onMounted(open);
</script>

<style scoped>
.office-home { width: min(100%, 860px); padding: 32px 20px 80px !important; }
.office-home h1 { margin: 0 0 20px; font-size: 1.75rem; }
.office-home h2 { margin: 0 0 12px; font-size: 1.15rem; }
.office-home section { margin-top: 36px; }
.office-home__controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; align-items: center; }
.office-home__note, .office-home li p { margin: 0; color: var(--nav-muted); font-size: 0.9rem; line-height: 1.5; }
.office-home__loading { padding: 20px 0; }
.office-home ul { margin: 8px 0 0; padding: 0; border-top: 1px solid var(--nav-border); list-style: none; }
.office-home li { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 60px; padding: 8px 0; border-bottom: 1px solid var(--nav-border); }
.office-home li strong { font-weight: 600; }
</style>
