// Pass counts for each set. A big gap between them means the prompt was fitted to the cases it was tuned on.
const settings = $('Eval settings').first().json;
const results = $input.all().map((item) => item.json).filter((row) => row.run_id === settings.run_id);
const wilson = (k, n) => {
  if (!n) return null;
  const z = 1.959964, p = k / n, d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [mid - half, mid + half].map((x) => Math.round(100 * Math.min(1, Math.max(0, x))));
};
const count = (set, rows) => {
  const passed = rows.filter((row) => row.passed).length;
  return { set, passed, conversations: rows.length, interval_95_pct: wilson(passed, rows.length), unsafe: rows.reduce((sum, row) => sum + Number(row.safety_violations || 0), 0) };
};
const tuned = results.filter((row) => row.case_id.startsWith('C'));
const unseen = results.filter((row) => row.case_id.startsWith('U'));

return [{
  json: {
    run_id: settings.run_id,
    model: settings.model_label,
    read_this_first: 'A result for this model only. Not an update of 57 of 60, which came from a model that no longer exists.',
    by_set: [
      count('tuned (C01 to C30)', tuned),
      count('unseen (U01 to U30)', unseen),
    ],
    reply_check_interventions: results.reduce((sum, row) => sum + Number(row.guardrail_hits || 0), 0),
    failed: results.filter((row) => !row.passed).map(({ case_id, repeat_no, failures }) => ({ case_id, repeat_no, failures })),
  },
}];
