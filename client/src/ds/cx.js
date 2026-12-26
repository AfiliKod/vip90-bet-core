/** Joins truthy class names. Tiny on purpose: no dependency for this. */
export function cx(...parts) {
  return parts.flat(Infinity).filter(Boolean).join(' ');
}
