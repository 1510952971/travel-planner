(function () {
  var nav = document.getElementById("mobile-bottom-tabs");
  var moreMask = document.getElementById("mob-more-mask");
  var moreClose = document.getElementById("mob-more-close");
  var moreGrid = document.getElementById("mob-more-grid");
  var subBar = document.getElementById("mob-subpage-bar");
  var subTitle = document.getElementById("mob-subpage-title");
  var subBack = document.getElementById("mob-subpage-back");
  var subSwitch = document.getElementById("mob-subpage-switch");
  if (!nav) return;

  var TOOL_LABELS = {
    split: "🫧 泡泡分账",
    pack: "🧳 行李清单",
    light: "🌅 光影时刻",
    gear: "📷 装备库",
    lens: "🔭 镜头焦段",
    buddy: "🤝 搭子分工",
    notes: "📝 备忘录"
  };

  function syncMobNav(mode) {
    nav.querySelectorAll(".m-tab").forEach(function (x) {
      x.classList.toggle("active", x.getAttribute("data-mob-tab") === mode);
    });
  }

  function syncSubBar(tab) {
    if (subBar) {
      var isSub = !!TOOL_LABELS[tab];
      subBar.classList.toggle("hidden", !isSub);
      if (isSub && subTitle) subTitle.textContent = TOOL_LABELS[tab];
    }
    if (moreGrid) {
      moreGrid.querySelectorAll(".mob-more-card").forEach(function (card) {
        card.classList.toggle("is-active", card.getAttribute("data-mob-tool") === tab);
      });
    }
  }

  var lastMoreOpener = null;

  function openMore() {
    if (!moreMask) return;
    lastMoreOpener = document.activeElement;
    moreMask.classList.remove("hidden");
    var firstCard = moreGrid && moreGrid.querySelector(".mob-more-card");
    if (firstCard && typeof firstCard.focus === "function") firstCard.focus();
  }

  function closeMore() {
    if (!moreMask) return;
    moreMask.classList.add("hidden");
    if (lastMoreOpener && typeof lastMoreOpener.focus === "function") {
      lastMoreOpener.focus();
      lastMoreOpener = null;
    }
  }

  document.addEventListener("travel-tab-changed", function (ev) {
    var tab = ev && ev.detail && ev.detail.name;
    syncSubBar(tab);
    document.body.classList.remove("mob-view-map");
    document.body.classList.toggle("mob-view-days", tab === "days");
    document.querySelectorAll(".tool-group").forEach(group => group.open = false);
    document.getElementById("days-action-bar").classList.remove("expanded");
    document.getElementById("day-options").setAttribute("aria-expanded", "false");
    window.scrollTo(0, 0);
    document.querySelector(".main").scrollTop = 0;
  });

  if (moreClose) moreClose.addEventListener("click", closeMore);
  if (moreMask) {
    moreMask.addEventListener("click", function (ev) {
      if (ev.target === moreMask) closeMore();
    });
  }
  if (subSwitch) subSwitch.addEventListener("click", openMore);
  if (subBack) {
    subBack.addEventListener("click", function () {
      var ov = nav.querySelector('.m-tab[data-mob-tab="overview"]');
      if (ov) ov.click();
    });
  }

  if (moreGrid) {
    moreGrid.addEventListener("click", function (ev) {
      var card = ev.target.closest("[data-mob-tool]");
      if (!card) return;
      var tool = card.getAttribute("data-mob-tool");
      closeMore();
      if (tool === "intel") {
        var intelBtn = document.getElementById("btn-city-intel");
        if (intelBtn) intelBtn.click();
        return;
      }
      document.body.classList.remove("mob-view-map", "mob-view-days");
      var targetTab = document.querySelector('#tabs .tab[data-tab="' + tool + '"]');
      if (targetTab) targetTab.click();
      syncMobNav("more");
      syncSubBar(tool);
      if (window.innerWidth < 768) {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  }

  nav.addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-mob-tab]");
    if (!btn) return;
    var mode = btn.getAttribute("data-mob-tab");
    if (mode === "more") {
      openMore();
      return;
    }
    document.body.classList.remove("mob-view-map", "mob-view-days");
    if (mode === "map") {
      var daysTab = document.querySelector('#tabs .tab[data-tab="days"]');
      if (daysTab) daysTab.click();
      syncMobNav("map");
      syncSubBar(null);
      document.body.classList.remove("mob-view-days");
      document.body.classList.add("mob-view-map");
      if (window.TravelMap && TravelMap.invalidate) setTimeout(function () { TravelMap.invalidate(); }, 80);
      return;
    }
    syncMobNav(mode);
    syncSubBar(null);
    if (mode === "days") document.body.classList.add("mob-view-days");
    var targetTab = document.querySelector('#tabs .tab[data-tab="' + mode + '"]');
    if (targetTab) targetTab.click();
    if (window.innerWidth < 768) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

})();

(() => {
  const byId = id => document.getElementById(id);
  document.querySelector(".drawer-trigger").onclick = () => byId("btn-mob-drawer").click();
  byId("desktop-route").onclick = () => {
    if (byId("config-rail").classList.contains("is-collapsed")) byId("edit-route").click();
    else byId("btn-config-collapse").click();
  };
  byId("mobile-sync").onclick = () => byId("btn-mob-sync").click();
  document.querySelectorAll("[data-open]").forEach(btn => {
    btn.onclick = () => document.querySelector('[data-tab="' + btn.dataset.open + '"]').click();
  });
  byId("day-options").onclick = e => {
    const open = byId("days-action-bar").classList.toggle("expanded");
    e.currentTarget.setAttribute("aria-expanded", String(open));
  };
  byId("photo-mode").onclick = e => {
    const active = byId("panel-days").classList.toggle("photography");
    e.currentTarget.setAttribute("aria-pressed", String(active));
    if (byId("chk-photo-rays").checked !== active) byId("chk-photo-rays").click();
  };
  function dismiss(target) {
    document.querySelectorAll(".tool-group[open]").forEach(group => {
      if (!target || !group.contains(target) || target.closest("button")) group.open = false;
    });
  }
  document.addEventListener("click", e => dismiss(e.target));
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      dismiss(null);
      byId("mob-sidebar-backdrop").click();
    }
  });
  const grip = byId("resize-panes");
  const split = grip.parentElement;
  function setRatio(value) {
    const pct = Math.min(60, Math.max(40, Math.round(value)));
    split.style.setProperty("--timeline", pct + "%");
    grip.setAttribute("aria-valuenow", pct);
  }
  grip.setAttribute("aria-valuemin", "40");
  grip.setAttribute("aria-valuemax", "60");
  setRatio(48);
  grip.onpointerdown = e => grip.setPointerCapture(e.pointerId);
  grip.onpointermove = e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    const bounds = split.getBoundingClientRect();
    setRatio(100 * (e.clientX - bounds.left) / bounds.width);
  };
  grip.onkeydown = e => {
    if (!["ArrowLeft","ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    setRatio(Number(grip.getAttribute("aria-valuenow")) + (e.key === "ArrowLeft" ? -2 : 2));
  };
  const drawer = matchMedia("(max-width: 1099px)");
  drawer.addEventListener("change", () => byId("mob-sidebar-backdrop").click());
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(() => {
      if (byId("trip-map").offsetWidth) window.TravelMap?.invalidate?.();
    });
    observer.observe(byId("trip-map"));
  }
})();
