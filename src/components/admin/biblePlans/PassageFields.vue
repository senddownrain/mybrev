<template>
  <div class="passage" role="group" :aria-label="name">
    <v-autocomplete :model-value="passage.book" :items="books" label="Кніга" class="passage__book" v-bind="field" no-data-text="Няма такой кнігі" @update:model-value="(book) => book && set({ book, chapter: 1 })" />
    <v-select :model-value="passage.chapter" :items="chapters" label="Раздзел" v-bind="field" @update:model-value="(chapter) => set({ book: passage.book, chapter })" />
    <v-select :model-value="passage.firstVerse ?? null" :items="[{ value: null, title: 'увесь' }, ...verses]" label="Ад верша" v-bind="field" @update:model-value="setFirst" />
    <v-select :model-value="passage.lastVerse ?? null" :items="passage.firstVerse ? verses.filter(({ value }) => value >= passage.firstVerse) : []" label="Да верша" v-bind="field" :disabled="!passage.firstVerse" @update:model-value="(lastVerse) => set({ ...address(), lastVerse })" />
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { mapBook } from '../../../../shared/bible-plans/profile.mjs';
import { BIBLE_BOOKS } from '@/constants/bible';

/** Books are named and stored by the Belarusian IDs; `numbers` is the translation whose verses are offered. */
const props = defineProps({
  passage: { type: Object, required: true }, corpus: { type: Object, required: true },
  numbers: { type: String, default: 'bel' }, name: { type: String, required: true },
});
const emit = defineEmits(['update']);
const field = { variant: 'outlined', density: 'compact', hideDetails: true };
const books = BIBLE_BOOKS.bel.map(({ id, name }) => ({ value: id, title: name }));

const index = computed(() => props.corpus.index[props.numbers].books[mapBook(props.passage.book, props.numbers)] ?? []);
const chapters = computed(() => index.value.map((_, at) => at + 1));
const verses = computed(() => (index.value[props.passage.chapter - 1]?.numbers ?? []).map((value) => ({ value, title: String(value) })));
const address = () => ({ book: props.passage.book, chapter: props.passage.chapter, firstVerse: props.passage.firstVerse, lastVerse: props.passage.lastVerse });
const set = (next) => emit('update', next);
function setFirst(firstVerse) {
  const { book, chapter, lastVerse } = props.passage;
  set(firstVerse === null ? { book, chapter } : { book, chapter, firstVerse, lastVerse: Math.max(lastVerse ?? verses.value.at(-1).value, firstVerse) });
}
</script>

<style scoped>
.passage { display: grid; flex: 1; grid-template-columns: minmax(160px, 2fr) repeat(3, minmax(88px, 1fr)); gap: 8px; min-width: 0; }
@media (max-width: 600px) { .passage { flex-basis: 100%; grid-template-columns: repeat(3, 1fr); } .passage__book { grid-column: 1 / -1; } }
</style>
