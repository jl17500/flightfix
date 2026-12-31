// Demo flights run the day after the reset, so departures are always upcoming.
// Routes are real New York departures; Northstar Air and the flight numbers are fictional.
// Risk comes from the FlightFix model trained on BTS on-time data (see MODEL below).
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

const demoDay = DateTime.now().setZone('America/New_York').plus({ days: 1 }).startOf('day');
const at = (time, zone) => DateTime.fromISO(`${demoDay.toISODate()}T${time}`, { zone }).toUTC().toISO({ suppressMilliseconds: true });
const zone = (code) => MODEL.airports[code]?.tz ?? 'America/New_York';

// [flight, from, to, local departure, minutes, status, reason, delay]
const flights = [
  ['NS214', 'JFK', 'ORD', '10:20', 165, 'cancelled', 'Aircraft unavailable', 0],
  ['NS408', 'EWR', 'DCA', '11:05', 75, 'delayed', 'Crew scheduling', 60],
  ['NS612', 'LGA', 'ATL', '16:40', 145, 'scheduled', '', 0],
  ['NS510', 'EWR', 'BOS', '18:15', 75, 'delayed', 'Air traffic control: storms in Boston', 210],
  ['NS722', 'JFK', 'LAX', '18:30', 375, 'scheduled', '', 0],
  ['NS316', 'LGA', 'BOS', '11:35', 75, 'scheduled', '', 0],
  ['NS802', 'LGA', 'ORD', '19:45', 160, 'scheduled', '', 0],
  ['NS918', 'EWR', 'DEN', '11:10', 260, 'scheduled', '', 0],
  ['NS430', 'JFK', 'MCO', '14:25', 165, 'scheduled', '', 0],
  ['NS620', 'JFK', 'SFO', '12:10', 380, 'scheduled', '', 0],
  ['NS734', 'LGA', 'DFW', '15:00', 230, 'scheduled', '', 0],
  ['NS846', 'JFK', 'SAN', '14:20', 375, 'scheduled', '', 0],
];

return flights.map(([flight_no, origin, destination, time, duration_min, status, status_reason, delay_min]) => {
  const departs = DateTime.fromISO(`${demoDay.toISODate()}T${time}`, { zone: zone(origin) });
  const score = scoreFlight({ origin, dest: destination, carrier: '', hour: departs.hour, month: departs.month, weekday: departs.weekday - 1 });
  return {
    json: {
      flight_no, origin, destination,
      origin_tz: zone(origin), destination_tz: zone(destination),
      departs_at: at(time, zone(origin)),
      duration_min, status, status_reason, delay_min,
      risk_level: score.level,
      est_risk_pct: score.risk_pct,
      risk_signal: score.level === 'normal'
        ? `${score.times_average}x the US average${score.lowers.length ? ` (${score.lowers.join(', ')})` : ''}`
        : `${score.times_average}x the US average: ${score.raises.join(', ')}`,
    },
  };
});
