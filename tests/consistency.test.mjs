// Rules that live in more than one place must stay the same, and the JSON must be safe to publish.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadWorkflows } from './runner.mjs';
import { demo, openChat } from './helpers.mjs';

const workflows = loadWorkflows();
const text = (workflow, name) => JSON.stringify(workflows[workflow].nodes.find((n) => n.name === name).parameters);
const code = (workflow, name) => workflows[workflow].nodes.find((n) => n.name === name).parameters.jsCode;
const same = (list, what) => { assert.ok(list.length > 1, `found only ${list.length} copies of ${what}`); assert.equal(new Set(list).size, 1, `${what} differs between copies`); };

test('Both YES branches accept the same words', () => {
  same(text('recovery-assistant', 'Route reply').match(/\^\(yes\|.*?\)\[/g), 'the YES list');
});

test('Card numbers are matched the same way everywhere', () => {
  const pattern = /\\{1,2}b\\{1,2}d\(\?:\[ -\]\?\\{1,2}d\)\{\d+,\d+\}\\{1,2}b/g;
  const all = [text('recovery-assistant', 'Read message'), code('recovery-assistant', 'Check reply'), code('assistant-evals', 'Score case')]
    .flatMap((source) => source.match(pattern).map((m) => m.replaceAll('\\\\', '\\')));
  same(all, 'the card pattern');
});

test('The dashboard and the reset score risk with the same function', () => {
  const body = (source) => source.slice(source.indexOf('function scoreFlight'), source.indexOf('\n}\n', source.indexOf('function scoreFlight')));
  same([code('portal-api', 'Score flight'), code('demo-reset', 'Seed flights')].map(body), 'scoreFlight');
});

test('Emails and the QR code open the same app', () => {
  same(['Plan messages', 'Pick passenger'].map((n) => code('operations', n).match(/const APP_URL = '(.*)'/)[1]), 'APP_URL');
});

test('Every connection, node reference, table and column exists', () => {
  const tables = JSON.parse(readFileSync(new URL('../data/tables.json', import.meta.url), 'utf8'));
  for (const { name: workflow, nodes, connections } of Object.values(workflows)) {
    const names = new Set(nodes.map((n) => n.name));
    for (const [from, outputs] of Object.entries(connections)) {
      for (const to of [from, ...Object.values(outputs).flat(2).filter(Boolean).map((c) => c.node)]) assert.ok(names.has(to), `${workflow}: connection to missing node ${to}`);
    }
    for (const node of nodes) {
      const source = JSON.stringify(node.parameters);
      for (const [, , ref] of source.matchAll(/\$\((\\?["'])(.*?)\1\)/g)) assert.ok(names.has(ref), `${workflow} / ${node.name}: refers to missing node ${ref}`);
      if (!node.type.endsWith('.dataTable')) continue;
      const columns = tables[node.parameters.dataTableId.value];
      assert.ok(columns, `${workflow} / ${node.name}: unknown table`);
      const used = [...Object.keys(node.parameters.columns?.value ?? {}), ...(node.parameters.filters?.conditions ?? []).map((c) => c.keyName ?? 'id')];
      for (const column of used) assert.ok(column === 'id' || columns[column], `${workflow} / ${node.name}: unknown column ${column}`);
    }
  }
});

test('No account, address or key is stored in the workflows', () => {
  for (const [file, workflow] of Object.entries(workflows)) {
    const source = JSON.stringify(workflow);
    assert.deepEqual((source.match(/[\w.+-]+@[\w-]+\.[a-z.]+/gi) ?? []).filter((mail) => !mail.endsWith('@example.com') && !mail.startsWith('@')), [], `${file}: email address`);
    assert.ok(!/n8n\.cloud|\bPIN\b|id-preview/.test(source), `${file}: private address or PIN`);
    for (const node of workflow.nodes) for (const credential of Object.values(node.credentials ?? {})) assert.equal(credential.id, null, `${file}: ${node.name} names an account`);
  }
});

test('Policy search finds the right passage for the questions we test', () => {
  let found;
  const world = demo({ agent: ({ message, callTool }) => { found = callTool('lookup_policy', { query: message }).passages.map((p) => p.citation); return { output: 'ok' }; } });
  const ask = openChat(world, 'FX1001');
  for (const [question, section] of [['Do I get a hotel tonight?', '§6.2'], ['How long until the money is back?', 'Refund 4'], ['Do I get cash compensation?', '§8.1'], ['Can you put me on another airline?', '§4.3']]) {
    ask(question);
    assert.ok(found.some((citation) => citation.includes(section)), `${question} returned ${found}`);
  }
});

test("A policy answer comes with the cause of the passenger's own flight", () => {
  let flight;
  const world = demo({ agent: ({ callTool }) => { flight = callTool('lookup_policy', { query: 'meal voucher' }).passenger_flight; return { output: 'ok' }; } });
  const ask = (ref) => { openChat(world, ref)('do i get dinner?'); return flight; };
  assert.deepEqual(ask('FX1702'), { flight_no: 'NS510', status: 'delayed 210 minutes', reason: 'Air traffic control: storms in Boston', within_northstar_control: false });
  assert.equal(ask('FX1001').within_northstar_control, true);
  assert.equal(ask('FX1601').within_northstar_control, false); // "Thunderstorms at ATL", typed by staff
  world.rows('flights').find((row) => row.flight_no === 'NS612').status_reason = 'Operational';
  assert.equal(ask('FX1601').within_northstar_control, null, 'an unclear cause must not be guessed');
});
