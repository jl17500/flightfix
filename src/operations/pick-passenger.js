// Hands each audience member their own passenger on the demo flight, then sends them to that passenger's page.
// Random pick among unclaimed passengers. If another phone claims this one first, the workflow picks again.
const APP_URL = 'https://flight-wise-live.lovable.app';
const DEMO_FLIGHT = 'NS612';

const bookings = $('Load race passengers').all().map((item) => item.json).filter((row) => row.booking_ref);
const open = bookings.filter((row) => row.flight_no === DEMO_FLIGHT && !row.claimed_at && ['waiting', 'scheduled'].includes(row.recovery_status));

if (!open.length) {
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Northstar Air</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;background:#f5f7fb;color:#0f1b33;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;text-align:center">
<div><p style="font-size:13px;color:#5b6b86;margin:0 0 8px">Northstar Air &middot; FlightFix demo</p>
<h1 style="font-size:22px;margin:0 0 8px">Every passenger seat is taken</h1>
<p style="margin:0;color:#5b6b86">All ${bookings.filter((row) => row.flight_no === DEMO_FLIGHT).length} passengers on ${DEMO_FLIGHT} already have someone. Watch the big screen!</p></div></body></html>`;
  return [{ json: { full: true, html } }];
}

const pick = open[Math.floor(Math.random() * open.length)];
return [{ json: {
  full: false,
  booking_ref: pick.booking_ref,
  claimed_at: DateTime.utc().toISO(),
  url: `${APP_URL}/recover/${encodeURIComponent(pick.link_token)}`,
} }];
