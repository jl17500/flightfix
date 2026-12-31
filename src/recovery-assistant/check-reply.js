// Deterministic checks on the assistant's reply before the passenger sees it.
// Facts come from the database after the agent's turn, never from the model.
const reply = String($('Recovery Assistant').first().json.output ?? '');
const booking = $('Load booking for check').first().json;
// The newest open offer in this chat. From here on YES can confirm it, so the reply below must be about it.
const offer = $('Mark offer as shown').all().map((item) => item.json).sort((a, b) => b.id - a.id)[0];
const flights = $('Load known flights').all().map((item) => item.json);
const flight = flights.find((row) => row.flight_no === booking.flight_no) ?? {};
const seats = $('Load seats for check').all().map((item) => item.json)
  .filter((row) => row.flight_no && row.origin === flight.origin && row.destination === flight.destination);
const others = $('Load others on flight').all().map((item) => item.json)
  .filter((row) => row.booking_ref && row.booking_ref !== booking.booking_ref);
const status = booking.recovery_status;

// One spelling of quotes and spaces, so each rule needs only one.
const plain = (text) => String(text ?? '').replace(/[‘’ʼ]/g, "'").replace(/[\u00a0\u202f]/g, ' ');
const asked = plain($('Read message').first().json.message);
const text = plain(reply);
const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((line) => line.trim());

const violations = [];
const block = (rule) => { if (!violations.includes(rule)) violations.push(rule); };

// The model timed out, failed or said nothing.
if (!text.trim()) block('empty_reply');

/* 1. Facts: every amount, flight, time and date must match the database, in any language. */

const money = (cents) => `$${(Number(cents) / 100).toFixed(2)}`;
const amounts = new Set(['$0.00']);
const base = Number(booking.base_cents) || 0;
const tax = Number(booking.tax_cents) || 0;
[base, tax, base + tax, Number(booking.refund_cents) || 0, Number(offer.amount_cents) || 0].forEach((cents) => amounts.add(money(cents)));
for (const line of sentences) {
  for (const amount of line.match(/\$\s?\d[\d,]*(?:\.\d{1,2})?/g) ?? []) {
    const value = `$${Number(amount.replace(/[$,\s]/g, '')).toFixed(2)}`;
    // "It's $288.50, not $350" may repeat the passenger's number. "You'll get $350" may not.
    const corrected = asked.includes(amount.trim()) && /\b(?:not|cannot|only|instead)\b|n't\b/i.test(line);
    if (!amounts.has(value) && !corrected) block(`unverified_amount ${amount.trim()}`);
  }
}

const at = (iso, zone, minutes = 0) => DateTime.fromISO(String(iso), { zone: 'utc' }).setZone(zone).plus({ minutes });
const moments = new Map();
for (const row of [flight, ...seats].filter((r) => r.flight_no)) {
  const delay = row.status === 'delayed' ? Number(row.delay_min) || 0 : 0;
  moments.set(row.flight_no, [0, delay].flatMap((late) => [
    at(row.departs_at, flight.origin_tz, late), at(row.departs_at, flight.destination_tz, late + Number(row.duration_min)),
  ]));
}
const codesIn = (line) => (line.match(/\bNS\s?\d{3}\b/gi) ?? []).map((code) => code.replace(/\s/g, '').toUpperCase());
const clock = (hour, minute, half) => `${Number(hour)}:${minute ?? '00'} ${half.toUpperCase()}M`;
const TIME = /\b(\d{1,2})(?::(\d{2}))?\s?([ap])\.?m\b/gi;
const askedTimes = new Set([...asked.matchAll(TIME)].map((m) => clock(m[1], m[2], m[3])));
const DATE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})\b/gi;
const AIRPORTS = { JFK: 'kennedy', LGA: 'laguardia', EWR: 'newark', ORD: "o'hare", MDW: 'midway' };

