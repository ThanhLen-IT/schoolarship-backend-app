const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeOfficialUrl } = require('../src/utils/officialUrl');
const { buildSource, processAiOutput } = require('../src/utils/scholarshipAiOutput');

const destination = 'https://mcwglobal.org/young-leaders-fellowship-2027/';
const tracking = destination + '?fbclid=example&utM_source=facebook';
const wrapper = 'https://l.facebook.com/l.php?u=' + encodeURIComponent(tracking) + '&h=example';

test('official URL unwraps known Facebook/Google wrappers and strips only known tracking parameters', () => {
  assert.equal(normalizeOfficialUrl(wrapper), destination);
  assert.equal(normalizeOfficialUrl('https://www.google.com/url?q=' + encodeURIComponent(wrapper)), destination);
  assert.equal(normalizeOfficialUrl(destination + '?program=2027&lang=vi&utm_medium=social'), destination + '?lang=vi&program=2027');
  assert.equal(normalizeOfficialUrl(null), null);
  assert.equal(normalizeOfficialUrl('  '), null);
  assert.equal(normalizeOfficialUrl(destination + '#eligibility'), destination);
  assert.equal(normalizeOfficialUrl(destination + '#/program/2027'), destination + '#/program/2027');
});

test('official URL rejects form/social destinations, credentials, executable URLs and unresolved wrappers', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'https://user:pass@example.com/program',
    'https://forms.gle/test', 'https://docs.google.com/forms/d/e/test/viewform',
    'https://forms.office.com/r/test', 'https://example.typeform.com/to/test',
    'https://www.facebook.com/scholarship', 'https://l.facebook.com/l.php',
    'https://l.facebook.com/l.php?u=' + encodeURIComponent('https://forms.gle/test')]) {
    assert.throws(() => normalizeOfficialUrl(url), { code: 'INVALID_OFFICIAL_URL' }, url);
  }
});

test('AI accepts only exact official URLs traced to source, including unwrapped links; source_url stays unchanged', () => {
  const row = { title: 'Fellowship', source_url: 'https://ybox.vn/hoc-bong/test',
    original_content_html: '<p>Official scholarship information and eligibility are available below.</p>' +
      '<a href="' + wrapper.replaceAll('&', '&amp;') + '">Official program</a>' };
  const source = buildSource(row);
  assert.equal(source.source_url, row.source_url);
  assert.deepEqual(source.official_links, [{ url: destination, evidence_url: wrapper }]);
  const output = processAiOutput({ classification: 'scholarship', warnings: [], proposals: [
    { field: 'official_url', value: wrapper, evidence: wrapper },
  ] }, source, row);
  assert.equal(output.proposals[0].value, destination);
  assert.equal(output.proposals[0].applicable, true);
  assert.equal(row.source_url, 'https://ybox.vn/hoc-bong/test');
  const canonicalEvidence = processAiOutput({ classification: 'scholarship', warnings: [], proposals: [
    { field: 'official_url', value: destination, evidence: destination },
  ] }, source, row);
  assert.equal(canonicalEvidence.proposals[0].applicable, true);
  const invented = processAiOutput({ classification: 'scholarship', warnings: [], proposals: [
    { field: 'official_url', value: 'https://mcwglobal.org/another-program', evidence: wrapper },
  ] }, source, row);
  assert.equal(invented.proposals[0].applicable, false);
});

test('AI flags forms-only sources, does not accept substring URL matches and invalidates the old field', () => {
  const source = { text: 'Scholarship available. Register at https://official.test/program-long .',
    links: ['https://forms.gle/registration'], truncated: false, source_url: 'https://ybox.vn/article' };
  for (const value of ['https://forms.gle/registration', 'https://official.test/program']) {
    const output = processAiOutput({ classification: 'scholarship', warnings: [], proposals: [
      { field: 'official_url', value, evidence: source.text },
    ] }, source, {});
    assert.equal(output.proposals[0].applicable, false);
    assert.ok(output.missing_fields.includes('official_url'));
  }
  assert.throws(() => processAiOutput({ classification: 'scholarship', warnings: [], proposals: [
    { field: 'application_link', value: destination, evidence: source.text },
  ] }, source, {}), { code: 'AI_INVALID_OUTPUT' });
});

test('Gemini is instructed to select the provider information page and omit form-only links', async () => {
  const { generateReview } = require('../src/services/scholarshipAiProvider');
  await generateReview({}, { config: { configured: true, model: 'test', apiKey: 'test' },
    fetchImpl: async (_, options) => {
      const instructions = JSON.parse(options.body).systemInstruction.parts[0].text;
      assert.match(instructions, /official_url means the scholarship information page/);
      assert.match(instructions, /NOT the application form/);
      assert.match(instructions, /omit official_url/);
      assert.doesNotMatch(instructions, /application_link/);
      return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: {
        parts: [{ text: '{"classification":"uncertain","proposals":[],"warnings":[]}' }],
      } }] }) };
    } });
});
