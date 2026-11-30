const { createHash } = require('node:crypto');
const cheerio = require('cheerio');
const { normalizeStudyLevels, isValidISODate, sanitizeScholarshipHtml } = require('./scholarshipContent');
const { normalizeOfficialUrl, officialLinkCandidates } = require('./officialUrl');
const { normalizeScholarshipCycle } = require('./scholarshipCycle');

// Explicit allowlist: the model can never propose status, reviewer, source HTML or source URL changes.
const FIELD_LIMITS = Object.freeze({
  title: 255, organization: 255, country: 100, continent: 100, type: 100,
  deadline: 10, official_url: 2000, scholarship_cycle: 80, study_levels: 200, majors: 2000,
  description: 6000, requirements: 6000, benefits: 6000,
});
const FIELDS = Object.keys(FIELD_LIMITS);
const REQUIRED_FIELDS = ['title', 'country', 'study_levels', 'deadline', 'official_url'];
const SCHEMA_VERSION = '3';

function aiError(code, message, status = 400) {
  return Object.assign(new Error(message), { code, publicMessage: message, status });
}
const compact = (value) => String(value || '').normalize('NFC').replace(/\s+/g, ' ').trim();

function sourceHash(row) {
  const snapshot = Object.fromEntries(
    [...FIELDS, 'source_url', 'source_name', 'original_content_html', 'content_html', 'status']
      .map(key => [key, row[key] ?? null]),
  );
  // pg.DATE may arrive as a Date; hash the business date, not a serializer-specific representation.
  if (snapshot.deadline instanceof Date) snapshot.deadline = snapshot.deadline.toISOString().slice(0, 10);
  return createHash('sha256').update(JSON.stringify({ version: SCHEMA_VERSION, snapshot })).digest('hex');
}

function buildSource(row) {
  const raw = row.original_content_html || row.content_html;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw aiError('AI_SOURCE_MISSING', 'Bài này chưa có nội dung nguồn để AI đối chiếu.');
  }
  const $ = cheerio.load(sanitizeScholarshipHtml(raw, row.source_url) || '');
  $('nav, header, footer').remove();
  $('p, div, li, h1, h2, h3, h4, tr, br').each((_, element) => $(element).append('\n'));
  const fullText = compact($.root().text());
  if (fullText.length < 30) throw aiError('AI_SOURCE_MISSING', 'Nội dung nguồn quá ngắn để phân tích.');
  const links = [...new Set($('a[href]').toArray().map(el => $(el).attr('href')))].slice(0, 100);
  return {
    title: String(row.title || '').slice(0, 255),
    source_url: row.source_url || null,
    text: fullText.slice(0, 60000),
    links,
    official_links: officialLinkCandidates(links),
    truncated: fullText.length > 60000,
  };
}

const responseSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    classification: { type: 'string', enum: ['scholarship', 'not_scholarship', 'uncertain'] },
    proposals: {
      type: 'array', maxItems: FIELDS.length,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          field: { type: 'string', enum: FIELDS },
          value: { type: 'string' },
          evidence: { type: 'string' },
        },
        required: ['field', 'value', 'evidence'],
      },
    },
    warnings: { type: 'array', maxItems: 20, items: { type: 'string' } },
  },
  required: ['classification', 'proposals', 'warnings'],
};

function normalizeValue(field, value) {
  const text = compact(value);
  if (field === 'scholarship_cycle') {
    const cycle = normalizeScholarshipCycle(text);
    if (!cycle) throw new Error('Chưa xác định đợt/năm học bổng.');
    return cycle;
  }
  if (field === 'official_url') {
    const url = normalizeOfficialUrl(text);
    if (!url) throw new Error('Trang chính thức học bổng chưa có URL.');
    return url;
  }
  if (!text || text.length > FIELD_LIMITS[field]) throw new Error('Giá trị trống hoặc vượt độ dài cho phép.');
  if (field === 'deadline' && !isValidISODate(text)) throw new Error('Deadline không phải ngày YYYY-MM-DD hợp lệ.');
  if (field === 'study_levels') return normalizeStudyLevels(text);
  if (field === 'majors') return [...new Set(text.split(/[,;\n]/).map(v => v.trim()).filter(Boolean))];
  return text;
}

