import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { parse } from 'espree';
import { parseForESLint } from 'vue-eslint-parser';

const options = { ecmaVersion: 'latest', sourceType: 'module', range: true, loc: true };
const compact = (value) => value.replace(/\s+/g, '');

// Review exceptions alongside the query matrix. Match the sink AND its input;
// a new query in the same file or a changed delegated selector still gets reviewed.
const reviewed = {
  'services/compendiumService.js': [
    'Complete newer chapter set for search and cross-references',
    'getDocsOfflineAware(collection(db, COMPENDIUM_COLLECTION), session)',
  ],
  'services/ordoCalendarService.js': [
    'Complete revisions, plus year overrides for the calendar engine and editor',
    'getDocsOfflineAware(collection(db, name), session)',
    'readCollection(CALENDAR_COLLECTIONS.celebrations, session)',
    'readCollection(CALENDAR_COLLECTIONS.dioceseOverrides, session)',
    'readCollection(CALENDAR_COLLECTIONS.yearOverrides, session)',
    'readCollection(CALENDAR_COLLECTIONS.notes, session)',
  ],
  'services/staticLiturgicalService.js': [
    'Complete Invitatory selector, template editor and explicitly refreshed old offline catalogs',
    'getDocsOfflineAware(collection(db, collectionName), session)',
    'readCollection(name, session)', 'readCollection(collectionName, session)',
    'loadStaticCollection(collectionName, { ...options, revalidateInBackground: options.requireFresh ? undefined : afterContentPaint, })',
    "loadStaticCollection('liturgicalTemplates', options)",
    "getStaticCollection('invitatoriums', options)",
  ],
  'utils/refreshSavedContent.js': ['User refreshes only an existing saved complete catalog',
    'staticContent.getStaticCollection(value, options)'],
  'services/liturgicalDayService.js': [
    'All liturgical matches before legacy, transfer, variant and obsolete-document resolution',
    'getDocsOfflineAware(q, session)', 'queryDocs(q, session)',
    // Content Release V1 reader: immutable Hosting objects of one pinned manifest, not Firestore.
    'session.release.query(selectors)',
    'queryAll(dates.map(getProperTextsByDateQuery), session)',
    'queryAll(fixedDateVariants.map(getDaysByFixedDateQuery), session)',
    'queryAll(extraFixedDates.map(getDaysByFixedDateQuery), session)',
    'queryAll(dynamicFeastVariants(code).map(getDaysByFeastQuery), session)',
    "queryAll([ getDaysByPeriodQuery(periodType, dayOfWeek, periodWeekNumber), query(getDaysCollection(), where('_periodType', '==', periodType), where('_dayOfWeek', '==', Number(dayOfWeek)), where('_periodWeekNumber', '==', Number(periodWeekNumber)), ), ], session)",
    "query(getDaysCollection(), where('_periodType', '==', periodType), where('_dayOfWeek', '==', `${dayOfWeek}`), where('_periodWeekNumber', '==', `${periodWeekNumber}`), )",
    "query(getDaysCollection(), where('_periodType', '==', periodType), where('_dayOfWeek', '==', Number(dayOfWeek)), where('_periodWeekNumber', '==', Number(periodWeekNumber)), )",
    "query(getDaysCollection(), where('_date', '==', dateStr))",
    "query(collection(db, LITURGICAL_PROPER_TEXTS_COLLECTION), where('_date', '==', dateStr))",
    "query(getDaysCollection(), where('_feast', '==', feastCode))",
  ],
  'services/readingsService.js': [
    'All lectionary alternatives selected and ranked by the Ordo plan',
    'getDocsOfflineAware(q, options.readSession)', 'queryDocs(q)', 'firestoreQuery(spec)',
    'release.query(readingsBySpec(spec))', // Content Release V1 reader: Hosting objects, not Firestore.
    "query(col(), where('_feast', '==', spec.value))",
    "query(col(), where('_date', '==', spec.value))",
    "query(col(), where('_dayId', '==', spec.value))",
    "query(col(), where('_dayIds', 'array-contains', spec.value))",
    "query(col(), where('_periodType', '==', spec.value._periodType), where('_periodWeekNumber', '==', spec.value._periodWeekNumber), where('_dayOfWeek', '==', Number(spec.value._dayOfWeek)), )",
  ],
  'services/songService.js': ['Full admin Songbook merged with the built-in set',
    "getDocsOfflineAware(collection(db, 'songs'), session)"],
  'services/prayerContentService.js': ['Full development-only catalog; production uses the Hosting asset',
    'getDocsFromServer(collection(db, name))', 'readRemotePublicRows()'],
  'services/prayerCatalogAccess.js': ['Authorized legacy reader, with generation checks between the two collections',
    'getDocs(collection(db, name))'],
  'services/prayerStorageService.js': ['Complete editor-only legacy or canonical inventory',
    'getLiteDocs(liteCollection(db, name))'],
  'utils/prayerContentWriter.mjs': ['Complete editor preflight for moves and consistency checks',
    'getDocsFromServer(collection(db, name))'],
  'utils/prayerDraftActions.mjs': ['Admin draft list and per-draft audit history',
    'getDocsFromServer(collection(db, DRAFT_COLLECTION))', "getDocsFromServer(collection(db, DRAFT_COLLECTION, id, 'audit'))"],
  'services/novenaAdminService.js': ['Complete admin draft and published lists for the merged editor view',
    'getDocsFromServer(collection(db, NOVENA_DRAFTS_COLLECTION))', 'getDocsFromServer(collection(db, NOVENA_COLLECTION))'],
  'views/admin/DayEditor.vue': ['Full editable Invitatory selector',
    'getDocs(collection(db, INVITATORIUM_COLLECTION))'],
  'views/admin/ParsedReadingEditor.vue': ['All linked readings needed to save a structured set coherently; one date when a new reading looks for its twin',
    "getDocsFromServer(firestoreQuery(collection(db, 'readings'), where('_massReadingsRef.doc', '==', documentId.value)))",
    "getDocsFromServer(firestoreQuery(collection(db, 'readings'), where('_date', '==', wanted._date)))"],
  'services/editorialReader.js': ['Editor preview without Content Release V1: the selectors of the public reader, kept for the page',
    'getDocs(query(collection(db, name), ...filters))'],
  'services/editorialService.js': ['The small private queue of prepared changes and the changes of one release (at most 40)',
    'getDocsFromServer(collection(db, EDITORIAL_CHANGES))',
    "getDocsFromServer(query(collection(db, EDITORIAL_RELEASES), orderBy('submittedAt', 'desc'), limit(count)))",
    "getDocsFromServer(collection(db, EDITORIAL_RELEASES, id, 'changes'))"],
  'utils/firestoreRead.js': ['Shared offline/server transport. Audit the query passed by each caller.',
    'getDocs(queryRef)', 'getDocsFromCache(queryRef)',
    'onSnapshot(ref, { includeMetadataChanges: true }, (snapshot) => { if (!snapshot.metadata.fromCache) finish(resolve, snapshot); else if (snapshot.exists ? snapshot.exists() : !snapshot.empty) cached = snapshot; }, (error) => finish(reject, error))'],
  'services/s2AccessFirebase.js': ['Listener on one grant document',
    'onSnapshot(reference, { includeMetadataChanges: true }, snapshot => {'],
  'services/accessSetsV2Gateway.mjs': ['Closed catalog IDs paginated by document ID, limit(pageSize) in reviewed constraints',
    'getDocs(query(collection(db, ACCESS_V2.sets, setId, kind), ...constraints))'],
  'components/admin/accessSets/registry.mjs': ['Admin registry with projected fields and 1 or 26 results',
    "fetch(endpoint + '/v1/' + database + '/documents:runQuery'"],
};

