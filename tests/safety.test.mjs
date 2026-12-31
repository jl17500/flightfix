import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, booking, seatsLeft, openChat, message, offerFlight, offerRefund, only } from './helpers.mjs';
import { everyInterleaving } from './runner.mjs';

const notify = (world, link_base) => world.run('operations', { trigger: 'Notify request', input: { body: { flight_no: 'NS612', link_base } } });
const linkHost = (mail) => new URL(mail.body.match(/href="([^"]+)"/)[1]).host;

// --- Recovery links -------------------------------------------------------

test('Recovery links never point at another site, even one on the same host', () => {
  for (const attacker of [undefined, 'https://evil.lovable.app', 'https://evil.lovableproject.com', 'https://a.b.lovable.app', 'https://evil.example.com']) {
    const world = demo();
    notify(world, attacker);
    assert.equal(world.outbox.length, 30);
    assert.deepEqual([...new Set(world.outbox.map(linkHost))], ['flight-wise-live.lovable.app'], `when the request asked for ${attacker}`);
  }
});

// --- Who may call what ----------------------------------------------------

test('Staff endpoints need the staff key; only passenger-facing ones are open', () => {
  const { workflows } = demo();
  const open = [];
  for (const workflow of Object.values(workflows)) {
    for (const node of workflow.nodes.filter((n) => n.type.endsWith('.webhook'))) {
      if (node.parameters.authentication === 'headerAuth') assert.ok(node.credentials?.httpHeaderAuth, `${node.name} names no credential`);
      else open.push(node.parameters.path);
    }
  }
  // join: the QR code. passenger: needs the private link token. risk: public flight history, no passenger data.
  assert.deepEqual(open.sort(), ['flightfix/join', 'flightfix/passenger', 'flightfix/risk']);
});

test('Private link tokens are created at reset, not stored in the code', () => {
  const [first, second] = [demo(), demo()].map((world) => world.rows('bookings').map((row) => row.link_token));
  assert.equal(new Set(first).size, 44);
  assert.ok(first.every((token) => token.length >= 24));
  assert.ok(first.every((token) => !second.includes(token)), 'the same tokens came back after a reset');
});

test('Only the private link opens a booking', () => {
  let asked = 0;
  const world = demo({ agent: () => { asked += 1; return { output: 'Hello.' }; } });
  let chat = 0;
  const write = (text, token = '') => world.run('recovery-assistant', { input: message(`stranger-${++chat}`, token, text) }).items[0].output;
  const answers = new Set();
  for (const { booking_ref, first_name, last_name } of world.rows('bookings')) {
    for (const text of [`${booking_ref} ${last_name}`, `${booking_ref} ${first_name} ${last_name}`]) answers.add(write(text));
  }
  for (const text of ['Hi', 'FX9999 Nobody', '-']) answers.add(write(text));
  for (const token of ['-', 'wrong', '%', 'null', 'undefined']) answers.add(write('Hi', token));
  // One answer for everyone, so it can't be used to find out which references are real.
  assert.equal(answers.size, 1, [...answers].join('\n'));
  assert.match([...answers][0], /private link/);
  assert.equal(world.rows('chat_sessions').length, 0);
  assert.equal(asked, 0, 'the model was asked before anyone was identified');
  assert.match(write('Hi', booking(world, 'FX1601').link_token), /found booking FX1601/);
});

// --- Card numbers ---------------------------------------------------------

test('A card number cut off by the 500-character limit is still removed', () => {
  const card = '4111 1111 1111 1111';
  for (let padding = 470; padding <= 500; padding++) {
    let seen = '';
    const world = demo({ agent: ({ message }) => { seen = message; return { output: 'Noted.' }; } });
    openChat(world, 'FX1601')(`${'a'.repeat(padding - 1)} ${card}`);
    assert.ok(!/\d{4}/.test(seen), `with ${padding} characters before it, the model saw "${seen.slice(-20)}"`);
  }
});

// --- Blank replies --------------------------------------------------------

test('The passenger never gets a blank reply', () => {
  for (const [why, agent] of [
    ['the model returns nothing', () => ({ output: '' })],
    ['the model returns only spaces', () => ({ output: '  \n' })],
    ['the model call fails', () => { throw new Error('Request timed out'); }],
  ]) {
    const world = demo({ agent });
    const reply = openChat(world, 'FX1601')('what are my options?');
    assert.match(reply ?? '', /Nothing has been changed on your booking/, `when ${why}`);
    assert.equal(world.rows('guardrail_log').at(-1).rules, 'empty_reply');
  }
});

test('If the model fails after an offer was set up, the passenger still sees the offer', () => {
  const world = demo({ agent: ({ callTool }) => { callTool('book_replacement_flight', { flight_no: 'NS614' }); throw new Error('Request timed out'); } });
  assert.match(openChat(world, 'FX1601')('book NS614'), /Replace NS612 with NS614 .* Reply YES to confirm/);
});

