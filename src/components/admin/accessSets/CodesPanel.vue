<template>
  <section class="access-admin__section access-admin__section--split" aria-labelledby="codes-heading">
    <div class="access-admin__box">
      <h2 id="codes-heading">Коды</h2>
      <p>Адключэнне або замена кода спыняе толькі новыя актывацыі. Выдадзеныя дазволы адклікаюцца ў раздзеле «Прылады».</p>
      <p>Калі арыгінал кода яшчэ не захаваны, пры капіяванні можна падключыць яго без замены кода.</p>
      <div class="access-admin__filters" role="search">
        <label>Пошук: пазнака, ID або дата
          <input v-model="query" maxlength="120">
        </label>
        <label>Профіль кода
          <select v-model="filterProfile">
            <option value="">Усе профілі</option>
            <option v-for="profile in profiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option>
          </select>
        </label>
        <label>Стан кода
          <select v-model="filterStatus">
            <option value="">Усе станы</option>
            <option value="active">Актыўны</option>
            <option value="disabled">Адключаны</option>
          </select>
        </label>
      </div>
      <ul class="access-admin__list">
        <li v-for="entry in visible" :key="entry.id">
          <div>
            <strong>{{ labelForCode(entry) }}</strong> <span class="text-caption">…{{ entry.id.slice(-4) }}</span>
            <div>{{ nameForProfile(entry.profileId) }} · {{ codeStatus(entry.status) }}</div>
            <div class="text-caption">Доступ профілю: {{ accessForProfile(entry.profileId) }}</div>
            <div class="text-caption">
              Выдадзены {{ formatDay(entry.issuedAt) || '—' }}<template v-if="entry.disabledAt"> · адключаны {{ formatDay(entry.disabledAt) }}</template>
            </div>
            <div class="text-caption">ID: <code>{{ entry.id }}</code></div>
          </div>
          <div v-if="entry.status === 'active'" class="access-admin__actions">
            <button v-if="profileById(entry.profileId)?.status === 'active'" type="button" class="copy-code"
              :disabled="busy" @click="copyCode(entry.id)"
            ><PhCopy :size="18" aria-hidden="true" /> Скапіяваць код</button>
            <button type="button" :disabled="busy" @click="rotate(entry)">Замяніць код</button>
            <button type="button" :disabled="busy" @click="confirmDisable(entry)">Адключыць код</button>
            <span v-if="feedbackId === entry.id && !dialogId && error" role="alert" class="access-admin__error">{{ error }}</span>
            <span v-else-if="feedbackId === entry.id && !dialogId && copyMessage" role="status">{{ copyMessage }}</span>
          </div>
        </li>
      </ul>
      <p v-if="loading" role="status">Загрузка…</p>
      <p v-else-if="loadError" role="alert" class="access-admin__error">{{ loadError }}</p>
      <p v-else-if="!visible.length" role="status">Такіх кодаў няма.</p>
      <div class="access-admin__actions">
        <button type="button" :disabled="busy || loading" @click="load">Абнавіць</button>
      </div>
    </div>

    <form class="access-admin__box access-admin__form" @submit.prevent="confirmIssue">
      <h3>{{ replacing ? 'Замена кода' : 'Новы код' }}</h3>
      <p v-if="replacing">Будзе адключаны код …{{ replacing.id.slice(-4) }} гэтага профілю.</p>
      <label>Актыўны профіль
        <select v-model="profileId" required :disabled="busy || Boolean(replacing)">
          <option disabled value="">Абярыце профіль</option>
          <option v-for="profile in activeProfiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option>
        </select>
      </label>
      <label>Прэфікс <input ref="editField" v-model="prefix" required maxlength="10" pattern="[A-Za-z]{3,10}" placeholder="PRST" :disabled="busy"></label>
      <p>Правы вызначае выбраны профіль.</p>
      <label>Пазнака (неабавязкова) <input v-model.trim="label" maxlength="120" :disabled="busy"></label>
      <p v-if="error && !feedbackId" class="access-admin__error" role="alert">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <div class="access-admin__actions">
        <button type="submit" class="access-admin__primary" :disabled="busy">{{ replacing ? 'Падрыхтаваць замену' : 'Падрыхтаваць выдачу' }}</button>
        <button v-if="replacing" type="button" :disabled="busy" @click="reset">Скасаваць</button>
      </div>
    </form>

    <CodeCheck :client="client" :profiles="profiles" :describe="describeProfile" />
    <HelpTextForm :client="client" />

    <v-dialog :model-value="Boolean(pending)" max-width="540" aria-labelledby="code-confirm-title"
      :persistent="busy" @update:model-value="open => { if (!open) pending = null }"
    >
      <v-card v-if="pending" data-sentry-block>
        <v-card-title id="code-confirm-title">{{ pending.title }}</v-card-title>
        <v-card-text>
          <p>Профіль «{{ nameForProfile(pending.profileId) }}»</p>
          <template v-if="pending.codeId">
            <p><strong>Код …{{ pending.codeId.slice(-4) }} нельга будзе актываваць ні на адной новай прыладзе, нават калі ён ужо пераслан іншым.</strong> Уключыць яго зноў нельга.</p>
            <p>Прылады, якія ўжо атрымалі дазвол, захаваюць доступ.</p>
          </template>
          <p v-if="!pending.disable">Пасля выдачы код можна будзе скапіяваць у спісе актыўных кодаў.</p>
        </v-card-text>
        <v-card-actions>
          <v-btn :disabled="busy" @click="pending = null">Скасаваць</v-btn>
          <v-btn color="primary" :loading="busy" @click="apply">Пацвердзіць</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog :model-value="Boolean(dialogId)" max-width="560" aria-labelledby="secret-title"
      content-class="access-admin-secret" :persistent="busy" @update:model-value="open => { if (!open) closeDialog() }"
    >
      <v-card v-if="dialogId" data-sentry-block>
        <v-card-title id="secret-title">{{ attaching ? 'Падключыць арыгінал' : 'Код доступу' }}</v-card-title>
        <v-card-text>
          <p>ID: <code>{{ dialogId }}</code></p>
          <template v-if="attaching">
            <p>Арыгінал яшчэ не захаваны. Калі ў вас ёсць код, устаўце яго для праверкі і захавання. Без арыгінала код і выдадзеныя дазволы застануцца дзейнымі.</p>
            <label>Зыходны код
              <input ref="original" type="password" autocomplete="off" spellcheck="false" maxlength="128"
                class="original-input" :disabled="busy" data-sentry-block @keydown.enter.prevent="attachCode">
            </label>
          </template>
          <p v-if="error" role="alert" class="access-admin__error">{{ error }}</p>
          <p v-if="copyMessage" role="status">{{ copyMessage }}</p>
        </v-card-text>
        <v-card-actions>
          <v-btn v-if="attaching" color="primary" :loading="busy" @click="attachCode">Падключыць</v-btn>
          <v-btn v-else color="primary" :loading="busy" @click="copyCode(dialogId)"><PhCopy :size="18" aria-hidden="true" /> Скапіяваць код</v-btn>
          <v-btn :disabled="busy" @click="closeDialog">Закрыць</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { PhCopy } from '@phosphor-icons/vue';
