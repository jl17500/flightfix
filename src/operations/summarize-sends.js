// One response for the dashboard: who got a link, who failed, who was skipped and why.
const results = $('Collect results').all().map((item) => item.json);
const plan = $('Plan messages').first().json;
return [{ json: { status: 200, response: {
  ok: true,
  flight_no: plan.flight_no,
  sent: results.filter((row) => row.sent).map(({ booking_ref, name, notified_at }) => ({ booking_ref, name, notified_at })),
  failed: results.filter((row) => !row.sent).map(({ booking_ref, name, error }) => ({ booking_ref, name, error })),
  skipped: plan.skipped ?? [],
} } }];
