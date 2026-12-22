/** Reader-facing names of stored fields, for reviews and editors. */
import { COMPLETORIUM_EDITOR_FIELDS, DAY_EDITOR_SECTIONS, INVITATORIUM_EDITOR_FIELDS } from '../../constants/liturgicalEditor.js';

const COMMON = {
  title: 'Назва', name: 'Назва', text: 'Тэкст', source: 'Крыніца', sourceBook: 'Выданне', tags: 'Тэгі', verified: 'Праверана',
  categoryIds: 'Катэгорыі', categoryId: 'Катэгорыя', prayerIds: 'Малітвы катэгорыі', parentId: 'Бацькоўская катэгорыя', order: 'Парадак',
  comment: 'Каментар', iconKey: 'Значок', textVersions: 'Моўныя версіі', titleVersions: 'Назвы на іншых мовах',
  massReadings: 'Наборы чытанняў', reading1: 'Першае чытанне', reading2: 'Другое чытанне', psalm: 'Псальм', alleluia: 'Спеў перад Евангеллем',
  gospel: 'Евангелле', sequence: 'Секвенцыя', year: 'Цыкл', _variant: 'Варыянт',
  _date: 'Дата', _feastName: 'Назва дня', _rank: 'Ступень', _place: 'Дыяцэзія', _templates: 'Агульныя тэксты', _defaultTemplate: 'Асноўны агульны тэкст',
  _periodType: 'Перыяд', _periodWeekNumber: 'Тыдзень', _dayOfWeek: 'Дзень тыдня', _dayName: 'Назва дня', _feast: 'Рухомае свята', _fieldRules: 'Правілы тэкстаў',
  _seasonalVariants: 'Сезонныя варыянты', feastComment: 'Каментар да дня', invitatoriumAnt: 'Заклік: антыфона', officeOfReadingsTeDeum: 'Te Deum',
  visibleInFilters: 'Бачны ў фільтрах',
};
const OFFICE = Object.fromEntries([
  ...DAY_EDITOR_SECTIONS.flatMap((section) => section.fields.map((field) => [field.key, `${section.title}: ${field.title}`])),
  ...INVITATORIUM_EDITOR_FIELDS.map((field) => [field.key, field.title]),
  ...COMPLETORIUM_EDITOR_FIELDS.map((field) => [field.key, `Камплета: ${field.title}`]),
]);
const HIDDEN = new Set(['id', '_id', '_schema', '_kind', '_celebrationId', '_legacyIds', '_contentStatus', 'textFormat', 'textFormatVersion', 'sourceManual',
  '_currentVersion', '_templatesInferred', '_templatesConfirmed', '_scaffold', 'type', 'legacyName', 'targetId', 'targetLegacyName', '_id', 'sectionsFound']);

export const fieldLabel = (field) => COMMON[field] || OFFICE[field] || field;
export const isServiceField = (field) => HIDDEN.has(field);

/** Text of any stored value for a side-by-side review. No markup reaches the page. */
export function plainValue(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return value ? 'Так' : 'Не';
  if (typeof value !== 'object') {
    return String(value).replace(/<\/(?:p|div|li|h\d)>|<br\s*\/?>/giu, '\n').replace(/<[^>]*>/gu, '').replace(/&nbsp;/gu, ' ')
      .replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/\n{3,}/gu, '\n\n').trim();
  }
  if (Array.isArray(value)) return value.map(plainValue).filter(Boolean).join('\n');
  return Object.entries(value).filter(([key]) => !['id', 'kind', 'role', 'schema', 'flatSet'].includes(key)).map(([, item]) => plainValue(item)).filter(Boolean).join('\n');
}
