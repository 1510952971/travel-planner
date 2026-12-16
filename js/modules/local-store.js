/**
 * 本地优先存储引擎（IndexedDB 主存储 + localStorage 兼容镜像/自动迁移）
 * - 突破 localStorage 5MB 容量限制，支持大量行程、攻略情报与机位数据
 * - 同步启动秒读缓存 + 异步事务持久化，不阻塞 UI 主线程
 */
(function (global) {
  "use strict";

  const DB_NAME = "fluid_travel_db_v1";
  const DB_VERSION = 1;
  const KV_STORE = "kv";
  const TRIPS_STORE = "trips";
  const STATE_KEY = "app_state";

  let dbPromise = null;
  let writeTimer = null;
  let lastSavedBytes = 0;

  function hasIndexedDB() {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  }

  function openDb() {
    if (!hasIndexedDB()) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(KV_STORE)) {
            db.createObjectStore(KV_STORE);
          }
          if (!db.objectStoreNames.contains(TRIPS_STORE)) {
            db.createObjectStore(TRIPS_STORE, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function idbGet(key) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(KV_STORE, "readonly");
        const req = tx.objectStore(KV_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function idbWriteState(payload) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction([KV_STORE, TRIPS_STORE], "readwrite");
        const kv = tx.objectStore(KV_STORE);
        const tripsStore = tx.objectStore(TRIPS_STORE);
        const record = {
          trips: payload.trips || [],
          activeId: payload.activeId || null,
          rates: payload.rates || {},
          gearList: payload.gearList || [],
          updatedAt: Date.now(),
        };
        kv.put(record, STATE_KEY);
        tripsStore.clear();
        for (const t of record.trips) {
          if (t && t.id) tripsStore.put(t);
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  function saveState(legacyKey, payload) {
    const snapshot = {
      trips: Array.isArray(payload.trips) ? payload.trips : [],
      activeId: payload.activeId || null,
      rates: payload.rates || {},
      gearList: Array.isArray(payload.gearList) ? payload.gearList : [],
    };
    const json = JSON.stringify(snapshot);
    lastSavedBytes = json.length * 2;

    // 1) localStorage 轻量同步镜像（若超出 5MB 配额则静默跳过，由 IndexedDB 兜底）
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(legacyKey, json);
      }
    } catch (_) {}

    // 2) IndexedDB 异步持久化（防抖合并高频输入）
    if (hasIndexedDB()) {
      if (writeTimer) clearTimeout(writeTimer);
      writeTimer = setTimeout(() => {
        idbWriteState(snapshot).catch(() => {});
      }, 120);
    }
    return true;
  }

  async function initAndLoad(legacyKey, onHydrate) {
    let lsData = null;
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(legacyKey);
        if (raw) lsData = JSON.parse(raw);
      }
    } catch (_) {}

    const idbData = await idbGet(STATE_KEY);
    if (idbData && Array.isArray(idbData.trips)) {
      const idbMaxUpd = idbData.trips.reduce((m, t) => Math.max(m, Number(t.updatedAt || 0)), 0);
      const lsMaxUpd =
        lsData && Array.isArray(lsData.trips)
          ? lsData.trips.reduce((m, t) => Math.max(m, Number(t.updatedAt || 0)), 0)
          : -1;
      // 仅当 localStorage 缺失（例如超过 5MB 配额或被清理）或 IndexedDB 确实包含更新行程数据时回填
      if (!lsData || idbMaxUpd > lsMaxUpd) {
        if (onHydrate) onHydrate(idbData);
        return { source: "IndexedDB", count: idbData.trips.length };
      }
    }

    // 首次升级：把现有 localStorage 数据无缝迁移至 IndexedDB
    if (lsData && Array.isArray(lsData.trips)) {
      await idbWriteState(lsData);
      return { source: "migrated-to-IndexedDB", count: lsData.trips.length };
    }
    return { source: hasIndexedDB() ? "IndexedDB-ready" : "localStorage", count: 0 };
  }

  async function getStorageStats(legacyKey) {
    let lsBytes = 0;
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(legacyKey) || "";
        lsBytes = raw.length * 2;
      }
    } catch (_) {}
    const idbData = await idbGet(STATE_KEY);
    const tripsCount = idbData && Array.isArray(idbData.trips) ? idbData.trips.length : 0;
    return {
      engine: hasIndexedDB() ? "IndexedDB + localStorage 镜像" : "localStorage",
      idbSupported: hasIndexedDB(),
      tripsCount,
      estimatedKB: Math.round(Math.max(lastSavedBytes, lsBytes) / 1024),
    };
  }

  global.TravelLocalStore = {
    saveState,
    initAndLoad,
    getStorageStats,
  };
})(typeof window !== "undefined" ? window : globalThis);
