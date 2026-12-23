/** Union dates within an identical scope and validity interval. */
export function groupNoteApplicability(notes) {
  const groups = new Map();
  for (const note of notes) {
    const key = JSON.stringify([note.scope, note.validFrom, note.validUntil]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(note);
  }
  return [...groups.values()].map((members) => {
    const selectors = [...new Map(members.map(({ selector }) => [JSON.stringify(selector), selector])).values()];
    return {
      note: {
        ...members[0],
        selector: selectors.length === 1 ? selectors[0] : { type: 'any', selectors },
      },
      members,
    };
  });
}
