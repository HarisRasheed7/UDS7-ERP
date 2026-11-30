'use client';

import { useContext } from 'react';
import { OfflineContext } from '../contexts/OfflineContext';

export function useOfflineStatus() {
  const ctx = useContext(OfflineContext);
  if (!ctx) {
    throw new Error('useOfflineStatus must be used within OfflineProvider.');
  }
  return ctx;
}
