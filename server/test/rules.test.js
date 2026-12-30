const test = require('node:test');
const assert = require('node:assert');
const { newInterest } = require('../utils/card');
const { dayRange, addMonths } = require('../utils/dates');
const { toAmount } = require('../utils/validate');

const day = (n) => new Date(Date.UTC(2026, 0, n));

test('card interest is charged once per overdue day and paid interest stays paid', () => {
  const card = { status: 'active', outstandingAmount: 3000, interestAccrued: 0, dueDate: day(1) };
  assert.strictEqual(newInterest(card, day(1)), null);
  Object.assign(card, newInterest(card, day(11)));
  assert.strictEqual(card.interestAccrued, 20); // 10 days of 2% a month
  assert.strictEqual(newInterest(card, day(11)), null);
  card.interestAccrued = 0; // paid
  assert.strictEqual(newInterest(card, day(11)), null);
  assert.strictEqual(newInterest(card, day(12)).interestAccrued, 2);
  assert.strictEqual(newInterest({ ...card, outstandingAmount: 0 }, day(40)), null);
});

test('monthly payments keep to the end of short months', () => {
  assert.strictEqual(addMonths(new Date('2026-01-31T00:00:00Z'), 1).toISOString().slice(0, 10), '2026-02-28');
  assert.strictEqual(addMonths(new Date('2026-12-15T00:00:00Z'), 1).toISOString().slice(0, 10), '2027-01-15');
});

test('a chosen day covers midnight to midnight in India', () => {
  const { $gte, $lte } = dayRange('2026-12-30', '2026-12-30');
  assert.strictEqual($gte.toISOString(), '2026-12-29T18:30:00.000Z');
  assert.strictEqual($lte.toISOString(), '2026-12-30T18:29:59.999Z');
});

test('amounts are positive and in whole paise', () => {
  assert.deepStrictEqual(['10.005', 5, '0.001', '-3', 'abc', 'Infinity', undefined].map(toAmount), [10.01, 5, null, null, null, null, null]);
});
