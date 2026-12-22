<template>
  <li class="office-part" :class="{ 'office-part--open': open }" :data-field="part.field">
    <button type="button" class="office-part__summary" :aria-expanded="open" @click="$emit('toggle')">
      <span class="office-part__title">{{ part.title }}</span>
      <span class="office-part__source" data-test="part-source">{{ sourceText }}</span>
      <span v-if="!open" class="office-part__excerpt" :class="{ 'office-part__excerpt--empty': !excerpt }">{{ excerpt || (source.omitted ? 'Наўмысна пакінута пустым' : 'Пуста') }}</span>
    </button>

    <div v-if="open" class="office-part__body">
      <p v-if="part.note" class="office-part__note">{{ part.note }}</p>
      <template v-if="editing">
        <p v-if="source.hidden" class="office-part__note">На выбраную дату чытач бачыць іншы тэкст гэтай часткі.</p>
        <PartTextEditor :model-value="source.value" @update:model-value="$emit('update', $event)" />
        <div class="office-part__actions">
          <v-btn variant="tonal" class="text-none" data-test="part-done" @click="$emit('toggle')">Гатова</v-btn>
          <v-btn v-if="changed" variant="text" class="text-none" data-test="part-undo" @click="$emit('undo')">Вярнуць як было</v-btn>
          <v-btn variant="text" class="text-none" data-test="part-remove" @click="$emit('remove')">{{ inherits ? 'Прыбраць уласны тэкст' : 'Ачысціць' }}</v-btn>
        </div>
        <p v-if="inherits" class="office-part__note">Калі прыбраць уласны тэкст, вернецца агульны.</p>
      </template>

      <template v-else>
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div v-for="(html, index) in texts" :key="index" class="ora-text office-part__text" v-html="html" />
        <p v-if="!texts.length" class="office-part__note">{{ source.omitted ? 'Частка наўмысна пакінута пустой.' : 'Тэксту тут пакуль няма.' }}</p>
        <div v-if="editable" class="office-part__choices">
          <div v-if="source.collection && !source.readOnly">
            <v-btn variant="tonal" class="text-none" data-test="edit-shared" @click="$emit('open-source')">Змяніць агульны тэкст</v-btn>
            <p>{{ influence }}</p>
          </div>
          <div v-if="source.kind === 'same'">
            <v-btn variant="tonal" class="text-none" @click="$emit('goto', source.field)">Перайсці да арыгінала</v-btn>
            <p>Тэкст бярэцца з часткі «{{ source.name }}».</p>
          </div>
          <div>
            <v-btn variant="tonal" class="text-none" data-test="make-own" @click="$emit('own')">{{ texts.length ? ownLabel : 'Дадаць тэкст' }}</v-btn>
            <p v-if="texts.length">{{ ownHint }}</p>
          </div>
        </div>
      </template>

      <v-select
        v-if="editable && ruleItems.length && source.kind !== 'own'"
        class="office-part__rule" :model-value="ruleValue" :items="ruleItems" label="Адкуль браць тэкст" density="compact" variant="outlined" hide-details
        @update:model-value="$emit('rule', $event)"
      />
    </div>
  </li>
</template>

<script setup>
import { computed, useId } from 'vue';
import PartTextEditor from './PartTextEditor.vue';
import { readerHtml } from '@/utils/contentPolicy/web.mjs';
import { describeFieldRule, editableRuleOptions } from '@/utils/ordo/fieldRules';

const props = defineProps({
  part: { type: Object, required: true },
  source: { type: Object, required: true },
  open: Boolean,
  editable: Boolean,
  changed: Boolean,
  inherits: Boolean,
  season: { type: String, default: '' },
  rules: { type: Object, default: null },
  influence: { type: String, default: '' },
});
defineEmits(['toggle', 'update', 'undo', 'remove', 'own', 'open-source', 'goto', 'rule']);

const scope = `c21-${useId()}`;
const textOf = (html) => new window.DOMParser().parseFromString(String(html).replace(/<[^>]*>/gu, ' '), 'text/html').body.textContent.replace(/\s+/gu, ' ').trim();
const editing = computed(() => props.editable && props.source.kind === 'own');
const values = computed(() => [].concat(props.source.value ?? []).filter(Boolean));
const texts = computed(() => (props.open && !editing.value ? values.value.map((value, index) => readerHtml(value, 'liturgical', { anchorScope: `${scope}-${index}` })) : []));
const excerpt = computed(() => values.value.map(textOf).join(' / ').slice(0, 180));
const sourceText = computed(() => [props.source.label, props.source.name].filter(Boolean).join(': '));
const ownLabel = computed(() => (props.season ? 'Змяніць толькі для гэтага перыяду' : 'Змяніць толькі тут'));
const ownHint = computed(() => (props.season ? 'Асноўны тэкст раздзела застанецца ранейшым.' : 'З’явіцца ўласны тэкст. Агульны застанецца ранейшым.'));

const rule = computed(() => props.rules?.[props.part.field]);
const ruleValue = computed(() => {
  if (!rule.value) return '';
  const known = editableRuleOptions(props.part.field).find((option) => JSON.stringify(option.rule) === JSON.stringify(rule.value));
  return known?.value || 'stored';
});
const ruleItems = computed(() => (props.rules ? [
  { value: '', title: 'Паводле правілаў Афіцыя' },
  ...(ruleValue.value === 'stored' ? [{ value: 'stored', title: describeFieldRule(rule.value) }] : []),
  ...editableRuleOptions(props.part.field).map(({ value, title }) => ({ value, title })),
].map((item) => ({ ...item, title: item.title.charAt(0).toUpperCase() + item.title.slice(1) })) : []));
</script>

<style scoped>
.office-part { border-bottom: 1px solid var(--reader-rule); }
.office-part__summary { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 16px; width: 100%; min-height: 56px; padding: 10px 4px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.office-part__summary:focus-visible { outline: 2px solid var(--chrome-accent); outline-offset: -2px; border-radius: 8px; }
.office-part__title { font-weight: 650; }
.office-part__source { max-width: 340px; color: var(--nav-muted); font-size: 0.8125rem; line-height: 1.6; text-align: right; }
.office-part__excerpt { grid-column: 1 / -1; overflow: hidden; color: var(--nav-muted); font-size: 0.9rem; text-overflow: ellipsis; white-space: nowrap; }
.office-part__excerpt--empty { font-style: italic; }
.office-part__body { padding: 4px 4px 20px; }
.office-part__text { max-height: 46vh; overflow-y: auto; font-family: var(--reader-font-family); line-height: 1.6; }
.office-part__text + .office-part__text { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--reader-rule); }
.office-part__note, .office-part__choices p { max-width: 62ch; margin: 6px 0; color: var(--nav-muted); font-size: 0.875rem; line-height: 1.45; }
.office-part__actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 12px; }
.office-part__choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px 20px; margin-top: 16px; }
.office-part__rule { max-width: 420px; margin-top: 16px; }
@media (max-width: 600px) {
  .office-part__summary { grid-template-columns: minmax(0, 1fr); }
  .office-part__source { max-width: none; text-align: left; }
}
</style>
