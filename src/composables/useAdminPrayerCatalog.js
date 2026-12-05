import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { usePrayers } from './usePrayers';
import { createAccessAdminClient } from '@/components/admin/accessSets/client';
import { comparePrayerCategories } from '@/utils/prayerCategoryMembership.mjs';
import { readAdminPrayerContent } from '@/services/prayerStorageService';
import { buildPrayerTagStats } from '@/utils/prayerCategoryAdmin';
import { withAdminCatalogDeadline } from '@/utils/adminCatalogDeadline.mjs';
import { firestoreErrorCode } from '@/utils/firestoreErrors.mjs';
import * as prayerService from '@/services/prayerService';

export function useAdminPrayerCatalog() {
  const auth = useAuthStore();
  const { getTitle, getText } = usePrayers();
  const uid = computed(() => auth.isAdmin ? auth.user?.uid : null);
  const content = shallowRef(null);
  const sets = shallowRef([]);
  const isLoading = ref(true);
  const error = shallowRef(null);
  let generation = 0;

  const session = shallowRef(null);

  function clearOnAccessError(cause, owner) {
    const code = firestoreErrorCode(cause).replace(/^functions\//, '');
    if (!owner || owner !== session.value || !['permission-denied', 'unauthenticated'].includes(code)) return false;
    generation++;
    session.value = null;
    content.value = null;
    sets.value = [];
    isLoading.value = false;
    error.value = cause;
    return true;
  }

  async function reload(options) {
    const owner = session.value;
    if (!owner) return false;
    const request = ++generation;
    error.value = null;
    isLoading.value = !content.value;
    try {
      const result = await withAdminCatalogDeadline(() => readAdminPrayerContent(options), 25_000);
      if (request !== generation || owner !== session.value) return false;
      content.value = result;
      return true;
    } catch (cause) {
      if (request === generation && !clearOnAccessError(cause, owner)) error.value = cause;
      return false;
    } finally {
      if (request === generation) isLoading.value = false;
    }
  }

  watch(uid, (owner) => {
    generation++;
    session.value = owner ? { uid: owner } : null;
    content.value = null;
    sets.value = [];
    error.value = null;
    isLoading.value = Boolean(owner) || auth.loading;
    if (owner) void reload();
  }, { immediate: true, flush: 'sync' });
  watch(uid, async (owner, _, onCleanup) => {
    let current = true;
    onCleanup(() => { current = false; });
    sets.value = [];
    if (!owner) return;
    const activeSession = session.value;
    try {
      const client = createAccessAdminClient(owner);
      const result = [];
      let after;
      do {
        const page = await client.list('sets', { after });
        if (!current || activeSession !== session.value) return;
        result.push(...page.rows);
        after = page.next;
      } while (after);
      sets.value = result;
    } catch (cause) {
      if (current) clearOnAccessError(cause, activeSession);
    }
  }, { immediate: true, flush: 'sync' });

  onScopeDispose(() => { generation++; session.value = null; content.value = null; sets.value = []; });

  function mergeSaved(owner, prayer) {
    if (owner !== session.value || !content.value || !prayer) return;
    content.value = { ...content.value, prayers: [prayer, ...content.value.prayers.filter((row) => row.id !== prayer.id)] };
  }

  async function addPrayer(data) {
    const owner = session.value;
    const saved = await prayerService.addPrayer(data);
    mergeSaved(owner, saved.prayer);
    return saved;
  }

  async function updatePrayer(id, data) {
    const owner = session.value;
    const saved = await prayerService.updatePrayer(id, data);
    mergeSaved(owner, saved.prayer);
    return saved;
  }

  async function deletePrayer(id) {
    const owner = session.value;
    await prayerService.deletePrayer(id);
    if (owner !== session.value) return;
    if (await reload()) return;
    const message = 'Малітва выдалена. Не ўдалося абнавіць спіс. Перазагрузіце старонку.';
    throw Object.assign(new Error(message, { cause: error.value }), { catalogMessage: message });
  }

  const tags = computed(() => buildPrayerTagStats(content.value?.prayers, content.value?.categories, content.value?.tagRegistry));
  const tagLabels = computed(() => new Map(tags.value.map((tag) => [tag.name, tag.label ?? tag.name])));
  const tagLabel = (name) => tagLabels.value.get(name) ?? name;
  return {
    tags, tagLabel,
    tagAssignmentsManaged: computed(() => Boolean(content.value?.tagRegistry)),
    prayers: computed(() => content.value?.prayers || []),
    categories: computed(() => [...(content.value?.categories || [])].sort(comparePrayerCategories)),
    allTags: computed(() => tags.value.map((tag) => tag.name)),
    mode: computed(() => content.value?.mode),
    sets, session, hasContent: computed(() => content.value !== null), isLoading, error, reload, clearOnAccessError, getTitle, getText, addPrayer, updatePrayer, deletePrayer,
  };
}
