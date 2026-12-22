import { digest } from '../content/publisher/canonical.mjs';

// The Admin SDK may return integers as BigInt; the browser stored plain JSON.
export const plainValue = (value) => JSON.parse(JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? Number(item) : item)));

/** Digest of exactly the changes somebody with the publishing right confirmed. */
export const changesSha = (changes) => digest(plainValue(changes));
export const mayPublish = (record) => record?.editorial?.publishContent === true;
