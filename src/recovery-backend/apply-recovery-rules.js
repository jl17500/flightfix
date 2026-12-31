const request = $('When called by the assistant').first().json;
const booking = $('Load booking').first().json;
const flight = $('Load flight').first().json;
const seats = $('Load replacement seats').all().map((item) => item.json).filter((row) => row.flight_no);
const proposal = $('Load open proposal').first().json;

const PROPOSAL_TTL_MINUTES = 10;
const MAX_OPTIONS = 5;
const FINAL_STATUSES = ['rebooked', 'refund_pending'];

const money = (cents) => `$${(Number(cents) / 100).toFixed(2)}`;
const toLocal = (iso, zone) => DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone);
const timeLabel = (dt) => dt.toFormat('h:mm a ZZZZ');
const dateLabel = (dt) => dt.toFormat('ccc, LLL d');
const minutesOfDay = (dt) => dt.hour * 60 + dt.minute;

const respond = (kind, response, extra = {}) => [{ json: { kind, response, ...extra } }];
const refuse = (error, message) => respond('reply', { ok: false, error, message });

if (!booking.booking_ref) {
  return refuse('booking_not_found', 'No booking is linked to this conversation.');
}
if (!flight.flight_no) {
  return refuse('flight_not_found', `Flight ${booking.flight_no} could not be found.`);
}

const originZone = flight.origin_tz;
const destinationZone = flight.destination_tz;
const departure = toLocal(flight.departs_at, originZone);
const arrival = toLocal(flight.departs_at, destinationZone).plus({ minutes: flight.duration_min });
const travelDay = departure.toISODate();
const hasOutcome = FINAL_STATUSES.includes(booking.recovery_status);
const refundCents = Number(booking.base_cents) + Number(booking.tax_cents);

// US DOT refund rule (in force since Oct 28, 2024): a full refund is owed when the airline cancels the flight
// or a domestic flight is delayed 3+ hours (6+ international), and the passenger does not take a replacement.
const SIGNIFICANT_DELAY_MIN = 180;
const delayMin = flight.status === 'delayed' ? Number(flight.delay_min) || 0 : 0;
const disruption = flight.status === 'cancelled' ? 'cancelled' : delayMin >= SIGNIFICANT_DELAY_MIN ? 'significant_delay' : null;
const refundBasis = disruption === 'cancelled'
  ? 'US DOT rule: the airline cancelled the flight'
  : disruption ? `US DOT rule: a domestic delay of 3+ hours (${delayMin} minutes)` : null;
const REFUND_TIMING = 'It goes back to the original form of payment, normally within 7 business days for card purchases.';

function describeOutcome() {
  if (booking.recovery_status === 'rebooked') {
    return { type: 'rebooked', flight_no: booking.replacement_flight, confirmation_code: booking.confirmation_code };
  }
  if (booking.recovery_status === 'refund_pending') {
    return { type: 'refund_requested', amount: money(booking.refund_cents), paid: false };
  }
  return null;
}

function describeSeat(seat) {
  const leaves = toLocal(seat.departs_at, originZone);
  const lands = toLocal(seat.departs_at, destinationZone).plus({ minutes: seat.duration_min });
  return {
    flight_no: seat.flight_no,
    date: dateLabel(leaves),
    departs: `${seat.origin} ${timeLabel(leaves)}`,
    arrives: `${seat.destination} ${timeLabel(lands)}`,
    same_day: leaves.toISODate() === travelDay,
    seats_left: seat.seats_left,
    nonstop: true,
    _arrival: lands,
    _departure: leaves,
  };
}

