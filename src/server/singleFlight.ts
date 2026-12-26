/** Single-flight: concurrent callers with the same key share one execution
 *  of `fn` and receive the same result. The entry is removed as soon as the
 *  execution settles — this deduplicates overlapping calls, it is NOT a
 *  result cache, so the next call after settle runs fresh. */
export function createSingleFlight<T>() {
  const inFlight = new Map<string, Promise<T>>();
  return function singleFlight(key: string, fn: () => Promise<T>): Promise<T> {
    let flight = inFlight.get(key);
    if (!flight) {
      flight = (async () => fn())();
      inFlight.set(key, flight);
      const clear = () => {
        if (inFlight.get(key) === flight) inFlight.delete(key);
      };
      flight.then(clear, clear);
    }
    return flight;
  };
}
