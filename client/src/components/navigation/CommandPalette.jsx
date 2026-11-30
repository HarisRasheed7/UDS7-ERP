'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTheme } from '../../hooks/useTheme';
import { useAuth } from '../../hooks/useAuth';
import styles from './CommandPalette.module.css';

export function CommandPalette({ isOpen, onClose, commands = [] }) {
  const router = useRouter();
  const { toggleTheme, theme } = useTheme();
  const { logout } = useAuth();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);

  const combinedCommands = useMemo(() => {
    const baseActions = commands.map((cmd) => ({
      ...cmd,
      action: () => {
        router.push(cmd.href);
        onClose();
      }
    }));

    baseActions.push({
      id: 'cmd-toggle-theme',
      label: `Switch Theme (${theme === 'ocean-blue' ? 'Midnight Navy' : 'Ocean Blue'})`,
      sectionLabel: 'Appearance',
      description: 'Toggle platform light/dark enterprise palette without reload',
      action: () => {
        toggleTheme();
        onClose();
      }
    });

    baseActions.push({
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

    return baseActions;
  }, [commands, router, onClose, toggleTheme, theme, logout]);

  const filteredCommands = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return combinedCommands;
    return combinedCommands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(needle) ||
        cmd.sectionLabel.toLowerCase().includes(needle) ||
        (cmd.description && cmd.description.toLowerCase().includes(needle))
    );
  }, [combinedCommands, query]);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setSelectedIndex(0);
      return undefined;
    }
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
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
  }, [isOpen, onClose]);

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
            Search permitted screens and commands
          </label>
          <input
            id="command-palette-input"
            ref={inputRef}
            type="text"
            className={styles.searchInput}
            placeholder="Jump to module, workspace, or action..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <span className={styles.shortcutTag}>ESC</span>
        </div>

        <div className={styles.list} role="listbox" aria-label="Available commands">
          {filteredCommands.length === 0 ? (
            <div className={styles.emptyRow}>
              No permitted commands match &ldquo;{query}&rdquo;.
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
          <span>Permissions enforced server-side</span>
        </div>
      </div>
    </div>
  );
}
