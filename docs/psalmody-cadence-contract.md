# Psalmody display contract

Нормативные правила молитвенного содержимого — [Malitounik Unified Reader Standard V2.0](UNIFIED_READER_STANDARD.md).

Applies to mybrev and ibreviarybyapp. Display-only; never change Firestore, canonical source or bundle data.

## Opening antiphon
- Require an exact match to the initial psalm words through a cadence or complete strophe. Ignore the antiphon label, punctuation, and spacing when comparing words.
- Keep the entire psalm visible, including the echoed opening and its original cadence marks.
- An opening antiphon that echoes the opening receives a trailing †, once. A continuation † belongs directly before the first word not echoed by the antiphon; reuse a genuine source continuation marker, moving an isolated † to that position if needed. Do not remove the ordinary preceding † or *.
- Preserve inline formatting, strophe boundaries, choir identity and later cadence marks. Add signs only to verified openings. Repeating the operation leaves the same signs in place.
- Psalm 27 (26): retain “Пан – маё святло і маё збаўленне, * каго ж мне баяцца?”; put † before “Пан – ахова жыцця майго”.
- Psalm 18 (17): retain “Буду любіць Цябе, Пане, моц мая. †” and start the next line with “† Пан – мая скала і мая цвярдыня, *”.

## Modes
Start a new line before the continuation † in all modes. If the preceding cadence already starts that line, reuse the existing break. The new line stays in the same strophe and gains an indent only when it follows an asterisk in mode 2.

1. leftBreak / left-break: preserve breaks after ordinary † and *, never after continuation †.
2. leftBreakIndent / left-break-indent: asterisks force a break with the existing indent. Ordinary daggers stay inline except when followed by a continuation. Remove residual source breaks directly after †, including nested inline tags.
3. alternatingStanzas / alternating-stanzas: ordinary cadence signs stay inline. Preserve semantic strophe breaks and alternating indent.

## Typography
Ordinary †, trailing antiphon † and * stay attached to the preceding word (including punctuation). Continuation † stays attached to the following word. Neither sign may occupy a line by itself. Protect across inline formatting and choir links; a nonbreaking space plus word joiner or equivalent may be used. Do not bind a continuation mark to the preceding phrase. Natural wraps are allowed; preserve automatic word hyphenation.

A dagger already at the start of a strophe stays with its following word even when the chosen antiphon does not match.

## Acceptance
Cover exact, incomplete and different antiphons, split source paragraphs, nested inline markup, adjacent crosses and repeat rendering in focused tests. Check all three modes. Capture Psalm 27 and Psalm 18 (mode 2) in each reader at mobile width with enlarged text. Check the visible lines for isolated signs and verify that choir dimming and strophe spacing still work.

This contract supersedes earlier tests which intentionally suppressed the repeated opening. Update those tests with the new behavior; don't disable them.
