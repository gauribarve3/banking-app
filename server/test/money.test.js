// Needs a database: set TEST_MONGO_URI (CI provides one). Skipped otherwise.
const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const User = require('../models/User');
const { debit } = require('../utils/balance');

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
