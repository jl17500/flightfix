// What the chat page receives. The words come from the assistant. Everything else is written by code from the
// database and the tools that really ran, so a page can show the true status and offer beside any reply.
const checked = $('Check reply').first().json;
const agent = $('Recovery Assistant').first().json;
const booking = $('Load booking for check').first().json;
const offer = $('Mark offer as shown').all().map((item) => item.json).sort((a, b) => b.id - a.id)[0];

const cardNotice = $('Read message').first().json.card_shared
  ? "For your security, I removed that card number from our chat. Please don't share card details here: refunds always go back to your original form of payment.\n\n"
  : '';

const money = (cents) => `$${(Number(cents) / 100).toFixed(2)}`;
const STATUS = {
  rebooked: `Booked on ${booking.replacement_flight}.`,
  refund_pending: `Refund of ${money(booking.refund_cents)} recorded, not paid yet.`,
  needs_help: 'With the airline team. No new flight or refund yet.',
};
const status = offer.id ? 'Nothing has changed yet. Waiting for your YES.' : STATUS[booking.recovery_status] ?? 'Nothing has changed on your booking.';

// One line per tool the assistant ran, from the tool's own result.
const parse = (value) => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return {}; } };
const flights = (count) => (count === 1 ? '1 flight' : `${count} flights`);
const DESCRIBE = {
  get_booking: () => 'Checked your booking',
  get_flight_status: () => 'Checked your flight',
  search_alternatives: (input, result) => {
    const limited = ['arrive_before', 'arrive_after', 'depart_before', 'depart_after'].some((key) => input[key]);
    return `Found ${flights(result.matching_count ?? 0)}${limited ? ' in your time limit' : ''}`;
  },
  get_refund_quote: () => 'Worked out your refund',
  lookup_policy: () => 'Looked up the policy',
  book_replacement_flight: (input, result) => (result.staged ? `Got ${input.flight_no} ready` : `Couldn't set up ${input.flight_no}`),
  request_refund: (input, result) => (result.staged ? 'Got your refund request ready' : "Couldn't set up a refund"),
  create_help_case: (input, result) => (result.ok ? 'Passed this to the airline team' : "Couldn't reach the airline team"),
};
const steps = [];
for (const { action, observation } of agent.intermediateSteps ?? []) {
  const seen = parse(observation);
  const result = parse(Array.isArray(seen) ? seen[0]?.response ?? seen[0] : seen?.response ?? seen) ?? {};
  const step = DESCRIBE[action?.tool]?.(parse(action.toolInput) ?? {}, result);
  if (step && !steps.includes(step)) steps.push(step);
}

return [{
  json: {
    output: cardNotice + checked.output,
    status,
    offer: offer.id ? { action: offer.action, flight_no: offer.flight_no || null, amount: offer.action === 'refund' ? money(offer.amount_cents) : null, summary: offer.summary } : null,
    steps,
  },
}];
