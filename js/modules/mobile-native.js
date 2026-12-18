/**
 * 移动端 / Android 原生能力桥接（Capacitor 7）
 * - 状态栏深浅色自动适配
 * - 启动画面平滑隐藏
 * - 安卓硬件返回键 / 返回手势分层拦截
 * - 原生触觉反馈
 * - 安卓端文件写入缓存并调起系统分享 / 保存面板
 */
(function (global) {
  "use strict";

  let backLastAttempt = 0;

  function getCap() {
    return global.Capacitor || null;
  }

  function isNative() {
    const cap = getCap();
    if (!cap) return false;
    try {
      if (typeof cap.isNativePlatform === "function") return !!cap.isNativePlatform();
      if (typeof cap.getPlatform === "function") return cap.getPlatform() !== "web";
    } catch (_) {}
    return false;
  }

  function getPlugin(name) {
    const cap = getCap();
    return (cap && cap.Plugins && cap.Plugins[name]) || null;
  }

  function syncStatusBar() {
    if (!isNative()) return;
    const StatusBar = getPlugin("StatusBar");
    if (!StatusBar) return;
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    try {
      StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
      StatusBar.setStyle({ style: isDark ? "DARK" : "LIGHT" }).catch(() => {});
      StatusBar.setBackgroundColor({ color: isDark ? "#0B1120" : "#EEF4FF" }).catch(() => {});
    } catch (_) {}
  }

  function hideSplash() {
    if (!isNative()) return;
    const SplashScreen = getPlugin("SplashScreen");
    if (!SplashScreen || typeof SplashScreen.hide !== "function") return;
    setTimeout(() => {
      try {
        SplashScreen.hide({ fadeOutDuration: 220 }).catch(() => {});
      } catch (_) {}
    }, 180);
  }

  function hapticLight() {
    const Haptics = isNative() ? getPlugin("Haptics") : null;
    if (Haptics && typeof Haptics.impact === "function") {
      Haptics.impact({ style: "LIGHT" }).catch(() => {});
      return;
    }
    try {
      if (navigator.vibrate) navigator.vibrate(8);
    } catch (_) {}
  }

  function hapticOk() {
    const Haptics = isNative() ? getPlugin("Haptics") : null;
    if (Haptics && typeof Haptics.notification === "function") {
      Haptics.notification({ type: "SUCCESS" }).catch(() => {});
      return;
    }
    try {
      if (navigator.vibrate) navigator.vibrate([12, 30, 12]);
    } catch (_) {}
  }

  function closeTopModalIfOpen() {
    const masks = Array.from(document.querySelectorAll(".modal-mask:not(.hidden)"));
    if (!masks.length) return false;
    const topMask = masks[masks.length - 1];
    const closeBtn = topMask.querySelector(
      "[data-close], .modal-close, #guide-import-cancel, #export-preview-close, #wizard-close, #help-close, #intel-close"
    );
    if (closeBtn && typeof closeBtn.click === "function") {
      closeBtn.click();
    } else {
      topMask.classList.add("hidden");
    }
    return true;
  }

  function bindBackButton(options) {
    if (!isNative()) return;
    const AppPlugin = getPlugin("App");
    if (!AppPlugin || typeof AppPlugin.addListener !== "function") return;
    const toastFn = (options && options.toast) || (() => {});

    AppPlugin.addListener("backButton", () => {
      // 1. 优先关闭最上层弹窗 / 预览 / 攻略库
      if (closeTopModalIfOpen()) {
        backLastAttempt = 0;
        return;
      }

      // 2. 若移动端侧栏抽屉已打开，先关闭侧栏
      const appEl = document.querySelector(".app");
      if (appEl && appEl.classList.contains("mob-sidebar-open")) {
        backLastAttempt = 0;
        appEl.classList.remove("mob-sidebar-open");
        const bd = document.getElementById("mob-sidebar-backdrop");
        if (bd) bd.classList.add("hidden");
        return;
      }

      // 3. 若当前在地图视图，退回到日程视图
      if (document.body.classList.contains("mob-view-map")) {
        backLastAttempt = 0;
        const daysTab = document.querySelector('#mobile-bottom-tabs .m-tab[data-mob-tab="days"]');
        if (daysTab) daysTab.click();
        return;
      }

      // 4. 若在行程内非概览页，先退回概览页
      const activeBottom = document.querySelector("#mobile-bottom-tabs .m-tab.active");
      const hasTrip = document.body.classList.contains("has-active-trip");
      if (hasTrip && activeBottom && activeBottom.getAttribute("data-mob-tab") !== "overview") {
        backLastAttempt = 0;
        const ovTab = document.querySelector('#mobile-bottom-tabs .m-tab[data-mob-tab="overview"]');
        if (ovTab) ovTab.click();
        return;
      }

      // 5. 根页面双击返回退出应用
      const now = Date.now();
      if (now - backLastAttempt < 2000) {
        if (typeof AppPlugin.exitApp === "function") AppPlugin.exitApp();
      } else {
        backLastAttempt = now;
        toastFn("再按一次返回退出应用");
      }
    });
  }

  function browserDownloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  async function exportTextFile(filename, text, mime) {
    const Filesystem = isNative() ? getPlugin("Filesystem") : null;
    const Share = isNative() ? getPlugin("Share") : null;
    if (Filesystem && Share) {
      const safeName = String(filename || "export.txt").replace(/[\\/:*?"<>|]/g, "_");
      const res = await Filesystem.writeFile({
        path: safeName,
        data: String(text || ""),
        directory: "CACHE",
        encoding: "utf8",
        recursive: true,
      });
      const uri = (res && res.uri) || "";
      await Share.share({
        title: safeName,
        text: "旅途 Fluid Travel 导出文件",
        url: uri,
        dialogTitle: "分享或保存导出文件",
      });
      return true;
    }
    browserDownloadText(filename, text, mime);
    return true;
  }

  function init(options) {
    document.body.classList.toggle("is-native-mobile", isNative());
    syncStatusBar();
    hideSplash();
    bindBackButton(options);

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === "data-theme") {
          syncStatusBar();
          break;
        }
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }

  global.TravelMobileNative = {
    isNative,
    init,
    syncStatusBar,
    hapticLight,
    hapticOk,
    exportTextFile,
  };
})(window);
