// G1 · C3.1 positive release: every record form the #370 builder can publish and the
// coverage chain does not contain. One release (seq 1, profile A) through the real
// builder and C2 policy, in its own directory. Synthetic, no protected input. NEVER publishable.
import * as canonicalApi from '../publisher/canonical.mjs';
import { COLLECTIONS, FIXTURE_PROFILE, objectPath, V1_HOSTING_ALIAS } from '../release-builder/format.mjs';
import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { CDN, coverageBuilder, verifyBundle } from './coverage.mjs';
import { DIOCESES } from './lookup-parity.mjs';

const { canonical, sha256 } = canonicalApi;
const p = (text) => `<p>${text}</p>`;
const READ_TIME = '2026-12-09T00:00:00.000Z';
const period = { _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 4 };
const gospel = { kind: 'gospel', bible: 'Ян 1', text: p('Евангелле') };
const lahishyn = '22-08-our-lady-lahishyn-pinsk';
const bobolaShared = '16-05-sv-andrei-bobola-minsk-mohilev';
const bobolaMissing = '16-05-sv-andrei-bobola-vitebsk';
const bobolaProper = `${bobolaShared}--vitebsk`;

// Form → records that carry it. Records are public; `absent` ones must not appear at all.
export const POSITIVE_FORMS = Object.freeze({
  'day/retired-fixed-date': ['days/pos-08-12-retired'],
  'day/retired-period': ['days/pos-advent-w2-d4-retired'],
  // Both shapes block a current day; a retired one is published, because no reader selects it.
  'day/retired-mixed-period-types': ['days/pos-retired-mixed'],
  'day/retired-feast-with-period': ['days/pos-retired-feast-period'],
  'day/obsolete-false-is-current': ['days/pos-08-12'],
  'day/_fromDayFields': ['days/advent-w2-d4'],
  'day/weekday-antiphon-and-null-office-field': ['days/advent-w2-d4'],
  'day/office-for-dead-kind': ['days/office-for-dead'],
  'proper/retired': ['liturgicalProperTexts/pos-proper-08-12-retired'],
  'proper/obsolete-false-is-current': ['liturgicalProperTexts/pos-proper-08-12'],
  'proper/_fromDayFields': ['liturgicalProperTexts/pos-proper-08-12'],
  'proper/common-only': ['liturgicalProperTexts/pos-common-only'],
  'proper/day-fallback': ['liturgicalProperTexts/pos-day-fallback'],
  'readings/no-week-field': ['readings/pos-r-no-week'],
  'readings/obsolete-false-is-current': ['readings/pos-r-no-week'],
  'readings/section-null-title-bible-comment': ['readings/pos-r-null-section', 'readings/pos-r-null-in-set'],
  'readings/section-without-text': ['readings/pos-r-null-section'],
  'readings/repaired-proper-id': ['readings/pos-r-bobola'],
  'celebration/validity-and-missing-proper': ['liturgicalCelebrations/pos-optional-memorial'],
  'year-override/needs-review': ['liturgicalYearOverrides/pos-needs-review'],
});

const NULL_SECTION = { title: null, bible: null, comment: null };

