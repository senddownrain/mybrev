import { canonical, isSha } from './profile.mjs';

// For validated catalogs only. A compatible change affects display, never
// the pinned run, its reading addresses or the choice of current catalog.
function structure(catalog, plan) {
  const { schemaVersion, locale, bookIdScheme, bookIdsByVersion } = catalog;
  const normalized = { ...plan };
  delete normalized.revision;
  normalized.days = plan.days.map(day => {
    const copy = { ...day };
    for (const key of ['title', 'before', 'after', 'question', 'prayer']) delete copy[key];
    return copy;
  });
  return canonical({ schemaVersion, locale, bookIdScheme, bookIdsByVersion, plan: normalized });
}

export function compatibleEditorialRevision(pinned, current, planId) {
  if (!isSha(pinned?.corpusSha256) || pinned.corpusSha256 !== current?.corpusSha256) return false;
  const old = pinned.catalog?.plans.find(p => p.id === planId);
  const next = current.catalog?.plans.find(p => p.id === planId);
  return !!old && !!next && next.revision > old.revision &&
    structure(pinned.catalog, old) === structure(current.catalog, next);
}
