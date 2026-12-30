const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.JWT_SECRET = 'test-only';
const { server } = require('../server');
const User = require('../models/User');
const Branch = require('../models/Branch');
const Mandate = require('../models/Mandate');
const Message = require('../models/Message');
const DataConsent = require('../models/DataConsent');
const Transaction = require('../models/Transaction');
const { processMandates } = require('../cron/mandateProcessor');

test('a customer, a manager and an admin can do their whole job', { skip: !process.env.TEST_MONGO_URI }, async (t) => {
  await mongoose.connect(process.env.TEST_MONGO_URI);
  await new Promise((done) => server.listen(0, done));
  const url = `http://localhost:${server.address().port}`;
  const realFetch = fetch;
  t.mock.method(global, 'fetch', (to, options) => (String(to).startsWith(url) ? realFetch(to, options) : Promise.resolve(new Response(''))));

  const call = async (token, method, path, body) => {
    const res = await fetch(`${url}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return { code: res.status, ...(await res.json()) };
  };
  const ok = async (...args) => {
    const res = await call(...args);
    assert.ok(res.success, `${args[1]} ${args[2]}: ${res.code} ${res.message}`);
    assert.ok(!JSON.stringify(res).includes('$2a$'), `${args[2]} must not reveal a password hash`);
    return res;
  };

  try {
    const pass = 'Journey-pass-7';
    await User.create({ firstName: 'Ada', lastName: 'Admin', email: 'ada@journey.test', role: 'admin', password: await bcrypt.hash(pass, 4) });
    const login = async (email) => (await ok(null, 'POST', '/auth/login', { email, password: pass })).token;
    const admin = await login('ada@journey.test');

    const { branch } = await ok(admin, 'POST', '/admin/branches', { name: 'Pune', code: 'jny-1' });
    const { employee } = await ok(admin, 'POST', '/admin/employees', { firstName: 'Mina', lastName: 'Boss', email: 'mina@journey.test', password: pass, assignedBranchId: branch._id, salary: '91000' });
    assert.strictEqual(employee.salary, 91000);
    const manager = await login('mina@journey.test');

    const join = (firstName) => ok(null, 'POST', '/auth/signup', { firstName, lastName: 'Test', email: `${firstName}@journey.test`, password: pass, confirmPassword: pass });
    const { token: riya, user } = await join('riya');
    const { user: dev } = await join('dev');
    assert.strictEqual(user.vpa, 'riya.test@vaultbank');
    await ok(riya, 'PATCH', '/customer/assign-manager', { employeeId: employee._id });
    const from = user.accounts[0].accountNumber;
    const to = dev.accounts[0].accountNumber;

    // Deposit, approved by the manager
    const deposit = await ok(riya, 'POST', '/customer/deposit', { accountNum: from, amount: 90000, depositDate: '2026-12-30', depositLocation: 'Pune', sourceOfFunds: 'Salary' });
    await ok(manager, 'GET', '/employee/pending');
    assert.match((await ok(manager, 'PATCH', `/employee/transactions/${deposit.transaction._id}`, { action: 'approve' })).message, /approved/);

    // Transfer that waits, is checked and rejected
    const send = (amount) => ok(riya, 'POST', '/customer/transfer', { fromAccountNum: from, toAccountNum: to, amount, fraudAcknowledged: true, acknowledgementText: 'I UNDERSTAND' });
    assert.strictEqual((await send(2000)).transaction.status, 'completed');
    const large = await send(20000);
    assert.strictEqual(large.transaction.status, 'pending');
    assert.strictEqual((await ok(manager, 'GET', `/employee/transactions/${large.transaction._id}/risk-context`)).riskMetrics.txCount30Days, 1);
    assert.match((await ok(manager, 'PATCH', `/employee/transactions/${large.transaction._id}`, { action: 'reject', rejectionReason: 'No' })).message, /rejected/);

    // Card: apply, approve, spend past the limit at the same moment, repay
    assert.strictEqual((await ok(riya, 'GET', '/customer/accounts')).creditCard.status, 'eligible');
    await ok(riya, 'POST', '/customer/credit-card/apply');
    await ok(manager, 'GET', '/employee/credit-cards/pending');
    await ok(manager, 'PATCH', `/employee/credit-cards/${user._id}/resolve`, { action: 'approve' });
    const spends = await Promise.all([1, 2, 3].map(() => call(riya, 'POST', '/customer/credit-card/spend', { amount: 6000, merchant: 'Shop' })));
    assert.strictEqual(spends.filter((s) => s.success).length, 1);

    // Ten days late: the interest is charged once, and once paid it does not come back
    await User.updateOne({ _id: user._id }, { $set: { 'creditCard.dueDate': new Date(Date.now() - 10.5 * 86400000) } });
    assert.strictEqual((await ok(riya, 'GET', '/customer/accounts')).creditCard.interestAccrued, 40);
    await ok(riya, 'POST', '/customer/credit-card/pay', { amount: 40, sourceAccountNum: from });
    assert.strictEqual((await ok(riya, 'GET', '/customer/accounts')).creditCard.interestAccrued, 0);
    const paid = await ok(riya, 'POST', '/customer/credit-card/pay', { amount: 6000, sourceAccountNum: from });
    assert.strictEqual(paid.creditCard.outstandingAmount, 0);
    assert.strictEqual(paid.creditCard.availableLimit, 10000);

    // Fixed deposit: money goes in once and nobody can add more
    const { fdAccount } = await ok(riya, 'POST', '/customer/fd/create', { sourceAccountNumber: from, amount: 10000, tenureMonths: 12 });
    assert.strictEqual((await call(riya, 'POST', '/customer/transfer', { fromAccountNum: from, toAccountNum: fdAccount.accountNumber, amount: 5, fraudAcknowledged: true, acknowledgementText: 'I UNDERSTAND' })).code, 400);

    // A payment that is due is taken once, even if two servers run it together
    await ok(riya, 'POST', '/customer/mandates', { customerAccountNum: from, merchantName: 'Netflix', amount: 500, nextDeductionDate: new Date().toISOString().slice(0, 10), category: 'subscription' });
    await Promise.all([processMandates(), processMandates()]);
    const { mandates } = await ok(riya, 'GET', '/customer/mandates');
    assert.strictEqual(mandates[0].totalDeducted, 500);
    assert.strictEqual((await ok(riya, 'GET', '/customer/accounts')).accounts[0].balance, 90000 - 2000 - 40 - 6000 - 10000 - 500);
    const { monthlySummary } = await ok(riya, 'GET', '/customer/transactions/summary');
    const [spent] = Object.values(monthlySummary);
    assert.deepStrictEqual([spent.Subscriptions, spent.Investments], [500, 10000]);

    // Messages and consent
    const { data: message } = await ok(riya, 'POST', '/customer/messages', { messageText: 'Hello' });
    await ok(manager, 'PATCH', `/employee/messages/${message._id}/reply`, { replyText: 'Hi' });
    assert.strictEqual((await ok(riya, 'GET', '/customer/messages')).messages[0].replyText, 'Hi');
    assert.strictEqual((await ok(manager, 'GET', `/employee/customers/${user._id}/ledger`)).consentGranted, false);
    const { consent } = await ok(manager, 'POST', `/employee/customers/${user._id}/consent-request`);
    assert.strictEqual((await ok(riya, 'POST', `/customer/consents/${consent._id}/respond`, { action: 'grant' })).message, 'Consent granted.');
    assert.ok((await ok(manager, 'GET', `/employee/customers/${user._id}/ledger`)).transactions.length > 0);

    // Every remaining page loads, and only for the right role
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    assert.ok((await ok(riya, 'GET', `/customer/transactions?startDate=${today}&endDate=${today}`)).transactions.length > 0);
    await ok(riya, 'PATCH', '/customer/profile', { phone: '9876543210', address: 'Pune' });
    for (const path of ['/customer/profile', '/customer/managers', '/customer/consents', '/users/resolve?vpa=dev.test@vaultbank']) await ok(riya, 'GET', path);
    for (const path of ['/employee/customers', '/employee/messages', '/employee/credit-cards/overview']) await ok(manager, 'GET', path);
    for (const path of ['/admin/employees', '/admin/branches', '/admin/customers', '/admin/transactions']) await ok(admin, 'GET', path);
    const { analytics } = await ok(admin, 'GET', '/admin/analytics');
    assert.ok(analytics.totalVolume > 0 && analytics.branchLiquidity.length > 0);
    for (const path of ['/employee/customers', '/admin/customers']) assert.strictEqual((await call(riya, 'GET', path)).code, 403);
    await ok(admin, 'DELETE', `/admin/employees/${employee._id}`);
    assert.strictEqual((await call(manager, 'GET', '/employee/customers')).code, 403);
  } finally {
    const people = (await User.find({ email: /@journey\.test$/ })).map((u) => u._id);
    await Transaction.deleteMany({ $or: [{ senderUserId: { $in: people } }, { receiverUserId: { $in: people } }] });
    await Mandate.deleteMany({ customerUserId: { $in: people } });
    await Message.deleteMany({ senderUserId: { $in: people } });
    await DataConsent.deleteMany({ customerId: { $in: people } });
    await User.deleteMany({ _id: { $in: people } });
    await Branch.deleteMany({ code: 'JNY-1' });
    server.close();
    await mongoose.disconnect();
  }
});
