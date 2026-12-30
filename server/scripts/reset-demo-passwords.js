// Gives every demo account a new random password without touching any other data.
// Run: npm run reset-demo   (uses MONGO_URI from server/.env)
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
require('dotenv').config();
const User = require('../models/User');

const demo = ['admin@vaultbank.com', 'james@vaultbank.com', 'maria@vaultbank.com',
  ...['alice', 'bob', 'carol', 'david', 'eva', 'frank', 'grace', 'henry'].map((n) => `${n}@email.com`)];

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const password = crypto.randomBytes(12).toString('base64url');
  const result = await User.updateMany(
    { email: { $in: demo } },
    { $set: { password: await bcrypt.hash(password, 10) }, $inc: { tokenVersion: 1 } }
  );
  console.log(`Updated ${result.modifiedCount} demo accounts. New password: ${password}`);
  await mongoose.disconnect();
})().catch((err) => { console.error(err.message); process.exit(1); });
