/**
 * Editorial helpers of Metadata V2: safe normalization, classification and
 * the privacy filter. Normalization never changes words of a prescription:
 * only spacing, hyphenation, look-alike letters, quotes and the abbreviations
 * a source defines itself.
 */
import { clean, fold } from '../lib/text.mjs';
import { exclusionCategory } from '../lib/exclusions.mjs';

const LOOKALIKE = { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у', i: 'і', A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х', I: 'І' };

/** Abbreviations the source itself defines (Grodno p. 9, Pinsk p. 4). */
const SOURCE_ABBREVIATIONS = {
  grodno: [
    ['ЗУІЖ', 'забароненыя ўсе жалобныя Імшы, таксама пахавальныя'],
    ['ЗІЖ', 'забароненыя ўсе жалобныя Імшы, акрамя пахавальных'],
  ],
  pinsk: [
    ['ЗУІП', 'забароненыя ўсе іншыя Імшы, таксама і пахавальныя'],
    ['ЗЖІ', 'забароненыя жалобныя Імшы'],
  ],
};

const ABBREVIATION_LEFT = /(?:^|[\s(])(?:усп|урач|нядз|Аф|прэф|кол|наб|Наб|ул|агул|тыт|касц|пар|звыч|буд|чыт|ЭМ|ЭМРП|ЛГ|РІ|Аг|Gl|Cr|устд|таямн|паядн|Нешп|Кампл)(?:\.|(?=[\s,;:)]|$))/u;

export function normalizeText(original, diocese) {
  const edits = [];
  let value = clean(original);
  const apply = (name, next) => { if (next !== value) { edits.push(name); value = next; } };
  apply('look-alike-letters', value.replace(/\p{L}+/gu, (word) => (/[а-яўіё]/iu.test(word) && /[aceopxyiABCEHKMOPTXI]/.test(word) && !/^[IVX]+$/.test(word)
    ? word.replace(/[aceopxyiABCEHKMOPTXI]/g, (ch) => LOOKALIKE[ch]) : word)));
  apply('line-break-hyphen', value.replace(/(\p{Ll}{2,})- (?=\p{Ll}{2,})/gu, '$1'));
  apply('spacing', value.replace(/\s+([,.;:!?»)])/g, '$1').replace(/([«(])\s+/g, '$1').replace(/([,;:])(?=\p{L})/gu, '$1 '));
  apply('quotes', value.replace(/“([^“”]*)”/g, '«$1»').replace(/"([^"]*)"/g, '«$1»'));
  apply('source-label', value.replace(/^Іншае:\s*/u, ''));
  apply('list-marker', value.replace(/^(?:[-–—•]\s*|\d{1,2}\.\s+(?=\p{Lu})|h\s+)/u, ''));
  (SOURCE_ABBREVIATIONS[diocese] || []).forEach(([short, long]) => {
    apply(`abbreviation:${short}`, value.replace(new RegExp(`(?<![\\p{L}])${short}(?![\\p{L}])`, 'gu'), long));
  });
  apply('capital', value.replace(/^\p{Ll}/u, (ch) => ch.toLocaleUpperCase('be')));
  apply('final-stop', /[\p{L}\d»)]$/u.test(value) ? `${value}.` : value);
  return { text: value, edits };
}

/** Reasons a text cannot be approved without an editor. */
export function textFlags(text, original) {
  const flags = [];
  if (ABBREVIATION_LEFT.test(text)) flags.push('abbreviation');
  if (/^\p{Ll}/u.test(clean(original))) flags.push('starts-mid-sentence');
  if (!/[.!?»)]$/.test(clean(original)) && clean(original).length > 60) flags.push('possibly-truncated');
  if (/\(\s*$|^[^(]*\)/.test(text) && !/^[а-я]\)/u.test(text)) flags.push('unbalanced-brackets');
  if (/(?:^|[\s(])сс?\.\s?\d/u.test(text)) flags.push('page-reference');
  if (text.length < 25) flags.push('very-short');
  if (text.length > 700) flags.push('very-long');
  if (text === text.toLocaleUpperCase('be') && /\p{Lu}{4}/u.test(text)) flags.push('all-caps');
  return flags;
}

