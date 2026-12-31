// Same demo day as the flights. NS214's replacements leave later that day, plus one the next morning.
// NS510 (delayed 3.5 hours) gets two same-route alternatives, because the US DOT rule opens recovery for it too.
const demoDay = DateTime.now().setZone('America/New_York').plus({ days: 1 });
const at = (time, extraDays = 0) => DateTime.fromISO(`${demoDay.plus({ days: extraDays }).toISODate()}T${time}`, { zone: 'America/New_York' })
  .toUTC().toISO({ suppressMilliseconds: true });

const seats = [
  ['NS218', 'NS214', 'JFK', 'ORD', at('12:40'), 165, 14],
  ['NS224', 'NS214', 'JFK', 'ORD', at('15:30'), 165, 8],
  ['NS230', 'NS214', 'JFK', 'ORD', at('10:20', 1), 165, 6],
  ['NS236', 'NS214', 'JFK', 'ORD', at('18:10'), 165, 1],
  ['NS512', 'NS510', 'EWR', 'BOS', at('19:30'), 75, 6],
  ['NS514', 'NS510', 'EWR', 'BOS', at('07:10', 1), 75, 9],
];

return seats.map(([flight_no, replaces_flight, origin, destination, departs_at, duration_min, seats_left]) => ({
  json: { flight_no, replaces_flight, origin, destination, departs_at, duration_min, seats_left },
}));
