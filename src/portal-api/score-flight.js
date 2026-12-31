// GET /flightfix/risk: "name your flight home". Scores any US domestic flight with the FlightFix model.
// ?options=1 returns the airports and airlines the model knows.
// The newest row in the risk_model table is the live model (retraining = inserting a new row).
const MODEL = JSON.parse($('Load risk model').all().map((item) => item.json).filter((row) => row.model_json).sort((a, b) => b.id - a.id)[0].model_json);
// FlightFix disruption model: trained on BTS on-time data for every US domestic flight (2024), tested on 2025.
// Each feature adds its historical log-odds shift times a learned weight; unknown values add nothing.
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
const hourLabel = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;

function scoreFlight({ origin, dest, carrier, hour, month, weekday }) {
  const values = { origin, dest, route: `${origin}-${dest}`, carrier: carrier || '', hour: String(hour), month: String(month), weekday: String(weekday) };
  let z = MODEL.intercept;
  const parts = [];
  for (const [feature, weight] of Object.entries(MODEL.weights)) {
    const shift = MODEL.tables[feature][values[feature]];
    if (shift === undefined) continue;
    z += weight * shift;
    parts.push({ feature, value: values[feature], effect: weight * shift });
  }
  const risk = sigmoid(z);
  const average = MODEL.prior_pct / 100;
  const routeShift = MODEL.tables.route[values.route];
  const routeRate = routeShift === undefined ? null : sigmoid(Math.log(average / (1 - average)) + routeShift);
  const describe = ({ feature, value }) => ({
    origin: `Departures from ${value}`,
    dest: `Flights to ${value}`,
    route: `The ${value.replace('-', ' to ')} route`,
    carrier: MODEL.carriers[value] ?? value,
    hour: `${hourLabel(Number(value))} departures`,
    month: MONTHS[Number(value) - 1],
    weekday: WEEKDAYS[Number(value)],
  }[feature]);
  const ratio = risk / average;
  return {
    risk_pct: Math.round(risk * 1000) / 10,
    average_pct: MODEL.prior_pct,
    times_average: Math.round(ratio * 10) / 10,
    route_history_pct: routeRate === null ? null : Math.round(routeRate * 1000) / 10,
    level: ratio >= 2 ? 'high' : ratio >= 1.4 ? 'medium' : ratio >= 1.1 ? 'low' : 'normal',
    raises: parts.filter((p) => p.effect > 0.05).sort((a, b) => b.effect - a.effect).slice(0, 3).map(describe),
    lowers: parts.filter((p) => p.effect < -0.05).sort((a, b) => a.effect - b.effect).slice(0, 2).map(describe),
  };
}

const q = $('Risk request').first().json.query ?? {};
if (q.options) {
  return [{ json: { status: 200, response: {
    ok: true,
    origins: Object.keys(MODEL.tables.origin).sort().map((code) => ({ code, name: MODEL.airports[code]?.name ?? code })),
    destinations: Object.keys(MODEL.tables.dest).sort().map((code) => ({ code, name: MODEL.airports[code]?.name ?? code })),
    popular_origins: ['JFK', 'LGA', 'EWR'],
    carriers: Object.entries(MODEL.carriers).map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name)),
    model: { trained_on: MODEL.trained_on, target: MODEL.target, ...MODEL.metrics },
  } } }];
}

const origin = String(q.origin ?? '').toUpperCase().trim();
const dest = String(q.dest ?? '').toUpperCase().trim();
const carrier = String(q.carrier ?? '').toUpperCase().trim();
const hour = Number(q.hour);
const date = DateTime.fromISO(String(q.date ?? ''), { zone: 'America/New_York' });
const bad = (message) => [{ json: { status: 400, response: { ok: false, error: 'bad_request', message } } }];
if (!MODEL.tables.origin[origin]) return bad('Choose a US airport code the model knows, like JFK.');
if (origin === dest) return bad('Origin and destination must differ.');
if (!/^[A-Z]{3}$/.test(dest)) return bad('Choose a destination airport code, like ATL.');
if (!date.isValid) return bad('Choose a date (YYYY-MM-DD).');
if (!Number.isInteger(hour) || hour < 0 || hour > 23) return bad('Choose a departure hour from 0 to 23.');

const score = scoreFlight({ origin, dest, carrier, hour, month: date.month, weekday: date.weekday - 1 });
return [{ json: { status: 200, response: {
  ok: true,
  flight: { origin, dest, carrier: carrier || null, carrier_name: MODEL.carriers[carrier] ?? null, date: date.toISODate(), hour },
  known_route: MODEL.tables.route[`${origin}-${dest}`] !== undefined,
  ...score,
  month_in_training: (MODEL.months_seen ?? []).includes(String(date.month)),
  explanation: `Chance of cancellation, diversion or a 3+ hour arrival delay. Trained on 2024 BTS flights and tested on ${MODEL.metrics.test_flights.toLocaleString('en-US')} flights from 2025. A historical estimate, not a forecast of this week's weather.`,
} } }];
