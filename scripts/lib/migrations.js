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
]);

async function applyMigrations(client, { outerTransaction = false, onApplied = () => {} } = {}) {
  for (const file of MIGRATION_FILES) {
    let sql = await fs.readFile(path.join(__dirname, '../../migrations', file), 'utf8');
    // Fresh initialization is one transaction including the admin insert.
    // Remove only top-level wrappers in these trusted, versioned SQL files.
    if (outerTransaction) sql = sql.replace(/^(?:BEGIN|COMMIT);\s*$/gm, '');
    await client.query(sql);
    onApplied(file);
  }
}

module.exports = { MIGRATION_FILES, applyMigrations };
