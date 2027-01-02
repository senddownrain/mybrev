<template>
  <v-alert v-if="needsEmail || auth.capabilityUnavailable" type="warning" variant="tonal" class="mb-4" data-sentry-block>
    <p v-if="needsEmail">Пацвердзіце электронную пошту для праверкі правоў. Адкрыйце спасылку з ліста, затым вярніцеся сюды.</p>
    <p v-else>Не ўдалося праверыць дадатковыя правы на серверы.</p>
    <v-btn v-if="needsEmail" variant="text" :disabled="busy || sent" @click="run(true)">Даслаць ліст</v-btn>
    <v-btn variant="text" :disabled="busy" @click="run(false)">Праверыць правы</v-btn>
    <p role="status">{{ message }}</p>
  </v-alert>
</template>

<script setup>
import { computed, ref, toRaw } from 'vue';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const needsEmail = computed(() => auth.user?.email && !auth.user.emailVerified && !auth.isSuperAdmin);
const busy = ref(false);
const sent = ref(false);
const message = ref('');

async function run(send) {
  busy.value = true;
  message.value = '';
  try {
    if (send) {
      const user = toRaw(auth.user);
      const { sendEmailVerification } = await import('firebase/auth');
      if (user !== toRaw(auth.user)) return;
      await sendEmailVerification(user);
      sent.value = true;
      message.value = 'Ліст дасланы. Праверце таксама папку «Спам».';
    } else {
      await auth.refreshAccess();
      if (needsEmail.value) message.value = 'Пошта яшчэ не пацверджана.';
    }
  } catch {
    message.value = 'Не ўдалося выканаць дзеянне. Паспрабуйце пазней або ўвайдзіце зноў.';
  } finally {
    busy.value = false;
  }
}
</script>
