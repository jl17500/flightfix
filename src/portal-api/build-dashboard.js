// Shapes the live tables into what the operations dashboard shows. Empty tables arrive as one blank item.
const rows = (name) => $(name).all().map((item) => item.json).filter((row) => row.id !== undefined);
const flights = rows('Load flights');
const bookings = rows('Load bookings');
const seats = rows('Load replacement seats');
const helpCases = rows('Load help cases');
const proposals = rows('Load proposals');

const FINAL = ['rebooked', 'refund_pending'];
const money = (cents) => `$${(Number(cents) / 100).toFixed(2)}`;
const local = (iso, zone) => DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone);
const clock = (dt) => dt.toFormat('h:mm a ZZZZ');
const day = (dt) => dt.toFormat('ccc, LLL d');
const byFlight = Object.fromEntries(flights.map((f) => [f.flight_no, f]));
const byRef = Object.fromEntries(bookings.map((b) => [b.booking_ref, b]));
const nameOf = (ref) => (byRef[ref] ? `${byRef[ref].first_name} ${byRef[ref].last_name}` : ref);

// Replacement flights use the time zones of the flight they replace.
const times = (departsAt, durationMin, flightNo) => {
  const zones = byFlight[flightNo] ?? { origin_tz: 'UTC', destination_tz: 'UTC' };
  const leaves = local(departsAt, zones.origin_tz);
  const lands = local(departsAt, zones.destination_tz).plus({ minutes: durationMin });
  return { leaves, lands };
};

function outcome(b) {
  if (b.recovery_status === 'rebooked') return `${b.replacement_flight} · ${b.confirmation_code}`;
  if (b.recovery_status === 'refund_pending') return `${money(b.refund_cents)} refund recorded, not paid`;
  if (b.recovery_status === 'needs_help') return b.help_reason || 'Asked for help';
  if (b.recovery_status === 'waiting') return 'No choice yet';
  return 'Original booking';
}

const flightList = flights.map((f) => {
  const { leaves, lands } = times(f.departs_at, f.duration_min, f.flight_no);
  const onFlight = bookings.filter((b) => b.flight_no === f.flight_no);
  return {
    flight_no: f.flight_no,
    origin: f.origin,
    destination: f.destination,
    status: f.status,
    reason: f.status_reason || null,
    delay_minutes: Number(f.delay_min) || 0,
    risk_level: f.risk_level || 'normal',
    est_risk_pct: Number(f.est_risk_pct) || 0,
    risk_signal: f.risk_signal || null,
    date: day(leaves),
    departs: `${f.origin} ${clock(leaves)}`,
    arrives: `${f.destination} ${clock(lands)}`,
    departs_at: f.departs_at,
    passengers: onFlight.length,
    resolved: onFlight.filter((b) => FINAL.includes(b.recovery_status)).length,
    needs_help: onFlight.filter((b) => b.recovery_status === 'needs_help').length,
  };
}).sort((a, b) => b.est_risk_pct - a.est_risk_pct || a.departs_at.localeCompare(b.departs_at));

const seatList = seats.map((s) => {
  const { leaves, lands } = times(s.departs_at, s.duration_min, s.replaces_flight);
  return {
    flight_no: s.flight_no,
    replaces_flight: s.replaces_flight,
    date: day(leaves),
    departs: `${s.origin} ${clock(leaves)}`,
    arrives: `${s.destination} ${clock(lands)}`,
    departs_at: s.departs_at,
    seats_left: Number(s.seats_left),
  };
}).sort((a, b) => a.departs_at.localeCompare(b.departs_at));

const passengers = bookings.map((b) => ({
  booking_ref: b.booking_ref,
  name: `${b.first_name} ${b.last_name}`,
  flight_no: b.flight_no,
  recovery_status: b.recovery_status,
  outcome: outcome(b),
  replacement_flight: b.replacement_flight || null,
  confirmation_code: b.confirmation_code || null,
  refund: b.recovery_status === 'refund_pending' ? money(b.refund_cents) : null,
  follow_up: b.follow_up || null,
  link_token: b.link_token,
  notified_at: b.notified_at || null,
  notified_flight: b.notified_flight || null,
  claimed_at: b.claimed_at || null,
  updated_at: b.updatedAt,
})).sort((a, b) => a.booking_ref.localeCompare(b.booking_ref));

