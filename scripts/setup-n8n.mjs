// Creates the 11 data tables in an n8n instance and loads the ones that hold fixed data.
// Usage: N8N_URL=http://localhost:5678 N8N_API_KEY=... node scripts/setup-n8n.mjs
import { readFileSync } from 'node:fs';

const { N8N_URL = 'http://localhost:5678', N8N_API_KEY } = process.env;
if (!N8N_API_KEY) throw new Error('Set N8N_API_KEY (n8n: Settings, n8n API).');

const read = (file) => JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));
async function api(method, path, body) {
  const response = await fetch(`${N8N_URL}/api/v1${path}`, {
    method,
    headers: { 'X-N8N-API-KEY': N8N_API_KEY, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const model = read('risk_model.json');
const fixed = {
  risk_model: [{ version: 'bts-us-2024-2025-v2', auc: model.metrics.auc_model, model_json: JSON.stringify(model) }],
  policy_chunks: read('policy_chunks.json'),
  eval_cases: read('eval_cases.json'),
};

const existing = new Set((await api('GET', '/data-tables?limit=100')).data.map((table) => table.name));
for (const [name, columns] of Object.entries(read('tables.json'))) {
  if (existing.has(name)) { console.log(`${name}: already there, left alone`); continue; }
  const table = await api('POST', '/data-tables', { name, columns: Object.entries(columns).map(([key, type]) => ({ name: key, type })) });
  if (fixed[name]) await api('POST', `/data-tables/${table.id}/rows`, { data: fixed[name] });
  console.log(`${name}: created${fixed[name] ? `, ${fixed[name].length} row(s) loaded` : ''}`);
}
