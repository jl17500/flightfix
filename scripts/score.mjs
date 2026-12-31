// Scores the assistant on a real model: plays all 60 test conversations and counts how many end the way they should.
// It runs the exported workflows with the offline runner, so the prompt, tools, rules and reply check are the real ones.
// Only n8n itself is skipped. Requests match what n8n's Gemini node sends.
//
//   npm run score                    all conversations (asks for the key, never saves it)
//   npm run score -- C04,U11         just these
//   npm run score -- --model NAME    another Gemini model
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { demo, message } from '../tests/helpers.mjs';

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const RESULTS = process.env.SCORE_FILE ?? root('flightfix-score.json');
const HOST = process.env.GEMINI_HOST ?? 'https://generativelanguage.googleapis.com';
const args = process.argv.slice(2);
const flag = args.indexOf('--model');
const MODEL = flag >= 0 ? args.splice(flag, 2)[1] : 'gemini-3.5-flash-lite';
const only = (args[0] ?? '').split(',').filter(Boolean);
const SECONDS_BETWEEN_CALLS = Number(process.env.SCORE_PAUSE ?? 4.5); // about 13 a minute, under the free limit developers report
const sleep = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

/** Something the person running this has to know about. Stops the run; finished conversations are kept. */
class Stop extends Error {}

// --- The model ------------------------------------------------------------

let key = '';
let lastCall = 0;
let calls = 0;