function comparable(field, value) {
  if (field === 'deadline' && value instanceof Date) return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) return JSON.stringify([...value].sort());
  return compact(value);
}

function processAiOutput(raw, source, original) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      !['scholarship', 'not_scholarship', 'uncertain'].includes(raw.classification) ||
      !Array.isArray(raw.proposals) || raw.proposals.length > FIELDS.length ||
      !Array.isArray(raw.warnings) || raw.warnings.length > 20 ||
      raw.warnings.some(v => typeof v !== 'string' || v.length > 1500)) {
    throw aiError('AI_INVALID_OUTPUT', 'AI trả kết quả không đúng cấu trúc.', 502);
  }
  const warnings = [...raw.warnings];
  if (source.truncated) warnings.push('Nội dung quá dài: AI chỉ nhận 60.000 ký tự đầu.');
  const proposals = [];
  const literalLinks = (source.text.match(/https?:\/\/[^\s<>"']+/g) || []).map(link => link.replace(/[.,;!]+$/, ''));
  const officialLinks = officialLinkCandidates([...source.links, ...literalLinks]);
  const seen = new Set();
  for (const proposal of raw.proposals) {
    if (!proposal || !FIELDS.includes(proposal.field) || seen.has(proposal.field) ||
        typeof proposal.value !== 'string' || typeof proposal.evidence !== 'string' ||
        proposal.evidence.length > 3000) {
      throw aiError('AI_INVALID_OUTPUT', 'AI trả trường không hợp lệ hoặc trùng lặp.', 502);
    }
    const { field } = proposal;
    seen.add(field);
    const evidence = compact(proposal.evidence);
    let value = null;
    let issue = null;
    try { value = normalizeValue(field, proposal.value); }
    catch (error) { issue = error.message; }
    const evidenceFound = evidence.length >= 8 &&
      (compact(source.text).includes(evidence) || source.links.some(link => compact(link) === evidence) ||
        (field === 'official_url' && officialLinks.some(link => link.url === evidence)));
    if (!evidenceFound) issue = 'Không tìm thấy đoạn dẫn chứng trong nội dung nguồn đã gửi.';
    if (field === 'official_url' && value && !officialLinks.some(link => link.url === value)) {
      issue = 'Trang chính thức không có trong nguồn hoặc không khớp URL đích được giải mã từ nguồn.';
    }
    if (raw.classification !== 'scholarship') issue = 'Bài chưa được xác định rõ là thông báo học bổng.';
    proposals.push({
      field, current_value: original[field] ?? null, value,
      evidence, evidence_found: evidenceFound, applicable: !issue, issue,
      changed: value !== null && comparable(field, value) !== comparable(field, original[field]),
    });
  }
  const effective = { ...original };
  for (const p of proposals) if (p.applicable) effective[p.field] = p.value;
  const missingFields = REQUIRED_FIELDS.filter(field => {
    const value = effective[field];
    return !value || (Array.isArray(value) && (!value.length || value.includes('unknown')));
  });
  // Exact evidence establishes provenance, not semantic truth. Admin confirms before saving.
  return {
    version: SCHEMA_VERSION, classification: raw.classification, proposals,
    warnings, missing_fields: missingFields,
    needs_review: raw.classification !== 'scholarship' || missingFields.length > 0 ||
      warnings.length > 0 || proposals.some(p => !p.applicable),
    source_url: source.source_url, source_truncated: source.truncated,
  };
}

module.exports = { FIELDS, responseSchema, aiError, sourceHash, buildSource, processAiOutput };
