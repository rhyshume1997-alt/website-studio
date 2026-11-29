import { useState } from 'react';

export interface CounterProps {
  /** Text shown on the button. Editable from Studio when passed as a plain string. */
  label: string;
  /** Starting count. */
  start: number;
}

export default function Counter({ label, start }: CounterProps) {
  const [count, setCount] = useState(start);
  return (
    <button type="button" className="counter" onClick={() => setCount(count + 1)}>
      {label}: <span className="counter-value">{count}</span>
    </button>
  );
}
