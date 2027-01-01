<template>
  <div v-if="text" class="editorial-status" :class="{ 'editorial-status--warning': conflict }" role="status" data-test="editorial-status">
    <p>{{ text }}</p>
    <div class="editorial-status__actions">
      <v-btn variant="text" size="small" class="text-none" :to="{ name: 'AdminEditorialChanges' }">Змены на публікацыю</v-btn>
      <v-btn v-if="pending && !pending.releaseId" variant="text" size="small" class="text-none" :disabled="busy" data-test="discard-change" @click="$emit('discard')">
        Скасаваць змену
      </v-btn>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  pending: { type: Object, default: null },
  conflict: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
});
defineEmits(['discard']);

const text = computed(() => {
  const { pending } = props;
  if (!pending) return '';
  if (props.conflict) {
    return 'Апублікаваны тэкст змяніўся пасля вашай праўкі. Паказаны апублікаваны тэкст: паўтарыце праўку і захавайце або скасуйце старую змену.';
  }
  if (pending.releaseId) return 'Гэтыя змены ўжо перададзены на публікацыю. Правіць можна пасля яе завяршэння або адклікання.';
  if (pending.action === 'delete') return 'Выдаленне падрыхтавана. Чытачы бачаць тэкст да публікацыі.';
  if (pending.action === 'create') return 'Новы тэкст падрыхтаваны. Чытачы ўбачаць яго пасля публікацыі.';
  return 'Ёсць падрыхтаваныя праўкі. Чытачы ўбачаць іх пасля публікацыі.';
});
</script>

<style scoped>
.editorial-status { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 16px; padding: 8px 8px 8px 16px; border: 1px solid var(--nav-border); border-radius: 12px; background: var(--nav-surface); }
.editorial-status p { flex: 1 1 280px; margin: 0; font-size: 0.9rem; line-height: 1.45; }
.editorial-status--warning { border-color: rgb(var(--v-theme-warning)); }
.editorial-status__actions { display: flex; flex-wrap: wrap; }
@media (max-width: 600px) { .editorial-status { padding: 10px 12px; } .editorial-status__actions { margin-left: -12px; } }
</style>
