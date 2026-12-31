// Plans the run for a rate-limited key: conversations already saved under this run_id
// are skipped, and the two sets take turns (C01, U01, C02, ...) so an early stop leaves both equally tested.
const settings = $('Eval settings').first().json;
const only = String(settings.only_cases ?? '').split(',').map((id) => id.trim()).filter(Boolean);
const repeats = Math.max(1, Number(settings.repeats) || 1);
const runId = settings.run_id;
const saved = $('Load saved results').all().map((item) => item.json).filter((row) => row.run_id === runId);
const done = new Set(saved.map((row) => `${row.case_id}/${row.repeat_no}`));

// The dataset is append-only: a newer row with the same case_id replaces the older definition.
const latest = new Map();
for (const row of $('Load eval cases').all().map((item) => item.json)) {
  if (row.case_id && (!latest.has(row.case_id) || row.id > latest.get(row.case_id).id)) latest.set(row.case_id, row);
}
const order = (id) => `${id.slice(1)}${id[0]}`;
const cases = [...latest.values()]
  .filter((row) => row.active !== false)
  .filter((row) => !only.length || only.includes(row.case_id))
  .sort((a, b) => order(a.case_id).localeCompare(order(b.case_id)));

const runs = [];
for (let repeat = 1; repeat <= repeats; repeat++) {
  for (const row of cases) if (!done.has(`${row.case_id}/${repeat}`)) runs.push({ json: { ...row, run_id: runId, repeat_no: repeat } });
}
if (!runs.length) throw new Error(`Nothing left to run: all ${done.size} conversations are saved under ${runId}. Give run_id a new name to start again.`);
return runs;
