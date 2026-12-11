const STORAGE_PREFIX = 'uds7_pos_offline_queue_';

function storageKey(organizationId) {
  return `${STORAGE_PREFIX}${organizationId || 'default'}`;
}

export function readOfflineQueue(organizationId) {
  if (typeof window === 'undefined' || !organizationId) return [];
  try {
    const raw = window.localStorage.getItem(storageKey(organizationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeOfflineQueue(organizationId, items) {
  if (typeof window === 'undefined' || !organizationId) return;
  try {
    window.localStorage.setItem(storageKey(organizationId), JSON.stringify(items || []));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function enqueueOfflineSale(organizationId, salePayload) {
  const existing = readOfflineQueue(organizationId);
  const offlineLocalId =
    salePayload.offlineLocalId ||
    `off-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const entry = {
    ...salePayload,
    offlineLocalId,
    queuedAt: new Date().toISOString()
  };
  const next = [...existing, entry];
  writeOfflineQueue(organizationId, next);
  return next;
}

export function clearSyncedOfflineSales(organizationId, syncedLocalIds = []) {
  const removeSet = new Set(syncedLocalIds);
  const remaining = readOfflineQueue(organizationId).filter(
    (item) => !removeSet.has(item.offlineLocalId)
  );
  writeOfflineQueue(organizationId, remaining);
  return remaining;
}
