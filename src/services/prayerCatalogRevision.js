import { readonly, ref } from 'vue';

const revision = ref(0);
export const prayerCatalogRevision = readonly(revision);

// Release activation is independent of device permissions. Stores re-read
// the pinned public generation without another CDN update or private reset.
const released = ref(0);
export const publicPrayerRevision = readonly(released);
export function publicPrayersActivated() {
  released.value++;
}

let hasPrayer = () => false;
export const retainsFavorite = id => hasPrayer('prayers', id);

export function advancePrayerCatalogRevision(retains) {
  if (retains) hasPrayer = retains;
  revision.value++;
}
