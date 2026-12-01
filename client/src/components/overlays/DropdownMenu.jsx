'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '../common/Button';
import styles from './DropdownMenu.module.css';

export function DropdownMenu({
  label = 'Actions',
  items = [],
  align = 'right',
  variant = 'secondary',
  size = 'md'
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const itemRefs = useRef([]);

  useEffect(() => {
    if (!open) return undefined;

    function handleOutsideClick(event) {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        setOpen(false);
      }
    }

    function handleEscape(event) {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }

    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  function handleMenuKeyDown(event, index) {
    if (!items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      itemRefs.current[(index + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      itemRefs.current[(index - 1 + items.length) % items.length]?.focus();
    }
  }

  return (
    <div ref={rootRef} className={styles.wrap}>
      <Button
        variant={variant}
        size={size}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {label} ▾
      </Button>

      {open ? (
        <div
          className={`${styles.menu} ${align === 'left' ? styles.alignLeft : ''}`}
          role="menu"
          aria-label={label}
        >
          {items.map((item, idx) => (
            <button
              key={item.id || item.label}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              disabled={Boolean(item.disabled)}
              className={`${styles.item} ${item.destructive ? styles.itemDanger : ''}`}
              onClick={() => {
                setOpen(false);
                item.onClick?.();
              }}
              onKeyDown={(e) => handleMenuKeyDown(e, idx)}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
