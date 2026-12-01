'use client';

import { Button } from '../common/Button';
import styles from './FilterBar.module.css';

export function SearchBar({
  id = 'workspace-search',
  label = 'Search records',
  value = '',
  onChange,
  placeholder = 'Search...'
}) {
  return (
    <div className={styles.searchWrap}>
      <label htmlFor={id} className="srOnly">
        {label}
      </label>
      <input
        id={id}
        type="search"
        className={styles.searchInput}
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        placeholder={placeholder}
      />
      {value ? (
        <button
          type="button"
          className={styles.clearBtn}
          aria-label="Clear search query"
          onClick={() => onChange?.('')}
        >
          ×
        </button>
      ) : null}
    </div>
  );
}

export function FilterBar({
  searchValue = '',
  onSearchChange = null,
  searchPlaceholder = 'Search by code or name...',
  searchId = 'filterbar-search',
  filters = null,
  actions = null,
  hasActiveFilters = false,
  onResetFilters = null
}) {
  return (
    <section className={styles.filterBar} aria-label="Filters and Search">
      <div className={styles.leftGroup}>
        {typeof onSearchChange === 'function' ? (
          <SearchBar
            id={searchId}
            value={searchValue}
            onChange={onSearchChange}
            placeholder={searchPlaceholder}
          />
        ) : null}
        {filters}
        {hasActiveFilters && typeof onResetFilters === 'function' ? (
          <Button variant="ghost" size="sm" onClick={onResetFilters}>
            Reset Filters
          </Button>
        ) : null}
      </div>
      {actions ? <div className={styles.rightActions}>{actions}</div> : null}
    </section>
  );
}
