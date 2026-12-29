const User = require('../models/User');

// A fixed deposit stays locked until its end date
exports.isLockedFD = (account) => account.accountType === 'FD' && !(account.maturityDate <= new Date());

// Matches an account that may pay this amount right now: enough money, not frozen, not a locked fixed deposit
const canPay = (accountNumber, amount) => ({
  $elemMatch: {
    accountNumber,
    balance: { $gte: amount },
    isFrozen: { $ne: true },
    $or: [{ accountType: { $ne: 'FD' } }, { maturityDate: { $lte: new Date() } }],
  },
});
exports.canPay = canPay;

// Takes money only if the account can still pay, in one step, so two payments at once cannot overspend.
// Returns false when it cannot.
exports.debit = async (userId, accountNumber, amount) => {
  const result = await User.updateOne(
    { _id: userId, accounts: canPay(accountNumber, amount) },
    { $inc: { 'accounts.$.balance': -amount } }
  );
  return result.modifiedCount === 1;
};
