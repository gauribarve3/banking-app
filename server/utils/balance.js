const User = require('../models/User');

// Takes money only if it is still there, in one step, so two payments at once cannot overspend.
// Returns false when the balance is too low.
exports.debit = async (userId, accountNumber, amount) => {
  const result = await User.updateOne(
    { _id: userId, accounts: { $elemMatch: { accountNumber, balance: { $gte: amount } } } },
    { $inc: { 'accounts.$.balance': -amount } }
  );
  return result.modifiedCount === 1;
};
