import { useRef } from 'react';
import Icon from './Icon.jsx';
import { cx } from './cx.js';

/**
 * WAI-ARIA tabs with roving tabindex: arrows move between tabs, Home/End
 * jump, the active tab is the only one in the tab order. Controlled: the
 * parent owns `value` (pages keep it in the URL so tabs are linkable).
 */
export function Tabs({ tabs, value, onChange, label, idPrefix = 'tab' }) {
  const refs = useRef([]);
  function onKeyDown(e, index) {
    const last = tabs.length - 1;
    let next = null;
    if (e.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (e.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    onChange(tabs[next].id);
  }
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto no-scrollbar border-b border-ds-border">
      {tabs.map((tab, i) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            ref={el => { refs.current[i] = el; }}
            role="tab"
            type="button"
            id={`${idPrefix}-${tab.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={e => onKeyDown(e, i)}
            className={cx(
              'relative inline-flex items-center gap-2 h-11 px-3 text-sm font-semibold whitespace-nowrap transition-colors',
              selected ? 'text-ds-text' : 'text-ds-text-3 hover:text-ds-text-2',
            )}
          >
            {tab.icon && <Icon name={tab.icon} size={18} />}
            {tab.label}
            <span aria-hidden="true" className={cx('absolute left-2 right-2 -bottom-px h-0.5 rounded-full', selected ? 'bg-ds-accent' : 'bg-transparent')} />
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({ id, idPrefix = 'tab', active, children }) {
  if (!active) return null;
  return (
    <div role="tabpanel" id={`${idPrefix}-panel-${id}`} aria-labelledby={`${idPrefix}-${id}`} tabIndex={0} className="pt-6 focus-visible:outline-offset-4">
      {children}
    </div>
  );
}
