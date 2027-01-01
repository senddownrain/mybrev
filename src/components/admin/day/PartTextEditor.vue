<template>
  <div class="part-text">
    <div v-for="(text, index) in texts" :key="`${texts.length}-${index}`" class="part-text__item">
      <div v-if="texts.length > 1" class="part-text__head">
        <span>{{ index ? `Або, варыянт ${index + 1}` : 'Варыянт 1' }}</span>
        <v-btn variant="text" size="small" class="text-none" @click="remove(index)">Прыбраць варыянт</v-btn>
      </div>
      <CheckedQuillEditor :content="text" @update:content="update(index, $event)" />
    </div>
    <v-btn variant="text" size="small" class="text-none" prepend-icon="mdi-plus" @click="add">Дадаць варыянт «або»</v-btn>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import CheckedQuillEditor from '@/components/admin/CheckedQuillEditor.vue';

/** One text, or a list of alternatives stored as an array. The stored form changes only when the editor changes it. */
const model = defineModel({ type: [String, Array], default: '' });
const texts = computed(() => (Array.isArray(model.value) ? (model.value.length ? model.value : ['']) : [model.value || '']));
const store = (list) => { model.value = Array.isArray(model.value) || list.length > 1 ? list : list[0]; };
const update = (index, value) => store(texts.value.map((text, position) => (position === index ? value : text)));
const add = () => store([...texts.value, '']);
function remove(index) {
  const list = texts.value.filter((_, position) => position !== index);
  model.value = list.length === 1 ? list[0] : list;
}
</script>

<style scoped>
.part-text__item + .part-text__item { margin-top: 16px; }
.part-text__head { display: flex; align-items: center; justify-content: space-between; min-height: 36px; font-size: 0.875rem; font-weight: 600; }
.part-text :deep(.ql-toolbar.ql-snow) { border: 1px solid var(--nav-border); border-radius: 8px 8px 0 0; }
.part-text :deep(.ql-container.ql-snow) { min-height: 120px; max-height: 56vh; overflow-y: auto; border: 1px solid var(--nav-border); border-top: 0; border-radius: 0 0 8px 8px; font-family: var(--reader-font-family); font-size: 1rem; }
.part-text :deep(.ql-header .ql-picker-label:not([data-value])::before), .part-text :deep(.ql-header .ql-picker-item:not([data-value])::before) { content: 'Звычайны'; }
.part-text :deep(.ql-header [data-value]::before) { content: 'Загаловак ' attr(data-value); }
</style>
