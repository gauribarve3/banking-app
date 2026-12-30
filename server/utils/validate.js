const crypto = require('crypto');

// Keep in step with client/src/utils/validation.js
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PHONE = /^(\+91[ -]?)?\d{10}$/;
const PASSWORD = /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,}$/;

exports.isEmail = (email) => typeof email === 'string' && EMAIL.test(email);
exports.isPhone = (phone) => PHONE.test(phone);

// Have I Been Pwned: only the first 5 characters of the hash leave this server, never the password
const isLeaked = async (password) => {
  const hash = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok && (await res.text()).includes(hash.slice(5));
  } catch (error) {
    // Their outage must not stop our sign-ups; the strength rule still applies
    console.error('Leaked password check unavailable:', error.message);
    return false;
  }
};

// Returns what is wrong with a new password, or null if it is fine
exports.passwordProblem = async (password) => {
  if (typeof password !== 'string' || !PASSWORD.test(password)) {
    return 'Password must be at least 8 characters and include a letter, a number and a special character.';
  }
  if (await isLeaked(password)) {
    return 'This password has appeared in a known data breach. Please choose a different one.';
  }
  return null;
};

// A positive amount in rupees and whole paise, or null
exports.toAmount = (value) => {
  const amount = Math.round(parseFloat(value) * 100) / 100;
  return Number.isFinite(amount) && amount > 0 ? amount : null;
};
