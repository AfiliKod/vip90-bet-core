import { cx } from './cx.js';

/**
 * Material Symbols glyph (Apache-2.0, self-hosted subset — see index.css).
 * Decorative by default; pass `label` only when the icon carries meaning on
 * its own. New names must exist in public/fonts/material-symbols-outlined-subset.json
 * (client/test/iconSubset.test.js checks it).
 */
export default function Icon({ name, label, size = 20, className = '' }) {
  return (
    <span
      className={cx('material-symbols-outlined select-none shrink-0', className)}
      style={{ fontSize: size, width: size, height: size, lineHeight: `${size}px` }}
      aria-hidden={label ? undefined : 'true'}
      role={label ? 'img' : undefined}
      aria-label={label}
    >
      {name}
    </span>
  );
}
