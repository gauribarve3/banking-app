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

// Above this in one day, transfers to other people wait for a manager
const DAILY_TRANSFER_LIMIT = 10000;

// Reserves part of today's limit. Checked and counted in one step, so many transfers at once cannot slip past it.
// Returns false when the transfer needs approval.
exports.reserveDailyLimit = async (userId, amount) => {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  await User.updateOne(
    { _id: userId, 'transferAllowance.day': { $ne: day } },
    { $set: { transferAllowance: { day, used: 0 } } }
  );
  const result = await User.updateOne(
    { _id: userId, 'transferAllowance.day': day, 'transferAllowance.used': { $lte: DAILY_TRANSFER_LIMIT - amount } },
    { $inc: { 'transferAllowance.used': amount } }
  );
  return result.modifiedCount === 1;
};

// Gives the reserved part back when the transfer did not go through
exports.releaseDailyLimit = (userId, amount) =>
  User.updateOne({ _id: userId }, { $inc: { 'transferAllowance.used': -amount } });
