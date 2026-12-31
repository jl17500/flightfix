// Plans one recovery-link email per eligible passenger on the selected flight.
// Every value that reaches the email comes from the data tables or is escaped.
// Links always open the published app. A request can't choose the address, because the link is the passenger's key.
const APP_URL = 'https://flight-wise-live.lovable.app';
const MAX_RECIPIENTS = 30;

const raw = $('Notify request').first().json.body ?? {};
let body = raw;
if (typeof raw === 'string') { try { body = JSON.parse(raw); } catch { body = {}; } }

const flights = $('Load flights').all().map((item) => item.json).filter((row) => row.flight_no);
const bookings = $('Load bookings').all().map((item) => item.json).filter((row) => row.booking_ref);
const reject = (status, error, message) => [{ json: { send: false, status, response: { ok: false, error, message } } }];

const flightNo = String(body.flight_no ?? '').trim().toUpperCase();
const flight = flights.find((row) => row.flight_no === flightNo);
if (!flight) return reject(404, 'flight_not_found', `No flight ${flightNo || '(missing)'} in today's operations.`);
if (!['cancelled', 'delayed'].includes(flight.status)) return reject(409, 'nothing_to_notify', `${flight.flight_no} is ${flight.status}. Recovery links go out only for cancelled or delayed flights.`);

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const defaultMessage = flight.status === 'cancelled'
  ? `Your Northstar Air flight ${flight.flight_no} from ${flight.origin} to ${flight.destination} has been cancelled (${flight.status_reason || 'operational reasons'}). Choose a replacement flight or request a refund from your private recovery page.`
  : `Your Northstar Air flight ${flight.flight_no} from ${flight.origin} to ${flight.destination} is delayed by about ${Number(flight.delay_min) || 0} minutes (${flight.status_reason || 'operational reasons'}). See your updated times on your private page.`;
const message = String(body.message ?? '').trim().slice(0, 1000) || defaultMessage;

// Who gets a link: passengers on this flight still waiting for an outcome (or, for a delay, still travelling).
const openStatuses = flight.status === 'cancelled' ? ['waiting', 'needs_help'] : ['scheduled', 'waiting', 'needs_help'];
const onlyRefs = Array.isArray(body.booking_refs) ? body.booking_refs.map((ref) => String(ref).toUpperCase()) : null;
const resend = body.resend === true;

const skipped = [];
const recipients = [];
for (const booking of bookings.filter((row) => row.flight_no === flight.flight_no).sort((a, b) => a.booking_ref.localeCompare(b.booking_ref))) {
  const name = `${booking.first_name} ${booking.last_name}`;
  if (onlyRefs && !onlyRefs.includes(booking.booking_ref)) continue;
  if (!booking.email) { skipped.push({ booking_ref: booking.booking_ref, name, reason: 'no email on file' }); continue; }
  if (!openStatuses.includes(booking.recovery_status)) { skipped.push({ booking_ref: booking.booking_ref, name, reason: `already ${booking.recovery_status.replace('_', ' ')}` }); continue; }
  if (!resend && booking.notified_flight === flight.flight_no) { skipped.push({ booking_ref: booking.booking_ref, name, reason: 'already notified' }); continue; }
  if (recipients.length >= MAX_RECIPIENTS) { skipped.push({ booking_ref: booking.booking_ref, name, reason: 'batch limit' }); continue; }
  recipients.push({ booking, name });
}

if (!recipients.length) {
  return [{ json: { send: false, status: 200, response: { ok: true, flight_no: flight.flight_no, sent: [], failed: [], skipped, message: 'No one on this flight needs a new link.' } } }];
}

const subject = flight.status === 'cancelled'
  ? `Northstar Air: ${flight.flight_no} is cancelled. Choose your next step`
  : `Northstar Air: ${flight.flight_no} is delayed`;

return recipients.map(({ booking, name }) => {
  const link = `${APP_URL}/recover/${encodeURIComponent(booking.link_token)}`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#0f1b33;line-height:1.5">
  <p style="font-size:13px;color:#5b6b86;margin:0 0 16px">Northstar Air &middot; Flight update</p>
  <p>Hi ${escapeHtml(booking.first_name)},</p>
  <p>${escapeHtml(message).replace(/\n/g, '<br>')}</p>
  <p style="margin:24px 0"><a href="${link}" style="background:#0a6bfa;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block">Open my recovery options</a></p>
  <p style="font-size:13px;color:#5b6b86">This link is private to booking ${escapeHtml(booking.booking_ref)}. Nothing changes until you confirm it yourself.</p>
  <p>Northstar Air</p>
  <p style="font-size:11px;color:#8a97ad;border-top:1px solid #e3e8f0;padding-top:12px">Demo message from FlightFix, a class project. Synthetic data only, no real tickets.</p>
</div>`;
  return { json: { send: true, booking_ref: booking.booking_ref, name, to: booking.email, subject, html, link, flight_no: flight.flight_no, skipped } };
});
