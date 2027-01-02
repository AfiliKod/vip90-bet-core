import { cx } from './cx.js';

export const BASE = 'inline-flex items-center justify-center gap-2 font-semibold whitespace-nowrap select-none '
  + 'transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

export const VARIANTS = {
  primary: 'bg-ds-accent text-ds-on-accent hover:bg-ds-accent-strong active:brightness-95',
  secondary: 'bg-ds-surface-2 text-ds-text border border-ds-border hover:bg-ds-surface-3 hover:border-ds-border-strong',
  ghost: 'bg-transparent text-ds-text-2 hover:text-ds-text hover:bg-ds-surface-2',
  danger: 'bg-transparent text-ds-danger border border-ds-danger/50 hover:bg-ds-danger/10',
};

export const SIZES = {
  sm: 'h-9 px-3 text-sm rounded-ds-sm',
  md: 'h-11 px-4 text-sm rounded-ds-md',
  lg: 'h-12 px-5 text-base rounded-ds-md',
};

export function buttonClasses({ variant = 'primary', size = 'md', block = false, className = '' } = {}) {
  return cx(BASE, VARIANTS[variant] || VARIANTS.primary, SIZES[size] || SIZES.md, block && 'w-full', className);
}

