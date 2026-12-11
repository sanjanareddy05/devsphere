const AUTH_CHANNEL_NAME = 'devsphere-auth';
const REFRESH_LOCK_NAME = 'devsphere-refresh-token';
const STORAGE_LOGOUT_KEY = 'devsphere:auth-logout';
const LOCK_DATABASE_NAME = 'devsphere-auth-coordination';
const LOCK_STORE_NAME = 'locks';
const LOCK_LEASE_MS = 5 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 15_000;

export type AuthCoordinationMessage =
  | { type: 'access-token'; token: string; timestamp: number }
  | { type: 'logout'; timestamp: number };

type AuthMessageListener = (message: AuthCoordinationMessage) => void;

interface IndexedDbLock {
  name: string;
  owner: string;
  expiresAt: number;
}

const listeners = new Set<AuthMessageListener>();
let recentAccessToken: string | null = null;
let recentAccessTokenExpiresAt = 0;
let lastLogoutTimestamp = 0;
let authEpoch = 0;
let lockDatabase: Promise<IDBDatabase> | null = null;
let authChannel: BroadcastChannel | null = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
  }
} catch {
  authChannel = null;
}

authChannel?.addEventListener('message', (event: MessageEvent<unknown>) => {
  deliverMessage(event.data);
});

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_LOGOUT_KEY || !event.newValue) return;
    try {
      deliverMessage(JSON.parse(event.newValue));
    } catch {
      console.error('[auth] invalid cross-tab logout message');
    }
  });
}

export function subscribeToAuthMessages(listener: AuthMessageListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function broadcastAccessToken(token: string): void {
  syncLogoutState();
  const message: AuthCoordinationMessage = {
    type: 'access-token',
    token,
    timestamp: Math.max(Date.now(), lastLogoutTimestamp + 1),
  };
  if (rememberMessage(message)) {
    try {
      authChannel?.postMessage(message);
    } catch {
      console.error('[auth] refreshed token could not be shared between tabs');
    }
  }
}

export function broadcastLogout(): void {
  syncLogoutState();
  const message: AuthCoordinationMessage = {
    type: 'logout',
    timestamp: Math.max(Date.now(), lastLogoutTimestamp + 1),
  };
  if (rememberMessage(message)) {
    try {
      authChannel?.postMessage(message);
    } catch {
      console.error('[auth] logout could not be broadcast');
    }
    try {
      window.localStorage.setItem(STORAGE_LOGOUT_KEY, JSON.stringify(message));
    } catch {
      console.error('[auth] logout could not be shared between tabs');
    }
    for (const listener of listeners) listener(message);
  }
}

export function getFreshAccessToken(): string | null {
  return recentAccessToken && recentAccessTokenExpiresAt > Date.now() + 5_000
    ? recentAccessToken
    : null;
}

export function getAuthEpoch(): number {
  syncLogoutState();
  return authEpoch;
}

export async function withRefreshLock<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(REFRESH_LOCK_NAME, { mode: 'exclusive' }, operation);
  }
  if (typeof indexedDB === 'undefined') {
    throw new Error('Cross-tab refresh coordination is unavailable in this browser');
  }
  return withIndexedDbLock(operation);
}

function rememberMessage(message: AuthCoordinationMessage): boolean {
  if (message.type === 'logout') {
    if (message.timestamp <= lastLogoutTimestamp) return false;
    lastLogoutTimestamp = message.timestamp;
    authEpoch += 1;
    recentAccessToken = null;
    recentAccessTokenExpiresAt = 0;
    return true;
  }
  if (message.timestamp <= lastLogoutTimestamp) return false;
  recentAccessToken = message.token;
  recentAccessTokenExpiresAt = getTokenExpiration(message.token);
  return true;
}

function syncLogoutState(): void {
  if (typeof window === 'undefined') return;
  try {
    const stored = window.localStorage.getItem(STORAGE_LOGOUT_KEY);
    if (stored) deliverMessage(JSON.parse(stored));
  } catch {
    // Cross-tab persistence is optional when browser storage is unavailable.
  }
}

function deliverMessage(value: unknown): void {
  const message = parseAuthMessage(value);
  if (!message || !rememberMessage(message)) return;
  for (const listener of listeners) listener(message);
}

