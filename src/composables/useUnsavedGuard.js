import { onBeforeUnmount, onMounted } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';

/** Ask before an unsaved edit is lost: by a link, by the back button or by closing the tab. */
export function useUnsavedGuard(isDirty, { onUpdate = true } = {}) {
  const confirmLeave = () => !isDirty() || window.confirm('Ёсць незахаваныя праўкі. Пакінуць старонку без захавання?');
  const beforeUnload = (event) => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  onBeforeRouteLeave(confirmLeave);
  if (onUpdate) onBeforeRouteUpdate((to, from) => (to.path === from.path ? true : confirmLeave()));
  onMounted(() => window.addEventListener('beforeunload', beforeUnload));
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));
  return confirmLeave;
}
