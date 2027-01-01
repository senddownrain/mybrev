/** Whether catalog edits belong to the public release, or stay on the protected path. */
import { evaluateAccessSets } from '../accessSetsV2Policy.mjs';
import { removeCategoryFromContent } from '../prayerCategoryMembership.mjs';
import { EditorialError } from './changes.mjs';

const ROWS = { prayers: 'prayers', categories: 'categories' };

function applyEdits(content, edits) {
  const next = { prayers: [...content.prayers], categories: [...content.categories] };
  for (const { kind, id, action, patch } of edits) {
    const list = ROWS[kind];
    const row = next[list].find((item) => item.id === id);
    if (action === 'delete' && kind === 'categories') {
      if (next.categories.some((item) => item.parentId === id)) throw new EditorialError('category-has-children', 'Спачатку перанясіце або выдаліце падкатэгорыі.');
      removeCategoryFromContent(next, id);
      continue;
    }
    next[list] = next[list].filter((item) => item.id !== id);
    if (action !== 'delete') {
      const { effectiveAccessSets: _effective, ...current } = row || {};
      next[list].push({ ...current, ...patch, id });
    } else {
      next.categories = next.categories.map((item) => (item.prayerIds?.includes(id)
        ? { ...item, prayerIds: item.prayerIds.filter((value) => value !== id) } : item));
    }
  }
  return next;
}

const knownSets = (content, edits) => new Set(['priest', ...[...content.prayers, ...content.categories, ...edits.map(({ patch }) => patch || {})]
  .flatMap((row) => row.accessSets || [])]);

/**
 * @returns {'public'|'closed'}
 * @throws when an edit would move a text between the public release and closed access,
 * or touch both sides at once: neither writer can do that atomically and reversibly.
 */
export function catalogScope(content, edits) {
  const active = knownSets(content, edits);
  const before = evaluateAccessSets(content, active);
  const after = evaluateAccessSets(applyEdits(content, edits), active);
  const edited = new Set(edits.map(({ kind, id }) => `${ROWS[kind]}/${id}`));
  const scopes = new Set();
  for (const list of ['prayers', 'categories']) {
    for (const id of new Set([...before[list].keys(), ...after[list].keys()])) {
      const states = [before[list], after[list]].filter((map) => map.has(id)).map((map) => (map.get(id) ? 'closed' : 'public'));
      if (states.length === 2 && states[0] !== states[1]) {
        throw new EditorialError('access-change', states[0] === 'public'
          ? 'Праўка закрые агульнадаступны тэкст. Спачатку выдаліце яго праз публікацыю, потым стварыце закрытую версію. Ужо спампаваныя копіі не знікнуць.'
          : 'Праўка адкрые закрыты тэкст для ўсіх. Стварыце асобную агульнадаступную малітву і перадайце яе на публікацыю.');
      }
      if (edited.has(`${list}/${id}`)) scopes.add(states[0]);
    }
  }
  const [scope] = scopes;
  if (scopes.size > 1) throw new EditorialError('mixed-scope', 'Адкрытыя і закрытыя запісы захоўвайце асобна.');
  if (scope === 'closed') {
    const linked = edits.filter(({ kind, action, id }) => action === 'delete' && kind === 'prayers'
      && content.categories.some((row) => !before.categories.get(row.id) && row.prayerIds?.includes(id)));
    const children = edits.filter(({ kind, action, id }) => action === 'delete' && kind === 'categories'
      && content.prayers.some((row) => !before.prayers.get(row.id) && (row.categoryId === id || row.categoryIds?.includes(id))));
    if (linked.length || children.length) {
      throw new EditorialError('mixed-scope', 'Запіс звязаны з агульнадаступным каталогам. Спачатку прыбярыце сувязь і апублікуйце гэту змену.');
    }
  }
  return scope || 'public';
}

/** Content the editor shows: published rows with the prepared changes on top. */
export function overlayCatalog(content, pending) {
  const next = { ...content };
  for (const [collection, list] of [['prayers', 'prayers'], ['prayerCategories', 'categories']]) {
    const changes = new Map(pending.filter((row) => row.type === 'catalog' && row.collection === collection).map((row) => [row.documentId, row]));
    if (!changes.size) continue;
    const rows = next[list].flatMap((row) => {
      const change = changes.get(row.id);
      if (!change) return [row];
      changes.delete(row.id);
      return change.action === 'delete' ? [] : [{ ...row, ...change.patch, _pending: change.action }];
    });
    for (const change of changes.values()) {
      if (change.action === 'create') rows.push({ ...change.patch, id: change.documentId, _pending: 'create' });
    }
    next[list] = rows;
  }
  const removed = new Set(pending.filter((row) => row.collection === 'prayers' && row.action === 'delete').map((row) => row.documentId));
  if (removed.size) {
    next.categories = next.categories.map((row) => (row.prayerIds?.some((id) => removed.has(id))
      ? { ...row, prayerIds: row.prayerIds.filter((id) => !removed.has(id)) } : row));
  }
  return next;
}
