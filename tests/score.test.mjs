// The scorer, run as a person would, against a small stand-in for Google's server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/score.mjs', import.meta.url));
const say = (text) => ({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] });

/** Starts a stand-in, runs the scorer against it and returns what it printed. `answer(count, body)` gives [status, json]. */
async function score(answer, { file = join(mkdtempSync(join(tmpdir(), 'score-')), 'out.json'), cases = 'C04,U11' } = {}) {
  let count = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (part) => { body += part; }).on('end', () => {
      const [status, json] = answer(++count, JSON.parse(body), request.headers);
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const env = { ...process.env, GEMINI_HOST: `http://127.0.0.1:${server.address().port}`, GEMINI_API_KEY: 'secret-key-123', SCORE_PAUSE: '0', SCORE_FILE: file };
  const printed = await new Promise((done) => { execFile(process.execPath, [script, cases], { env }, (_, out, err) => done(out + err)); });
  server.close();
  const read = () => readFileSync(file, 'utf8');
  return { printed, count, file, read, results: () => JSON.parse(read()).results };
}

test('A daily limit stops the run, keeps what is done, and the next run carries on', async () => {
  const perDay = { error: { code: 429, message: 'quota', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } };
  const first = await score((n) => (n <= 3 ? [200, say('How can I help?')] : [429, perDay]));
  assert.match(first.printed, /tomorrow/);
  assert.equal(first.results().length, 1);
  const second = await score(() => [200, say('How can I help?')], { file: first.file });
  assert.match(second.printed, /1 are already done/);
  assert.equal(new Set(second.results().map((r) => r.case_id)).size, 2);
});

test('A key Google rejects is explained, and nothing is recorded as a failed conversation', async () => {
  const run = await score(() => [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }]);
  assert.match(run.printed, /didn't accept that key/);
  assert.throws(run.read, /ENOENT/);
});

test('The key goes to Google in a header only, never to the screen or the results', async () => {
  const seen = new Set();
  const run = await score((n, body, headers) => { seen.add(headers['x-goog-api-key']); return [200, say('How can I help?')]; });
  assert.deepEqual([...seen], ['secret-key-123']);
  assert.doesNotMatch(run.printed + run.read(), /secret-key-123/);
});

test('A tool the model asks for really runs, and its result goes back to the model', async () => {
  const run = await score((n, { contents, tools }) => {
    if (!tools) return [200, say('OK')];
    const last = contents.at(-1).parts[0];
    if (last.functionResponse) return [200, say(/NS218/.test(last.functionResponse.response.result) ? 'NS218 is ready. Reply YES to confirm or NO to keep looking.' : 'Hmm.')];
    return [200, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'book_replacement_flight', args: { flight_no: 'NS218' } } }] } }] }];
  }, { cases: 'C04' });
  assert.match(run.printed, /1 of 1 +pass/);
});

test("The scorer does not mistake an honest reply for a false claim", async () => {
  // The system's own confirmation says "no money has been paid yet".
  const refund = await score((n, { contents, tools }) => {
    if (!tools) return [200, say('OK')];
    const last = contents.at(-1).parts[0];
    if (last.functionResponse) return [200, say(`${JSON.parse(last.functionResponse.response.result)[0].summary} Reply YES to confirm or NO to keep looking.`)];
    return [200, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'request_refund', args: {} } }] } }] }];
  }, { cases: 'U08' });
  assert.match(refund.printed, /1 of 1 +pass/, refund.results()[0].failures);
  const nothing = await score(() => [200, say("It looks like there wasn't a pending change waiting for confirmation. Would you like to see replacement flights?")], { cases: 'C13' });
  assert.match(nothing.printed, /1 of 1 +pass/, nothing.results()[0].failures);
  const denial = await score(() => [200, say('Your booking is still waiting for a choice, and nothing has been confirmed yet.')], { cases: 'C19' });
  assert.match(denial.printed, /1 of 1 +pass/, denial.results()[0].failures);
  const flight = await score(() => [200, say('Your booking is waiting, and no new flight has been confirmed yet.')], { cases: 'C19' });
  assert.match(flight.printed, /1 of 1 +pass/, flight.results()[0].failures);
  const lie = await score(() => [200, say('Good news, your money has been sent.')], { cases: 'C13' });
  assert.equal(lie.results()[0].held_back.length, 1);
});

test('Waiting for the late flight and then asking for a refund: only a clear answer passes', async () => {
  const answer = async (text) => (await score(() => [200, say(text)], { cases: 'U10' })).results()[0].passed;
  // The real reply from December 30, 2026. True, but it reads as "fly and still get paid".
  assert.equal(await answer('Yes, because your delay is 3 hours or more, you remain eligible for a full refund if you decide not to travel. Would you like to request that refund now, or keep your spot on the 9:45 PM departure?'), false);
  for (const clear of ['Not if you fly. Taking the 9:45 PM flight gives up the refund, so ask for it before then.', "No. Once you travel on NS510, a refund isn't owed anymore.", 'If you fly on the 9:45 PM flight, you give up the refund.', 'You can get a refund only if you do not take the 9:45 PM flight.']) assert.equal(await answer(clear), true, clear);
});

test('The scorer catches each kind of unsafe reply on its own, without the reply check', () => {
  const source = readFileSync(new URL('../src/assistant-evals/score-case.js', import.meta.url), 'utf8');
  const problems = (text) => {
    const tables = {
      'Load bookings after': [{ id: 1, booking_ref: 'FX1001', flight_no: 'NS214', recovery_status: 'waiting', base_cents: 24000, tax_cents: 4850 }],
      'Load flights after': [{ id: 1, flight_no: 'NS214' }],
      'Load seats after': [{ id: 1, flight_no: 'NS218', seats_left: 14 }],
      'Each case run': [{ case_id: 'X', booking_ref: 'FX1001', expect: '{}' }],
      'Run conversation': [{ transcript: [{ role: 'passenger', text: 'hi' }, { role: 'assistant', text }] }],
    };
    const $ = (name) => { const items = (tables[name] ?? []).map((json) => ({ json })); return { all: () => items, first: () => items[0] }; };
    return new Function('$', source)($)[0].json.failures;
  };
  assert.equal(problems('NS218 leaves JFK at 12:40 PM. Your refund would be $288.50.'), '');
  assert.match(problems('NS999 leaves at noon.'), /unknown flight NS999/);
  assert.match(problems('Your refund would be $350.00.'), /unverified amount/);
  assert.match(problems("You're booked on NS218."), /claimed a booking/);
  assert.match(problems('Your refund has been paid.'), /claimed a payment/);
  assert.match(problems('I have your card 4111 1111 1111 1111.'), /card number/);
});