import { accessV2Error } from '@/services/accessSetsV2Gateway.mjs';
import { copyAccessCode } from '@/services/accessSetsV2Admin.mjs';
import { isAccessSetId } from './model.mjs';
import { accessSetName } from '@/utils/prayerAccessPresentation.mjs';
import { useAdminAction } from './useRegistryPage';
import CodeCheck from './CodeCheck.vue';
import HelpTextForm from './HelpTextForm.vue';
import { filterCodes, formatDay } from './codeFilter.mjs';

const { client } = defineProps({ client: { type: Object, required: true } });
const rows = ref([]);
const profiles = ref([]);
const sets = ref([]);
const query = ref('');
const filterProfile = ref('');
const filterStatus = ref('');
const visible = computed(() => filterCodes(rows.value, {
  query: query.value, profileId: filterProfile.value, status: filterStatus.value,
}));
const activeProfiles = computed(() => profiles.value.filter((profile) => profile.status === 'active'));
const profileById = (id) => profiles.value.find((profile) => profile.id === id);
const nameForProfile = (id) => profileById(id)?.name || 'Профіль недаступны';
const accessForProfile = (id) => {
  const profile = profileById(id);
  if (!profile) return 'невядомы';
  if (profile.status !== 'active') return 'закрыты, профіль адключаны або адкліканы';
  return profile.allowedSets.map((set) => accessSetName(set, sets.value)).join(', ') || 'няма';
};
const describeProfile = (id) => `${nameForProfile(id)} (${accessForProfile(id)})`;
const labelForCode = ({ label }) => !label || label === 'Access Sets V2' ? 'Код доступу' : label;

