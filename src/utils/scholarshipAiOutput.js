const { createHash } = require('node:crypto');
const cheerio = require('cheerio');
const {
  normalizeStudyLevels,
  isValidISODate,
  sanitizeScholarshipHtml,
} = require('./scholarshipContent');
const {
  normalizeOfficialUrl,
  officialLinkCandidates,
} = require('./officialUrl');
const { normalizeScholarshipCycle } = require('./scholarshipCycle');
const {
  resolveCountry,
  normalizeContinent,
  countryInEvidence,
  continentInEvidence,
  destinationEvidence,
  normalizeFundingType,
  fundingFromSource,
} = require('./scholarshipClassification');

// Explicit allowlist: the model can never propose status, reviewer, source HTML or source URL changes.
const FIELD_LIMITS = Object.freeze({
  title: 255,
  organization: 255,
  country: 100,
  continent: 100,
  type: 100,
  deadline: 10,
  official_url: 2000,
  scholarship_cycle: 80,
  study_levels: 200,
  majors: 2000,
  description: 6000,
  requirements: 6000,
  benefits: 6000,
});
const FIELDS = Object.keys(FIELD_LIMITS);
const REQUIRED_FIELDS = [
  'title',
  'country',
  'continent',
  'type',
  'study_levels',
  'deadline',
  'official_url',
];
const SCHEMA_VERSION = '5';