const listReads = new Set(['getDocs', 'getDocsFromCache', 'getDocsFromServer', 'getDocsOfflineAware', 'onSnapshot']);
const delegated = {
  'services/ordoCalendarService.js': ['readCollection'],
  'services/staticLiturgicalService.js': ['readCollection', 'loadStaticCollection'],
  'services/liturgicalDayService.js': ['query', 'queryAll', 'queryDocs'],
  'services/readingsService.js': ['query', 'queryDocs', 'firestoreQuery'],
  'services/prayerContentService.js': ['readRemotePublicRows'],
};

function* nodes(node) {
  if (!node?.type) return;
  yield node;
  for (const [key, child] of Object.entries(node)) {
    if (['parent', 'tokens', 'comments', 'templateBody'].includes(key)) continue;
    if (Array.isArray(child)) {
      for (const item of child) yield* nodes(item);
    } else yield* nodes(child);
  }
}

function violations(source, file) {
  const tree = file.endsWith('.vue') ? parseForESLint(source, options).ast : parse(source, options);
  const syntax = [...nodes(tree)];
  const aliases = new Map();
  const namespaces = new Set();
  const constants = new Map();
  const declared = new Set();
  for (const node of tree.body.filter(node => node.type === 'ImportDeclaration')) {
    if (!/^(firebase\/firestore(?:\/lite)?|.*\/firestoreRead(?:\.js)?)$/.test(node.source.value)) continue;
    for (const binding of node.specifiers) {
      if (binding.type === 'ImportNamespaceSpecifier') namespaces.add(binding.local.name);
      else if (binding.imported) aliases.set(binding.local.name, binding.imported.name);
    }
  }
  function name(member) {
    if (member?.type === 'Identifier') return aliases.get(member.name) ?? member.name;
    if (member?.type === 'MemberExpression' && namespaces.has(member.object.name)) {
      return member.computed ? member.property.value : member.property.name;
    }
  }
  for (const node of syntax.filter(node => node.type === 'VariableDeclaration')) {
    for (const { id, init } of node.declarations) {
      if (id.type !== 'Identifier') continue;
      if (declared.has(id.name)) constants.delete(id.name);
      else if (node.kind === 'const') constants.set(id.name, init);
      declared.add(id.name);
      if (listReads.has(name(init))) aliases.set(id.name, name(init));
    }
  }
  const bounded = (input) => {
    const ref = input?.type === 'Identifier' ? constants.get(input.name) : input;
    return ref?.type === 'CallExpression' && name(ref.callee) === 'query' && ref.arguments.slice(1).some((constraint) => {
      if (constraint.type !== 'CallExpression' || name(constraint.callee) !== 'limit') return false;
      const count = constraint.arguments[0];
      const value = count?.type === 'Identifier' ? constants.get(count.name)?.value : count?.value;
      return Number.isSafeInteger(value) && value > 0;
    });
  };
  const checked = new Map();
  const findings = [];
  const [, ...exceptions] = reviewed[file] || [];
  for (const node of syntax) {
    if ((node.type === 'ImportDeclaration' || node.type === 'ImportExpression') && node.source.value === 'firebase/compat/firestore') {
      findings.push(`${file}:${node.loc.start.line} use modular SDK so list reads can be checked`);
    }
    if (node.type !== 'CallExpression') continue;
    if (node.arguments.some(argument => listReads.has(name(argument)))) {
      findings.push(`${file}:${node.loc.start.line} pass the list query explicitly so its input can be checked`);
    }
    const call = name(node.callee) ?? node.callee.property?.name;
    const restList = call === 'fetch' && /:runQuery|:listDocuments/.test(source.slice(...(node.arguments[0]?.range || [0, 0])));
    const audited = call === 'getStaticCollection' || delegated[file]?.includes(call);
    if (!restList && !audited && !listReads.has(call)) continue;
    if (!audited && !restList && bounded(node.arguments[0])) continue;
    if (call === 'onSnapshot' && name(node.arguments[0]?.callee) === 'doc') continue;
    const expression = compact(source.slice(...node.range));
    const exception = exceptions.find(candidate => {
      const signature = compact(candidate);
      return expression === signature || (['onSnapshot', 'fetch'].includes(call) && expression.startsWith(signature));
    });
    const previous = checked.get(exception) ?? 0;
    const allowed = file === 'utils/firestoreRead.js' && exception === 'getDocsFromCache(queryRef)' ? 3 : 1;
    if (exception && previous < allowed) {
      checked.set(exception, previous + 1);
      continue;
    }
    findings.push(`${file}:${node.loc.start.line} needs a bounded query or a reviewed reason for ${expression.slice(0, 180)}`);
  }
  return findings;
}

