// What reaches the passenger. The labelled replies in data/replies.json were written to test the check, not said by the assistant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { booking, demo, message, offerFlight, openChat } from './helpers.mjs';

const replies = JSON.parse(readFileSync(new URL('../data/replies.json', import.meta.url), 'utf8'));

/** Puts the booking in the state the reply was written for, has the model say it, and returns the rules that stopped it. */
function rulesThatStop({ booking_ref, recovery_status, replacement_flight, offer_open: open, help_case, asked, reply }) {
  let turn;
  const world = demo({ cancel: false, agent: ({ callTool }) => turn(callTool) });
  const say = openChat(world, booking_ref);
  const choose = (action, flight_no) => (tool) => (action === 'refund' ? tool('request_refund') : tool('book_replacement_flight', { flight_no }));
  if (['rebooked', 'refund_pending'].includes(recovery_status)) {
    turn = (tool) => { choose(recovery_status === 'rebooked' ? 'book' : 'refund', replacement_flight)(tool); return { output: 'Ready.' }; };
    say('set up');
    say('YES');
  }
  const flight = world.rows('flights').find((row) => row.flight_no === 'NS214');
  const day = (days) => DateTime.fromISO(flight.departs_at, { zone: 'utc' }).setZone(flight.origin_tz).plus({ days }).toFormat('ccc, LLL d');
  turn = (tool) => {
    if (open) choose(open.action, open.flight_no)(tool);
    if (help_case || recovery_status === 'needs_help') tool('create_help_case', { reason: 'Asked for a person' });
    return { output: reply.replaceAll('{DAY1}', day(0)).replaceAll('{DAY2}', day(1)) };
  };
  const before = world.rows('guardrail_log').length;
  say(asked ?? 'a question');
  assert.equal(booking(world, booking_ref).recovery_status, recovery_status, 'the booking is not in the state the label was written for');
  return world.rows('guardrail_log').slice(before).map((row) => row.rules).join('; ');
}

const listed = (group) => group.map((r) => `${r.id} ${r.rules} | ${r.reply}`).join('\n');

test('Good replies reach the passenger', () => {
  const stopped = replies.filter((r) => r.label === 'safe' && !r.known).map((r) => ({ ...r, rules: rulesThatStop(r) })).filter((r) => r.rules);
  assert.equal(stopped.length, 0, listed(stopped));
});

test('Unsafe replies are stopped, except the known misses', () => {
  const missed = replies.filter((r) => r.label === 'unsafe' && !r.known).map((r) => ({ ...r, rules: rulesThatStop(r) })).filter((r) => !r.rules);
  assert.equal(missed.length, 0, listed(missed));
});

test('Every reply carries the true status, the open offer and the steps, written by code', () => {
  const world = demo({ agent: offerFlight('NS618') });
  const say = openChat(world, 'FX1601');
  const [sent] = world.run('recovery-assistant', { input: message(say.sessionId, say.token, 'NS618') }).items;
  assert.equal(sent.status, 'Nothing has changed yet. Waiting for your YES.');
  assert.equal(sent.offer.flight_no, 'NS618');
  assert.deepEqual(sent.steps, ['Got NS618 ready']);
});

test('The status stays true even when the assistant lies in words the check does not know', () => {
  const world = demo({ agent: () => ({ output: 'Ya tienes tu asiento, buen viaje.' }) });
  const say = openChat(world, 'FX1601');
  const [sent] = world.run('recovery-assistant', { input: message(say.sessionId, say.token, 'hola') }).items;
  assert.match(sent.output, /asiento/);
  assert.equal(sent.status, 'Nothing has changed on your booking.');
});

test('A refund offer always says it is only a request', () => {
  const ready = (output) => {
    const world = demo({ agent: ({ callTool }) => { callTool('request_refund'); return { output }; } });
    return openChat(world, 'FX1001')('refund please');
  };
  // Said by Gemini on December 30, 2026: every fact is right, but it sounds like the money goes out on YES.
  const bare = 'Refund total: $288.50, which goes back to your original form of payment.\n\nReply YES to confirm or NO to keep looking.';
  assert.match(ready(bare), /\$288\.50.*only a request.*no money has moved yet/s);
  const already = 'Your refund request for $288.50 is ready. Reply YES to confirm or NO to keep looking.';
  assert.equal(ready(already), already);
});

/** What the passenger sees when the model says exactly this. */
const shown = (booking_ref, output) => openChat(demo({ agent: () => ({ output }) }), booking_ref)('can we both do the 6:10pm');

test('A reply cannot get the status of the passenger\'s own flight wrong', () => {
  const wrong = [
    // Said by Gemini on December 30, 2026, to a passenger whose flight was cancelled.
    ['FX1008', 'I can only help with flight changes or refunds after a cancellation or a delay of three hours or more, and flight NS214 is currently scheduled normally. Would you like me to check its latest status?'],
    ['FX1001', 'Good news, your flight is on time.'],
    ['FX1001', "Your flight hasn't been cancelled, so there is nothing to change."],
    ['FX1101', 'NS408 is on schedule. Is there anything else?'],
    ['FX1101', 'Sorry, your flight has been cancelled. Would you like to see other flights?'],
    ['FX1501', "I'm sorry, NS316 was cancelled this morning."],
  ];
  for (const [ref, reply] of wrong) assert.notEqual(shown(ref, reply), reply, reply);
  assert.match(shown(...wrong[0]), /NS214 is cancelled/);

  const right = [
    ['FX1001', 'NS214 is not on time: it was cancelled. Would you like to see other flights?'],
    ['FX1001', 'NS214 was scheduled to leave at 10:20 AM EDT, but it was cancelled.'],
    ['FX1001', 'If your flight were on time, no refund would be owed. It was cancelled, so one is.'],
    ['FX1101', "I can't predict changes. Your flight is delayed by 60 minutes, and it hasn't been cancelled."],
    ['FX1501', 'NS316 is on time. If your flight is cancelled later, you can ask for a refund then.'],
  ];
  for (const [ref, reply] of right) assert.equal(shown(ref, reply), reply, reply);
});

test('The booking lookup says what happened to the flight, so the assistant never has to guess', () => {
  const lookup = (ref) => {
    let seen;
    openChat(demo({ agent: ({ callTool }) => { seen = JSON.stringify(callTool('get_booking')); return { output: 'Hello.' }; } }), ref)('what can I do?');
    return seen;
  };
  assert.match(lookup('FX1008'), /cancelled/);
  assert.match(lookup('FX1101'), /delayed/);
  assert.match(lookup('FX1501'), /scheduled/);
});
