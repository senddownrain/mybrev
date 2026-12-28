<template>
  <article class="preview" data-test="plan-preview">
    <v-btn-toggle v-model="language" mandatory density="compact" variant="outlined" aria-label="Пераклад">
      <v-btn value="bel" class="text-none">Беларуская</v-btn>
      <v-btn value="ru" class="text-none">Русский</v-btn>
    </v-btn-toggle>
    <h3>{{ day.title || `Дзень ${number}` }}</h3>
    <p v-if="day.before" class="preview__text">{{ day.before }}</p>
    <p v-if="loading" role="status">Загружаем тэкст…</p>
    <v-alert v-else-if="failed" type="warning" variant="tonal" density="compact">Не атрымалася загрузіць тэкст Бібліі. <template #append><v-btn variant="text" class="text-none" @click="load">Паўтарыць</v-btn></template></v-alert>
    <section v-for="(passage, index) in passages" v-else :key="index" :lang="language === 'bel' ? 'be' : 'ru'">
      <h4>{{ passage.title }}</h4>
      <p v-if="!passage.verses.length">У гэтым перакладзе тэксту няма.</p>
      <p class="preview__text"><template v-for="verse in passage.verses" :key="verse.num"><sup>{{ verse.num }}</sup> {{ verse.text }} </template></p>
    </section>
    <template v-for="[field, label] in AFTER" :key="field">
      <template v-if="day[field]"><h4>{{ label }}</h4><p class="preview__text">{{ day[field] }}</p></template>
    </template>
  </article>
</template>

<script setup>
import { ref, watch } from 'vue';
import { BIBLE_BOOKS } from '@/constants/bible';
import { readPassage } from '@/services/biblePlansService';
import { readingParts, verseRange } from '@/utils/biblePlans/editor.mjs';

const props = defineProps({ day: { type: Object, required: true }, number: { type: Number, required: true } });
const AFTER = [['after', 'Разважанне'], ['question', 'Пытанне'], ['prayer', 'Малітва']];
const language = ref('bel');
const passages = ref([]);
const loading = ref(false);
const failed = ref(false);
let turn = 0;

async function load() {
  const mine = ++turn;
  loading.value = true;
  failed.value = false;
  try {
    const parts = props.day.readings.flatMap((reading) => readingParts(reading)[language.value]);
    const rows = await Promise.all(parts.map(async (part) => ({
      title: `${BIBLE_BOOKS[language.value].find(({ id }) => id === part.book)?.name ?? part.book} ${verseRange(part)}`,
      verses: await readPassage(language.value, part) })));
    if (mine === turn) passages.value = rows;
  } catch { if (mine === turn) failed.value = true; } finally { if (mine === turn) loading.value = false; }
}
watch([() => JSON.stringify(props.day.readings), language], load, { immediate: true });
</script>

<style scoped>
.preview { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--nav-border); font-family: var(--reader-font-family); line-height: 1.6; }
.preview h3 { margin: 14px 0 6px; font-size: 1.15rem; }
.preview h4 { margin: 14px 0 4px; font-size: .98rem; }
.preview__text { max-width: 68ch; margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
</style>
