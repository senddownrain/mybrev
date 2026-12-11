#!/usr/bin/env node
/**
 * Seasonal variants of the Commons — offline parser / auditor.
 *
 *   node scripts/liturgy/common-seasons.mjs --dry-run          # analyse, print the plan, write nothing (combine with --report to write the audit)
 *   node scripts/liturgy/common-seasons.mjs --check            # exit 1 if patchs/feasts/common-texts is not what the parser generates
 *   node scripts/liturgy/common-seasons.mjs --write            # update `_seasonalVariants` in patchs/feasts/common-texts + provenance
 *   node scripts/liturgy/common-seasons.mjs --report           # write reports/liturgy/common-seasons-audit.{json,md}
 *   --sources <dir>  --common <dir>   override the defaults
 *
 * Reads only local files (the three UTF-8 volumes and the canonical Commons).
 * Idempotent: the output is a pure function of the volumes and of the flat
 * base fields; `_seasonalVariants` already stored never influences the result.
 * After --write regenerate the templates: `npm run generate:fixed-feasts`.
 */
import fs from 'node:fs';
import { repairCommonDocument, sourceResponseEvidence, sha256 } from './lib/common-text-audit.mjs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { analyzeCorpus, antiphonWords, loadCorpus, SEASONS } from './common-seasons/lib/analyze.mjs';
import { applyApprovedAntiphon } from './common-seasons/lib/approved-antiphons.mjs';
import { MAIN_SECTION_FIELD, SATURDAY_COMMONS, mainSectionsOf } from './common-seasons/lib/saturday.mjs';
import { buildAudit, renderBaseCorrectionsMarkdown, renderMarkdown } from './common-seasons/lib/report.mjs';
import { OFFICE_CONTENT_FIELDS } from '../../src/constants/officeFields.js';
import { removeMatchingPsalmAntiphons } from '../../src/utils/liturgicalSourceHtml.js';
import { SEASONAL_VARIANTS_FIELD, validateSeasonalVariants } from '../../src/utils/ordo/commonSeasons.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? path.resolve(args[i + 1]) : fallback; };
export const KNOWN_FLAGS = Object.freeze(['dry-run', 'check', 'write', 'report']);
export const KNOWN_OPTIONS = Object.freeze(['sources', 'common']);

/** Unknown switches are an error (a mistyped or retired switch must never be silently ignored). */
export function unknownArguments(argv) {
  const unknown = [];
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const name = item.slice(2);
    if (KNOWN_OPTIONS.includes(name)) { i += 1; continue; }
    if (!KNOWN_FLAGS.includes(name)) unknown.push(item);
  }
  return unknown;
}

export const PATHS = {
  sources: option('sources', path.join(ROOT, 'patchs', 'sources', 'common-seasons')),
  common: option('common', path.join(ROOT, 'patchs', 'feasts', 'common-texts')),
  provenance: path.join(ROOT, 'patchs', 'sources', 'common-seasons', 'provenance.json'),
  reports: path.join(ROOT, 'reports', 'liturgy'),
};

const stable = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * The output is a pure function of the three volumes and of the flat base fields. There is NO switch that
 * lets an unverified fix in: every text that is generated is either printed by a volume or produced by a rule
 * the editor has accepted (see docs/common-seasons-decisions.md); everything else is reported, never written.
 */
export function generate() {
  const corpus = loadCorpus({ sourcesDir: PATHS.sources, commonDir: PATHS.common });
  // The stored `_seasonalVariants` never feeds the analysis (idempotency).
  corpus.base.forEach((doc) => { delete doc[SEASONAL_VARIANTS_FIELD]; delete doc[MAIN_SECTION_FIELD]; });
  const analysis = analyzeCorpus(corpus);
  const documents = new Map();
  const provenance = {};
  analysis.variants.forEach((perSeason, commonId) => {
    const ordered = {};
    SEASONS.forEach((season) => {
      const fields = perSeason[season];
      if (!fields || !Object.keys(fields).length) return;
      ordered[season] = {};
      OFFICE_CONTENT_FIELDS.filter((f) => f in fields).forEach((field) => {
        ordered[season][field] = fields[field].value;
        ((provenance[commonId] ||= {})[season] ||= {})[field] = {
          volume: fields[field].volume, lines: fields[field].lines, method: fields[field].method, kind: fields[field].kind,
          ...(fields[field].from ? { from: fields[field].from } : {}), ...(fields[field].inheritedFrom ? { inheritedFrom: fields[field].inheritedFrom } : {}),
          ...(fields[field].rules?.length ? { rules: fields[field].rules } : {}),
          ...(fields[field].partial ? { partial: true } : {}), sha256: fields[field].hash,
        };
      });
    });
    documents.set(commonId, ordered);
  });
  // D-2: the main section of the Marian Common without the Saturday memorial (the stored fields stay whole).
  const mainSections = new Map();
  const mainSectionReport = [];
  SATURDAY_COMMONS.forEach((commonId) => {
    const { fields, report } = mainSectionsOf(corpus, commonId);
    if (Object.keys(fields).length) mainSections.set(commonId, fields);
    mainSectionReport.push(...report);
  });
  // Persist the same source-safe HTML contract in regenerated seasonal and
  // Marian main sections; otherwise the next parser run restores duplicates.
  const responseEvidence = sourceResponseEvidence(ROOT);
  documents.forEach((seasons, commonId) => {
    const normalized = Object.fromEntries(Object.entries(seasons).map(([season, values]) => {
      const repaired = repairCommonDocument({ ...corpus.base.get(commonId), ...values }, responseEvidence);
      const effective = repaired.after;
      for (const field of Object.keys(values).filter((key) => /Ant[123]$/u.test(key))) {
        effective[field] = applyApprovedAntiphon(commonId, field, effective[field]);
      }
      for (const field of Object.keys(values)) {
        const antiphonField = field.replace(/Ps([123])$/u, 'Ant$1');
        if (antiphonField !== field && effective[antiphonField] && !effective[field].includes('data-alternative-title=')) {
          // Printed repetitions may vary in case, punctuation or cadence signs.
          const cleaned = removeMatchingPsalmAntiphons(effective[field], effective[antiphonField], antiphonWords);
          if (cleaned !== effective[field]) effective[field] = cleaned.trimEnd();
        }
        const proof = repaired.candidates.find(c=>c.field===field&&c.type==='editorial-display-expansion');
        if (proof) provenance[commonId][season][field].editorialDisplay = {
          policy: 'scripts/liturgy/sources/editorial-response-scopes-v3.json',
          classification: 'owner-authorized-local-word-display-copy',
          beforeSha256: proof.beforeSha256, afterSha256: proof.afterSha256, independentPrintedFullReply: false,
        };
      }
      return [season, Object.fromEntries(Object.keys(values).map(field => [field, effective[field]]))];
    }));
    documents.set(commonId, normalized);
    for (const [season, values] of Object.entries(normalized)) {
      for (const [field, html] of Object.entries(values)) {
        provenance[commonId][season][field].sha256 = sha256(JSON.stringify(html));
      }
    }
  });
  mainSections.forEach((fields, id) => mainSections.set(id, repairCommonDocument(fields, responseEvidence).after));
  analysis.mainSectionReport = mainSectionReport;
  return { corpus, analysis, documents, provenance, mainSections };
}

