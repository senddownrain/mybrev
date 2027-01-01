<template>
    <v-container  class="prayer-content-area">
        <v-row lign="center" justify="center">
            <v-col class="liturgical-hour-column" v-if="!pending && displayedDay">
                <day-title :day-data="day" />

                <div v-if="invitatoriumOptions.length > 1" class="hour-option-picker mb-5">
                  <div class="hour-option-picker__label">Выбар тэксту</div>
                  <v-select
                    v-model="selectedInvitatoriumId"
                    @update:model-value="trackFeature('hour_option_select')"
                    :items="invitatoriumOptions"
                    item-title="label"
                    item-value="id"
                    aria-label="Псальм інвітаторыя"
                    variant="solo-filled"
                    density="comfortable"
                    hide-details
                    prepend-inner-icon="mdi-book-open-variant-outline"
                    menu-icon="mdi-chevron-down"
                    class="hour-option-select"
                    :menu-props="{ contentClass: 'hour-option-menu' }"
                />
                </div>

                <v-card class="ora" flat>
                    <v-card-title class="ora-header" data-hour-heading>
                        {{ title }}
                    </v-card-title>
                    <v-card-text class="ora-text">
                        <span class="liturgical-rubric" style="color:red">Заклік з’яўляецца пачаткам штодзённай літургічнай малітвы. Ён
                            папярэднічае Гадзіне чытанняў або Ютрані, у залежнасці ад таго, якая з гэтых літургічных
                            гадзінаў распачынае малітву дня.</span> <br>
                        <br>
                        <span data-office-speaker>К.</span> <span> Пане, адкрый мае вусны.</span><br>
                        <span data-office-speaker>Н.</span> <span> І вусны мае будуць абвяшчаць Тваю хвалу.</span><br>
                    </v-card-text>
                </v-card>

                <v-card class="ora" flat>
                    <v-card-text class="ora-text">
                        <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" aria-label="Выбар антыфоны закліку" :following-psalm-html="formatPsalmHtml(displayedDay.invitatoriumPs1)" />
                      
                        <PsalmText :html="formatPsalm(displayedDay.invitatoriumPs1, displayedDay.invitatoriumAnt, antOption)" />
                        <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" :show-picker="false" :following-psalm-html="formatPsalmHtml(displayedDay.invitatoriumPs2)" />
                        <PsalmText :html="formatPsalm(displayedDay.invitatoriumPs2, displayedDay.invitatoriumAnt, antOption)" />
                        <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" :show-picker="false" :following-psalm-html="formatPsalmHtml(displayedDay.invitatoriumPs3)" />
                        <PsalmText :html="formatPsalm(displayedDay.invitatoriumPs3, displayedDay.invitatoriumAnt, antOption)" />
                        <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" :show-picker="false" :following-psalm-html="formatPsalmHtml(displayedDay.invitatoriumPs4)" />
                        <PsalmText :html="formatPsalm(displayedDay.invitatoriumPs4, displayedDay.invitatoriumAnt, antOption)" />
                        <alternative-text highlight-antiphon-label v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" :show-picker="false" :following-psalm-html="formatPsalmHtml(displayedDay.invitatoriumPs5)" />
                        <PsalmText v-if="displayedDay.invitatoriumPs5" :html="formatPsalm(displayedDay.invitatoriumPs5, displayedDay.invitatoriumAnt, antOption)" />
                        <alternative-text highlight-antiphon-label v-if="displayedDay.invitatoriumPs5" v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" :show-picker="false" :following-psalm-html="formatPsalmHtml(displayedDay.invitatoriumPs6)" />
                        <PsalmText v-if="displayedDay.invitatoriumPs6" :html="formatPsalm(displayedDay.invitatoriumPs6, displayedDay.invitatoriumAnt, antOption)" />
                        <alternative-text highlight-antiphon-label v-if="displayedDay.invitatoriumPs6" v-model="antOption" class="ora-ant" :text="displayedDay.invitatoriumAnt" :show-picker="false" />
                      </v-card-text>
                </v-card>

            </v-col>
        </v-row>
    </v-container>

</template>

<script setup>

import { computed, onMounted, ref, watch } from 'vue';
import { logger } from '@/utils/logger';
import { useResolvedLiturgicalDay } from '@/composables/useResolvedLiturgicalDay';
import { getInvitatoriums } from '@/services/staticLiturgicalService';
import { useEditorialPreview } from '@/composables/editorialPreview';
import { trackFeature } from '@/utils/trackFeature';
import DayTitle from '@/components/oraparts/DayTitle.vue';
import PsalmText from '@/components/oraparts/PsalmText.vue';
import AlternativeText from '@/components/oraparts/AlternativeText.vue';
import { formatPsalmHtml } from '@/utils/liturgicalHtml';
import { getLiturgicalAlternatives } from '@/utils/liturgicalAlternatives';
import { formatPsalmOpening } from '@/utils/psalmOpening';
import { getDefaultInvitatoriumId } from '@/utils/invitatorium';

const { day, context, pending } = useResolvedLiturgicalDay();
const preview = useEditorialPreview();
const invitatoriums = ref([]);
const selectedInvitatoriumId = ref('');
const antOption = ref(0);
const optionLabel = (item, index) => {
  const text = String(item.invitatoriumPs1 || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return item.title || item.name || text.match(/Псальм\s+\d+(?:\s*\(\d+\))?/i)?.[0] || `Псальм ${index + 1}`;
};
const invitatoriumOptions = computed(() => invitatoriums.value.map((item, index) => ({
  id: item.id,
  label: optionLabel(item, index),
})));
const selectedInvitatorium = computed(() => invitatoriums.value.find((item) => item.id === selectedInvitatoriumId.value));
const displayedDay = computed(() => ({ ...(day.value || {}), ...(selectedInvitatorium.value || {}) }));
const formatPsalm = (psalm, antiphon, selectedIndex) => {
  const formatted = formatPsalmHtml(psalm);
  const selected = getLiturgicalAlternatives(antiphon || '')[selectedIndex]?.html;
  return formatPsalmOpening(formatted, selected);
};
const periodType = computed(() => day.value?._periodType || context.value?.periodType);

watch([invitatoriums, periodType], () => {
  selectedInvitatoriumId.value = getDefaultInvitatoriumId(invitatoriums.value, periodType.value);
}, { immediate: true });

onMounted(async () => {
  try {
    invitatoriums.value = await getInvitatoriums(preview ? { session: { release: preview.reader } } : undefined);
  } catch (error) {
    logger.error('[Invit] Не атрымалася загрузіць варыянты інвітаторыя:', error);
  }
});
const title = "ЗАКЛІК"

</script>

<style scoped>
/* Separate each repeated antiphon from the psalm above it. */
</style>
