<template>
  <form class="access-admin__box access-admin__form" @submit.prevent="save">
    <h3>Дзе атрымаць код?</h3>
    <label>Кантакт або інструкцыя для чытачоў. Калі поле пустое, блок не паказваецца.
      <textarea v-model="text" rows="3" maxlength="1000" :disabled="busy || !loaded" />
    </label>
    <p v-if="error" class="access-admin__error" role="alert">{{ error }}</p>
    <p v-if="saved" role="status">Інструкцыя захавана.</p>
    <div class="access-admin__actions">
      <button type="submit" :disabled="busy || !loaded">Захаваць інструкцыю</button>
    </div>
  </form>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { useAdminAction } from './useRegistryPage';

const { client } = defineProps({ client: { type: Object, required: true } });
const { busy, error, run } = useAdminAction();
const text = ref('');
const loaded = ref(false);
const saved = ref(false);

async function save() {
  saved.value = false;
  const result = await run(() => client.saveHelpText(text.value));
  if (result === undefined) return;
  text.value = result;
  saved.value = true;
}
onMounted(async () => {
  const result = await run(() => client.readHelpText());
  if (result === undefined) return;
  text.value = result;
  loaded.value = true;
});
</script>