function aiError(code, message, status = 400) {
  return Object.assign(new Error(message), {
    code,
    publicMessage: message,
    status,
  });
}
const compact = (value) =>
  String(value || '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();

function sourceHash(row) {
  const snapshot = Object.fromEntries(
    [
      ...FIELDS,
      'source_url',
      'source_name',
      'original_content_html',
      'content_html',
      'status',
    ].map((key) => [key, row[key] ?? null]),
  );
  // pg.DATE may arrive as a Date; hash the business date, not a serializer-specific representation.
  if (snapshot.deadline instanceof Date)
    snapshot.deadline = snapshot.deadline.toISOString().slice(0, 10);
  return createHash('sha256')
    .update(JSON.stringify({ version: SCHEMA_VERSION, snapshot }))
    .digest('hex');
}

function buildSource(row) {
  const raw = row.original_content_html || row.content_html;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw aiError(
      'AI_SOURCE_MISSING',
      'Bài này chưa có nội dung nguồn để AI đối chiếu.',
    );
  }
  const $ = cheerio.load(sanitizeScholarshipHtml(raw, row.source_url) || '');
  $('nav, header, footer').remove();
  $('p, div, li, h1, h2, h3, h4, tr, br').each((_, element) =>
    $(element).append('\n'),
  );
  const fullText = compact($.root().text());
  if (fullText.length < 30)
    throw aiError('AI_SOURCE_MISSING', 'Nội dung nguồn quá ngắn để phân tích.');
  const links = [
    ...new Set(
      $('a[href]')
        .toArray()
        .map((el) => $(el).attr('href')),
    ),
  ].slice(0, 100);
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
  type: 'object',
  additionalProperties: false,
  properties: {
    classification: {
      type: 'string',
      enum: ['scholarship', 'not_scholarship', 'uncertain'],
    },
    proposals: {
      type: 'array',
      maxItems: FIELDS.length,
      items: {
        type: 'object',
        additionalProperties: false,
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
  if (!text || text.length > FIELD_LIMITS[field])
    throw new Error('Giá trị trống hoặc vượt độ dài cho phép.');
  if (field === 'type') return normalizeFundingType(text);
  if (field === 'continent') return normalizeContinent(text);
  if (field === 'deadline' && !isValidISODate(text))
    throw new Error('Deadline không phải ngày YYYY-MM-DD hợp lệ.');
  if (field === 'study_levels') return normalizeStudyLevels(text);
  if (field === 'majors')
    return require('./scholarshipMajors').normalizeMajors([
      ...new Set(
        String(value)
          .split(/[,;\n]/)
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    ]);
  return text;
}

function comparable(field, value) {
  if (field === 'deadline' && value instanceof Date)
    return value.toISOString().slice(0, 10);
  if (Array.isArray(value)) return JSON.stringify([...value].sort());
  return compact(value);
}

function processAiOutput(raw, source, original) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !['scholarship', 'not_scholarship', 'uncertain'].includes(
      raw.classification,
    ) ||
    !Array.isArray(raw.proposals) ||
    raw.proposals.length > FIELDS.length ||
    !Array.isArray(raw.warnings) ||
    raw.warnings.length > 20 ||
    raw.warnings.some((v) => typeof v !== 'string' || v.length > 1500)
  ) {
    throw aiError(
      'AI_INVALID_OUTPUT',
      'AI trả kết quả không đúng cấu trúc.',
      502,
    );
  }
  const warnings = [...raw.warnings];
  if (source.truncated)
    warnings.push('Nội dung quá dài: AI chỉ nhận 60.000 ký tự đầu.');
  const proposals = [];
  const literalLinks = (source.text.match(/https?:\/\/[^\s<>"']+/g) || []).map(
    (link) => link.replace(/[.,;!]+$/, ''),
  );
  const officialLinks = officialLinkCandidates([
    ...source.links,
    ...literalLinks,
  ]);
  const seen = new Set();
  for (const proposal of raw.proposals) {
    if (
      !proposal ||
      !FIELDS.includes(proposal.field) ||
      seen.has(proposal.field) ||
      typeof proposal.value !== 'string' ||
      typeof proposal.evidence !== 'string' ||
      proposal.evidence.length > 3000
    ) {
      throw aiError(
        'AI_INVALID_OUTPUT',
        'AI trả trường không hợp lệ hoặc trùng lặp.',
        502,
      );
    }
    const { field } = proposal;
    seen.add(field);
    const evidence = compact(proposal.evidence);
    let value = null;
    let issue = null;
    try {
      value = normalizeValue(field, proposal.value);
    } catch (error) {
      issue = error.message;
    }
    const evidenceFound =
      evidence.length >= 8 &&
      (compact(source.text).includes(evidence) ||
        compact(source.title).includes(evidence) ||
        source.links.some((link) => compact(link) === evidence) ||
        (field === 'official_url' &&
          officialLinks.some((link) => link.url === evidence)));
    if (!evidenceFound)
      issue = 'Không tìm thấy đoạn dẫn chứng trong nội dung nguồn đã gửi.';
    if (
      field === 'official_url' &&
      value &&
      !officialLinks.some((link) => link.url === value)
    ) {
      issue =
        'Trang chính thức không có trong nguồn hoặc không khớp URL đích được giải mã từ nguồn.';
    }
    if (field === 'type' && value && !issue) {
      const supported = fundingFromSource(evidence);
      if (!supported || supported.ambiguous || supported.type !== value)
        issue =
          'Dẫn chứng chưa xác nhận đúng mức tài trợ; miễn học phí không đồng nghĩa toàn phần.';
    }
    if (
      field === 'continent' &&
      value &&
      !issue &&
      !continentInEvidence(value, evidence)
    )
      issue = 'Dẫn chứng chưa ghi châu lục; cần đối chiếu quốc gia đến học.';
    if (field === 'majors' && value && !issue &&
        !value.every(major => require('./scholarshipMajors').supportedByEvidence(major, evidence)))
      issue = 'Dẫn chứng chưa xác nhận tất cả ngành được đề xuất; cần kiểm tra lại.';
    if (raw.classification !== 'scholarship')
      issue = 'Bài chưa được xác định rõ là thông báo học bổng.';
    proposals.push({
      field,
      current_value: original[field] ?? null,
      value,
      evidence,
      evidence_found: evidenceFound,
      applicable: !issue,
      issue,
      changed:
        value !== null &&
        comparable(field, value) !== comparable(field, original[field]),
    });
  }
  function generated(field, value, evidence, extra) {
    const located =
      evidence.length >= 8 &&
      (compact(source.text).includes(evidence) ||
        compact(source.title).includes(evidence));
    return {
      field,
      current_value: original[field] ?? null,
      value,
      evidence,
      evidence_found: located,
      applicable: located,
      issue: located ? null : 'Chưa tìm thấy dẫn chứng trong nguồn.',
      changed: comparable(field, value) !== comparable(field, original[field]),
      ...extra,
    };
  }
  function replace(proposal) {
    const index = proposals.findIndex((item) => item.field === proposal.field);
    if (index < 0) proposals.push(proposal);
    else proposals[index] = proposal;
  }
  if (raw.classification === 'scholarship') {
    const fundingBody = fundingFromSource(compact(source.text));
    const fundingTitle = fundingFromSource(compact(source.title));
    const funding = fundingBody || fundingTitle;
    if (
      fundingBody?.type &&
      fundingTitle?.type &&
      fundingBody.type !== fundingTitle.type
    )
      warnings.push(
        'Mức tài trợ trong tiêu đề khác nội dung: ưu tiên đề xuất từ nội dung, admin cần đối chiếu trước khi áp dụng.',
      );
    const previousType = proposals.find((item) => item.field === 'type');
    if (funding?.ambiguous) {
      warnings.push(funding.warning);
      if (previousType)
        Object.assign(previousType, {
          applicable: false,
          issue: funding.warning,
        });
    } else if (
      funding &&
      (!previousType?.applicable || previousType.value !== funding.type)
    ) {
      if (previousType && previousType.value !== funding.type)
        warnings.push(
          'Mức tài trợ AI đề xuất chưa khớp dẫn chứng; hệ thống đề xuất lại theo cụm tài trợ rõ ràng trong nguồn.',
        );
      replace(
        generated('type', funding.type, funding.evidence, {
          derived_from: 'source_funding',
          derivation: 'Chuẩn hóa từ mức tài trợ được ghi rõ trong nguồn.',
        }),
      );
    }
    const countryProposal = proposals.find(
      (item) => item.field === 'country' && item.applicable,
    );
    const countryValue = countryProposal
      ? countryProposal.value
      : original.country;
    const country = resolveCountry(countryValue);
    if (countryValue && !country)
      warnings.push(
        'Quốc gia đến học chưa khớp một quốc gia/vùng lãnh thổ rõ ràng; không tự suy châu lục, cần admin đối chiếu.',
      );
    const evidence =
      countryProposal && countryInEvidence(country, countryProposal.evidence)
        ? countryProposal.evidence
        : !countryProposal
          ? destinationEvidence(country, source.text, source.title)
          : null;
    const continent = proposals.find((item) => item.field === 'continent');
    if (country?.continent && evidence) {
      if (continent?.value && continent.value !== country.continent)
        warnings.push(
          'Châu lục AI đề xuất không khớp quốc gia đến học; đã tạo đề xuất theo bảng đối chiếu quốc gia.',
        );
      const dependency =
        countryProposal?.changed &&
        resolveCountry(original.country)?.code !== country.code
          ? {
              depends_on: { country: countryValue, country_code: country.code },
            }
          : {};
      replace(
        generated('continent', country.continent, evidence, {
          derived_from: 'country',
          country_code: country.code,
          derivation:
            'Đối chiếu quốc gia đến học: ' +
            countryValue +
            ' → ' +
            country.continent +
            '.',
          ...dependency,
        }),
      );
    } else if (country && !country.continent) {
      warnings.push(
        'Quốc gia đến học nằm ở khu vực liên châu lục hoặc dễ gây nhầm; chỉ áp dụng châu lục khi nguồn ghi rõ, nếu không cần admin kiểm tra.',
      );
    }
  }
  const effective = { ...original };
  for (const p of proposals) if (p.applicable) effective[p.field] = p.value;
  const missingFields = REQUIRED_FIELDS.filter((field) => {
    const value = effective[field];
    if (field === 'type' || field === 'continent') {
      try {
        if (!value) return true;
        (field === 'type' ? normalizeFundingType : normalizeContinent)(value);
        return false;
      } catch {
        return true;
      }
    }
    return (
      !value ||
      (Array.isArray(value) && (!value.length || value.includes('unknown')))
    );
  });
  // Exact evidence establishes provenance, not semantic truth. Admin confirms before saving.
  return {
    version: SCHEMA_VERSION,
    classification: raw.classification,
    proposals,
    warnings,
    missing_fields: missingFields,
    needs_review:
      raw.classification !== 'scholarship' ||
      missingFields.length > 0 ||
      warnings.length > 0 ||
      proposals.some((p) => !p.applicable),
    source_url: source.source_url,
    source_truncated: source.truncated,
  };
}

module.exports = {
  FIELDS,
  responseSchema,
  aiError,
  sourceHash,
  buildSource,
  processAiOutput,
};