test('Firestore read guard rejects new unbounded SDK or delegated list queries', () => {
  const source = `import { collection as rows, getDocs as list, query, limit } from 'firebase/firestore/lite';
    import { getDocsOfflineAware as offline } from '@/utils/firestoreRead';
    const listAgain = list;
    const bounded = query(rows(db, 'readings'), limit(8));
    list(bounded);
    listAgain(rows(db, 'days'));
    offline(query(rows(db, 'readings'), where('_date', '==', date)), session);`;
  const results = violations(source, 'someNewFile.js');
  assert.equal(results.length, 2);
  assert.match(results[0], /listAgain/);
  assert.match(results[1], /offline/);
  assert.equal(violations("readCollection('days', session)", 'services/ordoCalendarService.js').length, 1);
  assert.equal(violations("query(col())", 'services/readingsService.js').length, 1);
  assert.equal(violations("const refs = [collection(db, 'readings')]; refs.map(getDocsOfflineAware)", 'callback.js').length, 1);
  assert.equal(violations("staticContent.getStaticCollection('readings', options)", 'utils/refreshSavedContent.js').length, 1);
  assert.equal(violations("import * as fs from 'firebase/firestore'; fs.getDocs(fs.collection(db, 'days'))", 'bad.vue.js').length, 1);
  assert.equal(violations("<script setup>getDocs(collection(db, 'days'))</script>", 'bad.vue').length, 1);
});

test('Web client list reads have an explicit limit or a reviewed reason for completeness', async () => {
  const src = new URL('../src/', import.meta.url);
  const files = (await readdir(src, { recursive: true })).filter(file => /\.(?:[cm]?js|vue)$/.test(file));
  const findings = (await Promise.all(files.map(async (file) => {
    const relative = file.replaceAll('\\', '/');
    return violations(await readFile(new URL(relative, src), 'utf8'), relative);
  }))).flat();
  assert.deepEqual(findings, []);
});
