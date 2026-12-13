| # | Group | Case | Active | Candidate | Δ |
| --- | --- | --- | --- | --- | --- |
| 1 | legacy-read | anon get days/{id} by ID | allow | allow |  |
| 2 | legacy-read | anon list days, no limit (B2: selectors need completeness) | allow | allow |  |
| 3 | legacy-read | anon list days, limit 1 | allow | allow |  |
| 4 | legacy-read | anon list days, limit 10000 (over any page budget) | allow | allow |  |
| 5 | legacy-read | old Flutter documentId whereIn batch ≤30 | allow | allow |  |
| 6 | legacy-read | legacy Web _date selector | allow | allow |  |
| 7 | legacy-read | old Flutter contentManifest/current get | allow | allow |  |
| 8 | legacy-read | old Flutter contentManifest/{collection} get | allow | allow |  |
| 9 | legacy-read | publicPrayerTags marker get | allow | allow |  |
| 10 | legacy-read | old Flutter full prayers list (B3 exception) | allow | allow |  |
| 11 | legacy-read | old Flutter full prayerCategories list (B3 exception) | allow | allow |  |
| 12 | legacy-read | songs outside V1 stay on current path | allow | allow |  |
| 13 | legacy-read | Ordo meta get | allow | allow |  |
| 14 | overlap | anon get nested private doc under public days | deny | deny |  |
| 15 | overlap | anon list nested private collection under days | deny | deny |  |
| 16 | overlap | anon get unknown future collection | deny | deny |  |
| 17 | overlap | anon get priestProtectedPrayers by ID | deny | deny |  |
| 18 | overlap | anon list priestProtectedPrayers | deny | deny |  |
| 19 | overlap | anon get protectedPrayers by ID | deny | deny |  |
| 20 | overlap | signed-in user lists protectedPrayers | deny | deny |  |
| 21 | overlap | anon get contentReleaseControl/writers | deny | deny |  |
| 22 | overlap | admin may get contentReleaseControl/writers | allow | allow |  |
| 23 | overlap | editor cannot write protectedPrayers (trusted writer only) | deny | deny |  |
| 24 | overlap | editor cannot write Access Sets V2 index | deny | deny |  |
| 25 | overlap | editor cannot bypass grant API | deny | deny |  |
| 26 | overlap | editor writes barrier doc through admin catch-all | allow | deny | **changed** |
| 27 | overlap | signed-in user writes barrier doc | deny | deny |  |
| 28 | legacy-protected | active priest grant lists priestProtectedPrayers (kept until D9) | allow | allow |  |
| 29 | legacy-protected | active priest grant lists priestProtectedCategories (kept until D9) | allow | allow |  |
| 30 | legacy-protected | revoked priest grant get priestProtectedPrayers | deny | deny |  |
| 31 | legacy-protected | revoked priest grant list priestProtectedCategories | deny | deny |  |
| 32 | anon-write | anon set days/d1 | deny | deny |  |
| 33 | anon-write | anon set contentManifest/current | deny | deny |  |
| 34 | anon-write | anon set priestProtectedPrayers/x | deny | deny |  |
| 35 | anon-write | anon set protectedPrayers/x | deny | deny |  |
| 36 | anon-write | anon set priestContentControl/state | deny | deny |  |
| 37 | anon-write | anon prayer + version batch | deny | deny |  |
| 38 | anon-write | anonymous-auth set days/d1 | deny | deny |  |
| 39 | anon-write | anonymous-auth set contentManifest/current | deny | deny |  |
| 40 | anon-write | anonymous-auth set priestProtectedPrayers/x | deny | deny |  |
| 41 | anon-write | anonymous-auth set protectedPrayers/x | deny | deny |  |
| 42 | anon-write | anonymous-auth set priestContentControl/state | deny | deny |  |
| 43 | anon-write | anonymous-auth prayer + version batch | deny | deny |  |
| 44 | anon-write | signed-in set days/d1 | deny | deny |  |
| 45 | anon-write | signed-in set contentManifest/current | deny | deny |  |
| 46 | anon-write | signed-in set priestProtectedPrayers/x | deny | deny |  |
| 47 | anon-write | signed-in set protectedPrayers/x | deny | deny |  |
| 48 | anon-write | signed-in set priestContentControl/state | deny | deny |  |
| 49 | anon-write | signed-in prayer + version batch | deny | deny |  |
| 50 | anon-write | explicit non-admin role set days/d1 | deny | deny |  |
| 51 | anon-write | explicit non-admin role set contentManifest/current | deny | deny |  |
| 52 | anon-write | explicit non-admin role set priestProtectedPrayers/x | deny | deny |  |
| 53 | anon-write | explicit non-admin role set protectedPrayers/x | deny | deny |  |
| 54 | anon-write | explicit non-admin role set priestContentControl/state | deny | deny |  |
| 55 | anon-write | explicit non-admin role prayer + version batch | deny | deny |  |
| 56 | direct-writer | editor set days/d1 (DayEditor) | allow | allow |  |
| 57 | direct-writer | editor set readings/r1 (ParsedReadingEditor) | allow | allow |  |
| 58 | direct-writer | editor set contentManifest/days (legacy patch index) | allow | allow |  |
| 59 | direct-writer | editor prayer + version batch (canonicalCatalog legacy path) | allow | allow |  |
| 60 | direct-writer | valid open barrier keeps editor writes | allow | allow |  |
| 61 | barrier | editor set days/d1 while frozen | allow | deny | **changed** |
| 62 | barrier | editor creates new days doc while frozen | allow | deny | **changed** |
| 63 | barrier | editor nested write under days while frozen | allow | deny | **changed** |
| 64 | barrier | editor deletes readings/r1 while frozen | allow | deny | **changed** |
| 65 | barrier | editor set liturgicalTemplates/t1 while frozen | allow | deny | **changed** |
| 66 | barrier | editor set completoriums/c1 while frozen | allow | deny | **changed** |
| 67 | barrier | editor set Ordo meta while frozen | allow | deny | **changed** |
| 68 | barrier | editor set contentManifest/current while frozen | allow | deny | **changed** |
| 69 | barrier | editor prayer + version batch while frozen | allow | deny | **changed** |
| 70 | barrier | editor cannot unfreeze the barrier | allow | deny | **changed** |
| 71 | barrier | songs outside V1 stay editable while frozen | allow | allow |  |
| 72 | barrier | novena drafts unaffected (admin rule) | allow | allow |  |
| 73 | barrier | public reads unaffected while frozen | allow | allow |  |
| 74 | barrier | Admin SDK still writes while frozen — Rules cannot stop it; IAM + revision barrier must | allow | allow |  |
| 75 | barrier | malformed barrier fails closed: non-boolean flag | allow | deny | **changed** |
| 76 | barrier | malformed barrier fails closed: flag only, no schema | allow | deny | **changed** |
| 77 | barrier | malformed barrier fails closed: empty document | allow | deny | **changed** |
| 78 | barrier | malformed barrier fails closed: open flag with an owner | allow | deny | **changed** |
| 79 | barrier | malformed barrier fails closed: unknown schemaVersion | allow | deny | **changed** |
| 80 | barrier | malformed barrier fails closed: unknown field | allow | deny | **changed** |
| 81 | barrier | open barrier revision: zero | allow | allow |  |
| 82 | barrier | open barrier revision: maximum safe integer | allow | allow |  |
| 83 | barrier | open barrier revision: negative integer | allow | deny | **changed** |
| 84 | barrier | open barrier revision: fractional | allow | deny | **changed** |
| 85 | barrier | open barrier revision: above maximum safe integer | allow | deny | **changed** |
| 86 | barrier | open barrier fence: zero | allow | allow |  |
| 87 | barrier | open barrier fence: maximum safe integer | allow | allow |  |
| 88 | barrier | open barrier fence: negative integer | allow | deny | **changed** |
| 89 | barrier | open barrier fence: fractional | allow | deny | **changed** |
| 90 | barrier | open barrier fence: above maximum safe integer | allow | deny | **changed** |
| 91 | barrier | barrier removed: editor writes resume | allow | allow |  |
| 92 | access-v2 | active grant get protectedPrayers in allowed set | allow | allow |  |
| 93 | access-v2 | active grant get protectedPrayers in other set | deny | deny |  |
| 94 | access-v2 | get by ID of a missing protected doc | deny | deny |  |
| 95 | access-v2 | index list limit 25 | allow | allow |  |
| 96 | access-v2 | index list limit 100 (gateway max) | allow | allow |  |
| 97 | access-v2 | index list limit 101 (over limit) | deny | deny |  |
| 98 | access-v2 | index list with no limit | deny | deny |  |
| 99 | access-v2 | index list of a set outside the profile | deny | deny |  |
| 100 | access-v2 | revoked grant get protectedPrayers | deny | deny |  |
| 101 | access-v2 | revoked grant list index | deny | deny |  |
| 102 | access-v2 | revoked profile get protectedPrayers | deny | deny |  |
| 103 | access-v2 | active grant whose code was later disabled keeps access (contract) | allow | allow |  |
| 104 | access-v2 | disabled profile closes reads of its existing grants | deny | deny |  |
| 105 | access-v2 | disabled profile closes its index list | deny | deny |  |
| 106 | access-v2 | anonymous-auth without grant get protectedPrayers | deny | deny |  |
| 107 | access-v2 | legacy priest grant reads priest set | allow | allow |  |
| 108 | access-v2 | revoked legacy priest grant reads priest set | deny | deny |  |
| 109 | access-v2 | admin lists protectedPrayers | allow | allow |  |
| 110 | access-v2 | priestProtected* legacy list survives canonical mode (until D9) | allow | allow |  |
| 111 | access-v2 | legacy catalog writes closed in canonical mode | deny | deny |  |
| 112 | access-v2 | legacy public reads unaffected in canonical mode | allow | allow |  |

112 cases per variant, 23 differ (all expected). Firestore Emulator, project demo-c6-rules, synthetic data.
