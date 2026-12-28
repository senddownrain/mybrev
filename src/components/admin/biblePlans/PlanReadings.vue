<template>
  <ol class="readings">
    <li v-for="(reading, index) in readings" :key="index" class="reading" data-test="plan-reading">
      <div class="reading__row">
        <PassageFields :passage="reading" :corpus="corpus" :name="`Чытанне ${index + 1}`" @update="(next) => patch(index, next)" />
        <div class="reading__actions">
          <v-btn icon="mdi-arrow-up" size="x-small" variant="text" :disabled="!index" :aria-label="`Чытанне ${index + 1} вышэй`" @click="move(index, -1)" />
          <v-btn icon="mdi-arrow-down" size="x-small" variant="text" :disabled="index === readings.length - 1" :aria-label="`Чытанне ${index + 1} ніжэй`" @click="move(index, 1)" />
          <v-btn icon="mdi-delete-outline" size="x-small" variant="text" color="error" :disabled="readings.length === 1" :aria-label="`Выдаліць чытанне ${index + 1}`" @click="remove(index)" />
        </div>
      </div>
      <div v-for="(label, version) in VERSIONS" :key="version" class="reading__version">
        <template v-if="reading.byVersion?.[version]">
          <p>{{ label }}: іншая нумарацыя</p>
          <div v-for="(part, at) in reading.byVersion[version]" :key="at" class="reading__row">
            <PassageFields :passage="part" :corpus="corpus" :numbers="version" :name="`${label}, частка ${at + 1}`" @update="(next) => setPart(index, version, at, next)" />
            <v-btn icon="mdi-close" size="x-small" variant="text" :aria-label="`${label}: прыбраць частку ${at + 1}`" @click="setPart(index, version, at, null)" />
          </div>
          <v-btn size="x-small" variant="text" class="text-none" prepend-icon="mdi-plus" @click="setPart(index, version, reading.byVersion[version].length, address(reading))">Яшчэ частка</v-btn>
        </template>
        <v-btn v-else size="x-small" variant="text" class="text-none" @click="setPart(index, version, 0, address(reading))">{{ label }}: іншыя вершы</v-btn>
      </div>
    </li>
  </ol>
  <v-btn variant="tonal" size="small" rounded="pill" prepend-icon="mdi-plus" class="text-none" @click="$emit('update', [...readings, { ...address(readings.at(-1) ?? newReading()) }])">Дадаць чытанне</v-btn>
</template>

<script setup>
import PassageFields from './PassageFields.vue';
import { moveItem, newReading } from '@/utils/biblePlans/editor.mjs';

const props = defineProps({ readings: { type: Array, required: true }, corpus: { type: Object, required: true } });
const emit = defineEmits(['update']);
const VERSIONS = { bel: 'Беларускі пераклад', ru: 'Рускі пераклад' };

const address = ({ book, chapter, firstVerse, lastVerse }) => ({ book, chapter, ...(firstVerse && { firstVerse, lastVerse }) });
const patch = (index, next) => emit('update', props.readings.map((row, at) => (at === index
  ? { ...next, ...(row.byVersion && { byVersion: row.byVersion }) } : row)));
const move = (index, step) => emit('update', moveItem(props.readings, index, index + step));
const remove = (index) => emit('update', props.readings.filter((_, at) => at !== index));
function setPart(index, version, at, part) {
  const { byVersion, ...reading } = props.readings[index];
  const parts = [...byVersion?.[version] ?? []];
  parts.splice(at, 1, ...(part ? [part] : []));
  const { [version]: _old, ...rest } = byVersion ?? {};
  const next = { ...rest, ...(parts.length && { [version]: parts }) };
  emit('update', props.readings.map((row, i) => (i === index ? { ...reading, ...(Object.keys(next).length && { byVersion: next }) } : row)));
}
</script>

<style scoped>
.readings { margin: 0 0 10px; padding: 0; list-style: none; }
.reading { padding: 10px 0; border-bottom: 1px solid var(--nav-border); }
.reading__row { display: flex; align-items: center; gap: 8px; }
.reading__actions { display: flex; flex: none; }
.reading__version p { margin: 8px 0 4px; color: var(--nav-muted); font-size: .84rem; }
@media (max-width: 600px) { .reading__row { flex-wrap: wrap; } }
</style>
