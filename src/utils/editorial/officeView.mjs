/**
 * One Office as the public reader assembles it on a date over prepared edits, together with what is needed to name
 * the source of every part. The day editor and the review of prepared changes share it, so both show the same text.
 */
import { FIRST_VESPER_FIELDS } from '../../constants/officeFields.js';
import { resolveDayAgainstPeriod } from '../liturgicalDayResolution.js';
import { eveningVespersModel } from '../liturgicalVespers.js';
import { getPeriodDayDocumentId } from '../ordo/periods.js';
import { resolveRuntimeDay } from '../ordo/runtime.js';
import { findOptionByDayId, findResolvedDayById } from '../ordoDayOptions.js';
import { DAY, officeKindOf, PROPER, TEMPLATE, temporalSources } from './officeEditor.mjs';

const localDate = (iso) => new Date(`${iso}T00:00:00`);
const isoOf = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
function dayBefore(iso) {
  const date = localDate(iso);
  date.setDate(date.getDate() - 1);
  return isoOf(date);
}

/**
 * @param {object} p
 * @param {(date: Date, options: object) => Promise<object>} p.fetchContent  `fetchContentByDate` of the reader's store
 * @param {object} p.reader     published corpus with the edits over it (`overlayReader`)
 * @param {object} p.target     `placeOn` / `nextPlace` of the document
 * @param {{collection: string, id: string, row: object}} p.document  the edited document
 * @param {string} [p.variant]  chosen form of the celebration; by default the reader's own first one
 * @param {boolean} [p.firstVespers]  also First Vespers, which are read on the eve
 * @returns {Promise<object>} `{shadowId}` for an old document nobody opens any more, otherwise the view.
 *   An Office the reader does not show on this date is an error with the code `day-missing`.
 */
export async function buildOfficeView({ fetchContent, reader, target, document, variant = '', firstVespers = false }) {
  const { collection, id, row } = document;
  const day = resolveRuntimeDay(target.date, { diocese: target.diocese });
  const options = { release: reader, diocese: target.diocese, periodOnly: target.query.view === 'period', referenceOptionId: target.query.reference || '' };
  const [content, commons, ...days] = await Promise.all([
    fetchContent(localDate(target.date), options), reader.all(TEMPLATE), ...temporalSources(target).map((dayId) => reader.get(DAY, dayId))]);
  const option = (target.dayId && findOptionByDayId(content, target.dayId)) || content.dayOptions.find((item) => item.ordo?.optionId === target.optionId) || (target.dayId ? null : content.dayOptions[0]);
  const variants = target.template ? [] : (option?.templates || []).map((item) => ({ id: item.id, label: item.label }));
  const templateDay = target.template && option?.templates?.find((item) => item.id.endsWith(`--${target.template}`))?.id;
  let dayId = variants.some((item) => item.id === variant) ? variant : templateDay || option?.dayId || target.dayId;
  if (!option && target.dayId) dayId = target.dayId;
  const selected = findResolvedDayById(content, dayId);
  // An old date document stays in the database after the feast got its own Proper. The reader never opens it.
  const shadowId = ['date', 'movable'].includes(officeKindOf(collection, row)) && (await reader.get(PROPER, id) ? id
    : !selected && String(content.dayOptions[0]?.dayId || '').split('--')[0]);
  if (shadowId) return { shadowId, content };
  if (!selected) throw Object.assign(new Error('missing'), { code: 'day-missing' });
  const periodDay = content.itemsDays?.find((item) => item.id === getPeriodDayDocumentId(day.period, day.week, day.dayOfWeek));
  let resolved = periodDay ? resolveDayAgainstPeriod(selected, periodDay) : selected;
  const temporal = days.filter((item) => item && item.id !== id);
  const choice = selected._assembly?.choice || '';
  const chosen = [selected._assembly?.template, choice, ...(row._templates || [])].filter(Boolean);
  const rank = (item) => (chosen.includes(item.id) ? chosen.indexOf(item.id) : 99);
  // Recorded by the reader's own assembly; nothing is assembled a second time.
  const provenance = option?.templates?.find((item) => item.id === dayId)?.provenance || {};
  let previewTarget = { date: target.date, diocese: target.diocese, dayId, query: target.query };
  if (firstVespers) {
    const eve = dayBefore(target.date);
    const eveContent = await fetchContent(localDate(eve), { release: reader, diocese: target.diocese });
    const eveDay = resolveRuntimeDay(eve, { diocese: target.diocese });
    const evePeriod = eveContent.itemsDays?.find((item) => item.id === getPeriodDayDocumentId(eveDay.period, eveDay.week, eveDay.dayOfWeek));
    const eveOption = eveContent.dayOptions[0];
    const eveOffice = eveOption?.day && { ...(evePeriod ? resolveDayAgainstPeriod(eveOption.day, evePeriod) : eveOption.day), _ordo: eveOption.ordo };
    // The same choice as on the public page: the eve decides whether its Vespers are of the next day.
    const first = eveningVespersModel(eveOffice, content, { isoWeekday: localDate(eve).getDay() || 7, requestedDayId: dayId, periodDay: evePeriod }).firstVespers;
    const read = first && (first.sourceDayId === option?.dayId || variants.some((item) => item.id === first.sourceDayId) || first.sourceDayId === dayId);
    previewTarget = read ? { date: eve, diocese: target.diocese, dayId: eveOption.dayId || '', query: { firstVespersDayId: dayId } } : null;
    if (read) {
      const parts = FIRST_VESPER_FIELDS.map((field) => [field, field.replace('vesper1', 'vesper')]);
      resolved = { ...resolved, ...Object.fromEntries(parts.map(([field, shown]) => [field, first.day[shown]])),
        _fieldSources: { ...resolved._fieldSources, ...Object.fromEntries(parts.map(([field, shown]) => [field, first.day._fieldSources?.[shown]])) } };
      if (evePeriod) temporal.push(await reader.get(DAY, evePeriod.id));
    }
  }
  const documents = new Map([...commons.map((item) => [`${TEMPLATE}/${item.id}`, item]), ...temporal.map((item) => [`${DAY}/${item.id}`, item])]);
  const cited = [...new Set(Object.values(resolved._fieldSources || {}).map((item) => item?.document))]
    .filter((key) => key && key !== id && !documents.has(`${DAY}/${key}`) && !documents.has(`${TEMPLATE}/${key}`));
  (await Promise.all(cited.flatMap((key) => [PROPER, DAY].map(async (name) => [`${name}/${key}`, await reader.get(name, key)]))))
    .forEach(([key, item]) => { if (item) documents.set(key, item); });
  return {
    day, option, selected, dayId, resolved, variants, commons, documents, previewTarget,
    context: { provenance, templates: [...commons].sort((a, b) => rank(a) - rank(b)), temporal, documents, hints: resolved._fieldSources },
  };
}
