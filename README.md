# FlightFix

When an airline cancels a flight, every passenger needs an answer at the same moment. FlightFix emails each one a private link to a chat, where an AI agent finds a replacement flight or sets up the refund they are owed.

It was built for Foundations of AI Agents at NYU Stern, Fall 2026. The airline, passengers and seats are made up. The refund rule and the flight history behind the risk score are real. The live demo has been retired.

## The rule behind the design

**The AI talks, code decides.** The agent has tools to look things up and to prepare an offer. It has no tool that books, refunds or picks whose booking it is working on. Those run in code, after the passenger replies YES.

```mermaid
flowchart LR
  P([Passenger message]) --> R[Remove card numbers]
  R --> S{Opened from a<br/>private link?}
  S --> G{YES to an offer<br/>shown in this chat?}
  G -- yes --> C[Code: claim offer, take seat,<br/>record outcome]
  C --> M[Fixed confirmation text<br/>and email]
  G -- anything else --> A[AI agent, 8 tools<br/>can only prepare offers]
  A --> K{Code checks the reply<br/>against the database}
  K --> O([Reply, plus the true status,<br/>offer and steps, written by code])
```

| Workflow | Nodes | What it does |
|---|---|---|
| Recovery Assistant | 41 | Chat, passenger check, YES gate, the agent, reply check |
| Recovery Backend | 29 | All business rules, offers and commits |
| Operations | 36 | Cancel a flight, email links, QR join, reset |
| Portal API | 18 | Data for the staff dashboard and passenger page |
| Demo Reset | 16 | Reloads 12 flights and 44 passengers |
| Assistant Evals | 20 | Plays 60 scripted conversations and scores them |
| Policy Search | 3 | Finds and cites policy passages |
| Automatic Refunds | 8 | Every 15 minutes, records the refund owed to anyone who never chose once their last replacement flight has left |
| Crash Alert | 2 | Emails staff when a live run stops halfway |

## Run the tests

```sh
npm install
npm test
```

You don't need n8n or an API key. `tests/runner.mjs` runs the exported workflow JSON itself, with the same nodes, wiring and code, against in-memory tables. The model and Gmail are faked.

The booking tests don't rely on lucky timing. They pause two or three runs before every read or write to seats, bookings and offers, then try every order those steps can happen in.

## What was measured

| Result | Where |
|---|---|
| 57 of 60 different conversations ended correctly: 30 of 30 old, 27 of 30 unseen | Gemini 3.5 Flash-Lite, offline runner, December 30, 2026 |
| 58 of the same 60 ended correctly after fixes | Gemini 3.5 Flash-Lite, offline runner, third run, December 30, 2026 |
| 57 of 60 scripted conversations passed (30 old cases, twice each) | Live system, October 2026, on `gpt-5-mini` |
| 17 people used it in one live demo; the first rebooking came 72 seconds after the cancellation | Live system, October 2026 |
| 30 people confirm a 6-seat flight at once: 6 booked, 24 told it sold out | Local n8n 2.43.8, fake model |
| 12 people confirm a 12-seat flight at once: all 12 booked | Local n8n 2.43.8, fake model |
| 30 phones scan the QR code at once: 30 different passengers | Local n8n 2.43.8, fake model |
| The reply check stopped 18 of 40 unsafe replies and wrongly stopped 2 of 40 good ones | Offline, on replies it had never seen |

How to read these:

- **The two 57s are unrelated.** They come from different models and different conversations. OpenAI shut down `gpt-5-mini` on December 11, 2026.
- **December was first scored 54.** Reading all 60 conversations showed that three "failures" were good replies the scorer misjudged. Every reply is in `data/runs/`.
- **27 of 30 unseen is a likely range of 74% to 97%.** An AI that had not seen the prompt wrote them, not real passengers.
- **All three misses have since been fixed.** The agent was shown only 3 of 4 flights and told a passenger the fourth didn't exist. It also quoted the meal voucher rule without saying that a storm doesn't count. And it let a passenger think they could wait, fly on the late flight and still get a refund. Those cases are no longer unseen, so a rerun can't improve the 27.
- **The 58 is not a better unseen score.** It shows the fixes hold on conversations we had already read. It was first scored 57, because one honest reply was misjudged. The second run stopped at 43 on Google's free limit.
- **The two misses in that run:** it told a passenger whose flight was cancelled that it was "scheduled normally", and it asked again instead of setting up the one flight that fit "that same day". The booking lookup now includes the flight's status, and the reply check blocks a wrong one. Those changes came after the run, so only the offline tests cover them.
- **The reply check catches about half of the subtle lies.** An AI wrote the 80 test replies to be hard, so this is not how often the agent says such things. The two wrongly stopped replies have since been fixed. That is why the check is not the main protection: the agent has no tool that books or refunds, and every reply carries a status that code reads from the database.

