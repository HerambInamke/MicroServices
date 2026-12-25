// Starts the real server.js in its own database: indexes must exist once it listens, and SIGTERM must stop it cleanly.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const mongoose = require('mongoose');

// Windows cannot deliver SIGTERM to a child process.
test('server is ready when it listens and exits cleanly on SIGTERM', { skip: process.platform === 'win32', timeout: 30_000 }, async (t) => {
  const url = new URL(process.env.TEST_MONGO_URL);
  url.pathname += '_server';
  await mongoose.connect(url.href);
  t.after(() => mongoose.disconnect());
  await mongoose.connection.dropDatabase();

  const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, MONGO_URL: url.href, REDIS_URL: process.env.TEST_REDIS_URL, KAFKA_BROKERS: 'localhost:1', AUTH_URL: 'http://localhost:1', PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  const indexes = await mongoose.connection.collection('threads').indexes();
  assert.ok(indexes.some((i) => i.key.wholesalerId === 1 && i.unique));

  child.kill('SIGTERM');
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  await mongoose.connection.dropDatabase();
});
