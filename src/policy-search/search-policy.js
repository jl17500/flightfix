// Policy lookup: BM25 keyword retrieval over the policy_chunks table (DOT rule + Northstar Conditions).
// Deterministic and citable: every passage comes back with its document and section.
const query = String($('When called by the assistant').first().json.query ?? '').slice(0, 300);
const chunks = $('Load policy chunks').all().map((item) => item.json).filter((row) => row.text);

const SYNONYMS = {
  hotel: ['overnight', 'room', 'accommodation'], meal: ['food', 'voucher', 'eat'], voucher: ['credit', 'meal'],
  refund: ['money', 'back', 'reimburse'], money: ['refund'], compensation: ['cash', 'compensate', 'owed'],
  bag: ['baggage', 'luggage', 'suitcase'], baggage: ['bag'], luggage: ['bag'], late: ['delay'], delay: ['late', 'hours'],
  cancel: ['cancellation', 'cancelled'], long: ['days', 'within', 'fast'], arrive: ['paid', 'due', 'within'], fly: ['rebook', 'route', 'destination'],
  instead: ['different', 'destination', 'rebook'], another: ['rebook', 'different'], airline: ['airlines'], card: ['payment'], credit: ['voucher', 'travel'], wifi: ['fee', 'service'],
};
const STOP = new Set('a an the i my me to of for and or is are be do does can could will would should what when how if in on at it you your we our with this that there get got have has am was'.split(' '));
const stem = (w) => w.replace(/(ations?|ation|ings?|ed|es|s)$/, '') || w;
const tokens = (text) => String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
const expand = (words) => [...new Set(words.flatMap((w) => [w, ...(SYNONYMS[w] ?? []), ...(SYNONYMS[stem(w)] ?? [])]).map(stem))];

const docs = chunks.map((chunk) => tokens(`${chunk.heading} ${chunk.heading} ${chunk.text}`).map(stem));
const avgLen = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(docs.length, 1);
const df = {};
docs.forEach((d) => new Set(d).forEach((w) => { df[w] = (df[w] ?? 0) + 1; }));
const idf = (w) => Math.log(1 + (docs.length - (df[w] ?? 0) + 0.5) / ((df[w] ?? 0) + 0.5));
const k1 = 1.2, b = 0.75;
const q = expand(tokens(query));

const scored = chunks.map((chunk, i) => {
  const d = docs[i];
  const tf = {};
  d.forEach((w) => { tf[w] = (tf[w] ?? 0) + 1; });
  const score = q.reduce((sum, w) => sum + (tf[w] ? idf(w) * (tf[w] * (k1 + 1)) / (tf[w] + k1 * (1 - b + b * d.length / avgLen)) : 0), 0);
  return { chunk, score };
}).filter((row) => row.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);

// Meals and hotels depend on whose fault the disruption was. Staff type the cause, so an unclear one stays null.
const flight = $('Load flight').first().json;
const disrupted = ['cancelled', 'delayed'].includes(flight.status);
const cause = String(flight.status_reason ?? '');
const outside = /\b(?:weather|\w*storms?|snow|ice|icing|fog|winds?|hurricane|lightning|air traffic|atc|security|airport closed)\b/i.test(cause);
const inside = /\b(?:aircraft|crew|maintenance|mechanical|technical|staffing)\b/i.test(cause);
const withinControl = !disrupted || outside === inside ? null : inside;

return [{ json: {
  ok: true,
  query,
  passenger_flight: flight.flight_no ? {
    flight_no: flight.flight_no,
    status: flight.status === 'delayed' ? `delayed ${Number(flight.delay_min) || 0} minutes` : flight.status,
    reason: cause || null,
    within_northstar_control: withinControl,
  } : null,
  found: scored.length > 0,
  passages: scored.map(({ chunk, score }) => ({
    citation: `${chunk.doc_title}, ${chunk.section}: ${chunk.heading}`,
    text: chunk.text,
    url: chunk.url || null,
    score: Math.round(score * 100) / 100,
  })),
  instructions: scored.length
    ? 'Answer only from these passages, in plain words, and name the source in brackets, e.g. [Northstar Conditions §6.2] or [US DOT refund rule]. If they do not answer the question, say so and offer the airline team. Meals and hotels depend on passenger_flight: if within_northstar_control is false, say that the cause (name it) is outside Northstar\'s control, so that voucher or room does not apply here. If it is null, say the airline team decides.'
    : 'No policy passage matched. Say you do not have a policy answer for that and offer the airline team.',
} }];