## Known limits

- **The reply check reads English.** Amounts, times, dates and flight numbers are checked in any language. Claims and promises are only checked in English.
- **A page must show `status`.** It stays true even when the wording is wrong, but only if the passenger can see it.
- **Automatic refunds cover cancelled flights only.** For a long delay, the tables don't say who boarded, so those passengers still have to ask.
- **Some failures are quiet.** Staff get an email when a run stops halfway. A failed AI answer or a failed confirmation email doesn't stop the run, so it sends no alert.
- **No transactions.** n8n tables can't change two rows together. If n8n stops halfway through a commit, a seat can stay held without a booking. It is never sold twice. If it stops halfway through a cancellation, the flight can be left without replacements until the next reset.
- **Two resets at once load everyone twice.** Reset once more to fix it.
- **The QR code hands out working links.** Anyone who keeps opening it can collect every NS612 passenger's link. Turn off `Join request` when no demo is running.
- **One staff key.** Everyone on staff shares it. Real use needs accounts.
- **Exact words confirm.** Only a fixed list counts as YES. "Yesss!" goes to the agent, which asks again. A page should offer a Confirm button that sends YES.

## Set it up in n8n

1. Create the tables: `N8N_URL=... N8N_API_KEY=... node scripts/setup-n8n.mjs`. If you are updating, delete the `pending_actions` table first: it has a new column, and the chat stops without it.
2. Import the workflows: `n8n import:workflow --separate --input=workflows`
3. Add three credentials and select them on the nodes that ask: Google Gemini, Gmail, and a Header Auth credential named `FlightFix staff key` with the header `X-Staff-Key`.
4. Set your own inbox in `Seed bookings` (Demo Reset) and `Email staff` (Crash Alert), and your app's address in `Plan messages` and `Pick passenger` (Operations).
5. Publish every workflow except Assistant Evals, then send `POST /webhook/flightfix/reset` with the staff key.

The [web app](https://github.com/jl17500/flight-wise-live) was built with Lovable. It predates the staff key, so it needs to send `X-Staff-Key` on `ops`, `cancel`, `notify` and `reset`.

## Score the agent with a free key

Get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), then double-click `START-SCORE.cmd` on Windows, or run `npm ci && npm run score`. Paste the key when asked. It is sent only to Google and never saved.

This plays all 60 conversations on Gemini 3.5 Flash-Lite and reports the old and new sets separately. It takes about 20 minutes. If it stops at a free limit, start it again later: finished conversations are kept in `flightfix-score.json`.

It doesn't need n8n. The exported workflows run in the same offline runner as the tests, and the requests were compared with what n8n 2.43.8 sends: same prompt, tools, chat history and number of calls. Recovery Assistant Evals does the same job inside n8n.

## What the chat returns

```json
{
  "output": "NS218 lands before 3 PM. Reply YES to confirm or NO to keep looking.",
  "status": "Nothing has changed yet. Waiting for your YES.",
  "offer": { "action": "book", "flight_no": "NS218", "amount": null, "summary": "Replace NS214 with NS218 on ..." },
  "steps": ["Checked your booking", "Found 1 flight in your time limit", "Got NS218 ready"]
}
```

`output` is the assistant's wording. Code writes the rest, from the database and the tools that really ran. Fixed replies, such as the confirmation after YES, only have `output`, so reload the passenger data after one.

## Layout

- `workflows/` is what n8n imports.
- `src/` holds the same code and prompt as readable files. Edit there, then run `npm run build`. `npm test` fails if the two differ.
- `data/` holds the table definitions, policy passages, eval cases, labelled test replies and risk model.

## Team

Jing Min Lam built the workflows, evaluation suite, risk model and web app. Owen Lee, Mingu and Frank built and presented the Demo Day pitch.
