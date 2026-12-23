import { forwardRef } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';
import { cx } from './cx.js';
import { BASE, VARIANTS, buttonClasses } from './buttonClasses.js';

function Spinner() {
  return <span aria-hidden="true" className="inline-block w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" />;
}

/**
 * Button with variants, sizes and a loading state. `to` renders a router
 * Link styled the same way. A loading button stays focusable but inert and
 * announces itself as busy.
 */
const Button = forwardRef(function Button(
  { variant, size, block, loading = false, icon, iconRight, to, className, children, disabled, type = 'button', onClick, ...rest },
  ref,
) {
  const classes = buttonClasses({ variant, size, block, className });
  const content = (
    <>
      {loading ? <Spinner /> : icon && <Icon name={icon} size={18} />}
      {children}
      {iconRight && !loading && <Icon name={iconRight} size={18} />}
    </>
  );
  if (to && !disabled) {
    return <Link ref={ref} to={to} className={classes} onClick={onClick} {...rest}>{content}</Link>;
  }
  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {content}
    </button>
  );
});

export default Button;

/** Square icon-only button. `label` is required: it is the accessible name. */
export const IconButton = forwardRef(function IconButton(
  { icon, label, variant = 'ghost', size = 'md', className, iconSize, ...rest },
  ref,
) {
  const dims = size === 'sm' ? 'w-9 h-9 rounded-ds-sm' : 'w-11 h-11 rounded-ds-md';
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={cx(BASE, VARIANTS[variant] || VARIANTS.ghost, dims, className)}
      {...rest}
    >
      <Icon name={icon} size={iconSize || (size === 'sm' ? 18 : 22)} />
    </button>
  );
});
