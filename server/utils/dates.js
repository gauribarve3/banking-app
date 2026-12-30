// Filter for createdAt from two 'YYYY-MM-DD' days, both counted in Indian time
exports.dayRange = (startDate, endDate) => ({
  ...(startDate && { $gte: new Date(`${startDate}T00:00:00+05:30`) }),
  ...(endDate && { $lte: new Date(`${endDate}T23:59:59.999+05:30`) }),
});

// Same day in a later month, or that month's last day if it is shorter (31 Jan -> 28 Feb)
exports.addMonths = (date, months) => {
  const next = new Date(date);
  const day = next.getUTCDate();
  next.setUTCMonth(next.getUTCMonth() + months);
  if (next.getUTCDate() !== day) next.setUTCDate(0);
  return next;
};
