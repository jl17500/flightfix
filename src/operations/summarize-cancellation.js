// What the dashboard needs to show right away.
const plan = $('Plan cancellation').first().json;
return [{ json: { status: 200, response: {
  ok: true,
  flight_no: plan.flight_no,
  status: 'cancelled',
  reason: plan.reason,
  passengers: plan.passengers,
  reopened: plan.reopened,
  replacement_flights: plan.seats.map(({ flight_no, departs_at, seats_left }) => ({ flight_no, departs_at, seats_left })),
  next_step: 'Send recovery links from the Notification Center.',
} } }];
