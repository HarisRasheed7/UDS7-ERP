'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTheme } from '../../hooks/useTheme';
import { useAuth } from '../../hooks/useAuth';
import { getCommandCenter, recordRecentItem, suggestSearch } from '../../services/searchService';
import styles from './CommandPalette.module.css';

export function CommandPalette({ isOpen, onClose, commands = [], hasActiveOrganization = false }) {
  const router = useRouter();
  const { toggleTheme, theme } = useTheme();
  const { logout } = useAuth();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [centerData, setCenterData] = useState({ commands: [], favorites: [], recents: [] });
  const [liveSuggestions, setLiveSuggestions] = useState([]);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setLiveSuggestions([]);
      return undefined;
    }

    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });

    if (hasActiveOrganization) {
      getCommandCenter()
        .then((res) => {
          setCenterData(res.data || { commands: [], favorites: [], recents: [] });
        })
        .catch(() => {});
    }

    function onWindowKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onWindowKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onWindowKeyDown);
    };
  }, [isOpen, onClose, hasActiveOrganization]);

  useEffect(() => {
    if (!isOpen || !hasActiveOrganization) {
      setLiveSuggestions([]);
      return undefined;
    }
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setLiveSuggestions([]);
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      suggestSearch({ q: trimmed, limit: 8 })
        .then((res) => {
          if (!cancelled) {
            setLiveSuggestions(res.data?.suggestions || []);
          }
        })
        .catch(() => {
          if (!cancelled) setLiveSuggestions([]);
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, hasActiveOrganization, query]);

  const combinedCommands = useMemo(() => {
    const items = [];
    const seenIds = new Set();

    const pushUnique = (entry) => {
      if (!entry || seenIds.has(entry.id)) return;
      seenIds.add(entry.id);
      items.push(entry);
    };

    // 1. Live record matches when searching
    for (const s of liveSuggestions) {
      pushUnique({
        id: `rec-${s.entityType}-${s.entityId}`,
        label: s.title,
        sectionLabel: s.entityType,
        description: s.subtitle || s.identifier || s.actionUrl,
        action: () => {
          recordRecentItem({
            itemType: 'RECORD',
            entityType: s.entityType,
            entityId: s.entityId,
            title: s.title,
            subtitle: s.subtitle || null,
            actionUrl: s.actionUrl
          }).catch(() => {});
          router.push(s.actionUrl);
          onClose();
        }
      });
    }

    // 2. Pinned Favorites when idle or matching query
    for (const fav of centerData.favorites || []) {
      if (!fav.actionUrl) continue;
      pushUnique({
        id: `fav-${fav.id}`,
        label: fav.title,
        sectionLabel: 'Favorite',
        description: fav.subtitle || fav.actionUrl,
        action: () => {
          router.push(fav.actionUrl);
          onClose();
        }
      });
    }

    // 3. Authorized Recents
    for (const rec of centerData.recents || []) {
      if (!rec.actionUrl) continue;
      pushUnique({
        id: `recent-${rec.id}`,
        label: rec.title,
        sectionLabel: 'Recent',
        description: rec.subtitle || rec.actionUrl,
        action: () => {
          router.push(rec.actionUrl);
          onClose();
        }
      });
    }

    // 4. Server-authorized Quick Create & Command Center actions
    for (const cmd of centerData.commands || []) {
      pushUnique({
        id: cmd.id,
        label: cmd.label,
        sectionLabel: cmd.sectionLabel || 'Command',
        description: cmd.description || cmd.href,
        action: () => {
          if (hasActiveOrganization) {
            recordRecentItem({
              itemType: 'ACTION',
              title: cmd.label,
              subtitle: cmd.description || null,
              actionUrl: cmd.href
            }).catch(() => {});
          }
          router.push(cmd.href);
          onClose();
        }
      });
    }

    // 5. Client navigation commands filtered by permissions
    for (const cmd of commands) {
      pushUnique({
        ...cmd,
        action: () => {
          if (hasActiveOrganization) {
            recordRecentItem({
              itemType: 'PAGE',
              title: cmd.label,
              subtitle: cmd.description || null,
              actionUrl: cmd.href
            }).catch(() => {});
          }
          router.push(cmd.href);
          onClose();
        }
      });
    }

    pushUnique({
      id: 'cmd-toggle-theme',
      label: `Switch Theme (${theme === 'ocean-blue' ? 'Midnight Navy' : 'Ocean Blue'})`,
      sectionLabel: 'Appearance',
      description: 'Toggle platform light/dark enterprise palette without reload',
      action: () => {
        toggleTheme();
        onClose();
      }
    });

    pushUnique({
      id: 'cmd-sign-out',
      label: 'Sign Out of Session',
      sectionLabel: 'Session',
      description: 'Revoke active session token and return to login screen',
      action: async () => {
        await logout();
        onClose();
        router.push('/login');
      }
    });

    return items;
  }, [
    liveSuggestions,
    centerData,
    commands,
    hasActiveOrganization,
    router,
    onClose,
    toggleTheme,
    theme,
    logout
  ]);

  const filteredCommands = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return combinedCommands;
    return combinedCommands.filter(
      (cmd) =>
        cmd.id.startsWith('rec-') ||
        cmd.label.toLowerCase().includes(needle) ||
        cmd.sectionLabel.toLowerCase().includes(needle) ||
        (cmd.description && cmd.description.toLowerCase().includes(needle))
    );
  }, [combinedCommands, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!isOpen) {
    return null;
  }

  function handleKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((prev) =>
        filteredCommands.length === 0 ? 0 : (prev + 1) % filteredCommands.length
      );
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((prev) =>
        filteredCommands.length === 0
          ? 0
          : (prev - 1 + filteredCommands.length) % filteredCommands.length
      );
      return;
    }
    if (event.key === 'Enter' && filteredCommands[selectedIndex]) {
      event.preventDefault();
      filteredCommands[selectedIndex].action();
    }
  }

  return (
    <div className={styles.overlay} role="presentation">
      <button
        type="button"
        className={styles.backdropBtn}
        aria-label="Close command palette"
        onClick={onClose}
      />
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label="Command Center">
        <div className={styles.searchRow}>
          <label htmlFor="command-palette-input" className="srOnly">
            Search permitted records, pages, favorites, and commands
          </label>
          <input
            id="command-palette-input"
            ref={inputRef}
            type="text"
            className={styles.searchInput}
            placeholder="Search products, customers, documents, favorites, or commands..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <span className={styles.shortcutTag}>ESC</span>
        </div>

        <div className={styles.list} role="listbox" aria-label="Available commands">
          {filteredCommands.length === 0 ? (
            <div className={styles.emptyRow}>
              No permitted commands or records match &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === selectedIndex}
                className={`${styles.itemBtn} ${idx === selectedIndex ? styles.itemBtnActive : ''}`}
                onClick={cmd.action}
              >
                <span className={styles.itemMeta}>
                  <span className={styles.itemTitle}>{cmd.label}</span>
                  {cmd.description ? (
                    <span className={styles.itemDesc}>{cmd.description}</span>
                  ) : null}
                </span>
                <span className={styles.sectionPill}>{cmd.sectionLabel}</span>
              </button>
            ))
          )}
        </div>

        <div className={styles.footer}>
          <span>Navigate: Up / Down · Execute: Enter</span>
          {hasActiveOrganization && query.trim() ? (
            <button
              type="button"
              className={styles.sectionPill}
              onClick={() => {
                router.push(`/search?q=${encodeURIComponent(query.trim())}`);
                onClose();
              }}
            >
              Open Full Results
            </button>
          ) : (
            <span>Permissions enforced server-side</span>
          )}
        </div>
      </div>
    </div>
  );
}
