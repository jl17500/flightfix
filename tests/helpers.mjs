import { readFileSync } from 'node:fs';
import { World } from './runner.mjs';

const data = (file) => readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8');
const model = data('risk_model.json');
const policy = JSON.parse(data('policy_chunks.json'));

/** A world after Demo Reset, with NS612 cancelled unless told otherwise. */
export function demo({ cancel = true, ...options } = {}) {
  const world = new World({ tables: { risk_model: [{ version: 'test', model_json: model }], policy_chunks: policy }, ...options });
  world.run('demo-reset');
  if (cancel) world.run('operations', { trigger: 'Cancel request', input: { body: { flight_no: 'NS612', reason: 'Thunderstorms at ATL' } } });
  return world;
}

export const booking = (world, ref) => world.rows('bookings').find((row) => row.booking_ref === ref);
export const seatsLeft = (world, flight) => world.rows('replacement_seats').find((row) => row.flight_no === flight).seats_left;
export const offers = (world, ref) => world.rows('pending_actions').filter((row) => row.booking_ref === ref);

export const only = (...refs) => (row) => refs.includes(row.booking_ref);

let chats = 0;
/** Opens a passenger's private link and returns a function that sends one message and returns the reply. */
export function openChat(world, ref) {
  const sessionId = `chat-${++chats}`;
  const token = booking(world, ref).link_token;
  const say = (text) => world.run('recovery-assistant', { input: message(sessionId, token, text) }).items[0]?.output;
  say('Hi');
  return Object.assign(say, { sessionId, token });
}
export const message = (sessionId, token, chatInput) => ({ sessionId, chatInput, metadata: { token } });

/** A stand-in for the model that always offers the flight it is told to. */
export const offerFlight = (flight_no) => ({ callTool }) => {
  const staged = callTool('book_replacement_flight', { flight_no });
  return { output: staged.staged ? `${staged.summary} Reply YES to confirm or NO to keep looking.` : staged.message };
};
export const offerRefund = ({ callTool }) => {
  const staged = callTool('request_refund');
  return { output: staged.staged ? `${staged.summary} Reply YES to confirm or NO to keep looking.` : staged.message };
};
