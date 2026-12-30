const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const { io: connect } = require('socket.io-client');

process.env.JWT_SECRET = 'test-only';
delete process.env.CLIENT_URL;
const { app, server } = require('../server');
const { safeClientUrl } = require('../config/clientUrl');
const User = require('../models/User');
const { authRateLimiter } = require('../middleware/rateLimiter');

let url;
test.before(() => new Promise((done) => server.listen(0, () => { url = `http://localhost:${server.address().port}`; done(); })));
test.after(() => server.close());

test('health check says nothing about users', async () => {
  const body = await (await fetch(`${url}/api/health`)).json();
  assert.deepStrictEqual(Object.keys(body).sort(), ['database', 'status', 'timestamp']);
  assert.strictEqual(typeof body.database, 'string');
});

test('Google sign-in only returns to our own sites', () => {
  assert.strictEqual(safeClientUrl('http://localhost:5173'), 'http://localhost:5173');
  assert.strictEqual(safeClientUrl('https://evil.example'), 'https://banking-app-one-jet.vercel.app');
  assert.strictEqual(safeClientUrl('https://banking-app-one-jet.vercel.app.evil.example'), 'https://banking-app-one-jet.vercel.app');
  assert.strictEqual(safeClientUrl(['https://evil.example']), 'https://banking-app-one-jet.vercel.app');
});

test('live updates need a valid login', async () => {
  const socket = connect(url, { auth: { token: 'nonsense' }, reconnection: false });
  const err = await new Promise((resolve) => socket.on('connect_error', resolve));
  assert.match(err.message, /log in/i);
});

test('a user cannot listen to someone else', async (t) => {
  t.mock.method(User, 'findById', (id) => ({ select: async () => ({ _id: id, isActive: true }) }));
  const open = (userId) => new Promise((resolve, reject) => {
    const s = connect(url, { auth: { token: jwt.sign({ userId }, process.env.JWT_SECRET) }, reconnection: false });
    s.on('connect', () => resolve(s)); s.on('connect_error', reject);
  });
  const [asha, dev] = await Promise.all([open('asha'), open('dev')]);
  const heard = [];
  dev.emit('join_room', 'user:asha');
  dev.on('message:received', () => heard.push('dev'));
  const got = new Promise((resolve) => asha.on('message:received', () => { heard.push('asha'); resolve(); }));
  await new Promise((r) => setTimeout(r, 200));
  app.get('io').to('user:asha').emit('message:received', {});
  await got;
  await new Promise((r) => setTimeout(r, 200));
  assert.deepStrictEqual(heard, ['asha']);
  asha.close(); dev.close();
});

test('repeated password guesses are stopped', () => {
  let blocked = 0, passed = 0;
  const res = { status: () => ({ json: () => { blocked++; } }) };
  for (let i = 0; i < 12; i++) authRateLimiter({ ip: '1.2.3.4', body: { email: 'A@b.c' } }, res, () => { passed++; });
  assert.strictEqual(passed, 10);
  assert.strictEqual(blocked, 2);
});
