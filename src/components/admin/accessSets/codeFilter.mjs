export function formatDay(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const part = number => String(number).padStart(2, '0');
  return [part(date.getDate()), part(date.getMonth() + 1), date.getFullYear()].join('.');
}

// The query matches the label, any part of the code ID (including the visible
// suffix) and the issue date as dd.mm.yyyy or yyyymmdd, as written in the code.
export function filterCodes(rows, { query = '', profileId = '', status = '' } = {}) {
  const needle = query.trim().toLowerCase();
  return rows.filter(row => (!profileId || row.profileId === profileId)
    && (!status || row.status === status)
    && (!needle || [row.label, row.id, formatDay(row.issuedAt), row.issuedAt?.slice(0, 10).replaceAll('-', '')]
      .some(value => String(value || '').toLowerCase().includes(needle))));
}
