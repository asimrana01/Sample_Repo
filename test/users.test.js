const test = require('node:test');
const assert = require('node:assert');
const { withUsers } = require('./db');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('FLAKY: new user is saved', () => withUsers(async (db) => {
  // Deliberate bug: the insert is not awaited before the read
  const insert = sleep(Math.random() * 100).then(() => db.query("INSERT INTO users VALUES ('Ali')"));
  await sleep(50);
  const { rows } = await db.query('SELECT * FROM users');
  await insert;
  assert.strictEqual(rows.length, 1);
}));
