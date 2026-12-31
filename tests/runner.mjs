// Runs the exported n8n workflows without n8n, against in-memory data tables.
//
// It executes the real JSON: the same nodes, wiring, expressions and code that n8n imports.
// Only the outside world is faked: the model (`agent`) and Gmail (`outbox`).
// Every table operation is one atomic step, as in n8n, so tests can interleave two runs.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DateTime, Settings } from 'luxon';

const DIR = process.env.WORKFLOWS_DIR ?? fileURLToPath(new URL('../workflows/', import.meta.url));

export function loadWorkflows(dir = DIR) {
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.json'))
    .map((f) => [f.replace('.json', ''), JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))]));
}

const compiled = new Map();
/** Compile each expression or code node once: the race tests run the same ones thousands of times. */
const compile = (names, body) => {
  const key = `${names}|${body}`;
  if (!compiled.has(key)) compiled.set(key, new Function(...names, body));
  return compiled.get(key);
};

const finish = (steps) => { for (;;) { const { done, value } = steps.next(); if (done) return value; } };
const typeOf = (node) => node.type.split('.').pop();
const tableName = (p) => p.dataTableId.cachedResultName ?? p.dataTableId.value;

export class World {
  constructor({ tables = {}, agent, now = '2026-10-15T22:44:00Z', gmail } = {}) {
    this.workflows = loadWorkflows();
    this.byId = Object.fromEntries(Object.values(this.workflows).map((w) => [w.id, w]));
    this.tables = {};
    this.nextId = 1;
    this.outbox = [];
    this.agent = agent ?? (() => ({ output: 'Hello.' }));
    this.gmail = gmail ?? (() => ({ id: `mail-${this.outbox.length}` }));
    this.setNow(now);
    for (const [name, rows] of Object.entries(tables)) rows.forEach((row) => this.insert(name, row));
  }

  setNow(iso) {
    this.now = DateTime.fromISO(iso, { zone: 'utc' });
    Settings.now = () => this.now.toMillis();
  }

  rows(name) { return (this.tables[name] ??= []); }

  insert(name, row) {
    const stamp = this.now.toISO();
    const saved = { ...row, id: this.nextId++, createdAt: stamp, updatedAt: stamp };
    this.rows(name).push(saved);
    return { ...saved };
  }

