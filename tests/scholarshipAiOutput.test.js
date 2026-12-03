const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSource, sourceHash, processAiOutput } = require('../src/utils/scholarshipAiOutput');
const { generateReview, getAiConfig } = require('../src/services/scholarshipAiProvider');

const row = {
  title: 'ABC Scholarship', status: 'pending', country: 'Canada',
  source_url: 'https://example.test/scholarship',
  original_content_html: '<script>stolen secret</script><p>Master study in Australia. Apply by April 30, 2027. Tuition fees only.</p><a href="/apply">Apply online</a>',
};
const result = (proposals) => ({ classification: 'scholarship', proposals, warnings: [] });

test('source input removes executable HTML, resolves links and hashes edits', () => {
  const source = buildSource(row);
  assert.doesNotMatch(source.text, /stolen secret|script/);
  assert.deepEqual(source.links, ['https://example.test/apply']);
  assert.notEqual(sourceHash(row), sourceHash({ ...row, country: 'Australia' }));
  assert.notEqual(sourceHash(row), sourceHash({ ...row, original_content_html: row.original_content_html + 'new deadline' }));
  assert.throws(() => buildSource({ ...row, original_content_html: '' }), /nội dung nguồn/);
});

test('normalizes evidence-backed fields and excludes ambiguous or invalid proposals', () => {
  const output = processAiOutput(result([
    { field: 'country', value: ' Australia ', evidence: 'Master study in Australia.' },
    { field: 'study_levels', value: 'master, thạc sĩ', evidence: 'Master study in Australia.' },
    { field: 'deadline', value: '2027-02-30', evidence: 'Apply by April 30, 2027.' },
    { field: 'benefits', value: 'Sinh hoạt phí', evidence: 'invented source evidence' },
    { field: 'official_url', value: 'https://evil.test/apply', evidence: 'Apply by April 30, 2027.' },
  ]), buildSource(row), row);
  assert.equal(output.proposals[0].value, 'Australia');
  assert.equal(output.proposals[0].applicable, true);
  assert.deepEqual(output.proposals[1].value, ['master']);
  for (const proposal of output.proposals.filter(p => ['deadline','benefits','official_url'].includes(p.field))) assert.equal(proposal.applicable, false);
  assert.ok(output.missing_fields.includes('deadline'));
  assert.equal(output.needs_review, true);
});

test('rejects unexpected mutation fields and duplicated proposals', () => {
  for (const proposals of [
    [{ field: 'status', value: 'published', evidence: 'Master study in Australia.' }],
    Array(2).fill({ field: 'country', value: 'Australia', evidence: 'Master study in Australia.' }),
  ]) assert.throws(() => processAiOutput(result(proposals), buildSource(row), row), { code: 'AI_INVALID_OUTPUT' });
  const uncertain = processAiOutput({ ...result([{ field: 'country', value: 'Australia', evidence: 'Master study in Australia.' }]), classification: 'uncertain' }, buildSource(row), row);
  assert.equal(uncertain.proposals[0].applicable, false);
});

test('Gemini transport uses structured output and backend header; ignores thought text', async () => {
  let request;
  const data = await generateReview(buildSource(row), {
    config: { configured: true, model: 'test-model', apiKey: 'test-only-key' },
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [
        { thought: true, text: 'not JSON' }, { text: JSON.stringify(result([])) },
      ] } }] }) };
    },
  });
  assert.equal(data.classification, 'scholarship');
  assert.equal(request.options.headers['x-goog-api-key'], 'test-only-key');
  assert.ok(!request.url.includes('test-only-key'));
  assert.equal(JSON.parse(request.options.body).generationConfig.responseMimeType, 'application/json');
  assert.ok(JSON.parse(request.options.body).generationConfig.responseJsonSchema);
  assert.equal(getAiConfig({ SCHOLARSHIP_AI_ENABLED: 'true', GEMINI_API_KEY: 'test', GEMINI_MODEL: '../bad' }).configured, false);
});

test('provider failures are explicit and never return raw provider errors or secrets', async () => {
  const config = { configured: true, model: 'test-model', apiKey: 'private-key' };
  await assert.rejects(generateReview({}, { config, fetchImpl: async () => ({ ok: false, status: 429 }) }), { code: 'AI_RATE_LIMIT' });
  await assert.rejects(generateReview({}, { config, fetchImpl: async () => { throw new Error('private-key'); } }), error => {
    assert.equal(error.code, 'AI_PROVIDER_UNAVAILABLE');
    assert.ok(!error.message.includes('private-key'));
    return true;
  });
  await assert.rejects(generateReview({}, { config, fetchImpl: async () => ({ ok: true, json: async () => ({ candidates: [{ finishReason: 'MAX_TOKENS' }] }) }) }), { code: 'AI_INCOMPLETE_OUTPUT' });
});
