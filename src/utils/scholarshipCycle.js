function normalizeScholarshipCycle(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw invalidCycle();
  const cycle = value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
    .toLowerCase().replace(/[\s_]+/g, '-');
  if (!cycle) return null;
  if (cycle.length > 80 || !/^[12]\d{3}(?:-[a-z0-9]+)*$/.test(cycle)) throw invalidCycle();
  return cycle;
}
function invalidCycle() {
  return Object.assign(new Error('Đợt/năm học bổng phải rõ ràng, ví dụ 2027, 2026-2027 hoặc 2027-dot-1; không đoán từ hạn nộp.'), { code: 'INVALID_SCHOLARSHIP_CYCLE' });
}
module.exports = { normalizeScholarshipCycle };
