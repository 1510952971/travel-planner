/**
 * 导出 Markdown / 独立分享 HTML
 */
(function (global) {
  "use strict";

  function tripToMarkdown(t) {
    if (!t) return "";
    const lines = [];
    lines.push("# " + (t.title || "旅程"));
    lines.push("");
    const destLabel =
      (Array.isArray(t.destinations) && t.destinations.length
        ? t.destinations.join(" → ")
        : null) ||
      t.destination ||
      "—";
    lines.push("- 目的地：" + destLabel);
    if (t.routeMode === "loop" && Array.isArray(t.destinations) && t.destinations.length >= 2) {
      lines.push("- 路线模式：环线（回起点）");
    } else if (Array.isArray(t.destinations) && t.destinations.length >= 2) {
      lines.push("- 路线模式：线性多城");
    }
    lines.push("- 日期：" + (t.startDate || "—") + " ~ " + (t.endDate || "—"));
    lines.push("- 人数：" + (t.people || 1));
    lines.push("- 偏好：" + (t.style || "—"));
    if (t.companions && t.companions.length) {
      lines.push("- 旅伴：" + ["我"].concat(t.companions).join("、"));
    }
    lines.push("");
    if (t.summary) {
      lines.push("## 叙事");
      lines.push("");
      lines.push(t.summary);
      lines.push("");
    }
    lines.push("## 日程");
    lines.push("");
    (t.days || []).forEach((d, di) => {
      const cityBit = d.city ? " · " + d.city : "";
      lines.push(
        "### D" +
          (di + 1) +
          " " +
          (d.title || "") +
          (d.date ? "（" + d.date + cityBit + "）" : cityBit ? "（" + d.city + "）" : "")
      );
      lines.push("");
      (d.activities || []).forEach((a) => {
        lines.push(
          "- **" +
            (a.time || "—") +
            "** " +
            (a.place || "") +
            (a.note ? " — " + a.note : "")
        );
      });
      if (d.note) {
        lines.push("");
        lines.push("> " + d.note.replace(/\n/g, " "));
      }
      lines.push("");
    });
    if (t.reminds && t.reminds.length) {
      lines.push("## 提醒");
      lines.push("");
      t.reminds.forEach((r) => {
        lines.push("- [" + (r.done ? "x" : " ") + "] " + (r.text || ""));
      });
      lines.push("");
    }
    if (t.budget && t.budget.length) {
      lines.push("## 预算");
      lines.push("");
      t.budget.forEach((b) => {
        lines.push(
          "- [" +
            (b.category || "") +
            "] " +
            (b.note || "") +
            " · " +
            (b.amount || 0) +
            " " +
            (b.currency || "CNY") +
            (b.payer ? " · 付款：" + b.payer : "")
        );
      });
      lines.push("");
    }
    if (t.pack && t.pack.length) {
      lines.push("## 行李");
      lines.push("");
      t.pack.forEach((p) => {
        lines.push("- [" + (p.done ? "x" : " ") + "] " + (p.name || "") + (p.cat ? " (" + p.cat + ")" : ""));
      });
      lines.push("");
    }
    if (t.notes) {
      lines.push("## 备忘");
      lines.push("");
      lines.push(t.notes);
      lines.push("");
    }
    lines.push("---");
    lines.push("*由 旅途 Fluid Travel 导出*");
    return lines.join("\n");
  }

  function tripToShareHtml(t) {
    if (!t) return "<!doctype html><html><body></body></html>";
    const destLabel =
      (Array.isArray(t.destinations) && t.destinations.length
        ? t.destinations.join(" → ")
        : null) ||
      t.destination ||
      "—";
    const buildLinks =
      global.TravelGeo && global.TravelGeo.buildNavLinks
        ? global.TravelGeo.buildNavLinks
        : function (place, lat, lng) {
            const q = encodeURIComponent(lat != null && lng != null ? lat + "," + lng : place || "目的地");
            return {
              amap: "https://uri.amap.com/search?keyword=" + encodeURIComponent(place || "目的地"),
              baidu: "https://api.map.baidu.com/geocoder?address=" + encodeURIComponent(place || "目的地") + "&output=html",
              google: "https://www.google.com/maps/search/?api=1&query=" + q,
              hasCoords: lat != null && lng != null,
            };
          };

    const daysHtml = (t.days || [])
      .map((d, di) => {
        const acts = (d.activities || [])
          .map((a) => {
            const pt = _actWgs(a);
            const links = buildLinks(a.place || d.city || "", pt ? pt[0] : null, pt ? pt[1] : null, "wgs84");
            const intel = a.intelMeta || {};
            const ps = a.isPhotoSpot && a.photoSpot ? a.photoSpot : null;
            const metaBits = [
              intel.ticketInfo ? "🎫 " + esc(intel.ticketInfo) : "",
              intel.costEst ? "💰 " + esc(intel.costEst) : "",
              intel.avoidTip ? "⚠️ " + esc(intel.avoidTip) : "",
              intel.rainBackup ? "🌧️ " + esc(intel.rainBackup) : "",
            ].filter(Boolean);
            const photoBits = ps
              ? [
                  ps.focalMm ? "📷 " + esc(ps.focalMm) : "",
                  ps.bearingDeg != null ? "🧭 朝向 " + esc(ps.bearingDeg) + "°" : "",
                  ps.filter ? "🎛️ " + esc(ps.filter) : "",
                  ps.pitfall ? "⚡ " + esc(ps.pitfall) : "",
                ].filter(Boolean)
              : [];
            return `<li class="act">
              <div class="act-top">
                <span class="time">${esc(a.time || "—")}</span>
                <strong>${esc(a.place || "未命名站点")}</strong>
                ${pt ? `<span class="coord">${pt[0].toFixed(4)}, ${pt[1].toFixed(4)}</span>` : `<span class="coord warn">待定位</span>`}
              </div>
              ${a.note ? `<p class="note">${esc(a.note)}</p>` : ""}
              ${metaBits.length ? `<div class="chips">${metaBits.map((m) => `<span>${m}</span>`).join("")}</div>` : ""}
              ${photoBits.length ? `<div class="chips photo">${photoBits.map((m) => `<span>${m}</span>`).join("")}</div>` : ""}
              <div class="navs">
                <a href="${esc(links.amap)}" target="_blank" rel="noopener">高德导航</a>
                <a href="${esc(links.baidu)}" target="_blank" rel="noopener">百度导航</a>
                <a href="${esc(links.google)}" target="_blank" rel="noopener">Google</a>
              </div>
            </li>`;
          })
          .join("");
        return `<section class="card day-sec" data-day="${di}">
          <h3>D${di + 1} · ${esc(d.title || "")} <small>${esc(d.date || "")} ${esc(d.city || "")}</small></h3>
          ${d.note ? `<p class="day-note">${esc(d.note)}</p>` : ""}
          <ul class="acts">${acts}</ul>
        </section>`;
      })
      .join("");

    const packHtml = (t.pack || [])
      .map(
        (p, idx) =>
          `<label class="chk-row"><input type="checkbox" data-pack="${idx}" ${p.done ? "checked" : ""}/> <span>${esc(p.name || "")}</span></label>`
      )
      .join("");
    const budgetTotal = (t.budget || []).reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const budgetHtml = (t.budget || [])
      .map(
        (b) =>
          `<li><span>${esc(b.category || "")} · ${esc(b.note || "")}</span><strong>${esc(b.amount || 0)} ${esc(b.currency || "CNY")}</strong></li>`
      )
      .join("");

    const storeKey = "roadbook_chk_" + (t.id || "local");
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(t.title || "离线路书")} · Fluid Travel</title>
<style>
  :root{--bg:#eaf2ff;--card:rgba(255,255,255,.76);--ink:#0f172a;--muted:#475569;--blue:#3b82f6}
  body{margin:0;padding:18px 14px 48px;font-family:"Noto Sans SC",system-ui,sans-serif;color:var(--ink);background:radial-gradient(800px 480px at 10% 0%,rgba(96,165,250,.35),transparent 60%),radial-gradient(700px 440px at 90% 10%,rgba(59,130,246,.22),transparent 58%),var(--bg)}
  .wrap{max-width:780px;margin:0 auto}
  .hero,.card{background:var(--card);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,.9);border-radius:22px;padding:18px;margin-bottom:14px;box-shadow:0 12px 32px rgba(30,64,175,.1)}
  h1{margin:0 0 6px;font-size:1.55rem}
  .meta{color:var(--muted);font-size:.86rem}
  .pills{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
  .pill{border:1px solid rgba(59,130,246,.28);background:rgba(255,255,255,.7);border-radius:999px;padding:5px 12px;font-size:12px;cursor:pointer}
  .pill.active{background:var(--blue);color:#fff;border-color:var(--blue)}
  .acts{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:10px}
  .act{padding:12px;border-radius:16px;background:rgba(255,255,255,.7);border:1px solid rgba(59,130,246,.16)}
  .act-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .time{font-weight:700;color:var(--blue)}
  .coord{font-size:11px;color:var(--muted);margin-left:auto}
  .coord.warn{color:#b45309}
  .note{margin:6px 0 0;font-size:.88rem;color:var(--muted)}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
  .chips span{font-size:11.5px;padding:3px 8px;border-radius:999px;background:rgba(59,130,246,.1)}
  .chips.photo span{background:rgba(245,158,11,.14)}
  .navs{display:flex;gap:8px;margin-top:8px}
  .navs a{font-size:12px;text-decoration:none;color:#1d4ed8;background:rgba(59,130,246,.12);padding:4px 10px;border-radius:999px}
  .chk-row{display:flex;align-items:center;gap:8px;padding:6px 0;font-size:.9rem}
  .bud-list{list-style:none;padding:0;margin:8px 0 0}
  .bud-list li{display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px dashed rgba(15,23,42,.08);font-size:.9rem}
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <h1>${esc(t.title || "旅途离线路书")}</h1>
    <div class="meta">${esc(destLabel)} · ${esc(t.startDate || "")} ~ ${esc(t.endDate || "")} · ${esc(t.people || 1)}人</div>
    ${t.summary ? `<p style="margin:8px 0 0;font-size:.92rem">${esc(t.summary)}</p>` : ""}
    <div class="pills" id="day-pills">
      <button type="button" class="pill active" data-d="all">全部日程</button>
      ${(t.days || []).map((_, i) => `<button type="button" class="pill" data-d="${i}">D${i + 1}</button>`).join("")}
    </div>
  </header>
  ${daysHtml}
  ${packHtml ? `<section class="card"><h3>行前清单（离线可勾选保存）</h3>${packHtml}</section>` : ""}
  ${budgetHtml ? `<section class="card"><h3>预算明细（参考合计 ${budgetTotal}）</h3><ul class="bud-list">${budgetHtml}</ul></section>` : ""}
  ${t.notes ? `<section class="card"><h3>备忘</h3><p>${esc(t.notes)}</p></section>` : ""}
</div>
<script>
(function(){
  var k=${JSON.stringify(storeKey).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")};
  document.getElementById('day-pills').addEventListener('click',function(e){
    var b=e.target.closest('[data-d]'); if(!b) return;
    var v=b.getAttribute('data-d');
    document.querySelectorAll('#day-pills .pill').forEach(function(p){p.classList.toggle('active',p===b);});
    document.querySelectorAll('.day-sec').forEach(function(s){s.style.display=(v==='all'||s.getAttribute('data-day')===v)?'':'none';});
  });
  try{
    var saved=JSON.parse(localStorage.getItem(k)||'{}');
    document.querySelectorAll('[data-pack]').forEach(function(inp){
      var idx=inp.getAttribute('data-pack');
      if(saved[idx]!=null) inp.checked=!!saved[idx];
      inp.addEventListener('change',function(){ saved[idx]=inp.checked; localStorage.setItem(k,JSON.stringify(saved)); });
    });
  }catch(_){}
})();
</script>
</body>
</html>`;
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function inline(s) {
    return esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  }

  function downloadText(filename, text, mime) {
    if (window.TravelMobileNative && typeof TravelMobileNative.exportTextFile === "function") {
      return TravelMobileNative.exportTextFile(filename, text, mime);
    }
    const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    return Promise.resolve(true);
  }

  function tripToEditorialHtml(t, extra) {
    extra = extra || {};
    const mood = t.mood || "📷";
    const daysHtml = (t.days || [])
      .map((d, di) => {
        const acts = (d.activities || [])
          .filter((a) => (a.place || "").trim())
          .map(
            (a) =>
              `<li><time>${esc(a.time || "")}</time><div><strong>${esc(
                a.place || ""
              )}</strong><em>${esc(a.note || "")}</em></div></li>`
          )
          .join("");
        return `<section class="day">
          <header><span class="d">D${di + 1}</span><h2>${esc(d.title || "")}</h2>
          <span class="date">${esc(d.date || "")}${d.city ? " · " + esc(d.city) : ""}</span></header>
          <ul>${acts}</ul>
          ${d.note ? `<blockquote>${esc(d.note)}</blockquote>` : ""}
        </section>`;
      })
      .join("");

    const light = extra.lightHtml || "";

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(t.title || "摄影志")} · Editorial</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600&family=Noto+Sans+SC:wght@400;500;700&display=swap');
  :root { --ink:#141416; --paper:#f4f1ea; --accent:#8a7355; }
  * { box-sizing:border-box; }
  body { margin:0; background:#1a1a1c; color:var(--ink); font-family:"Noto Sans SC",system-ui,sans-serif; }
  .page { max-width:800px; margin:24px auto 64px; background:var(--paper); box-shadow:0 30px 80px rgba(0,0,0,.45);
    padding:48px 40px 56px; }
  .mast { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:1px solid #d8d2c6; padding-bottom:16px; margin-bottom:28px; }
  .mast .brand { font-size:11px; letter-spacing:.28em; text-transform:uppercase; color:var(--accent); font-weight:700; }
  .mast .mood { font-size:28px; }
  h1 { font-family:"Cormorant Garamond",serif; font-size:42px; font-weight:600; margin:12px 0 8px; letter-spacing:-.02em; line-height:1.15; }
  .lede { color:#5c584f; font-size:15px; line-height:1.7; max-width:36em; }
  .meta { display:flex; flex-wrap:wrap; gap:10px 18px; margin:20px 0 32px; font-size:12px; letter-spacing:.06em; text-transform:uppercase; color:#6e685c; }
  .day { margin:28px 0; padding-top:18px; border-top:1px solid #e0d9cc; }
  .day header { display:flex; align-items:baseline; gap:12px; margin-bottom:12px; }
  .day .d { font-weight:800; color:var(--accent); font-size:13px; letter-spacing:.12em; }
  .day h2 { font-family:"Cormorant Garamond",serif; font-size:24px; margin:0; font-weight:600; flex:1; }
  .day .date { font-size:12px; color:#888; }
  .day ul { list-style:none; margin:0; padding:0; }
  .day li { display:grid; grid-template-columns:56px 1fr; gap:12px; padding:8px 0; border-bottom:1px dotted #ddd6c8; }
  .day time { font-variant-numeric:tabular-nums; color:var(--accent); font-weight:700; font-size:13px; }
  .day strong { display:block; font-size:15px; }
  .day em { display:block; font-style:normal; color:#7a7468; font-size:12px; margin-top:2px; }
  blockquote { margin:12px 0 0; padding:10px 14px; background:#ebe6dc; border-left:3px solid var(--accent); color:#4a463e; font-size:13px; }
  .light { margin:24px 0; padding:16px; background:#141416; color:#e8e6e0; border-radius:4px; font-size:13px; line-height:1.6; }
  .light h3 { margin:0 0 8px; font-size:11px; letter-spacing:.2em; text-transform:uppercase; color:#a89880; }
  footer { margin-top:40px; padding-top:16px; border-top:1px solid #d8d2c6; font-size:11px; color:#8a8478; letter-spacing:.08em; }
  @media print { body { background:#fff; } .page { box-shadow:none; margin:0; max-width:none; } }
</style>
</head>
<body>
<article class="page">
  <div class="mast"><span class="brand">Fluid Field Notes</span><span class="mood">${esc(mood)}</span></div>
  <h1>${esc(t.title || "Untitled Journey")}</h1>
  <p class="lede">${esc(t.summary || "一段为光影准备的旅程。")}</p>
  <div class="meta">
    <span>${esc(
      (Array.isArray(t.destinations) && t.destinations.length
        ? t.destinations.join(" → ")
        : null) ||
        t.destination ||
        "—"
    )}${
      t.routeMode === "loop" &&
      Array.isArray(t.destinations) &&
      t.destinations.length >= 2
        ? " · 环线"
        : ""
    }</span>
    <span>${esc(t.startDate || "")} — ${esc(t.endDate || "")}</span>
    <span>${esc(t.style || "")}</span>
  </div>
  ${light}
  ${daysHtml}
  <footer>EXPORTED FROM FLUID TRAVEL · FOR PERSONAL PORTFOLIO USE</footer>
</article>
</body>
</html>`;
  }

  /** 导出 ICS 日历（每日程一天事件，含站点摘要） */
  function tripToIcs(t) {
    if (!t) return "";
    const lines = [];
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
    lines.push("BEGIN:VCALENDAR");
    lines.push("VERSION:2.0");
    lines.push("PRODID:-//Fluid Travel//travel-planner//CN");
    lines.push("CALSCALE:GREGORIAN");
    lines.push("METHOD:PUBLISH");
    lines.push("X-WR-CALNAME:" + icsEscape(t.title || "旅程"));

    (t.days || []).forEach((d, di) => {
      const date = (d.date || t.startDate || "").replace(/-/g, "");
      if (!date || date.length !== 8) return;
      const places = (d.activities || [])
        .map((a) => (a.place || "").trim())
        .filter(Boolean)
        .slice(0, 12);
      const desc = places
        .map((p, i) => i + 1 + ". " + p)
        .join("\\n");
      const city = d.city || t.destination || "";
      const summary =
        "D" +
        (di + 1) +
        (city ? " · " + city : "") +
        " · " +
        (t.title || "旅程");
      const uid =
        (t.id || "trip") +
        "-d" +
        di +
        "-" +
        date +
        "@fluid-travel.local";
      lines.push("BEGIN:VEVENT");
      lines.push("UID:" + icsEscape(uid));
      lines.push("DTSTAMP:" + stamp);
      lines.push("DTSTART;VALUE=DATE:" + date);
      lines.push("DTEND;VALUE=DATE:" + nextDayYmd(date));
      lines.push("SUMMARY:" + icsEscape(summary));
      if (desc) lines.push("DESCRIPTION:" + icsEscape(desc));
      if (city) lines.push("LOCATION:" + icsEscape(city));
      lines.push("END:VEVENT");
    });

    lines.push("END:VCALENDAR");
    return lines.join("\r\n");
  }

  function icsEscape(s) {
    return String(s || "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "");
  }

  /** YYYYMMDD → 次日 YYYYMMDD */
  function nextDayYmd(ymd) {
    const y = Number(ymd.slice(0, 4));
    const m = Number(ymd.slice(4, 6)) - 1;
    const d = Number(ymd.slice(6, 8));
    const dt = new Date(y, m, d);
    dt.setDate(dt.getDate() + 1);
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    return "" + yy + mm + dd;
  }

  function xmlEsc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function _actWgs(a) {
    if (!a || a.lat == null || a.lng == null || a.lat === "" || a.lng === "") return null;
    const la = Number(a.lat), ln = Number(a.lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
    if (global.TravelGeo && global.TravelGeo.normalizeCoords) {
      return global.TravelGeo.normalizeCoords(la, ln, a.coordSystem || "wgs84", "wgs84");
    }
    return [la, ln];
  }

  /** 导出 GPX 1.1（含航点与按日轨迹） */
  function tripToGpx(t) {
    if (!t) return "";
    const wpts = [];
    const trks = [];
    (t.days || []).forEach((d, di) => {
      const seg = [];
      (d.activities || []).forEach((a) => {
        const pt = _actWgs(a);
        if (!pt) return;
        const name = (a.place || "站点").trim();
        const desc = [a.time || "", a.note || ""].filter(Boolean).join(" · ");
        wpts.push(
          `  <wpt lat="${pt[0].toFixed(6)}" lon="${pt[1].toFixed(6)}"><name>${xmlEsc(name)}</name>${
            desc ? `<desc>${xmlEsc(desc)}</desc>` : ""
          }</wpt>`
        );
        seg.push(`      <trkpt lat="${pt[0].toFixed(6)}" lon="${pt[1].toFixed(6)}"><name>${xmlEsc(name)}</name></trkpt>`);
      });
      if (seg.length >= 2) {
        trks.push(`  <trk><name>${xmlEsc("D" + (di + 1) + " " + (d.title || ""))}</name><trkseg>\n${seg.join("\n")}\n  </trkseg></trk>`);
      }
    });
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Fluid Travel" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata><name>${xmlEsc(t.title || "旅程")}</name></metadata>\n${wpts.join("\n")}\n${trks.join("\n")}\n</gpx>`;
  }

  /** 导出完整备份 JSON（包含 trips、rates 与 gearList） */
  function bundleToBackupJson(trips, rates, gearList) {
    return JSON.stringify(
      {
        version: 2,
        exportedAt: new Date().toISOString(),
        trips: Array.isArray(trips) ? trips : [],
        rates: rates || {},
        gearList: Array.isArray(gearList) ? gearList : [],
      },
      null,
      2
    );
  }

  /** 导出 KML 2.2（可导入 Google Earth / 奥维 / 高德等） */
  function tripToKml(t) {
    if (!t) return "";
    const pms = [];
    (t.days || []).forEach((d, di) => {
      const coords = [];
      (d.activities || []).forEach((a) => {
        const pt = _actWgs(a);
        if (!pt) return;
        const name = (a.place || "站点").trim();
        const desc = [d.date ? `日期: ${d.date}` : "", a.time || "", a.note || ""].filter(Boolean).join("\n");
        pms.push(
          `    <Placemark><name>${xmlEsc(name)}</name><description>${xmlEsc(desc)}</description><Point><coordinates>${pt[1].toFixed(6)},${pt[0].toFixed(6)},0</coordinates></Point></Placemark>`
        );
        coords.push(`${pt[1].toFixed(6)},${pt[0].toFixed(6)},0`);
      });
      if (coords.length >= 2) {
        pms.push(
          `    <Placemark><name>${xmlEsc("D" + (di + 1) + " 路线")}</name><LineString><coordinates>${coords.join(" ")}</coordinates></LineString></Placemark>`
        );
      }
    });
    return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>${xmlEsc(t.title || "旅程")}</name>\n${pms.join("\n")}\n  </Document>\n</kml>`;
  }

  global.TravelExport = {
    tripToMarkdown,
    tripToShareHtml,
    tripToEditorialHtml,
    tripToIcs,
    tripToGpx,
    tripToKml,
    bundleToBackupJson,
    downloadText,
  };
})(typeof window !== "undefined" ? window : globalThis);
