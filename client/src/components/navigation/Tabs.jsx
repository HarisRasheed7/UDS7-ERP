'use client';

import { useRef } from 'react';
import styles from './Tabs.module.css';

/**
 * Accessible horizontal tab bar with full WAI-ARIA ArrowLeft / ArrowRight / Home / End
 * keyboard navigation.
 */
export function Tabs({ tabs = [], activeTabId, onSelectTab, label = 'Sections' }) {
  const buttonRefs = useRef([]);

  function handleKeyDown(event, index) {
    if (!Array.isArray(tabs) || tabs.length === 0) return;

    let nextIndex = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const targetTab = tabs[nextIndex];
      onSelectTab?.(targetTab.id);
      buttonRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div className={styles.tabList} role="tablist" aria-label={label}>
      {tabs.map((tab, index) => {
        const isSelected = tab.id === activeTabId;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            disabled={Boolean(tab.disabled)}
            className={`${styles.tabBtn} ${isSelected ? styles.tabBtnActive : ''}`}
            onClick={() => onSelectTab?.(tab.id)}
            onKeyDown={(e) => handleKeyDown(e, index)}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && tab.count !== null ? (
              <span className={styles.countPill}>{tab.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
