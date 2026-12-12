import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { COLLECTIONS, FIXTURE_PROFILE } from './format.mjs';

const READ_TIME = '2026-12-09T00:00:00.000Z';
const ANT1 = '<p>Сінтэтычны антыфон. Першая версія.</p>';
const ANT2 = '<p>Сінтэтычны антыфон. Другая версія.</p>';
export const CANARY = 'c3-synthetic-restricted-canary';

export function fixtureInput(releaseSeq = 1, parent = null, restoresReleaseSeq) {
  const updated = releaseSeq === 2;
  const rows = {
    'days/fixture-day': {
      _date: '09.12', laudesAnt1: updated ? ANT2 : ANT1, laudesPs1: '<p>Сінтэтычны псальм для праверкі дамовы.</p>',
    },
    'days/fixture-numeric': { _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 3, laudesAnt1: '<p>Antiphon</p>' },
    'days/fixture-string': { _periodType: 'advent', _periodWeekNumber: '2', _dayOfWeek: '4', laudesAnt1: '<p>Older selector</p>' },
    'days/fixture-feast': { _feast: 'feast-fixture', vesper1Hymn: '<p>First Vespers hymn</p>' },
    'days/office-for-dead': { laudesAnt1: '<p>Office for the Dead</p>' },
    'readings/fixture-readings': {
      _date: '09.12', _dayId: 'fixture-day', _dayIds: ['fixture-day', 'fixture-numeric'],
      _periodType: 'advent', _periodWeekNumber: null, _dayOfWeek: 3, _feast: 'feast-fixture',
      massReadings: { schema: 1, flatSet: 'day', sets: [{
        id: 'day', label: 'Day Mass', context: 'day', sections: [
          { kind: 'reading', cycle: 'A', bible: 'J 1:1', text: '<p>First reading</p>', alternatives: [{ text: '<p>Short form</p>' }] },
          { kind: 'reading', cycle: 'B', bible: 'J 1:2', text: '<p>Second reading</p>' },
          { kind: 'reading', cycle: 'C', bible: 'J 1:3', text: '<p>Third reading</p>' },
        ],
      }] },
    },
    'readings/fixture-vigil': {
      _feast: 'fixture', _variant: 'vigil', _massReadingsRef: { doc: 'fixture-readings', set: 'day', cycle: 'B' },
    },
    'liturgicalTemplates/fixture-common': {
      _kind: 'common', title: 'Common', laudesHymn: '<p>Hymn</p>',
      _mainSection: { laudesPr: '<p>Opening prayer</p>' },
      _seasonalVariants: { advent: { laudesAnt1: { rule: { source: 'current-day' } }, laudesAnt2: null } },
    },
    'liturgicalProperTexts/fixture-proper': {
      _schema: 2, _date: '09.12', _celebrationId: 'fixture-celebration', _templates: ['fixture-common'],
      _defaultTemplate: 'fixture-common', vesper1Ant1: '<p>Proper for First Vespers</p>',
    },
    'invitatoriums/fixture-invitatorium': { invitatoriumPs1: '<p>Invitatory</p>' },
    'completoriums/fixture-compline': { _periodType: 'advent', compPs1: '<p>Compline</p>' },
    'liturgicalCalendarMeta/current': { notesRevision: 0, revision: 1, schemaVersion: 1 },
    'liturgicalCelebrations/fixture-celebration': {
      scope: 'belarus', title: 'Fixture celebration', rank: 'festum', firstVespers: true,
      dateRule: { type: 'fixed', day: 9, month: 12 }, daysRef: { source: 'fixed', _date: '09.12', dayIds: ['fixture-proper'] },
      templates: ['fixture-common'], defaultTemplate: 'fixture-common',
    },
    'liturgicalDioceseOverrides/fixture-diocese': {
      dioceseId: 'pinsk', celebrationId: 'fixture-celebration', action: 'modify', rank: 'solemnitas',
      dateRule: { type: 'fixed', day: 10, month: 12 },
    },
    'liturgicalYearOverrides/fixture-transfer': {
      year: 2026, scope: 'diocese', dioceseId: 'pinsk', action: 'move', targetCelebrationId: 'fixture-celebration',
      originalDate: '2026-12-10', effectiveDate: '2026-12-11', status: 'confirmed', source: 'manual',
    },
    'liturgicalOrdoNotes/fixture-note': {
      title: 'Fixture note', text: 'Read the *rubric*.', scope: { level: 'diocese', dioceseId: 'pinsk' },
      selector: { type: 'all', selectors: [
        { type: 'celebration', celebrationId: 'fixture-celebration' }, { type: 'exact-date', date: '2026-12-11' },
      ] },
    },
    'prayers/fixture-prayer': {
      title: 'Public prayer', titleVersions: { be: 'Малітва' }, text: '**Сінтэтычная** малітва',
      textVersions: { be: 'Сінтэтычная *малітва*' }, textFormat: 'mybrev-markdown', textFormatVersion: 1,
      categoryId: 'fixture-category', tags: ['Дзень'],
      prayerTagRefs: [{ id: 'day-tag', name: 'Дзень', visibleInFilters: true, aliases: [] }],
      createdAt: { __firestoreType: 'timestamp', seconds: 1_800_000_000, nanoseconds: 123_456_789 },
    },
    'prayerCategories/fixture-category': {
      name: 'Public category', prayerIds: ['fixture-prayer', 'fixture-canonical'],
      comment: { title: 'Comment', content: 'Public *comment*.' },
    },
    'prayerCategories/fixture-protected': { name: CANARY, tags: ['restricted-tag'] },
    'prayerCategories/fixture-protected-child': { name: CANARY, parentId: 'fixture-protected' },
    'prayers/fixture-canonical': { title: CANARY, text: CANARY },
    'prayers/fixture-legacy': { title: CANARY, text: CANARY },
    'prayers/fixture-closed-child': { title: CANARY, text: CANARY, categoryId: 'fixture-protected-child' },
    'prayers/fixture-closed-tag': { title: CANARY, text: CANARY, tags: ['restricted-tag'] },
    'prayers/fixture-draft': { title: CANARY, text: CANARY, status: 'draft' },
  };
  const inventory = Object.fromEntries(COLLECTIONS.map((name) => [name, 0]));
  const documents = Object.fromEntries(Object.entries(rows).map(([path, data]) => {
    const [collection, id] = path.split('/');
    inventory[collection]++;
    return [path, { revision: path === 'days/fixture-day' && updated ? 2 : 1, data: { id, ...data } }];
  }));
  const exclusions = Object.fromEntries(PRAYER_EXPORT_GUARDS.map((name) => [name, []]));
  exclusions.protectedCategories.push({ id: 'fixture-protected' });
  exclusions.protectedPrayers.push({ id: 'fixture-canonical' });
  exclusions.priestProtectedPrayers.push({ id: 'fixture-legacy' });
  return {
    documents,
    snapshot: {
      profile: FIXTURE_PROFILE, schemaVersion: 1, provenance: 'c3-synthetic', readTime: READ_TIME, revision: updated ? 2 : 1,
      inventory, guards: { version: 'v1-fixture-guards', accessRevision: 1, tagRevision: 1, exclusions },
    },
    release: {
      releaseSeq, parent, publishedAt: new Date(Date.parse(READ_TIME) + releaseSeq * 1000).toISOString(),
      catalogTagRevision: 1, ...(restoresReleaseSeq !== undefined && { restoresReleaseSeq }),
    },
  };
}
