<template>
  <section class="access-admin__section" data-sentry-block>
    <h2>Закрытыя малітвы і зборнікі</h2>
    <p>Публікацыя адкрывае тэкст толькі чытачам з адпаведным профілем. У агульны каталог ён не трапіць.</p>
    <div class="access-admin__filters">
      <label>Паказаць
        <select v-model="kind" :disabled="busy" @change="reset">
          <option v-for="(label, value) in labels" :key="value" :value="value">{{ label }}</option>
        </select>
      </label>
      <label v-if="content">Стан
        <select v-model="filter">
          <option value="">Усе</option>
          <option value="published">Апублікаваныя</option>
          <option value="draft">Чарнавікі</option>
        </select>
      </label>
      <button :disabled="busy" @click="load">Абнавіць</button>
    </div>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="rows" class="access-admin__section access-admin__section--split">
      <ul class="access-admin__list">
        <li v-if="!visible.length">Запісаў няма.</li>
        <li v-for="row in visible" :key="row.id || row.uid">
          <div>
            <strong>{{ row.name || row.label || row.deviceName }}</strong>
            <div v-if="content">{{ row.published ? 'Апублікавана' : 'Чарнавік' }}</div>
            <div v-else>{{ statuses[row.status] }}</div>
            <template v-if="kind === 'codes'">
              <div>{{ profile(row.profileId) }} · {{ row.id }}</div>
              <div>Актывацыі {{ row.activations }} / {{ row.maxActivations || '∞' }}</div>
              <div v-if="row.expiresAt">Да {{ new Date(row.expiresAt).toLocaleString() }}</div>
            </template>
            <div v-if="kind === 'devices'">{{ row.codeId }}</div>
          </div>
          <div class="access-admin__actions">
            <template v-if="kind === 'codes' || kind === 'devices'">
              <template v-if="row.status === 'active'">
                <button v-if="kind === 'codes'" :disabled="busy" @click="copy(row.id)">Скапіраваць</button>
                <button :disabled="busy" @click="revoke(row)">Адклікаць</button>
              </template>
            </template>
            <template v-else>
              <button :disabled="busy || row.status === 'revoked'" @click="edit(row)">Рэдагаваць</button>
              <button v-if="content" :disabled="busy" @click="remove(row)">Выдаліць</button>
            </template>
          </div>
        </li>
      </ul>
      <form v-if="kind !== 'devices'" class="access-admin__box" autocomplete="off" @submit.prevent="save">
        <fieldset class="access-admin__form" :disabled="busy">
          <legend>{{ draft.id ? 'Рэдагаванне' : 'Новы запіс' }}</legend>
          <template v-if="kind === 'codes'">
            <label>Профіль
              <select v-model="draft.profileId" required>
                <option v-for="item in active" :key="item.id" :value="item.id">{{ item.name }}</option>
              </select>
            </label>
            <label>Пазнака кода<input v-model.trim="draft.label" required maxlength="120"></label>
            <label>Актываваць да<input v-model="draft.until" type="datetime-local"></label>
            <label>Ліміт актывацый<input v-model.number="draft.max" type="number" step="1" min="1"></label>
            <p>Пустыя палі не абмяжоўваюць актывацыі. Адкліканне кода спыняе доступ усіх яго прылад.</p>
          </template>
          <template v-else>
            <label>Назва<input v-model.trim="draft.name" required maxlength="120"></label>
            <p>Узровень доступу · Толькі суперадміністратар</p>
            <label v-if="kind === 'prayers'">Тэкст малітвы (Markdown)
              <textarea v-model="draft.text" required rows="12" spellcheck="false"></textarea>
            </label>
            <template v-if="kind === 'profiles'">
              <label>Стан профілю
                <select v-model="draft.status">
                  <option value="active">Актыўны</option>
                  <option value="disabled">Прыпынены</option>
                  <option value="revoked">Адкліканы назаўсёды</option>
                </select>
              </label>
              <strong>Цэлыя зборнікі</strong>
              <label v-for="item in rows.categories" :key="item.id">
                <input v-model="draft.categories" type="checkbox" :value="item.id">{{ item.name }}
              </label>
            </template>
            <template v-if="kind !== 'prayers'">
              <strong>Асобныя малітвы</strong>
              <label v-for="item in rows.prayers" :key="item.id">
                <input v-model="draft.prayerIds" type="checkbox" :value="item.id">{{ item.name }}
                {{ item.published ? '' : ' (чарнавік)' }}
              </label>
            </template>
            <label v-if="content"><input v-model="draft.published" type="checkbox">Апублікаваць для чытачоў</label>
          </template>
          <div class="access-admin__actions">
            <button type="submit" class="access-admin__primary">{{ kind === 'codes' ? 'Стварыць код' : 'Захаваць' }}</button>
            <button type="button" @click="reset">Скасаваць</button>
          </div>
        </fieldset>
      </form>
    </div>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { copyAccessCode } from '@/services/accessSetsV2Admin.mjs';

