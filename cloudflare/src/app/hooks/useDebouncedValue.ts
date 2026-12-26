import { useEffect, useState } from 'react';

/**
 * Returns `value` delayed by `delayMs` of quiet time. Search inputs keep
 * their local state immediate (typing never lags); only the expensive
 * filtering downstream reads the debounced copy.
 */
export function useDebouncedValue<T>(value: T, delayMs = 180): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    if (Object.is(value, debounced)) return;
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, delayMs]);

  return debounced;
}