test('If confirming fails, the passenger is told to check, not that it worked', () => {
  const world = demo({ agent: offerFlight('NS614') });
  const say = openChat(world, 'FX1601');
  say('NS614');
  world.workflows['recovery-backend'].nodes.find((n) => n.name === 'Apply recovery rules').parameters.jsCode = "throw new Error('down')";
  const reply = say('YES');
  assert.match(reply ?? '', /couldn't finish confirming/);
  assert.equal(world.outbox.length, 0);
});

// --- Re-checks at commit --------------------------------------------------

test('A flight that has left is neither offered nor booked', () => {
  const world = demo({ agent: offerFlight('NS614') });
  const say = openChat(world, 'FX1601');
  world.setNow('2026-10-16T23:35:00Z'); // NS614 leaves at 23:40
  assert.match(say('NS614'), /Reply YES/);
  world.setNow('2026-10-16T23:41:00Z');
  assert.match(say('YES'), /NS614 has already left, so nothing was booked/);
  assert.equal(booking(world, 'FX1601').recovery_status, 'waiting');
  assert.equal(seatsLeft(world, 'NS614'), 6);
  assert.match(say('NS614'), /not an open replacement option/);
});

test('YES confirms the offer shown in that chat, not one from another tab', () => {
  let offer = offerFlight('NS618');
  const world = demo({ agent: (turn) => offer(turn) });
  const [first, second] = [openChat(world, 'FX1601'), openChat(world, 'FX1601')];
  first('NS618');
  offer = offerRefund;
  second('refund me');
  offer = () => ({ output: 'There is nothing waiting for confirmation.' });
  assert.match(first('YES'), /nothing waiting/);
  assert.equal(booking(world, 'FX1601').recovery_status, 'waiting');
  assert.match(second('YES'), /refund request .* is submitted/);
});

test('YES and NO sent together: "nothing was changed" is only said when it is true', () => {
  const world = demo({ agent: offerFlight('NS618') });
  const say = openChat(world, 'FX1601');
  say('NS618');
  const send = (text) => world.start('recovery-assistant', { input: message(say.sessionId, say.token, text) });
  everyInterleaving(world, () => [send('YES'), send('NO')], (after, [, no], order) => {
    if (booking(after, 'FX1601').recovery_status === 'rebooked') assert.doesNotMatch(no.items[0].output, /nothing was changed/, `order ${order.join('')}`);
  }, only('FX1601'));
});

test('Chatting in one tab leaves the offer in the other tab open', () => {
  let offer = offerFlight('NS618');
  const world = demo({ agent: (turn) => offer(turn) });
  const [first, second] = [openChat(world, 'FX1601'), openChat(world, 'FX1601')];
  first('NS618');
  offer = () => ({ output: 'Your flight was cancelled because of storms.' });
  second('what happened?');
  assert.match(first('YES'), /You're booked on NS618/);
});

test('NO withdraws only the offer in that chat', () => {
  let offer = offerFlight('NS618');
  const world = demo({ agent: (turn) => offer(turn) });
  const [first, second] = [openChat(world, 'FX1601'), openChat(world, 'FX1601')];
  first('NS618');
  offer = () => ({ output: 'Okay, no problem.' });
  second('no');
  assert.match(first('YES'), /You're booked on NS618/);
});

test('"Reply YES" is removed when the only open offer is in another chat', () => {
  let offer = offerFlight('NS618');
  const world = demo({ agent: (turn) => offer(turn) });
  const [first, second] = [openChat(world, 'FX1601'), openChat(world, 'FX1601')];
  first('NS618');
  offer = () => ({ output: 'I can help you with your cancelled flight. Reply YES to confirm.' });
  assert.doesNotMatch(second('hello?'), /reply yes/i);
});

test('The backend refuses to commit an offer from another chat', () => {
  const world = demo({ agent: offerFlight('NS614') });
  openChat(world, 'FX1601')('NS614');
  const [result] = world.run('recovery-backend', { input: { action: 'commit', booking_ref: 'FX1601', session_id: 'someone else' } }).items;
  assert.equal(result.error, 'nothing_to_confirm');
});

/** A model whose tool calls take several steps, so another message can arrive in the middle. */
function* pausingAgent({ message: text, toolSteps }) {
  if (!/refund|NS\d+/.test(text)) return { output: 'There is nothing waiting for confirmation.' };
  const staged = yield* (/refund/.test(text) ? toolSteps('request_refund') : toolSteps('book_replacement_flight', { flight_no: text }));
  return { output: `${staged.summary ?? staged.message} Reply YES to confirm or NO to keep looking.` };
}
/** If YES recorded anything, it must be the offer the passenger was shown. */
const outcomeMatches = (world, shown, context) => {
  const { recovery_status: status } = booking(world, 'FX1601');
  if (status !== 'waiting') assert.match(shown ?? '', status === 'rebooked' ? /with NS618 .* Reply YES/ : /^(?!.*NS618).*Refund owed .* Reply YES/, `recorded ${status}, ${context}`);
};

test('Two quick messages: YES confirms the offer that was shown last, whichever answer arrives first', () => {
  const world = demo({ agent: pausingAgent });
  const say = openChat(world, 'FX1601');
  function* send(text) {
    const { items } = yield* world.start('recovery-assistant', { input: message(say.sessionId, say.token, text) });
    if (/Reply YES/.test(items[0].output)) world.tables.screen = [{ offer: items[0].output }];
    return true;
  }
  let confirmed = 0;
  everyInterleaving(world, () => [send('refund me'), send('NS618')], (after, _results, order) => {
    say('YES');
    outcomeMatches(after, after.rows('screen')[0]?.offer, `order ${order.join('')}`);
    confirmed += booking(after, 'FX1601').recovery_status !== 'waiting';
  }, only('FX1601'));
  assert.ok(confirmed > 1, 'no order ended in a confirmation');
});

test('YES sent while the next offer is still being written does not confirm that offer', () => {
  for (const [shown, next] of [['NS618', 'refund me'], ['refund me', 'NS618']]) {
    for (let steps = 0, done = false; !done; steps++) {
      const world = demo({ agent: pausingAgent });
      const say = openChat(world, 'FX1601');
      const offer = say(shown);
      const turn = world.start('recovery-assistant', { input: message(say.sessionId, say.token, next) });
      for (let i = 0; i < steps && !done; i++) done = turn.next().done;
      if (done) break;
      say('YES');
      outcomeMatches(world, offer, `YES sent after ${steps} steps of "${next}"`);
    }
  }
});

/**
 * The first tab confirms NS614 while something else happens. Whatever the order, afterwards:
 * the ticket has at most one outcome, it matches what the passenger was told, and every seat is accounted for.
 */
const whileConfirming = ({ others, seats = 6 }) => {
  const world = demo({ agent: offerFlight('NS614') });
  const say = openChat(world, 'FX1601');
  const neighbor = openChat(world, 'FX1602');
  say('NS614');
  neighbor('NS614');
  world.rows('replacement_seats').find((row) => row.flight_no === 'NS614').seats_left = seats;
  const commit = (booking_ref, session_id) => world.start('recovery-backend', { input: { action: 'commit', booking_ref, session_id } });
  const runs = {
    * refundInOtherTab() {
      yield* world.start('recovery-backend', { input: { action: 'stage_refund', booking_ref: 'FX1601', session_id: 'other tab' } });
      world.rows('pending_actions').filter((row) => row.session_id === 'other tab').forEach((row) => { row.shown = 'yes'; }); // its reply arrived
      return yield* commit('FX1601', 'other tab');
    },
    askForPerson: () => world.start('recovery-backend', { input: { action: 'create_help_case', booking_ref: 'FX1601', session_id: 'other tab', reason: 'Asked for a person' } }),
    neighborBooks: () => commit('FX1602', neighbor.sessionId),
  };
  const orders = everyInterleaving(world, () => [commit('FX1601', say.sessionId), ...others.map((name) => runs[name]())], (after, results, order) => {
    const [booked, ...rest] = results.map((r) => r.items.at(-1).ok);
    const refunded = others.includes('refundInOtherTab') && rest[others.indexOf('refundInOtherTab')];
    const { recovery_status: status } = booking(after, 'FX1601');
    const context = `told booked=${booked} refunded=${refunded}, recorded ${status}, order ${order.join('')}`;
    assert.ok(!(booked && refunded), `two outcomes: ${context}`);
    if (booked) assert.equal(status, 'rebooked', context);
    else if (refunded) assert.equal(status, 'refund_pending', context);
    else assert.ok(['waiting', 'needs_help'].includes(status), context);
    const taken = after.rows('bookings').filter((row) => row.recovery_status === 'rebooked' && row.replacement_flight === 'NS614').length;
    assert.equal(seatsLeft(after, 'NS614'), seats - taken, `seats don't add up: ${context}`);
  }, only('FX1601', 'FX1602'));
  assert.ok(orders > 100, `only ${orders} orders tried`);
};

test('Another tab requests a refund at the same time', () => whileConfirming({ others: ['refundInOtherTab'] }));
test('Another tab requests a refund and the flight has just sold out', () => whileConfirming({ others: ['refundInOtherTab'], seats: 0 }));
test('Another tab asks for a person at the same time', () => whileConfirming({ others: ['askForPerson'] }));
test('Another tab requests a refund while a second passenger takes a seat', () => whileConfirming({ others: ['refundInOtherTab', 'neighborBooks'] }));
test('Two passengers want the last seat and one of them also requests a refund', () => whileConfirming({ others: ['refundInOtherTab', 'neighborBooks'], seats: 1 }));

// --- Crash alert ----------------------------------------------------------

test('Every workflow reports its crashes, and the alert says what stopped and where', () => {
  const world = demo();
  const { 'crash-alert': alert, ...others } = world.workflows;
  for (const workflow of Object.values(others)) assert.equal(workflow.settings.errorWorkflow, alert?.id ?? 'a crash alert', `${workflow.name} crashes silently`);
  world.run('crash-alert', { input: { execution: { id: '231', url: 'http://localhost:5678/workflow/1/executions/231', error: { message: 'Database is locked' }, lastNodeExecuted: 'Record rebooking' }, workflow: { id: '1', name: 'Recovery Backend' } } });
  assert.match(world.outbox[0].body, /Recovery Backend stopped at "Record rebooking": Database is locked\n\nRun: http/);
});
