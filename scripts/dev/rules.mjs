import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const rules = readFileSync('rules-candidates/c6/firestore.candidate.rules', 'utf8')
  .replace(/    function legacyAdmin\(\) \{[^}]+\}\s*/, '    ')
  .replace('(legacyAdmin() || adminRecord())', 'adminRecord()')
  .replace(' (legacy UIDs below stay admin)', '');
assert(!rules.includes('legacyAdmin') && !rules.includes('request.auth.uid in'));
assert(rules.includes('return request.auth != null && adminRecord();'));
mkdirSync('outputs', { recursive: true });
writeFileSync('outputs/dev.rules', rules);
