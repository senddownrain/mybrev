<template>
  <div class="office-preview" lang="be" data-test="office-preview">
    <v-alert v-if="loadError" type="warning" variant="tonal">{{ loadError.message }}</v-alert>
    <component :is="hourComponent" />
  </div>
</template>

<script setup>
/** The public Hours pages, unchanged, over the edited corpus. The parent remounts this for every new state. */
import { computed, defineAsyncComponent, provide, reactive, shallowRef } from 'vue';
import { routeLocationKey } from 'vue-router';
import { editorialPreviewKey } from '@/composables/editorialPreview';
import { hourLoadError } from '@/composables/useResolvedLiturgicalDay';
import { providePsalmody } from '@/composables/usePsalmody';
import { HOURS } from '@/utils/editorial/officeEditor.mjs';

const props = defineProps({
  reader: { type: Object, required: true },
  date: { type: String, required: true },
  diocese: { type: String, required: true },
  dayId: { type: String, required: true },
  query: { type: Object, default: () => ({}) },
  hour: { type: String, required: true },
});
const PAGES = {
  invitatorium: defineAsyncComponent(() => import('@/components/oras/Invit.vue')),
  lectionis: defineAsyncComponent(() => import('@/components/oras/Lectionis.vue')),
  laudes: defineAsyncComponent(() => import('@/components/oras/Laudes.vue')),
  terz: defineAsyncComponent(() => import('@/components/oras/Terz.vue')),
  sext: defineAsyncComponent(() => import('@/components/oras/Sext.vue')),
  non: defineAsyncComponent(() => import('@/components/oras/Non.vue')),
  vesper: defineAsyncComponent(() => import('@/components/oras/Vesper.vue')),
  completorium: defineAsyncComponent(() => import('@/components/oras/Completorium.vue')),
};
const page = HOURS.find(({ key }) => key === props.hour)?.reader || 'laudes';
const hourComponent = computed(() => PAGES[page]);
const route = reactive({ name: page, path: '', fullPath: '', hash: '', matched: [], meta: {}, params: { day: props.date, id: props.dayId }, query: { ...props.query } });
const loadError = shallowRef(null);
provide(routeLocationKey, route);
provide(editorialPreviewKey, { reader: props.reader, diocese: props.diocese });
provide(hourLoadError, loadError);
providePsalmody(route);
</script>

<style scoped>
.office-preview { font-family: var(--reader-font-family); }
.office-preview :deep(.prayer-content-area) { padding: 0 !important; }
</style>
