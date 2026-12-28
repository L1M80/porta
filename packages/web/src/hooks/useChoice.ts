import { useState } from "react";

/** What the human has chosen in place of the usual value, until that changes. */
export function useChoice<T>(usual: T): [T, (value: T) => void] {
  const [choice, setChoice] = useState<{ value: T; insteadOf: T }>();
  const value = choice && choice.insteadOf === usual ? choice.value : usual;
  return [value, (value) => setChoice({ value, insteadOf: usual })];
}
