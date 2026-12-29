const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { isEmail, isPhone, passwordProblem } = require('../utils/validate');
const { signup } = require('../controllers/auth.controller');

test('email needs an @ and a dot', () => {
  for (const ok of ['a@b.co', 'first.last@mail.example.com']) assert.ok(isEmail(ok), ok);
  for (const bad of ['g@mail', 'gmail.com', 'a@b.', 'a@.com', 'a b@c.com', { a: 1 }]) assert.ok(!isEmail(bad), String(bad));
});

test('phone needs 10 digits, with or without +91', () => {
  for (const ok of ['9876543210', '+91 9876543210', '+919876543210']) assert.ok(isPhone(ok), ok);
  for (const bad of ['12345', '98765432101', '98765abcde']) assert.ok(!isPhone(bad), bad);
});

test('password rules and leaked password check', async (t) => {
  const leaked = crypto.createHash('sha1').update('Leaked@123').digest('hex').toUpperCase();
  const fetchMock = t.mock.method(global, 'fetch', async () => new Response(`${leaked.slice(5)}:42\r\n`));

  for (const weak of ['123456', 'abcdefgh1', 'abcdefg!', '1234567!', 'a1!', { length: 20 }]) {
    assert.match(await passwordProblem(weak), /at least 8/);
  }
  assert.strictEqual(fetchMock.mock.callCount(), 0);

  assert.match(await passwordProblem('Leaked@123'), /data breach/);
  assert.ok(fetchMock.mock.calls[0].arguments[0].endsWith(`/range/${leaked.slice(0, 5)}`));
  assert.strictEqual(await passwordProblem('Fresh-pass-77'), null);

  fetchMock.mock.mockImplementation(async () => { throw new Error('offline'); });
  assert.strictEqual(await passwordProblem('Leaked@123'), null);
});

test('signup refuses bad details before touching the database', async () => {
  const good = { firstName: 'A', lastName: 'B', email: 'a@b.co', phone: '9876543210', password: '123456', confirmPassword: '123456' };
  const send = async (body) => {
    const out = {};
    const res = { status: (code) => { out.code = code; return res; }, json: (data) => { out.message = data.message; } };
    await signup({ body }, res);
    return out;
  };
  for (const [change, message] of [[{ email: 'g@mail' }, /email/], [{ phone: '12345' }, /10 digits/], [{}, /at least 8/]]) {
    const out = await send({ ...good, ...change });
    assert.strictEqual(out.code, 400);
    assert.match(out.message, message);
  }
});
