<template>
  <v-container class="access-admin" data-sentry-block>
    <router-link :to="{ name: 'Admin' }">← Адміністраванне</router-link>
    <h1>Асаблівы доступ</h1>
    <AdminVerification v-if="auth.devAccess && auth.isAdmin" :key="auth.user?.uid" />
    <template v-if="client">
      <nav class="access-admin__nav" aria-label="Асаблівы доступ">
        <button
          v-for="section in sections"
          :key="section.label"
          type="button"
          :aria-pressed="selected === section"
          @click="selected = section"
        >{{ section.label }}</button>
        <button v-if="auth.isSuperAdmin && client.exclusiveEnabled" type="button" :aria-pressed="selected === privateSection"
          @click="selected = privateSection">Толькі суперадміністратар</button>
      </nav>
      <ExclusivePanel v-if="selected === privateSection && auth.isSuperAdmin && client.exclusiveEnabled"
        :key="auth.user.uid" :client="client" :initial-kind="route.query.exclusive" />
      <component v-else :is="selected.view" :key="auth.user.uid + selected.label" :client="client" />
    </template>
    <p v-else role="alert">Дзеянне недаступнае.</p>
  </v-container>
</template>

<script setup>
import AdminVerification from '@/components/admin/AdminVerification.vue';
import { computed, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { createAccessAdminClient } from '@/components/admin/accessSets/client';
import SetsPanel from '@/components/admin/accessSets/SetsPanel.vue';
import ProfilesPanel from '@/components/admin/accessSets/ProfilesPanel.vue';
import CodesPanel from '@/components/admin/accessSets/CodesPanel.vue';
import DevicesPanel from '@/components/admin/accessSets/DevicesPanel.vue';

import ExclusivePanel from '@/components/admin/accessSets/ExclusivePanel.vue';

const route = useRoute();
const privateSection = { label: 'superadmin_only' };
const auth = useAuthStore();
const sections = [
  { label: 'Наборы малітваў', view: SetsPanel },
  { label: 'Профілі', view: ProfilesPanel },
  { label: 'Коды', view: CodesPanel },
  { label: 'Прылады', view: DevicesPanel },
];
const selected = shallowRef(sections[0]);
const client = computed(() => auth.isAdmin && auth.user?.uid
  ? createAccessAdminClient(auth.user.uid) : null);
watch([client, () => auth.isSuperAdmin, () => route.query.exclusive], ([current, owner, kind]) => {
  selected.value = owner && current?.exclusiveEnabled && ['prayers', 'categories'].includes(kind) ? privateSection : sections[0];
}, { immediate: true, flush: 'sync' });
</script>

<style src="@/components/admin/accessSets/accessAdmin.css"></style>
