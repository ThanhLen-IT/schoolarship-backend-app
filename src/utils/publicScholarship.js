const {canonical,fundingOptions,programOptions,countryOptions}=require('./scholarshipTaxonomy');
const majorTax=require('./scholarshipMajors');
const { lifecycle } = require('./scholarshipLifecycle');
const { sanitizeScholarshipHtml } = require('./scholarshipContent');

// One response shape for anonymous scholarship browsing and authenticated bookmarks.
// Never return untrusted original HTML or internal review metadata to Mobile clients.
function toPublicScholarship(row) {
  const {
    original_content_html,
    reviewed_by,
    reviewed_at,
    rejection_reason,
    official_url_key,
    ingestion_origin,
    ...publicData
  } = row;
  const majorCodes = majorTax.normalizeMajors(row.majors, {strict:false});
  const majorLabels = majorCodes?.map(majorTax.label) ?? null;
  return {
    ...publicData,
    ...lifecycle(row),
    majors: majorLabels,
    major_codes: majorCodes,
    major_labels: majorLabels,
    country:canonical('country',row.country),
    country_label:countryOptions.find(v=>v.value===canonical('country',row.country))?.label||row.country,
    type:fundingOptions.some(v=>v.value===canonical('type',row.type)) ? canonical('type',row.type) : null,
    funding_label:fundingOptions.find(v=>v.value===canonical('type',row.type))?.label||'Chưa xác định',
    program_type:row.program_type||'unknown',
    program_label:programOptions.find(v=>v.value===row.program_type)?.label||'Chưa xác định',
    content_html: sanitizeScholarshipHtml(publicData.content_html, publicData.source_url)
  };
}

module.exports = { toPublicScholarship };
