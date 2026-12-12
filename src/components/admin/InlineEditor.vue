<template>
  <v-col cols="12" class="py-2">
    <v-card variant="outlined">
      <v-toolbar density="compact" flat color="transparent">
        <v-toolbar-title class="text-subtitle-1 font-weight-regular">
          {{ fieldTitle }}
        </v-toolbar-title>
        <v-spacer></v-spacer>
        <v-chip
          v-if="sourceLabel"
          :color="sourceColor"
          size="small"
          variant="tonal"
          class="mr-2"
        >
          {{ sourceLabel }}
        </v-chip>
        <!-- Кнопки управления: видны только если мы не в режиме редактирования -->
        <v-btn
          v-if="!isEditing && sourceActionLabel"
          @click="$emit('source-action')"
          variant="text"
          size="small"
          prepend-icon="mdi-source-branch"
        >
          {{ sourceActionLabel }}
        </v-btn>
        <v-btn v-if="!isEditing && !readOnly" @click="startEditing" variant="text" size="small" prepend-icon="mdi-pencil">Рэдагаваць</v-btn>
      </v-toolbar>
      <v-divider></v-divider>

      <!-- Режим Просмотра -->
      <v-card-text v-if="!isEditing" class="pt-2">
        <p v-if="hint" class="text-medium-emphasis text-caption mb-2">{{ hint }}</p>
        <p v-if="!previewValue" class="text-grey-darken-1 text-body-2">{{ emptyText }}</p>
        <div v-else v-html="safePreview" class="ora-text"></div>
      </v-card-text>

      <!-- Режим Редактирования -->
      <div v-if="isEditing" class="pa-2">
        <CheckedQuillEditor
          v-model:content="editableContent"
        />
        <p v-if="saveBlocked" class="text-error text-body-2" role="status">Поле не захавана. Праверце фарматаванне.</p>
        <v-card-actions class="px-1 pb-1">
          <v-spacer></v-spacer>
          <v-btn @click="cancelEditing" variant="text" size="small">Адмяніць</v-btn>
          <v-btn @click="saveContent" color="primary" variant="flat" size="small">Захаваць поле</v-btn>
        </v-card-actions>
      </div>
    </v-card>
  </v-col>
</template>

<script setup>
import { computed, ref, useId } from 'vue';
import CheckedQuillEditor from './CheckedQuillEditor.vue';
import { checkContent, readerHtml } from '@/utils/contentPolicy/web.mjs';

// Используем defineModel для удобной двусторонней привязки (v-model)
const modelValue = defineModel();

const props = defineProps({
  fieldTitle: String,
  displayValue: {
    type: String,
    default: undefined,
  },
  sourceLabel: String,
  sourceColor: {
    type: String,
    default: 'default',
  },
  sourceActionLabel: String,
  hint: String,
  emptyText: {
    type: String,
    default: 'Тэкст адсутнічае',
  },
  readOnly: Boolean,
  // Text the editor starts from when the field has no own value yet (the
  // assembled text of a sparse Proper): saving makes it an own override.
  editSeed: {
    type: String,
    default: '',
  },
});

defineEmits(['source-action']);

const isEditing = ref(false);
const editableContent = ref('');
const saveBlocked = ref(false);
const anchorScope = `c21-${useId()}`;
const previewValue = computed(() => (
  props.displayValue === undefined ? modelValue.value : props.displayValue
));

const safePreview = computed(() => readerHtml(previewValue.value, 'liturgical', { anchorScope }));

const startEditing = () => {
  // Копируем текущее значение во временную переменную для редактирования
  editableContent.value = modelValue.value || props.editSeed;
  saveBlocked.value = false;
  isEditing.value = true;
};

const saveContent = () => {
  const result = checkContent({ type: 'html', value: editableContent.value, path: 'text' }, {
    profile: 'liturgical', stage: 'write',
  });
  saveBlocked.value = !result.ok;
  if (saveBlocked.value) return;
  // Обновляем основную модель (v-model)
  modelValue.value = editableContent.value;
  isEditing.value = false;
};

const cancelEditing = () => {
  // Просто выходим из режима редактирования, не сохраняя изменения
  isEditing.value = false;
};
</script>

<style>
/* Стили для Quill, чтобы он выглядел аккуратно внутри v-card */
.ql-toolbar.ql-snow {
  border-top: none;
  border-left: none;
  border-right: none;
  border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}
.ql-container.ql-snow {
  border: none;
  min-height: 200px;
}
/* Стили для текста предпросмотра */
.ora-text p:last-child {
  margin-bottom: 0;
}
.ora-text {
    line-height: 1.6;
}
</style>