function rows() {
  return {
    'days/advent-w2-d4': { _kind: 'period', ...period, laudesHymn: p('Гімн дня'), laudesAnt1: p('Актуальны антыфон перыяду'),
      _fromDayFields: ['laudesHymn', 'vesperPr'], laudesAnt2: null, monday: p('Антыфон панядзелка') },
    'days/office-for-dead': { _kind: 'office-for-dead', laudesAnt1: p('Антыфон за памерлых') },
    [`days/${bobolaShared}`]: { _kind: 'fixed', _date: '16.05', laudesAnt1: p('Агульны антыфон') },
    'days/pos-advent-w2-d4-retired': { _kind: 'period', ...period, _obsolete: true, _obsoleteReason: 'replaced',
      _supersededBy: 'advent-w2-d4', laudesAnt1: p('Састарэлы антыфон перыяду') },
    'days/pos-08-12': { _kind: 'fixed', _date: '08.12', _obsolete: false, laudesAnt1: p('Актуальны антыфон даты') },
    'days/pos-08-12-retired': { _kind: 'fixed', _date: '08.12', _obsolete: true, _obsoleteReason: 'replaced',
      _supersededBy: 'pos-08-12', laudesAnt1: p('Састарэлы антыфон даты') },
    'days/pos-retired-mixed': { _kind: 'fixed', _date: '09.12', _periodType: 'advent', _periodWeekNumber: '2', _dayOfWeek: 4,
      _obsolete: true, laudesAnt1: p('Састарэлы дзень са змешанымі тыпамі') },
    'days/pos-retired-feast-period': { _kind: 'dynamic', _feast: 'feast-holyfamily', ...period, _obsolete: true,
      laudesAnt1: p('Састарэлае свята з перыядам') },
    'liturgicalProperTexts/pos-proper-08-12': { _schema: 2, _date: '08.12', _celebrationId: 'immaculate-conception',
      _obsolete: false, _fromDayFields: ['laudesHymn'], vesper1Ant1: p('Актуальны ўласны антыфон') },
    'liturgicalProperTexts/pos-proper-08-12-retired': { _schema: 2, _date: '08.12', _celebrationId: 'immaculate-conception',
      _obsolete: true, _obsoleteReason: 'replaced', _supersededBy: 'pos-proper-08-12', vesper1Ant1: p('Састарэлы ўласны антыфон') },
    'liturgicalProperTexts/pos-common-only': { _schema: 2, _date: '19.03', _celebrationId: 'joseph',
      _contentStatus: { hours: 'common-only' }, _templates: ['pos-common'], _defaultTemplate: 'pos-common' },
    'liturgicalProperTexts/pos-day-fallback': { _schema: 2, _date: '11.12', _celebrationId: 'pos-optional-memorial',
      _rank: 'memoria-ad-libitum', _contentStatus: { hours: 'day-fallback' } },
    [`liturgicalProperTexts/${lahishyn}`]: { _schema: 2, _date: '22.08', _celebrationId: 'pos-lahishyn',
      vesper1Ant1: p('Сінтэтычны адкладзены антыфон') },
    [`liturgicalProperTexts/${bobolaProper}`]: { _schema: 2, _date: '16.05', _celebrationId: 'pos-bobola',
      _place: 'vitebsk', vesper1Ant1: p('Сінтэтычны віцебскі антыфон') },
    'readings/pos-r-no-week': { _date: '08.12', _obsolete: false, _periodType: 'advent', _dayOfWeek: 3,
      title: 'Чытанне без поля тыдня', gospel },
    'readings/pos-r-null-section': { ...period, title: 'Раздзелы з null',
      reading1: { kind: 'reading', ...NULL_SECTION, text: p('Чытанне без загалоўка і спасылкі') },
      psalm: { kind: 'psalm', bible: 'Пс 1', chorus: p('Рэфрэн'), verses: [p('Страфа псальма')] },
      alleluia: { kind: 'acclamation', ...NULL_SECTION, verse: p('Верш перад Евангеллем') }, gospel },
    'readings/pos-r-null-in-set': { _date: '10.12', title: 'Набор з null', massReadings: { schema: 1, flatSet: 'day', sets: [
      { id: 'day', label: 'Дзень', sections: [{ kind: 'reading', ...NULL_SECTION, text: p('Чытанне ў наборы'),
        alternatives: [{ kind: 'reading', ...NULL_SECTION, text: p('Альтэрнатыва ў наборы') }] }, gospel] }] } },
    [`readings/${lahishyn}`]: { _date: '22.08', _dayId: lahishyn, gospel },
    'readings/pos-r-22-08': { _date: '22.08', gospel },
    'readings/pos-r-bobola': { _date: '16.05', _dayIds: [bobolaShared, bobolaMissing], gospel },
    'liturgicalCalendarMeta/current': { revision: 1, schemaVersion: 1, notesRevision: 1, properTextsRevision: 1, templatesRevision: 1 },
    'liturgicalCelebrations/immaculate-conception': { scope: 'universal', title: 'Беззаганнае Зачацце', rank: 'solemnitas',
      firstVespers: true, dateRule: { type: 'fixed', day: 8, month: 12 }, daysRef: { source: 'fixed', _date: '08.12', dayIds: ['pos-08-12'] } },
    'liturgicalCelebrations/joseph': { scope: 'universal', title: 'Св. Юзаф', rank: 'solemnitas', firstVespers: true,
      dateRule: { type: 'fixed', day: 19, month: 3 }, daysRef: { source: 'none' } },
    'liturgicalCelebrations/pos-optional-memorial': { scope: 'universal', title: 'Сінтэтычны ўспамін', rank: 'memoria-ad-libitum',
      dateRule: { type: 'fixed', day: 11, month: 12 }, validFrom: '2026-01-01', validUntil: '2028-12-31',
      contentStatus: { proper: 'missing' } },
    'liturgicalCelebrations/pos-lahishyn': { scope: 'belarus', title: 'Сінтэтычны Лагішын', rank: 'memoria',
      dateRule: { type: 'fixed', day: 22, month: 8 } },
    'liturgicalCelebrations/pos-bobola': { scope: 'belarus', title: 'Сінтэтычны Баболя', rank: 'memoria',
      dateRule: { type: 'fixed', day: 16, month: 5 } },
    'liturgicalCelebrations/pos-disabled': { scope: 'belarus', title: 'Выключанае свята', rank: 'memoria', enabled: false,
      dateRule: { type: 'fixed', day: 9, month: 12 } },
    'liturgicalDioceseOverrides/pos-enabled': { dioceseId: 'pinsk', celebrationId: 'joseph', action: 'modify', rank: 'solemnitas' },
    ...Object.fromEntries(DIOCESES.flatMap((diocese) => [
      [`liturgicalDioceseOverrides/pos-${diocese}-disabled`, { dioceseId: diocese, celebrationId: 'immaculate-conception',
        action: 'suppress', enabled: false }],
      [`liturgicalYearOverrides/pos-${diocese}-disabled`, { year: 2026, scope: 'diocese', dioceseId: diocese,
        targetCelebrationId: 'immaculate-conception', action: 'suppress', source: 'manual', status: 'confirmed', enabled: false }],
    ])),
    'liturgicalYearOverrides/pos-needs-review': { year: 2028, scope: 'universal', targetCelebrationId: 'joseph', action: 'move',
      source: 'auto-transfer', status: 'needs-review', originalDate: '2028-03-19', computedDate: '2028-03-20',
      effectiveDate: '2028-03-20', transferRule: 'sunday-of-lent' },
    'liturgicalTemplates/pos-common': { _kind: 'common', title: 'Агульныя тэксты', laudesHymn: p('Агульны гімн') },
    'invitatoriums/pos-invitatorium': { invitatoriumPs1: p('Пс 95') },
    'completoriums/advent-d4': { _periodType: 'advent', _dayOfWeek: 4, compHymn: p('Камплета advent-d4: Гімн'), compPs1: p('Камплета advent-d4: Псальм 1') },
    'liturgicalOrdoNotes/pos-note': { text: 'Сінтэтычная нататка.', scope: { level: 'universal' },
      selector: { type: 'celebration', celebrationId: 'immaculate-conception', role: 'celebrated' } },
    'prayerCategories/pos-category': { name: 'Катэгорыя', order: 1 },
    'prayers/pos-prayer': { title: 'Малітва', text: 'Тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1, categoryId: 'pos-category' },
  };
}

export const POSITIVE_ABSENT = Object.freeze([
  ...Object.entries(rows()).filter(([, row]) => row.enabled === false).map(([path]) => path),
  `liturgicalProperTexts/${lahishyn}`, `readings/${lahishyn}`,
].sort());
export const POSITIVE_RETIRED = Object.freeze(Object.entries(rows()).filter(([, row]) => row._obsolete === true).map(([path]) => path).sort());

// Every selector a retired record would have had if it were current, plus the week variants.
export const POSITIVE_QUERIES = Object.freeze([
  ['days', 'date', '08.12'], ['days', 'date', '09.12'], ['days', 'feast', 'feast-holyfamily'], ['days', 'feast', 'holyfamily'],
  ['days', 'period', 'advent', 2, 4], ['days', 'period', 'advent', '2', '4'], ['days', 'period', 'advent', '2', 4],
  ['liturgicalProperTexts', 'date', '08.12'],
  ['readings', 'date', '08.12'], ['readings', 'date', '10.12'], ['readings', 'period', 'advent', 2, 4],
  ['readings', 'period', 'advent', 2, 3], ['readings', 'period', 'advent', 0, 3], ['readings', 'period', 'advent', null, 3],
  ['liturgicalProperTexts', 'date', '22.08'], ['readings', 'date', '22.08'], ['readings', 'dayId', lahishyn],
  ['readings', 'dayId', bobolaShared], ['readings', 'dayId', bobolaMissing], ['readings', 'dayId', bobolaProper],
]);

export function positiveInput() {
  const inventory = Object.fromEntries(COLLECTIONS.map((name) => [name, 0]));
  const documents = Object.fromEntries(Object.entries(rows()).map(([path, data]) => {
    const [collection, id] = path.split('/');
    inventory[collection]++;
    return [path, { revision: 1, data: { id, ...data } }];
  }));
  const exclusions = Object.fromEntries(PRAYER_EXPORT_GUARDS.map((name) => [name, []]));
  return {
    documents,
    snapshot: { profile: FIXTURE_PROFILE, schemaVersion: 1, provenance: 'c3-synthetic', readTime: READ_TIME, revision: 1, inventory,
      guards: { version: 'v1-fixture-guards', accessRevision: 1, tagRevision: 1, exclusions } },
    release: { releaseSeq: 1, parent: null, publishedAt: '2026-12-09T00:00:01.000Z', catalogTagRevision: 1 },
  };
}

export function buildPositive() {
  const base = 'positive-v1/';
  const input = positiveInput();
  const bundle = coverageBuilder('A').buildArtifacts(input);
  const verified = verifyBundle(bundle, 'A', null);
  const { manifest, pointer } = verified;
  const { entries } = JSON.parse(bundle.objects[objectPath(manifest.lookup.sha256)]);
  const answers = new Map(entries.map(([selector, ids]) => [canonical(selector), ids]));
  const records = Object.fromEntries(Object.entries(verified.records).map(([name, items]) =>
    [name, Object.fromEntries([...items.keys()].sort().map((id) => [id, items.get(id)]))]));
  return [
    [`${base}hosting/${CDN}releases/1-${pointer.manifest.sha256}.json`, bundle.manifest],
    ...Object.entries(bundle.objects).map(([path, text]) => [`${base}hosting/${CDN}${path}`, text]),
    [`${base}states/1/${CDN}current.json`, bundle.pointer],
    [`${base}states/1/${V1_HOSTING_ALIAS}`, bundle.alias],
    [`${base}expected/1.json`, canonical({
      status: 'SYNTHETIC', partitionProfile: 'A', releaseSeq: 1, parent: null, restoresReleaseSeq: null,
      contentVersion: manifest.contentVersion, pointer: { sha256: sha256(verified.pointerBytes), bytes: verified.pointerBytes.length },
      manifest: pointer.manifest, alias: { path: V1_HOSTING_ALIAS, sha256: sha256(verified.aliasBytes), bytes: verified.aliasBytes.length },
      lookup: manifest.lookup, lookupEntries: entries, collections: manifest.collections,
      forms: POSITIVE_FORMS, retired: POSITIVE_RETIRED, absent: POSITIVE_ABSENT,
      lookupQueries: POSITIVE_QUERIES.map((selector) => ({ selector, ids: answers.get(canonical(selector)) ?? [] })),
    }) + '\n'],
    [`${base}expected/1.records.json`, canonical(records) + '\n'],
    [`${base}source-synthetic-input/1.json`, canonical(input) + '\n'],
  ];
}