const helpQueue = helpCases.map((c) => ({
  id: c.id,
  booking_ref: c.booking_ref,
  name: nameOf(c.booking_ref),
  flight_no: byRef[c.booking_ref]?.flight_no ?? null,
  reason: c.reason,
  note: c.note || null,
  source: c.source,
  status: c.status,
  opened_at: c.createdAt,
})).sort((a, b) => b.opened_at.localeCompare(a.opened_at));

const proposalEvent = (p) => {
  const who = nameOf(p.booking_ref);
  // A claimed rebooking that never reached the booking lost its seat to someone else.
  const status = p.status === 'confirmed' && p.action === 'book' && byRef[p.booking_ref]?.replacement_flight !== p.flight_no ? 'sold_out' : p.status;
  const what = p.action === 'book' ? `rebooking on ${p.flight_no}` : `refund request for ${money(p.amount_cents)}`;
  const titles = {
    open: `Assistant offered ${who} a ${what}`,
    confirmed: p.action === 'book' ? `${who} confirmed ${p.flight_no}` : `${who} requested a ${money(p.amount_cents)} refund`,
    declined: `${who} declined the ${what}`,
    expired: `${who}'s ${what} expired`,
    sold_out: `${p.flight_no} sold out before ${who} confirmed`,
  };
  const types = { open: 'staged', confirmed: p.action === 'book' ? 'rebooked' : 'refund', declined: 'declined', expired: 'expired', sold_out: 'blocked' };
  if (!titles[status]) return null;
  return { time: p.updatedAt, type: types[status], title: titles[status], booking_ref: p.booking_ref, flight_no: byRef[p.booking_ref]?.flight_no ?? null };
};

// Confirmed disruptions start the timeline, so the feed shows why recovery is open.
const flightEvents = flights
  .filter((f) => f.status === 'cancelled' || f.status === 'delayed')
  .map((f) => {
    const onFlight = bookings.filter((b) => b.flight_no === f.flight_no).length;
    const title = f.status === 'cancelled'
      ? `${f.flight_no} cancelled: ${f.status_reason || 'reason pending'} · recovery opened for ${onFlight} passengers`
      : `${f.flight_no} delayed ${Number(f.delay_min) || 0} min: ${f.status_reason || 'reason pending'}`;
    return { time: f.updatedAt, type: f.status === 'cancelled' ? 'cancel' : 'delay', title, booking_ref: null, flight_no: f.flight_no };
  });

// Recovery-link emails, grouped per flight and minute so a batch shows as one entry.
const notifyBatches = Object.values(bookings
  .filter((b) => b.notified_at && b.notified_flight)
  .reduce((acc, b) => {
    const key = `${b.notified_flight}|${b.notified_at.slice(0, 16)}`;
    (acc[key] ??= { time: b.notified_at, flight_no: b.notified_flight, names: [] }).names.push(`${b.first_name} ${b.last_name}`);
    return acc;
  }, {}))
  .map((batch) => ({
    time: batch.time,
    type: 'message',
    title: batch.names.length === 1
      ? `Recovery link emailed to ${batch.names[0]} (${batch.flight_no})`
      : `Recovery links emailed to ${batch.names.length} passengers on ${batch.flight_no}`,
    booking_ref: null,
    flight_no: batch.flight_no,
  }));

const activity = [
  ...flightEvents,
  ...notifyBatches,
  ...proposals.map(proposalEvent).filter(Boolean),
  ...helpCases.map((c) => ({ time: c.createdAt, type: 'help', title: `${nameOf(c.booking_ref)} handed to staff: ${c.reason}`, booking_ref: c.booking_ref, flight_no: byRef[c.booking_ref]?.flight_no ?? null })),
].sort((a, b) => String(b.time ?? '').localeCompare(String(a.time ?? ''))).slice(0, 30);

const count = (status) => passengers.filter((p) => p.recovery_status === status).length;

return [{
  json: {
    generated_at: DateTime.utc().toISO(),
    // Changes whenever the demo data is reloaded.
    data_version: bookings.reduce((oldest, b) => (!oldest || b.createdAt < oldest ? b.createdAt : oldest), null),
    summary: {
      passengers: passengers.length,
      waiting: count('waiting'),
      rebooked: count('rebooked'),
      refund_pending: count('refund_pending'),
      needs_help: count('needs_help'),
      open_help_cases: helpQueue.filter((c) => c.status === 'open').length,
      seats_left: seatList.reduce((total, s) => total + s.seats_left, 0),
      notified: passengers.filter((p) => p.notified_at).length,
    },
    flights: flightList,
    replacement_seats: seatList,
    passengers,
    help_cases: helpQueue,
    activity,
  },
}];
