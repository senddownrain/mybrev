<template>
  <v-dialog v-model="open" max-width="620" scrollable>
    <v-card data-test="day-details">
      <v-card-title class="text-wrap">Звесткі пра дзень</v-card-title>
      <v-card-text class="details">
        <v-text-field v-if="kind !== 'period'" :model-value="row._feastName || ''" label="Назва дня або свята" variant="outlined" hide-details @update:model-value="set('_feastName', $event)" />
        <v-select v-if="kind !== 'period'" :model-value="row._rank || null" :items="ranks" label="Літургічная ступень" variant="outlined" clearable hide-details @update:model-value="set('_rank', $event)" />
        <v-select
          v-if="kind === 'proper' || kind === 'date'" :model-value="[].concat(row._place || [])" :items="places" label="Дыяцэзія" placeholder="Усе дыяцэзіі" persistent-placeholder
          multiple variant="outlined" clearable hide-details @update:model-value="setPlace"
        />
        <template v-if="kind === 'proper'">
          <v-select :model-value="row._templates || []" :items="templateItems" label="Агульныя тэксты, якія можна выбраць" multiple variant="outlined" clearable hide-details @update:model-value="setTemplates" />
          <v-select v-if="row._templates?.length > 1" :model-value="row._defaultTemplate || row._templates[0]" :items="templateItems.filter(({ value }) => row._templates.includes(value))" label="Асноўны агульны тэкст" variant="outlined" hide-details @update:model-value="set('_defaultTemplate', $event)" />
          <v-checkbox :model-value="Boolean(row._omitFirstVespers)" label="Без першых Нешпараў" hide-details density="compact" @update:model-value="set('_omitFirstVespers', $event || undefined)" />
          <v-checkbox :model-value="Boolean(row._omitTeDeum)" label="Без гімна Te Deum" hide-details density="compact" @update:model-value="set('_omitTeDeum', $event || undefined)" />
        </template>
        <div>
          <p class="details__label">Каментар да дня</p>
          <PartTextEditor :model-value="row.feastComment || ''" @update:model-value="set('feastComment', $event)" />
        </div>
        <p class="details__note">{{ binding }} Каб перанесці тэксты на іншы дзень, скапіруйце іх туды праз меню.</p>
      </v-card-text>
      <v-card-actions><v-spacer /><v-btn variant="tonal" class="text-none" @click="open = false">Гатова</v-btn></v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { computed } from 'vue';
import PartTextEditor from './PartTextEditor.vue';
import { PERIOD_LABEL_MAP, PLACE_LABEL_MAP, RANK_LABEL_MAP, LITURGICAL_RANK, WEEKDAY_LABEL_MAP } from '@/constants/liturgical';
import { documentTitle, TEMPLATE } from '@/utils/editorial/officeEditor.mjs';

const open = defineModel('open', { type: Boolean, default: false });
const props = defineProps({ row: { type: Object, required: true }, kind: { type: String, required: true }, templates: { type: Array, default: () => [] } });
const emit = defineEmits(['change']);

const ranks = Object.values(LITURGICAL_RANK).map((value) => ({ value, title: RANK_LABEL_MAP[value] }));
const places = Object.entries(PLACE_LABEL_MAP).map(([value, title]) => ({ value, title }));
const templateItems = computed(() => props.templates.filter((item) => item._kind === 'common').map((item) => ({ value: item.id, title: documentTitle(TEMPLATE, item) })));
const binding = computed(() => {
  const { row } = props;
  if (row._date) return `Дата ў календары: ${row._date}.`;
  if (row._feast) return 'Дата гэтага свята залежыць ад Вялікадня.';
  return `Месца ў календары: ${PERIOD_LABEL_MAP[row._periodType] || ''}, тыдзень ${row._periodWeekNumber}, ${(WEEKDAY_LABEL_MAP[row._dayOfWeek] || '').toLowerCase()}.`;
});

/** An empty value removes the field: stored metadata must never be an empty string. */
function set(field, value) {
  const next = { ...props.row };
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) delete next[field]; else next[field] = value;
  emit('change', next);
}
function setPlace(list) { set('_place', list?.length > 1 ? list : list?.[0]); }
function setTemplates(list) {
  const next = { ...props.row };
  if (list?.length) next._templates = list; else delete next._templates;
  if (!list?.includes(next._defaultTemplate)) { if (list?.length) [next._defaultTemplate] = list; else delete next._defaultTemplate; }
  emit('change', next);
}
</script>

<style scoped>
.details { display: grid; gap: 16px; }
.details__label { margin: 0 0 6px; font-size: 0.875rem; font-weight: 600; }
.details__note { margin: 0; color: var(--nav-muted); font-size: 0.875rem; line-height: 1.5; }
</style>
