const test = require('node:test');
const assert = require('node:assert');
const passport = require('passport');
const User = require('../models/User');
const { googleCallback, login } = require('../controllers/auth.controller');

process.env.JWT_SECRET = 'test-only';

const signInWithGoogle = async (t, user, verified) => {
  const profile = { id: 'g1', emails: [{ value: 'Real@Example.com', verified }] };
  t.mock.method(User, 'findOne', async (query) => (query.email === 'real@example.com' ? user : null));
  let done;
  t.mock.method(passport, 'authenticate', (name, options, callback) => () => { done = callback(null, profile); });
  let url;
  googleCallback({ query: {}, headers: {}, get: () => 'localhost', app: { get: () => ({ in: () => ({ disconnectSockets: () => {} }) }) } }, { redirect: (to) => { url = to; } }, () => {});
  await done;
  return url;
};
const existing = () => {
  const user = new User({ firstName: 'A', lastName: 'B', email: 'real@example.com', role: 'customer', password: 'hash-set-by-someone-else' });
  user.save = async () => user;
  return user;
};

test('first Google sign-in removes a password set before the email was proven', async (t) => {
  const user = existing();
  assert.match(await signInWithGoogle(t, user, true), /\/auth\/google\/callback\?token=/);
  assert.strictEqual(user.googleId, 'g1');
  assert.strictEqual(user.password, undefined);
  assert.strictEqual(user.tokenVersion, 1);

  let out;
  const res = { status: (code) => ({ json: (data) => { out = { code, ...data }; } }) };
  await login({ body: { email: 'real@example.com', password: 'anything' } }, res);
  assert.strictEqual(out.code, 401);
  assert.match(out.message, /Google/);
});

test('an unverified Google email cannot take over an account', async (t) => {
  const user = existing();
  assert.match(await signInWithGoogle(t, user, false), /error=google_auth_failed/);
  assert.strictEqual(user.googleId, undefined);
  assert.strictEqual(user.password, 'hash-set-by-someone-else');
});
