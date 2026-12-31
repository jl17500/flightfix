// Every demo email goes to this inbox. Set it to one you own before you send anything.
const DEMO_EMAIL = 'demo-inbox@example.com';

const rows = [
  ["FX1001", "Maya", "Chen", "NS214", 24000, 4850],
  ["FX1002", "Alex", "Rivera", "NS214", 26200, 5150],
  ["FX1003", "Jordan", "Blake", "NS214", 28400, 5450],
  ["FX1004", "Sofia", "Patel", "NS214", 30600, 4850],
  ["FX1005", "Liam", "Brooks", "NS214", 32800, 5150],
  ["FX1006", "Emma", "Davis", "NS214", 24000, 5450],
  ["FX1007", "Noah", "Park", "NS214", 26200, 4850],
  ["FX1008", "Olivia", "Reed", "NS214", 28400, 5150],
  ["FX1101", "Maya", "Patel", "NS408", 24000, 4850],
  ["FX1102", "Alex", "Brooks", "NS408", 26200, 5150],
  ["FX1501", "Maya", "Cooper", "NS316", 24000, 4850],
  ["FX1502", "Alex", "Bennett", "NS316", 26200, 5150],
  // NS612 (LGA-ATL) is cancelled live in the demo; the audience joins as these 30 passengers.
  ["FX1601", "Priya", "Shah", "NS612", 18900, 3950],
  ["FX1602", "Daniel", "Kim", "NS612", 21400, 4150],
  ["FX1603", "Grace", "Okafor", "NS612", 19600, 3950],
  ["FX1604", "Marcus", "Webb", "NS612", 23800, 4350],
  ["FX1605", "Elena", "Rossi", "NS612", 17900, 3950],
  ["FX1606", "Kenji", "Tanaka", "NS612", 22800, 4150],
  ["FX1607", "Fatima", "Haddad", "NS612", 18900, 4350],
  ["FX1608", "Lucas", "Silva", "NS612", 25600, 3950],
  ["FX1609", "Hannah", "Berg", "NS612", 19600, 4150],
  ["FX1610", "Omar", "Farouk", "NS612", 21400, 4350],
  ["FX1611", "Sienna", "Lane", "NS612", 17900, 4150],
  ["FX1612", "Tomas", "Novak", "NS612", 22800, 3950],
  ["FX1613", "Aisha", "Bello", "NS612", 23800, 4150],
  ["FX1614", "Ryan", "Murphy", "NS612", 18900, 4350],
  ["FX1615", "Mei", "Lin", "NS612", 19600, 3950],
  ["FX1616", "Diego", "Ortiz", "NS612", 25600, 4150],
  ["FX1617", "Nora", "Hale", "NS612", 21400, 3950],
  ["FX1618", "Samir", "Qureshi", "NS612", 17900, 4350],
  ["FX1619", "Chloe", "Dubois", "NS612", 22800, 4150],
  ["FX1620", "Ibrahim", "Mensah", "NS612", 23800, 3950],
  ["FX1621", "Leah", "Cohen", "NS612", 18900, 4150],
  ["FX1622", "Mateo", "Ruiz", "NS612", 19600, 4350],
  ["FX1623", "Yuki", "Sato", "NS612", 21400, 3950],
  ["FX1624", "Ben", "Walsh", "NS612", 25600, 4150],
  ["FX1625", "Zara", "Ahmed", "NS612", 17900, 3950],
  ["FX1626", "Andre", "Moreau", "NS612", 22800, 4350],
  ["FX1627", "Ivy", "Chen", "NS612", 23800, 4150],
  ["FX1628", "Felix", "Bauer", "NS612", 18900, 3950],
  ["FX1629", "Rosa", "Vega", "NS612", 19600, 4150],
  ["FX1630", "Kai", "Akana", "NS612", 21400, 4350],
  // NS510 (EWR-BOS) is delayed 3.5 hours: under the US DOT rule these passengers can rebook or take a refund.
  ["FX1701", "Ethan", "Ward", "NS510", 15900, 3650],
  ["FX1702", "Lily", "Grant", "NS510", 16900, 3650]
];

return rows.map(([booking_ref, first_name, last_name, flight_no, base_cents, tax_cents]) => ({
  json: {
    booking_ref, first_name, last_name, flight_no, base_cents, tax_cents,
    email: DEMO_EMAIL,
    recovery_status: ['NS214', 'NS510'].includes(flight_no) ? 'waiting' : 'scheduled',
    replacement_flight: '', confirmation_code: '', refund_cents: 0, help_reason: '', follow_up: '',
    notified_at: '', notified_flight: '', claimed_at: '',
  },
}));
