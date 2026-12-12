/**
 * Liturgical surfaces on Content Release V1: the pinned reader plus the calendar
 * of the SAME generation in the Ordo engine. No Firestore import here.
 */
import {
  getBundledCalendarDefinitions, getCalendarDefinitions, replaceCalendarDefinitions, withCalendarDefinitions,
} from '../ordo/definitions.js';
import { definitionsFromCache } from '../ordoCalendarCache.js';
import { getContentReleaseClient, openContentRelease } from './index.js';
import { releaseCalendar, releaseReader } from './reader.mjs';

let applied = null;

const definitionsOf = async (reader) => definitionsFromCache({
  ...await releaseCalendar(reader), bundled: getBundledCalendarDefinitions(),
});

/** Run synchronous engine work with the calendar of a generation that is not active yet. */
export async function withReleaseCalendar(reader, run) {
  return withCalendarDefinitions(await definitionsOf(reader), run);
}

let readerMemo = null;
/**
 * Pin one generation for a liturgical read. The engine already uses its
 * calendar when this resolves, so the caller must resolve its date without
 * another `await` in between.
 */
export async function openLiturgicalRelease() {
  const generation = await openContentRelease();
  if (readerMemo?.generation !== generation) readerMemo = { generation, reader: releaseReader(generation) };
  const { reader } = readerMemo;
  // The second condition restores the release after an editor page applied its own rows.
  if (applied?.manifestSha !== reader.manifestSha || applied.definitions !== getCalendarDefinitions()) {
    const next = await definitionsOf(reader);
    replaceCalendarDefinitions(next);
    applied = { manifestSha: reader.manifestSha, definitions: getCalendarDefinitions() };
  }
  return reader;
}

/** Startup: the calendar of an installed release. Nothing is installed or fetched for it. */
export async function restoreReleaseCalendar() {
  if (await getContentReleaseClient().active()) await openLiturgicalRelease();
}

/** The reader of one operation, kept on its read session. */
export async function pinnedRelease(session) {
  if (session?.release) return session.release;
  const release = await openLiturgicalRelease();
  if (session) session.release = release;
  return release;
}