const props = defineProps({ client: { type: Object, required: true }, initialKind: String });
const labels = { prayers: 'Малітвы', categories: 'Зборнікі', profiles: 'Профілі', codes: 'Коды', devices: 'Прылады' };
const statuses = { active: 'Актыўны', disabled: 'Адключаны', revoked: 'Адкліканы' };
const kind = ref(props.initialKind === 'categories' ? 'categories' : 'prayers');
const filter = ref('');
const rows = ref(null);
const draft = ref({});
const message = ref('');
const busy = ref(false);
const content = computed(() => ['prayers', 'categories'].includes(kind.value));
const active = computed(() => rows.value.profiles.filter(item => item.status === 'active'));
const profile = id => rows.value.profiles.find(item => item.id === id)?.name;
const visible = computed(() => rows.value[kind.value].filter(item =>
  !content.value || !filter.value || item.published === (filter.value === 'published')));
let current = true;
onBeforeUnmount(() => { current = false; rows.value = null; draft.value = {}; });

function reset() {
  draft.value = { name: '', text: '', published: false, status: 'active', revision: 0, prayerIds: [], categories: [] };
  message.value = '';
}
async function run(action) {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  try { await action(); } catch (error) {
    if (['functions/permission-denied', 'functions/unauthenticated'].includes(error.code)) {
      rows.value = null;
      reset();
    }
    message.value = error.code === 'functions/aborted' ? 'Запіс змяніўся. Абнавіце спіс.'
      : 'Не ўдалося выканаць дзеянне. Праверце даныя і доступ.';
  } finally { busy.value = false; }
}
async function refresh() {
  const result = await props.client.exclusive({ action: 'list' });
  if (current) { rows.value = result; reset(); }
}
function load() { return run(refresh); }
onMounted(load);
function edit(row) {
  return run(async () => {
    const body = kind.value === 'prayers' ? await props.client.exclusive({ action: 'editor', id: row.id }) : {};
    if (current) draft.value = { ...row, ...body, prayerIds: [...(row.prayerIds || row.prayers || [])],
      categories: [...(row.categories || [])] };
  });
}
function commit(data) {
  return run(async () => {
    const result = await props.client.exclusive(data);
    reset();
    await refresh();
    message.value = result.codeId ? 'Створаны код ' + result.codeId + '. Скапіруйце яго ў спісе.' : 'Захавана.';
  });
}
function save() {
  const item = draft.value;
  if (kind.value === 'codes') return commit({ action: 'issue', label: item.label, profileId: item.profileId,
    maxActivations: item.max || null, expiresAt: item.until ? new Date(item.until).getTime() : null });
  if (item.status === 'revoked' && !window.confirm('Адклікаць профіль назаўсёды?')) return;
  return commit({ ...item, prayers: item.prayerIds, action: 'save', kind: kind.value, accessLevel: 'superadmin_only' });
}
function remove(row) {
  if (window.confirm('Выдаліць запіс і прыбраць яго з профіляў?')) {
    return commit({ action: 'delete', kind: kind.value, id: row.id, revision: row.revision });
  }
}
function revoke(row) {
  if (window.confirm('Спыніць доступ?')) return commit(row.uid
    ? { action: 'revokeDevice', uid: row.uid } : { action: 'disable', codeId: row.id });
}
function copy(id) {
  return run(async () => {
    const result = await copyAccessCode({ copyCode: codeId => props.client.exclusive({ action: 'copy', codeId }) },
      id, navigator.clipboard, () => current);
    if (result === 'copied') message.value = 'Код скапіраваны.';
  });
}
</script>
