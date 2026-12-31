// A cancelled passenger who never chooses is still owed a refund. These run the scheduled workflow that records it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { booking, demo, offerFlight, offerRefund, only, openChat, seatsLeft } from './helpers.mjs';
import { everyInterleaving } from './runner.mjs';

const sweep = (world) => world.run('automatic-refunds');
const lastReplacement = (world, flight_no) => world.rows('replacement_seats').filter((row) => row.replaces_flight === flight_no).map((row) => row.departs_at).sort().at(-1);
const minutesAfter = (iso, minutes) => DateTime.fromISO(iso, { zone: 'utc' }).plus({ minutes }).toISO();
const on = (world, flight_no) => world.rows('bookings').filter((row) => row.flight_no === flight_no);

test('Nobody is refunded while a replacement flight can still be taken', () => {
  const world = demo();
  world.setNow(minutesAfter(lastReplacement(world, 'NS612'), -1));
  sweep(world);
  assert.ok(on(world, 'NS612').every((row) => row.recovery_status === 'waiting'));
  assert.ok(!world.outbox.some((mail) => /NS612/.test(mail.subject)));
});

test('Once the last replacement leaves, everyone who never chose gets the full amount recorded, once', () => {
  let offer = offerFlight('NS618');
  const world = demo({ agent: (turn) => offer(turn) });
  const choose = (ref, text) => { const say = openChat(world, ref); say(text); say('YES'); };
  choose('FX1601', 'NS618');
  offer = offerRefund;
  choose('FX1602', 'refund');
  const [rebooked, refunded] = ['FX1601', 'FX1602'].map((ref) => ({ ...booking(world, ref) }));
  world.outbox.length = 0;

  world.setNow(minutesAfter(lastReplacement(world, 'NS612'), 1));
  sweep(world);
  sweep(world);
  const others = on(world, 'NS612').filter((row) => !['FX1601', 'FX1602'].includes(row.booking_ref));
  assert.ok(others.length > 20);
  for (const row of others) {
    assert.equal(row.recovery_status, 'refund_pending', row.booking_ref);
    assert.equal(row.refund_cents, row.base_cents + row.tax_cents, row.booking_ref);
  }
  assert.deepEqual(booking(world, 'FX1601'), rebooked);
  assert.deepEqual(booking(world, 'FX1602'), refunded);
  const mail = world.outbox.filter(({ subject }) => /NS612/.test(subject));
  assert.equal(mail.length, others.length, 'one email each');
  assert.match(mail[0].body, /\$\d+\.\d\d \(your full fare.*No money has been paid yet/s);
});

test('Flights that still run are left alone, delayed ones included', () => {
  const world = demo();
  world.setNow('2026-12-31T00:00:00Z');
  const running = world.rows('flights').filter((row) => row.status !== 'cancelled').map((row) => row.flight_no);
  assert.ok(running.includes('NS510'));
  const before = structuredClone(world.rows('bookings').filter((row) => running.includes(row.flight_no)));
  sweep(world);
  assert.deepEqual(world.rows('bookings').filter((row) => running.includes(row.flight_no)), before);
});

test('A cancellation still in progress, or with no replacements, waits for the original departure', () => {
  const world = demo();
  world.tables.replacement_seats = world.rows('replacement_seats').filter((row) => row.replaces_flight !== 'NS612');
  const { departs_at } = world.rows('flights').find((row) => row.flight_no === 'NS612');
  world.setNow(minutesAfter(departs_at, -1));
  sweep(world);
  assert.ok(on(world, 'NS612').every((row) => row.recovery_status === 'waiting'));
  world.setNow(minutesAfter(departs_at, 1));
  sweep(world);
  assert.ok(on(world, 'NS612').every((row) => row.recovery_status === 'refund_pending'));
});

test('A passenger waiting for a person gets the refund and keeps the open case', () => {
  const world = demo();
  world.run('recovery-backend', { input: { action: 'create_help_case', booking_ref: 'FX1601', session_id: 'x', reason: 'Needs a wheelchair' } });
  world.setNow(minutesAfter(lastReplacement(world, 'NS612'), 1));
  sweep(world);
  const { recovery_status, follow_up } = booking(world, 'FX1601');
  assert.deepEqual({ recovery_status, follow_up }, { recovery_status: 'refund_pending', follow_up: 'Needs a wheelchair' });
  assert.equal(world.rows('help_cases').find((row) => row.booking_ref === 'FX1601').status, 'open');
});

test('A failed email does not stop the other refunds', () => {
  const world = demo({ gmail: () => { throw new Error('Gmail is down'); } });
  world.setNow(minutesAfter(lastReplacement(world, 'NS612'), 1));
  sweep(world);
  assert.ok(on(world, 'NS612').every((row) => row.recovery_status === 'refund_pending'));
});

test('A booking confirmed as the last flight leaves is never also refunded, whatever the order', () => {
  const told = new Set();
  const offered = () => {
    const world = demo({ agent: offerFlight('NS618') });
    const say = openChat(world, 'FX1601');
    say('NS618');
    return { world, say };
  };
  const confirm = ({ world, say }) => world.start('recovery-backend', { input: { action: 'commit', booking_ref: 'FX1601', session_id: say.sessionId } });
  const steps = [...confirm(offered())].length;
  assert.ok(steps > 5);
  // The confirmation gets `head` steps in before the departure. The rest runs in every order against the refund run.
  for (let head = 0; head <= steps; head++) {
    const { world, say } = offered();
    const seats = seatsLeft(world, 'NS618');
    const before = world.now.toISO();
    const after = minutesAfter(lastReplacement(world, 'NS612'), 1);
    everyInterleaving(world, () => {
      world.setNow(before);
      const commit = confirm({ world, say });
      for (let i = 0; i < head; i++) commit.next();
      world.setNow(after);
      return [commit, world.start('automatic-refunds', {})];
    }, (end, [commit], order) => {
      const booked = commit.items.at(-1).ok;
      const context = `head start ${head}, order ${order.join('')}`;
      const { recovery_status: status } = booking(end, 'FX1601');
      if (booked) assert.equal(status, 'rebooked', context);
      else assert.ok(['waiting', 'refund_pending'].includes(status), `${status}, ${context}`);
      assert.equal(seatsLeft(end, 'NS618'), booked ? seats - 1 : seats, `seats, ${context}`);
      told.add(booked);
    }, only('FX1601'));
  }
  assert.equal(told.size, 2, 'both outcomes were tried');
});

test('A request for a person or a refund at the same moment ends in one refund and loses nothing', () => {
  for (const action of ['create_help_case', 'commit']) {
    const world = demo({ agent: offerRefund });
    const say = openChat(world, 'FX1601');
    world.setNow(minutesAfter(lastReplacement(world, 'NS612'), 1));
    say('refund');
    const orders = everyInterleaving(world, () => [
      world.start('automatic-refunds', {}),
      world.start('recovery-backend', { input: { action, booking_ref: 'FX1601', session_id: say.sessionId, reason: 'Needs a wheelchair' } }),
    ], (after, results, order) => {
      sweep(after); // the next run picks up whatever this one skipped
      const row = booking(after, 'FX1601');
      assert.equal(row.recovery_status, 'refund_pending', `${action}, order ${order.join('')}`);
      assert.equal(row.refund_cents, row.base_cents + row.tax_cents);
      // Staff work from the help queue, so that is where the request must survive.
      if (action === 'create_help_case') assert.ok(after.rows('help_cases').some((c) => c.booking_ref === 'FX1601' && c.status === 'open'), `order ${order.join('')}`);
    }, only('FX1601'));
    assert.ok(orders > 5);
  }
});