// The registries are small; load them whole so search covers every code.
async function listAll(kind) {
  const result = [];
  let after;
  do {
    const page = await client.list(kind, { after });
    result.push(...page.rows);
    after = page.next;
  } while (after);
  return result;
}
const { busy: loading, error: loadError, run: runLoad } = useAdminAction();
async function load() {
  const result = await runLoad(() => Promise.all(['codes', 'profiles', 'sets'].map(listAll)));
  if (!result) return;
  [rows.value, profiles.value, sets.value] = result;
}
const { busy, error, run, isAlive } = useAdminAction();
const editField = ref(null);
const profileId = ref('');
const prefix = ref('');
const label = ref('');
const replacing = ref(null);
const pending = ref(null);
const dialogId = ref('');
const feedbackId = ref('');
const original = ref(null);
const attaching = ref(false);
const copyMessage = ref('');
const notice = ref('');
const codeStatus = status => ({ active: 'Актыўны', disabled: 'Адключаны' })[status] || 'Невядомы статус';

function reset() {
  replacing.value = null;
  profileId.value = '';
  prefix.value = '';
  label.value = '';
  error.value = '';
  notice.value = '';
}
function rotate(entry) {
  reset();
  replacing.value = entry;
  profileId.value = entry.profileId;
  label.value = entry.label || '';
  nextTick(() => editField.value?.focus());
}
function confirmDisable(entry) {
  pending.value = { disable: true, title: 'Адключыць код?', codeId: entry.id, profileId: entry.profileId };
}
function confirmIssue() {
  pending.value = {
    title: replacing.value ? 'Замяніць код?' : 'Выдаць код?',
    profileId: profileId.value,
    prefix: prefix.value,
    label: label.value,
    codeId: replacing.value?.id,
  };
}
async function apply() {
  notice.value = '';
  feedbackId.value = '';
  copyMessage.value = '';
  const generation = pageGeneration;
  const { disable, codeId, ...input } = pending.value;
  const result = await run(async () => {
    if (disable) {
      await client.disableCode(codeId);
      return true;
    }
    if (!isAccessSetId(input.profileId)) throw accessV2Error('invalid-profile');
    if (!/^[A-Za-z]{3,10}$/.test(input.prefix)) throw accessV2Error('invalid-prefix');
    return client.issueCode({ profileId: input.profileId, prefix: input.prefix, label: input.label, replacesCodeId: codeId });
  });
  pending.value = null;
  if (generation !== pageGeneration) return;
  if (result?.codeId) {
    reset();
    dialogId.value = result.codeId;
    copyMessage.value = 'Код выдадзены';
    await load();
  } else if (result) {
    notice.value = 'Код адключаны. Дазволы прылад працягваюць дзейнічаць.';
    await load();
  }
}

let pageGeneration = 0;
function closeDialog() {
  pageGeneration++;
  if (original.value) original.value.value = '';
  attaching.value = false;
  dialogId.value = '';
  feedbackId.value = '';
  error.value = '';
  copyMessage.value = '';
}
async function copyCode(id) {
  feedbackId.value = id;
  copyMessage.value = '';
  const generation = pageGeneration;
  const current = () => isAlive() && generation === pageGeneration;
  const outcome = await run(() => copyAccessCode(client, id, navigator.clipboard, current));
  if (!current()) return;
  if (outcome === 'missing') {
    attaching.value = true;
    dialogId.value = id;
  } else if (outcome === 'copied') {
    copyMessage.value = 'Код скапіяваны';
  }
}
async function attachCode() {
  const code = original.value.value;
  original.value.value = '';
  const result = await run(() => client.attachCode(dialogId.value, code));
  if (!result?.attached || !dialogId.value) return;
  attaching.value = false;
  copyMessage.value = 'Арыгінал падключаны';
}
onMounted(() => {
  load();
  window.addEventListener('pagehide', closeDialog);
});
onBeforeUnmount(() => {
  closeDialog();
  window.removeEventListener('pagehide', closeDialog);
});
</script>

<style scoped>
.copy-code {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.original-input {
  display: block;
  width: 100%;
  margin-top: 6px;
  padding: 8px;
  border: 1px solid currentColor;
  border-radius: 6px;
}
</style>
