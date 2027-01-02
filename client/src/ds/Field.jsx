import { forwardRef, useId } from 'react';
import { cx } from './cx.js';

const CONTROL = 'w-full h-11 px-3 rounded-ds-md bg-ds-bg text-ds-text placeholder:text-ds-text-3 '
  + 'border border-ds-border hover:border-ds-border-strong focus:border-ds-focus focus:outline-none '
  + 'focus-visible:outline-2 focus-visible:outline-offset-0 disabled:opacity-50 disabled:cursor-not-allowed transition-colors';

/**
 * Label + control + hint + error, wired with ids so screen readers announce
 * the label, the hint and the validation message (aria-describedby,
 * aria-invalid). `children(controlProps)` renders a custom control.
 */
export function Field({ label, hint, error, required, id: idProp, className, children }) {
  const autoId = useId();
  const id = idProp || `f${autoId.replace(/:/g, '')}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-semibold text-ds-text">
        {label}{required && <span aria-hidden="true" className="text-ds-danger"> *</span>}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined, required })}
      {hint && <p id={hintId} className="text-xs text-ds-text-3">{hint}</p>}
      {error && <p id={errorId} role="alert" className="text-xs font-semibold text-ds-danger">{error}</p>}
    </div>
  );
}

export const Input = forwardRef(function Input({ label, hint, error, required, id, className, inputClassName, ...rest }, ref) {
  return (
    <Field label={label} hint={hint} error={error} required={required} id={id} className={className}>
      {(p) => <input ref={ref} className={cx(CONTROL, error && 'border-ds-danger', inputClassName)} {...p} {...rest} />}
    </Field>
  );
});

export const Select = forwardRef(function Select({ label, hint, error, required, id, className, options = [], ...rest }, ref) {
  return (
    <Field label={label} hint={hint} error={error} required={required} id={id} className={className}>
      {(p) => (
        <select ref={ref} className={cx(CONTROL, 'pr-8 appearance-none bg-no-repeat', error && 'border-ds-danger')} {...p} {...rest}>
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
    </Field>
  );
});