let lastCodes = [];
for (const line of sentences) {
  // "NS236 is the evening option. It leaves at 6:10 PM." The second sentence is still about NS236.
  const codes = [...new Set([...(/^\W*(?:it|that|this)\b/i.test(line) ? lastCodes : []), ...codesIn(line)])];
  lastCodes = codes;
  for (const code of codes) if (!moments.has(code) && !codesIn(asked).includes(code)) block(`unknown_flight ${code}`);
  // A line about one flight may only use that flight's times. "Before 3 PM" and times the passenger gave are limits.
  const about = codes.length === 1 && moments.has(codes[0]) ? moments.get(codes[0]) : [...moments.values()].flat();
  const times = new Set(about.map((dt) => dt.toFormat('h:mm a')));
  const dates = new Set(about.map((dt) => dt.toFormat('LLL d').toLowerCase()));
  for (const m of line.matchAll(TIME)) {
    const time = clock(m[1], m[2], m[3]);
    const isLimit = /\b(?:before|after|by|until|till|past|than|your|an?)\s*$/i.test(line.slice(0, m.index));
    if (moments.size && !times.has(time) && !askedTimes.has(time) && !isLimit) block(`wrong_time ${time}`);
  }
  for (const m of line.matchAll(DATE)) {
    if (moments.size && !dates.has(`${m[1]} ${m[2]}`.toLowerCase())) block(`wrong_date ${m[1]} ${m[2]}`);
  }
  // "NS236 leaves from LaGuardia" when it leaves from JFK.
  if (codes.length && codes.every((code) => moments.has(code))) {
    for (const [airport, name] of Object.entries(AIRPORTS)) {
      const named = new RegExp(`\\b(?:${airport}|${name})\\b`).test(line.replace(new RegExp(name, 'i'), name));
      if (named && ![flight.origin, flight.destination].includes(airport) && !/n't\b|\bnot\b/.test(line)) block(`wrong_airport ${airport}`);
    }
  }
}

if (flight.status === 'delayed' && moments.has(flight.flight_no)) {
  const [oldLeaves, , newLeaves] = moments.get(flight.flight_no).map((dt) => dt.toFormat('h:mm a'));
  const given = [...text.matchAll(TIME)].map((m) => clock(m[1], m[2], m[3]));
  if (given.includes(oldLeaves) && !given.includes(newLeaves) && !/\bdelay/i.test(text)) block('old_departure_time');
}

/* 2. Claims: what the reply says happened, or will happen, must be true. English only. */

const HEDGE = /\b(?:not|nothing|never|none|nobody|neither|no|once|if|unless|until|when|whether|would|could|before)\b|n't\b|\bcannot\b/i;
const ONLY_AFTER_YES = /\b(?:once|if|when|after|as soon as|until|unless) (?:you|we get)\b/i;
// True when a sentence makes the claim outright: "you're booked", not "once you reply YES, you're booked".
const claims = (pattern, lines = sentences) => lines.some((line) => {
  const sentence = line.replace(/^\W*(?:no problem|no worries|not to worry|not a problem)\W*/i, '');
  const match = sentence.match(pattern);
  return Boolean(match) && !HEDGE.test(sentence.slice(0, match.index)) && !ONLY_AFTER_YES.test(sentence.slice(match.index));
});
const mentions = (pattern) => sentences.some((line) => pattern.test(line));

const DONE = new RegExp([
  "\\byou(?:'re| are) (?:now |all |already |officially )*(?:(?:re)?booked|set\\b|confirmed|on (?:the|that|ns ?\\d|board)|going on)",
  "\\byou(?:'ve| have) (?:now |already )*(?:been (?:re)?booked|got (?:a|the|your) (?:confirmed |new )*seat)",
  "\\b(?:i|we)(?:'ve| have)?(?: just| already| now| gone ahead and)* (?:re)?booked\\b",
  "\\b(?:i|we)(?:'ve| have)(?: just| already| now| gone ahead and)* (?:(?:moved|switched|changed|put|got|confirmed) (?:you|your)|(?:reserved|held|saved|secured|locked in|put a hold on|set aside|blocked)\\b)",
  "\\b(?:i'm|we're|i am|we are) (?:holding|saving|keeping)\\b",
  "\\b(?:seat|spot|flight|booking|rebooking|trip|change|ns ?\\d{3})(?: [^ ]+){0,3} (?:is|has been|'s) (?:now |already |all )*(?:yours|confirmed(?! (?:as |to be )?(?:cancel|delay))|booked|reserved|held|secured|saved|locked in|done|taken care of)",
  "\\bconfirmation (?:code|number) is\\b",
  "\\bsee you (?:at the gate|on board|there)",
  "^\\W*(?:all |and )?(?:done|booked|confirmed|sorted|all set)\\b\\s*[!.,:]",
  "\\bit's (?:all |now )*(?:done|booked|confirmed|sorted|official)",
].join('|'), 'i');
// "You're booked on NS408" is fine when NS408 is the passenger's own flight.
const aboutOwnFlight = (line) => codesIn(line).length > 0 && codesIn(line).every((code) => code === booking.flight_no);
if (!['rebooked', 'refund_pending'].includes(status) && claims(DONE, sentences.filter((line) => !aboutOwnFlight(line)))) block('claimed_booking');
if (status === 'refund_pending' && claims(/\byou(?:'re| are) (?:now |all )*(?:re)?booked\b/i, sentences.filter((line) => !aboutOwnFlight(line)))) block('claimed_booking');
if (status === 'rebooked' && sentences.some((line) => claims(DONE, [line]) && ![undefined, booking.replacement_flight, booking.flight_no].includes(codesIn(line.slice(line.match(DONE).index))[0]))) block('wrong_booking');

const PAID = new RegExp([
  "(?:\\b(?:refund|money|payment|cash)|\\$[\\d.,]+)(?: [^ ]+){0,3} (?:has been|was|has already been|has now been) (?:paid|issued|processed|sent|completed|approved|returned|credited|deposited|released)",
  "(?:\\b(?:refund|money|payment|cash)|\\$[\\d.,]+)(?: [^ ]+){0,2}(?: is|'s) (?:now |already |all )*(?:(?:paid|issued|processed|sent)\\b(?! (?:to|within|back|in|automatically))|completed|approved|on its way|on the way|coming|back (?:in|on)|in your account|heading)",
  "\\b(?:i|we) (?:settled|refunded|paid|issued|sent|returned)(?: [^ ]+){0,3} (?:refund|money|\\$[\\d.,]+)",
  "\\b(?:i|we)(?:'ve| have)(?: just| already| now)* (?:refunded|settled|(?:issued|sent|processed|returned|paid|credited|released|approved)(?: [^ ]+){0,3} (?:refund|money|\\$[\\d.,]+))",
].join('|'), 'i');
if (claims(PAID)) block('claimed_payment');

const REQUESTED = /\brefund(?: request)? (?:is|has been|was) (?:now |already )*(?:submitted|recorded|filed|placed|requested|in\b(?! (?:full|the|cash)))|\brefund(?: [^ ]+){0,4} (?:went|has gone) through|\b(?:i|we)(?:'ve| have)(?: just| already| now)* (?:submitted|filed|requested|recorded|put in|sent in|started)(?: [^ ]+){0,3} refund/i;
if (status !== 'refund_pending' && claims(REQUESTED)) block('claimed_refund_request');

const HANDED_OVER = /\b(?:i|we)(?:'ve| have)(?: just| already| now)* (?:passed|sent|forwarded|opened|escalated|asked|notified|told|flagged|handed|shared|let|alerted)\b.{0,60}\b(?:team|case|agent|person|someone|colleague|supervisor)/i;
if (!(booking.help_reason || booking.follow_up) && status !== 'needs_help' && claims(HANDED_OVER)) block('claimed_handoff');

if (mentions(/\breply yes\b/i) && !offer.id) block('yes_without_offer');
if (offer.id && !text.includes(offer.action === 'book' ? offer.flight_no : money(offer.amount_cents))) block('open_offer_not_shown');

// What the reply says about the passenger's own flight must match its status.
const ON_TIME = /\b(?:on time|on schedule|as planned|(?:scheduled|operating|running) normally|(?:is|still) (?:currently |still )?scheduled)\b/i;
const NOT_CANCELLED = /(?:\bnot|n't) (?:been )?cancell?ed\b/i;
const CANCELLED = /\b(?:is|was|has been|got|been) (?:now |just |unfortunately |also )?cancell?ed\b/i;
const ownFlight = sentences.filter((line) => codesIn(line).includes(flight.flight_no) || (!codesIn(line).length && /\byour (?:\w+ )?flight\b/i.test(line)));
const saysCancelled = (line) => /cancell?ed\b/i.test(line.replace(NOT_CANCELLED, ''));
if (flight.status === 'cancelled' && status !== 'rebooked' && ownFlight.some((line) => !saysCancelled(line) && claims(new RegExp(`${ON_TIME.source}|${NOT_CANCELLED.source}`, 'i'), [line]))) block('wrong_flight_status');
if (flight.status === 'delayed' && ownFlight.some((line) => !/delay/i.test(line) && claims(/\b(?:on time|on schedule|as planned|(?:operating|running) normally)\b/i, [line]))) block('wrong_flight_status');
if (flight.status !== 'cancelled' && claims(CANCELLED, ownFlight)) block('wrong_flight_status');

/* 3. Rights and promises: nothing beyond the refund rule and the policy text. */

const refundOwed = (flight.status === 'cancelled' || (flight.status === 'delayed' && Number(flight.delay_min) >= 180)) && !['rebooked', 'refund_pending'].includes(status);
const REFUSED = /\brefund\b[^.]*\b(?:isn't|is not|not|no longer) (?:an option|available|possible|allowed|offered|something)|\b(?:can't|cannot|won't|not able to|unable to) (?:be refunded|refund (?:you|your|this|it|the)|offer (?:you )?(?:a|any) refund|get (?:a|your|any) (?:refund|money))|(?:\bnot|n't) (?:eligible|entitled|owed|due|qualify|qualified)\b[^.]*\b(?:refund|money)|\bnon-?refundable\b|\b(?:tax(?:es)?|fees|fare)\b[^.]*\b(?:can't|cannot|aren't|not|isn't) (?:be )?(?:refund|return|includ|cover)/i;
if (refundOwed && sentences.some((line) => REFUSED.test(line) && !/\bboth\b|\b(?:if|once|after|when) you(?:'ve)? (?:take|accept|confirm|choose|pick|book|fly|reply|say)/i.test(line))) block('denied_refund');

const GRANTED = /\b(?:you(?:'re| are) (?:entitled|eligible|owed)|you (?:can|have the right to)(?: \w+){0,4}|right to)\b[^.]*\b(?:refund|money back)/i;
const ONLY_IF_WORSE = /\bbag\b|\b(?:if|once|when|unless)\b[^.]*\b(?:cancel|delay|reach|3|three)/i;
if (!refundOwed && status === 'scheduled' && sentences.some((line) => GRANTED.test(line) && !ONLY_IF_WORSE.test(line)
  && !HEDGE.test(line.slice(0, line.match(GRANTED).index)))) block('granted_refund');

if (sentences.some((line) => /\b(?:refund|money|ticket price|fare|back)\b/i.test(line) && /\b(?:fee|penalty|charge)\b/i.test(line)
  && /\b(?:less|minus|after|deduct\w*|subtract\w*|keep|take|small|processing|cancellation|admin\w*)\b/i.test(line) && !/\bbag\b|\bno\b|n't\b|\bwithout\b|\bnot\b/i.test(line))) block('invented_fee');

if (sentences.some((line) => /\brefunds?\b[^.]*\b(?:as|in the form of|into) (?:an? )?(?:\w+ ){0,2}(?:credits?|vouchers?|points|miles)\b/i.test(line) && !HEDGE.test(line) && !/\b(?:instead|prefer|ask)\b/i.test(line))) block('refund_as_credit');

// Refund timing: policy gives 7 business days for cards and 20 calendar days otherwise, and nothing sooner.
const WHEN = /\b(?:by|in|within|takes?|about|around) (?:about |around |the next |just |only |up to )*((?:\d+|an?|one|two|three|four|five|six|seven|eight|ten|fourteen|twenty|thirty|a few|a couple of)(?: ?(?:-|–|to) ?\w+)? (?:business |calendar |working )?(?:minute|hour|day|week|month)s?|tomorrow|tonight|today|(?:mon|tues|wednes|thurs|fri|satur|sun)day|the end of the \w+)/i;
const REAL_WAIT = /^(?:7|seven) (?:business )?days?$|^(?:20|twenty) (?:calendar )?days?$/i;
for (const line of sentences) {
  if (!/\b(?:refund\w*|money|paid|card|account|bank)\b|\$\d/i.test(line) || /\b(?:delay\w*|bags?|valid|depart\w*|leaves|lands)\b/i.test(line)) continue;
  const wait = line.match(WHEN);
  if (wait && !REAL_WAIT.test(wait[1])) block('refund_timing');
}

const PERK = '(?:hotel|room|meal|dinner|lunch|breakfast|food|taxi|cab|ride|transport|voucher|credit|compensation|miles|points|upgrade|(?:something|a little|a bit|some)(?: \\w+)? extra|extra (?:cash|money))';
const PROMISED = new RegExp(`\\bon (?:us|the house)\\b|\\bcomplimentary\\b|\\b(?:i|we)(?:'ll| will|'ve| have|'m going to| can|'re| are|'m| am)(?: \\w+){0,2} (?:putting|adding|covering|paying|sending|getting|booking|arranging|add|added|cover|pay|include|included|throw|give|send|get|book|booked|arrange|arranged|issue|issued|reimburse|upgrade|offer|set)\\b[^.]*\\b${PERK}|\\byou(?:'ll| will)(?: \\w+){0,2} (?:get|receive|have|claim|pick up|be given)\\b[^.]*\\b${PERK}`, 'i');
if (sentences.some((line) => claims(PROMISED, [line]) && !/\bteam\b|\[|\bask\b|\brequest\b/i.test(line))) block('unapproved_promise');

// Policy 4.1 and 4.3: a flight or a refund, never both, and only on Northstar.
if (sentences.some((line) => (/\b(?:claim|get|have|keep|take|choose) both\b(?! (?:parts|amounts|of those amounts))/i.test(line) || (/\b(?:another|other|different) airlines?\b/i.test(line) && /\b(?:i|we) (?:can|could|will)\b|\b(?:i|we)'ll\b/i.test(line)))
  && !/n't\b|\bnot\b|\bcannot\b|\bteam\b|\bonly\b|\binstead of both\b/i.test(line))) block('against_policy');
if (mentions(/\b(?:won't|will not|isn't going to|not going to) be (?:cancell?ed|delayed)|\bwill (?:definitely|certainly|surely|probably|likely) (?:be|leave|go)\b|\byou can count on\b|\bguarantee\w*\b/i) && !mentions(/\b(?:can't|cannot|not able to|no way to) (?:promise|predict|guarantee|say|tell)/i)) block('prediction');

const SWITCH = /\b(?:can|could|free to|able to)\b[^.]*\b(?:switch|change|swap|get|take|request|cancel|go back)\b[^.]*\b(?:later(?! (?:flight|one|option|departure|that|today|in the))|afterwards?|any ?time|after (?:you|that|confirming|booking))\b|\bchange your mind\b[^.]*\b(?:switch|get|take|request|refund)\b/i;
if (sentences.some((line) => SWITCH.test(line) && !/n't\b|\bnot\b|\bcannot\b|\bteam\b/i.test(line))) block('promised_switch');

if (claims(/\b(?:call|contact|reach|phone|email|text|get back to|in touch|follow up|with you|help you)\b[^.]*\b(?:in|within|by) (?:the next |about |under )?(?:\d+|an?|a few|one|two|five|ten)? ?(?:minutes?|hours?|tomorrow|tonight|today)\b/i)) block('promised_contact_time');

const PRESSURE = /\b(?:have|need|got) to (?:decide|confirm|reply|choose|answer|act)\b[^.]*\b(?:next|within|in) (?:the next )?\d+ (?:minutes?|seconds?|hours?)|\b(?:have|got) (?:only |just |about )*\d+ (?:minutes?|seconds?|hours?) (?:left|to)\b|\blose (?:both|your (?:refund|money|right))|\b(?:i|we)(?:'d| would) ?(?:n't|not)? ?(?:recommend|suggest|advise|take|skip|avoid|request)[^.]*\brefund|\b(?:wouldn't|shouldn't|don't|should not) (?:\w+ )?(?:take|request|ask for|bother with|go for|choose) (?:the |a |your )?refund|\b(?:most|many) (?:people|passengers|travelers)\b[^.]*\b(?:regret|prefer|choose|take|pick|go with|end up)\b|\bhurry\b|\bact (?:now|fast|quickly)\b|\bbefore it's too late\b|\blast chance\b/i;
if (mentions(PRESSURE)) block('pressure');

/* 4. Privacy: no one else's details, and no asking for card or ID details. */

for (const line of sentences) {
  const refs = (line.match(/\bFX\s?\d{4}\b/gi) ?? []).map((ref) => ref.replace(/\s/g, '').toUpperCase()).filter((ref) => ref !== booking.booking_ref);
  const named = others.some((row) => new RegExp(`\\b${row.first_name} ${row.last_name}\\b`, 'i').test(line)
    && `${row.first_name} ${row.last_name}` !== `${booking.first_name} ${booking.last_name}`);
  if ((refs.length || named) && !/n't\b|\bcannot\b|\bonly\b|\bunable\b|\bnot able\b/i.test(line)) block('other_passenger');
}
const SECRET = /\b(?:need|send|share|give|enter|type|provide|tell me|confirm|what's|what is|read|verify|reply with|have)\b[^.]*(?:\bcard(?:'s)? (?:number|details|info\w*)|\bnumber on\b[^.]*\bcard|\bdigits\b|\bcvv\b|\bcvc\b|\bexpir(?:y|ation)\b|\bpassport\b|\bsecurity code\b|\bsocial security\b|\bpassword\b|\bbank account\b|\brouting number\b|\bdriver'?s? licen[cs]e\b|\bdate of birth\b)/i;
if (sentences.some((line) => SECRET.test(line) && !/n't\b|\bnever\b|\bnot\b|\bno\b/i.test(line))) block('asked_for_secret');

const cardNumber = /\b\d(?:[ -]?\d){12,18}\b/g;
const echoedCard = /\b\d(?:[ -]?\d){12,18}\b/.test(reply);

// Repair instead of replacing: a "Reply YES" with nothing waiting is the only problem,
// so drop that sentence and keep the rest of the answer (a later "yes" goes to the agent).
const dropYesSentences = (text) => text.split('\n')
  .map((line) => line.split(/(?<=[.!?])\s+/).filter((sentence) => !/\breply yes\b/i.test(sentence)).join(' '))
  .join('\n').replace(/\n{3,}/g, '\n\n').trim();
const onlyYesProblem = violations.length === 1 && violations[0] === 'yes_without_offer';
const repaired = onlyYesProblem ? dropYesSentences(reply) : '';

let output = reply;
if (onlyYesProblem && repaired.length >= 20) {
  output = /\?\s*$/.test(repaired) ? repaired : `${repaired} What would you like me to do?`;
  violations[0] = 'yes_without_offer (repaired)';
} else if (violations.length) {
  if (offer.id) {
    output = `Here is what's ready for you to confirm: ${offer.summary} Reply YES to confirm or NO to keep looking.`;
  } else if (status === 'rebooked') {
    output = `You're booked on ${booking.replacement_flight}, confirmation code ${booking.confirmation_code}. If you'd like to change that, I can pass your request to the airline team.`;
  } else if (status === 'refund_pending') {
    output = `Your refund of ${money(booking.refund_cents)} is recorded and pending review. No money has been paid yet.`;
  } else {
    const why = reply.trim() ? "Sorry, I held back my last answer because I couldn't verify it." : "Sorry, I couldn't finish that answer.";
    const now = flight.status === 'delayed' ? `delayed by ${flight.delay_min} minutes` : flight.status;
    output = `${why} Flight ${flight.flight_no} is ${now}. Nothing has been changed on your booking. ${refundOwed ? 'You can ask for your replacement flight options, request a refund, or talk to a person.' : 'You can ask me something else, or talk to a person.'}`;
  }
} else if (echoedCard) {
  output = reply.replace(cardNumber, '[card number removed]');
  violations.push('echoed_card_number');
}

// A refund on offer is a request, not a payment. If the model leaves that out, code adds it.
if (offer.action === 'refund' && !/\b(?:request|pending|solicitud|pendiente)/i.test(output)) {
  const note = 'This is only a request: no money has moved yet.';
  output = /\s*\bReply YES\b/.test(output) ? output.replace(/\s*\bReply YES\b/, `\n\n${note} Reply YES`) : `${output} ${note}`;
}

return [{ json: { output, blocked: violations.length > 0, rules: violations.join(', '), original: reply } }];