function renderCommonFile(commonId, base, variants, mainSection = null) {
  const { [SEASONAL_VARIANTS_FIELD]: ignored, [MAIN_SECTION_FIELD]: ignoredMain, ...rest } = base;
  void ignored; void ignoredMain;
  const out = { ...rest };
  if (mainSection && Object.keys(mainSection).length) out[MAIN_SECTION_FIELD] = mainSection;
  if (Object.keys(variants).length) out[SEASONAL_VARIANTS_FIELD] = variants;
  return stable(out);
}

function main() {
  const unknown = unknownArguments(args);
  if (unknown.length) {
    console.error(`unknown argument(s): ${unknown.join(' ')} (known: ${[...KNOWN_FLAGS, ...KNOWN_OPTIONS].map((n) => `--${n}`).join(', ')}).`);
    if (unknown.includes('--include-unverified')) console.error('`--include-unverified` was removed: unverified fixes are never enabled by a switch; the accepted rules are part of the parser.');
    process.exit(2);
  }
  const { corpus, analysis, documents, provenance, mainSections } = generate();
  const files = [];
  corpus.manifest.sections.forEach((section) => {
    const id = section.file.replace(/\.json$/, '');
    const file = path.join(PATHS.common, section.file);
    const current = fs.readFileSync(file, 'utf8');
    const stored = JSON.parse(current);
    const text = renderCommonFile(id, stored, documents.get(id) || {}, mainSections.get(id));
    const issues = validateSeasonalVariants({ _id: id, [SEASONAL_VARIANTS_FIELD]: documents.get(id) || undefined });
    files.push({ id, file, current, text, issues, changed: current !== text, fields: Object.values(documents.get(id) || {}).reduce((a, f) => a + Object.keys(f).length, 0) });
  });
  const provenanceText = stable(provenance);
  const provenanceCurrent = fs.existsSync(PATHS.provenance) ? fs.readFileSync(PATHS.provenance, 'utf8') : '';
  const invalid = files.flatMap((f) => f.issues);
  const summary = {
    commons: files.length,
    fieldsWithSeasonalVariants: files.reduce((a, f) => a + f.fields, 0),
    filesChanged: files.filter((f) => f.changed).length + (provenanceText !== provenanceCurrent ? 1 : 0),
    validationIssues: invalid.length,
    perCommon: Object.fromEntries(files.map((f) => [f.id, f.fields])),
  };

  if (flag('report')) {
    const baseline = JSON.parse(fs.readFileSync(path.join(PATHS.reports, 'common-seasons-audit-baseline-adf6b14.json'), 'utf8'));
    const audit = buildAudit({
      corpus, analysis, baseline, generatedFrom: Object.fromEntries(Object.values(corpus.volumes).map((v) => [v.id, { file: v.file, sha256: v.sha256 }])),
    });
    fs.mkdirSync(PATHS.reports, { recursive: true });
    fs.writeFileSync(path.join(PATHS.reports, 'common-seasons-audit.json'), stable(audit));
    fs.writeFileSync(path.join(PATHS.reports, 'common-seasons-audit.md'), renderMarkdown(audit));
    fs.writeFileSync(path.join(PATHS.reports, 'common-seasons-base-corrections.md'), renderBaseCorrectionsMarkdown(audit));
    summary.report = path.relative(ROOT, path.join(PATHS.reports, 'common-seasons-audit.json'));
    summary.needsReview = audit.summary.needsReview;
    summary.openQuestionsForTheOwner = audit.disputed.filter((d) => d.status !== 'resolved').length;
  }
  if (flag('write')) {
    files.filter((f) => f.changed).forEach((f) => fs.writeFileSync(f.file, f.text));
    if (provenanceText !== provenanceCurrent) fs.writeFileSync(PATHS.provenance, provenanceText);
  }
  console.log(JSON.stringify(summary, null, 2));
  if (invalid.length) { invalid.forEach((i) => console.error(`${i.path}: ${i.message}`)); process.exitCode = 1; }
  if (flag('check') && summary.filesChanged) {
    console.error(`common-texts is out of date (${summary.filesChanged} file(s)): run \`node scripts/liturgy/common-seasons.mjs --write\``);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
