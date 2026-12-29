const test = require('node:test');
const assert = require('node:assert');
const User = require('../models/User');
const { applyForCreditCard } = require('../controllers/customer.controller');

// Approving an application issues a fresh card with no debt, so a card in use must not be able to re-apply
test('only customers without a card can apply for one', async (t) => {
  for (const [status, expected] of [['frozen', 400], ['active', 400], ['applied', 400], ['eligible', 200], ['rejected', 200]]) {
    const user = new User({
      accounts: [{ accountType: 'Savings', accountNumber: '1', balance: 60000 }],
      creditCard: { status, outstandingAmount: 9000 },
    });
    user.save = async () => user;
    t.mock.method(User, 'findById', async () => user);
    let code = 200;
    const res = { status: (c) => { code = c; return res; }, json: () => {} };
    await applyForCreditCard({ user: { _id: user._id } }, res);
    assert.strictEqual(code, expected, status);
    assert.strictEqual(user.creditCard.status, expected === 200 ? 'applied' : status);
    if (expected === 400) assert.strictEqual(user.creditCard.outstandingAmount, 9000);
  }
});
