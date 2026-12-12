const DB_NAME = 'szrai-generated-media';
const STORE = 'assets';
const MAX_ITEMS = 50; // Limit stored media items to prevent unlimited growth
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open generated-media storage.'));
  });
  return dbPromise;
}

// Track access order for LRU eviction
let accessOrder: string[] = [];

function updateAccessOrder(id: string) {
  accessOrder = accessOrder.filter((entry) => entry !== id);
  accessOrder.push(id);
}

export async function storeGeneratedMedia(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    // LRU: Remove oldest item if over limit before storing new one
    if (accessOrder.length >= MAX_ITEMS) {
      const oldest = accessOrder.shift();
      if (oldest) {
        try {
          transaction.objectStore(STORE).delete(oldest);
        } catch {}
      }
    }
    transaction.objectStore(STORE).put(blob, id);
    updateAccessOrder(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not save generated media.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Generated-media save was interrupted.'));
  });
}

export async function loadGeneratedMedia(id: string): Promise<Blob | undefined> {
  const db = await openDb();
  return new Promise<Blob | undefined>((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    request.onsuccess = () => {
      // Update access order on successful load
      updateAccessOrder(id);
      resolve(request.result as Blob | undefined);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not load generated media.'));
  });
}

/** Remove all expired/media data older than ageMs */
export async function clearExpiredMedia(ageMs: number): Promise<void> {
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    const cutoff = Date.now() - ageMs;
    const request = transaction.objectStore(STORE).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        const storedAt = cursor.value.__storedAt;
        if (storedAt && storedAt < cutoff) {
          cursor.delete();
        }
        cursor.continue();
      } else {
        resolve();
      }
    };
    request.onerror = () => reject(request.error ?? new Error('Could not clear expired media.'));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(request.error ?? new Error('Clear media was interrupted.'));
  });
}