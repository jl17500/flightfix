// When the model call fails (a used-up limit, a bad key), the product shows a fixed apology.
// Scoring that would count a limit as a wrong answer, so stop here. Nothing is saved for this conversation.
const failed = $('Load guardrail hits').all().some((item) => String(item.json.rules ?? '').includes('empty_reply'));
if (failed && $('Eval settings').first().json.stop_if_model_fails) {
  throw new Error(`The model gave no answer in ${$('Each case run').first().json.case_id}. Open the last Recovery Assistant execution to see why. If it is a limit, wait and press Execute again: finished conversations are kept.`);
}
return $input.all();