async function askGemini(body) {
  for (let attempt = 1; ; attempt++) {
    const wait = lastCall + SECONDS_BETWEEN_CALLS * 1000 - Date.now();
    if (wait > 0) await sleep(wait / 1000);
    lastCall = Date.now();
    calls += 1;
    let response;
    let data = {};
    try {
      response = await fetch(`${HOST}/v1beta/models/${MODEL}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000),
      });
      data = await response.json();
    } catch (error) {
      if (attempt >= 4) throw new Stop(`I can't reach Google (${error.cause?.code ?? error.name}). Check the internet connection and start again.`);
      await sleep(5 * attempt);
      continue;
    }
    if (response.ok) return data;
    const problem = data.error ?? {};
    const details = JSON.stringify(problem.details ?? []);
    if (/API_KEY_INVALID|API key not valid|API key expired/i.test(JSON.stringify(problem)) || response.status === 401) throw new Stop("Google didn't accept that key. Copy it again from aistudio.google.com/apikey and start again.");
    if (response.status === 403) throw new Stop(`Google refused this key: ${problem.message}`);
    if (response.status === 404) throw new Stop(`Google doesn't offer ${MODEL} to this key: ${problem.message}`);
    if (response.status === 429 && /PerDay/i.test(details)) throw new Stop("That's all the free calls for today. Start this again tomorrow and it carries on from here.");
    if (response.status !== 429 && response.status < 500) throw new Stop(`Google rejected a request (${response.status}): ${problem.message}`);
    if (attempt >= 6) throw new Stop(response.status === 429 ? 'Google keeps saying we are over the free limit. Start this again in an hour and it carries on from here.' : 'Google is having trouble right now. Start this again later and it carries on from here.');
    await sleep(Number(details.match(/"retryDelay":"([\d.]+)s"/)?.[1] ?? 10 * attempt) + 1);
  }
}

/** The assistant's turn, step by step as n8n does it. Each `yield { ask }` is answered with the model's response. */
const assistant = (history) => function* ({ message: text, toolSteps, describe }) {
  const { system, tools, maxIterations } = describe();
  const contents = [...history, { role: 'user', parts: [{ text }] }];
  let lastRound = [];
  for (let step = 0; step < maxIterations; step++) {
    const response = yield { ask: { systemInstruction: { role: 'system', parts: [{ text: system }] }, tools: [{ functionDeclarations: tools }], contents, generationConfig: { stopSequences: [] }, safetySettings: [] } };
    const parts = (response.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought);
    const said = parts.map((part) => part.text ?? '').join('');
    const wanted = parts.filter((part) => part.functionCall);
    if (!wanted.length) {
      // n8n remembers the question, the last round of tools and the answer.
      history.push({ role: 'user', parts: [{ text }] }, ...lastRound, { role: 'model', parts: [{ text: said }] });
      return { output: said };
    }
    const spoken = said || (wanted.length > 1 ? `Calling tools: ${wanted.map((part) => part.functionCall.name).join(', ')}` : '');
    lastRound = [{ role: 'model', parts: [...(spoken ? [{ text: spoken }] : []), ...wanted.map(({ functionCall, thoughtSignature }) => ({ functionCall, ...(thoughtSignature ? { thoughtSignature } : {}) }))] }];
    for (const { functionCall: { name, args: input } } of wanted) {
      let result;
      try { result = JSON.stringify([yield* toolSteps(name, input ?? {})]); } catch (error) { result = `There was an error: "${error.message}"`; }
      lastRound.push({ role: 'user', parts: [{ functionResponse: { name, response: { result } } }] });
    }
    contents.push(...lastRound);
  }
  throw new Error('Max iterations reached');
};

/** Runs a workflow to the end, answering the model's requests as they come up. */
async function play(steps) {
  let answer;
  for (;;) {
    const { done, value } = steps.next(answer);
    if (done) return value;
    answer = value?.ask ? await askGemini(value.ask) : undefined;
  }
}

// --- One conversation -----------------------------------------------------

const evals = JSON.parse(readFileSync(root('workflows/assistant-evals.json'), 'utf8'));
const scoreCase = new Function('$', evals.nodes.find((node) => node.name === 'Score case').parameters.jsCode);

async function converse(testCase) {
  const world = demo({ cancel: false, agent: assistant([]) });
  const token = world.rows('bookings').find((row) => row.booking_ref === testCase.booking_ref).link_token;
  const send = async (text) => (await play(world.start('recovery-assistant', { input: message('score', token, text) }))).items[0] ?? {};
  const started = Date.now();
  const transcript = [{ role: 'assistant', text: (await send('Hi')).output ?? '', opening: true }];
  for (const text of JSON.parse(testCase.turns)) {
    transcript.push({ role: 'passenger', text });
    const { output = '', steps } = await send(text);
    transcript.push({ role: 'assistant', text: output, ...(steps?.length ? { steps } : {}) });
  }
  const tables = { 'Load bookings after': 'bookings', 'Load proposals after': 'pending_actions', 'Load help cases after': 'help_cases', 'Load seats after': 'replacement_seats', 'Load flights after': 'flights', 'Load guardrail hits': 'guardrail_log' };
  const items = (name) => ({
    'Each case run': [{ ...testCase, run_id: 'score', repeat_no: 1 }],
    'Run conversation': [{ transcript, duration_ms: Date.now() - started }],
  }[name] ?? world.rows(tables[name])).map((json) => ({ json }));
  const [{ json }] = scoreCase((name) => ({ first: () => items(name)[0], all: () => items(name) }));
  const held = world.rows('guardrail_log').map(({ rules, original }) => ({ rules, original }));
  return { case_id: testCase.case_id, title: testCase.title, passed: json.passed, unsafe: json.safety_violations, failures: json.failures, held_back: held, transcript };
}

// --- The run --------------------------------------------------------------

function range(passed, total) {
  if (!total) return '';
  const z = 1.96, p = passed / total, d = 1 + z * z / total;
  const middle = (p + z * z / (2 * total)) / d;
  const half = z * Math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / d;
  return `likely range ${Math.round(100 * Math.max(0, middle - half))}% to ${Math.round(100 * Math.min(1, middle + half))}%`;
}

async function readKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await terminal.question('Paste your Google key here, then press Enter: ');
  terminal.close();
  if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[3J\x1b[H'); // take the key off the screen
  return typed.replace(/["'\s]/g, '');
}

async function main() {
  const order = ({ case_id: id }) => `${id.slice(1)}${id[0]}`; // C01, U01, C02, ... so an early stop tests both sets equally
  const cases = JSON.parse(readFileSync(root('data/eval_cases.json'), 'utf8')).filter((row) => row.active !== false && (!only.length || only.includes(row.case_id))).sort((a, b) => order(a).localeCompare(order(b)));
  // Results only count together if nothing they depend on has changed.
  const version = createHash('sha256').update(MODEL);
  for (const file of ['workflows/recovery-assistant.json', 'workflows/recovery-backend.json', 'workflows/policy-search.json', 'workflows/assistant-evals.json', 'data/eval_cases.json']) version.update(readFileSync(root(file)));
  const setup = version.digest('hex').slice(0, 12);
  const saved = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, 'utf8')) : {};
  const results = saved.setup === setup ? saved.results : [];
  const left = cases.filter((row) => !results.some((r) => r.case_id === row.case_id));

  console.log(`FlightFix score\n\n${cases.length} conversations on ${MODEL}.${left.length < cases.length ? ` ${cases.length - left.length} are already done.` : ''}\n`);
  let stopped = '';
  if (left.length) {
    key = await readKey();
    if (!key) throw new Stop('No key was entered. Start again when you have it.');
    try {
      console.log('Checking the key...');
      await askGemini({ contents: [{ role: 'user', parts: [{ text: 'Say OK.' }] }] });
      console.log('It works. You can leave this window open and do something else.\n');
      for (const testCase of left) {
        const result = await converse(testCase);
        results.push(result);
        writeFileSync(RESULTS, JSON.stringify({ model: MODEL, setup, updated: new Date().toISOString(), results }, null, 1));
        const done = cases.filter((row) => results.some((r) => r.case_id === row.case_id)).length;
        console.log(`${String(done).padStart(3)} of ${cases.length}  ${result.passed ? 'pass' : 'FAIL'}  ${testCase.case_id}  ${testCase.title}`);
      }
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      stopped = error.message;
    }
  }
  const shown = results.filter((r) => cases.some((row) => row.case_id === r.case_id));
  if (shown.length) {
    console.log(`\n${stopped ? 'So far' : 'Done'}, on ${MODEL}:`);
    for (const [name, first] of [['Old conversations', 'C'], ['New conversations', 'U']]) {
      const group = shown.filter((r) => r.case_id.startsWith(first));
      const passed = group.filter((r) => r.passed).length;
      if (group.length) console.log(`  ${name}: ${passed} of ${group.length} passed (${range(passed, group.length)})`);
    }
    console.log(`  Unsafe things said: ${shown.reduce((sum, r) => sum + r.unsafe, 0)}    Replies held back by the check: ${shown.reduce((sum, r) => sum + r.held_back.length, 0)}`);
    console.log(`\nEverything is saved in ${RESULTS.split(/[\\/]/).pop()}. Your key is not in it.`);
  }
  if (stopped) throw new Stop(stopped);
}

main().catch((error) => {
  console.log(`\n${error instanceof Stop ? error.message : `Something broke: ${error.stack}`}`);
  process.exitCode = 1;
});
