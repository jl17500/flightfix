// Pairs each Gmail result with the planned message (same order) and stamps the time.
const planned = $('Plan messages').all().map((item) => item.json);
const now = DateTime.utc().toISO();
return $input.all().map((item, index) => {
  const plan = planned[index] ?? {};
  const sent = Boolean(item.json.id) && !item.json.error;
  return { json: { booking_ref: plan.booking_ref, name: plan.name, flight_no: plan.flight_no, sent, error: sent ? null : String(item.json.error?.message ?? item.json.error ?? 'send failed'), notified_at: now } };
});
