const test = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');
const { io: connect } = require('socket.io-client');

process.env.JWT_SECRET = 'test-only';
const { server } = require('../server');
const User = require('../models/User');

test('changing the password signs out every other login', async (t) => {
  await new Promise((done) => server.listen(0, done));
  t.after(() => server.close());
  const url = `http://localhost:${server.address().port}`;

  const user = new User({ firstName: 'A', lastName: 'B', email: 'a@b.co', role: 'customer', password: await bcrypt.hash('Old-pass-1', 4) });
  user.save = async () => user;
  t.mock.method(User, 'findOne', async () => user);
  t.mock.method(User, 'findById', () => {
    const query = { select: () => query, populate: () => query, then: (ok, fail) => Promise.resolve(user).then(ok, fail) };
    return query;
  });
  const realFetch = fetch;
  t.mock.method(global, 'fetch', (to, options) => (String(to).startsWith(url) ? realFetch(to, options) : Promise.resolve(new Response(''))));

  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${url}/api/auth${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return { code: res.status, ...(await res.json()) };
  };

  const { token: old } = await call('POST', '/login', { body: { email: 'a@b.co', password: 'Old-pass-1' } });
  assert.strictEqual((await call('GET', '/me', { token: old })).code, 200);
  const socket = connect(url, { auth: { token: old }, reconnection: false });
  t.after(() => socket.close());
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('connect_error', reject); });
  const cutOff = new Promise((resolve) => socket.on('disconnect', resolve));

  const change = (currentPassword) => call('PATCH', '/change-password', {
    token: old, body: { currentPassword, newPassword: 'New-pass-22', confirmNewPassword: 'New-pass-22' },
  });
  assert.strictEqual((await change('wrong')).code, 400);
  const changed = await change('Old-pass-1');
  assert.strictEqual(changed.code, 200);

  assert.strictEqual((await call('GET', '/me', { token: old })).code, 401);
  assert.strictEqual((await call('GET', '/me', { token: changed.token })).code, 200);
  await cutOff;
  const again = connect(url, { auth: { token: old }, reconnection: false });
  t.after(() => again.close());
  await new Promise((resolve) => again.on('connect_error', resolve));
});