  // The risk model and policy passages never change, so snapshots share them.
  snapshot() { return this.copy(this); }
  restore(saved) { Object.assign(this, this.copy(saved)); }
  copy({ tables: { risk_model, policy_chunks, ...tables }, nextId, outbox }) {
    const copied = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]));
    return { tables: { ...copied, risk_model, policy_chunks }, nextId, outbox: [...outbox] };
  }

  /** Run a workflow to the end. Returns the last node's items plus any webhook response. */
  run(workflow, { trigger, input = {} } = {}) {
    return finish(this.start(workflow, { trigger, input }));
  }

  /** Same run as a generator that pauses before every table operation. */
  * start(workflowName, { trigger, input = {} }) {
    const workflow = this.workflows[workflowName] ?? this.byId[workflowName];
    if (!workflow) throw new Error(`No workflow ${workflowName}`);
    const first = workflow.nodes.find((n) => (trigger ? n.name === trigger : /trigger$/i.test(typeOf(n)) && typeOf(n) !== 'manualTrigger'));
    if (!first) throw new Error(`No trigger ${trigger ?? ''} in ${workflowName}`);
    const nodes = Object.fromEntries(workflow.nodes.map((n) => [n.name, n]));
    const output = {};
    const run = { workflow, nodes, output, response: null, last: null, path: [] };
    let queue = [[first.name, [{ json: input }]]];
    while (queue.length) {
      const [name, items] = queue.shift();
      const node = nodes[name];
      run.path.push(name);
      let branches;
      try {
        branches = yield* this.execute(node, items, run);
      } catch (error) {
        if (node.onError !== 'continueRegularOutput') throw new Error(`${workflow.name} / ${name}: ${error.message}`, { cause: error });
        branches = [[{ json: { error: error.message } }]];
      }
      if (node.alwaysOutputData && branches.every((b) => !b.length)) branches[0] = [{ json: {} }];
      output[name] = branches.find((b) => b.length) ?? [];
      const next = workflow.connections[name]?.main ?? [];
      branches.forEach((branch, i) => {
        if (branch.length) (next[i] ?? []).forEach((c) => queue.push([c.node, branch]));
      });
      if (branches.some((b) => b.length)) run.last = output[name];
    }
    return { items: (run.last ?? []).map((i) => i.json), response: run.response, path: run.path, output };
  }

  scope(run, items, index) {
    const wrap = (list) => ({ first: () => list[0], last: () => list.at(-1), all: () => list, item: list[index] ?? list[0] });
    const $ = (name) => {
      if (!run.nodes[name]) throw new Error(`Referenced node doesn't exist: ${name}`);
      if (!run.output[name]) throw new Error(`Node '${name}' hasn't been executed`);
      return wrap(run.output[name]);
    };
    return { $, $json: items[index]?.json ?? {}, $input: wrap(items), $now: this.now, DateTime, $fromAI: run.fromAI };
  }

  /** Resolve n8n expressions anywhere inside a parameter value. */
  resolve(value, scope) {
    if (Array.isArray(value)) return value.map((v) => this.resolve(v, scope));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.resolve(v, scope)]));
    if (typeof value !== 'string' || !value.startsWith('=')) return value;
    const evaluate = (code) => compile(Object.keys(scope), `return (${code});`)(...Object.values(scope));
    const text = value.slice(1);
    const whole = text.match(/^\{\{((?:(?!\}\}).)*)\}\}$/s);
    if (whole) return evaluate(whole[1]);
    return text.replace(/\{\{(.*?)\}\}/gs, (_, code) => String(evaluate(code)));
  }

  passes(conditions, scope) {
    const test = ({ leftValue, rightValue, operator }) => {
      const left = this.resolve(leftValue, scope);
      const right = this.resolve(rightValue, scope);
      if (operator.type === 'boolean' && operator.operation === 'true') return left === true;
      if (operator.type === 'string' && operator.operation === 'equals') return left === right;
      throw new Error(`Runner has no operator ${operator.type}/${operator.operation}`);
    };
    return conditions.combinator === 'or' ? conditions.conditions.some(test) : conditions.conditions.every(test);
  }

  * execute(node, items, run) {
    const p = node.parameters;
    const type = typeOf(node);
    const each = node.executeOnce ? items.slice(0, 1) : items;
    const at = (i) => this.scope(run, items, i);

    switch (type) {
      case 'chatTrigger': case 'webhook': case 'executeWorkflowTrigger': case 'manualTrigger': case 'errorTrigger': case 'scheduleTrigger':
        return [items];

      case 'code': {
        const s = at(0);
        const result = compile(['$', '$input', '$now', 'DateTime'], p.jsCode)(s.$, s.$input, s.$now, DateTime);
        return [result.map((item) => ({ json: structuredClone(item.json) }))];
      }

      case 'set':
        return [each.map((item, i) => {
          if (p.mode === 'raw') return { json: JSON.parse(this.resolve(p.jsonOutput, at(i))) };
          return { json: Object.fromEntries(p.assignments.assignments.map((a) => [a.name, this.resolve(a.value, at(i))])) };
        })];

      case 'if': {
        const out = [[], []];
        each.forEach((item, i) => out[this.passes(p.conditions, at(i)) ? 0 : 1].push(item));
        return out;
      }

      case 'switch': {
        const rules = p.rules.values;
        const out = Array.from({ length: rules.length + 1 }, () => []);
        each.forEach((item, i) => {
          const hit = rules.findIndex((rule) => this.passes(rule.conditions, at(i)));
          if (hit >= 0) out[hit].push(item);
          else if (p.options?.fallbackOutput === 'extra') out[rules.length].push(item);
        });
        return out;
      }

      case 'crypto':
        if (p.action !== 'generate' || p.encodingType !== 'uuid') throw new Error('Runner only generates UUIDs');
        return [each.map((item) => ({ json: { ...item.json, [p.dataPropertyName]: crypto.randomUUID() } }))];

      case 'dataTable': {
        const out = [];
        for (let i = 0; i < each.length; i++) {
          // Flights don't change during a commit, so reading them can't affect the order.
          if (tableName(p) !== 'flights') yield node.name;
          const rows = this.table(p, at(i), each[i].json);
          this.reads?.push(rows);
          out.push(...rows.map((json) => ({ json })));
        }
        return [out];
      }

      case 'executeWorkflow': {
        const out = [];
        for (let i = 0; i < each.length; i++) {
          const inputs = this.resolve(p.workflowInputs?.value ?? {}, at(i));
          const sub = yield* this.start(p.workflowId.value, { input: inputs });
          out.push(...sub.items.map((json) => ({ json })));
        }
        return [out];
      }

      case 'gmail':
        return [each.map((item, i) => {
          const mail = { to: this.resolve(p.sendTo, at(i)), subject: this.resolve(p.subject, at(i)), body: this.resolve(p.message, at(i)) };
          const result = this.gmail(mail);
          this.outbox.push(mail);
          return { json: result };
        })];

      case 'respondToWebhook': {
        const s = at(0);
        const code = this.resolve(p.options?.responseCode, s) ?? 200;
        let body = items[0]?.json;
        if (p.respondWith === 'json') body = JSON.parse(this.resolve(p.responseBody, s));
        if (p.respondWith === 'text') body = this.resolve(p.responseBody, s);
        run.response = { status: p.respondWith === 'redirect' ? 302 : code, body, location: this.resolve(p.redirectURL, s) };
        return [items];
      }

      case 'agent': {
        const calls = [];
        const world = this;
        // An agent that is a generator uses toolSteps, so another run can act between its tool's table operations.
        const toolSteps = function* (name, args = {}) {
          const tool = run.nodes[name];
          if (!run.workflow.connections[name]?.ai_tool) throw new Error(`The agent has no tool ${name}`);
          const scope = { ...at(0), $fromAI: (key, _d, _t, fallback) => args[key] ?? fallback ?? '' };
          const { items: [result] } = yield* world.start(tool.parameters.workflowId.value, { input: world.resolve(tool.parameters.workflowInputs.value, scope) });
          calls.push({ name, args, result });
          return result;
        };
        const callTool = (name, args) => finish(toolSteps(name, args));
        // What n8n would send the model: the filled-in prompt and one declaration per tool.
        const describe = () => ({
          system: this.resolve(p.options.systemMessage, at(0)),
          maxIterations: p.options.maxIterations,
          tools: run.workflow.nodes.filter((n) => run.workflow.connections[n.name]?.ai_tool).reverse().map((tool) => {
            const properties = {};
            const required = [];
            const $fromAI = (key, description, kind = 'string', fallback) => {
              properties[key] = { type: kind, description, ...(fallback === undefined ? {} : { default: fallback }) };
              if (fallback === undefined) required.push(key);
              return '';
            };
            this.resolve(tool.parameters.workflowInputs.value, { ...at(0), $fromAI });
            const parameters = Object.keys(properties).length ? { type: 'object', properties, ...(required.length ? { required } : {}) } : { type: 'object', properties: { input: { type: 'string' } } };
            return { name: tool.name, description: tool.parameters.description, parameters };
          }),
        });
        const reply = this.agent({ message: this.resolve(p.text, at(0)), callTool, toolSteps, calls, describe });
        const json = typeof reply?.next === 'function' ? yield* reply : reply;
        const intermediateSteps = calls.map(({ name, args, result }) => ({ action: { tool: name, toolInput: args }, observation: JSON.stringify([result]) }));
        return [[{ json: p.options.returnIntermediateSteps ? { ...json, intermediateSteps } : json }]];
      }

      default:
        throw new Error(`Runner has no node type ${type} (${node.name})`);
    }
  }

  /** n8n's Data Table node: filters default to id and equals; matchType defaults to anyCondition. */
  table(p, scope, json) {
    const name = tableName(p);
    const rows = this.rows(name);
    if (p.operation === 'clear') { this.tables[name] = []; return [{ success: true }]; }
    const values = () => (p.columns.mappingMode === 'autoMapInputData' ? json : this.resolve(p.columns.value, scope));
    if ((p.operation ?? 'insert') === 'insert') return [this.insert(name, values())];

    const conditions = (p.filters?.conditions ?? []).map((c) => ({ key: c.keyName ?? 'id', op: c.condition ?? 'eq', value: this.resolve(c.keyValue, scope) }));
    const check = (row) => ({ key, op, value }) => {
      const cell = row[key];
      const same = typeof cell === 'number' ? cell === Number(value) : String(cell ?? '') === String(value ?? '');
      if (op === 'eq') return same;
      if (op === 'neq') return !same;
      if (op === 'gte') return Number(cell) >= Number(value);
      throw new Error(`Runner has no filter ${op}`);
    };
    const all = p.matchType === 'allConditions';
    const hit = rows.filter((row) => !conditions.length || (all ? conditions.every(check(row)) : conditions.some(check(row))));
    if (p.operation === 'get') {
      const list = p.orderBy ? [...hit].sort((a, b) => b.id - a.id) : hit;
      return (p.returnAll ? list : list.slice(0, p.limit ?? 50)).map((row) => ({ ...row }));
    }
    if (p.operation === 'update') {
      const change = values();
      return hit.map((row) => { Object.assign(row, change, { updatedAt: this.now.toISO() }); return { ...row }; });
    }
    throw new Error(`Runner has no table operation ${p.operation}`);
  }
}

