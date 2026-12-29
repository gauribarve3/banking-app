// Needs a database: set TEST_MONGO_URI (CI provides one). Skipped otherwise.
const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const User = require('../models/User');
const { debit } = require('../utils/balance');
const DataConsent = require('../models/DataConsent');
const Transaction = require('../models/Transaction');
const { requestLimitIncreaseConsent, repayCreditCard } = require('../controllers/customer.controller');
const { unfreezeCreditCard } = require('../controllers/employee.controller');

test('ten payments at once cannot overspend', { skip: !process.env.TEST_MONGO_URI }, async () => {
  await mongoose.connect(process.env.TEST_MONGO_URI);
  const _id = new mongoose.Types.ObjectId();
  try {
    await User.collection.insertOne({ _id, email: `${_id}@test.local`, accounts: [{ accountNumber: 'T1', balance: 500 }] });
    const results = await Promise.all(Array.from({ length: 10 }, () => debit(_id, 'T1', 100)));
    assert.strictEqual(results.filter(Boolean).length, 5);
    assert.strictEqual((await User.collection.findOne({ _id })).accounts[0].balance, 0);
  } finally {
    await User.collection.deleteOne({ _id });
    await mongoose.disconnect();
  }
});

test('a card limit can only be raised once', { skip: !process.env.TEST_MONGO_URI }, async () => {
  await mongoose.connect(process.env.TEST_MONGO_URI);
  const _id = new mongoose.Types.ObjectId();
  const raise = async () => {
    let code = 200;
    const res = { status: (c) => { code = c; return res; }, json: () => {} };
    await requestLimitIncreaseConsent({ user: { _id }, body: { action: 'grant' } }, res);
    return code;
  };
  try {
    await User.collection.insertOne({ _id, email: `${_id}@test.local`, creditCard: { status: 'active', cardLimit: 10000, availableLimit: 4000 } });
    const codes = await Promise.all(Array.from({ length: 5 }, raise));
    assert.deepStrictEqual(codes.sort(), [200, 400, 400, 400, 400]);
    const { creditCard } = await User.collection.findOne({ _id });
    assert.strictEqual(creditCard.cardLimit, 25000);
    assert.strictEqual(creditCard.availableLimit, 19000);
    assert.strictEqual(await DataConsent.countDocuments({ customerId: _id }), 1);
  } finally {
    await User.collection.deleteOne({ _id });
    await DataConsent.deleteMany({ customerId: _id });
    await mongoose.disconnect();
  }
});

test("only the customer's own manager can unfreeze a card, and the debt stays", { skip: !process.env.TEST_MONGO_URI }, async () => {
  await mongoose.connect(process.env.TEST_MONGO_URI);
  const [_id, manager, stranger] = Array.from({ length: 3 }, () => new mongoose.Types.ObjectId());
  const unfreeze = async (employeeId) => {
    let code = 200;
    const res = { status: (c) => { code = c; return res; }, json: () => {} };
    await unfreezeCreditCard({ user: { _id: employeeId }, params: { customerId: _id } }, res);
    return code;
  };
  try {
    await User.collection.insertOne({ _id, email: `${_id}@test.local`, assignedEmployeeId: manager, creditCard: { status: 'frozen', outstandingAmount: 9000 } });
    assert.strictEqual(await unfreeze(stranger), 404);
    assert.strictEqual(await unfreeze(manager), 200);
    assert.strictEqual(await unfreeze(manager), 404);
    const { creditCard } = await User.collection.findOne({ _id });
    assert.deepStrictEqual(creditCard, { status: 'active', outstandingAmount: 9000 });
  } finally {
    await User.collection.deleteOne({ _id });
    await mongoose.disconnect();
  }
});

test('frozen accounts and locked fixed deposits cannot pay', { skip: !process.env.TEST_MONGO_URI }, async () => {
  await mongoose.connect(process.env.TEST_MONGO_URI);
  const _id = new mongoose.Types.ObjectId();
  const day = 24 * 60 * 60 * 1000;
  const repay = async (sourceAccountNum) => {
    let code = 200;
    const res = { status: (c) => { code = c; return res; }, json: () => {} };
    await repayCreditCard({ user: { _id }, body: { amount: 100, sourceAccountNum } }, res);
    return code;
  };
  try {
    await User.collection.insertOne({
      _id,
      email: `${_id}@test.local`,
      accounts: [
        { accountNumber: 'P1', accountType: 'Savings', balance: 500 },
        { accountNumber: 'P2', accountType: 'Savings', balance: 500, isFrozen: true },
        { accountNumber: 'P3', accountType: 'FD', balance: 500, maturityDate: new Date(Date.now() + day) },
        { accountNumber: 'P4', accountType: 'FD', balance: 500, maturityDate: new Date(Date.now() - day) },
      ],
      creditCard: { status: 'active', cardLimit: 1000, availableLimit: 700, outstandingAmount: 300, dueDate: new Date(Date.now() + day) },
    });
    const paid = [];
    for (const n of ['P1', 'P2', 'P3', 'P4']) paid.push(await debit(_id, n, 100));
    assert.deepStrictEqual(paid, [true, false, false, true]);

    assert.strictEqual(await repay('P2'), 403);
    assert.strictEqual(await repay('P3'), 403);
    assert.strictEqual(await repay('P1'), 200);
    const user = await User.collection.findOne({ _id });
    assert.deepStrictEqual(user.accounts.map((a) => a.balance), [300, 500, 500, 400]);
    assert.strictEqual(user.creditCard.outstandingAmount, 200);
    assert.strictEqual(user.creditCard.availableLimit, 800);
  } finally {
    await User.collection.deleteOne({ _id });
    await Transaction.deleteMany({ senderUserId: _id });
    await mongoose.disconnect();
  }
});
