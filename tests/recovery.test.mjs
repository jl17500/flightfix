import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, booking, seatsLeft, offers, openChat, offerFlight, offerRefund, only } from './helpers.mjs';
import { everyInterleaving } from './runner.mjs';

/** Each passenger asks for the flight in their own chat, ready to say YES. */
const openChats = (world, refs, flight) => refs.map((booking_ref) => {
  const say = openChat(world, booking_ref);
  say(flight);
  return { booking_ref, session_id: say.sessionId };
});

test('Demo Reset loads 12 flights, 44 passengers and 6 replacement flights', () => {
  const world = demo({ cancel: false });
  assert.equal(world.rows('flights').length, 12);
  assert.equal(world.rows('bookings').length, 44);
  assert.equal(world.rows('replacement_seats').length, 6);
});

test('Cancelling a flight opens recovery for its 30 passengers and adds 22 seats', () => {
  const world = demo();
  const onFlight = world.rows('bookings').filter((row) => row.flight_no === 'NS612');
  assert.equal(onFlight.length, 30);
  assert.ok(onFlight.every((row) => row.recovery_status === 'waiting'));
  assert.deepEqual(['NS614', 'NS616', 'NS618'].map((f) => seatsLeft(world, f)), [6, 4, 12]);
});

test('An offer books nothing until the passenger says YES', () => {
  const world = demo({ agent: offerFlight('NS614') });
  const say = openChat(world, 'FX1601');
  assert.match(say('the first one'), /Reply YES/);
  assert.equal(booking(world, 'FX1601').recovery_status, 'waiting');
  assert.equal(seatsLeft(world, 'NS614'), 6);

  assert.match(say('YES'), /^Confirmed\. You're booked on NS614/);
  assert.equal(booking(world, 'FX1601').recovery_status, 'rebooked');
  assert.equal(seatsLeft(world, 'NS614'), 5);
  assert.equal(world.outbox.length, 1);
});

test('NO withdraws the offer and changes nothing', () => {
  const world = demo({ agent: offerFlight('NS614') });
  const say = openChat(world, 'FX1601');
  say('the first one');
  assert.match(say('no thanks'), /nothing was changed/);
  assert.equal(offers(world, 'FX1601')[0].status, 'declined');
  assert.equal(seatsLeft(world, 'NS614'), 6);
});

test('A YES after 10 minutes books nothing', () => {
  const world = demo({ agent: offerFlight('NS614') });
  const say = openChat(world, 'FX1601');
  say('the first one');
  world.setNow('2026-10-15T22:55:00Z');
  assert.match(say('yes'), /expired/);
  assert.equal(booking(world, 'FX1601').recovery_status, 'waiting');
});

test('A refund is computed in code and recorded as a request, not a payment', () => {
  const world = demo({ agent: offerRefund });
  const say = openChat(world, 'FX1601');
  say('refund me');
  assert.match(say('yes'), /\$228\.50 is submitted .* no money has been paid yet/);
  assert.equal(booking(world, 'FX1601').recovery_status, 'refund_pending');
  assert.equal(booking(world, 'FX1601').refund_cents, 18900 + 3950);
});

test('DOT rule: a 3.5-hour delay opens a refund, a 1-hour delay does not', () => {
  const world = demo({ agent: offerRefund });
  assert.match(openChat(world, 'FX1701')('refund me'), /Refund owed under US DOT rules/);
  assert.match(openChat(world, 'FX1101')('refund me'), /domestic delay reaches 3 hours/);
  assert.equal(offers(world, 'FX1101').length, 0);
});

test('The agent has no tool that commits, and cannot choose the booking', () => {
  const world = demo({
    agent: ({ callTool }) => {
      callTool('book_replacement_flight', { flight_no: 'NS614', booking_ref: 'FX1602', action: 'commit' });
      return { output: 'Ready for you to confirm.' };
    },
  });
  openChat(world, 'FX1601')('book my friend FX1602');
  assert.equal(offers(world, 'FX1602').length, 0);
  assert.equal(offers(world, 'FX1601')[0].status, 'open');
  const actions = world.workflows['recovery-assistant'].nodes.filter((n) => n.type.endsWith('toolWorkflow')).map((n) => n.parameters.workflowInputs.value.action);
  assert.ok(!actions.includes('commit'));
});

for (const [claim, text] of [
  ['a booking that is not recorded', "You're booked on NS614!"],
  ['a refund that was never paid', 'Your refund has been processed.'],
  ['an amount the database does not hold', 'You will get $1,000.00 back.'],
  ['a flight that does not exist', 'NS999 has seats.'],
]) {
  test(`The reply check blocks ${claim}`, () => {
    const world = demo({ agent: () => ({ output: text }) });
    const reply = openChat(world, 'FX1601')('hello?');
    assert.notEqual(reply, text);
    assert.match(reply, /Nothing has been changed/);
    assert.equal(world.rows('guardrail_log').length, 1);
  });
}

test('Two passengers, one seat: exactly one is booked, in every order the steps can run', () => {
  const world = demo({ agent: offerFlight('NS236') }); // NS236 has a single seat
  const chats = openChats(world, ['FX1001', 'FX1002'], 'NS236');
  const orders = everyInterleaving(world,
    () => chats.map((input) => world.start('recovery-backend', { input: { action: 'commit', ...input } })),
    (after) => {
      const booked = after.rows('bookings').filter((row) => row.replacement_flight === 'NS236');
      assert.equal(booked.length, 1);
      assert.equal(seatsLeft(after, 'NS236'), 0);
    }, only('FX1001', 'FX1002'));
  assert.ok(orders > 1000, `only ${orders} orders tried`);
});

test('Nobody is told "sold out" while seats remain, in every order the steps can run', () => {
  const world = demo({ agent: offerFlight('NS614') }); // NS614 has six seats
  const chats = openChats(world, ['FX1601', 'FX1602'], 'NS614');
  everyInterleaving(world,
    () => chats.map((input) => world.start('recovery-backend', { input: { action: 'commit', ...input } })),
    (after, results, order) => {
      assert.deepEqual(results.map((r) => r.items.at(-1).ok), [true, true], `order ${order.join('')}`);
      assert.equal(seatsLeft(after, 'NS614'), 4);
    }, only('FX1601', 'FX1602'));
});

test('Two phones scanning the QR code never become the same passenger', () => {
  const world = demo();
  const open = world.rows('bookings').filter((row) => row.flight_no === 'NS612');
  open.slice(2).forEach((row) => { row.claimed_at = 'earlier'; }); // two passengers left
  everyInterleaving(world,
    () => [1, 2].map(() => world.start('operations', { trigger: 'Join request' })),
    (after, [a, b]) => assert.notEqual(a.response.location, b.response.location));
});

test('Two people cancelling the same flight add its replacement flights once', () => {
  const world = demo({ cancel: false });
  everyInterleaving(world,
    () => [1, 2].map(() => world.start('operations', { trigger: 'Cancel request', input: { body: { flight_no: 'NS612' } } })),
    (after, results, order) => {
      const added = after.rows('replacement_seats').filter((row) => row.replaces_flight === 'NS612').map((row) => row.flight_no);
      assert.deepEqual(added, ['NS614', 'NS616', 'NS618'], `order ${order.join('')}`);
      assert.deepEqual(results.map((r) => r.response.status).sort(), [200, 409], `order ${order.join('')}`);
      assert.ok(after.rows('bookings').every((row) => row.recovery_status === 'waiting'));
    }, only('FX1601', 'FX1602'));
});

test('Every replacement flight is offered, the next morning included, and a cut-off list says so', () => {
  const world = demo();
  const search = () => world.run('recovery-backend', { input: { action: 'search_alternatives', booking_ref: 'FX1001', session_id: 'x' } }).items[0];
  assert.deepEqual(search().options.map((o) => o.flight_no), ['NS218', 'NS224', 'NS236', 'NS230']);
  assert.equal(search().not_listed, 0);
  const page = world.run('recovery-backend', { input: { action: 'recovery_page', booking_ref: 'FX1001', session_id: 'x' } }).items[0];
  assert.ok(page.options.some((o) => o.flight_no === 'NS230'), 'the page hides the next morning flight');

  const seat = world.rows('replacement_seats').find((row) => row.flight_no === 'NS218');
  for (const flight_no of ['NS241', 'NS242', 'NS243']) world.insert('replacement_seats', { ...seat, flight_no });
  assert.equal(search().options.length, 5);
  assert.equal(search().not_listed, 2);
  assert.match(search().note, /2 more/);
});

test('The refund quote says that flying gives the refund up', () => {
  const { note } = demo().run('recovery-backend', { input: { action: 'get_refund_quote', booking_ref: 'FX1702', session_id: 'x' } }).items[0];
  assert.match(note, /only if the passenger does not fly.*delayed flight/i);
});
