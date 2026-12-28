const test = require('node:test');
const assert = require('node:assert');
const { withUsers } = require('./db');

test('STABLE: new user is saved', () => withUsers(async (db) => {
  await db.query("INSERT INTO users VALUES ('Ali')");
  const { rows } = await db.query('SELECT * FROM users');
  assert.strictEqual(rows.length, 1);
}));
