// The approved common antiphons are described in docs/common-seasons-decisions.md.
const approvedPsalm = new Map([
  ['church-dedication', 'vesper1Ps1'],
  ['doctors-of-church', 'officeOfReadingsPs3'],
  ['pastors', 'officeOfReadingsPs3'],
  ['martyr-one', 'vesper1Ps1'],
]);

export const hasApprovedClosingAntiphon = (id, field) => approvedPsalm.get(id) === field;

const isServantAntiphon = (id, field) => field === 'officeOfReadingsAnt3'
  && (id === 'pastors' || id === 'doctors-of-church');

export function printedOpeningForComparison(id, field, html) {
  return isServantAntiphon(id, field)
    ? html?.replace('ў радасць гаспадара твайго', 'ў радасць твайго гаспадара')
    : html;
}

export function applyApprovedAntiphon(id, field, html) {
  return isServantAntiphon(id, field)
    ? html?.replace('ў радасць твайго гаспадара', 'ў радасць гаспадара твайго')
    : html;
}