const CLERGY_NAME = /(?:^|[\s(,:])(?:кс\.|ксяндз\S*|а\.|о\.|бр\.)\s*(?:(?:кан|прэл|інф|др|д-р|праф|маг)\.?\s*)*\p{Lu}\p{Ll}+/u;
const BISHOP_NAME = /(?:біскуп|арцыбіскуп|кардынал)\p{Ll}*\s+\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}{3,}(?:ча|віч|скага|ская|эўскага|іча|ка)(?!\p{L})/iu;

/** Category of content that must never be published, or null. */
export function privacyCategory(text) {
  const value = clean(text);
  const known = exclusionCategory(value);
  if (known) return known;
  if (/тэл\.|\+375|@|\d{2}-\d{2}-\d{2}|рахунак|BY\d{2}[A-Z]{4}/u.test(value)) return 'contacts';
  if (/(?:збор|складк)\p{Ll}*\s+(?:ахвяраванн|на\s)|ахвяраванн\p{Ll}*\s+на\s/iu.test(value)) return 'collection';
  if (/імянін|гадавін\p{Ll}*\s+(?:пасвячэння святар|прэзбітэрск)/iu.test(value)) return 'clergy-personal';
  // Prayer for a beatification cause names a Servant of God: a liturgical note.
  if (CLERGY_NAME.test(value) || (BISHOP_NAME.test(value) && !/Слуг\p{Ll}\s+Божа/u.test(value))) return 'person-name';
  if (/прызначэнн\p{Ll}*[^.]{0,90}(?:біскуп|ардынары|пробашч)/iu.test(value)) return 'appointment-anniversary';
  if (/[Гг]адавін\p{Ll}*[^.]{0,40}[Бб]іскуп\p{Ll}*\s+\p{Lu}/u.test(value) && !/Слуг\p{Ll}\s+Божа/u.test(value)) return 'appointment-anniversary';
  if (/тыт\.\s*(?:касц|пар)|тытул\p{Ll}*\s+(?:касцёла|парафіі)\s*(?:\([^)]*\))?\s*:/iu.test(value)) return 'parish-title-list';
  return null;
}

const SUBCATEGORIES = [
  ['first-thursday', /(?:і|1|першы) чацвер месяца/], ['first-friday', /(?:і|1|першая) пятніц\S* месяца/], ['first-saturday', /(?:і|1|першая) субот\S* месяца/],
  ['quarterly-days', /квартальн/], ['novena', /навенн|навен/], ['indulgence', /адпуст/], ['adoration-sunday', /адарацыйн|нядзел\S* адарацы/],
  ['monthly-devotion', /маев|червеньск|кастрычніцк|ружанц/], ['fast-abstinence', /(?:^| )пост(?:у|ам)? |устрыман|пакаянн/],
  ['holy-day-of-obligation', /абавяз\S* (?:удзелу|удзельнічаць|быць)|абавязк\S* (?:св\. )?імш|прадпісан\S* свят/],
  ['mass-restriction', /забарон|зжі|зуіп|зуіж|зіж/], ['prayer-day', /(?:дзень|тыдзень|актава) малітв|малітоун\S* дзень/],
];

export function subcategoryOf(text) {
  const value = fold(text);
  return SUBCATEGORIES.find(([, pattern]) => pattern.test(value))?.[0] || null;
}

/** Obligation / prohibition / permission / recommendation / custom / information. */
export function characterOf(text, category) {
  const value = fold(text);
  const hits = [
    ['prohibition', /забарон|нельга|не дазваляецца|не можна|зжі|зуіп|зуіж|зіж/],
    ['obligation', /павін|(?:^| )трэба|абавяз|належыць|неабходна/],
    ['permission', /(?:^| )можна|дазваляецца|(?:^| )можа(?:^| |ц)|можна/],
    ['recommendation', /пажадана|рэкамендуецца|заахвоч|заахвоціць|(?:^| )добра |(?:^| )варта|раіцца|хвальн/],
  ].filter(([, pattern]) => pattern.test(value)).map(([name]) => name);
  if (hits.length > 1) return { character: 'mixed', parts: hits };
  if (hits.length === 1) return { character: hits[0] };
  if (['devotion', 'blessing', 'procession', 'special-prayer-day'].includes(category)) return { character: 'custom' };
  return { character: 'information' };
}
