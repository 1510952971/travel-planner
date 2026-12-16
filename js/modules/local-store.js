/**
 * 本地优先多账号存储引擎（IndexedDB 主存储 + localStorage 兼容镜像 + 账号空间隔离）
 * - 每个账号拥有独立 storageKey（default 保留 travel_planner_v1 实现零丢失升级）
 * - 按 storageKey 独立防抖与串行事务队列，杜绝切号写入覆盖或 trips 误清
 * - 整份快照携带单调 snapshotVersion，并支持切换世代校验防止迟到回调串号
 */
(function (global) {
  "use strict";

  const DB_NAME = "fluid_travel_db_v1";
  const DB_VERSION = 1;
  const KV_STORE = "kv";
  const LEGACY_STORAGE_KEY = "travel_planner_v1";
  const LEGACY_IDB_KEY = "app_state";
  const REGISTRY_KEY = "travel_accounts_registry_v1";

  const AVATAR_GRADIENTS = {
    sky: "linear-gradient(135deg, #60a5fa 0%, #3b82f6 55%, #2563eb 100%)",
    teal: "linear-gradient(135deg, #2dd4bf 0%, #0ea5e9 100%)",
    sunset: "linear-gradient(135deg, #fb923c 0%, #ec4899 100%)",
    violet: "linear-gradient(135deg, #a78bfa 0%, #6366f1 100%)",
    emerald: "linear-gradient(135deg, #34d399 0%, #059669 100%)",
  };

  let dbPromise = null;
  const writeTimersByKey = Object.create(null);
  const writeQueueByKey = Object.create(null);
  const lastBytesByKey = Object.create(null);
  let lastVersionClock = 0;

  function nextSnapshotVersion() {
    const now = Date.now();
    lastVersionClock = now > lastVersionClock ? now : lastVersionClock + 1;
    return lastVersionClock;
  }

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
          if (!db.objectStoreNames.contains("trips")) {
            db.createObjectStore("trips", { keyPath: "id" });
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

  function idbKeyFor(storageKey) {
    return "app_state_" + String(storageKey || LEGACY_STORAGE_KEY);
  }

  async function idbGetWithStatus(key) {
    const db = await openDb();
    if (!db) return { ok: false, error: true, value: null };
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(KV_STORE, "readonly");
        const req = tx.objectStore(KV_STORE).get(key);
        req.onsuccess = () => resolve({ ok: true, error: false, value: req.result || null });
        req.onerror = () => resolve({ ok: false, error: true, value: null });
      } catch (_) {
        resolve({ ok: false, error: true, value: null });
      }
    });
  }

  async function idbGet(key) {
    const r = await idbGetWithStatus(key);
    return r.value;
  }

  function enqueueIdbWrite(storageKey, record) {
    const k = idbKeyFor(storageKey);
    const prev = writeQueueByKey[k] || Promise.resolve(true);
    const job = prev.then(async () => {
      const db = await openDb();
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(KV_STORE, "readwrite");
          tx.objectStore(KV_STORE).put(record, k);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    });
    writeQueueByKey[k] = job.catch(() => false);
    return writeQueueByKey[k];
  }

  function buildFrozenSnapshot(payload) {
    const ver = nextSnapshotVersion();
    const raw = {
      snapshotVersion: ver,
      trips: Array.isArray(payload && payload.trips) ? payload.trips : [],
      activeId: (payload && payload.activeId) || null,
      rates: (payload && payload.rates) || {},
      gearList: Array.isArray(payload && payload.gearList) ? payload.gearList : [],
      updatedAt: Date.now(),
    };
    const json = JSON.stringify(raw);
    return { json, record: JSON.parse(json) };
  }

  function saveState(storageKey, payload) {
    const key = String(storageKey || LEGACY_STORAGE_KEY);
    const { json, record } = buildFrozenSnapshot(payload);
    lastBytesByKey[key] = json.length * 2;

    let lsOk = false;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(key, json);
        lsOk = true;
      }
    } catch (_) {}

    if (hasIndexedDB()) {
      if (writeTimersByKey[key]) clearTimeout(writeTimersByKey[key]);
      writeTimersByKey[key] = setTimeout(() => {
        delete writeTimersByKey[key];
        enqueueIdbWrite(key, record);
      }, 120);
      return true;
    }
    return lsOk;
  }

  async function flushState(storageKey, payload) {
    const key = String(storageKey || LEGACY_STORAGE_KEY);
    if (writeTimersByKey[key]) {
      clearTimeout(writeTimersByKey[key]);
      delete writeTimersByKey[key];
    }
    const { json, record } = buildFrozenSnapshot(payload);
    lastBytesByKey[key] = json.length * 2;

    let lsOk = false;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(key, json);
        lsOk = true;
      }
    } catch (_) {}

    const idbOk = hasIndexedDB() ? await enqueueIdbWrite(key, record) : false;
    return { ok: lsOk || idbOk, lsOk, idbOk };
  }

  function loadAccountSync(storageKey) {
    const key = String(storageKey || LEGACY_STORAGE_KEY);
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(key);
        if (raw) return JSON.parse(raw);
      }
    } catch (_) {}
    return null;
  }

  async function initAndLoad(storageKey, onHydrate, opts) {
    const key = String(storageKey || LEGACY_STORAGE_KEY);
    const isCurrent = (opts && opts.isCurrent) || (() => true);
    const lsData = loadAccountSync(key);
    const lsVer = Number((lsData && lsData.snapshotVersion) || 0);

    const idbRes = await idbGetWithStatus(idbKeyFor(key));
    if (!isCurrent()) return { source: "stale-aborted", count: 0 };
    if (idbRes.error) return { source: "idb-unavailable", count: lsData && lsData.trips ? lsData.trips.length : 0 };
    let idbData = idbRes.value;

    // 仅默认账号 (travel_planner_v1) 兼容迁移旧版全局键 "app_state"（若 lsData 已存在则不以无版本旧副本覆盖 lsData）
    if (!idbData && key === LEGACY_STORAGE_KEY) {
      const legRes = await idbGetWithStatus(LEGACY_IDB_KEY);
      if (!isCurrent()) return { source: "stale-aborted", count: 0 };
      const legacyIdb = legRes.value;
      if (legacyIdb && Array.isArray(legacyIdb.trips)) {
        const legacyCopy = JSON.parse(JSON.stringify(legacyIdb));
        if (!legacyCopy.snapshotVersion) legacyCopy.snapshotVersion = lsData ? 0 : 1;
        await enqueueIdbWrite(key, legacyCopy);
        idbData = legacyCopy;
      }
    }

    if (idbData && Array.isArray(idbData.trips)) {
      const idbVer = Number(idbData.snapshotVersion || 0);
      if (!lsData || idbVer > lsVer) {
        if (isCurrent() && onHydrate) onHydrate(idbData);
        return { source: "IndexedDB", count: idbData.trips.length };
      }
    }

    if (lsData && Array.isArray(lsData.trips) && !idbData) {
      const migrated = JSON.parse(JSON.stringify(lsData));
      if (!migrated.snapshotVersion) migrated.snapshotVersion = nextSnapshotVersion();
      await enqueueIdbWrite(key, migrated);
      return { source: "migrated-to-IndexedDB", count: lsData.trips.length };
    }
    return { source: hasIndexedDB() ? "IndexedDB-ready" : "localStorage", count: lsData && lsData.trips ? lsData.trips.length : 0 };
  }

  async function getStorageStats(storageKey) {
    const key = String(storageKey || getActiveStorageKey());
    let lsBytes = 0;
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(key) || "";
        lsBytes = raw.length * 2;
      }
    } catch (_) {}
    const idbData = await idbGet(idbKeyFor(key));
    const tripsCount = idbData && Array.isArray(idbData.trips) ? idbData.trips.length : 0;
    return {
      engine: hasIndexedDB() ? "IndexedDB + localStorage 镜像" : "localStorage",
      idbSupported: hasIndexedDB(),
      tripsCount,
      estimatedKB: Math.round(Math.max(lastBytesByKey[key] || 0, lsBytes) / 1024),
    };
  }

  // ---------- 本地多账号注册表与 PIN 界面锁 ----------
  function defaultRegistry() {
    let legacyProfile = {};
    try {
      legacyProfile = JSON.parse(localStorage.getItem("travel_local_profile_v1") || "{}") || {};
    } catch (_) {}
    return {
      activeAccountId: "default",
      accounts: [
        {
          id: "default",
          displayName: String(legacyProfile.nickname || "默认空间").trim() || "默认空间",
          avatarColor: AVATAR_GRADIENTS[legacyProfile.avatarColor] ? legacyProfile.avatarColor : "sky",
          storageKey: LEGACY_STORAGE_KEY,
          intelKey: "travel_city_intel_local_v1",
          pinSalt: "",
          pinHash: "",
          createdAt: Date.now(),
        },
      ],
    };
  }

  function getRegistry() {
    let reg = null;
    try {
      if (typeof localStorage !== "undefined") {
        const raw = localStorage.getItem(REGISTRY_KEY);
        if (raw) reg = JSON.parse(raw);
      }
    } catch (_) {}
    if (!reg || !Array.isArray(reg.accounts) || !reg.accounts.length) {
      reg = defaultRegistry();
      saveRegistry(reg);
    }
    if (!reg.accounts.some((a) => a.id === reg.activeAccountId)) {
      reg.activeAccountId = reg.accounts[0].id;
    }
    return reg;
  }

  function saveRegistry(reg) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(REGISTRY_KEY, JSON.stringify(reg));
      }
    } catch (_) {}
    return reg;
  }

  function getActiveAccount() {
    const reg = getRegistry();
    return reg.accounts.find((a) => a.id === reg.activeAccountId) || reg.accounts[0];
  }

  function getActiveAccountId() {
    return getActiveAccount().id;
  }

  function getActiveStorageKey() {
    return getActiveAccount().storageKey || LEGACY_STORAGE_KEY;
  }

  function getActiveIntelKey() {
    return getActiveAccount().intelKey || "travel_city_intel_local_v1";
  }

  function setActiveAccountId(accountId) {
    const reg = getRegistry();
    const target = reg.accounts.find((a) => a.id === accountId);
    if (!target) return null;
    reg.activeAccountId = target.id;
    saveRegistry(reg);
    return target;
  }

  function randomHex(bytesLen) {
    const arr = new Uint8Array(bytesLen || 16);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function hashPin(pin, salt) {
    const rawPin = String(pin || "");
    const useSalt = salt || randomHex(16);
    if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
      const enc = new TextEncoder();
      const keyMat = await crypto.subtle.importKey("raw", enc.encode(rawPin), "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits(
        { name: "PBKDF2", salt: enc.encode(useSalt), iterations: 100000, hash: "SHA-256" },
        keyMat,
        256
      );
      const hex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
      return { salt: useSalt, hash: "pbkdf2:" + hex };
    }
    // Fallback salted digest when WebCrypto subtle is unavailable
    let h = 2166136261;
    const combined = useSalt + ":" + rawPin;
    for (let i = 0; i < combined.length; i++) {
      h ^= combined.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return { salt: useSalt, hash: "fnv:" + (h >>> 0).toString(16) };
  }

  async function verifyPin(account, inputPin) {
    if (!account || !account.pinHash) return true;
    const { hash } = await hashPin(inputPin, account.pinSalt || "");
    return hash === account.pinHash;
  }

  async function createLocalAccount(opts) {
    opts = opts || {};
    const reg = getRegistry();
    const id = "acc_" + Date.now().toString(36) + "_" + randomHex(3);
    const displayName = String(opts.displayName || "新旅途空间").trim().slice(0, 24) || "新旅途空间";
    const avatarColor = AVATAR_GRADIENTS[opts.avatarColor] ? opts.avatarColor : "teal";
    let pinSalt = "";
    let pinHash = "";
    if (opts.pin && String(opts.pin).trim()) {
      const res = await hashPin(String(opts.pin).trim());
      pinSalt = res.salt;
      pinHash = res.hash;
    }
    const acc = {
      id,
      displayName,
      avatarColor,
      storageKey: "travel_planner_" + id,
      intelKey: "travel_city_intel_" + id,
      pinSalt,
      pinHash,
      createdAt: Date.now(),
    };
    reg.accounts.push(acc);
    saveRegistry(reg);
    return acc;
  }

  async function updateAccountMeta(accountId, patch) {
    patch = patch || {};
    const reg = getRegistry();
    const acc = reg.accounts.find((a) => a.id === accountId);
    if (!acc) return null;
    if (Object.prototype.hasOwnProperty.call(patch, "displayName")) {
      const nm = String(patch.displayName || "").trim().slice(0, 24);
      if (nm) acc.displayName = nm;
    }
    if (patch.avatarColor && AVATAR_GRADIENTS[patch.avatarColor]) {
      acc.avatarColor = patch.avatarColor;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "pin")) {
      const rawPin = String(patch.pin || "").trim();
      if (rawPin) {
        const res = await hashPin(rawPin);
        acc.pinSalt = res.salt;
        acc.pinHash = res.hash;
      } else {
        acc.pinSalt = "";
        acc.pinHash = "";
      }
    }
    saveRegistry(reg);
    return acc;
  }

  function deleteLocalAccount(accountId) {
    if (!accountId || accountId === "default") return false;
    const reg = getRegistry();
    const idx = reg.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return false;
    const [removed] = reg.accounts.splice(idx, 1);
    if (reg.activeAccountId === accountId) {
      reg.activeAccountId = "default";
    }
    saveRegistry(reg);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.removeItem(removed.storageKey);
        localStorage.removeItem(removed.intelKey);
      }
    } catch (_) {}
    return true;
  }

  global.TravelLocalStore = {
    AVATAR_GRADIENTS,
    saveState,
    flushState,
    loadAccountSync,
    initAndLoad,
    getStorageStats,
    getRegistry,
    saveRegistry,
    getActiveAccount,
    getActiveAccountId,
    getActiveStorageKey,
    getActiveIntelKey,
    setActiveAccountId,
    createLocalAccount,
    updateAccountMeta,
    deleteLocalAccount,
    hashPin,
    verifyPin,
  };
})(typeof window !== "undefined" ? window : globalThis);
