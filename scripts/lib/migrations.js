const fs = require('node:fs/promises');
const path = require('node:path');

const MIGRATION_FILES = Object.freeze([
  '20261110_midterm_mentor_ranking.sql',
  '20261110_normalize_scholarship_study_levels.sql',
  '20261111_mobile_completion.sql',
  '20261111_crawler_status_width.sql',
  '20261119_admin_review_audit.sql',
  '20261130_scholarship_ai_reviews.sql',
  '20261130_scholarship_official_url.sql',
  '20261130_scholarship_deduplication.sql',
  '20261130_admin_completion.sql',
  '20261201_post_mentions.sql',
  '20261202_mentoring_outcome_submissions.sql',
  '20261203_scholarship_cleanup.sql',
  '20261203_publication_official_url.sql',
  '20261203_admin_community_realtime.sql',
  '20261204_mobile_api_completion.sql',
  '20261204_scholarship_filter_taxonomy.sql',
  '20261204_scholarship_major_taxonomy.sql',
  '20261205_home_featured_scholarships.sql',
  '20261205_notification_completion.sql',
]);

async function applyMigrations(client, { outerTransaction = false, onApplied = () => {} } = {}) {
  for (const file of MIGRATION_FILES) {
    let sql = await fs.readFile(path.join(__dirname, '../../migrations', file), 'utf8');
    // Fresh initialization is one transaction including the admin insert.
    // Remove only top-level wrappers in these trusted, versioned SQL files.
    if (outerTransaction) sql = sql.replace(/^(?:BEGIN|COMMIT);\s*$/gm, '');
    await client.query(sql);
    if (file === '20261130_admin_completion.sql') {
      const { sourceHash } = require('../../src/utils/scholarshipAiOutput');
      const existing = await client.query(`SELECT ai.id, ai.source_hash, row_to_json(s) AS scholarship
        FROM scholarship_ai_reviews ai JOIN scholarships s ON s.id=ai.scholarship_id WHERE ai.status='completed'`);
      const stale = existing.rows.filter(row => sourceHash(row.scholarship) !== row.source_hash).map(row => row.id);
      for (let i=0; i<stale.length; i+=500) {
        await client.query("UPDATE scholarship_ai_reviews SET status='stale' WHERE id=ANY($1::bigint[]) AND status='completed'", [stale.slice(i,i+500)]);
      }
    }
    onApplied(file);
  }
}

module.exports = { MIGRATION_FILES, applyMigrations };
