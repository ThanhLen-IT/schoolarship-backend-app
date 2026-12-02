const TODAY_SQL = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";
function todayInVietnam(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
function deadlineDate(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    // pg parses DATE as local midnight; preserve that calendar day, not its UTC day.
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  if (typeof value !== 'string') return null;
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(day + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === day
    ? day
    : null;
}
function lifecycle(row, now = new Date()) {
  const deadline = deadlineDate(row.deadline);
  const deadline_status =
    deadline === null
      ? 'unknown'
      : deadline < todayInVietnam(now)
        ? 'expired'
        : 'open';
  return {
    deadline,
    deadline_status,
    is_expired: deadline_status === 'expired',
    can_apply_for_mentoring:
      row.status === 'published' && deadline_status !== 'expired',
  };
}
function availabilityCondition(value, column = 'deadline') {
  const predicates = {
    active: `(${column} IS NULL OR ${column} >= ${TODAY_SQL})`,
    open: `${column} >= ${TODAY_SQL}`,
    expired: `${column} < ${TODAY_SQL}`,
    unknown: `${column} IS NULL`,
    all: null,
  };
  if (
    typeof value !== 'string' ||
    !Object.prototype.hasOwnProperty.call(predicates, value)
  )
    throw new Error('Bộ lọc hạn nộp không hợp lệ.');
  return predicates[value];
}
module.exports = {
  TODAY_SQL,
  todayInVietnam,
  deadlineDate,
  lifecycle,
  availabilityCondition,
};
