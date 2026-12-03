const { countries } = require('../data/country-continents.json');
const compact = (value) =>
  String(value || '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
const key = (value) => compact(value).toLowerCase();
const countryNames = new Map();
const aliases = {
  AU: ['Úc'],
  US: ['USA', 'U.S.', 'U.S.A.', 'Mỹ'],
  GB: ['UK', 'U.K.', 'Britain', 'England', 'Anh', 'Vương quốc Anh'],
  VN: ['Viet Nam'],
  KR: ['South Korea', 'Republic of Korea', 'Hàn Quốc'],
  KP: ['North Korea', 'Triều Tiên'],
};
// A single country-level continent is unsafe for these destinations. Require
// an explicit source continent or admin decision instead of guessing a city.
const ambiguousCountries = new Set([
  'RU',
  'TR',
  'KZ',
  'AZ',
  'GE',
  'EG',
  'CY',
  'AM',
]);
for (const row of countries) {
  const country = {
    ...row,
    names: [...new Set([...row.names, ...(aliases[row.code] || [])])],
  };
  country.continent = ambiguousCountries.has(row.code) ? null : row.continent;
  countryNames.set(key(row.code), country);
  for (const name of country.names) countryNames.set(key(name), country);
}
function resolveCountry(value) {
  return typeof value === 'string'
    ? countryNames.get(key(value)) || null
    : null;
}
const continentNames = {
  Asia: ['Asia', 'Châu Á'],
  Europe: ['Europe', 'Châu Âu'],
  Africa: ['Africa', 'Châu Phi'],
  Oceania: ['Oceania', 'Châu Đại Dương'],
  'North America': ['North America', 'Bắc Mỹ', 'Châu Bắc Mỹ'],
  'South America': ['South America', 'Nam Mỹ', 'Châu Nam Mỹ'],
  Antarctica: ['Antarctica', 'Châu Nam Cực', 'Nam Cực'],
};
function normalizeContinent(value) {
  for (const [name, names] of Object.entries(continentNames))
    if (names.some((alias) => key(alias) === key(value))) return name;
  throw new Error('Châu lục chưa rõ hoặc không thuộc danh mục được hỗ trợ.');
}
function quotedName(text, names) {
  let earliest = null;
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
      /^[A-Z]{2}$/.test(name) ? 'u' : 'iu',
    ).exec(text);
    if (match && (!earliest || match.index < earliest.start))
      earliest = { start: match.index, end: match.index + match[0].length };
  }
  return earliest;
}
function countryInEvidence(country, evidence) {
  if (!country) return false;
  const match = quotedName(evidence, country.names);
  if (!match || negated(evidence, match.start, match.end)) return false;
  if (destinationEvidence(country, evidence)) return true;
  const before = evidence.slice(Math.max(0, match.start - 70), match.start);
  return !/(?:citizens?|nationals?|applicants?|students?|candidates?|residents?)\s+(?:of|from)\s*$|(?:công dân|quốc tịch|ứng viên (?:từ|đến từ))\s*[:：]?\s*$/iu.test(
    before,
  );
}
function continentInEvidence(continent, evidence) {
  return !!quotedName(evidence, continentNames[continent] || []);
}
function destinationEvidence(country, text, title = '') {
  if (!country) return null;
  // Existing country values may come from a crawler default. Require a
  // destination label/location phrase, never just a nationality or school name.
  for (let start = 0; start < text.length;) {
    const match = quotedName(text.slice(start), country.names);
    if (!match) break;
    const pos = start + match.start,
      end = start + match.end;
    const before = text.slice(Math.max(0, pos - 70), pos);
    if (
      !negated(text, pos) &&
      /(?:study(?:ing)?|studies|research|hosted|based|located)\s+in\s*$|(?:destination(?: country)?|country of study|quốc gia(?: đến học)?|địa điểm|học tại|nghiên cứu tại)\s*[:：-]?\s*$/iu.test(
        before,
      )
    )
      return text
        .slice(Math.max(0, pos - 70), Math.min(text.length, end + 40))
        .trim();
    start = end;
  }
  const bracket = /^\s*\[([^\]]+)\]/u.exec(title);
  if (
    bracket &&
    quotedName(bracket[1], country.names) &&
    resolveCountry(bracket[1])?.code === country.code &&
    title.length >= 8
  )
    return title;
  return null;
}
const fundingAliases = {
  full: ['full', 'fully funded', 'toàn phần'],
  partial: ['partial', 'partially funded', 'bán phần'],
  tuition: [
    'tuition',
    'full tuition',
    'tuition only',
    'tuition-only',
    'toàn bộ học phí',
    'học phí',
  ],
  other: ['other', 'khác'],
};
function normalizeFundingType(value) {
  for (const [name, names] of Object.entries(fundingAliases))
    if (names.some((alias) => key(alias) === key(value))) return name;
  throw new Error(
    'Loại tài trợ phải là full, partial, tuition hoặc other; chưa rõ thì để admin kiểm tra.',
  );
}
function negated(text, start, end = start) {
  const prefix = text
    .slice(Math.max(0, start - 65), start)
    .split(/[.!?;]|\bbut\b|nhưng/iu)
    .at(-1);
  const suffix = text.slice(end, end + 65);
  return (
    /\b(?:not|no|without|never)\b|không|chưa|chẳng/iu.test(prefix) ||
    /^\s*(?:(?:scholarships?|awards?|funding|support)\s+)?(?:(?:is|are|was|were|will be)\s+)?(?:not\b|unavailable\b|không|chưa)/iu.test(
      suffix,
    )
  );
}
function fundingFromSource(text) {
  const range =
    /\d+(?:[.,]\d+)?\s*%?\s*(?:-|–|—|to|and|đến|tới|hoặc|và)\s*\d+(?:[.,]\d+)?\s*%/iu.exec(
      text,
    );
  if (
    range &&
    /tuition|học phí/iu.test(
      text.slice(
        Math.max(0, range.index - 60),
        range.index + range[0].length + 60,
      ),
    )
  )
    return {
      ambiguous: true,
      warning:
        'Nguồn nêu một khoảng hoặc nhiều mức hỗ trợ học phí; cần admin xác nhận loại tài trợ.',
    };

  const patterns = {
    full: /\bfully[\s-]+funded\b|\bfull[\s-]+funding\b|học bổng toàn phần|tài trợ toàn phần|\b(?:covers?|covering) all (?:study |educational )?(?:costs|expenses)\b/giu,
    partial:
      /\bpartial(?:ly)?[\s-]+(?:funded|funding|scholarships?|tuition)\b|(?:miễn|hỗ trợ) một phần học phí|học bổng bán phần|tài trợ (?:một phần|bán phần)/giu,
    tuition:
      /\bfull[\s-]+tuition(?: fees?)?\b|\btuition(?: fees?)? (?:only|waiver|scholarship)\b|miễn (?:toàn bộ )?học phí|toàn bộ học phí/giu,
    percentage:
      /\d+(?:[.,]\d+)?\s*%[^.!?;]{0,45}?(?:tuition|học phí)|(?:tuition|học phí)[^.!?;]{0,45}?\d+(?:[.,]\d+)?\s*%/giu,
    other:
      /\b(?:travel|in[\s-]kind) (?:scholarships?|grants?|awards?)\b|học bổng hiện vật|(?:tài trợ|hỗ trợ) (?:vé máy bay|đi lại)/giu,
  };
  const found = { full: [], partial: [], tuition: [], other: [] };
  for (const [type, regex] of Object.entries(patterns))
    for (const m of text.matchAll(regex)) {
      if (negated(text, m.index, m.index + m[0].length)) continue;
      let resolved = type;
      if (type === 'percentage') {
        const amount = Number(
          m[0].match(/(\d+(?:[.,]\d+)?)\s*%/)[1].replace(',', '.'),
        );
        if (amount <= 0 || amount > 100) continue;
        resolved = amount === 100 ? 'tuition' : 'partial';
      }
      found[resolved].push(m[0]);
    }
  if (
    found.full.length &&
    found.tuition.length &&
    /tuition(?: fees?)? only|only (?:the )?tuition|chỉ (?:tài trợ|hỗ trợ|miễn) (?:toàn bộ )?học phí|không (?:bao gồm|hỗ trợ|tài trợ) (?:chi phí )?sinh hoạt/iu.test(
      text,
    )
  )
    return {
      ambiguous: true,
      warning:
        'Nguồn vừa nêu toàn phần vừa giới hạn ở học phí; cần admin kiểm tra mức tài trợ.',
    };
  if (found.full.length && found.partial.length)
    return {
      ambiguous: true,
      warning:
        'Nguồn có cả tài trợ toàn phần và bán phần; cần admin chọn đúng chương trình/mức tài trợ.',
    };
  for (const type of ['full', 'partial', 'tuition', 'other'])
    if (found[type].length)
      return {
        type,
        evidence: found[type].sort((a, b) => b.length - a.length)[0],
      };
  return null;
}
module.exports = {
  resolveCountry,
  normalizeContinent,
  countryInEvidence,
  continentInEvidence,
  destinationEvidence,
  normalizeFundingType,
  fundingFromSource,
};
