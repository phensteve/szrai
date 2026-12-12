const DB_NAME = 'szrai';
const STORE = 'kv';

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function idbGet<T = any>(key: string): Promise<T | undefined> {
  try {
    return await idbGetStrict<T>(key);
  } catch {
    return undefined;
  }
}

export async function idbGetStrict<T = any>(key: string): Promise<T | undefined> {
  const db = await open();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function idbSet(key: string, value: any): Promise<void> {
  try {
    await idbSetStrict(key, value);
  } catch {
    /* non-fatal */
  }
}

export async function idbSetStrict(key: string, value: any): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write was aborted.'));
  });
}

export async function idbDel(key: string): Promise<void> {
  try {
    await idbDelStrict(key);
  } catch {
    /* non-fatal */
  }
}

export async function idbDelStrict(key: string): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete was aborted.'));
  });
}

/** Cheap existence check without structured-cloning the stored value. */
export async function idbHas(key: string): Promise<boolean> {
  const db = await open();
  return new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getKey(key);
    req.onsuccess = () => resolve(req.result !== undefined);
    req.onerror = () => reject(req.error);
  });
}

/** Delete every key that starts with `prefix` (used by "wipe everything"). */
export async function idbDeleteByPrefix(prefix: string): Promise<number> {
  const db = await open();
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const keysReq = store.getAllKeys();
    keysReq.onsuccess = () => {
      const keys = (keysReq.result ?? []).filter((key): key is string => typeof key === 'string' && key.startsWith(prefix));
      for (const key of keys) store.delete(key);
      tx.oncomplete = () => resolve(keys.length);
    };
    keysReq.onerror = () => reject(keysReq.error);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB purge was aborted.'));
  });
}

/** Drop an entire IndexedDB database (used by "wipe everything"). */
export function deleteDatabase(name: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve(); // best effort; the page is about to reload anyway
  });
}
