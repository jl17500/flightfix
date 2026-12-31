// 14 CFR 260.6(a)(2)(iii): a refund is due when the passenger never answers and the replacement flight leaves without them.
// Delayed flights are skipped: the tables don't say who boarded.
const flights = $('Load flights').all().map((item) => item.json);
const seats = $('Load replacement seats').all().map((item) => item.json);
const bookings = $('Load bookings').all().map((item) => item.json);
const now = DateTime.utc();
const time = (iso) => DateTime.fromISO(iso, { zone: 'utc' });

const due = new Map();
for (const flight of flights.filter((row) => row.status === 'cancelled')) {
  // Never before the original departure: until then, a cancellation may still be adding replacements.
  const departures = [flight, ...seats.filter((row) => row.replaces_flight === flight.flight_no)].map((row) => time(row.departs_at));
  if (DateTime.max(...departures) <= now) due.set(flight.flight_no, flight);
}

return bookings
  .filter((row) => due.has(row.flight_no) && !['rebooked', 'refund_pending'].includes(row.recovery_status))
  .map((row) => ({
    json: {
      booking_ref: row.booking_ref,
      status_seen: row.recovery_status, // recorded only if nothing changed since this read; otherwise the next run looks again
      refund_cents: Number(row.base_cents) + Number(row.tax_cents),
      follow_up: row.follow_up || row.help_reason || '', // an open request for a person stays open
    },
  }));