function parseClock(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  const match = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (match[3] === 'pm' && hour < 12) hour += 12;
  if (match[3] === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return undefined;
  return hour * 60 + minute;
}

function withinLimit(moment, limit, direction) {
  if (limit === null) return true;
  const day = moment.toISODate();
  if (direction === 'before') return day < travelDay || (day === travelDay && minutesOfDay(moment) <= limit);
  return day > travelDay || (day === travelDay && minutesOfDay(moment) >= limit);
}

const hasLeft = (seat) => DateTime.fromISO(seat.departs_at) <= DateTime.utc();

function openOptions(limits = {}) {
  return seats
    .filter((seat) => Number(seat.seats_left) > 0 && !hasLeft(seat) && seat.origin === flight.origin && seat.destination === flight.destination)
    .map(describeSeat)
    .filter((option) =>
      withinLimit(option._arrival, limits.arrive_before ?? null, 'before') &&
      withinLimit(option._arrival, limits.arrive_after ?? null, 'after') &&
      withinLimit(option._departure, limits.depart_before ?? null, 'before') &&
      withinLimit(option._departure, limits.depart_after ?? null, 'after'))
    .sort((a, b) => a._arrival.toMillis() - b._arrival.toMillis());
}

const publicOption = ({ _arrival, _departure, ...option }) => option;

const isDelayed = flight.status === 'delayed';
const delayMinutes = Number(flight.delay_min) || 0;

const flightView = {
  flight_no: flight.flight_no,
  route: `${flight.origin} to ${flight.destination}`,
  status: flight.status,
  reason: flight.status_reason || null,
  date: dateLabel(departure),
  scheduled_departure: `${flight.origin} ${timeLabel(departure)}`,
  scheduled_arrival: `${flight.destination} ${timeLabel(arrival)}`,
  delay_minutes: isDelayed ? delayMinutes : 0,
  new_departure: isDelayed ? `${flight.origin} ${timeLabel(departure.plus({ minutes: delayMinutes }))}` : null,
  new_arrival: isDelayed ? `${flight.destination} ${timeLabel(arrival.plus({ minutes: delayMinutes }))}` : null,
};

const recoveryClosed = () => {
  if (!disruption) {
    const status = flight.status === 'delayed' ? `delayed ${delayMin} minutes` : flight.status;
    return refuse('flight_not_cancelled', `Flight ${flight.flight_no} is ${status}. Under US DOT rules, replacement flights and a refund open once the flight is cancelled or a domestic delay reaches 3 hours.`);
  }
  if (hasOutcome) {
    return refuse('outcome_already_recorded', 'This booking already has a recorded outcome. Changes must be reviewed by the airline team.');
  }
  return null;
};

const emailTo = (subject, lines) => (booking.email
  ? { email: booking.email, subject, body: [`Hi ${booking.first_name},`, '', ...lines, '', 'Northstar Air'].join('\n') }
  : null);

const expiresAt = () => DateTime.utc().plus({ minutes: PROPOSAL_TTL_MINUTES }).toISO();

switch (request.action) {
  case 'get_booking':
    return respond('reply', {
      ok: true,
      booking_ref: booking.booking_ref,
      first_name: booking.first_name,
      flight_no: booking.flight_no,
      // Without this the assistant once filled the gap itself and called a cancelled flight "scheduled normally".
      flight: flightView,
      replacement_and_refund_open: Boolean(disruption) && !hasOutcome,
      recovery_status: booking.recovery_status,
      outcome: describeOutcome(),
      open_help_request: booking.help_reason || booking.follow_up || null,
    });

  case 'get_flight_status':
    return respond('reply', { ok: true, flight: flightView });

  case 'search_alternatives': {
    const blocked = recoveryClosed();
    if (blocked) return blocked;
    const limits = {
      arrive_before: parseClock(request.arrive_before),
      arrive_after: parseClock(request.arrive_after),
      depart_before: parseClock(request.depart_before),
      depart_after: parseClock(request.depart_after),
    };
    if (Object.values(limits).includes(undefined)) {
      return refuse('invalid_time', 'Time limits must be local times such as 15:00 or 3:00 PM.');
    }
    const all = openOptions();
    const matches = openOptions(limits);
    const notListed = Math.max(0, matches.length - MAX_OPTIONS);
    return respond('reply', {
      ok: true,
      options: matches.slice(0, MAX_OPTIONS).map(publicOption),
      matching_count: matches.length,
      not_listed: notListed,
      open_count: all.length,
      earliest_open: all.length ? publicOption(all[0]) : null,
      note: `Times are local to each airport. Options are ranked by earliest arrival.${notListed ? ` ${notListed} more match but are not listed: say so, and search again with time limits before telling the passenger that a flight doesn't exist.` : ''}`,
    });
  }

  case 'recovery_page': {
    // Everything the passenger's recovery page shows, from the same rules the assistant uses.
    const open = Boolean(disruption) && !hasOutcome;
    const outcome = describeOutcome();
    if (outcome?.type === 'rebooked') {
      const seat = seats.find((row) => row.flight_no === booking.replacement_flight);
      if (seat) {
        const { date, departs, arrives } = describeSeat(seat);
        Object.assign(outcome, { date, departs, arrives });
      }
    }
    return respond('reply', {
      ok: true,
      passenger: { first_name: booking.first_name, last_name: booking.last_name, booking_ref: booking.booking_ref },
      recovery_status: booking.recovery_status,
      outcome,
      help_request: booking.help_reason || booking.follow_up || null,
      flight: flightView,
      options: open ? openOptions().slice(0, MAX_OPTIONS).map(publicOption) : [],
      refund: open ? { base_fare: money(booking.base_cents), taxes_and_fees: money(booking.tax_cents), total: money(refundCents), rule: refundBasis, timing: REFUND_TIMING } : null,
      // Changes whenever the demo data is reloaded, so the page can drop a chat that belongs to old data.
      data_version: booking.createdAt ?? null,
    });
  }

  case 'get_refund_quote':
    return respond('reply', {
      ok: true,
      eligible: Boolean(disruption) && !hasOutcome,
      rule: refundBasis ?? 'Under US DOT rules a refund is owed only after a cancellation or a domestic delay of 3+ hours.',
      base_fare: money(booking.base_cents),
      taxes_and_fees: money(booking.tax_cents),
      total: money(refundCents),
      note: `Owed only if the passenger does not fly: taking a replacement flight, or the delayed flight, gives it up. ${REFUND_TIMING} In this demo no money moves.`,
    });

  case 'stage_booking': {
    const blocked = recoveryClosed();
    if (blocked) return blocked;
    const wanted = String(request.flight_no ?? '').trim().toUpperCase();
    const option = openOptions().find((candidate) => candidate.flight_no === wanted);
    if (!option) {
      return refuse('option_unavailable', `${wanted || 'That flight'} is not an open replacement option for this booking. Search alternatives again.`);
    }
    const summary = `Replace ${flight.flight_no} with ${option.flight_no} on ${option.date}: departs ${option.departs}, arrives ${option.arrives}. Nonstop, economy, no extra charge.`;
    return respond('stage', {
      ok: true,
      staged: true,
      summary,
      next_step: 'Show this summary and ask the passenger to reply YES to confirm or NO to keep looking. Nothing is booked yet.',
    }, {
      proposal: { booking_ref: booking.booking_ref, session_id: request.session_id, action: 'book', flight_no: option.flight_no, amount_cents: 0, summary, status: 'open', expires_at: expiresAt() },
    });
  }

  case 'stage_refund': {
    const blocked = recoveryClosed();
    if (blocked) return blocked;
    const summary = `Refund owed under US DOT rules for unused ticket ${booking.booking_ref}: base fare ${money(booking.base_cents)} plus taxes and fees ${money(booking.tax_cents)}, total ${money(refundCents)}, back to your original form of payment. This replaces a new flight. It is a request, pending processing: no money has moved yet.`;
    return respond('stage', {
      ok: true,
      staged: true,
      summary,
      next_step: 'Show this summary and ask the passenger to reply YES to submit the request or NO to keep their options open. Nothing is submitted yet.',
    }, {
      proposal: { booking_ref: booking.booking_ref, session_id: request.session_id, action: 'refund', flight_no: '', amount_cents: refundCents, summary, status: 'open', expires_at: expiresAt() },
    });
  }

  case 'create_help_case': {
    const reason = String(request.reason ?? '').trim().slice(0, 120) || 'Passenger asked for help';
    const note = String(request.note ?? '').trim().slice(0, 500);
    const asFollowUp = hasOutcome || !disruption;
    return respond('case', {
      ok: true,
      case_opened: true,
      reason,
      next_step: 'Tell the passenger the airline team will contact them using the details on the booking.',
    }, {
      helpCase: { booking_ref: booking.booking_ref, reason, note, source: 'assistant', status: 'open' },
      bookingUpdate: asFollowUp
        ? { recovery_status: booking.recovery_status, help_reason: booking.help_reason, follow_up: reason }
        : { recovery_status: 'needs_help', help_reason: reason, follow_up: booking.follow_up },
    });
  }

  case 'commit': {
    if (!proposal.id) {
      return refuse('nothing_to_confirm', 'There is nothing waiting for confirmation, so nothing was changed.');
    }
    if (DateTime.fromISO(proposal.expires_at) < DateTime.utc()) {
      return refuse('proposal_expired', 'That selection expired, so nothing was changed. Please choose again.');
    }
    const blocked = recoveryClosed();
    if (blocked) return blocked;

    if (proposal.action === 'book') {
      const seat = seats.find((row) => row.flight_no === proposal.flight_no) ?? {};
      if (seat.flight_no && hasLeft(seat)) {
        return refuse('flight_departed', `${proposal.flight_no} has already left, so nothing was booked. Ask me what's still available.`);
      }
      const option = seat.flight_no ? describeSeat(seat) : null;
      const confirmationCode = `NX${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      return respond('commit', {
        ok: true,
        message: `Confirmed. You're booked on ${proposal.flight_no}, ${option?.date}: departs ${option?.departs}, arrives ${option?.arrives}. Your confirmation code is ${confirmationCode}. ${flight.status === 'cancelled' ? 'Your original flight stays cancelled' : `Your seat on delayed flight ${flight.flight_no} is released`}, and no refund was requested.`,
        notify: emailTo(
          `Your new flight ${proposal.flight_no} is confirmed (${booking.booking_ref})`,
          [
            `Your replacement flight is confirmed.`,
            '',
            `Booking: ${booking.booking_ref}`,
            `New flight: ${proposal.flight_no}, ${option?.date}`,
            `Departs: ${option?.departs}`,
            `Arrives: ${option?.arrives}`,
            `Confirmation code: ${confirmationCode}`,
            '',
            flight.status === 'cancelled' ? `Your original flight ${flight.flight_no} remains cancelled. No refund was requested.` : `Your seat on delayed flight ${flight.flight_no} is released. No refund was requested.`,
          ],
        ),
      }, {
        plan: {
          action: 'book',
          proposal_id: proposal.id,
          seat_id: seat.id ?? 0,
          bookingUpdate: { recovery_status: 'rebooked', replacement_flight: proposal.flight_no, confirmation_code: confirmationCode, refund_cents: 0, help_reason: '' },
        },
        soldOut: {
          ok: false,
          error: 'sold_out',
          message: `Sorry, the last seat on ${proposal.flight_no} was taken before your confirmation came through. Nothing was booked and your ticket is unchanged. I've flagged your booking for our team. Ask me for your options to see what's still open, or request a refund instead.`,
        },
      });
    }

    return respond('commit', {
      ok: true,
      message: `Your refund request for ${money(proposal.amount_cents)} is submitted under US DOT rules. ${REFUND_TIMING.replace('It goes', 'It will go')} It's pending processing: no money has been paid yet, and no replacement flight was booked.`,
      notify: emailTo(
        `We received your refund request (${booking.booking_ref})`,
        [
          `We received your refund request for the unused ticket on ${disruption === 'cancelled' ? 'cancelled' : 'significantly delayed'} flight ${flight.flight_no}. Under US DOT rules this refund is owed in full.`,
          '',
          `Booking: ${booking.booking_ref}`,
          `Requested amount: ${money(proposal.amount_cents)}`,
          `Status: pending processing`,
          '',
          `No money has been paid yet. ${REFUND_TIMING} No replacement flight was booked.`,
        ],
      ),
    }, {
      plan: {
        action: 'refund',
        proposal_id: proposal.id,
        bookingUpdate: { recovery_status: 'refund_pending', replacement_flight: '', confirmation_code: '', refund_cents: Number(proposal.amount_cents), help_reason: '' },
      },
    });
  }

  default:
    return refuse('unknown_action', `Unsupported action: ${request.action}`);
}
