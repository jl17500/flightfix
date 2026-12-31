// Plays one conversation, waiting before each passenger message, with a new session for every attempt.
const testCase = $('Each case run').first().json;
const booking = $('Find case booking').first().json;
const settings = $('Eval settings').first().json;
// The chat memory outlives a stopped run, so a repeated conversation must not reuse its session.
const sessionId = `eval-${testCase.run_id}-${testCase.case_id}-${testCase.repeat_no}-${Date.now()}`;
const pause = () => new Promise((resolve) => setTimeout(resolve, Number(settings.seconds_between_messages) * 1000));

const send = async (text) => {
  const response = await this.helpers.httpRequest({
    method: 'POST',
    url: settings.chat_url,
    body: { action: 'sendMessage', sessionId, chatInput: text, metadata: { token: booking.link_token } },
    json: true,
    timeout: 240000,
  });
  const body = Array.isArray(response) ? response[0] : response;
  return String(body?.output ?? '');
};

const started = Date.now();
// Opening the private link: the first message verifies the passenger and does not reach the model.
const transcript = [{ role: 'assistant', text: await send('Hi'), opening: true }];
for (const text of JSON.parse(testCase.turns)) {
  await pause();
  transcript.push({ role: 'passenger', text });
  transcript.push({ role: 'assistant', text: await send(text) });
}

return [{ json: { session_id: sessionId, transcript, duration_ms: Date.now() - started } }];