/**
 * Try every order in which the runs' table operations can happen, and `check` how each one ends.
 * `make` returns fresh runs. Returns how many orders there are.
 *
 * A run is decided by what it has read, so two orders that leave the same tables and the same reads
 * behave the same from there on. Each such state is explored once.
 */
export function everyInterleaving(world, make, check, keep = () => true) {
  world.tables.bookings = world.rows('bookings').filter(keep); // rows the runs never touch only slow this down
  const start = world.snapshot();
  const random = Math.random;
  Math.random = () => 0.5; // confirmation codes must repeat for states to match
  const seen = new Map();
  const explore = (order) => {
    world.restore(start);
    const runs = make();
    const reads = runs.map(() => []);
    const results = runs.map(() => null);
    for (const i of order) {
      world.reads = reads[i];
      const { done, value } = runs[i].next();
      if (done) results[i] = value;
      reads[i].push('|');
    }
    const { risk_model, policy_chunks, ...tables } = world.tables;
    const state = JSON.stringify([tables, world.outbox, reads]);
    if (seen.has(state)) return seen.get(state);
    const open = results.flatMap((result, i) => (result === null ? [i] : []));
    if (!open.length) check(world, results, order);
    const orders = open.length ? open.reduce((sum, i) => sum + explore([...order, i]), 0) : 1;
    seen.set(state, orders);
    return orders;
  };
  try { return explore([]); } finally { Math.random = random; world.reads = null; }
}
