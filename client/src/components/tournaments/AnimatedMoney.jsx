import { useEffect, useRef, useState } from 'react';
import { formatMoney as formatMoneyObj, getActiveCurrency } from '../../utils/money.js';
import { currencyFor } from '../../utils/tournaments.js';

const formatMoney = (amount, code) => formatMoneyObj(amount, currencyFor(code, getActiveCurrency()));

/** Counts up (or down) to `value` so a growing pool visibly grows. */
export default function AnimatedMoney({ value, currency, duration = 900, className = '' }) {
  const [shown, setShown] = useState(Number(value) || 0);
  const from = useRef(Number(value) || 0);
  useEffect(() => {
    const target = Number(value) || 0;
    const start = performance.now();
    const base = from.current;
    if (base === target) return undefined;
    let raf;
    const step = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - (1 - p) ** 3;
      const v = base + (target - base) * eased;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); from.current = target; };
  }, [value, duration]);
  return <span className={`tabular-nums ${className}`}>{formatMoney(Math.round(shown * 100) / 100, currency)}</span>;
}