function getTokenExpiration(token: string): number {
  try {
    const segment = token.split('.')[1];
    if (!segment) return 0;
    let base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4 !== 0) base64 += '=';
    const claims = JSON.parse(atob(base64)) as { exp?: unknown };
    return typeof claims.exp === 'number' ? claims.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function parseAuthMessage(value: unknown): AuthCoordinationMessage | null {
  if (!value || typeof value !== 'object') return null;
  const message = value as { type?: unknown; token?: unknown; timestamp?: unknown };
  if (typeof message.timestamp !== 'number') return null;
  if (message.type === 'logout') {
    return { type: 'logout', timestamp: message.timestamp };
  }
  if (message.type === 'access-token' && typeof message.token === 'string') {
    return { type: 'access-token', token: message.token, timestamp: message.timestamp };
  }
  return null;
}

async function withIndexedDbLock<T>(operation: () => Promise<T>): Promise<T> {
  const database = await openLockDatabase();
  while (true) {
    const owner = createLockOwner();
    if (!(await tryAcquireLock(database, owner))) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      continue;
    }

    let leaseLost = false;
    let heartbeatRunning = false;
    const heartbeat = window.setInterval(() => {
      if (heartbeatRunning) return;
      heartbeatRunning = true;
      void renewLock(database, owner)
        .then((renewed) => { if (!renewed) leaseLost = true; })
        .catch(() => { leaseLost = true; })
        .finally(() => { heartbeatRunning = false; });
    }, LOCK_HEARTBEAT_MS);

    try {
      const result = await operation();
      if (leaseLost || !(await renewLock(database, owner))) continue;
      return result;
    } catch (error) {
      if (leaseLost || !(await renewLock(database, owner).catch(() => false))) continue;
      throw error;
    } finally {
      window.clearInterval(heartbeat);
      await releaseLock(database, owner).catch((error) => {
        console.error('[auth] refresh lock release failed:', error);
      });
    }
  }
}

function openLockDatabase(): Promise<IDBDatabase> {
  if (lockDatabase) return lockDatabase;
  lockDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open(LOCK_DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(LOCK_STORE_NAME, { keyPath: 'name' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        lockDatabase = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      lockDatabase = null;
      reject(request.error || new Error('Could not open refresh lock database'));
    };
    request.onblocked = () => {
      lockDatabase = null;
      reject(new Error('Refresh lock database upgrade is blocked'));
    };
  });
  return lockDatabase;
}

function tryAcquireLock(database: IDBDatabase, owner: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(LOCK_STORE_NAME, 'readwrite');
    const store = transaction.objectStore(LOCK_STORE_NAME);
    const request = store.get(REFRESH_LOCK_NAME);
    let acquired = false;
    request.onsuccess = () => {
      const existing = request.result as IndexedDbLock | undefined;
      if (!existing || existing.expiresAt <= Date.now()) {
        store.put({
          name: REFRESH_LOCK_NAME,
          owner,
          expiresAt: Date.now() + LOCK_LEASE_MS,
        } satisfies IndexedDbLock);
        acquired = true;
      }
    };
    transaction.oncomplete = () => resolve(acquired);
    transaction.onerror = () => reject(transaction.error || new Error('Could not acquire refresh lock'));
    transaction.onabort = () => reject(transaction.error || new Error('Refresh lock transaction aborted'));
  });
}

function renewLock(database: IDBDatabase, owner: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(LOCK_STORE_NAME, 'readwrite');
    const store = transaction.objectStore(LOCK_STORE_NAME);
    const request = store.get(REFRESH_LOCK_NAME);
    let renewed = false;
    request.onsuccess = () => {
      const existing = request.result as IndexedDbLock | undefined;
      if (existing?.owner !== owner) return;
      store.put({ ...existing, expiresAt: Date.now() + LOCK_LEASE_MS });
      renewed = true;
    };
    transaction.oncomplete = () => resolve(renewed);
    transaction.onerror = () => reject(transaction.error || new Error('Could not renew refresh lock'));
    transaction.onabort = () => reject(transaction.error || new Error('Refresh lock renewal aborted'));
  });
}

function releaseLock(database: IDBDatabase, owner: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(LOCK_STORE_NAME, 'readwrite');
    const store = transaction.objectStore(LOCK_STORE_NAME);
    const request = store.get(REFRESH_LOCK_NAME);
    request.onsuccess = () => {
      const existing = request.result as IndexedDbLock | undefined;
      if (existing?.owner === owner) store.delete(REFRESH_LOCK_NAME);
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Could not release refresh lock'));
    transaction.onabort = () => reject(transaction.error || new Error('Refresh lock release aborted'));
  });
}

function createLockOwner(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
