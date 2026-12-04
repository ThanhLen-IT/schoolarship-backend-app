const rows = require('../data/scholarship-majors.json');
const { fold } = require('./scholarshipTaxonomy');
const byAlias = new Map(), byCode = new Map(), aliases = [];
for (const [value, label, names] of rows) {
  byCode.set(value, { value, label, names: [value, label, ...names] });
  for (const raw of [value, label, ...names]) {
    const key = fold(raw), previous = byAlias.get(key);
    if (previous && previous !== value) throw Error('Alias ngành bị trùng nghĩa: ' + raw);
    if (!previous) {
      byAlias.set(key, value);
      aliases.push({ field: 'major', alias: key, canonical: value });
    }
  }
}
function canonicalMajor(value, { strict = false } = {}) {
  if (typeof value !== 'string' || !value.trim() || (strict && value.trim().length > 200))
    throw Object.assign(Error('Ngành học không hợp lệ: cần chuỗi 1–200 ký tự.'), { status: 400 });
  const clean = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  return byAlias.get(fold(clean)) || clean;
}
function normalizeMajors(values, { strict = true } = {}) {
  if (values == null) return null;
  if (!Array.isArray(values) || (strict && values.length > 100))
    throw Object.assign(Error('majors phải là mảng tối đa 100 ngành.'), { status: 400 });
  const unique = new Map();
  for (const raw of values) {
    if (!strict && (typeof raw !== 'string' || !raw.trim())) continue;
    const value = canonicalMajor(raw, { strict });
    if (!unique.has(fold(value))) unique.set(fold(value), value);
  }
  return [...unique.values()];
}
function label(value) {
  const code = canonicalMajor(value);
  return byCode.get(code)?.label || code;
}
function options(values) {
  return (normalizeMajors(values, { strict: false }) || [])
    .map(value => ({ value, label: label(value), recognized: byCode.has(value) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
}
// A generic excerpt is not evidence for a specific discipline. Prefer the longest
// recognized phrase: "Computer Science" must not justify the broader "Science".
function mentions(alias, text) {
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp('(^|[^\\p{L}\\p{N}_])(' + escaped + ')(?=$|[^\\p{L}\\p{N}_])', 'gu');
  return [...text.matchAll(regex)].map(match => ({
    start: match.index + match[1].length,
    end: match.index + match[1].length + match[2].length,
  }));
}
function supportedByEvidence(value, evidence) {
  const code = canonicalMajor(value);
  const names = byCode.get(code)?.names || [code];
  const text = fold(evidence);
  return names.some(name => {
    const alias = fold(name);
    if (code === 'all_fields' && ['all', 'all_fields'].includes(alias)) return false;
    // Do not interpret the English pronoun 'it' as the discipline IT.
    if (['it', 'cs', 'ai'].includes(alias) &&
        !new RegExp('(^|[^A-Za-z])' + name.toUpperCase() + '($|[^A-Za-z])').test(evidence)) return false;
    return mentions(alias, text).some(hit => !aliases.some(other =>
      other.canonical !== code && other.alias.length > alias.length &&
      other.alias.includes(alias) && mentions(other.alias, text).some(longer =>
        longer.start <= hit.start && longer.end >= hit.end)));
  });
}
module.exports = {
  canonicalMajor, normalizeMajors, label, options, aliases, supportedByEvidence,
  catalog: [...byCode.values()].map(({ value, label }) => ({ value, label })),
  isKnown: value => byCode.has(value),
};
