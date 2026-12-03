const test = require('node:test'),
  assert = require('node:assert/strict');
const {
  processAiOutput,
  buildSource,
} = require('../src/utils/scholarshipAiOutput');
const {
  resolveCountry,
  fundingFromSource,
} = require('../src/utils/scholarshipClassification');
function analyze(text, proposals = [], original = {}) {
  const row = {
    title: 'Scholarship notice',
    status: 'pending',
    country: null,
    continent: null,
    type: null,
    original_content_html: '<p>' + text + '</p>',
    source_url: 'https://school.test/notice',
    ...original,
  };
  return processAiOutput(
    { classification: 'scholarship', proposals, warnings: [] },
    buildSource(row),
    row,
  );
}
const field = (output, name) => output.proposals.find((p) => p.field === name);
test('missing model type is recovered from explicit source wording, not from scholarship existence', () => {
  for (const [text, type] of [
    [
      'This is a fully funded scholarship for master study in Australia.',
      'full',
    ],
    ['Học bổng toàn phần dành cho sinh viên học tại Nhật Bản.', 'full'],
    ['A partially funded scholarship covering study in Canada.', 'partial'],
    [
      'The scholarship covers 50% of tuition fees for the programme.',
      'partial',
    ],
    ['Học bổng hỗ trợ 100% học phí, ứng viên tự trả sinh hoạt phí.', 'tuition'],
    [
      'This programme offers a full tuition waiver for eligible students.',
      'tuition',
    ],
    [
      'This is a partial tuition waiver for eligible scholarship students.',
      'partial',
    ],
    [
      'A travel grant supports eligible students attending this programme.',
      'other',
    ],
  ]) {
    const output = analyze(text);
    assert.equal(field(output, 'type')?.value, type, text);
    assert.equal(field(output, 'type').applicable, true);
    assert.equal(field(output, 'type').derived_from, 'source_funding');
    assert.equal(output.missing_fields.includes('type'), false);
  }
  const output = analyze(
    'A scholarship is available. The financial coverage has not been announced.',
  );
  assert.equal(field(output, 'type'), undefined);
  assert.ok(output.missing_fields.includes('type'));
  assert.ok(output.missing_fields.includes('continent'));
  assert.equal(output.needs_review, true);
});
test('full tuition cannot become full funding; invalid/model-unsubstantiated values are blocked or corrected', () => {
  const quote = 'Full tuition fees only';
  const output = analyze(quote + '. Students pay their own living expenses.', [
    { field: 'type', value: 'full', evidence: quote },
  ]);
  assert.equal(field(output, 'type').value, 'tuition');
  assert.equal(field(output, 'type').applicable, true);
  assert.ok(output.warnings.length);
  const bad = analyze(
    'The funding package is not specified in this scholarship announcement.',
    [
      {
        field: 'type',
        value: 'full',
        evidence: 'funding package is not specified',
      },
    ],
  );
  assert.equal(field(bad, 'type').applicable, false);
  assert.ok(bad.missing_fields.includes('type'));
  const exchange = analyze(
    'Students will join an exchange programme. Funding is to be confirmed.',
    [
      {
        field: 'type',
        value: 'exchange',
        evidence: 'Students will join an exchange programme.',
      },
    ],
  );
  assert.equal(field(exchange, 'type').applicable, false);
});
test('negated claims and multiple funding levels stay for manual review', () => {
  assert.equal(
    fundingFromSource('This scholarship is not fully funded.'),
    null,
  );
  const output = analyze(
    'Both fully funded scholarships and partial scholarships are available for different programmes.',
  );
  assert.equal(field(output, 'type'), undefined);
  assert.ok(
    output.warnings.some(
      (w) => w.includes('nhiều mức') || w.includes('cả tài trợ'),
    ),
  );
  assert.ok(output.missing_fields.includes('type'));
  const raw = analyze(
    'Both fully funded scholarships and partial scholarships are available.',
    [{ field: 'type', value: 'full', evidence: 'fully funded scholarships' }],
  );
  assert.equal(field(raw, 'type').applicable, false);
});
test('country aliases map to canonical continents with traceable source evidence and linked selection', () => {
  for (const [country, text, continent] of [
    [
      'Úc',
      'Học tại Úc với chương trình học bổng dành cho sinh viên.',
      'Oceania',
    ],
    [
      'Australia',
      'Master study in Australia is supported by this scholarship.',
      'Oceania',
    ],
    ['Hàn Quốc', 'Sinh viên học tại Hàn Quốc theo chương trình này.', 'Asia'],
    [
      'United States',
      'Students will study in the United States under this programme.',
      'North America',
    ],
    [
      'Germany',
      'Master study in Germany is supported by this scholarship.',
      'Europe',
    ],
    [
      'Brazil',
      'Students study in Brazil under this scholarship programme.',
      'South America',
    ],
    [
      'South Africa',
      'Students study in South Africa under this programme.',
      'Africa',
    ],
  ]) {
    const output = analyze(
      text,
      [{ field: 'country', value: country, evidence: text }],
      { country: 'Canada' },
    );
    assert.equal(field(output, 'continent')?.value, continent, country);
    assert.equal(field(output, 'continent').applicable, true);
    assert.equal(field(output, 'continent').derived_from, 'country');
    if (resolveCountry(country).code !== 'CA')
      assert.equal(field(output, 'continent').depends_on.country, country);
  }
  assert.equal(resolveCountry('Mexico').continent, 'North America');
  assert.equal(resolveCountry('Antarctica').continent, 'Antarctica');
});
test('existing country requires source destination proof; nationality, default, global and transcontinental destinations are not guessed', () => {
  assert.equal(
    field(
      analyze(
        'The scholarship is open to citizens of Australia and funds international study.',
        [],
        { country: 'Australia' },
      ),
      'continent',
    ),
    undefined,
  );
  assert.equal(
    field(
      analyze(
        'Scholarships are available for eligible students from Canada.',
        [],
        { country: 'Australia' },
      ),
      'continent',
    ),
    undefined,
  );
  const nationality = analyze(
    'This scholarship accepts citizens of Australia and covers international study.',
    [
      {
        field: 'country',
        value: 'Australia',
        evidence: 'citizens of Australia and covers international study',
      },
    ],
  );
  assert.equal(field(nationality, 'continent'), undefined);
  const codeOnly = analyze(
    'Students study in CA and receive this scholarship.',
    [
      {
        field: 'country',
        value: 'Canada',
        evidence: 'Students study in CA and receive this scholarship.',
      },
    ],
  );
  assert.equal(field(codeOnly, 'continent'), undefined);
  for (const original of [
    { country: 'Canada' },
    { country: 'Canada', title: '[CA] Scholarship programme 2027' },
  ]) {
    assert.equal(field(analyze('Students study in CA with a scholarship.', [], original), 'continent'), undefined);
  }
  for (const audience of ['candidates from', 'residents of']) {
    const text = `A scholarship for ${audience} Australia to study abroad.`;
    assert.equal(field(analyze(text, [{ field: 'country', value: 'Australia', evidence: text }]), 'continent'), undefined);
  }
  const existing = analyze(
    'Master study in Australia is supported by the scholarship.',
    [],
    { country: 'Australia' },
  );
  assert.equal(field(existing, 'continent').value, 'Oceania');
  assert.equal(field(existing, 'continent').depends_on, undefined);
  for (const country of [
    'Russia',
    'Turkey',
    'Egypt',
    'Worldwide',
    'Online',
    'France, Germany',
  ]) {
    const text = 'Students study in ' + country + ' under this programme.';
    const output = analyze(text, [
      { field: 'country', value: country, evidence: text },
    ]);
    assert.equal(field(output, 'continent'), undefined, country);
    assert.ok(output.missing_fields.includes('continent'));
  }
});
test('an explicit continent is normalized, contradictory model geography is corrected and uncertain posts are not filled', () => {
  const europe = analyze(
    'The scholarship supports study in Europe for selected applicants.',
    [
      {
        field: 'continent',
        value: 'Châu Âu',
        evidence: 'supports study in Europe for selected applicants',
      },
    ],
  );
  assert.equal(field(europe, 'continent').value, 'Europe');
  assert.equal(field(europe, 'continent').applicable, true);
  const text = 'Master study in Australia is funded by this scholarship.';
  const corrected = analyze(text, [
    { field: 'country', value: 'Australia', evidence: text },
    { field: 'continent', value: 'Europe', evidence: text },
  ]);
  assert.equal(field(corrected, 'continent').value, 'Oceania');
  assert.ok(corrected.warnings.some((w) => w.includes('không khớp')));
  const row = {
    title: 'Fully funded scholarship',
    country: 'Australia',
    source_url: 'https://school.test',
    original_content_html:
      '<p>Master study in Australia with fully funded support.</p>',
  };
  const uncertain = processAiOutput(
    { classification: 'uncertain', proposals: [], warnings: [] },
    buildSource(row),
    row,
  );
  assert.equal(uncertain.proposals.length, 0);
  const title = analyze(
    'The scholarship is fully funded, including tuition and living expenses.',
    [],
    { title: '[Úc] Học bổng toàn phần 2027', country: 'Australia' },
  );
  assert.equal(field(title, 'continent').value, 'Oceania');
  assert.equal(field(title, 'type').value, 'full');
});

test('tuition-only body overrides a marketing title and mixed percentages are not guessed', () => {
  const result = analyze(
    'Full tuition fees only. Living expenses are paid by the student.',
    [],
    { title: 'Học bổng toàn phần 2027' },
  );
  assert.equal(field(result, 'type').value, 'tuition');
  assert.ok(result.warnings.some((w) => w.includes('tiêu đề')));
  for (const text of [
    'Awards cover 50% to 100% tuition fees depending on programme.',
    'Scholarships cover 50–100% học phí tùy ngành.',
    'Tuition fees vary from 50 to 100% depending on programme.',
    'Fully funded scholarship. Tuition fees only.',
  ]) {
    const output = analyze(text);
    assert.equal(field(output, 'type'), undefined, text);
    assert.ok(output.missing_fields.includes('type'));
  }
});
