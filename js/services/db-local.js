import { APP_CONFIG } from '../config.js';
import { getDefaultState } from '../core/state.js';

let dbInstance = null;

function openIDB() {
  return new Promise((resolve, reject) => {
    try {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB indisponivel'));
        return;
      }
      const req = window.indexedDB.open(APP_CONFIG.dbName, APP_CONFIG.dbVersion);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(APP_CONFIG.storeName)) {
          db.createObjectStore(APP_CONFIG.storeName);
        }
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = () => reject(req.error || new Error('Erro ao abrir IndexedDB'));
    } catch (err) {
      reject(err);
    }
  });
}

export async function loadLocalState() {
  try {
    dbInstance = await openIDB();
    const saved = await new Promise((resolve, reject) => {
      const tx = dbInstance.transaction(APP_CONFIG.storeName, 'readonly');
      const req = tx.objectStore(APP_CONFIG.storeName).get(APP_CONFIG.stateKey);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (saved && saved.vehicle && Array.isArray(saved.trips)) {
      return { state: saved, backend: 'IndexedDB' };
    }
  } catch (err) {
    // continua para o fallback
  }

  try {
    const raw = window.localStorage.getItem(APP_CONFIG.localStorageKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.vehicle && Array.isArray(parsed.trips)) {
        return { state: parsed, backend: 'LocalStorage' };
      }
    }
  } catch (err) {
    // continua para estado padrao
  }

  return { state: getDefaultState(), backend: 'IndexedDB' };
}

export async function saveLocalState(state) {
  state.lastSavedAt = new Date().toISOString();
  let backend = 'Memoria';

  if (dbInstance) {
    try {
      await new Promise((resolve, reject) => {
        const tx = dbInstance.transaction(APP_CONFIG.storeName, 'readwrite');
        const req = tx.objectStore(APP_CONFIG.storeName).put(state, APP_CONFIG.stateKey);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
      backend = 'IndexedDB';
    } catch (err) {
      backend = 'Memoria';
    }
  }

  try {
    window.localStorage.setItem(APP_CONFIG.localStorageKey, JSON.stringify(state));
    if (backend === 'Memoria') backend = 'LocalStorage';
  } catch (err) {
    // mantem backend atual
  }

  return backend;
}
