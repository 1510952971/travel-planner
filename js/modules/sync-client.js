/**
 * 多端协同与云端同步客户端
 * - 账号注册/登录 (JWT) + 游客本地离线模式平滑兼容
 * - 离线 Outbox 编辑队列：断网暂存，联网自动回传
 * - 乐观锁 409 冲突解决弹窗 + 操作历史 (trip_revisions) 回滚
 * - 旅伴邀请/角色权限管理 + WebSocket 实时在线状态与变更广播
 */
(function (global) {
  "use strict";

  const TOKEN_KEY = "travel_auth_token_v1";
  const USER_KEY = "travel_auth_user_v1";
  const OUTBOX_KEY = "travel_sync_outbox_v1";

  let ws = null;
  let wsTripId = null;
  let onlineUsers = [];
  let syncTimer = null;
  let hooksRef = {};

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function getUser() {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY) || "null");
    } catch (_) {
      return null;
    }
  }

  function setSession(token, user) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
      if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
      else localStorage.removeItem(USER_KEY);
    } catch (_) {}
  }

  function isLoggedIn() {
    return !!getToken();
  }

  function hasBackendOrigin() {
    return typeof window !== "undefined" && /^https?:/.test(window.location.origin || "");
  }

  async function apiFetch(path, opts) {
    opts = opts || {};
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    const tok = getToken();
    if (tok) headers.Authorization = "Bearer " + tok;
    const res = await fetch(path, Object.assign({}, opts, { headers }));
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  }

  function loadOutbox() {
    try {
      return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]");
    } catch (_) {
      return [];
    }
  }

  function saveOutbox(list) {
    try {
      localStorage.setItem(OUTBOX_KEY, JSON.stringify(list || []));
    } catch (_) {}
  }

  function queueTripSync(trip) {
    if (!trip || !trip.id || !isLoggedIn() || !hasBackendOrigin()) return;
    const outbox = loadOutbox().filter((x) => x.tripId !== trip.id);
    outbox.push({
      tripId: trip.id,
      baseVersion: trip.version || null,
      payload: JSON.parse(JSON.stringify(trip)),
      at: Date.now(),
    });
    saveOutbox(outbox);
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      flushOutbox().catch(() => {});
    }, 1200);
  }

  async function syncSingleTrip(entry) {
    const trip = entry.payload;
    if (!trip || !trip.id) return { ok: false };
    // Try PUT first if version exists; if 404 create via POST
    let res;
    if (entry.baseVersion != null) {
      res = await apiFetch(`/api/trips/${encodeURIComponent(trip.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          id: trip.id,
          title: trip.title,
          payload: trip,
          base_version: entry.baseVersion,
          summary: "同步编辑",
        }),
      });
      if (res.status === 404) {
        res = await apiFetch("/api/trips", {
          method: "POST",
          body: JSON.stringify({ id: trip.id, title: trip.title, payload: trip, summary: "首次上传" }),
        });
      }
    } else {
      res = await apiFetch("/api/trips", {
        method: "POST",
        body: JSON.stringify({ id: trip.id, title: trip.title, payload: trip, summary: "首次上传" }),
      });
    }

    if (res.ok && res.data && res.data.payload) {
      // Only overwrite local state if no newer local edits entered outbox during the request
      const latest = loadOutbox().find((x) => x.tripId === trip.id);
      if (!latest || latest.at <= entry.at) {
        if (hooksRef.onRemoteTripSynced) hooksRef.onRemoteTripSynced(res.data.payload);
      }
      return { ok: true, data: res.data, syncedAt: entry.at };
    }
    if (res.status === 409 && res.data) {
      openConflictModal(res.data, trip);
      return { ok: false, conflict: true };
    }
    return { ok: false, error: (res.data && res.data.detail) || "同步失败" };
  }

  async function flushOutbox() {
    if (!isLoggedIn() || !navigator.onLine || !hasBackendOrigin()) return { flushed: 0 };
    const snapshot = loadOutbox();
    if (!snapshot.length) return { flushed: 0 };
    let flushed = 0;
    for (const item of snapshot) {
      try {
        const r = await syncSingleTrip(item);
        if (r.ok) {
          flushed++;
          // Re-read current outbox so edits queued mid-flight are NEVER overwritten
          const cur = loadOutbox().filter((x) => !(x.tripId === item.tripId && x.at <= item.at));
          saveOutbox(cur);
        }
        // On conflict (409) or transient error, keep item in outbox until resolved/retried
      } catch (_) {}
    }
    updateStatusBadge();
    return { flushed, remaining: loadOutbox().length };
  }

  async function pullCloudTrips() {
    if (!isLoggedIn() || !hasBackendOrigin()) return [];
    const res = await apiFetch("/api/trips", { method: "GET" });
    if (!res.ok || !res.data || !Array.isArray(res.data.trips)) return [];
    const payloads = res.data.trips.map((t) => t.payload).filter(Boolean);
    if (hooksRef.onCloudTripsPulled) hooksRef.onCloudTripsPulled(payloads);
    return payloads;
  }

  let wsDesiredTripId = null;
  let wsReconnectTimer = null;

  function connectTripWs(tripId) {
    wsDesiredTripId = tripId || null;
    if (!tripId || !isLoggedIn() || !hasBackendOrigin()) {
      disconnectWs(false);
      return;
    }
    if (ws && wsTripId === tripId && ws.readyState <= 1) return;
    disconnectWs(false);
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws/trips/${encodeURIComponent(tripId)}?token=${encodeURIComponent(getToken())}`;
    try {
      ws = new WebSocket(url);
      wsTripId = tripId;
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "presence") {
            onlineUsers = msg.online_users || [];
            updateStatusBadge();
          } else if (
            (msg.type === "trip_patched" || msg.type === "revision_created") &&
            hooksRef.onWsTripUpdated
          ) {
            hooksRef.onWsTripUpdated(msg);
          } else if ((msg.type === "spot_voted" || msg.type === "spot_commented") && hooksRef.onWsSpotEvent) {
            hooksRef.onWsSpotEvent(msg);
          }
        } catch (_) {}
      };
      ws.onclose = () => {
        onlineUsers = [];
        updateStatusBadge();
        if (wsDesiredTripId && wsDesiredTripId === tripId && isLoggedIn() && navigator.onLine) {
          if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
          wsReconnectTimer = setTimeout(() => {
            if (wsDesiredTripId === tripId && isLoggedIn()) connectTripWs(tripId);
          }, 3500);
        }
      };
    } catch (_) {}
  }

  function disconnectWs(clearDesired) {
    if (clearDesired !== false) wsDesiredTripId = null;
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch (_) {}
    }
    ws = null;
    wsTripId = null;
    onlineUsers = [];
  }

  function syncActiveWs(trip) {
    if (!trip || !trip.id || !trip.version || !isLoggedIn()) {
      disconnectWs(true);
      return;
    }
    connectTripWs(trip.id);
  }

  function sendWsEvent(type, data) {
    if (!ws || ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify({ type, data: data || {} }));
    } catch (_) {}
  }

  function updateStatusBadge() {
    const el = document.getElementById("sync-status-badge");
    if (!el) return;
    const u = getUser();
    const pending = loadOutbox().length;
    if (!u) {
      el.textContent = "本地游客模式";
      return;
    }
    const onlineTxt = onlineUsers.length > 1 ? ` · ${onlineUsers.length}人协同中` : "";
    const queueTxt = pending ? ` · 待传${pending}` : "";
    el.textContent = `${u.display_name || u.username}${onlineTxt}${queueTxt}`;
  }

  function ensureModal(id, titleText) {
    let mask = document.getElementById(id);
    if (!mask) {
      mask = document.createElement("div");
      mask.id = id;
      mask.className = "modal-mask hidden";
      mask.innerHTML = `<div class="modal modal-wide" role="dialog"><div class="modal-head-row"><h2>${titleText}</h2><button type="button" class="btn btn-ghost btn-sm modal-x">关闭</button></div><div class="modal-body-slot"></div></div>`;
      document.body.appendChild(mask);
      mask.querySelector(".modal-x").addEventListener("click", () => mask.classList.add("hidden"));
      mask.addEventListener("click", (e) => {
        if (e.target === mask) mask.classList.add("hidden");
      });
    }
    return mask;
  }

  function openConflictModal(conflictRes, localTrip) {
    const mask = ensureModal("sync-conflict-mask", "检测到多人编辑版本冲突");
    const slot = mask.querySelector(".modal-body-slot");
    const conflicts = conflictRes.conflicts || [];
    slot.innerHTML =
      `<p class="modal-desc">服务端当前版本 v${conflictRes.current_version}，本地基于 v${conflictRes.base_version || "?"}。冲突项：${conflicts.length} 处。</p>` +
      `<div class="conflict-list">${conflicts
        .map((c) => `<div class="conflict-item">${c.scope === "day" ? `第 ${(c.day_index || 0) + 1} 天` : `字段 ${c.key}`} 存在并发修改</div>`)
        .join("")}</div>` +
      `<div class="modal-actions">` +
      `<button type="button" class="btn btn-ghost" id="cf-use-server">采用云端最新</button>` +
      `<button type="button" class="btn btn-primary" id="cf-force-local">以本机为准覆盖</button>` +
      `</div>`;
    mask.classList.remove("hidden");

    slot.querySelector("#cf-use-server").onclick = () => {
      if (conflictRes.server_payload && hooksRef.onRemoteTripSynced) {
        hooksRef.onRemoteTripSynced(conflictRes.server_payload);
      }
      saveOutbox(loadOutbox().filter((x) => x.tripId !== localTrip.id));
      mask.classList.add("hidden");
      hooksRef.toast && hooksRef.toast("已采用云端最新版本");
    };
    slot.querySelector("#cf-force-local").onclick = async () => {
      const r = await apiFetch(`/api/trips/${encodeURIComponent(localTrip.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          id: localTrip.id,
          title: localTrip.title,
          payload: localTrip,
          force_overwrite: true,
          summary: "冲突解决：保留本机版本",
        }),
      });
      if (r.ok && r.data && r.data.payload && hooksRef.onRemoteTripSynced) {
        hooksRef.onRemoteTripSynced(r.data.payload);
        saveOutbox(loadOutbox().filter((x) => x.tripId !== localTrip.id));
        hooksRef.toast && hooksRef.toast("已覆盖同步至云端");
      }
      mask.classList.add("hidden");
    };
  }

  async function openCollabModal(trip) {
    const mask = ensureModal("collab-sync-mask", "多端云同步与多人协同");
    const slot = mask.querySelector(".modal-body-slot");
    const user = getUser();

    if (!isLoggedIn()) {
      slot.innerHTML =
        `<p class="modal-desc">登录账号后可跨端云端同步、多人实时协作、查看操作历史并回滚。（不登录仍可纯本地离线使用）</p>` +
        `<div class="collab-auth-grid">` +
        `<input id="auth-user" placeholder="用户名或邮箱" />` +
        `<input id="auth-pwd" type="password" placeholder="密码（注册至少6位）" />` +
        `<input id="auth-nick" placeholder="昵称（注册可选）" />` +
        `</div>` +
        `<div class="modal-actions">` +
        `<button type="button" class="btn btn-ghost" id="btn-do-register">注册并登录</button>` +
        `<button type="button" class="btn btn-primary" id="btn-do-login">登录</button>` +
        `</div><p class="hint-text" id="auth-msg"></p>`;
      mask.classList.remove("hidden");

      const handleAuth = async (isReg) => {
        const username = slot.querySelector("#auth-user").value.trim();
        const password = slot.querySelector("#auth-pwd").value;
        const display_name = slot.querySelector("#auth-nick").value.trim();
        const msg = slot.querySelector("#auth-msg");
        const res = await apiFetch(isReg ? "/api/auth/register" : "/api/auth/login", {
          method: "POST",
          body: JSON.stringify(isReg ? { username, password, display_name } : { username, password }),
        });
        if (!res.ok) {
          msg.textContent = (res.data && res.data.detail) || "请求失败";
          return;
        }
        setSession(res.data.access_token, res.data.user);
        updateStatusBadge();
        await pullCloudTrips();
        if (trip) {
          queueTripSync(trip);
          if (trip.version) connectTripWs(trip.id);
        }
        openCollabModal(trip);
      };
      slot.querySelector("#btn-do-login").onclick = () => handleAuth(false);
      slot.querySelector("#btn-do-register").onclick = () => handleAuth(true);
      return;
    }

    slot.innerHTML =
      `<div class="collab-user-bar">当前账号：<strong>${user ? (user.display_name || user.username) : ""}</strong> · ` +
      `<button type="button" class="btn btn-ghost btn-sm" id="btn-sync-now">立即双向同步</button> ` +
      `<button type="button" class="btn btn-ghost btn-sm" id="btn-do-logout">退出登录</button></div>` +
      `<div class="collab-join-bar"><input id="inv-accept-tok" placeholder="粘贴好友邀请码加入行程…" /><button type="button" class="btn btn-primary btn-sm" id="btn-inv-accept">加入</button></div>` +
      `<div id="collab-trip-sec" class="collab-trip-sec">加载行程协同信息…</div>`;
    mask.classList.remove("hidden");

    slot.querySelector("#btn-do-logout").onclick = () => {
      setSession("", null);
      disconnectWs();
      updateStatusBadge();
      openCollabModal(trip);
    };
    slot.querySelector("#btn-sync-now").onclick = async () => {
      if (trip) queueTripSync(trip);
      await flushOutbox();
      await pullCloudTrips();
      hooksRef.toast && hooksRef.toast("云端同步完成");
      openCollabModal(trip);
    };
    slot.querySelector("#btn-inv-accept").onclick = async () => {
      const tok = slot.querySelector("#inv-accept-tok").value.trim();
      if (!tok) return;
      const r = await apiFetch(`/api/invites/${encodeURIComponent(tok)}/accept`, { method: "POST" });
      if (!r.ok) {
        hooksRef.toast && hooksRef.toast((r.data && r.data.detail) || "邀请无效");
        return;
      }
      await pullCloudTrips();
      if (r.data && r.data.trip_id) connectTripWs(r.data.trip_id);
      hooksRef.toast && hooksRef.toast("已加入协作行程");
      mask.classList.add("hidden");
    };

    const sec = slot.querySelector("#collab-trip-sec");
    if (!trip || !trip.id) {
      sec.innerHTML = "<p class='hint-text'>打开一个行程后可邀请旅伴与回溯历史版本。</p>";
      return;
    }

    const [memRes, revRes] = await Promise.all([
      apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/members`, { method: "GET" }),
      apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/revisions`, { method: "GET" }),
    ]);

    if (!memRes.ok) {
      sec.innerHTML =
        `<p class="hint-text">当前行程尚未上传到云端。<button type="button" class="btn btn-primary btn-sm" id="btn-upload-first">上传本行程到云端</button></p>`;
      sec.querySelector("#btn-upload-first").onclick = async () => {
        await syncSingleTrip({ payload: trip, baseVersion: null });
        connectTripWs(trip.id);
        openCollabModal(trip);
      };
      return;
    }

    const members = (memRes.data && memRes.data.members) || [];
    const revs = (revRes.data && revRes.data.revisions) || [];
    sec.innerHTML =
      `<h4>旅伴与权限（${members.length} 人 · 在线 ${onlineUsers.length}）</h4>` +
      `<div class="collab-inv-create"><select id="inv-role"><option value="editor">可编辑 (editor)</option><option value="viewer">仅查看 (viewer)</option></select><button type="button" class="btn btn-ghost btn-sm" id="btn-gen-inv">生成邀请码</button><span id="inv-out" class="muted"></span></div>` +
      `<ul class="collab-mem-list">${members
        .map((m) => `<li><strong>${m.display_name || m.username}</strong> <span class="badge">${m.role}</span></li>`)
        .join("")}</ul>` +
      `<h4>操作历史（最近 ${revs.length} 条）</h4>` +
      `<ul class="collab-rev-list">${revs
        .slice(0, 12)
        .map(
          (rv) =>
            `<li><span>v${rv.version} · ${rv.actor_name} · ${rv.summary}</span>` +
            `<button type="button" class="btn btn-ghost btn-sm rev-restore" data-rev="${rv.id}">回滚</button></li>`
        )
        .join("")}</ul>`;

    sec.querySelector("#btn-gen-inv").onclick = async () => {
      const role = sec.querySelector("#inv-role").value;
      const ir = await apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/invites`, {
        method: "POST",
        body: JSON.stringify({ role }),
      });
      if (ir.ok && ir.data) {
        sec.querySelector("#inv-out").textContent = "邀请码: " + ir.data.token;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(ir.data.token).catch(() => {});
        }
        hooksRef.toast && hooksRef.toast("已生成并尝试复制邀请码");
      } else {
        hooksRef.toast && hooksRef.toast((ir.data && ir.data.detail) || "无权生成邀请");
      }
    };

    sec.querySelectorAll(".rev-restore").forEach((btn) => {
      btn.onclick = async () => {
        const revId = btn.dataset.rev;
        const rr = await apiFetch(`/api/trips/${encodeURIComponent(trip.id)}/revisions/${encodeURIComponent(revId)}/restore`, {
          method: "POST",
        });
        if (rr.ok && rr.data && rr.data.payload && hooksRef.onRemoteTripSynced) {
          hooksRef.onRemoteTripSynced(rr.data.payload);
          sendWsEvent("revision_created", { version: rr.data.version });
          hooksRef.toast && hooksRef.toast(`已回滚至历史版本 (现 v${rr.data.version})`);
          mask.classList.add("hidden");
        }
      };
    });
  }

  function init(hooks) {
    hooksRef = hooks || {};
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => {
        flushOutbox().catch(() => {});
      });
      if (isLoggedIn() && navigator.onLine) {
        flushOutbox().catch(() => {});
      }
      updateStatusBadge();
    }
  }

  global.TravelSyncClient = {
    init,
    isLoggedIn,
    getUser,
    getToken,
    apiFetch,
    queueTripSync,
    flushOutbox,
    pullCloudTrips,
    connectTripWs,
    disconnectWs,
    syncActiveWs,
    sendWsEvent,
    openCollabModal,
    openConflictModal,
    updateStatusBadge,
  };
})(typeof window !== "undefined" ? window : globalThis);
