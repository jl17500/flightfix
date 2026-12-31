// One row per replacement flight opened for the cancelled flight.
return $('Plan cancellation').first().json.seats.map((seat) => ({ json: seat }));
