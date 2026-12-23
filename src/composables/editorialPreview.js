import { hasInjectionContext, inject } from 'vue';

/** Set only around an editor preview: { reader, diocese }. A public reader never has it. */
export const editorialPreviewKey = Symbol('editorialPreview');
export const useEditorialPreview = () => (hasInjectionContext() ? inject(editorialPreviewKey, null) : null);
