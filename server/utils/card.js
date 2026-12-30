const DAY = 24 * 60 * 60 * 1000;
const MONTHLY_RATE = 0.02;

const round2 = (n) => Math.round(n * 100) / 100;
exports.round2 = round2;

// Adds interest for each full day past the due date that has not been charged yet,
// so interest the customer already paid does not come back. Returns null if nothing is new.
exports.newInterest = (card, now = new Date()) => {
  if (card.status !== 'active' || !(card.outstandingAmount > 0) || !card.dueDate) return null;
  const from = Math.max(new Date(card.dueDate).getTime(), card.interestUpdatedAt ? new Date(card.interestUpdatedAt).getTime() : 0);
  const days = Math.floor((now.getTime() - from) / DAY);
  if (days < 1) return null;
  const already = card.interestUpdatedAt ? card.interestAccrued || 0 : 0;
  return {
    interestAccrued: round2(already + card.outstandingAmount * MONTHLY_RATE * (days / 30)),
    interestUpdatedAt: new Date(from + days * DAY),
  };
};
