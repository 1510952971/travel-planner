/**
 * 日程内嵌摄影机位（Photo Spot）扩展组件
 * - 站立坐标、拍摄朝向角（联动 SunCalc 顺逆光）、焦段/三脚架/滤镜、最佳季节、注意事项与参考图
 * - 旅伴协同投票、评论与「计划/已拍/备选」状态切换
 */
(function (global) {
  "use strict";

  function ensurePhotoSpotDefaults(act) {
    if (!act || typeof act !== "object") return {};
    if (!act.photoSpot || typeof act.photoSpot !== "object") {
      act.photoSpot = {};
    }
    const p = act.photoSpot;
    if (p.bearingDeg === undefined) p.bearingDeg = null;
    if (!p.focalMm) p.focalMm = "24-70mm";
    if (p.tripod === undefined) p.tripod = true;
    if (p.filter === undefined) p.filter = "";
    if (!p.bestSeason) p.bestSeason = "全年 / 春秋佳";
    if (p.pitfall === undefined) p.pitfall = "";
    if (p.refUrl === undefined) p.refUrl = "";
    if (!p.status) p.status = "planned";
    if (!Array.isArray(p.votes)) p.votes = [];
    if (!Array.isArray(p.comments)) p.comments = [];
    return p;
  }

  function currentUserLabel(hooks) {
    if (hooks && typeof hooks.getActorName === "function") {
      return hooks.getActorName() || "我";
    }
    return "我";
  }

  function computeLightHint(act, day, trip) {
    const A = global.TravelAstro;
    if (!A || !A.spotLightSummary) return null;
    if (act.lat == null || act.lng == null || act.coordStatus === "unresolved") return null;
    const dateStr =
      (day && day.date) ||
      (trip && trip.startDate) ||
      new Date().toISOString().slice(0, 10);
    const bearing = act.photoSpot ? act.photoSpot.bearingDeg : null;
    return A.spotLightSummary(Number(act.lat), Number(act.lng), dateStr, act.time || "", bearing);
  }

  function buildSpotPanel(act, day, trip, hooks) {
    hooks = hooks || {};
    const ps = ensurePhotoSpotDefaults(act);
    const wrap = document.createElement("div");
    wrap.className = "photo-spot-panel";
    wrap.addEventListener("pointerdown", (e) => e.stopPropagation());

    const lightBox = document.createElement("div");
    lightBox.className = "photo-light-summary";

    const renderLightSummary = () => {
      const sum = computeLightHint(act, day, trip);
      if (!sum) {
        lightBox.innerHTML =
          '<span class="photo-light-pill">💡 先确定机位坐标后，自动计算 SunCalc 日出/日落方位角与顺逆光</span>';
        return;
      }
      const dirTxt = sum.lightDir
        ? `<strong>${sum.lightDir.relation}</strong>（差 ${sum.lightDir.diffDeg}° · ${sum.lightDir.tip}）`
        : "设置朝向角后自动判断顺逆光";
      const sunTxt = sum.sun
        ? `太阳 ${sum.sun.azimuthDeg}° 仰角 ${sum.sun.altitudeDeg}°`
        : "";
      const moonTxt = sum.moonIllum
        ? `月相 ${Math.round(sum.moonIllum.fraction * 100)}% ${sum.moonIllum.phaseLabel}`
        : "";
      lightBox.innerHTML =
        `<span class="photo-light-pill">🌅 日出 ${sum.sunriseHM} (${sum.sunriseAzimuth}°)</span>` +
        `<span class="photo-light-pill">🌇 日落 ${sum.sunsetHM} (${sum.sunsetAzimuth}°)</span>` +
        (sunTxt ? `<span class="photo-light-pill">☀️ ${sunTxt}</span>` : "") +
        (moonTxt ? `<span class="photo-light-pill">🌙 ${moonTxt}</span>` : "") +
        `<div class="photo-light-dir">${dirTxt}</div>`;
    };
    renderLightSummary();

    const grid = document.createElement("div");
    grid.className = "photo-spot-grid";

    // 拍摄朝向
    const bearingField = document.createElement("label");
    bearingField.className = "photo-spot-field";
    bearingField.innerHTML =
      '<span>拍摄朝向 (°)</span><div class="bearing-row"><input type="number" min="0" max="360" step="1" class="ps-bearing" placeholder="0=北 90=东" /></div>';
    const bInput = bearingField.querySelector(".ps-bearing");
    bInput.value = ps.bearingDeg != null && ps.bearingDeg !== "" ? ps.bearingDeg : "";
    const bRow = bearingField.querySelector(".bearing-row");
    [
      ["东", 90],
      ["南", 180],
      ["西", 270],
      ["北", 0],
    ].forEach(([lab, deg]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn-chip-mini";
      b.textContent = lab;
      b.title = `朝向 ${deg}°`;
      b.addEventListener("click", () => {
        ps.bearingDeg = deg;
        bInput.value = String(deg);
        renderLightSummary();
        hooks.onChange && hooks.onChange({ refreshMap: true });
      });
      bRow.appendChild(b);
    });
    bInput.addEventListener("change", () => {
      const v = bInput.value.trim();
      ps.bearingDeg = v === "" ? null : ((Number(v) % 360) + 360) % 360;
      renderLightSummary();
      hooks.onChange && hooks.onChange({ refreshMap: true });
    });

    // 推荐焦段
    const focalField = document.createElement("label");
    focalField.className = "photo-spot-field";
    focalField.innerHTML = '<span>推荐焦段</span><input type="text" class="ps-focal" placeholder="如 16-35mm / 70-200mm" />';
    const focalIn = focalField.querySelector(".ps-focal");
    focalIn.value = ps.focalMm || "";
    focalIn.addEventListener("change", () => {
      ps.focalMm = focalIn.value.trim();
      hooks.onChange && hooks.onChange();
    });

    // 滤镜 / 脚架
    const gearField = document.createElement("label");
    gearField.className = "photo-spot-field";
    gearField.innerHTML =
      '<span>滤镜 / 配件</span><div class="ps-gear-inline"><input type="text" class="ps-filter" placeholder="CPL / ND1000 / GND" /><label class="ps-check"><input type="checkbox" class="ps-tripod" /> 三脚架</label></div>';
    const filterIn = gearField.querySelector(".ps-filter");
    const tripodIn = gearField.querySelector(".ps-tripod");
    filterIn.value = ps.filter || "";
    tripodIn.checked = !!ps.tripod;
    filterIn.addEventListener("change", () => {
      ps.filter = filterIn.value.trim();
      hooks.onChange && hooks.onChange();
    });
    tripodIn.addEventListener("change", () => {
      ps.tripod = tripodIn.checked;
      hooks.onChange && hooks.onChange();
    });

    // 最佳季节
    const seasonField = document.createElement("label");
    seasonField.className = "photo-spot-field";
    seasonField.innerHTML = '<span>最佳季节</span><input type="text" class="ps-season" placeholder="如 11月中旬红叶" />';
    const seasonIn = seasonField.querySelector(".ps-season");
    seasonIn.value = ps.bestSeason || "";
    seasonIn.addEventListener("change", () => {
      ps.bestSeason = seasonIn.value.trim();
      hooks.onChange && hooks.onChange();
    });

    // 状态 & 避坑
    const statusField = document.createElement("label");
    statusField.className = "photo-spot-field";
    statusField.innerHTML =
      '<span>机位状态</span><select class="ps-status"><option value="planned">📌 计划拍</option><option value="shot">✅ 已出片</option><option value="backup">🌧️ 备选</option></select>';
    const statusSel = statusField.querySelector(".ps-status");
    statusSel.value = ps.status || "planned";
    statusSel.addEventListener("change", () => {
      ps.status = statusSel.value;
      hooks.onChange && hooks.onChange({ refreshMap: true });
    });

    // 参考样张链接
    const refField = document.createElement("label");
    refField.className = "photo-spot-field";
    refField.innerHTML = '<span>参考机位/样张链接</span><input type="url" class="ps-ref" placeholder="https://… 样张或机位攻略" />';
    const refIn = refField.querySelector(".ps-ref");
    refIn.value = ps.refUrl || "";
    refIn.addEventListener("change", () => {
      ps.refUrl = refIn.value.trim();
      hooks.onChange && hooks.onChange();
    });

    // 机位避坑
    const pitField = document.createElement("label");
    pitField.className = "photo-spot-field photo-spot-field-wide";
    pitField.innerHTML = '<span>机位避坑 / 站位提醒</span><input type="text" class="ps-pitfall" placeholder="如：需提前40分钟占前排 / 禁飞无人机 / 防风保暖" />';
    const pitIn = pitField.querySelector(".ps-pitfall");
    pitIn.value = ps.pitfall || "";
    pitIn.addEventListener("change", () => {
      ps.pitfall = pitIn.value.trim();
      hooks.onChange && hooks.onChange();
    });

    grid.append(bearingField, focalField, gearField, seasonField, statusField, refField, pitField);

    // 旅伴协同：投票 + 讨论
    const collabBar = document.createElement("div");
    collabBar.className = "photo-collab-bar";
    const actor = currentUserLabel(hooks);
    const voteBtn = document.createElement("button");
    voteBtn.type = "button";
    voteBtn.className = "btn btn-ghost btn-sm";
    const syncVoteBtn = () => {
      const voted = ps.votes.includes(actor);
      voteBtn.textContent = (voted ? "👍 已赞 " : "👍 想拍 ") + ps.votes.length;
      voteBtn.classList.toggle("is-voted", voted);
    };
    syncVoteBtn();
    voteBtn.addEventListener("click", () => {
      const idx = ps.votes.indexOf(actor);
      if (idx >= 0) ps.votes.splice(idx, 1);
      else ps.votes.push(actor);
      syncVoteBtn();
      hooks.onChange && hooks.onChange();
      hooks.onCollabEvent && hooks.onCollabEvent("spot_voted", { place: act.place, votes: ps.votes.length });
    });

    const cmtIn = document.createElement("input");
    cmtIn.type = "text";
    cmtIn.className = "ps-comment-in";
    cmtIn.placeholder = "留一条机位讨论（如：带 70-200 压缩背景）…";
    const cmtSend = document.createElement("button");
    cmtSend.type = "button";
    cmtSend.className = "btn btn-ghost btn-sm";
    cmtSend.textContent = "发送";

    const cmtList = document.createElement("div");
    cmtList.className = "ps-comments";
    const renderComments = () => {
      cmtList.innerHTML = "";
      ps.comments.slice(-5).forEach((c) => {
        const item = document.createElement("div");
        item.className = "ps-comment-item";
        item.textContent = `${c.user || "旅伴"}: ${c.text || ""}`;
        cmtList.appendChild(item);
      });
    };
    renderComments();

    const submitComment = () => {
      const txt = cmtIn.value.trim();
      if (!txt) return;
      ps.comments.push({ user: actor, text: txt, at: new Date().toISOString() });
      cmtIn.value = "";
      renderComments();
      hooks.onChange && hooks.onChange();
      hooks.onCollabEvent && hooks.onCollabEvent("spot_commented", { place: act.place, text: txt });
    };
    cmtSend.addEventListener("click", submitComment);
    cmtIn.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitComment();
      }
    });

    collabBar.append(voteBtn, cmtIn, cmtSend);
    wrap.append(lightBox, grid, collabBar, cmtList);
    return wrap;
  }

  global.TravelPhotoSpot = {
    ensurePhotoSpotDefaults,
    buildSpotPanel,
    computeLightHint,
  };
})(typeof window !== "undefined" ? window : globalThis);
