const { Client } = require('pg');

// TEMP table: private to this connection, so test files cannot affect each other
async function withUsers(run) {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('CREATE TEMP TABLE users (name text)');
    await run(db);
  } finally {
    await db.end();
  }
}

module.exports = { withUsers };
