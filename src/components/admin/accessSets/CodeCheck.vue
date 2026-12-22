<template>
  <form class="access-admin__box access-admin__form" autocomplete="off" data-sentry-block @submit.prevent="check">
    <h3>Праверыць захаваны код</h3>
    <p>Устаўце код са свайго менеджара пароляў. Праверка не актывуе прыладу і нічога не змяняе; код не захоўваецца і не адпраўляецца.</p>
    <label>Код для праверкі
      <input v-model="code" type="password" autocomplete="off" spellcheck="false" :disabled="busy">
    </label>
    <p v-if="error" class="access-admin__error" role="alert">{{ error }}</p>
    <div v-if="outcome" class="access-admin__notice" role="status">
      <template v-if="outcome.result === 'match'">
        <p><strong>Адпавядае запісу …{{ outcome.id.slice(-4) }}</strong></p>
        <p>Профіль: {{ describe(outcome.profileId) }}</p>
        <p>{{ canActivate(outcome) ? 'Код прыдатны для новых актывацый.' : 'Для новых актывацый код недаступны: адключаны код або профіль.' }}</p>
      </template>
      <p v-else-if="outcome.result === 'mismatch'">Не адпавядае ніводнаму коду ў рэестры.</p>
      <p v-else-if="outcome.result === 'legacy'">Гэта код старога ўзору. Новыя прылады ім актываваць нельга.</p>
      <p v-else>Гэта не падобна на код доступу. Праверце, ці скапіяваны ўвесь радок.</p>
    </div>
    <div class="access-admin__actions">
      <button type="submit" :disabled="busy || !code.trim()">Праверыць</button>
    </div>
  </form>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useAdminAction } from './useRegistryPage';

const { client, profiles, describe } = defineProps({
  client: { type: Object, required: true },
  profiles: { type: Array, required: true },
  describe: { type: Function, required: true },
});
const { busy, error, run } = useAdminAction();
const code = ref('');
const outcome = ref(null);
const canActivate = ({ status, profileId }) => status === 'active'
  && profiles.find(profile => profile.id === profileId)?.status === 'active';

async function check() {
  const submitted = code.value;
  code.value = '';
  outcome.value = null;
  const result = await run(() => client.checkCode(submitted));
  if (result) outcome.value = result;
}
function clear() {
  code.value = '';
  outcome.value = null;
}
onMounted(() => window.addEventListener('pagehide', clear));
onBeforeUnmount(() => {
  clear();
  window.removeEventListener('pagehide', clear);
});
</script>
