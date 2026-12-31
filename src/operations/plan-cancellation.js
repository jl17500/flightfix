// Validates a cancellation from the operations dashboard and plans the follow-up writes.
// Replacement inventory is demo data: three later same-route Northstar flights.
const raw = $('Cancel request').first().json.body ?? {};
let body = raw;
if (typeof raw === 'string') { try { body = JSON.parse(raw); } catch { body = {}; } }

const flights = $('Load flights for cancel').all().map((item) => item.json).filter((row) => row.flight_no);
const seats = $('Load seats for cancel').all().map((item) => item.json).filter((row) => row.flight_no);
const bookings = $('Load bookings for cancel').all().map((item) => item.json).filter((row) => row.booking_ref);
const reject = (status, error, message) => [{ json: { valid: false, status, response: { ok: false, error, message } } }];

const flightNo = String(body.flight_no ?? '').trim().toUpperCase();
const flight = flights.find((row) => row.flight_no === flightNo);
if (!flight) return reject(404, 'flight_not_found', `No flight ${flightNo || '(missing)'} in today's operations.`);
if (flight.status === 'cancelled') return reject(409, 'already_cancelled', `${flight.flight_no} is already cancelled.`);

const reason = String(body.reason ?? '').replace(/[<>]/g, '').trim().slice(0, 80) || 'Operational disruption';

// Next free flight numbers after this one, e.g. NS612 -> NS614, NS616, NS618.
const taken = new Set([...flights, ...seats].map((row) => row.flight_no));
const base = Number(flight.flight_no.replace(/\D/g, ''));
const numbers = [];
for (let n = base + 2; numbers.length < 3 && n < base + 60; n += 2) {
  const candidate = `NS${n}`;
  if (!taken.has(candidate)) numbers.push(candidate);
}
const departs = DateTime.fromISO(flight.departs_at, { zone: 'utc' });
const offsets = [{ hours: 3 }, { hours: 6 }, { days: 1 }];
const seatCounts = [6, 4, 12]; // fewer seats than passengers on purpose: the earliest flight sells out first
const newSeats = numbers.map((flight_no, index) => ({
  flight_no,
  replaces_flight: flight.flight_no,
  origin: flight.origin,
  destination: flight.destination,
  departs_at: departs.plus(offsets[index]).toISO({ suppressMilliseconds: true }),
  duration_min: Number(flight.duration_min) || 120,
  seats_left: seatCounts[index],
}));

const onFlight = bookings.filter((row) => row.flight_no === flight.flight_no);
return [{ json: {
  valid: true,
  flight_no: flight.flight_no,
  reason,
  previous_status: flight.status,
  passengers: onFlight.length,
  reopened: onFlight.filter((row) => row.recovery_status === 'scheduled').length,
  seats: newSeats,
} }];
