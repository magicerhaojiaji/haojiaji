/* FONT_BUMP_V1 2026-12-14 看板字号抬一档 */
'use strict';
/* 年度账本板块：可挂载到任意容器（独立页面 / 现有 App 的第三个分段共用同一份）
   只负责显示服务端算好的结果，不做任何金额计算（方案 1.2 计算下沉） */
(function () {
  /* [CSP 2026-12-21] 原内联 CSS 已迁至 /ledger-core.css；index.html、ledger.html 以 <link> 静态加载。 */

  let styleInjected = false;
  function ensureStyle() {
    /* [CSP 2026-12-21] 原动态 <style> 已迁至 /ledger-core.css，由页面 <link> 静态加载；保留函数名兼容调用。 */
    styleInjected = true;
  }
  const money = (n) => (n == null ? '—' : '¥' + Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* 全站统一的“减少动态效果”判断：Toast、抽屉、全屏详情、看板切换都走这里 */
  function motionReduced() {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
      var root = document.documentElement, body = document.body;
      var nodes = [root, body];
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n) continue;
        if (n.getAttribute && (n.getAttribute('data-pm-fx') === 'reduced' || n.getAttribute('data-pm-reduced') === '1' || n.getAttribute('data-pm-reduced') === 'true')) return true;
        if (n.classList && (n.classList.contains('fx-reduced') || n.classList.contains('ai-mu-reduced') || n.classList.contains('mc-reduced'))) return true;
      }
    } catch (_) {}
    return false;
  }

  /* 阶段3（方案 6.2）：粗指针判断 —— 手指 / 触屏笔才需要的"放大命中区"走这里。
     桌面鼠标端不改变任何命中行为，避免影响既有点击链路。 */
  function coarsePointer() {
    try {
      if (window.matchMedia && (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches)) return true;
      return (navigator.maxTouchPoints || 0) > 0;
    } catch (e) { return false; }
  }

  /* 这一次点击到底是手指点的还是鼠标点的：优先看最近 2s 内真实 pointerdown 的 pointerType，
     没有指针记录（脚本合成 click 等）时退回设备能力判断。 */
  /* 最近一次真实 pointerdown 的类型（mouse / touch / pen）与时间，挂在模块作用域：
     pointerdown 记录器在更深的闭包里，只能写、不能声明在这里。 */
  let lastPointerType = '';
  let lastPointerAt = 0;
  function touchLikeTap() {
    if (lastPointerAt && Date.now() - lastPointerAt < 2000 && lastPointerType) return lastPointerType === 'touch';
    return coarsePointer();
  }

  function dashToast(text, opts) {
    if (!text) return;
    const o = opts || {};
    const reduce = motionReduced();
    let stack = document.querySelector('.lg-toast-stack');
    if (!stack) {
      stack = el('div', 'lg-toast-stack');
      stack.setAttribute('aria-live', 'polite');
      stack.setAttribute('aria-atomic', 'false');
      document.body.appendChild(stack);
    }
    const item = el('div', 'lg-toast' + (o.kind === 'warn' ? ' warn' : o.kind === 'error' ? ' err' : ''));
    item.setAttribute('role', 'status');
    const ico = el('span', 'ico', o.kind === 'warn' ? '!' : o.kind === 'error' ? '!' : '✓');
    ico.setAttribute('aria-hidden', 'true');
    const msg = el('span', 'msg', text);
    item.appendChild(ico); item.appendChild(msg);
    let timer = 0, closing = false;
    const close = (run) => {
      clearTimeout(timer);
      if (!item.isConnected) return;
      if (closing) return;
      closing = true;
      item.style.pointerEvents = 'none';
      const ub = item.querySelector('.undo');
      if (ub) ub.disabled = true;
      item.classList.add('out');
      const done = () => { if (item.parentElement) item.remove(); if (run) run(); };
      if (reduce) done(); else setTimeout(done, 140);
    };
    if (o.undo) {
      const b = el('button', 'undo', '撤销');
      b.type = 'button';
      b.onclick = () => { if (closing || b.disabled) return; close(); if (o.undo) o.undo(); };
      item.appendChild(b);
    }
    /* 最多同时 3 条：新的从下面进，旧的先走 */
    const alive = [...stack.children].filter((x) => !x.classList.contains('out'));
    if (alive.length >= 3) alive[0].remove();
    stack.appendChild(item);
    timer = setTimeout(() => close(), o.duration || 2400);
    item.addEventListener('pointerenter', () => clearTimeout(timer));
    item.addEventListener('pointerleave', () => { timer = setTimeout(() => close(), 1200); });
  }

  async function api(path, opts) {
    const src = opts || {};
    const init = Object.assign({ credentials: 'same-origin' }, src);
    init.headers = Object.assign({ Accept: 'application/json' }, src.headers || {});
    /* abort：预加载被取消时把 signal 一路带到 fetch，网络层直接断掉（Network.loadingFailed canceled:true） */
    if (src.signal) init.signal = src.signal;
    else {
      /* 挂载后的这一轮：点「取消」也要能断掉它自己的请求（预加载的 signal 只覆盖预加载那批） */
      const sig = mountSignal();
      if (sig) init.signal = sig;
    }
    const r = await fetch(path, init);
    let body = null;
    try { body = await r.json(); } catch (e) { body = null; }
    /* 会话级协议门禁：成员没同意当前版本的两份协议时，/api/* 与 /uploads/* 一律 403。
       这不是普通读取失败——整页换成一张遮罩，用户只需要回首页重新勾选同意。 */
    if (r.status === 403 && body && body.code === 'LEGAL_CONSENT_REQUIRED') {
      showLegalGateOverlay();
      return { status: r.status, body, legalRequired: true };
    }
    return { status: r.status, body };
  }

  function filenameFromDisposition(header) {
    const raw = typeof header === 'string' ? header : '';
    const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(raw);
    if (star && star[1]) {
      try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch (_) {}
    }
    const plain = /filename\s*=\s*"([^"]+)"/i.exec(raw);
    return plain && plain[1] ? plain[1] : '';
  }

  /** 下载服务端生成的 .docx；错体按 JSON 解析，成功才触发浏览器保存，不把二进制塞进 JSON api()。 */
  async function downloadReportDocx(path, fallbackName) {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) {
      let body = null;
      try { body = await res.json(); } catch (_) {}
      if (body && body.code === 'LEGAL_CONSENT_REQUIRED') {
        showLegalGateOverlay();
        throw new Error('请先重新同意协议');
      }
      throw new Error((body && (body.message || body.error)) || ('下载失败（HTTP ' + res.status + '）'));
    }
    const blob = await res.blob();
    if (!blob || !blob.size) throw new Error('下载的 Word 文档为空');
    const name = filenameFromDisposition(res.headers.get('Content-Disposition')) || fallbackName || '财务报告.docx';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a);
    try { a.click(); } finally { a.remove(); }
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 30000);
    return name;
  }

  /* 协议门禁遮罩：只插一次（多张卡同时取数也只有一个），挡住后续所有点击 */
  function showLegalGateOverlay() {
    if (document.querySelector('.lg-legal-gate')) return;
    const gate = el('div', 'lg-legal-gate');
    gate.setAttribute('role', 'alertdialog');
    gate.setAttribute('aria-modal', 'true');
    gate.setAttribute('aria-labelledby', 'lgLegalGateTitle');
    const card = el('div', 'lg-legal-card');
    card.appendChild(el('div', 'lg-legal-ico', '!'));
    const title = el('h3', null, '需要重新同意协议');
    title.id = 'lgLegalGateTitle';
    card.appendChild(title);
    card.appendChild(el('p', null, '协议已更新或你的授权已撤回，请回到首页重新阅读并勾选同意。'));
    const act = el('a', 'lg-legal-act', '回首页重新同意');
    act.href = '/';
    card.appendChild(act);
    gate.appendChild(card);
    document.body.appendChild(gate);
    /* 遮罩后面的内容不再可交互：键盘焦点锁在唯一出口上 */
    gate.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      try { act.focus({ preventScroll: true }); } catch (err) { try { act.focus(); } catch (err2) {} }
    });
    try { act.focus({ preventScroll: true }); } catch (err) { try { act.focus(); } catch (err2) {} }
  }

  /* ═══════════════════════════════════════════════════════════════════════
     数据与视图预加载（需求 3.4）
       · 用户表现出切换意图（指针悬停在栏目入口 / 按下 / 手指开始滑 / 点击）
         的瞬间就开始取数并准备视图；
       · 同一份数据只取一次：共享 in-flight Promise，60s 内重复调用直接命中缓存；
       · 取消与上限：最多 3 个在途请求、同一栏目最多 1 个在途、
         3s 没回来判失败（mount 自己重发）、abortPreload() 真断网络；
       · 预加载只取数、不画图表（图表仍由 IntersectionObserver 进视口再画）；
       · 本段是纯函数区：不碰 mount() 里的 state / DOM 引用，mount 只通过
         acquireData() / noteSkeleton() / markSettle() / takePrefetch() 这几个门进出。
     统计落在 window.__flPrefetch = {hits, misses, aborted, ms}，外加 diag 诊断字段。
     ═══════════════════════════════════════════════════════════════════════ */
  const PREF = {
    FRESH_MS: 60000,        // 数据新鲜期：60s 内重复预加载不再发请求
    BUDGET_MS: 3000,        // 预加载预算：3s 还没回来就判失败，mount 自己重发
    MAX_CONCURRENT: 4,      // 同时在途的请求上限（多出来的排队，不丢弃）
    MAX_ENTRIES: 6,         // 最多缓存 6 个年份（资源上限：不会无限堆积）
    MARK_MAX_WAIT: 3000,    // 旧标记兜底（保留兼容）
  };

  function prefStats() {
    let s = window.__flPrefetch;
    if (!s || typeof s !== 'object') {
      s = { hits: 0, misses: 0, aborted: 0, ms: 0 };
      window.__flPrefetch = s;
    }
    ['hits', 'misses', 'aborted', 'ms'].forEach((k) => { if (!Number.isFinite(s[k])) s[k] = 0; });
    if (!s.diag) {
      Object.defineProperty(s, 'diag', {
        value: { builds: 0, timeouts: 0, inflight: 0, queued: 0, peak: 0, lastReason: '', lastUrl: '', mounted: 0, settled: 0 },
        writable: true, enumerable: false, configurable: true,
      });
    }
    return s;
  }

  const nowMs = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
  const prefYearNow = () => new Date(Date.now() + 8 * 3600e3).getUTCFullYear();

  function abortError(why) {
    try { return new DOMException(why || 'aborted', 'AbortError'); } catch (_) {
      const e = new Error(why || 'aborted'); e.name = 'AbortError'; return e;
    }
  }
  const isAbort = (e) => !!(e && (e.name === 'AbortError' || e.name === 'TimeoutError'));

  /* ===== V3 数据槽（按年）=====
     每年一个槽，存两样东西，生命周期彼此独立：
       · board 链（dashboards → dashboard）：首屏唯一要等的东西；data/at/promise 只管它。
       · overview：与 board 链并行发出，结果放 ov/ovAt/ovPromise，绝不参与首屏就绪门。
     slot.data 形状：{ ok:true, year, id, body(看板响应体), boardList(列表响应体), empty? }。
     slot.promise 只代表在途的 board 链（预取预算 3s，超时 abort 后 mount 自取）。 */
  const slots = new Map();
  let cur = null;
  let mountedFlag = false;       // 主 App 内一旦挂载（或独立页自动挂载）就不再预取
  let lastKnownYear = 0;         // 用户当前选择年份（不依赖 window.App）

  const slotOf = (year) => { const s = slots.get(Number(year)); return s ? s : null; };
  function slotFor(year) {
    const y = Number(year) > 0 ? Number(year) : prefYearNow();
    let s = slots.get(y);
    if (!s) {
      s = { year: y, at: 0, data: null, promise: null, ctl: null, seq: 0, error: null,
        ov: null, ovAt: 0, ovPromise: null, ovCtl: null };
      slots.set(y, s);
    }
    return s;
  }
  function evictOldSlots() {
    if (slots.size <= PREF.MAX_ENTRIES) return;
    const keys = [...slots.keys()].sort((a, b) => {
      const sa = slots.get(a), sb = slots.get(b);
      return Math.max(sa.at || 0, sa.ovAt || 0) - Math.max(sb.at || 0, sb.ovAt || 0);
    });
    while (slots.size > PREF.MAX_ENTRIES && keys.length) {
      const k = keys.shift();
      const s = slots.get(k);
      if (s && (s.promise || s.ovPromise)) continue;   // 在途的不逐出
      slots.delete(k);
    }
  }
  function freshSlot(years) {
    const list = (Array.isArray(years) ? years : [years]).map(Number).filter((y) => y > 0);
    let best = null;
    for (const y of list) {
      const s = slotOf(y);
      if (!s) continue;
      if (s.promise) return s;                        // 在途：共享同一个 Promise
      if (s.data && s.at && (nowMs() - s.at) < PREF.FRESH_MS) {
        if (!best || y > best.year) best = s;         // 已到手且新鲜：直接命中
      }
    }
    return best;
  }

  /* ---------- 请求与响应归一 ----------
     看板链只依赖 dashboards 列表 → dashboard 本体；overview 单独一条，不挡首屏。
     dashboard 带 year 参数（当前后端忽略，未来支持按年口径时自动生效）。 */
  const okRes = (r) => !!(r && r.status === 200);
  function readDashboards(lr) {
    const body = okRes(lr) && lr.body ? lr.body : null;
    const listBody = body && Array.isArray(body.dashboards) ? body : null;
    const first = listBody ? (listBody.dashboards.find((x) => String(x.name).indexOf('年度') >= 0) || listBody.dashboards[0]) : null;
    return { list: listBody, body: listBody, id: first ? first.id : null };
  }
  function dashboardUrl(id, year) {
    return '/api/ledger/dashboard?id=' + encodeURIComponent(id) + (Number(year) > 0 ? '&year=' + encodeURIComponent(Number(year)) : '');
  }
  function boardDataOf(r) {
    if (!r || !r.ok) return null;
    return { ok: true, year: r.year, id: r.id || null, body: r.body || null, boardList: r.boardList || null, empty: !!r.empty };
  }
  function fetchBoardChain(year, signal) {
    const y = Number(year) > 0 ? Number(year) : prefYearNow();
    const get = (path) => api(path, signal ? { signal } : null);
    return get('/api/ledger/dashboards').catch(() => null).then((lr) => {
      if (!lr || lr.status !== 200 || !lr.body) {
        return { ok: false, stage: 'list', year: y, error: (lr && lr.body && lr.body.error) || '读取看板列表失败' };
      }
      const { list, body, id } = readDashboards(lr);
      if (!list) return { ok: false, stage: 'list', year: y, error: (lr.body && lr.body.error) || '看板列表读取失败' };
      if (!id) return { ok: true, year: y, id: null, body: null, boardList: body, empty: true };
      return get(dashboardUrl(id, y)).catch(() => null).then((res) => {
        if (!okRes(res) || !res.body) {
          return { ok: false, stage: 'dashboard', year: y, id, boardList: body,
            error: (res && res.body && res.body.error) || (res ? '看板读取失败' : '网络异常，看板读取失败') };
        }
        return { ok: true, year: y, id, body: res.body, boardList: body };
      });
    });
  }
  /* overview 独立取数：同年在途共享一个 Promise；成功才落槽，失败可被下一次请求重试 */
  function ensureOverview(year, signal, reason, force) {
    const y = Number(year) > 0 ? Number(year) : prefYearNow();
    const s = slotFor(y);
    if (!force && s.ov && s.ov.status === 200 && s.ovAt && (nowMs() - s.ovAt) < PREF.FRESH_MS) return Promise.resolve(s.ov);
    if (!force && s.ovPromise) return s.ovPromise;
    if (reason) prefStats().diag.lastReason = String(reason);
    const p = gate(() => api('/api/ledger/overview?year=' + y, signal ? { signal } : null)).catch(() => null).then((r) => {
      if (s.ovPromise === p) s.ovPromise = null;
      if (r && r.status === 200) { s.ov = r; s.ovAt = nowMs(); }
      return r;
    });
    s.ovPromise = p;
    return p;
  }

  /* ---------- 资源上限：一次只放 MAX_CONCURRENT 个请求出去，其余排队 ----------
     排队中的项被取消时直接出队，不占名额（请求根本没发出去）。 */
  const reqq = { inflight: 0, queue: [], peak: 0 };
  function gate(fn) {
    return new Promise((resolve) => {
      const run = () => {
        reqq.inflight += 1;
        if (reqq.inflight > reqq.peak) reqq.peak = reqq.inflight;
        const d = prefStats().diag;
        d.inflight = reqq.inflight; d.peak = reqq.peak;
        let p;
        try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
        p.then((v) => { release(); resolve(v); }, () => { release(); resolve(null); });
      };
      const release = () => {
        reqq.inflight -= 1;
        prefStats().diag.inflight = reqq.inflight;
        while (reqq.inflight < PREF.MAX_CONCURRENT && reqq.queue.length) {
          const next = reqq.queue.shift();
          prefStats().diag.queued = reqq.queue.length;
          next();
        }
      };
      if (reqq.inflight < PREF.MAX_CONCURRENT) { run(); return; }
      reqq.queue.push(run);
      prefStats().diag.queued = reqq.queue.length;
    });
  }

  /* 排进 rAF 的任务统一在这里编号：abort / 新一轮挂载时，旧编号的渲染任务一律作废 */
  let gen = 0;
  const pendingFrames = new Set();
  function scheduleFrame(fn) {
    const g = gen;
    const id = requestAnimationFrame(() => {
      pendingFrames.delete(id);
      if (g !== gen) return;      // 已取消：不再动 DOM
      fn();
    });
    pendingFrames.add(id);
    return id;
  }

  /* ---------- 预加载本体 ---------- */
  function startPreload(year, reason, budgetMs) {
    const st = prefStats();
    st.diag.lastReason = String(reason || '');
    const y = Number(year) > 0 ? Number(year) : prefYearNow();
    const s = slotFor(y);
    if (s.promise) return s;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    s.ctl = ctl; s.error = null;
    s.seq = (cur && cur.seq ? cur.seq : 0) + 1;
    if (cur) cur.seq = s.seq;
    evictOldSlots();
    const t0 = nowMs();
    let settled = false;
    let timer = 0;
    let resolveFn = null;
    s.promise = new Promise((res) => { resolveFn = res; });
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (timer) { clearTimeout(timer); timer = 0; }
      if (s.promise === p) s.promise = null;
      if (r && r.ok && r.data) {
        s.data = r.data; s.at = nowMs(); s.error = null;
        if (r.data.body) preBoard = r.data.body;
      } else {
        s.error = (r && (r.error || r.reason)) || '读取看板失败';
      }
      resolveFn(r || { ok: false });
    };
    const p = s.promise;
    if (budgetMs !== 0) {
      timer = setTimeout(() => {
        if (settled) return;
        st.diag.timeouts += 1;
        try { if (ctl) ctl.abort(abortError('preload-timeout')); } catch (_) {}
        done({ ok: false, reason: 'timeout', error: '加载超时' });
      }, budgetMs || PREF.BUDGET_MS);
    }
    gate(() => fetchBoardChain(y, ctl ? ctl.signal : null)).then((r) => {
      if (r && r.ok) done({ ok: true, data: boardDataOf(r) });
      else done({ ok: false, reason: 'error', error: (r && r.error) || '读取看板失败' });
    });
    /* overview 真实并行发出：只写进本年的概览槽，不参与首屏门、不计入预取 Promise */
    if (!s.ov || forceStaleOv(s)) ensureOverview(y, ctl ? ctl.signal : null, reason);
    /* 同时预热默认年度 scope 的 charts/pool（内存）；不参与首屏门。
       注意：不能复用预取链的 ctl.signal —— 预取有 3s 预算，超时会 ctl.abort('preload-timeout')，
       把已在内存缓存中共享给首屏 loadOverview 的 charts/pool Promise 一起取消，导致总览首进变成
       「图表读取失败」。总览缓存不参与预取门，自己独立完成；abortPreload()/destroy() 仍会清缓存。 */
    ovPrefetchYear(y, null);
    return s;
  }
  function forceStaleOv(s) { return !(s.ov && s.ovAt && (nowMs() - s.ovAt) < PREF.FRESH_MS); }

  /* ---------- 看板总览范围判定 + 纯内存缓存（只存内存；不写 localStorage/sessionStorage/IndexedDB/URL/日志） ----------
     · 看板种类：名称含「预支」= advance；含「本月」= month；含「年度」= year；否则 none。
     · 缓存 key：家族/代际 epoch + scope(kind:year[:month])；abortPreload / LedgerPage.reset / 实例 destroy 时整体清空并递增 epoch。
     · 只缓存成功的 { charts, pool } 响应（失败不缓存）；在途 Promise 共享，过期按 PREF.FRESH_MS（60s）重取。 */
  const OV_CACHE_MAX = 24;
  const ovCacheMap = new Map();
  let ovCacheEpoch = 0;
  const ovCacheCounter = { hits: 0, misses: 0, evictions: 0 };
  function ovKindOfName(name) {
    const n = String(name == null ? '' : name);
    if (n.indexOf('预支') >= 0) return 'advance';
    if (n.indexOf('本月') >= 0) return 'month';
    if (n.indexOf('年度') >= 0) return 'year';
    return 'none';
  }
  function ovMonthSH() { return new Date(Date.now() + 8 * 3600e3).getUTCMonth() + 1; }
  function ovKey(kind, y, m) { return 'e' + ovCacheEpoch + '|' + kind + ':' + Number(y) + (kind === 'month' ? ':' + Number(m) : ''); }
  function ovCachePeek(kind, y, m) {
    const hit = ovCacheMap.get(ovKey(kind, y, m));
    if (hit && hit.data && hit.at && (nowMs() - hit.at) < PREF.FRESH_MS) return hit.data;
    return null;
  }
  function ovCacheGet(kind, y, m, loader, force, onPart) {
    const key = ovKey(kind, y, m);
    const hit = ovCacheMap.get(key);
    if (!force && hit) {
      if (hit.data && hit.at && (nowMs() - hit.at) < PREF.FRESH_MS) { ovCacheCounter.hits += 1; return Promise.resolve(hit.data); }
      if (hit.promise) {
        ovCacheCounter.hits += 1;
        if (onPart) {
          hit.listeners.add(onPart);
          for (const [key, value] of hit.parts) onPart(key, value);
        }
        return hit.promise;
      }
    }
    ovCacheCounter.misses += 1;
    if (hit) ovCacheMap.delete(key);
    const rec = { key: key, data: null, at: 0, promise: null, parts: new Map(), listeners: new Set(onPart ? [onPart] : []) };
    const publish = (part, value) => {
      rec.parts.set(part, value);
      for (const receive of rec.listeners) receive(part, value);
    };
    const p = Promise.resolve().then(() => loader(publish)).then((data) => {
      if (data == null) { const e = new Error('图表读取失败'); e.code = 'OV_EMPTY'; throw e; }
      if (rec.promise === p) {
        rec.promise = null; rec.data = data; rec.at = nowMs();
        if (ovCacheMap.get(key) === rec) {
          ovCacheMap.set(key, rec);
          while (ovCacheMap.size > OV_CACHE_MAX) {
            const first = ovCacheMap.keys().next().value;
            ovCacheMap.delete(first); ovCacheCounter.evictions += 1;
          }
        }
      }
      return data;
    }, (err) => {
      if (rec.promise === p) { rec.promise = null; if (ovCacheMap.get(key) === rec) ovCacheMap.delete(key); }
      throw err;
    }).finally(() => rec.listeners.clear());
    rec.promise = p; ovCacheMap.set(key, rec);
    return p;
  }
  const ovNeverAbortCtl = (typeof AbortController === 'function') ? new AbortController() : null;
  function ovFetchData(kind, y, m, signal, publish) {
    /* 总览取数不复用可被预取超时/轮次切换中止的 signal：旧结果由 overviewSeq/epoch 丢弃，避免共享预取在途 Promise 被 abort 后把冷启动总览打成 error。 */
    const sig = signal || (ovNeverAbortCtl ? ovNeverAbortCtl.signal : null);
    const sigOpt = sig ? { signal: sig } : null;
    const q = 'year=' + encodeURIComponent(y) + (kind === 'month' ? '&month=' + encodeURIComponent(m) : '');
    const requestPart = (part, url) => gate(() => api(url, sigOpt)).catch(() => null).then((response) => {
      if (publish) publish(part, response);
      return response;
    });
    const chartsP = requestPart('charts', '/api/ledger/charts?' + q);
    const poolP = kind === 'year' ? requestPart('pool', '/api/ledger/pool?year=' + encodeURIComponent(y)) : Promise.resolve(null);
    return Promise.all([chartsP, poolP]).then((arr) => {
      const charts = arr[0], pool = arr[1];
      if (!charts || charts.status !== 200 || !charts.body) {
        const e = new Error((charts && charts.body && charts.body.error) || '图表读取失败');
        e.code = 'OV_CHARTS_FAILED'; throw e;
      }
      return { charts: charts, pool: (pool && pool.status === 200) ? pool : null };
    });
  }
  function ovPrefetchYear(y, signal) {
    const yy = Number(y) > 0 ? Number(y) : prefYearNow();
    try { ovCacheGet('year', yy, null, (publish) => ovFetchData('year', yy, null, signal, publish), false).catch(() => {}); } catch (_) {}
  }
  function ovCacheClear() { try { ovCacheMap.clear(); ovCacheEpoch += 1; } catch (_) {} }
  function ovCacheInfo() { return { epoch: ovCacheEpoch, size: ovCacheMap.size, max: OV_CACHE_MAX, hits: ovCacheCounter.hits, misses: ovCacheCounter.misses, evictions: ovCacheCounter.evictions }; }

  /* 预加载对外入口：opts { year, reason ∈ 'hover'|'pointerdown'|'swipe'|'click' } → Promise<{ok, data?, cached?}> */
  function preload(opts) {
    const o = opts || {};
    const st = prefStats();
    st.diag.lastReason = String(o.reason || '');
    const y = Number(o.year) > 0 ? Number(o.year) : (userYear() > 0 ? userYear() : prefYearNow());
    const s = slotFor(y);
    if (s.data && s.at && (nowMs() - s.at) < PREF.FRESH_MS) {
      st.hits += 1;
      ovPrefetchYear(y, null);
      return Promise.resolve({ ok: true, cached: true, data: s.data });
    }
    if (s.promise) {
      st.hits += 1;
      return s.promise;
    }
    st.diag.builds += 1;
    return startPreload(y, o.reason, PREF.BUDGET_MS).promise;
  }

  /* mount() 要的看板数据：命中缓存直接用；在途就共享（最多等 BUDGET_MS）；都没有就自己取 */
  const acquireWaiters = new Map();
  function acquireData(years, reason) {
    const list = (Array.isArray(years) ? years : [years]).map(Number).filter((y) => y > 0);
    const y0 = list[0] || prefYearNow();
    const st = prefStats();
    const s = slotFor(y0);
    if (s.data && s.at && (nowMs() - s.at) < PREF.FRESH_MS) {
      st.hits += 1;
      if (s.data.body) preBoard = s.data.body;
      return Promise.resolve(s.data);
    }
    if (s.promise) {
      st.hits += 1;
      const pending = s.promise;
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (done) return; done = true; clearTimeout(t); resolve(v); };
        const t = setTimeout(() => finish(selfLoad([y0], reason)), PREF.BUDGET_MS + 60);
        pending.then((r) => finish(r && r.ok && r.data ? r.data : selfLoad([y0], reason)),
          () => finish(selfLoad([y0], reason)));
      });
    }
    return selfLoad([y0], reason);
  }

  /* 自己取数：只发看板链（不挂 3s 预算）；同一栏目最多 1 个在途 */
  function selfLoad(list, reason) {
    const years = Array.isArray(list) ? list : [list];
    const y0 = Number(years[0]) > 0 ? Number(years[0]) : prefYearNow();
    const st = prefStats();
    st.diag.lastReason = String(reason || st.diag.lastReason || '');
    const w = acquireWaiters.get(y0);
    if (w) return w;
    st.misses += 1;
    const s = slotFor(y0);
    const p = gate(() => fetchBoardChain(y0, needRoundSignal())).catch(() => null).then((r) => {
      acquireWaiters.delete(y0);
      if (r && r.ok) {
        const data = boardDataOf(r);
        s.data = data; s.at = nowMs(); s.error = null;
        if (data.body) preBoard = data.body;
        return data;
      }
      s.error = (r && r.error) || '读取看板失败';
      return { ok: false, year: y0, error: s.error, stage: (r && r.stage) || 'list', boardList: (r && r.boardList) || null };
    });
    acquireWaiters.set(y0, p);
    return p;
  }

  /* mount() 只消费一次：把预加载挂到当前这一轮上（fetch 从这里拿 signal，abort 才断得掉） */
  function takePrefetch(year) {
    if (!cur) cur = { seq: 0, ctl: null, years: [], reason: 'mount' };
    const slot = slotOf(Number(year));
    if (slot && slot.data && slot.data.body) preBoard = slot.data.body;
    cur.years = [Number(year)].filter((y) => y > 0);
    cur.reason = 'mount';
    return cur;
  }
  /* 当前这一轮挂载后发出的请求，signal 取这一轮自己的 ctl（未挂载时取预加载那份） */
  function mountSignal() {
    if (cur && cur.ctl) return cur.ctl.signal;
    const s = cur && cur.years && cur.years.length ? slotOf(cur.years[0]) : null;
    return s && s.ctl ? s.ctl.signal : null;
  }
  /* 取一个「还能用」的 signal：已经 abort 的不要，并且让 mount 这一轮换新的控制器 */
  function needRoundSignal() {
    if (!cur) return null;
    const sig = mountSignal();
    if (sig && !sig.aborted) return sig;
    if (cur.years && cur.years.length) {
      cur.ctl = typeof AbortController === 'function' ? new AbortController() : null;
      return cur.ctl ? cur.ctl.signal : null;
    }
    return null;
  }

  /* 取消：断在途网络 + 把这一轮排进 rAF 的渲染任务作废；之后 mount() 可以正常自己加载 */
  function abortPreload() {
    const st = prefStats();
    let any = false;
    if (cur && cur.ctl && !cur.ctl.signal.aborted) { try { cur.ctl.abort(abortError('preload-aborted')); any = true; } catch (_) {} }
    for (const [, s] of slots) {
      if (s.ctl && !s.ctl.signal.aborted) { try { s.ctl.abort(abortError('preload-aborted')); any = true; } catch (_) {} }
      s.ctl = null; s.ovCtl = null;
      s.promise = null; s.ovPromise = null;
    }
    /* 排队的请求还没发出去：直接出队，不算一次网络失败 */
    if (reqq.queue.length) { reqq.queue.length = 0; prefStats().diag.queued = 0; any = true; }
    gen += 1;
    for (const id of pendingFrames) { try { cancelAnimationFrame(id); } catch (_) {} }
    pendingFrames.clear();
    acquireWaiters.clear();
    if (cur) { cur.ctl = null; cur.years = []; }
    ovCacheClear();
    if (any) st.aborted += 1;
    return any;
  }

  /* 预加载是否「已经可以在原地落脚」：有新鲜数据，或有正在路上的一轮（有挂载的实例一起等） */
  function prefetchReady() {
    if (!cur) return false;
    if (cur.ctl) return true;
    if (cur.years && cur.years.length) {
      const s = slotOf(cur.years[0]);
      if (s && s.promise) return true;
    }
    return !!freshSlot(cur.years && cur.years.length ? cur.years : prefYearNow());
  }

  /* ---------- 内容就绪标记（与转场衔接） ----------
     转场里 flInnerMark() 查的是 inner.querySelector('.fl-settle')，inner 是 #viewLedger 里的
     包装层，所以标记必须挂在「内容真正画好」的那个节点上。这里一次挂足：
       #ledgerRoot 本身、它的第一个子元素、以及所有 lg / lg-hero 宿主容器。
     数据没到之前不挂；删掉即收回（期间一直等，最多 MARK_MAX_WAIT）。 */
  function collectSettleNodes() {
    const out = [];
    const push = (n) => { if (n && n.nodeType === 1 && out.indexOf(n) < 0) out.push(n); };
    const root = document.getElementById('ledgerRoot');
    if (!root) return out;
    push(root);
    push(root.firstElementChild);
    for (const n of [root, root.firstElementChild]) {
      if (!n) continue;
      if (n.classList && n.classList.contains('lg')) push(n);
      if (n.children) for (const c of [...n.children]) {
        if (c.classList && (c.classList.contains('lg') || c.classList.contains('lg-hero'))) push(c);
      }
    }
    return out;
  }
  /* 首段高度的「延迟重测」：刚画完第一帧时图表还没懒画、字体也可能没落定，第一段只有 1422px，
     稳定后是 1618px（差 12%）。只量第一帧就把 1422 当尺写进 localStorage，下一次冷启动骨架必然矮一截。
     所以除了当帧的 rAF 之外，再在 350 / 900 / 1800ms 各重测一次；measureFirstScreen 只往上取 max，
     并且每次都重新校准 firstRows + 落盘 —— 存进去的永远是「目前见过的最稳定值」。 */
  let measureTimers = [];
  /* 看板骨架最短稳定窗口内暂缓挂 .fl-settle（由挂载实例的 paintBoard 落定后清掉） */
  let markSettleHold = false;
  function measureFirstScreenStable() {
    for (const t of measureTimers) { try { clearTimeout(t); } catch (_) {} }
    measureTimers = [350, 900, 1800].map((ms) => setTimeout(() => {
      try { measureFirstScreen(); } catch (_) {}
    }, ms));
  }
  function markSettle() {
    /* 骨架仍在最短稳定展示窗口内（真实内容还没换上）时不提前宣告就绪：
       等 paintBoard 落定后再补挂 .fl-settle。 */
    if (markSettleHold) return 0;
    const nodes = collectSettleNodes();
    for (const n of nodes) n.classList.add('fl-settle');
    /* 量第一屏真实卡片的高度，留给下一轮骨架当尺子（骨架→内容的高度差要压到 <3%） */
    scheduleFrame(measureFirstScreen);
    measureFirstScreenStable();
    return nodes.length;
  }
  function unmarkSettle() {
    for (const n of collectSettleNodes()) n.classList.remove('fl-settle');
  }
  function settlePending() {
    const root = document.getElementById('ledgerRoot');
    return !!(root && root.querySelector('.fl-settle'));
  }

  /* ---------- 第一屏：首屏骨架的等高尺 ----------
     首屏 = 顶部年度卡 + 看板工具条 + 第一段卡片。全页高度（60 张卡铺 8000+px）不可能靠骨架撑住，
     也没必要撑：用户看到的就是第一屏。所以骨架只需要把第一屏撑到和真实内容一样高，
     数据到达后第一段卡片就地填充，第一屏的高度与位置都不动。 */
  let firstScreenH = 0;          // 上一次画出来的第一屏真实高度（= 真实内容的高度，最准的尺）
  let firstScreenSkelH = 0;      // 上一副首屏骨架的测量高度（拿不到真实高度时按它校准）
  /* 上一轮「真实第一个 .lg-sec」的高度：骨架只需要撑住首屏那一段，
     这个数比整页 / 整屏都准，而且是跨页面存下来的，冷启动第一次切看板就有尺。 */
  let firstSecH = 0;
  function readFirstSectionH() {
    if (firstSecH > 0) return firstSecH;
    try {
      const raw = window.localStorage && window.localStorage.getItem('lgCardSizes');
      const rec = raw ? JSON.parse(raw) : null;
      const v = rec ? Number(rec.firstSection) : 0;
      if (v > 120) firstSecH = Math.round(v);
    } catch (_) {}
    return firstSecH;
  }
  function firstScreenBox(root) {
    const host = (root && root.firstElementChild) || root;
    if (!host || !host.querySelector) return null;
    const box = host.querySelector('.lg-bsk') || host.querySelector('.lg-board');
    return box || null;
  }
  function measureFirstScreen() {
    const root = document.getElementById('ledgerRoot');
    /* 真实第一个区块的高度：每次画出真实卡片就记一次（骨架阶段没有 .lg-sec，量不到就跳过） */
    /* 只认「第一段」：骨架撑的正是第一段的首屏。取全场最高段会量到后面更长的图表段（实测 1744
       vs 首段 1618），校准就会过头。 */
    const sec0 = root && root.querySelector ? root.querySelector('.lg-board > .lg-sec') : null;
    if (sec0 && sec0.getBoundingClientRect) {
      const hr = sec0.getBoundingClientRect().height;
      if (hr >= 120) {
        /* 只往上记：卡片懒画 / 字体加载会让段高先小后大，记最大值才不会被过早的一次量测带偏
           （实测过早量到 1422，稳定后是 1618，差 12%）。 */
        firstSecH = Math.max(firstSecH, Math.round(hr));
        /* 顺手把「首段的行结构」也记下来：冷启动没有看板本体时，骨架照着它排。
           优先按看板模型的行号拆（权威），拿不到模型才退回 DOM 几何。 */
        let dr = planFromModelRows(preLastBody);
        if (!dr) dr = planFromDomRows();
        if (dr && dr.plan.length) {
          /* 用真实量到的段高把模型行按比例校准：模型行高是估值，段高是硬事实。
             校准后各行之和不大于真实段高，骨架就不会把下面的内容往下推。 */
          const sum = dr.plan.reduce((a, p) => a + p.rowH + 12, 0) + 34;
          const k = (firstSecH > 120 && sum > 120) ? firstSecH / sum : 1;
          savedRows = dr.plan.map((p) => ({ n: p.n, rowH: Math.max(40, Math.round(p.rowH * k)) }));
        }
        writeSizeMem();
      }
    }
    /* 骨架高度只认 .lg-bsk（骨架自己的测量值），真实高度只认 .lg-board 且此时确实有真实卡片。
       以前这里 firstScreenBox() 在没有骨架时回落到 .lg-board，于是「骨架期间量 .lg-board」
       会把被撑高的整块当成「真实首屏高度」写进 localStorage，下一次冷启动拿它当尺 → 越滚越大。
       现在两者分开量，并且真实高度必须配着真实卡片才记。 */
    const bsk = root && root.querySelector ? root.querySelector('.lg-bsk') : null;
    if (bsk && bsk.getBoundingClientRect) {
      const rb = bsk.getBoundingClientRect();
      if (rb.height >= 40) firstScreenSkelH = Math.round(rb.height);
      writeSizeMem();
      return;
    }
    const board = root && root.querySelector ? root.querySelector('.lg-board') : null;
    if (!board || !board.getBoundingClientRect) return;
    const hasReal = !!board.querySelector('.lg-b');
    if (!hasReal) return;                       // 空态 / 错态 / 还在等数据：不是「真实首屏」
    const r = board.getBoundingClientRect();
    if (!r.height || r.height < 40) return;
    firstScreenH = Math.round(r.height);
    writeSizeMem();
  }

  /* ---------- 骨架尺寸估算（需求 3.4 第 3 条：不得二次跳动） ----------
     数据没到时画的骨架，高度按「这一屏真实卡片会占多高」推：
       · 已经绘过的卡片（上一份看板 / 上一次挂载）直接量真实高度，按「每段几块+多少行」记账；
       · 量不到就按同一套公式从看板模型算（区块类型的固定行高 ÷ 12 栏网格的跨度）；
       · 都没有就给一份保守默认。CSS 的 min-height 再兜一层，让填充发生在容器内部。 */
  const SIZEMEM = new Map();      // 内存里的量测账本
  const SKEL_W = 720;             // 常量取样宽度：换宽度时用卡片自身的宽高比折算
  const SKEL_GAP = 12;            // .lg-grid 的列间距 / 行间距
  const SKEL_CARD_KINDS = ['lg-bstat', 'lg-bchart', 'lg-bnote', 'lg-b'];

  function readSizeMem() {
    try {
      const raw = window.localStorage && window.localStorage.getItem('lgCardSizes');
      const rec = raw ? JSON.parse(raw) : null;
      if (rec && typeof rec === 'object') {
        for (const k of Object.keys(rec)) {
          if (k === 'firstScreen' || k === 'firstScreenSkel') continue;
          if (!SIZEMEM.has(k)) SIZEMEM.set(k, rec[k]);
        }
        /* 首屏高度跨页面留存：换页面回来、冷启动第一次切看板也有尺子 */
        const f = Number(rec.firstScreen);
        if (f > 80 && !firstScreenH) firstScreenH = Math.round(f);
        const g = Number(rec.firstScreenSkel);
        if (g > 80 && !firstScreenSkelH) firstScreenSkelH = Math.round(g);
        const s0 = Number(rec.firstSection);
        if (s0 > 120 && !firstSecH) firstSecH = Math.round(s0);
        /* 旧版本把「被骨架撑高的整块」当真实首屏存了进去（实测 6190px，真实 1618px）。
           真实首段高度是可信的基准：首屏高度不可能比「首段 ×3」还高，明显超出的旧账一律作废。 */
        if (firstSecH > 0) {
          const cap = firstSecH * 3;
          if (firstScreenH > cap) firstScreenH = 0;
          if (firstScreenSkelH > cap) firstScreenSkelH = 0;
        }
        /* 还没有 firstSection 这把基准时，另给一条与卡片量测账本无关的物理上限：
           首屏 = 年度卡 + 工具条 + 第一段，第一段再长也就十几张卡，3200px 已经是很宽裕的顶。
           超过它一定是旧版本把「骨架撑高后的整块」误存成了首屏（实测 6182 / 6095 都落在这里）。 */
        const CEIL = 3200;
        if (firstScreenH > CEIL) firstScreenH = 0;
        if (firstScreenSkelH > CEIL) firstScreenSkelH = 0;
      }
    } catch (_) {}
    return SIZEMEM;
  }
  function writeSizeMem() {
    try {
      if (!window.localStorage) return;
      const out = {};
      let n = 0;
      for (const [k, v] of SIZEMEM) {
        if (n >= 160) break;
        if (Date.now() - (v.t || 0) > 30 * 86400e3) continue;   // 半个月没用上的旧账不再占地方
        out[k] = v; n += 1;
      }
      /* 写的时候再挡一次：只落可信范围内的尺，坏值绝不进 localStorage（否则会自我放大） */
      if (firstScreenH && firstScreenH <= 3200) out.firstScreen = Math.round(firstScreenH);
      if (firstScreenSkelH && firstScreenSkelH <= 3200) out.firstScreenSkel = Math.round(firstScreenSkelH);
      if (firstSecH) out.firstSection = Math.round(firstSecH);
      if (savedRows && savedRows.length) out.firstRows = savedRows;
      window.localStorage.setItem('lgCardSizes', JSON.stringify(out));
    } catch (_) {}
  }
  function rememberCardSize(card) {
    if (!card || !card.getBoundingClientRect) return;
    const r = card.getBoundingClientRect();
    if (!r || r.height < 24 || r.width < 40) return;
    let kind = 'lg-b', type = '';
    if (card.classList.contains('lg-bstat')) { kind = 'lg-bstat'; type = 'statistics'; }
    else if (card.classList.contains('lg-bchart')) { kind = 'lg-bchart'; type = 'chart'; }
    else if (card.classList.contains('lg-bnote')) { kind = 'lg-bnote'; type = 'text'; }
    /* 按「种类 + 跨几列」记账：同一张卡既进内存账本也落 localStorage（换页面回来还有尺子） */
    const span = Math.max(1, Math.min(12, Number(card.style.gridColumn && card.style.gridColumn.indexOf('span') >= 0 ? card.style.gridColumn.split('span')[1] : 0) || 0))
      || Math.max(1, Math.min(12, Math.round((r.width + SKEL_GAP) / Math.max(1, ((card.parentElement && card.parentElement.getBoundingClientRect().width) || r.width) / 12)) || 12));
    const bucket = span >= 9 ? 12 : span >= 5 ? 6 : 3;
    const rec = { h: Math.round(r.height), w: Math.round(r.width), t: Date.now() };
    SIZEMEM.set(kind + ':' + bucket, rec);
    if (type) SIZEMEM.set('type:' + type, rec);
  }

  /* 没量过时按模板推：取看板模型里的区块跨度，用同类卡片量过的尺寸折算回当前宽度 */
  function planFromModel(body) {
    if (!body || !Array.isArray(body.sections)) return null;
    const root = document.getElementById('ledgerRoot');
    const host = root ? (root.firstElementChild || root) : document.body;
    const sect = host.querySelector ? host.querySelector('.lg-sec .lg-grid, .lg-grid') : null;
    const W = Math.max(240, Math.round((sect && sect.getBoundingClientRect().width) || 0) || SKEL_W);
    const colW = Math.max(40, Math.floor((W - 11 * SKEL_GAP) / 12));
    const widthOf = (span) => (span >= 12 ? W : Math.round(colW * span + SKEL_GAP * (span - 1)));
    const sizeOf = (span, kind, type, rows) => {
      const bucket = span >= 9 ? 12 : span >= 5 ? 6 : 3;
      const mem = SIZEMEM.get(kind + ':' + bucket) || SIZEMEM.get('type:' + type) || null;
      if (mem && mem.w > 0) {
        const h = mem.h * (widthOf(span) / mem.w);
        return Math.max(56, Math.round(h));
      }
      if (kind === 'lg-bnote') return 46;                                   // 文本块：一行标题（实测 44–46px）
      if (kind === 'lg-bstat') return span >= 5 ? 112 : 100;                // 指标卡：实测 112px
      return Math.max(140, Math.round((Number(rows) || 2) * 66));           // 图表卡：主行 ~278px（跨 2 行）
    };
    const out = [];
    for (const sec of body.sections) {
      const list = Array.isArray(sec.blocks) ? sec.blocks : [];
      const rows = new Map();
      let head = 0;
      let y0 = null;
      for (const b of list) {
        if (!b || b.hidden) continue;
        const p = b.pos || b.position || b.base_pos || {};
        const span = Math.max(1, Math.min(12, Number(p.w) || 3));
        /* 模型里的 y 是行号（同一行的块 y 相同）。第 0 行是区块标题那一行：
           看板把标题渲染成 h4（这里不数），所以整段往下挪一行，后面按行号排序时才连得上 */
        const rawY = Number.isFinite(Number(p.y)) ? Number(p.y) : (Number(p.row) || 0);
        const type = String(b.type || '');
        let kind = 'lg-bchart', key = 'chart';
        if (type === 'statistics') { kind = 'lg-bstat'; key = 'stat'; }
        else if (type === 'text') { kind = 'lg-bnote'; key = 'note'; }
        const h = sizeOf(span, kind, type, p.h);
        if (key === 'note') head += h + 10;
        else rows.set(kind + ':' + rawY + ':' + span, { h, span, row: rawY });
      }
      /* 同一行里并排的块取最高，按行号顺序往下累加（行间距 = .lg-grid 的 gap） */
      const byRow = new Map();
      for (const it of rows.values()) {
        const cur2 = byRow.get(it.row) || 0;
        byRow.set(it.row, Math.max(cur2, it.h));
      }
      y0 = byRow.size ? Math.min(...byRow.keys()) : 0;
      let total = 34 + head;                                // 段落标题 h4 + 段落内边距
      for (const y of [...byRow.keys()].sort((a, b) => a - b)) total += byRow.get(y) + 12;
      out.push({ n: Math.max(1, Math.min(4, list.length)), h: Math.max(140, Math.round(total)) });
    }
    return out.length ? out : null;
  }

  /* 量当前已经画出来的真实卡片：给骨架提供最准的一把尺 */
  function measurePlanFromDom() {
    const root = document.getElementById('ledgerRoot');
    if (!root) return null;
    const secs = [...root.querySelectorAll('.lg-sec')];
    if (!secs.length) return null;
    const out = [];
    for (const sec of secs) {
      const cards = [...sec.querySelectorAll('.lg-grid > .lg-b')];
      if (!cards.length) continue;
      const rows = new Map();
      let total = 30 + (sec.querySelector('h4') ? Math.round(sec.querySelector('h4').getBoundingClientRect().height) + 8 : 0);
      for (const c of cards) {
        rememberCardSize(c);
        const r = c.getBoundingClientRect();
        const top = Math.round(r.top);
        rows.set(top, Math.max(rows.get(top) || 0, Math.round(r.height)));
      }
      for (const h of rows.values()) total += h + SKEL_GAP;
      out.push({ n: Math.max(1, Math.min(4, cards.length)), h: Math.max(140, total) });
    }
    return out.length ? out : null;
  }

  /* 给 mount 用：这一屏骨架应该多高。source 只做诊断，说明这把尺量的是谁。
     硬约束：骨架必须能被「真实内容撑在同样高、甚至更高的容器里」——否则填充时高度必然掉下来。
     所以首屏骨架一律按「>= 真实首屏」取高（宁可略高，填充发生在容器内部，底部不会把上方内容推下去）。 */
  function skeletonPlan(sourceBody) {
    readSizeMem();
    /* 量尺优先级：本次传进来的看板本体 → 预加载已经拿到的本体 → 上一次画过的本体。
       预加载（preload）在 done() 里就把看板本体写进 preBoard，所以只要预加载比挂载早到一步，
       这里就能拿到真实行结构，而不是退化成 expectedSectionHeights() 的老公式。 */
    const bodySrc = (sourceBody && Array.isArray(sourceBody.sections) && sourceBody.sections.length)
      ? sourceBody
      : ((preBoard && Array.isArray(preBoard.sections) && preBoard.sections.length)
        ? preBoard
        : ((preLastBody && Array.isArray(preLastBody.sections) && preLastBody.sections.length) ? preLastBody : null));
    /* 有真实首屏高度（上一轮量到的）就直接用它；否则按第一段的「行结构」推 */
    const first = firstScreenSections(bodySrc);
    window.__lgPlanDbg = { hasFirst: !!first, preBoardSecs: preBoard ? (preBoard.sections || []).length : -1,
      srcSecs: sourceBody ? (sourceBody.sections || []).length : -1, srcIsBoard: !!(sourceBody && sourceBody.sections),
      lastSecs: preLastBody ? (preLastBody.sections || []).length : -1,
      usedSrc: bodySrc === sourceBody ? 'arg' : (bodySrc === preBoard ? 'preBoard' : (bodySrc === preLastBody ? 'lastBody' : 'none')) };
    if (first) {
      return { plan: first.plan, h: first.h, source: 'first', firstScreen: true, multi: true };
    }
    /* 有看板模型但没有「首屏裁剪」版（例如段落结构特殊）：按模型行号整段拆行 */
    const modelRows = planFromModelRows(bodySrc);
    if (modelRows) {
      return { plan: modelRows.plan, h: modelRows.h, source: 'modelRows', firstScreen: true, multi: true };
    }
    /* 拿不到看板本体，但屏幕上有真实卡片（例如上一次已经画过、这次只是重挂）：直接按真实行结构排 */
    const domRows = planFromDomRows();
    if (domRows) {
      return { plan: domRows.plan, h: domRows.h, source: 'domRows', firstScreen: true, multi: true };
    }
    /* 冷启动：用上一轮存下来的真实行结构（同构骨架，比任何公式都准） */
    const rowsMem = readSavedRows();
    if (rowsMem) {
      let plan = rowsMem.map((p) => ({ n: p.n, rowH: p.rowH }));
      const sum = 34 + plan.reduce((a, p) => a + p.rowH + 12, 0);
      /* 有一次更真实的段高记录（firstSecH）且比行结构之和高：按比例把行拉高到段高。
         这样骨架的高度贴着「真实段高」这条硬事实，而不是贴着模型的估值。 */
      const floor = readFirstSectionH();
      if (floor > 120 && sum < floor * 0.98) {
        const k = floor / sum;
        plan = plan.map((p) => ({ n: p.n, rowH: Math.max(40, Math.round(p.rowH * k)) }));
      }
      const h = 34 + plan.reduce((a, p) => a + p.rowH + 12, 0);
      return { plan, h, source: 'rowsMem', firstScreen: true, multi: true };
    }
    /* 走到这里说明拿不到看板本体（预加载没赶上）：用「上一轮真实第一段高度」这把量测来的尺，
       它比任何模型推算都准，而且跨页面存在 localStorage 里，冷启动也拿得到。 */
    const realSec = readFirstSectionH();
    if (realSec > 120) {
      return { plan: [{ n: 4, h: Math.round(realSec) }], h: Math.round(realSec), source: 'memSec', firstScreen: true };
    }
    /* 真实首屏高度：上一轮量到的 > 按模型推算的 */
    let real = firstScreenH;
    let src = 'mem';
    if (!real) {
      const p0 = planFromModel(sourceBody || preLastBody);
      if (p0 && p0.length) {
        /* 直接用首段高度当尺：首屏就是第一段（含顶部年度卡的空间由宿主自然排布） */
        real = Math.round(p0[0].h);
        src = 'model';
      }
    }
    if (real) {
      const n = (plan0Len(sourceBody || preLastBody) || 4);
      return { plan: [{ n: Math.max(4, n), h: Math.round(real) + 8 }], source: src, firstScreen: true };
    }
    /* 没有精确的尺：用上一副骨架的实际测量高度校准；再没有就用卡片量测账本 */
    if (firstScreenSkelH > 80) {
      return { plan: [{ n: 4, h: firstScreenSkelH }], source: 'lastSkel', firstScreen: true };
    }
    const dom = measurePlanFromDom();
    if (dom && dom.length) {
      /* 只取第一段，高度按首段真实卡片行累加，再抬一点余量 */
      const first = dom[0];
      return { plan: [{ n: Math.max(4, first.n), h: Math.round(first.h * 1.12) }], source: 'dom', firstScreen: true };
    }
    /* 全新冷启动（新设备 / 清缓存 / 隐私模式）：localStorage 里没有任何量尺，模型、预加载与真实 DOM 也都还不在。
       这里不能再退回「一块 640px 的保守占位」：多行分支不生效时它只画出 586px，而真实首段是 1618px（首屏差 147%）。
       用产品默认「年度总账」首段的典型行结构（9 行 / 17 个块：1 条口径说明 + 一行 4 张指标卡 + 一行 3 张指标卡 +
       两条全宽趋势图 + 两行各 2 张半宽图 + 一行 bar/ranking + 1 张半宽图）撑住首屏。行高是 1440×900 下真实卡片
       稳定后的量测值（与暖尺 firstRows 同构），所以填充时第一屏高度基本不动。只要拿到模型、DOM 或历史量尺，
       前面的优先级都先于它；首屏画过一次后它也会立刻被真实 firstRows 取代。 */
    const coldPlan = COLD_FIRST_ROWS.map((p) => ({ n: p.n, rowH: p.rowH }));
    const coldH = 34 + coldPlan.reduce((a, p) => a + p.rowH + 12, 0);
    return { plan: coldPlan, h: coldH, source: 'coldDefault', firstScreen: true, multi: true };
  }
  /* 冷启动默认首段版式（只在「无历史量尺 + 无模型 + 无 DOM」时使用）。 */
  const COLD_FIRST_ROWS = [
    { n: 1, rowH: 41 }, { n: 4, rowH: 89 }, { n: 3, rowH: 100 }, { n: 1, rowH: 118 },
    { n: 1, rowH: 158 }, { n: 2, rowH: 197 }, { n: 2, rowH: 197 }, { n: 2, rowH: 394 }, { n: 1, rowH: 197 },
  ];
  /* 第一段大概几张块：从模型里数 */
  function plan0Len(body) {
    if (!body || !Array.isArray(body.sections) || !body.sections.length) return 0;
    const s0 = body.sections[0];
    return Array.isArray(s0.blocks) ? s0.blocks.length : 0;
  }
  /* 最近一次挂载过的看板模型：换页面回来时也有一把尺 */
  let preLastBody = null;
  /* 预加载已经取到的看板本体（与「是不是同一轮」无关）：骨架的高度与行结构都从它来 */
  let preBoard = null;
  function noteBoardSeen(body) { if (body && Array.isArray(body.sections)) preLastBody = body; }

  /* 第一屏的高度：按真实的「区块 → 行」结构推，而不是把整段当一个数。
     第一段通常有十几二十张卡（1600–1700px），首屏只看得到前面几行，所以这里把第一段拆开：
       2 张并排的指标卡（一行）+ 3 张并排的图表卡（一行）+ 最后一张全宽横条卡（一行）。
     尺寸都来自「同类真实卡片量到的记录」（换宽度按卡片自身宽高比折算），没有记录就用实测默认值。
     这样骨架在上，用户在首屏里看到的是「4–5 张卡 + 一行横条」，和真实内容对得上，不会先跳一次。 */
  function firstScreenSections(body) {
    if (!body || !Array.isArray(body.sections) || !body.sections.length) return null;
    const W = (() => {
      const root = document.getElementById('ledgerRoot');
      const grid = root && root.querySelector('.lg-board > .lg-sec .lg-grid, .lg-sec .lg-grid');
      const w = grid ? Math.round(grid.getBoundingClientRect().width) : 0;
      return Math.max(300, w || 960);
    })();
    const colW = Math.max(40, Math.floor((W - 11 * SKEL_GAP) / 12));
    const widthOf = (span) => (span >= 12 ? W : Math.round(colW * span + SKEL_GAP * (span - 1)));
    const cardH = (kind, type, span, rows) => {
      const bucket = span >= 9 ? 12 : span >= 5 ? 6 : 3;
      const mem = SIZEMEM.get(kind + ':' + bucket) || SIZEMEM.get('type:' + type) || null;
      if (mem && mem.w > 0) return Math.max(56, Math.round(mem.h * (widthOf(span) / mem.w)));
      if (kind === 'lg-bstat') return 112;
      if (kind === 'lg-bnote') return 46;
      return Math.max(140, Math.round((Number(rows) || 2) * 66));
    };
    const sec = body.sections[0];
    const blocks = (Array.isArray(sec.blocks) ? sec.blocks : []).filter((b) => b && !b.hidden);
    let stats = blocks.filter((b) => String(b.type) === 'statistics');
    let charts = blocks.filter((b) => String(b.type) !== 'statistics' && String(b.type) !== 'text');
    const notes = blocks.filter((b) => String(b.type) === 'text');
    /* 一行两张指标卡、一行三张图表卡、一行一张全宽横条 */
    const rowStat = stats.slice(0, 2);
    const rowChart = charts.slice(0, 3);
    const rowWide = charts.slice(3, 4);
    if (rowWide.length) {
      /* 剩下的按 6–12 列两两成组，最多两组（首屏够用） */
      const rest = charts.slice(3);
      rowWide.length = 0;
      for (let i = 0; i < rest.length && i < 4; i += 2) rowWide.push(rest[i]);
    }
    const plan = [];
    const add = (list, span, kind, rows) => {
      if (!list.length) return;
      const hs = list.map((b) => cardH(kind, String(b.type), span, (b.pos || b.base_pos || {}).h));
      /* rowH = 这一行卡片的真实高度（骨架卡片就按它撑）；h 留空，由下面统一累加整段高度 */
      plan.push({ n: list.length, rowH: Math.max(...hs) });
    };
    if (notes.length) plan.push({ n: 1, rowH: cardH('lg-bnote', 'text', 12, 1) });
    add(rowStat, 6, 'lg-bstat');
    add(rowChart, 4, 'lg-bchart');
    add(rowWide, 12, 'lg-bchart');
    if (!plan.length) return null;
    const h = 34 + plan.reduce((a, p) => a + p.rowH + 12, 0);
    return { plan, h, sections: body.sections.length, cards: blocks.length };
  }

  /* ---------- 冷启动也要有「真实行结构」 ----------
     冷切换时预加载还没回来，拿不到看板本体，骨架只能退化成一块 640px 的默认块；
     而上一轮真实画过的行结构（几行、每行几张、多高）早就在屏幕上了。
     这里把它按宽度记进 lgCardSizes，下次冷启动直接照着它排，骨架与真实内容同构。 */
  function planFromDomRows() {
    const root = document.getElementById('ledgerRoot');
    const sec = root && root.querySelector ? root.querySelector('.lg-board > .lg-sec') : null;
    const grid = sec && sec.querySelector ? sec.querySelector('.lg-grid') : null;
    if (!grid) return null;
    const cards = [...grid.querySelectorAll(':scope > .lg-b')].filter((c) => c.getClientRects().length);
    if (!cards.length) return null;
    const rows = new Map();
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      const key = Math.round(r.top);
      const cur2 = rows.get(key) || { n: 0, rowH: 0 };
      cur2.n += 1;
      cur2.rowH = Math.max(cur2.rowH, Math.round(r.height));
      rows.set(key, cur2);
    }
    const plan = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ n: v.n, rowH: v.rowH }));
    if (!plan.length) return null;
    const h = 34 + plan.reduce((a, p) => a + p.rowH + 12, 0);
    return { plan, h };
  }
  let savedRows = null;   // 上一轮真实第一段的「行结构」快照
  /* 从看板模型里按 base_pos / pos 的行号把第一段拆成行：
     模型里的行号是权威的（DOM 的 getBoundingClientRect().top 在卡片折叠/懒画时会并到一行，
     量出来比真实行少，骨架就撑不到真实高度）。 */
  function planFromModelRows(body) {
    if (!body || !Array.isArray(body.sections) || !body.sections.length) return null;
    const sec = body.sections[0];
    const blocks = (Array.isArray(sec.blocks) ? sec.blocks : []).filter((b) => b && !b.hidden);
    if (!blocks.length) return null;
    const W = 960;                                     // 只用宽度比做相对行高，具体像素由卡片账本折算
    const rows = new Map();
    for (const b of blocks) {
      const p = b.base_pos || b.pos || b.position || {};
      const y = Number(p.y);
      const key = Number.isFinite(y) ? Math.round(y * 100) : Math.round(Math.random() * 1e6);
      const span = Math.max(1, Math.min(12, Number(p.w) || 3));
      const rh = Math.max(1, Math.min(10, Number(p.h) || 2));
      const type = String(b.type || '');
      const isNote = type === 'text';
      let h;
      if (isNote) h = 46;
      else if (type === 'statistics') h = span >= 6 ? 112 : 100;
      else h = Math.max(96, Math.round(rh * 44));
      const cur2 = rows.get(key) || { n: 0, rowH: 0 };
      cur2.n += 1;
      cur2.rowH = Math.max(cur2.rowH, h);
      rows.set(key, cur2);
    }
    const plan = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({ n: v.n, rowH: v.rowH }));
    if (!plan.length) return null;
    const h = 34 + plan.reduce((a, p) => a + p.rowH + 12, 0);
    return { plan, h };
  }
  function readSavedRows() {
    if (savedRows) return savedRows;
    try {
      const raw = window.localStorage && window.localStorage.getItem('lgCardSizes');
      const rec = raw ? JSON.parse(raw) : null;
      const rows = rec && Array.isArray(rec.firstRows) ? rec.firstRows : null;
      if (rows && rows.length) {
        const clean = rows
          .map((r) => ({ n: Math.max(1, Math.min(6, Math.round(Number(r && r.n) || 1))), rowH: Math.round(Number(r && r.rowH) || 0) }))
          .filter((r) => r.rowH >= 40 && r.rowH <= 1200)
          .slice(0, 12);
        if (clean.length) savedRows = clean;
      }
    } catch (_) {}
    return savedRows;
  }

  /* ═════════ 切换意图：悬停 / 按下 / 滑动 / 点击 ═════════
     这里只负责「识别意图 → 调 preload」，不接 app.js、不改切换动画（app.js 是另一个代理的地盘）。
     判定「点了会把看板挂上来」：主页面有 #ledgerRoot 且还没挂过；
     独立页面（#ledgerRoot 已在 .lg 里）本来就挂着，不用预加载。 */
  function ledgerTargetOf(node) {
    if (!node || !node.closest) return null;
    const n = node.closest('[data-tab="ledger"],[data-go="ledger"],[data-func="board"],[data-tab="board"],[data-go="board"],[data-page="board"],[data-act="board"],[data-nav="board"],.lg-mobile-dock');
    if (!n) return null;
    /* 主页面「看板」分段按钮没有 data-tab，它经由 openBoard() 切到看板：
       pointerdown 正压在「报一笔 / 记录 / 看板」这条分段栏上时，按意图算作切看板 */
    return n;
  }
  /* 主页面真正的入口是 #heroFunc 里那个「看板」按钮（app.js 里 b.dataset.func === 'board' → openBoard()），
     它没有 data-tab，所以单独认一次 */
  function isLedgerIntent(node) {
    const hit = ledgerTargetOf(node);
    if (hit) return hit;
    if (!node || !node.closest) return null;
    return node.closest('#heroFunc [data-func="board"], [data-go="board"], #appShell [data-tab="board"]');
  }
  function needsPrefetch() {
    if (mountedFlag) return false;              // V3：本实例已挂载（主 App 或独立页）就不再预取
    const root = document.getElementById('ledgerRoot');
    if (!root) return false;
    if (root.closest('.lg')) return false;      // 已经挂载（独立页面 / 已切换过）
    const app = window.App;
    if (app && app.S && app.S.ledgerMounted) return false;
    return true;
  }
  function userYear() {
    if (lastKnownYear > 0) return lastKnownYear;   // V3：用实际 state/year（mount 时同步，不依赖 window.App 是否赋值）
    const app = window.App;
    const y = app && app.S && Number(app.S.year);
    return y > 0 ? y : 0;
  }
  function setKnownYear(y) { const n = Number(y); if (n > 0) lastKnownYear = n; return lastKnownYear; }
  function kick(reason) {
    if (!needsPrefetch()) return null;
    return preload({ year: userYear() || undefined, reason });
  }
  /* 每个入口元素只起一次预加载（悬停划过一排入口不该把每一条都拉一遍） */
  let armed = false;
  function armIntent() {
    if (armed) return;
    armed = true;
    const PASSIVE = { capture: true, passive: true };
    const INTENTS = [
      ['pointerover', 'hover', 60],   // 停住 60ms 才算「要切过去」
      ['pointerdown', 'pointerdown', 0],
      ['touchstart', 'swipe', 0],     // 手指开始滑
      ['focusin', 'click', 0],
      ['click', 'click', 0],
    ];
    for (const [type, reason, delay] of INTENTS) {
      let timer = 0;
      let lastTarget = null;
      document.addEventListener(type, (e) => {
        const hit = isLedgerIntent(e.target);
        if (!hit) return;
        const run = () => { timer = 0; kick(reason); };
        if (!delay) { run(); return; }
        if (lastTarget === hit) return;      // 同一入口里挪动光标：不重复计时
        clearTimeout(timer);
        lastTarget = hit;
        timer = setTimeout(run, delay);
      }, PASSIVE);
      if (type === 'pointerover') {
        /* 指针离开入口：悬停意图作废（用户放弃切换 → 不再需要这次请求） */
        document.addEventListener('pointerout', (e) => {
          if (!timer) return;
          if (isLedgerIntent(e.relatedTarget)) return;
          clearTimeout(timer);
          timer = 0;
        }, PASSIVE);
      }
    }
    /* 页面隐藏：把还在路上的预加载收掉，不留悬挂请求（已经挂载的看板不受影响） */
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && needsPrefetch()) abortPreload();
    });
  }
  /* mount() 每一轮用到的骨架计划与挂载时刻的辅助函数（本轮挂载时填） */
  let preSkeletonPlan = { plan: null, source: 'unset' };
  function applySkeletonKeep(plan) {
    const root = document.getElementById('ledgerRoot');
    if (!root) return;
    const box = root.querySelector('.lg-bsk');
    const secs = box ? [...box.querySelectorAll('.lg-skel-sec')] : [];
    const p = plan && Array.isArray(plan) ? plan : (preSkeletonPlan && preSkeletonPlan.plan);
    if (!secs.length || !p || !p.length) return;
    secs.forEach((sec, i) => {
      const want = p[Math.min(i, p.length - 1)];
      if (want && want.h > 0) sec.style.minHeight = Math.max(72, Math.round(want.h)) + 'px';
    });
  }
  function mount(root, opts) {
    if (!root) return null;
    /* 幂等：同一个容器重复 mount 不重建 DOM、不重新取数，只更新可选参数（scrollRoot/active/year/onYear） */
    try {
      const prev = root.__lgInstance || null;
      if (prev && prev.__root === root && typeof prev.update === 'function') { prev.update(opts || {}); return prev; }
    } catch (_) {}
    const __m0 = nowMs();
    ensureStyle();
    armIntent();
    mountedFlag = true;
    const curOpts = Object.assign({}, opts || {});
    /* 看板页内滚动容器（V3 轨道）：没传就回退 window（独立 /ledger.html 与旧单页） */
    let scrollRoot = (curOpts.scrollRoot && curOpts.scrollRoot.nodeType === 1 && curOpts.scrollRoot !== window && curOpts.scrollRoot !== document)
      ? curOpts.scrollRoot : null;
    /* 关掉滚动容器的 scroll anchoring：懒画图表/高度微调不应偷偷改写 board 的 scrollTop */
    try { if (scrollRoot) scrollRoot.style.overflowAnchor = 'none'; } catch (_) {}
    let activeFlag = (typeof curOpts.active === 'boolean') ? !!curOpts.active : null;
    const state = { year: null, table: null, page: 1, view: '', views: [], pages: 1, month: null };
    const nowYear = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
    state.year = Number(curOpts.year) > 0 ? Number(curOpts.year) : nowYear;
    state.month = (Number(curOpts.month) >= 1 && Number(curOpts.month) <= 12) ? Number(curOpts.month) : null;
    lastKnownYear = state.year;
    /* 挂载就绪（骨架高度）在线程里先算好：骨架尺寸要的是「挂之前的尺」 */
    readSizeMem();

    /* ---------- 滚动辅助：所有看板滚动/可见性都以当前 scrollRoot 为准 ---------- */
    function scrollEl() { return (scrollRoot && scrollRoot.isConnected) ? scrollRoot : null; }
    function scrollTopNow() {
      const el = scrollEl();
      if (el) return Math.max(0, Number(el.scrollTop) || 0);
      return Math.max(0, Number(window.scrollY || window.pageYOffset) || Number(document.documentElement && document.documentElement.scrollTop) || 0);
    }
    let anchorRun = 0;
    function scrollToY(y, smooth) {
      anchorRun++;
      try { pendingScrollRestore = null; scrollRestoreToken++; } catch (_) {}
      const el = scrollEl();
      const top = Math.max(0, Number(y) || 0);
      if (smooth && motionReduced()) smooth = false;
      if (el) {
        try { el.scrollTo({ top: top, behavior: smooth ? 'smooth' : 'auto' }); } catch (_) { el.scrollTop = top; }
      } else {
        try { window.scrollTo({ top: top, behavior: smooth ? 'smooth' : 'auto' }); } catch (_) { window.scrollTo(0, top); }
      }
    }
    /* 懒绘图表会改变上方高度；在滚动稳定期间有限次按实际几何校准。 */
    function scrollIntoViewIn(target, smooth) {
      if (!target || !target.getBoundingClientRect) return;
      const desired = () => {
        const el = scrollEl();
        const rootTop = el ? el.getBoundingClientRect().top + el.clientTop : 0;
        const bar = target !== boardBar && getComputedStyle(boardBar).position === 'sticky'
          ? boardBar.offsetHeight + (boardFilter.hidden ? 0 : boardFilter.offsetHeight) : 0;
        return scrollTopNow() + target.getBoundingClientRect().top - rootTop - bar;
      };
      const animate = smooth && !motionReduced();
      scrollToY(target === boardBar ? 0 : desired(), animate);
      if (target === boardBar) return;
      const token = anchorRun;
      const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
      const cancel = () => { if (anchorRun === token) anchorRun++; cleanup(); };
      const cleanup = () => events.forEach((event) => window.removeEventListener(event, cancel, true));
      events.forEach((event) => window.addEventListener(event, cancel, { capture: true, passive: true }));
      for (const delay of [animate ? 350 : 40, 700, 1050, 1450]) {
        setTimeout(() => {
          if (delay === 1450) cleanup();
          if (token !== anchorRun || !target.isConnected || !target.getClientRects().length) return;
          const el = scrollEl();
          const scroller = el || document.scrollingElement;
          const y = Math.max(0, Math.min(desired(), scroller.scrollHeight - scroller.clientHeight));
          if (Math.abs(y - scrollTopNow()) > 2) (el || window).scrollTo({ top: y, behavior: 'instant' });
        }, delay);
      }
    }
    function rootVisible() {
      if (!root || !root.isConnected) return false;
      try {
        for (let n = root; n && n !== document.documentElement; n = n.parentElement) {
          if (n.hasAttribute && n.hasAttribute('hidden')) return false;
          const cs = window.getComputedStyle(n);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        }
        const r = root.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) return false;
        const vw = Number(window.innerWidth) || (document.documentElement && document.documentElement.clientWidth) || 0;
        if (vw > 0 && (r.right <= 1 || r.left >= vw - 1)) return false;   // 轨道上被平移到视口外 = 非当前页
        return true;
      } catch (_) { return true; }
    }

    root.innerHTML = '';
    const wrap = el('div', 'lg');
    root.appendChild(wrap);
    wrap.classList.add('lg-pre');
    wrap.setAttribute('data-lg-state', 'pending');
    wrap.setAttribute('data-lg-mode', 'initial');
    wrap.setAttribute('data-lg-reveal', 'done');

    /* 年度卡默认放在板块里；传了 top 就放到 hero（方案 8.2：hero 里加年份切换与年度卡） */
    const head = curOpts.top ? curOpts.top : null;
    if (head) {
      head.innerHTML = '';
      head.classList.add('lg', 'lg-hero', 'lg-app-head'); // lg 给基础样式，lg-hero 只覆盖配色；lg-app-head 固定 App 内 hero 布局（与 board-mode 无关）
    }
    const topWrap = head ? head : wrap;

    /* 独立页面才需要年份下拉；在 App 里年份是标题后面那排大数字，不再重复一个选择器 */
    if (!head) {
      const bar = el('div', 'lg-bar');
      bar.appendChild(el('span', null, '年份'));
      const sel = el('select');
      for (const y of [nowYear, nowYear - 1, nowYear - 2]) {
        const o = el('option', null, y + ' 年');
        o.value = String(y);
        sel.appendChild(o);
      }
      sel.value = String(state.year);
      sel.addEventListener('change', () => { state.year = Number(sel.value); lastKnownYear = state.year; load({ cause: 'year' }); });
      bar.appendChild(sel);
      topWrap.appendChild(bar);
    }

    const msgBox = el('div');
    wrap.appendChild(msgBox);
    /* 月份：一屏一年，全年 + 1–12 四列网格；年份在标题旁切换 */
    /* 看板顶部的年份切换（原来在标题旁的大号数字，现在收进看板里） */
    if (head) {
      const ybar = el('div', 'lg-ybar');
      let years = (Array.isArray(curOpts.years) && curOpts.years.length) ? curOpts.years.map(Number).filter(Boolean) : [nowYear, nowYear - 1, nowYear - 2];
      years = Array.from(new Set(years)).sort((a, b) => b - a);
      if (!years.includes(state.year)) years.unshift(state.year);
      years.forEach((y) => {
        const b = el('button', 'lg-ybtn' + (y === state.year ? ' on' : ''), y + ' 年');
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', y === state.year ? 'true' : 'false');
        b.onclick = () => {
          if (state.year === y) return;
          state.year = y;
          Array.from(ybar.children).forEach((x) => {
            const on = x === b;
            x.classList.toggle('on', on);
            x.setAttribute('aria-selected', on ? 'true' : 'false');
          });
          // 让选中的年份停在可视区域中间，年份多了也不用先手动找
          const br = b.getBoundingClientRect();
          const yr = ybar.getBoundingClientRect();
          const left = ybar.scrollLeft + (br.left - yr.left) - (ybar.clientWidth - br.width) / 2;
          ybar.scrollTo({ left: Math.max(0, left), behavior: motionReduced() ? 'instant' : 'smooth' });
          lastKnownYear = y;
          if (curOpts && typeof curOpts.onYear === 'function') { try { curOpts.onYear(y); } catch (_) {} }
          try { ensureScopeForBoard(boardId); renderMonths(); syncBoardNavDom(); } catch (_) {}
          load({ cause: 'year' });
        };
        ybar.appendChild(b);
      });
      // 鼠标拖动 / 滚轮横滑；手机直接左右滑
      let down = false, startX = 0, startLeft = 0, moved = false;
      ybar.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'touch') return;
        down = true; moved = false; startX = e.clientX; startLeft = ybar.scrollLeft;
        ybar.classList.add('dragging');
      });
      ybar.addEventListener('pointermove', (e) => {
        if (!down) return;
        const dx = e.clientX - startX;
        if (Math.abs(dx) > 4) moved = true;
        ybar.scrollLeft = startLeft - dx;
      });
      const endDrag = () => { down = false; ybar.classList.remove('dragging'); };
      ybar.addEventListener('pointerup', endDrag);
      ybar.addEventListener('pointerleave', endDrag);
      ybar.addEventListener('pointercancel', endDrag);
      ybar.addEventListener('click', (e) => {
        if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; }
      }, true);
      ybar.addEventListener('wheel', (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        const max = ybar.scrollWidth - ybar.clientWidth;
        if (max <= 1) return; // 没有溢出时把滚轮还给页面
        const next = Math.max(0, Math.min(max, ybar.scrollLeft + e.deltaY));
        if (next === ybar.scrollLeft) return;
        ybar.scrollLeft = next;
        e.preventDefault();
      }, { passive: false });
      topWrap.appendChild(ybar);
    }

    const monthsEl = el('div', 'lg-mgrid');
    topWrap.appendChild(monthsEl);
    const cards = el('div', 'lg-cards');
    topWrap.appendChild(cards);

    function renderMonths() {
      monthsEl.innerHTML = '';
      const list = [{ v: null, t: '全年' }];
      for (let m = 1; m <= 12; m++) list.push({ v: m, t: m + ' 月' });
      for (const item of list) {
        const isAll = item.v == null;
        const cls = 'lg-mbtn' + (isAll ? ' all' : '') + (state.month === item.v ? ' on' : '');
        const b = el('button', cls, item.t);
        b.type = 'button';
        b.onclick = () => {
          if (item.v == null) {
            /* 全年 chip：回到年度总账，month=null（年度总览全年口径） */
            const yb = findBoardByKind('year');
            if (yb) setActiveBoard(yb.id);
            state.month = null;
            try { renderMonths(); } catch (_) {}
            syncBoardNavDom();
            if (yb) loadBoard({ force: true, intent: 'local' });
            else load({ cause: 'month' });
          } else {
            /* 月份 chip：激活本月总账并选中该月（保留该月口径） */
            const mb = findBoardByKind('month');
            state.month = item.v;
            if (mb) {
              setActiveBoard(mb.id);
              ensureScopeForBoard(mb.id);
              try { renderMonths(); } catch (_) {}
              syncBoardNavDom();
              loadBoard({ force: true, intent: 'local' });
            } else {
              try { renderMonths(); } catch (_) {}
              load({ cause: 'month' });
            }
          }
        };
        monthsEl.appendChild(b);
      }
    }
    renderMonths();

    /* ---------------- 数据门：这一轮挂载复用预加载 ----------------
       · 命中（60s 内的预加载结果）→ 同步拿数据，一幅画面都没有空窗，也不发第二次请求；
       · 预加载还在路上 → 等它，3s 封顶（在 preGate 里），超时自己重发；
       · 都没有 → misses+=1 自己取数，同时立刻按「真实卡片尺寸推算出来的骨架」稳住高度，
         数据回来后就地填充（换的是卡片内部子节点，容器高度不变）。 */
    const PREFETCH = takePrefetch(state.year);
    PREFETCH.ctl = typeof AbortController === 'function' ? new AbortController() : null;
    preSkeletonPlan = skeletonPlan(null);
    let preGate = null;
    /* 换年份要开新一轮：上一轮的请求还在路上就先断掉（它已经不对应用户想看的东西了），
       新一轮拿一个新的 AbortController，「取消」永远只影响用户还没放弃的那一批。 */
    function beginRound(year) {
      const y = Number(year);
      const same = PREFETCH.years.length === 1 && PREFETCH.years[0] === y;
      if (same) return;
      /* 上一轮还在路上就先断掉（它已经不对应用户想看的东西了），新一轮换一个新控制器。
         注意：已经 abort 过的控制器不能再复用，否则 mount 之后自己发的请求一出生就被判取消。 */
      if (PREFETCH.ctl && !PREFETCH.ctl.signal.aborted) {
        try { PREFETCH.ctl.abort(abortError('year-changed')); } catch (_) {}
      }
      PREFETCH.ctl = typeof AbortController === 'function' ? new AbortController() : null;
      PREFETCH.years = [y].filter((v) => v > 0);
    }
    /* 这一轮被取消 / 换了年份：换一个新控制器再发（永远不复用已 abort 的 signal） */
    function freshRoundSignal() {
      if (PREFETCH.ctl && !PREFETCH.ctl.signal.aborted) return PREFETCH.ctl.signal;
      PREFETCH.ctl = typeof AbortController === 'function' ? new AbortController() : null;
      return PREFETCH.ctl ? PREFETCH.ctl.signal : null;
    }
    function preGateFor(year) {
      const y = Number(year) || state.year;
      beginRound(y);
      if (preGate && preGate.year === y && preGate.promise) return preGate.promise;
      const hit = freshSlot([y]);
      if (hit && hit.data) {
        /* 命中：预加载已经产出真实的数据与布局信息，直接复用 */
        prefStats().hits += 1;
        preGate = { year: y, promise: Promise.resolve(hit.data), pending: false };
        if (hit.data.body) preBoard = hit.data.body;
        return preGate.promise;
      }
      const p = acquireData([y], 'mount');
      const gate = { year: y, promise: p, pending: true };
      preGate = gate;
      /* 数据没到：延迟 80ms 仍无数据才上静态骨架（≤150ms 窗口），极快数据不闪骨架 */
      scheduleSkeletonSoon();
      /* 数据回来（成功或失败）就作废这一轮的「等数据」状态：
         失败时旧的 Promise 已经没法再等，下一次 reload 必须重新发请求，不能拿到同一份失败结果。 */
      const settleGate = () => {
        gate.pending = false;
        if (preGate === gate) preGate = null;
      };
      p.then(settleGate, settleGate);
      return p;
    }

    /* 看板工作区：左侧仪表盘导航（桌面），右侧内容；手机自动收起侧栏 */
    const workspace = el('div', 'lg-workspace');
    const side = el('aside', 'lg-side');
    const sideHead = el('div', 'lg-side-head');
    sideHead.appendChild(el('div', 'lg-side-kicker', 'Family Ledger'));
    const sideTitle = el('div', 'lg-side-title');
    sideTitle.appendChild(el('i', null, '家'));
    sideTitle.appendChild(el('span', null, '家庭看板'));
    sideHead.appendChild(sideTitle);
    sideHead.appendChild(el('div', 'lg-side-sub', '本机聚合 · 加密存储\n按审批完成日期归年'));
    side.appendChild(sideHead);
    const sideNav = el('nav', 'lg-side-nav');
    sideNav.setAttribute('aria-label', '仪表盘切换');
    side.appendChild(sideNav);
    const sideLinks = el('div', 'lg-side-links');
    [['指标卡', 'lg-sec-live'], ['图表', 'lg-sec-charts'], ['表格视图', 'lg-sec-views'], ['年度报告', 'lg-sec-report']].forEach(([label, target]) => {
      const b = el('button', 'lg-side-link');
      b.type = 'button';
      b.dataset.target = target;
      b.appendChild(el('span', null, label));
      b.appendChild(el('span', null, '›'));
      sideLinks.appendChild(b);
    });
    sideLinks.addEventListener('click', (e) => {
      const b = e.target.closest('[data-target]');
      if (!b) return;
      const target = document.getElementById(b.dataset.target);
      if (target) scrollIntoViewIn(target, true);
    });
    side.appendChild(sideLinks);
    side.appendChild(el('div', 'lg-side-foot', '所有指标从本地加密账本实时计算，不上传云端。'));

    const main = el('div', 'lg-main');
    workspace.appendChild(side);
    workspace.appendChild(main);
    wrap.appendChild(workspace);

    const boardBar = el('div', 'lg-boardbar');
    boardBar.id = 'lg-sec-overview';
    main.appendChild(boardBar);
    const boardFilter = el('div', 'lg-filterbar');
    boardFilter.hidden = true;
    main.appendChild(boardFilter);
    /* 刷新失败时的行内提示挂在这里：它不参与看板重绘，已有内容不会被它连带清掉 */
    const boardNote = el('div', 'lg-board-note');
    main.appendChild(boardNote);
    /* V3：提示浮层（body 级 fixed；脱离轨道 transform 与文档流；只在非空时显示） */
    let noteLayer = null;
    function noteLayerEl() {
      if (!noteLayer || !noteLayer.isConnected) {
        noteLayer = el('div', 'lg-note-layer');
        noteLayer.setAttribute('aria-live', 'polite');
        document.body.appendChild(noteLayer);
      }
      return noteLayer;
    }
    function boardNoteMount(node) { try { noteLayerEl().appendChild(node); } catch (_) {} }
    function boardNoteHas(sel) {
      try { return !!((noteLayer && noteLayer.isConnected && noteLayer.querySelector(sel)) || boardNote.querySelector(sel)); } catch (_) { return false; }
    }
    function boardNoteClear() {
      try { boardNote.innerHTML = ''; } catch (_) {}
      try { if (noteLayer) noteLayer.innerHTML = ''; } catch (_) {}
    }
    /* 历史年度口径说明（/api/ledger/dashboard 不读 year 时的诚实提示；仅非当前年显示） */
    const yearNote = el('div', 'lg-year-note');
    yearNote.hidden = true;
    main.insertBefore(yearNote, boardBar);
    const charts = el('div', 'lg-board');
    charts.id = 'lg-sec-charts';
    main.appendChild(charts);
    /* 月度视图图表（loadCharts 的真实产出：年度/月度趋势、支出构成、资金池）；不覆盖年度总账看板 */
    const monthBox = el('div', 'lg-monthcharts lg-board-overview');
    monthBox.id = 'lgBoardOverview';
    monthBox.hidden = true;
    monthBox.setAttribute('data-ov-kind', 'none');
    monthBox.setAttribute('data-ov-state', 'empty');
    monthBox.setAttribute('data-ov-year', '');
    monthBox.setAttribute('data-ov-month', '');
    monthBox.setAttribute('data-ov-key', 'none');
    monthBox.setAttribute('data-ov-reason', 'mount');
    main.insertBefore(monthBox, charts);
    const monthReport = el('section', 'lg-month-report');
    monthReport.id = 'lgBoardMonthlyReport';
    monthReport.hidden = true;
    monthReport.setAttribute('aria-labelledby', 'lgBoardMonthlyReportTitle');

    const viewsHead = el('h3', 'lg-dashhead', '视图');
    viewsHead.id = 'lg-sec-views';
    main.appendChild(viewsHead);
    const viewsBox = el('div', 'lg-box lg-views-box');
    main.appendChild(viewsBox);
    const viewsBody = el('div', 'lg-views-body');
    main.appendChild(viewsBody);

    const noticeHead = el('h3', 'lg-dashhead', '待办提醒');
    main.appendChild(noticeHead);
    const notices = el('div', 'lg-box');
    main.appendChild(notices);

    const reportHead = el('h3', 'lg-dashhead', '年度报告');
    reportHead.id = 'lg-sec-report';
    main.appendChild(reportHead);
    const report = el('div', 'lg-box');
    main.appendChild(report);

    const cols = el('div', 'lg-cols');
    const left = el('section');
    const liveHead = el('h3', 'lg-dashhead', '指标卡（实时）');
    liveHead.id = 'lg-sec-live';
    left.appendChild(liveHead);
    const live = el('div', 'lg-box');
    left.appendChild(live);
    const right = el('section');
    const tablesHead = el('h3', 'lg-dashhead', '表格');
    tablesHead.id = 'lg-sec-tables';
    right.appendChild(tablesHead);
    const tables = el('div', 'lg-box');
    right.appendChild(tables);
    cols.appendChild(left); cols.appendChild(right);
    main.appendChild(cols);
    /* 首进稳定占位：这些次级区块在真实内容全部建好前隐藏（见 .lg.lg-pre .lg-aux） */
    [viewsHead, viewsBox, viewsBody, noticeHead, notices, reportHead, report, cols].forEach((n) => { try { n.classList.add('lg-aux'); } catch (_) {} });

    const detail = el('section');
    detail.hidden = true;
    const dTitle = el('h3');
    const closeTable = el('button', 'lg-table-close', '收起表格'); closeTable.type = 'button';
    let tableOpener = null;
    let tableRequest = 0;
    closeTable.onclick = () => {
      tableRequest++;
      detail.hidden = true;
      if (tableOpener && tableOpener.isConnected) tableOpener.focus();
    };
    const chips = el('div', 'lg-chips');
    const dBody = el('div', 'lg-box');
    const pager = el('div', 'lg-pager');
    const prev = el('button', null, '上一页'); prev.type = 'button';
    const info = el('span');
    const next = el('button', null, '下一页'); next.type = 'button';
    pager.appendChild(prev); pager.appendChild(info); pager.appendChild(next);
    detail.appendChild(dTitle); detail.appendChild(closeTable); detail.appendChild(chips); detail.appendChild(dBody); detail.appendChild(pager);
    main.appendChild(detail);

    /* 顶部行内提示；传了 action 就带一个「重试」按钮（复用调用方给的加载函数） */
    function say(text, action) {
      msgBox.innerHTML = '';
      if (!text) return;
      const m = el('div', 'lg-msg', text);
      if (typeof action === 'function') {
        const b = el('button', 'lg-msg-act', '重试');
        b.type = 'button';
        b.onclick = () => { if (b.disabled) return; b.disabled = true; action(); };
        m.appendChild(b);
      }
      msgBox.appendChild(m);
    }



    /* ---------------- 四种补充图形：漏斗 / 散点 / 雷达 / 词云（纯 SVG，布局确定） ---------------- */
    function funnelChart(cats, ser, opts) {
      opts = opts || {};
      const W = Math.max(200, Math.round(opts.width || 320));
      const H = Math.max(90, Math.round(opts.height || (cats.length * 26 + 16)));
      const rowH = Math.max(18, Math.min(40, (H - 16) / Math.max(1, cats.length)));
      const data = cats.map((c, i) => ({ name: c, value: Number((ser[0] ? ser[0].data[i] : 0)) || 0 }))
        .sort((a, b) => b.value - a.value);
      const max = Math.max(1, ...data.map((d) => d.value));
      const total = data.reduce((n, d) => n + d.value, 0) || 1;
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '漏斗' });
      const left = 66; const right = W - 66; const shapeW = right - left;
      data.forEach((d, i) => {
        const w = Math.max(6, shapeW * (d.value / max));
        const cx = (left + right) / 2;
        const y = 8 + i * rowH;
        const track = svg('rect', {
          x: left, y, width: shapeW, height: rowH - 7, rx: 4,
          fill: '#f4f7f5',
        });
        root.appendChild(track);
        const bar = svg('rect', {
          x: cx - w / 2, y, width: w, height: rowH - 7, rx: 4,
          fill: PALETTE[i % PALETTE.length], opacity: 0.9, tabindex: 0,
          'aria-label': `${d.name} ${money(d.value)}`,
        });
        const tip = `${d.name} · ${money(d.value)} · 占 ${Math.round((d.value / total) * 100)}%`;
        /* 原生 title 去掉：柱子本身可聚焦、有 aria-label，点它弹的浮卡给的是同一份数值 */
        bar.style.setProperty('transition', 'opacity .15s'); bar.style.setProperty('cursor', 'pointer');
        bar.addEventListener('mouseenter', () => bar.setAttribute('opacity', '0.72'));
        bar.addEventListener('mouseleave', () => bar.setAttribute('opacity', '0.9'));
        const pick = () => {
          root.querySelectorAll('rect[tabindex]').forEach((x) => x.classList.remove('lg-svg-picked'));
          bar.classList.add('lg-svg-picked');
          if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, d.name, [{ name: '金额', value: d.value }], opts.ctx, bar);
          else dashToast(tip);
        };
        bar.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
        bar.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        root.appendChild(bar);
        const t = svg('text', { x: W - 2, y: y + rowH / 2 + 1, 'text-anchor': 'end', 'font-size': 8.5, fill: '#6b7a74' });
        t.textContent = `${fmtK(d.value)} · ${Math.round((d.value / total) * 100)}%`;
        root.appendChild(t);
        const tl = svg('text', { x: 2, y: y + rowH / 2 + 1, 'font-size': 8.5, fill: '#6b7a74' });
        const shortName = String(d.name).replace(/[（(].*?[）)]/g, '').trim();
        tl.textContent = shortName.length > 8 ? shortName.slice(0, 8) + '…' : shortName;
        root.appendChild(tl);
      });
      return root;
    }

    function scatterChart(cats, ser, opts) {
      opts = opts || {};
      const W = Math.max(200, Math.round(opts.width || 320));
      const H = Math.max(100, Math.round(opts.height || 160));
      const P = { l: 8, r: 8, t: 10, b: 22 };
      const xs = ser[1] ? ser[0].data : cats.map((_, i) => i);
      const ys = ser[1] ? ser[1].data : ser[0].data;
      const maxX = Math.max(1, ...xs); const maxY = Math.max(1, ...ys);
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '散点' });
      for (let g = 0; g <= 2; g++) {
        const yy = P.t + ((H - P.t - P.b) * g) / 2;
        chartGridline(root, P.l, yy, W - P.r, '#edf3f0');
      }
      const px = (v) => P.l + (W - P.l - P.r) * (v / maxX);
      const py = (v) => P.t + (H - P.t - P.b) * (1 - v / maxY);
      xs.forEach((x, i) => {
        const dot = svg('circle', { cx: px(x), cy: py(ys[i] || 0), r: 3.4, fill: PALETTE[0], opacity: 0.78 });
        /* 原生 title 去掉：命中圈可聚焦、有 aria-label；tip 只留给没有浮卡时的 toast */
        const tip = ser[1]
          ? `${cats[i] || '记录'}：${ser[0].name || 'X'} ${money(x)}，${ser[1].name || 'Y'} ${money(ys[i] || 0)}`
          : `${cats[i] || '记录'}：${money(ys[i] || 0)}`;
        dot.style.setProperty('cursor', 'pointer'); dot.style.setProperty('transition', 'opacity .15s');
        dot.addEventListener('mouseenter', () => dot.setAttribute('opacity', '1'));
        dot.addEventListener('mouseleave', () => dot.setAttribute('opacity', '0.78'));
        root.appendChild(dot);
        const hit = svg('circle', { cx: px(x), cy: py(ys[i] || 0), r: 12, fill: 'transparent', tabindex: 0, 'aria-label': `${cats[i] || '记录'}，查看精确金额` });
        hit.style.setProperty('cursor', 'pointer');
        const values = ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[i]) || 0 }));
        const pick = () => {
          root.querySelectorAll('circle[tabindex]').forEach((el) => el.classList.remove('lg-svg-picked'));
          dot.classList.add('lg-svg-picked');
          if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, cats[i] || '记录', values, opts.ctx, dot);
          else dashToast(tip);
        };
        hit.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
        hit.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        root.appendChild(hit);
      });
      /* 标注金额最高的 3 个用途，避免散点只有点、没有分类 */
      xs.map((x, i) => ({ x, y: Number(ys[i]) || 0, name: cats[i] || '记录' }))
        .sort((a, b) => b.y - a.y).slice(0, 3).forEach((it) => {
          const tx = px(it.x); const ty = py(it.y);
          const t = svg('text', {
            x: Math.min(W - 4, tx + 5), y: Math.max(9, ty - 6),
            'text-anchor': tx > W - 58 ? 'end' : 'start', 'font-size': 8.5, 'font-weight': 600,
            fill: '#3d5c4e', 'paint-order': 'stroke', stroke: '#fff', 'stroke-width': 3, 'stroke-linejoin': 'round',
          });
          t.textContent = String(it.name).slice(0, 6);
          root.appendChild(t);
        });
      if (ser[0] && ser[1]) {
        const xl = svg('text', { x: P.l, y: H - 4, 'font-size': 7.5, fill: '#9aaba3' });
        xl.textContent = `${ser[0].name || 'X'} →`;
        const yl = svg('text', { x: P.l, y: P.t - 2, 'font-size': 7.5, fill: '#9aaba3' });
        yl.textContent = `↑ ${ser[1].name || 'Y'}`;
        root.appendChild(xl); root.appendChild(yl);
      }
      return root;
    }

    function radarChart(cats, ser, opts) {
      opts = opts || {};
      const W = Math.max(160, Math.round(opts.width || 200));
      const H = Math.max(160, Math.round(opts.height || 200));
      const cx = W / 2; const cy = H / 2;
      const R = Math.min(W, H) * 0.36;
      const n = Math.max(3, cats.length);
      const max = Math.max(1, ...ser.flatMap((s) => s.data));
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '雷达' });
      for (let ring = 1; ring <= 3; ring++) {
        const pts = cats.map((_, i) => {
          const a = (Math.PI * 2 * i) / n - Math.PI / 2;
          const r = (R * ring) / 3;
          return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
        }).join(' ');
        root.appendChild(svg('polygon', { points: pts, fill: 'none', stroke: '#eef2f0', 'stroke-width': 1 }));
      }
      ser.forEach((s2, si) => {
        const pts = cats.map((_, i) => {
          const a = (Math.PI * 2 * i) / n - Math.PI / 2;
          const r = (R * (s2.data[i] || 0)) / max;
          return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
        }).join(' ');
        const poly = svg('polygon', { points: pts, fill: PALETTE[si % PALETTE.length], 'fill-opacity': 0.18, stroke: PALETTE[si % PALETTE.length], 'stroke-width': 1.6 });
        const title = svg('title');
        title.textContent = `${s2.name || '系列' + (si + 1)}：` + cats.map((c, i) => `${c} ${money(s2.data[i] || 0)}`).join('；');
        poly.appendChild(title);
        root.appendChild(poly);
      });
      cats.forEach((c, i) => {
        const a = (Math.PI * 2 * i) / n - Math.PI / 2;
        const best = Math.max(0, ...ser.map((s2) => Number(s2.data[i]) || 0));
        const r = (R * best) / max;
        const dot = svg('circle', { cx: cx + r * Math.cos(a), cy: cy + r * Math.sin(a), r: 3, fill: '#fff', stroke: PALETTE[0], 'stroke-width': 1.5, 'data-radar-point': i });
        root.appendChild(dot);
        const hit = svg('circle', { cx: cx + r * Math.cos(a), cy: cy + r * Math.sin(a), r: 12, fill: 'transparent', tabindex: 0, 'aria-label': `${c}，查看精确金额` });
        hit.style.setProperty('cursor', 'pointer');
        const values = ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[i]) || 0 }));
        const pick = () => {
          root.querySelectorAll('[data-radar-point]').forEach((x) => x.classList.remove('lg-svg-picked'));
          dot.classList.add('lg-svg-picked');
          if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, c, values, opts.ctx, dot);
          else dashToast(`${c} · ${values.map((x) => `${x.name} ${money(x.value)}`).join(' · ')}`);
        };
        hit.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
        hit.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        root.appendChild(hit);
      });
      cats.forEach((c, i) => {
        const a = (Math.PI * 2 * i) / n - Math.PI / 2;
        const t = svg('text', {
          x: cx + (R + 12) * Math.cos(a), y: cy + (R + 12) * Math.sin(a) + 3,
          'text-anchor': 'middle', 'font-size': 8, fill: '#93a09a',
        });
        t.textContent = String(c).slice(0, 4);
        root.appendChild(t);
      });
      return root;
    }

    function wordCloud(cats, ser, opts) {
      opts = opts || {};
      const W = Math.max(200, Math.round(opts.width || 320));
      const H = Math.max(100, Math.round(opts.height || 140));
      const items = cats.map((c, i) => ({ name: c, value: Number((ser[0] ? ser[0].data[i] : 0)) || 0 }))
        .filter((x) => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 18);
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '词云' });
      if (!items.length) return root;
      const max = Math.max(...items.map((x) => x.value));
      // 黄金角螺旋排布，带简单碰撞检测；不用随机数，保证每次一样
      const placed = [];
      const cx = W / 2; const cy = H / 2;
      items.forEach((it, idx) => {
        const size = 8 + 10 * Math.pow(it.value / max, 0.6);
        const w = String(it.name).length * size * 0.98;
        const h = size * 1.15;
        let ok = false; let x = cx; let y = cy;
        for (let s = 0; s < 260 && !ok; s++) {
          const a = s * 0.9 + idx * 2.4;
          const r = 3.2 * Math.sqrt(s);
          x = cx + r * Math.cos(a) - w / 2;
          y = cy + r * Math.sin(a) - h / 2;
          if (x < 2 || y < 2 || x + w > W - 2 || y + h > H - 2) continue;
          ok = !placed.some((p) => !(x + w < p.x || x > p.x + p.w || y + h < p.y || y > p.y + p.h));
          if (ok) placed.push({ x, y, w, h });
        }
        if (!ok) return;
        const t = svg('text', {
          x: x + w / 2, y: y + h - 1, 'text-anchor': 'middle',
          'font-size': size.toFixed(1), 'font-weight': size > 14 ? 600 : 400,
          fill: PALETTE[idx % PALETTE.length],
        });
        t.textContent = it.name;
        /* 原生 title 去掉，补焦点与 aria-label：每个词都是可点的数据点 */
        t.setAttribute('tabindex', '0');
        t.setAttribute('role', 'button');
        t.setAttribute('aria-label', `${it.name} ${money(it.value)}`);
        t.style.setProperty('cursor', 'pointer'); t.style.setProperty('transition', 'opacity .15s');
        t.addEventListener('mouseenter', () => t.setAttribute('opacity', '0.65'));
        t.addEventListener('mouseleave', () => t.setAttribute('opacity', '1'));
        const pick = () => {
          root.querySelectorAll('text').forEach((x) => x.classList.remove('lg-svg-picked'));
          t.classList.add('lg-svg-picked');
          if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, it.name, [{ name: '金额', value: it.value }], opts.ctx, t);
          else dashToast(`${it.name}：${money(it.value)}`);
        };
        t.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
        t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
        root.appendChild(t);
      });
      return root;
    }

    /* ---------------- 看板：按原有平台仪表盘配置渲染（不硬编码版式） ---------------- */
    let boardList = null;
    let boardId = null;
    let boardSwapFade = false;
    /* ===== PageMotion V3：内容层编排（只负责变化本身）=====
       V3 只做五件事：
         · reveal(target,{duration:200,distance:8})       首次/详情/空错态的内容层整体到达；
         · handoffNow(host, skel, {duration:200})          首次骨架原位淡出（无 hold、无 plan）；
         · rollDigits(4 个白名单, {mode:'initial'|'change', duration, from})  数字单步滚动；
         · drawCharts(root, {mode:'initial'|'change'|'local', key})           首屏同批 / 变化 / 懒画；
         · slowHint(host,{delay:500,text,spinner:true})    >500ms 的克制等待反馈。
       不再有 plan / __flPlan / arrive / handoff(V2) / sweep / hold / 整页 opacity 交叉。 */
    const pmStandalone = !(root && root.closest && root.closest('#viewLedger'));
    const pmPageId = pmStandalone ? 'ledger-standalone' : 'ledger';
    let pmPaintedOnce = false;          // 本实例是否已经画过真实看板（决定首次/刷新/局部）
    let pmCurrentMode = 'initial';      // initial | refresh | local
    let pmChartBuilding = false;        // 建卡期间不让 armHoverResize 的预排绘制提前跑
    let pmArriveHandle = null;          // reveal 句柄
    let pmHandoffHandle = null;         // handoffNow 句柄
    let pmChartBatch = null;            // 批量绘制收集器（null = 非批量）
    let pmChartKeySeq = 0;
    let pmChartBatchSeq = 0;

    function pmGet() {
      try { return (window.PageMotion && typeof window.PageMotion === 'object') ? window.PageMotion : null; } catch (_) { return null; }
    }
    function pmSet(node, name, val) {
      try { if (node && node.setAttribute) node.setAttribute(name, val == null ? '' : String(val)); } catch (_) {}
    }
    function pmPrefs() {
      const P = pmGet();
      try {
        if (P && typeof P.prefs === 'function') return P.prefs() || {};
        if (P && P.prefs && typeof P.prefs === 'object') return P.prefs;
      } catch (_) {}
      return {};
    }
    function pmIsReduced() {
      if (motionReduced()) return true;
      const pf = pmPrefs();
      return !!(pf.reduced || pf.reduce || pf.fx === 'reduced' || pf.mode === 'reduced');
    }
    function pmIsLite() {
      const pf = pmPrefs();
      return !!(pf.lite || pf.fx === 'lite' || pf.tier === 'lite');
    }
    function pmChartModeNow() { return pmCurrentMode === 'initial' ? 'initial' : (pmCurrentMode === 'refresh' ? 'change' : 'local'); }

    /* ---------- 视口/滚动上下文（一律以看板页内滚动容器 scrollRoot 为准） ---------- */
    const vpApi = {
      bounds() {
        const el = scrollRoot && scrollRoot.isConnected ? scrollRoot : null;
        if (el) {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, height: (r.height || el.clientHeight || 844), width: (r.width || el.clientWidth || (Number(window.innerWidth) || 390)) };
        }
        const vh = Number(window.innerHeight) || (document.documentElement && document.documentElement.clientHeight) || 900;
        const vw = Number(window.innerWidth) || (document.documentElement && document.documentElement.clientWidth) || 390;
        return { top: 0, bottom: vh, height: vh, width: vw };
      },
      inView(el, margin) {
        if (!el || !el.isConnected) return false;
        if (el.closest && el.closest('[hidden], template')) return false;
        try {
          const r = el.getBoundingClientRect();
          const vp = this.bounds();
          const m = Number(margin) || 0;
          const vw = Number(window.innerWidth) || (document.documentElement && document.documentElement.clientWidth) || 0;
          /* 悬停预挂载时看板整页还在轨道右侧（横向屏外）：纵向看起来在视口内也不算可见，避免离屏先跑图标/滚数。 */
          if (vw > 0 && (r.right <= 1 || r.left >= vw - 1)) return false;
          return r.width > 0 && r.height > 0 && r.bottom > vp.top - m && r.top < vp.bottom + m;
        } catch (_) { return false; }
      },
    };

    /* ---------- 数字：只有首屏 4 个关键指标（按标题语义匹配，不看位置前 N） ---------- */
    const PM_NUM_RE = /^[¥￥$]?-?\d[\d,]*(?:\.\d+)?(?:%|笔|项|天|次|人|条|个|件|张|份|小时)?$/;
    const PM_KEY_STATS = [
      ['income', '全年收入'],
      ['handover', '全年上交入账'],
      ['amount', '全年报销金额'],
      ['count', '全年报销笔数'],
    ];
    /* key -> 上一次真实终值文本。只记录这 4 个；其它指标/年度卡/实时指标永不入账、永不滚。 */
    const digitPrev = new Map();
    let digitHandle = null;
    function pmNumTextOf(node) {
      if (!node) return '';
      return String(node.textContent == null ? '' : node.textContent).trim();
    }
    function pmIsNumText(raw) {
      const t = String(raw || '').trim();
      if (!t || t === '—' || t === '-' || /暂无数据|待接|读取失败|^正在/.test(t)) return false;
      return PM_NUM_RE.test(t);
    }
    function statKeyOfTitle(title) {
      const t = String(title || '').replace(/\s+/g, '');
      if (!t) return '';
      for (const [key, label] of PM_KEY_STATS) { if (t.indexOf(label) >= 0) return key; }
      return '';
    }
    /* 语义标记：给每张命中的指标卡/数值节点加上 data-lg-key；不改变卡片内容 */
    function markKeyDigitNodes() {
      const out = [];
      if (!charts) return out;
      try {
        charts.querySelectorAll('.lg-bstat').forEach((card) => {
          const bt = card.querySelector('.bt');
          const bv = card.querySelector('.bv');
          if (!bt || !bv) return;
          const key = statKeyOfTitle(bt.textContent);
          if (!key) return;
          bv.setAttribute('data-lg-key', key);
          card.setAttribute('data-lg-key', key);
          out.push(bv);
        });
      } catch (_) {}
      return out;
    }
    /* 首屏可见：真实有布局、非隐藏/模板、且落在 scrollRoot 的纵向视口里有实际交集 */
    function pmDigitVisible(bv) {
      if (!bv || !bv.isConnected) return false;
      try {
        if (bv.closest('[hidden], template, .lg-empty-state, .lg-error-state')) return false;
        let n = bv;
        while (n && n !== document.body) {
          const cs = window.getComputedStyle(n);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          n = n.parentElement;
        }
        const r = bv.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) return false;
        const vw = Number(window.innerWidth) || (document.documentElement && document.documentElement.clientWidth) || 0;
        if (vw > 0 && (r.right <= 1 || r.left >= vw - 1)) return false;
        const vp = vpApi.bounds();
        return r.bottom > vp.top + 2 && r.top < vp.bottom - 2;
      } catch (_) { return false; }
    }
    function finishDigits() {
      const P = pmGet();
      try { if (P && typeof P.finishDigits === 'function') P.finishDigits(root || undefined); } catch (_) {}
      try { if (digitHandle && typeof digitHandle.finish === 'function') digitHandle.finish(); } catch (_) {}
      digitHandle = null;
    }
    /* 在真实内容已落 DOM 后调用：只对语义命中的 4 个里「真在首屏可见」的节点滚动。
       mode='initial'：只有从未记录过的 key 才滚（首次）；mode='change'：只滚旧值→新值不同的 key。
       返回本次参与滚动的节点数（诊断用）。调用后 digitPrev 立即更新为新终值。 */
    function pmRollKeyDigits(mode) {
      if (!charts) return 0;
      const P = pmGet();
      const nodes = [];
      const fromList = [];
      try {
        charts.querySelectorAll('.lg-bstat .bv[data-lg-key]').forEach((bv) => {
          const key = bv.getAttribute('data-lg-key') || '';
          if (!key) return;
          const txt = pmNumTextOf(bv);
          if (!pmIsNumText(txt)) { digitPrev.set(key, txt); return; }
          const prev = digitPrev.has(key) ? digitPrev.get(key) : null;
          const isNew = prev == null;
          const changed = !isNew && prev !== txt;
          digitPrev.set(key, txt);
          if (mode === 'initial') { if (!isNew) return; }
          else if (!changed) return;
          if (!pmDigitVisible(bv)) return;     // 屏外/隐藏的其余白名单：直接终值、不滚
          nodes.push(bv);
          fromList.push(isNew ? null : prev);
        });
      } catch (_) { return 0; }
      if (!nodes.length) return 0;
      if (!P || typeof P.rollDigits !== 'function') { nodes.forEach((n) => pmSet(n, 'data-pmd-state', 'done')); return 0; }
      let ret = null;
      try {
        if (mode === 'initial') ret = P.rollDigits(nodes, { mode: 'initial', duration: 330 });
        else ret = P.rollDigits(nodes, { mode: 'change', duration: 200, from: fromList });
      } catch (_) { ret = null; }
      digitHandle = ret || null;
      return nodes.length;
    }

    /* ---------- 图表：首屏同批 / 变化 / 懒画 ---------- */
    function pmDrawOneCanvas(canvas, mode, key) {
      const P = pmGet();
      if (!P || typeof P.drawCharts !== 'function') return null;
      let h = null;
      try { h = P.drawCharts(canvas, { mode: mode, key: key }); } catch (_) { h = null; }
      return h;
    }
    function pmChartAnimMs(mode) { return mode === 'initial' ? 400 : (mode === 'change' ? 220 : 160); }
    /* 图表真的画进 canvas 之后的唯一入口：首画（新节点）才进入动画；resize/RO 回声重画直接终态、不替换节点、不重播 */
    function pmChartPainted(cell, canvas) {
      if (!cell || !canvas) return;
      let hasArt = false;
      try { hasArt = canvas.childElementCount > 0; } catch (_) { hasArt = false; }
      if (!hasArt) return;
      const first = !cell.__pmChartDone;
      cell.__pmChartDone = true;
      cell.__pmChartDoneAt = nowMs();
      cell.__pmRetryCount = 0;
      if (!first) { try { cell.__pmChartRepaintAt = nowMs(); } catch (_) {} return; }
      const key0 = String(cell.dataset.blockId || cell.dataset.type || 'chart');
      if (pmChartBatch) { pmChartBatch.push({ cell: cell, canvas: canvas }); return; }
      /* 懒画/滚动入视口的图：不管当前页面场景，只做这一张的局部轻画 */
      const mode = cell.__pmLazy ? 'local' : pmChartModeNow();
      const key = (mode === 'initial' ? 'first:' : 'chart:') + key0 + ':' + (++pmChartKeySeq);
      pmDrawOneCanvas(canvas, mode, key);
      cell.__pmChartAnimEndAt = nowMs() + pmChartAnimMs(mode) + 90;
      cell.__pmChartKey = key;
    }
    function pmFlushChartBatch(items, mode, key) {
      if (!items || !items.length) return null;
      const P = pmGet();
      if (!P || typeof P.drawCharts !== 'function') return null;
      let h = null;
      try { h = P.drawCharts(charts, { mode: mode, key: key }); } catch (_) { h = null; }
      items.forEach((it) => {
        try { if (it.cell) { it.cell.__pmChartAnimEndAt = nowMs() + pmChartAnimMs(mode) + 90; it.cell.__pmChartKey = key; it.cell.__pmLazy = false; } } catch (_) {}
      });
      return h;
    }
    /* 只画真正与 scrollRoot 视口相交的未画图卡（不画 vh+620 的“近屏”屏外图）；同一批一次 drawCharts 并行 */
    function pmPaintVisibleBatch(mode) {
      if (!charts || !charts.isConnected) return null;
      const m = mode || pmChartModeNow();
      const batch = [];
      pmChartBatch = batch;
      try {
        charts.querySelectorAll('.lg-b.lg-bchart').forEach((cell) => {
          if (!cell.__paintChart || !cell.isConnected || cell.__pmChartDone) return;
          if (cell.closest && cell.closest('[hidden]')) return;
          if (!pmChartTrulyVisible(cell)) return;
          cell.__pmLazy = false;
          try { paintOneCell(cell); } catch (_) {}
        });
      } finally { pmChartBatch = null; }
      if (!batch.length) return null;
      return pmFlushChartBatch(batch, m, 'batch:' + (++pmChartBatchSeq) + ':' + m);
    }
    /* 兼容旧名：刷新的“近屏”绘制已收窄为真正视口内 */
    function pmKickChartsNear() { return pmPaintVisibleBatch(pmChartModeNow()); }

    /* 真正与视口相交（不是 rootMargin 预取区）才允许自动懒画 */
    function pmChartTrulyVisible(cell) { return vpApi.inView(cell, 0); }

    let pmLazyScanRaf = 0;
    const PM_WATCH_MS = 400;
    const PM_WATCH_MAX_TICKS = 18;
    let pmWatchTimer = 0;
    let pmWatchTicks = 0;
    let pmSettleTimer = 0;
    function pmChartNeedsPaint(cell) {
      if (!cell || !cell.isConnected || !cell.__paintChart) return false;
      if (cell.__pmChartDone) return false;
      const canvas = cell.querySelector('.lg-canvas');
      if (!canvas) return false;
      return canvas.childElementCount === 0;
    }
    function pmPaintWatchTick() {
      pmWatchTimer = 0;
      if (document.visibilityState === 'hidden') { pmWatchTicks = 0; return; }
      let pending = 0;
      try {
        if (!charts || !charts.isConnected) { pmWatchTicks = 0; return; }
        charts.querySelectorAll('.lg-b.lg-bchart').forEach((cell) => {
          if (!pmChartNeedsPaint(cell)) return;
          if (!pmChartTrulyVisible(cell)) return;
          pending++;
          try { cell.__pmLazy = true; scheduleChartPaint(cell); } catch (_) {}
        });
      } catch (_) { pending = 0; }
      if (pending > 0 && pmWatchTicks < PM_WATCH_MAX_TICKS) {
        pmWatchTicks++;
        pmWatchTimer = setTimeout(pmPaintWatchTick, PM_WATCH_MS);
      } else if (!pending) pmWatchTicks = 0;
    }
    function pmStartPaintWatch(reason, fresh) {
      pmWatchTicks = 0;
      if (fresh) {
        try {
          if (charts && charts.isConnected) charts.querySelectorAll('.lg-b.lg-bchart').forEach((cell) => { if (pmChartNeedsPaint(cell)) cell.__pmRetryCount = 0; });
        } catch (_) {}
      }
      if (pmWatchTimer) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pmWatchTimer = setTimeout(pmPaintWatchTick, reason === 'settle' ? 60 : PM_WATCH_MS);
    }
    function pmScheduleSettleScan() {
      if (pmSettleTimer) clearTimeout(pmSettleTimer);
      pmSettleTimer = setTimeout(() => {
        pmSettleTimer = 0;
        try { pmScanVisibleLazyCharts(); } catch (_) {}
        pmStartPaintWatch('settle', true);
      }, 140);
    }
    function pmScanVisibleLazyCharts() {
      if (!charts || !charts.isConnected) return;
      if (!rootVisible()) return;       // 隐藏页/切走页不做无谓补画
      let pending = 0;
      charts.querySelectorAll('.lg-b.lg-bchart').forEach((cell) => {
        if (!cell.__paintChart || cell.__pmChartDone) return;
        if (!pmChartTrulyVisible(cell)) return;
        try { cell.__pmLazy = true; cell.__pmDeferredLazy = false; } catch (_) {}
        pending++;
        scheduleChartPaint(cell);
      });
      if (pending) pmStartPaintWatch('scan');
    }
    function pmScheduleLazyScan() {
      pmScheduleSettleScan();
      if (pmLazyScanRaf) return;
      const raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
      pmLazyScanRaf = raf(() => {
        pmLazyScanRaf = 0;
        try { pmScanVisibleLazyCharts(); } catch (_) {}
      });
    }
    let pmScrollBound = scrollRoot || window;
    try { pmScrollBound.addEventListener('scroll', pmScheduleLazyScan, { passive: true }); } catch (_) {}
    try {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        try { pmScanVisibleLazyCharts(); } catch (_) {}
        pmStartPaintWatch('visible', true);
      });
    } catch (_) {}
    try { window.addEventListener('pageshow', () => { try { pmScanVisibleLazyCharts(); } catch (_) {} pmStartPaintWatch('pageshow', true); }); } catch (_) {}
    try { window.addEventListener('focus', () => { try { pmScanVisibleLazyCharts(); } catch (_) {} pmStartPaintWatch('focus', false); }); } catch (_) {}
    try { window.addEventListener('orientationchange', pmScheduleSettleScan); } catch (_) {}
    try { document.addEventListener('resume', () => { try { pmScanVisibleLazyCharts(); } catch (_) {} pmStartPaintWatch('resume', true); }); } catch (_) {}
    try { document.addEventListener('freeze', () => { if (pmWatchTimer) { clearTimeout(pmWatchTimer); pmWatchTimer = 0; } pmWatchTicks = 0; }); } catch (_) {}

    /* ---------- 详情/浮层（只短内容 reveal/fade，不整页、不滚数字） ---------- */
    function pmDetailEnter(box, key) {
      const P = pmGet();
      if (!box || !P) return null;
      if (typeof P.reveal === 'function') {
        try { return P.reveal(box, { duration: pmIsReduced() ? 120 : 240, distance: 0 }) || null; } catch (_) { return null; }
      }
      try { if (typeof P.fade === 'function') return P.fade(box, { mode: 'local' }) || null; } catch (_) {}
      return null;
    }
    function pmDetailNumbers(box, plan, key) { return null; }
    function pmSoftFade(node) {
      if (!node) return;
      const P = pmGet();
      if (!P) return;
      try {
        if (typeof P.reveal === 'function') { P.reveal(node, { duration: pmIsReduced() ? 120 : 160, distance: pmIsReduced() ? 0 : 4 }); return; }
      } catch (_) {}
      try { if (typeof P.fade === 'function') P.fade(node, { mode: 'local' }); } catch (_) {}
    }
    function pmDetailDraw(box, plan, key) {
      if (!box) return;
      const P = pmGet();
      if (!P || typeof P.drawCharts !== 'function') return;
      const host = box.querySelector('.lg-full-chart');
      if (!host) return;
      try {
        if (!host.querySelector('[data-pm-chart],[data-pm-draw],[data-pm-grow],[data-pm-soft]')) {
          const child = host.firstElementChild;
          if (child && child.setAttribute) {
            if (child.tagName === 'svg') child.setAttribute('data-pm-chart', 'detail');
            else if (!/^(TABLE|THEAD|TBODY|TFOOT|TR|TD|TH)$/.test(child.tagName || '') && !child.classList.contains('lg-viewtbl')) child.setAttribute('data-pm-soft', 'detail');
          }
        }
      } catch (_) {}
      try { P.drawCharts(host, { mode: 'local', key: key || 'ledger-detail-chart' }); } catch (_) {}
    }

    /* ---------- 等待反馈：500ms 轻提示 + 2s 原位重试/暂未更新 ---------- */
    let slowLayer = null;
    function pmSlowHost() {
      /* 固定位置：body 级 fixed 的零高层（不受轨道 transform / 页内滚动容器影响）。
         只在看板加载等待期间存在；成功/失败/取消或离开看板（setActive(false)）立即 done() 移除。 */
      if (!slowLayer || !slowLayer.isConnected) {
        slowLayer = el('div', 'lg-slow-layer');
        slowLayer.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:0;pointer-events:none;z-index:65';
        document.body.appendChild(slowLayer);
      }
      return slowLayer;
    }
    let waitCtx = null;
    function waitStart(kind) {
      waitEnd();
      const had = kind !== 'initial';
      const ctx = { hint: null, deepTimer: 0, had: had, deep: false };
      /* 悬停预挂载（active=false）只在后台取数/画结构：不加 body 级 fixed 等待提示，也不排 2s 的慢加载降级定时器，
         避免用户还在报销页却看到「正在载入看板图表…」。真正进入看板后的加载仍走完整提示。 */
      if (!isActive()) { waitCtx = ctx; return ctx; }
      const P = pmGet();
      if (P && typeof P.slowHint === 'function') {
        try { ctx.hint = P.slowHint(pmSlowHost(), { delay: 500, text: '正在载入看板图表…', spinner: true }) || null; } catch (_) { ctx.hint = null; }
      }
      ctx.deepTimer = setTimeout(() => {
        if (waitCtx !== ctx) return;
        ctx.deep = true;
        if (ctx.hint) {
          try { if (typeof ctx.hint.done === 'function') ctx.hint.done(); else if (ctx.hint.cancel) ctx.hint.cancel(); } catch (_) {}
          ctx.hint = null;
        }
        try {
          if (ctx.had) {
            showBoardNote('暂未更新 · 重试', { soft: true });
            setLgState('stale');
          } else {
            wrap.classList.add('lg-slow');
            if (!boardNoteHas('.lg-slow-actions')) {
              const box = el('div', 'lg-inline-note is-soft lg-slow-actions');
              box.setAttribute('role', 'status');
              box.appendChild(el('span', null, '加载较慢，请检查网络后重试'));
              const btn = el('button', 'lg-inline-retry', '重试');
              btn.type = 'button';
              btn.onclick = () => { if (btn.disabled) return; btn.disabled = true; btn.textContent = '正在重试…'; load({ cause: 'retry', force: true }); };
              box.appendChild(btn);
              boardNoteMount(box);
            }
            setLgState('skeleton', { stale: true });
          }
        } catch (_) {}
      }, 2000);
      waitCtx = ctx;
      return ctx;
    }
    function waitEnd() {
      const ctx = waitCtx; waitCtx = null;
      if (ctx) {
        if (ctx.deepTimer) clearTimeout(ctx.deepTimer);
        if (ctx.hint) { try { if (typeof ctx.hint.done === 'function') ctx.hint.done(); else if (ctx.hint.cancel) ctx.hint.cancel(); } catch (_) {} }
      }
      try { wrap.classList.remove('lg-slow'); } catch (_) {}
      try { boardNoteClear(); } catch (_) {}
    }
    function setLgState(state, extra) {
      const s = String(state || 'ready');
      try {
        wrap.setAttribute('data-lg-state', s);
        if (extra && extra.stale) wrap.setAttribute('data-lg-stale', '1');
        else if (s !== 'stale') wrap.removeAttribute('data-lg-stale');
        if (s === 'stale') wrap.setAttribute('data-lg-stale', '1');
        if (extra && extra.mode) wrap.setAttribute('data-lg-mode', extra.mode);
      } catch (_) {}
    }

    let boardQuery = '';
    let boardType = 'all';
    let pendingCardDrag = null;
    let dragState = null;
    let resizeState = null;
    let autoScrollRaf = 0;
    let reflowSeq = 0;
    let cardSelectionBound = false;
    /* 服务端是否允许改看板：/api/ledger/dashboard/meta 只有管理员能读；R3-4 起只有
       超级管理员（canEdit===true）才放开悬停编辑。admin 内部角色仍能读 meta（表单要 types/tables），
       但编辑入口全部收起。 */
    let boardEditable = false;
    let boardNoPassword = false;
    let boardEditableAsked = false;
    let boardReadonlyForRole = false;
    /* meta 只取一次：probeBoardEditable / ensureMeta（编辑器）/ 后挂编辑能力共用同一个 Promise 与缓存。
       无权限/失败一律 fail safe：boardEditable=false，只读渲染；绝不重发第二份 meta。 */
    let metaPromise = null;
    let metaBody = null;
    let metaDone = false;
    function fetchMetaOnce() {
      if (metaPromise) return metaPromise;
      boardEditableAsked = true;
      metaPromise = api('/api/ledger/dashboard/meta').catch(() => null).then((r) => {
        metaDone = true;
        if (r && r.status === 200 && r.body) {
          metaBody = r.body;
          boardEditable = r.body.canEdit === true;
          boardNoPassword = r.body.noPassword === true || r.body.isFia === true;
          boardReadonlyForRole = r.body.canEdit === false;
        }
        try {
          if (boardEditable) queueEditUpgrade();
          else updateReadonlyNote();
        } catch (_) {}
        return r;
      });
      return metaPromise;
    }
    async function probeBoardEditable() { await fetchMetaOnce(); return boardEditable; }

    /* 仅桌面端（宽屏 + 鼠标悬停 + 精准指针）开放看板低代码编辑；手机端纯浏览，不出现编辑框/手柄 */
    function isDesktopBoardEdit() {
      if (!window.matchMedia) return window.innerWidth >= 900;
      return window.matchMedia('(min-width:900px) and (hover:hover) and (pointer:fine)').matches;
    }

    /* 浏览态只对桌面端可编辑用户的指标卡 / 图表卡放开悬停蓝框、四角缩放与拖拽 */
    function hoverResizeEnabled() {
      return !!boardEditable && isDesktopBoardEdit();
    }

    function clearCardSelection(keep) {
      document.querySelectorAll('.lg-b.lg-card-sizing').forEach((c) => {
        if (c !== keep) c.classList.remove('lg-card-sizing');
      });
      if (!keep) hideSizeBadge();
    }

    function clearHoverPin() {
      document.querySelectorAll('.lg-b.lg-hoverable.lg-card-sizing').forEach((c) => c.classList.remove('lg-card-sizing'));
      hideSizeBadge();
    }

    /* 浏览态点六点：钉住 / 取消钉住尺寸提示框（悬停时手柄本来就出，钉住只是为了鼠标移开后还能看清宽高） */
    function toggleHoverPin(cell) {
      if (!cell || dragState || resizeState) return;
      const on = !cell.classList.contains('lg-card-sizing');
      clearHoverPin();
      if (!on) return;
      /* 浏览态平时不建尺寸提示框，钉住时才补上 */
      ensureCardResizeShell(cell);
      cell.classList.add('lg-card-sizing');
    }

    function bindCardSelectionOutside() {
      if (cardSelectionBound) return;
      cardSelectionBound = true;
      document.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.lg-b.lg-card-sizing')) clearHoverPin();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        clearHoverPin();
      });
    }

    function clearPendingCardDrag() {
      pendingCardDrag = null;
      document.removeEventListener('pointermove', maybeStartCardDrag);
    }

    function maybeStartCardDrag(e) {
      if (!pendingCardDrag) return;
      const p = pendingCardDrag;
      /* 触摸的系统滑动阈值约 8–10dp：门槛只留 5px 时，手指轻微抖动就会被判成"拖卡片"，
         卡片随即 remove() 掉，这一下的 click 永远不会派发（安卓上表现为"点了没反应"）。 */
      const slop = e.pointerType === 'touch' ? 12 : 5;
      if (Math.abs(e.clientX - p.x) < slop && Math.abs(e.clientY - p.y) < slop) return;
      clearPendingCardDrag();
      startCardDrag(e, p.cell, p.origin);
    }

    function boardGrids() {
      return [...document.querySelectorAll('.lg-board .lg-grid')].filter((g) => g.offsetParent !== null && g.getClientRects().length);
    }

    function gridAtPoint(x, y) {
      const hit = document.elementFromPoint(x, y);
      const hitGrid = hit && hit.closest && hit.closest('.lg-grid');
      if (hitGrid && hitGrid.closest('.lg-board')) return hitGrid;
      let best = null, bestD = Infinity;
      for (const g of boardGrids()) {
        const r = g.getBoundingClientRect();
        if (r.width < 40 || r.height < 20) continue;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const d = Math.hypot(dx, dy);
        if (d < bestD) { bestD = d; best = g; }
      }
      return best && bestD <= 180 ? best : null;
    }

    function startCardDrag(e, cell, origin) {
      if (dragState || !cell || !cell._lgBlock) return;
      if (!isDesktopBoardEdit()) return;
      /* 只有可编辑的指标卡 / 图表卡能整卡挪位 */
      if (!cell.classList.contains('lg-cardlive')) return;
      /* 由 pointermove 触发时 e.button 常为 -1，按 buttons 判断左键是否仍按着 */
      if (e.pointerType === 'mouse' && e.buttons != null && (e.buttons & 1) !== 1) return;
      const grid = cell.parentElement;
      if (!grid || !grid.classList.contains('lg-grid')) return;
      e.preventDefault();
      e.stopPropagation();
      clearPendingCardDrag();
      cell.classList.remove('lg-card-sizing');
      hideSizeBadge();
      const rect = cell.getBoundingClientRect();
      const block = cell._lgBlock;
      const ghost = cell.cloneNode(true);
      ghost.classList.remove('dragging-source', 'lg-card-sizing', 'lg-drag-settled');
      ghost.classList.add('lg-drag-ghost');
      ghost.style.display = 'block';
      ghost.style.gridColumn = '';
      ghost.style.gridRow = '';
      ghost.style.width = rect.width + 'px';
      ghost.style.height = rect.height + 'px';
      ghost.style.left = rect.left + 'px';
      ghost.style.top = rect.top + 'px';
      ghost.style.transform = 'translate3d(0,0,0) scale(1)';
      ghost.querySelectorAll('.lg-bools,.lg-bool.grip,.lg-bmore,.lg-btag,.lg-rs,.lg-rs-frame,.lg-rs-tip').forEach((x) => x.remove());
      ghost.querySelectorAll('button').forEach((b) => { b.tabIndex = -1; });
      const ph = el('div', 'lg-drop-slot');
      ph.style.gridColumn = getComputedStyle(cell).gridColumn;
      if (cell.classList.contains('lg-bchart')) ph.classList.add('lg-drop-slot-wide');
      ph.style.height = rect.height + 'px';
      const origNext = cell.nextSibling;
      dragState = {
        cell, grid, homeGrid: grid, targetGrid: grid, block, ghost, ph, origNext,
        startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY,
        offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top,
        ghostW: rect.width, ghostH: rect.height, origLeft: rect.left, origTop: rect.top,
        origIndex: [...grid.children].indexOf(cell), moved: false, outside: false,
        lastSlotAt: 0, autoDir: 0, autoSpeed: 0, pointerId: e.pointerId,
      };
      grid.insertBefore(ph, cell);
      cell.remove();
      document.body.appendChild(ghost);
      document.body.classList.add('lg-dragging');
      /* 起飞瞬间轻盈浮起：在空中形成明显悬浮感 */
      requestAnimationFrame(() => {
        if (!dragState || dragState.ghost !== ghost) return;
        ghost.classList.add('lg-drag-lifted');
        if (!dragState.moved) ghost.style.transform = 'translate3d(0,-3px,0) scale(1.028)';
      });
      document.addEventListener('pointermove', onCardDragMove, { passive: false });
      document.addEventListener('pointerup', endCardDrag, { once: true });
      document.addEventListener('pointercancel', endCardDrag, { once: true });
      try { (origin || e.target).setPointerCapture(e.pointerId); } catch (_) {}
    }

    function onCardDragMove(e) {
      if (!dragState || (e.pointerId != null && e.pointerId !== dragState.pointerId)) return;
      const d = dragState;
      if (!d.moved) {
        if (Math.abs(e.clientX - d.startX) < 3 && Math.abs(e.clientY - d.startY) < 3) return;
        d.moved = true;
      }
      if (e.cancelable) e.preventDefault();
      d.lastX = e.clientX; d.lastY = e.clientY;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      d.ghost.style.transform = `translate3d(${dx}px,${dy}px,0) scale(1.028)`;
      const target = gridAtPoint(e.clientX, e.clientY);
      if (target) {
        d.targetGrid = target;
        d.outside = false;
        d.ghost.classList.remove('lg-drag-outside');
        updateAutoScroll(e.clientY);
      } else {
        d.targetGrid = null;
        d.outside = true;
        d.ghost.classList.add('lg-drag-outside');
        d.autoSpeed = 0; d.autoDir = 0;
        cancelAnimationFrame(autoScrollRaf); autoScrollRaf = 0;
      }
      moveDropSlot(e.clientX, e.clientY, target);
    }

    /* 真实碰撞体积检测 + 滞回防抖：
       用悬浮卡片的实际包围盒与网格中其他卡片算重叠面积比例（>=26% 才视为真正碰撞），
       配合 70ms 防抖间隔，避免边缘擦碰导致卡片到处乱飞；确定插入槽位后用 FLIP 让相邻卡片平滑避让。 */
    function moveDropSlot(x, y, target) {
      const d = dragState;
      if (!d) return;
      const t = target === undefined ? gridAtPoint(x, y) : target;
      if (!t) { d.targetGrid = null; d.outside = true; return; }
      d.targetGrid = t;
      d.outside = false;
      const cards = [...t.children].filter((c) => c.classList.contains('lg-b') && !c.classList.contains('add') && c !== d.cell);
      if (!cards.length) {
        if (d.ph.parentElement !== t) {
          d.ph.remove();
          t.insertBefore(d.ph, t.firstChild);
        }
        return;
      }
      const gLeft = x - d.offsetX;
      const gTop = y - d.offsetY;
      const gRight = gLeft + d.ghostW;
      const gBottom = gTop + d.ghostH;
      const gCx = (gLeft + gRight) * 0.5;
      const gCy = (gTop + gBottom) * 0.5;
      const gArea = Math.max(1, d.ghostW * d.ghostH);

      /* 优先按真实包围盒重叠度找被碰撞的卡片 */
      let hitCard = null;
      let bestRatio = 0;
      for (const c of cards) {
        const r = c.getBoundingClientRect();
        const ow = Math.max(0, Math.min(gRight, r.right) - Math.max(gLeft, r.left));
        const oh = Math.max(0, Math.min(gBottom, r.bottom) - Math.max(gTop, r.top));
        if (!ow || !oh) continue;
        const rArea = Math.max(1, r.width * r.height);
        const ratio = (ow * oh) / Math.min(gArea, rArea);
        if (ratio > bestRatio) { bestRatio = ratio; hitCard = c; }
      }

      /* 如果悬浮卡片在网格空白处（比如拖到最后一行下方），回退到指针最近卡且距离合理 */
      let targetNode = null;
      if (hitCard && bestRatio >= 0.26) {
        const r = hitCard.getBoundingClientRect();
        const rCx = r.left + r.width * 0.5;
        const rCy = r.top + r.height * 0.5;
        /* 同行看左右中心穿越，跨行看上下中心穿越（带轻微滞回防抖） */
        const sameRow = Math.abs(gCy - rCy) < Math.max(r.height, d.ghostH) * 0.42;
        const after = sameRow ? (gCx > rCx) : (gCy > rCy);
        targetNode = after ? hitCard.nextSibling : hitCard;
      } else {
        /* 仅当指针落到网格尾部或头部明显区域时才调整，防止边缘抖动 */
        const tr = t.getBoundingClientRect();
        if (y > tr.bottom - 24) {
          targetNode = null; // 放到末尾
        } else if (y < tr.top + 18) {
          targetNode = cards[0];
        } else {
          return;
        }
      }

      if (targetNode === d.ph || (targetNode === d.ph.nextSibling && d.ph.parentElement === t)) return;
      if (targetNode === null && d.ph.parentElement === t && d.ph === t.lastElementChild) return;

      const now = Date.now();
      if (d.ph.parentElement === t && now - d.lastSlotAt < 70) return;
      d.lastSlotAt = now;

      const beforeRects = new Map(cards.map((c) => [c, c.getBoundingClientRect()]));
      if (d.ph.parentElement !== t) d.ph.remove();
      if (targetNode && targetNode.parentElement === t) t.insertBefore(d.ph, targetNode);
      else t.appendChild(d.ph);

      cards.forEach((c) => {
        const a = beforeRects.get(c);
        if (!a) return;
        const b = c.getBoundingClientRect();
        const ox = a.left - b.left, oy = a.top - b.top;
        if (Math.abs(ox) < 0.5 && Math.abs(oy) < 0.5) return;
        c.style.transition = 'none';
        c.style.transform = `translate3d(${ox.toFixed(1)}px,${oy.toFixed(1)}px,0)`;
        requestAnimationFrame(() => {
          c.style.transition = 'transform .22s cubic-bezier(.22,.9,.3,1)';
          c.style.transform = '';
          setTimeout(() => { c.style.transition = ''; c.style.transform = ''; }, 240);
        });
      });
    }

    function updateAutoScroll(y) {
      if (!dragState) return;
      const board = document.querySelector('.lg-board');
      if (board) {
        const br = board.getBoundingClientRect();
        if (y < br.top - 90 || y > br.bottom + 120) {
          dragState.autoDir = 0; dragState.autoSpeed = 0;
          cancelAnimationFrame(autoScrollRaf); autoScrollRaf = 0;
          return;
        }
      }
      const margin = 86;
      const vb = vpApi.bounds();
      let dir = 0, speed = 0;
      if (y < vb.top + margin) { dir = -1; speed = Math.min(14, Math.max(4, (vb.top + margin - y) / 6)); }
      else if (y > vb.bottom - margin) { dir = 1; speed = Math.min(14, Math.max(4, (y - (vb.bottom - margin)) / 6)); }
      dragState.autoDir = dir;
      dragState.autoSpeed = speed;
      if (speed && !autoScrollRaf) autoScrollRaf = requestAnimationFrame(autoScrollTick);
      if (!speed) { cancelAnimationFrame(autoScrollRaf); autoScrollRaf = 0; }
    }

    function autoScrollTick() {
      if (!dragState || !dragState.autoSpeed) { autoScrollRaf = 0; return; }
      const board = document.querySelector('.lg-board');
      const br = board && board.getBoundingClientRect();
      if (!br || dragState.lastY < br.top - 100 || dragState.lastY > br.bottom + 140) {
        dragState.autoSpeed = 0; dragState.autoDir = 0;
        autoScrollRaf = 0; return;
      }
      /* V3：看板拖拽自动滚动改滚当前 scrollRoot（无 scrollRoot 才回退 window） */
      const el = scrollEl();
      const dy = dragState.autoDir * dragState.autoSpeed;
      const before = el ? (Number(el.scrollTop) || 0) : (Number(window.scrollY) || 0);
      if (el) el.scrollTop = Math.max(0, before + dy);
      else window.scrollBy(0, dy);
      const after = el ? (Number(el.scrollTop) || 0) : (Number(window.scrollY) || 0);
      if (after !== before) moveDropSlot(dragState.lastX, dragState.lastY);
      autoScrollRaf = requestAnimationFrame(autoScrollTick);
    }

    function endCardDrag() {
      const d = dragState;
      if (!d) return;
      dragState = null;
      cancelAnimationFrame(autoScrollRaf); autoScrollRaf = 0;
      document.removeEventListener('pointermove', onCardDragMove);
      document.body.classList.remove('lg-dragging');
      const home = d.homeGrid;
      const target = d.targetGrid;
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion:reduce)').matches;

      /* 通用弹性落地：把悬浮 ghost 从当前空中坐标飞向落点 rect，再无缝换回真实卡片 */
      const flyAndCommit = (destRect, onLand) => {
        if (reduced || !d.moved || !destRect || !destRect.width) {
          d.ghost.remove();
          onLand();
          return;
        }
        const toX = destRect.left - d.origLeft;
        const toY = destRect.top - d.origTop;
        d.ghost.classList.add('lg-drag-landing');
        d.ghost.style.width = destRect.width + 'px';
        d.ghost.style.height = destRect.height + 'px';
        d.ghost.style.transform = `translate3d(${toX.toFixed(1)}px,${toY.toFixed(1)}px,0) scale(1)`;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          d.ghost.remove();
          onLand();
        };
        d.ghost.addEventListener('transitionend', finish, { once: true });
        setTimeout(finish, 260);
      };

      /* 没有落到任何板块：优雅飞回原位 */
      if (!target || d.outside) {
        if (d.ph.parentElement) d.ph.remove();
        d.cell.style.visibility = 'hidden';
        if (d.origNext && d.origNext.parentElement === home) home.insertBefore(d.cell, d.origNext);
        else home.appendChild(d.cell);
        const backRect = d.cell.getBoundingClientRect();
        flyAndCommit(backRect, () => {
          d.cell.style.visibility = '';
          if (d.moved) dashToast('没放到板块里，已回到原位');
        });
        return;
      }

      if (d.ph.parentElement !== target) {
        d.ph.remove();
        target.appendChild(d.ph);
      }
      const slotRect = d.ph.getBoundingClientRect();
      d.ph.classList.add('lg-drop-landing');
      flyAndCommit(slotRect, () => {
        if (d.ph.parentElement === target) target.insertBefore(d.cell, d.ph);
        else target.appendChild(d.cell);
        if (d.ph.parentElement) d.ph.remove();
        if (!d.moved) return;
        d.cell._lgSuppressClick = true;
        setTimeout(() => { d.cell._lgSuppressClick = false; }, 360);
        d.cell.classList.add('lg-drag-settled');
        setTimeout(() => d.cell.classList.remove('lg-drag-settled'), 300);
        const movedAcross = target !== home;
        const newIndex = [...target.children].indexOf(d.cell);
        if (movedAcross) persistCrossGrid(home, target, d.cell._lgBlock);
        else if (newIndex !== d.origIndex) persistGridOrder(target);
      });
    }

    /* ---------------- 卡片缩放：选中态边缘 / 角手柄 ---------------- */
    /* 服务端口径：w 夹 2–12、h 夹 1–8（ledger\api.js 的 patch/layout/add 一致）；
       行高按基线校准：指标卡 2 行 = 112px、图表 5 行 = 260px，故 56 / 52 每行。 */
    const RS_DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    const RS_LABEL = {
      n: '向上拖动调整高度', s: '向下拖动调整高度',
      e: '向右拖动调整宽度', w: '向左拖动调整宽度',
      ne: '拖动同时调整宽高', nw: '拖动同时调整宽高',
      se: '拖动同时调整宽高', sw: '拖动同时调整宽高',
    };
    const clampW = (v) => Math.max(2, Math.min(12, Math.round(Number(v) || 3)));
    const clampH = (v) => Math.max(1, Math.min(8, Math.round(Number(v) || 2)));
    const rowUnitOf = (cell) => (cell.classList.contains('lg-bchart') && !cell.classList.contains('lg-bstat') ? 52 : 56);

    /* 卡片内 UI（内容 / 六点 / 三点）跟随卡片体积缩放。
       基准 = 这张卡“上一次保存下来的尺寸”（base_pos），不是写死的 3 栅格 / 5 行：
       拖大再拖回原来的大小，比例必然回到 1.000，不会出现“放大以后点不动、缩不回去”。
       平方根保证宽高同时变化时不过分夸张。 */
    function cardBaseSize(cell) {
      const chart = cell.classList.contains('lg-bchart') && !cell.classList.contains('lg-bstat');
      const b = cell._lgBlock || {};
      const base = b.base_pos || b.position || b.pos || {};
      return {
        w: Math.max(1, Number(base.w) || (chart ? 6 : 3)),
        h: Math.max(1, Number(base.h) || (chart ? 5 : 2)),
      };
    }

    function cardUiScale(cell, w, h) {
      const base = cardBaseSize(cell);
      const cw = Number(w) || base.w;
      const ch = Number(h) || base.h;
      const mobile = window.matchMedia && window.matchMedia('(max-width:640px)').matches;
      /* 手机上 w=3–6 都是半宽、w≥7 才是整宽；按真实档位算，避免半宽加宽时手柄虚胖 */
      const fw = mobile
        ? (cell.hasAttribute('data-rwbig') ? 1.9 : Math.max(0.8, cw / base.w))
        : Math.max(0.3, cw / base.w);
      const fh = Math.max(0.3, ch / base.h);
      const ui = Math.max(0.72, Math.min(2, Math.sqrt(fw * fh)));
      /* 回到原始尺寸时给个 1.000 的精确值，避免 0.998 / 1.002 这种毛边 */
      return Math.abs(ui - 1) < 0.03 ? 1 : ui;
    }

    /* 六点 / 三点 / 手柄这套“外壳”不跟着内容等比放大（原有平台也是固定大小），
       只留 0.9–1.1 的轻微跟随，保证任何比例下都回到静止时的样子。 */
    function cardChromeScale(ui) {
      const s = Math.max(0.9, Math.min(1.1, ui));
      return Math.abs(s - 1) < 0.02 ? 1 : s;
    }

    function setCardUiScale(cell, w, h) {
      if (!cell) return;
      const sig = String(w) + 'x' + String(h);
      const ui = cardUiScale(cell, w, h);
      cell.style.setProperty('--lg-ui', ui.toFixed(3));
      cell.style.setProperty('--lg-cui', cardChromeScale(ui).toFixed(3));
      const body = cell.querySelector(':scope > .lg-rs-body');
      if (!body || !cell.classList.contains('lg-bstat')) return;
      /* 同一尺寸重复调用直接跳过：拖动时每个 pointermove 都会走到这里，量文字很贵 */
      const bt = body.querySelector('.bt'); const bv = body.querySelector('.bv');
      const textKey = sig + '|' + ((bt && bt.textContent) || '') + '|' + ((bv && bv.textContent) || '');
      if (cell.__uiKey === textKey) return;
      const cs = getComputedStyle(cell);
      const innerW = Math.max(80, cell.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0));
      let textW = cell.__uiTextW;
      if (!textW || cell.__uiTextSrc !== ((bt && bt.textContent) || '') + '|' + ((bv && bv.textContent) || '')) {
        const meter = document.createElement('canvas').getContext('2d');
        textW = Math.max(
          ...[bt, bv].filter(Boolean).map((n) => {
            const s = getComputedStyle(n);
            meter.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
            return meter.measureText((n.textContent || '').trim()).width || 0;
          }),
          0
        );
        cell.__uiTextW = textW;
        cell.__uiTextSrc = ((bt && bt.textContent) || '') + '|' + ((bv && bv.textContent) || '');
      }
      const fitByText = textW > 0 ? Math.min(2, innerW / textW) : ui;
      const bodyScale = Math.max(0.72, Math.min(ui, fitByText));
      /* 放大时先把布局盒缩回 1/bodyScale，再整体 scale 回卡片体积，
         这样标题和数值既跟着卡片变大，也不会越过卡片边界。 */
      const fit = bodyScale > 1 ? 1 / bodyScale : 1;
      body.style.width = (fit * 100).toFixed(3) + '%';
      body.style.height = (fit * 100).toFixed(3) + '%';
      body.style.transform = `scale(${bodyScale.toFixed(3)})`;
      cell.style.setProperty('--lg-body-scale', bodyScale.toFixed(3));
    }

    /* 宽度 / 高度变化让相邻卡片真实换位时，用 FLIP 把“旧位置 → 新位置”补成动画。
       当前被拖的卡片不做位移，避免和指针位置打架。 */
    function animateCardReflow(activeCell, mutate) {
      const seq = ++reflowSeq;
      const vb = vpApi.bounds();
      const cards = [];
      const before = new Map();
      /* 只给"屏幕上看得见"的卡片做排挤动画：屏幕外的卡跟着重排就行，不需要 FLIP，
         这样一次缩放要量的矩形从 60 个降到十几个，拖动明显更跟手 */
      document.querySelectorAll('.lg-board .lg-b').forEach((c) => {
        const r = c.getBoundingClientRect();
        if (!r.height) return;
        if (r.bottom < vb.top - 160 || r.top > vb.bottom + 160) return;
        cards.push(c);
        before.set(c, r);
        c.classList.remove('lg-reflowing');
        c.style.transition = 'none';
        c.style.transform = '';
      });
      /* 强制提交一次布局，避免量到上一条 transition 的中间值 */
      void document.body.offsetHeight;
      mutate();
      const moves = [];
      cards.forEach((c) => {
        const a = before.get(c);
        const b = c.getBoundingClientRect();
        if (!a || c === activeCell) return;
        const dx = a.left - b.left;
        const dy = a.top - b.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        moves.push({ c, dx, dy });
      });
      if (!moves.length) {
        if (seq === reflowSeq) cards.forEach((c) => { c.style.transition = ''; });
        return;
      }
      moves.forEach(({ c, dx, dy }) => {
        c.classList.add('lg-reflowing');
        c.style.transition = 'none';
        c.style.transform = `translate3d(${dx.toFixed(2)}px,${dy.toFixed(2)}px,0)`;
      });
      requestAnimationFrame(() => {
        if (seq !== reflowSeq) return;
        moves.forEach(({ c }) => {
          if (!document.body.contains(c)) return;
          c.style.transition = 'transform .24s cubic-bezier(.2,.8,.2,1)';
          c.style.transform = '';
        });
        setTimeout(() => {
          if (seq !== reflowSeq) return;
          cards.forEach((c) => {
            c.classList.remove('lg-reflowing');
            c.style.transition = '';
            c.style.transform = '';
          });
        }, 280);
      });
    }

    /* 把尺寸落到卡片上：宽走 --lg-rw（桌面 12 栅格 / 手机半宽整宽映射），高走定高像素。
       指标卡 2 行 = 112px，正好等于它现在的 min-height，所以在浏览态一上一定高，画面不会变。 */
    function applyCardSize(cell, w, h, opts) {
      const W = clampW(w); const H = clampH(h);
      const changed = cell.dataset.rw !== String(W) || cell.dataset.rh !== String(H);
      const commit = () => {
        cell.dataset.rw = String(W);
        cell.dataset.rh = String(H);
        cell.style.setProperty('--lg-rw', String(W));
        if (W >= 7) cell.setAttribute('data-rwbig', ''); else cell.removeAttribute('data-rwbig');
        /* 只有用户真改过宽度（和基线不同）才压过样式表按类型定的默认跨度，
           例如把折线图从半宽拖成整行；没改过的保持设计稿的默认跨度（折线/面积默认半宽）。 */
        if (userSizedWidth(cell)) cell.style.setProperty('grid-column', `span ${W}`, 'important');
        else cell.style.gridColumn = `span ${W}`;
        if (cell.classList.contains('lg-bstat')) {
          /* 指标卡：2 行 = 112px，正好是它原来的 min-height，静止画面不变。
             这里定的是 min-height 而不是 height —— 系统字号放大后标题 / 金额的行盒会变高，
             定高会把数字上下切掉一截（方案 3.3：禁止裁切关键金额）。改成"至少这么高、
             放不下就长高"：100% 字号时内容 68px < 可用 82px，卡片仍是 112px，画面不变；
             200% 字号时卡片随内容长到 ~130px，标题和金额都完整。 */
          cell.style.height = '';
          cell.style.minHeight = H * rowUnitOf(cell) + 'px';
        } else {
          /* 图表卡：没拖过高矮就继续按内容自适应（和旧版一样）；
             拖过之后按 ph 记住的真实像素高度定高，刷新回来高度不变 */
          const ph = chartPxHeight(cell);
          if (ph) {
            cell.style.height = ph + 'px';
            cell.style.minHeight = '0px';
          } else {
            cell.style.height = '';
            cell.style.minHeight = '';
            /* 从「定高」回到「按内容自适应」时，清掉画布的尺寸缓存：
               否则上次按卡片高度算出的画布高度（差几像素）会被 6px 阈值当成“没变”跳过重画，
               拖回原大小后卡片高度就停在 308 而不是 303。 */
            const cv = cell.querySelector('.lg-canvas');
            if (cv && cv.__size) cv.__size = { w: 0, h: 0 };
          }
        }
        if ((opts && opts.live) || userSized(cell)) {
          /* 浏览态里被用户改过尺寸的卡（以及正在拖动的过程中）：内容跟着卡片一起缩放，
             否则卡片拉大了里面还是原来的字号，看着就是空一大白。
             归一化基准是 base_pos，所以拖回原尺寸时比例刚好回到 1.000。 */
          setCardUiScale(cell, W, H);
        } else {
          /* 没动过尺寸的卡：和改造前完全一样（字号固定，只在真放不下时整体缩一点） */
          resetCardUiScale(cell);
          fitBodyToCard(cell);
        }
        scheduleChartPaint(cell);
      };
      if (opts && opts.reflow && changed) animateCardReflow(cell, commit);
      else commit();
      return { w: W, h: H };
    }

    /* 图表卡在浏览态的真实像素高度（用户拖过高矮之后由服务端记在 pos.ph 里） */
    function chartPxHeight(cell) {
      const p = (cell && cell._lgBlock && (cell._lgBlock.pos || cell._lgBlock.position)) || {};
      const ph = Number(p.ph);
      return Number.isFinite(ph) && ph > 0 ? ph : 0;
    }

    /* 用户有没有自己改过这张卡的尺寸：对比服务端给的基线（base_pos）和当前 pos。 */
    function userSized(cell) {
      const b = cell && cell._lgBlock;
      if (!b) return false;
      const base = b.base_pos || null;
      const cur = b.pos || b.position || {};
      if (!base) return false;
      return Number(base.w) !== Number(cur.w) || Number(base.h) !== Number(cur.h);
    }

    /* 恢复内容层到 1 倍（没改过尺寸的卡要和改造前逐像素一致） */
    function resetCardUiScale(cell) {
      if (!cell) return;
      cell.style.setProperty('--lg-ui', '1');
      cell.style.setProperty('--lg-cui', '1');
      delete cell.__uiKey;
      const body = cell.querySelector(':scope > .lg-rs-body');
      if (body) { body.style.width = ''; body.style.height = ''; body.style.transform = ''; }
    }

    /* 用户有没有自己改过这张卡的宽度：改过才允许压过样式表里按类型定的默认跨度
       （折线 / 面积图设计上是半宽）。 */
    function userSizedWidth(cell) {
      const b = cell && cell._lgBlock;
      if (!b) return false;
      const base = b.base_pos || null;
      const cur = b.pos || b.position || {};
      const bw = base ? Number(base.w) : NaN;
      const cw = Number(cur.w);
      if (!Number.isFinite(bw) || !Number.isFinite(cw)) return false;
      return bw !== cw;
    }

    /* 浏览态内容自适应：只缩不放，悬停 / 拖动时文字不会忽大忽小。
       用 scrollWidth 判真实溢出（Canvas 量字体在中文 / 字距下会偏大，会把本来放得下的金额误缩），
       正常卡片一律 scale=1，静止画面和老版逐像素一致；只有拖窄到真溢出才整体缩一点。 */
    function fitBodyToCard(cell) {
      if (!cell || !cell.classList.contains('lg-bstat')) return;
      const sig = (cell.dataset.rw || '') + 'x' + (cell.dataset.rh || '');
      if (cell.__fitSig === sig) return;   /* 尺寸没变就别再量一遍（拖动时每个 pointermove 都会进来） */
      cell.__fitSig = sig;
      const body = cell.querySelector(':scope > .lg-rs-body');
      if (!body) return;
      const items = [body.querySelector('.bt'), body.querySelector('.bv')].filter(Boolean);
      if (!items.length) return;
      /* 先回到 1 倍再量，避免上一次的 transform 参与判断 */
      body.style.width = ''; body.style.height = ''; body.style.transform = '';
      const need = Math.min(...items.map((n) => (
        n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 1 ? n.clientWidth / n.scrollWidth : 1
      )));
      if (!(need < 0.97)) return;
      const scale = Math.max(0.72, need);
      body.style.transformOrigin = 'top left';
      body.style.width = (100 / scale).toFixed(3) + '%';
      body.style.height = (100 / scale).toFixed(3) + '%';
      body.style.transform = `scale(${scale.toFixed(3)})`;
    }

    /* 图表按卡片可用高度整体等比缩小（transform 缩放，不变形、不裁半张图）
       画布刚插入时可能还没有真实布局（clientHeight=0），下一帧再补一次。 */
    function fitChartToCard(cell, retry) {
      if (!cell || !cell.classList.contains('lg-bchart')) return;
      /* 有画布的图表卡会按真实像素重画，不需要再靠 transform 缩放兜底 */
      if (cell.querySelector('.lg-canvas')) return;
      const run = () => {
        /* 只有"拖过高矮的图表卡"才需要把画布等比缩到卡内；没拖过的保持原样 */
        if (!chartPxHeight(cell)) return true;
        const body = cell.querySelector(':scope > .lg-rs-body');
        const svg = body && body.querySelector('svg');
        if (!body || !svg) return false;
        const wrap = svg.parentElement;
        if (!wrap) return false;
        /* 可用高度没变就别重算：不然拖宽时也会反复量 SVG、白白掉帧 */
        if (!retry && cell.__fitAvail === body.clientHeight) return true;
        cell.__fitAvail = body.clientHeight;
        const title = body.querySelector('.bt');
        const avail = body.clientHeight - (title ? title.offsetHeight + 10 : 0) - 2;
        if (avail <= 0) return false;
        /* 先还原再量自然高度：否则连续拖动时量到的是上一次缩放后的高度，
           会把 scale 算回 1，图表就会溢出卡片。 */
        wrap.style.transform = '';
        const natural = svg.getBoundingClientRect().height || 0;
        if (!natural) return false;
        const k = Math.min(1, Math.max(0.02, avail / natural));
        if (k < 0.995) {
          wrap.style.transformOrigin = 'top left';
          wrap.style.transform = `scale(${k.toFixed(3)})`;
        }
        return true;
      };
      if (run()) {
        /* 图表标题字号有 180ms 过渡；等它稳定后再按最终标题高度补算一次，
           否则刚缩高时标题还在变小，图表会按旧高度留多出一截。 */
        if (!retry) {
          clearTimeout(cell._fitTimer);
          cell._fitTimer = setTimeout(() => {
            cell._fitTimer = 0;
            if (chartPxHeight(cell)) fitChartToCard(cell, true);
          }, 210);
        }
        return;
      }
      requestAnimationFrame(() => { if (run()) return; setTimeout(run, 80); });
    }

    /* 缩放需要的 DOM：内容层 + 八个手柄 + 尺寸框 + 提示条。悬停拖和点六点钉住共用这一套。 */
    function ensureCardResizeShell(cell, opts) {
      if (!cell) return;
      const o = opts || {};
      if (!cell.querySelector(':scope > .lg-rs-body')) {
        const body = el('div', 'lg-rs-body');
        [...cell.childNodes].forEach((n) => {
          if (n.nodeType === 1 && (n.classList.contains('lg-bool') || n.classList.contains('lg-bools') || n.classList.contains('lg-rs') || n.classList.contains('lg-rs-frame') || n.classList.contains('lg-rs-tip'))) return;
          body.appendChild(n);
        });
        cell.insertBefore(body, cell.firstChild);
      }
      if (!cell.querySelector(':scope > .lg-rs')) {
        RS_DIRS.forEach((dir) => {
          const hd = el('div', 'lg-rs lg-rs-' + dir);
          hd.dataset.dir = dir;
          hd.setAttribute('role', 'separator');
          hd.setAttribute('aria-label', RS_LABEL[dir] || '拖动调整尺寸');
          hd.addEventListener('pointerdown', (e) => startResize(e, cell, dir));
          hd.addEventListener('click', (e) => e.stopPropagation());
          cell.appendChild(hd);
        });
      }
      /* 尺寸提示框只在"钉住"或编辑态才需要，浏览态按需再建，省掉每张卡两个节点 */
      if (o.frame === false) return;
      if (!cell.querySelector(':scope > .lg-rs-frame')) {
        const frame = el('div', 'lg-rs-frame');
        frame.setAttribute('aria-hidden', 'true');
        cell.appendChild(frame);
      }
      if (!cell.querySelector(':scope > .lg-rs-tip')) {
        const tip = el('div', 'lg-rs-tip');
        tip.setAttribute('aria-hidden', 'true');
        tip.appendChild(el('b', null, '可编辑尺寸'));
        tip.appendChild(el('span', null, '拖动边缘或四角'));
        cell.appendChild(tip);
      }
    }

    /* 悬停缩放：把卡片变成“鼠标一停就能拖大小”（指标卡 + 图表卡都算，文本块除外）。
       手柄平时是 display:none，由 CSS 在 :hover 时放出，所以页面静止时和现在一模一样。 */
    function armHoverResize(cell, block) {
      if (!cell || !block) return;
      if (!hoverResizeEnabled()) return;
      if (block.type === 'text' || cell.classList.contains('lg-bnote')) return;
      const p = block.pos || block.position || {};
      cell.classList.add('lg-hoverable', 'lg-resizable');
      ensureCardResizeShell(cell, { frame: false });
      applyCardSize(cell, p.w, p.h);
    }

    function sizeBadge() {
      let b = document.querySelector('.lg-rs-badge');
      if (!b) { b = el('div', 'lg-rs-badge'); b.setAttribute('aria-live', 'polite'); document.body.appendChild(b); }
      return b;
    }
    function showSizeBadge(x, y, w, h) {
      const b = sizeBadge();
      b.textContent = `宽 ${w} · 高 ${h}`;
      b.classList.add('on');
      const bw = b.offsetWidth || 96;
      const left = Math.max(8, Math.min(window.innerWidth - bw - 8, x + 14));
      const top = y + 18 + 26 > window.innerHeight ? y - 40 : y + 18;
      b.style.left = left + 'px';
      b.style.top = Math.max(8, top) + 'px';
    }
    function hideSizeBadge() {
      const b = document.querySelector('.lg-rs-badge');
      if (b) b.classList.remove('on');
    }

    /* 抽屉里的「宽（栅格）」「高（行）」跟随拖动实时变化 */
    function syncEditorSize(blockId, w, h) {
      const edEl = document.getElementById('lg-editor');
      if (!edEl || blockId == null) return;
      if (String(edEl.dataset.blockId || '') !== String(blockId)) return;
      const iw = edEl.querySelector('#ed-w');
      const ih = edEl.querySelector('#ed-h');
      if (iw) iw.value = String(w);
      if (ih) ih.value = String(h);
    }

    function startResize(e, cell, dir) {
      if (resizeState || dragState) return;
      if (!cell || !cell.classList.contains('lg-resizable')) return;
      /* 鼠标停在卡上就能直接拖，什么都不用点（手机上靠抽屉里的宽度 / 高度） */
      if (!hoverResizeEnabled()) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      cell.classList.add('lg-tip-dismissed');
      const grid = cell.parentElement;
      if (!grid || !grid.classList.contains('lg-grid')) return;
      e.preventDefault();
      e.stopPropagation();
      clearPendingCardDrag();
      const gw = grid.getBoundingClientRect().width;
      const cs = getComputedStyle(grid);
      const gap = parseFloat(cs.columnGap || cs.gap) || 8;
      /* 一栅格 = 列宽 + 间隙；手机两列时同样除以 12，手感与桌面一致 */
      const unit = Math.max(8, (gw + gap) / 12);
      const block = cell._lgBlock;
      const prevPos = Object.assign({}, (block && (block.pos || block.position)) || {});
      /* 起始宽度按"画面上实际占几栅格"算：折线 / 面积图样式表默认半宽（span 6），
         而 pos.w 里存的是 12，若直接拿 pos.w 当起点，一拖就会从 6 跳到 12。 */
      const rectW = cell.getBoundingClientRect().width;
      const spanNow = Math.round((rectW + gap) / unit);
      const w0 = clampW(spanNow || Number(cell.dataset.rw) || prevPos.w);
      const h0 = Number(cell.dataset.rh) || clampH(prevPos.h);
      const isChart = cell.classList.contains('lg-bchart') && !cell.classList.contains('lg-bstat');
      /* 只有真要改高度（拖上下边/角）时，才把"现在实际多高"记成 ph —— 这样一按下去卡片不会
         从 156px 突然变成 52×行数，松手后高度也能存住。
         注意：纯横向拖动绝不能种 ph，否则图表会被 fitChartToCard 按旧高度缩一次，
         表现就是"横向拉宽了但图表缩在左边、右边一大片空白"。 */
      const vertical = /[ns]/.test(dir);
      let ph0 = chartPxHeight(cell);
      if (isChart && !ph0 && vertical) {
        ph0 = Math.round(cell.getBoundingClientRect().height) || 0;
        if (block && ph0) block.pos = Object.assign({}, prevPos, { ph: ph0 });
      }
      resizeState = {
        cell, block, dir, unit, rowU: rowUnitOf(cell), isChart, ph0, prevPos,
        basePos: Object.assign({}, (block && block.base_pos) || {}),
        startX: e.clientX, startY: e.clientY, w0, h0, w: w0, h: h0,
        pointerId: e.pointerId, moved: false, changed: false,
        cursor: getComputedStyle(e.currentTarget || cell).cursor,
      };
      cell.classList.add('lg-resizing');
      document.body.classList.add('lg-resizing-body');
      document.body.style.cursor = resizeState.cursor || 'default';
      showSizeBadge(e.clientX, e.clientY, w0, h0);
      document.addEventListener('pointermove', onResizeMove, { passive: false });
      document.addEventListener('pointerup', endResize, { once: true });
      document.addEventListener('pointercancel', endResize, { once: true });
      try { (e.currentTarget || cell).setPointerCapture(e.pointerId); } catch (_) {}
    }

    function onResizeMove(e) {
      const s = resizeState;
      if (!s || (e.pointerId != null && e.pointerId !== s.pointerId)) return;
      if (e.cancelable) e.preventDefault();
      const dx = e.clientX - s.startX;
      const dy = e.clientY - s.startY;
      if (!s.moved) {
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
        s.moved = true;
      }
      /* 每个 pointermove 都重排整个看板会很卡：攒到下一帧只算一次，算的是最新位置 */
      s.pending = { x: e.clientX, y: e.clientY, dx, dy };
      if (s.frame) return;
      s.frame = requestAnimationFrame(() => {
        s.frame = 0;
        const st = resizeState;
        if (!st || st !== s || !s.pending) return;
        const { x, y, dx: mx, dy: my } = s.pending;
        let w = s.w0; let h = s.h0;
        if (/e/.test(s.dir)) w = s.w0 + Math.round(mx / s.unit);
        if (/w/.test(s.dir)) w = s.w0 - Math.round(mx / s.unit);
        if (/s/.test(s.dir)) h = s.h0 + Math.round(my / s.rowU);
        if (/n/.test(s.dir)) h = s.h0 - Math.round(my / s.rowU);
        /* 至少留 2 行（指标卡 112px / 图表卡约 104px），不然标题和数值挤成一团 */
        h = Math.max(2, h);
        /* 图表卡：高度按像素跟手（ph），行数只是陪算给抽屉用 */
        if (s.isChart && s.ph0) {
          let px = s.ph0;
          if (/s/.test(s.dir)) px = s.ph0 + my;
          if (/n/.test(s.dir)) px = s.ph0 - my;
          px = Math.max(120, Math.min(1600, px));
          if (s.block) s.block.pos = Object.assign({}, s.block.pos || {}, { ph: Math.round(px) });
          h = Math.max(2, Math.min(8, s.h0 + Math.round((px - s.ph0) / s.rowU)));
        }
        const r = applyCardSize(s.cell, w, h, { reflow: true, live: true });
        if (r.w !== s.w || r.h !== s.h) s.changed = true;
        s.w = r.w; s.h = r.h;
        showSizeBadge(x, y, r.w, r.h);
        syncEditorSize((s.block || {}).id, r.w, r.h);
      });
    }

    function endResize() {
      const s = resizeState;
      if (!s) return;
      resizeState = null;
      if (s.frame) { cancelAnimationFrame(s.frame); s.frame = 0; }
      document.removeEventListener('pointermove', onResizeMove);
      document.body.classList.remove('lg-resizing-body');
      document.body.style.cursor = '';
      s.cell.classList.remove('lg-resizing');
      hideSizeBadge();
      if (!s.moved || !s.changed) {
        /* 拖了一圈又落回原来的行数：把拖拽过程中跟手写进去的 ph 清掉，
           卡片回到「按内容自适应」，别留下一个隐形的固定像素高度 */
        const bp = s.block && s.block.pos;
        const bh = Number((s.basePos && s.basePos.h) || 0);
        if (s.isChart && bp && bp.ph && bh && Number(s.h) === bh) {
          const clean = Object.assign({}, bp); delete clean.ph;
          s.block.pos = clean;
          applyCardSize(s.cell, s.w, s.h);
        }
        return;
      }
      const block = s.block;
      if (!block) return;
      const p = block.pos || block.position || {};
      const position = {
        x: Math.max(0, Number(p.x) || 0),
        y: Math.max(0, Number(p.y) || 0),
        w: s.w,
        h: s.h,
      };
      /* 图表卡把真实像素高度一起存下来，刷新后高度不变 */
      if (s.ph0 && Number(p.ph) > 0) position.ph = Math.round(Number(p.ph));
      /* 拖回原位（高度回到基线行数）就把 ph 去掉，卡片回到按内容自适应 —— 这样"改回去"是真的回得去。
         注意要连 p 里的旧 ph 一起丢掉，否则 Object.assign 会把刚删掉的 ph 又带回来。 */
      const baseH = Number((s.basePos && s.basePos.h) || 0);
      const dropPh = s.isChart && baseH && Number(s.h) === baseH;
      const nextPos = Object.assign({}, p, position);
      if (dropPh) delete nextPos.ph;
      block.pos = nextPos;
      /* 松手的这一下按最终尺寸重算一次比例：拖回原大小要立刻回到 1.000，
         否则会停在拖动过程中的中间值（1.095 这种），看着就是「缩不回去」 */
      applyCardSize(s.cell, s.w, s.h);
      s.cell._lgSuppressClick = true;
      setTimeout(() => { s.cell._lgSuppressClick = false; }, 340);
      s.cell.classList.add('lg-drag-settled');
      setTimeout(() => s.cell.classList.remove('lg-drag-settled'), 260);
      const cell = s.cell;
      const before = { pos: s.prevPos || p, w: s.w0, h: s.h0 };
      editBoard({ op: 'layout', items: [{ id: block.id, position }] },
        { reload: false, silent: true, success: `尺寸已保存：宽 ${s.w} · 高 ${s.h}` }).then((okSaved) => {
          if (okSaved) return;
          /* 写库失败（例如不是管理员）：把卡片退回拖动前的大小，别让画面和服务器口径不一致 */
          block.pos = Object.assign({}, before.pos, { w: before.w, h: before.h });
          applyCardSize(cell, before.w, before.h, { reflow: true });
        });
    }

    function gridLayoutItems(grid, items, excludeBlock) {
      const section = grid.closest('.lg-sec');
      const cards = [...grid.children].filter((x) => x.classList.contains('lg-b') && !x.classList.contains('add'));
      const blocks = cards.map((c) => c._lgBlock).filter(Boolean);
      if (!blocks.length) return;
      /* 跨板块时，目标板块的基准位置要用原有区块计算，不能被来源卡的旧 y 拉回上一板块 */
      const ownerBlocks = excludeBlock ? blocks.filter((b) => b !== excludeBlock) : blocks;
      const minY = Math.min(...(ownerBlocks.length ? ownerBlocks : blocks).map((b) => Number((b.pos || {}).y) || 0));
      const head = section && section._lgHeadBlock;
      const headY = head && (head.pos || head.position) && Number.isFinite(Number((head.pos || head.position).y))
        ? Number((head.pos || head.position).y) : null;
      let base = headY != null ? Math.max(headY + 0.02, minY - 0.02) : minY - 0.02;
      if (base >= minY) base = minY - 0.02;
      blocks.forEach((b, i) => {
        const p = b.pos || {};
        const next = {
          x: Math.max(0, Math.min(12, Number(p.x) || 0)),
          y: Number((base + (i + 1) * 0.001).toFixed(4)),
          w: Math.max(2, Math.min(12, Number(p.w) || 3)),
          h: Math.max(1, Math.min(8, Number(p.h) || 2)),
        };
        b.pos = Object.assign({}, p, next);
        items.push({ id: b.id, position: next });
      });
    }

    function persistGridOrder(grid) {
      const items = [];
      gridLayoutItems(grid, items);
      if (items.length) editBoard({ op: 'layout', items }, { reload: false, silent: true, success: '顺序已保存' });
    }

    function persistCrossGrid(home, target, movedBlock) {
      const items = [];
      if (home && home !== target) gridLayoutItems(home, items);
      if (target) gridLayoutItems(target, items, movedBlock);
      if (items.length) editBoard({ op: 'layout', items }, { reload: false, silent: true, success: '已移动到该板块' });
    }

    /* 轻量弹窗：替代原生 prompt/confirm，避免浏览器拦截、黑框和阻塞感 */
    function openMiniDialog(opts) {
      const o = opts || {};
      return new Promise((resolve) => {
        document.querySelectorAll('.lg-mini').forEach((x) => x.remove());
        const wrap = el('div', 'lg-modal lg-mini');
        wrap.classList.add('lg');
        wrap.style.zIndex = '125';
        const sheet = el('div', 'lg-sheet');
        sheet.style.maxWidth = '400px';
        const head = el('div', 'lg-drawer-head');
        head.appendChild(el('b', null, o.title || ''));
        const x = el('button', 'lg-drawer-x', '✕'); x.type = 'button';
        head.appendChild(x);
        sheet.appendChild(head);
        let input = null;
        if (o.bodyText) {
          const p = el('div', null, o.bodyText);
          p.style.cssText = 'font-size:13px;color:#5d7468;line-height:1.65;margin:0 0 6px';
          sheet.appendChild(p);
        }
        if (o.label) {
          const lab = el('label', null, o.label);
          input = el('input');
          input.type = 'text';
          input.value = o.value || '';
          input.maxLength = 40;
          input.style.cssText = 'width:100%;height:38px;border:1px solid #e3e8e5;border-radius:9px;padding:0 10px;font-size:14px;margin-top:5px';
          lab.appendChild(input);
          sheet.appendChild(lab);
        }
        const actions = el('div');
        actions.style.cssText = 'display:flex;gap:8px;margin-top:16px';
        const cancel = el('button', 'lg-btn', '取消'); cancel.type = 'button';
        const ok = el('button', 'lg-btn primary', o.okText || '保存'); ok.type = 'button';
        if (o.danger) { ok.style.background = '#a83a24'; ok.style.borderColor = '#a83a24'; }
        actions.appendChild(cancel); actions.appendChild(ok);
        sheet.appendChild(actions);
        wrap.appendChild(sheet);
        let done = false;
        const finish = (v) => {
          if (done) return;
          done = true;
          document.removeEventListener('keydown', onKey);
          wrap.style.animation = 'lgDrawerFadeOut .16s ease both';
          setTimeout(() => { wrap.remove(); resolve(v); }, 150);
        };
        const submit = () => {
          if (o.label) {
            const v = String(input.value || '').trim();
            if (!v) { input.focus(); return; }
            finish(v);
          } else finish(true);
        };
        const onKey = (e) => {
          if (e.key === 'Escape') { e.preventDefault(); finish(null); }
          if (e.key === 'Enter' && o.label) { e.preventDefault(); submit(); }
          if (e.key === 'Enter' && !o.label) { e.preventDefault(); submit(); }
        };
        x.onclick = () => finish(null);
        cancel.onclick = () => finish(null);
        ok.onclick = submit;
        wrap.addEventListener('click', (e) => { if (e.target === wrap) finish(null); });
        document.addEventListener('keydown', onKey);
        document.body.appendChild(wrap);
        setTimeout(() => { if (input) { input.focus(); input.select(); } else ok.focus(); }, 40);
      });
    }

    async function deleteBlock(block) {
      if (!block) return;
      const yes = await openMiniDialog({
        title: '从看板删除？',
        bodyText: `「${block.name}」会从当前看板隐藏，源表数据不会被删除。`,
        okText: '删除',
        danger: true,
      });
      if (!yes) return;
      const body = boardCache && boardCache.body;
      let backup = null;
      if (body) {
        backup = JSON.parse(JSON.stringify(body));
        for (const sec of body.sections) {
          const i = (sec.blocks || []).findIndex((b) => b.id === block.id);
          if (i >= 0) sec.blocks.splice(i, 1);
        }
        paintBoard(body, { mode: 'local' });
      }
      const ok = await editBoard({ op: 'remove', id: block.id }, { reload: false, silent: true });
      if (ok) dashToast('已从看板移除', {
        undo: async () => {
          const back = await editBoard({ op: 'restore', id: block.id });
          if (back) dashToast('已恢复这张卡');
        },
      });
      else {
        if (backup) { boardCache.body = backup; paintBoard(backup, { mode: 'local' }); }
        dashToast('删除失败，已恢复');
      }
    }


    function stripMd(t) {
      return String(t || '')
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/#{2,6}\s*/g, '')
        .replace(/\*\*/g, '')
        .replace(/[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
        .replace(/[ \t]+\n/g, '\n')
        .trim();
    }

    /* 「表格视图」块的小表格。
       后端已经把记录取好放在 block.sample 里，这里只挑几列能看的画出来。
       列的挑选：优先单号、日期、金额、状态这类一眼能懂的，
       剩下的按原顺序补 —— 原有平台上这个块能显示多少列取决于卡片宽度，
       这里取前 4 列，卡片窄、展开后表格会重新排。 */
    const VIEW_PREFERRED = ['单号', '提交人', '完成时间', '金额', '应付', '申请状态', '状态'];

    function viewColumns(sample, limit) {
      const keys = [];
      for (const k of Object.keys(sample[0] || {})) {
        if (k.startsWith('_')) continue;
        keys.push(k);
      }
      const picked = [];
      for (const p of VIEW_PREFERRED) {
        const hit = keys.find((k) => k === p);
        if (hit && picked.length < limit && !picked.includes(hit)) picked.push(hit);
      }
      for (const k of keys) {
        if (picked.length >= limit) break;
        if (!picked.includes(k)) picked.push(k);
      }
      return picked;
    }

    function isMoneyCol(k) {
      return /金额|实付|应付|合计|结余|总额|单价|余额|支出/.test(String(k));
    }

    function statText(block) {
      const value = Number(block.value) || 0;
      const name = String(block.name || '');
      const cfg = block.config || {};
      const series = (cfg.series || [])[0] || {};
      const field = String(series.field_name || '');
      const fmt = String((cfg.number_format && cfg.number_format.formatName) || '');
      const precision = Number((cfg.number_format && cfg.number_format.precision));
      const isCount = /笔数|数量|件数|个数|次数|人数|天数|排名|时间/.test(name);
      const isRate = /进度|占比|比例|率$/.test(name) || /%$/.test(field);
      const moneyish = /金额|合计|支出|收入|结余|余额|报销|预支|备用金|采购|费用|核销|工资|预算/.test(name + ' ' + field);
      if (isRate) {
        const digits = Number.isFinite(precision) ? precision : 1;
        return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + '%';
      }
      if (isCount) {
        const digits = Number.isFinite(precision) ? precision : (Number.isInteger(value) ? 0 : 1);
        return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
      }
      if (fmt === 'digital' && !moneyish) {
        return value.toLocaleString('zh-CN', { maximumFractionDigits: 1 });
      }
      return money(value);
    }

    /* 旧 animateStatValue（≤640px 且 420ms 连续数值插值）已整体移除：
       数字落定统一由 PageMotion.rollNumbers 按页面 plan 的 digits 窗口逐位停轮接管，
       只在数据真实落 DOM 后启动；reduced / lite 由 PageMotion 直接给终态或短版。 */

    function viewTable(sample, block, limit, opts) {
      const cols = (opts && opts.cols && opts.cols.length) ? opts.cols : viewColumns(sample, limit || (block && block.__full ? 8 : 4));
      const table = el('table', 'lg-viewtbl');
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      for (const c of cols) htr.appendChild(el('th', '', c));
      thead.appendChild(htr);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (const row of sample) {
        const tr = document.createElement('tr');
        tr.tabIndex = 0;
        tr.setAttribute('role', 'button');
        tr.setAttribute('aria-label', '查看这条记录');
        tr.onclick = (e) => {
          e.stopPropagation();
          Array.from(tbody.children).forEach((x) => x.classList.remove('on'));
          tr.classList.add('on');
          const drawer = document.getElementById('lg-point');
          if (drawer) drawer.remove();
          openRecord(row);
        };
        tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const drawer = document.getElementById('lg-point'); if (drawer) drawer.remove(); openRecord(row); } };
        for (const c of cols) {
          const v = row[c];
          const td = el('td', isMoneyCol(c) ? 'num' : '');
          if (v == null || v === '') td.textContent = '—';
          else if (typeof v === 'number') td.textContent = money(v);
          else if (typeof v === 'boolean') td.textContent = v ? '是' : '否';
          else if (Array.isArray(v)) td.textContent = v.length ? String(v.length) + ' 项' : '—';
          else if (typeof v === 'object') td.textContent = '—';
          else {
            const s = String(v);
            // 日期只显示到日
            td.textContent = /^\d{4}-\d{2}-\d{2}T/.test(s) ? s.slice(0, 10) : s;
          }
          td.title = td.textContent;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    }

    /* 点中的数据点：先记"选的是哪一项"（供重画后重放），再上传统选中样式。
       sel 可选：{ kind:'bar'|'line'|'cline', i, si }；不传就是老行为（只加 class），
       漏斗/散点/雷达/词云这些仍走老路，行为与今天完全一致。 */
    function markPointPicked(node, sel) {
      if (!node) return;
      if (node.tagName === 'circle' && node.dataset && node.dataset.r0) {
        node.setAttribute('r', String(Number(node.dataset.r0) + 1.5));
      }
      node.classList.add('lg-svg-picked');
      if (node.tagName === 'rect') node.classList.add('lg-picked-bar');
      if (sel) { try { highlightChartPoint(node, sel); } catch (_) {} }
    }
    function clearPointPicked(root) {
      (root || document).querySelectorAll('.lg-svg-picked').forEach((n) => {
        n.classList.remove('lg-svg-picked');
        if (n.tagName === 'circle' && n.dataset && n.dataset.r0) n.setAttribute('r', n.dataset.r0);
      });
      try {
        const svgRoot = root && root.tagName === 'svg' ? root : (root && root.querySelector ? root.querySelector('svg') : null);
        if (svgRoot) hlClear(svgRoot);
        const cvs = svgRoot ? hlCanvasOf(svgRoot) : (root && root.closest ? root.closest('.lg-canvas') : null);
        if (cvs) cvs.__lgSel = null;
      } catch (_) {}
    }

    /* 只清"选中态"本身（选中类 + 饼图 __clear + 高亮层 + canvas.__lgSel），不碰摘要卡片。
       单独拆出来是为了给"用户主动关掉卡片"的路径复用：那条路上卡片已经/正在关，
       再走整条 clearChartSelection 会重复 closePointPop（虽然安全，但语义上更绕）。 */
    function clearChartSelectionDom(box) {
      const b = box || document;
      b.querySelectorAll('svg').forEach((s) => { if (s.__clear) s.__clear(); });
      b.querySelectorAll('svg').forEach((s) => { if (s.querySelector('.lg-hl-on,.lg-hl-dim,.lg-hl-halo,.lg-hl-guide,.lg-hl-dim-line')) hlClear(s); });
      b.querySelectorAll('.lg-svg-picked,.lg-pie-picked,.lg-pie-muted').forEach((x) => {
        x.classList.remove('lg-svg-picked', 'lg-pie-picked', 'lg-pie-muted');
        if (x.tagName === 'circle' && x.dataset && x.dataset.r0) x.setAttribute('r', x.dataset.r0);
      });
      b.querySelectorAll('.lg-rank-row.on,.lg-hbar-row.on,.lg-bar-row.on,.lg-viewtbl tbody tr.on,.lg-slegend .lg-lg.on,.lg-full-row.on').forEach((x) => {
        x.classList.remove('on');
        x.removeAttribute('aria-current');
      });
      b.querySelectorAll('.lg-canvas').forEach((c) => { if (c.__lgSel) { try { clearChartHighlight(c); } catch (_) {} } });
      b.querySelectorAll('.lg-hl-dim,.lg-hl-dim-line').forEach((n) => n.classList.remove('lg-hl-dim', 'lg-hl-dim-line'));
    }
    function closeChartPointWithin(root) {
      if ((pointPopAnchor && root.contains(pointPopAnchor)) || (pendingPointAnchor && root.contains(pendingPointAnchor))) closePointPop(true);
      clearChartSelectionDom(root);
    }
    /* 只保护可点绘图区：不碰标题、浮卡文字或焦点样式。 */
    function bindChartPlotInput(plot) {
      plot.style.userSelect = 'none';
      let down = null;
      plot.addEventListener('pointerdown', (e) => {
        down = e.pointerType === 'mouse' && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
      });
      plot.addEventListener('pointercancel', () => { down = null; });
      plot.addEventListener('click', (e) => {
        const start = down;
        down = null;
        if (e.detail && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 8) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }, true);
    }
    function clearChartSelection(root) {
      cancelPendingPoint();
      closePointPop(true);
      clearChartSelectionDom(root || document);
    }

    /* ===== 方案 A：数据点突出显示（上浮 + 贯穿光带 + 同类降饱和）=====
       设计约束（都在这里一次性锁住，各处 pick 只负责报"选中了哪一项"）：
         · 只用 SVG 属性 / transform / opacity / filter，不触发布局；
         · 高亮层 pointer-events:none，几何全部夹在图内（不越 viewBox、不压 y 轴刻度字）；
         · 摘要卡片是 body 级 fixed（z-index 130），高亮在 SVG 内 → 层级天然在卡片之下，盖不住它；
         · 「要突出哪一项」记在 canvas.__lgSel：图表卡重画会 canvas.innerHTML='' 重建全部数据节点，
           不记录意图就会丢高亮；canvas 元素本身不会被替换，所以这份状态能活过重画。 */
    const HL_NS = 'http://www.w3.org/2000/svg';
    function hlRootOf(node) {
      try {
        if (!node) return null;
        if (node.ownerSVGElement) return node.ownerSVGElement;
        if (node.tagName === 'svg') return node;
        return node.querySelector ? node.querySelector('svg') : null;
      } catch (_) { return null; }
    }
    function hlCanvasOf(node) {
      try { return node && node.closest ? node.closest('.lg-canvas') : null; } catch (_) { return null; }
    }
    function hlLayerOf(root) {
      if (!root || !root.children) return null;
      for (let i = 0; i < root.children.length; i++) {
        const c = root.children[i];
        if (c && c.classList && c.classList.contains('lg-hl-layer')) return c;
      }
      return null;
    }
    function hlLayer(root) {
      let g = hlLayerOf(root);
      if (!g) {
        g = document.createElementNS(HL_NS, 'g');
        g.setAttribute('class', 'lg-hl-layer');
        g.setAttribute('aria-hidden', 'true');
        g.style.pointerEvents = 'none';
        root.insertBefore(g, root.firstChild);   /* 光带垫在数据下面，不挡柱子和圆点 */
      }
      return g;
    }
    /* 清一遍：光带 / 光环 / 竖虚线 / 变淡 / 上浮包装全部还原（解包而不是 clone，节点身份与监听都留着） */
    function hlClear(root) {
      if (!root) return;
      const g = hlLayerOf(root);
      if (g) g.textContent = '';
      root.querySelectorAll('.lg-hl-dim,.lg-hl-dim-line').forEach((n) => n.classList.remove('lg-hl-dim', 'lg-hl-dim-line'));
      root.querySelectorAll('.lg-hl-on').forEach((n) => n.classList.remove('lg-hl-on'));
      /* 旧版上浮包装仍解包（节点/事件保持不变）。 */
      root.querySelectorAll('.lg-hl-lift').forEach((wrap) => {
        const p = wrap.parentNode;
        if (!p) return;
        while (wrap.firstChild) p.insertBefore(wrap.firstChild, wrap);
        p.removeChild(wrap);
      });
      root.querySelectorAll('[data-lg-bar],[data-lg-dot],[data-lg-point]').forEach((n) => n.removeAttribute('aria-selected'));
    }
    /* ===== 看板交互适老（R2）：柱选中绘制 = 对齐饼图：选中柱保留原色加绿色光晕，其余柱盖白色蒙版 =====
       规则：选中柱 .lg-hl-on、其它柱 .lg-hl-dim，全部由 CSS 表达（不覆盖 fill、不改 rect 的
       x/y/width/height，不上浮/拉宽/贯穿光带/柱顶对勾/品牌绿填充）。 */
    function hlBarRestore(root) {
      if (!root) return;
      root.querySelectorAll('[data-lg-bar].lg-hl-on,[data-lg-bar].lg-hl-dim').forEach((n) => {
        n.classList.remove('lg-hl-on', 'lg-hl-dim');
        n.removeAttribute('aria-selected');
      });
    }
    function hlBarSelect(root, rect, W, H) {
      if (!root) return;
      hlBarRestore(root);
      if (!rect) return;
      root.querySelectorAll('[data-lg-bar]').forEach((n) => {
        if (n === rect) { n.classList.add('lg-hl-on'); n.setAttribute('aria-selected', 'true'); }
        else n.classList.add('lg-hl-dim');
      });
    }
    function highlightChartPoint(node, sel) {
      const canvas = hlCanvasOf(node);
      const root = hlRootOf(node);
      if (!root || !sel) return;
      if (canvas) {
        if (canvas.__lgSel) hlClear(root);
        canvas.__lgSel = sel;
      } else {
        /* 看板交互适老（R2）：全屏详情 #lg-full 的图没有 .lg-canvas，原来这里直接 return（柱点击只有白描边）。
           无 canvas 时也按同一份 root.__lgPaint 画选中层；换选前先 hlClear，关闭浮卡由 clearChartSelectionDom 清。 */
        hlClear(root);
      }
      try { if (typeof root.__lgPaint === 'function') root.__lgPaint(sel); } catch (_) {}
    }
    function clearChartHighlight(canvas) {
      if (!canvas) return;
      const root = canvas.querySelector('svg');
      if (root) hlClear(root);
      canvas.querySelectorAll('.lg-hl-dim,.lg-hl-dim-line').forEach((n) => n.classList.remove('lg-hl-dim', 'lg-hl-dim-line'));
      /* R2：无论 .on 是否已先被外层清掉，都把行选中状态（.on + aria-current）清干净。 */
      canvas.querySelectorAll('.lg-rank-row,.lg-hbar-row,.lg-bar-row').forEach((n) => { n.classList.remove('on'); n.removeAttribute('aria-current'); });
      canvas.__lgSel = null;
    }
    /* 重画后重放：paintChart 末尾调用一次；排行/条形这种 DOM 列表按序号重放 .on + 其它行变淡 */
    function replayChartHighlight(canvas) {
      const sel = canvas && canvas.__lgSel;
      if (!sel || !canvas.isConnected) return;
      if (sel.kind === 'row') {
        const rows = canvas.querySelectorAll('.lg-rank-row, .lg-hbar-row, .lg-bar-row');
        rows.forEach((r, i) => {
          const on = i === Number(sel.i);
          r.classList.toggle('on', on);
          /* 看板交互适老（R2）：选中行仅自身整行浅绿底 + 上浮；不把其它行降到 55% 透明（保持列表可读性）。 */
          r.classList.remove('lg-hl-dim');
          if (on) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
        });
        return;
      }
      const root = canvas.querySelector('svg');
      if (!root) return;
      try { if (typeof root.__lgPaint === 'function') root.__lgPaint(sel); } catch (_) {}
    }
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') clearChartSelection(document); });

    /* 视口宽度变了（横竖屏 / 拉窗口），画布宽度也会变，重画一遍图表 */
    let chartRepaintTimer = 0;
    window.addEventListener('resize', () => {
      clearTimeout(chartRepaintTimer);
      chartRepaintTimer = setTimeout(() => {
        /* 只重画已经画过的图（按新宽度像素重画）；未画的卡继续交给 IntersectionObserver 懒画，
           避免滚动条出现（高度变化触发 resize）把视口外的几十张图一次性批量绘制/逐个 drawCharts。 */
        document.querySelectorAll('.lg-board .lg-b.lg-bchart').forEach((c) => { if (c.__paintChart && c.__pmChartDone) scheduleChartPaint(c); });
        pmScheduleLazyScan();
      }, 180);
    });

    /* 一次只让一个图表保留“选中”态：从排行榜切到柱状图时，旧的排行底色自动收起，
       避免页面上同时亮着好几个互不相关的数据点。 */
    function clearOtherChartSelections(exceptCell) {
      document.querySelectorAll('.lg-bchart,.lg-ov-cards > .lg-chart').forEach((cell) => {
        if (cell !== exceptCell) clearChartSelectionDom(cell);
      });
    }

    /* 只读详情/全屏/数据点：指标卡、图表卡的点击与键盘（Enter/Space）入口无条件绑定，不依赖 boardEditable / meta / 权限。
       只读会话下 meta 403（普通家庭会话/测试自动成员）→ boardEditable=false，但这些内容查看入口必须照常可用。 */
    function bindReadonlyCard(cell, block) {
      if (!cell || !block || cell.__lgReadonlyBound) return;
      cell.__lgReadonlyBound = true;
      if (block.type === 'text') return;                 // 文字块只读时没有查看详情入口，只有可编辑时才可点
      const isStat = () => cell.classList.contains('lg-bstat');
      /* 阶段3：卡片补键盘入口 —— Tab 能落到卡片上，Enter/空格等价于「点卡片空白处」（进来源 / 进大图）。
         不加 role="button"：卡片内部本来就有可聚焦的数据点与图例，避免嵌套 button 的语义冲突。 */
      cell.tabIndex = 0;
      cell.setAttribute('aria-label', (block.name || '区块') + '，回车查看明细');
      cell.addEventListener('keydown', (e) => {
        if (e.target !== cell) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (cell._lgSuppressClick) return;
        e.preventDefault();
        e.stopPropagation();
        closePointPop();
        if (isStat()) openStat(block); else openFull(block);
      });
      /* 浏览态点卡片：
         · 指标卡的数值 = 数据 → 弹"数值 + 来源"小卡片；
         · 图表里的柱子 / 圆点 / 扇区 / 图例 / 数据行 → 各自弹小卡片；
         · 其余空白处 → 直接进详情页（图表进全屏图，指标卡进"指标来源"）。
         不再有右上角「详情 ›」按钮。 */
      cell.addEventListener('click', (e) => {
        /* 刚拖完尺寸/刚拖完位置的这一下点击吞掉，别顺手把详情页也打开了 */
        if (cell._lgSuppressClick) { e.stopPropagation(); return; }
        if (e.target.closest('.lg-bool')) return;
        if (isStat() && e.target.closest('.bv')) {
          e.preventDefault(); e.stopPropagation();
          closePointPop();
          openPointPop(e.target.closest('.bv'), block, String(block.name || ''), [{ name: '', value: block.value }], { cell, valueText: statText(block) });
          return;
        }
        if (e.target.closest('button, a, input, select, textarea, svg, [role="button"], .lg-rank-row, .lg-hbar-row, .lg-viewtbl, .lg-legend, .lg-slegend, .lg-donut-legend')) return;
        e.preventDefault();
        e.stopPropagation();
        if (isStat()) { closePointPop(); openStat(block); return; }
        /* 阶段3（方案 6.2）：触屏上点卡片空白也不跳全屏图表 —— 手指点偏不该"乱跳"；
           而且点偏时不要把用户正在看的小卡片也关掉。全屏入口保留在「看大图」按钮上。
           鼠标端行为完全不变（先关小卡片，再进全屏详情）。 */
        if (touchLikeTap()) return;
        closePointPop();
        openFull(block);
      }, true);
    }

    /* 编辑能力后挂（V3）：只有 boardEditable===true（meta 明确 canEdit）才挂编辑手柄/拖拽/悬停缩放/文字块编辑。
       meta 403 / 失败 / 普通成员会话 → 一个编辑按钮都不生成（fail safe）；刚进页时若 meta 尚未返回，
       已有卡片只读可用，meta 成功返回后再由 armBoardEditing() 原地补编辑手柄（不重绘内容）。 */
    function armEditCard(cell, block) {
      if (!cell || !block || cell.__lgEditArmed) return;
      cell.__lgEditArmed = true;
      /* 手机端不开放看板编辑：仅桌面端（宽屏 + 精准鼠标）挂载蓝框、六点拖拽、三点编辑与四角缩放 */
      if (!boardEditable || !isDesktopBoardEdit()) return;
      if (block.type === 'text') {
        /* 文字块没有三点六点，点一下就直接改内容（口径说明、分节标题都走这里） */
        cell.style.cursor = 'pointer';
        cell.addEventListener('click', (e) => {
          if (e.target.closest('.lg-bool')) return;
          openBlockEditor(block);
        });
        /* 阶段3：可点卡片补键盘入口（Tab 聚焦 + Enter/空格），原点击行为不变 */
        cell.tabIndex = 0;
        cell.setAttribute('aria-label', (block.name || '文字块') + '，回车编辑内容');
        cell.addEventListener('keydown', (e) => {
          if (e.target !== cell) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openBlockEditor(block); }
        });
        return;
      }
      /* 悬停出三点 / 六点的卡片：指标卡和图表卡（文本块不参与）。
         手机上没有 hover：三点和六点常驻显示，点三点进设置、按住六点拖动换位。 */
      const canHover = hoverResizeEnabled();
      cell.classList.add('drag-ready', 'lg-cardlive');
      if (canHover) cell.classList.add('lg-hoverable');
      cell.draggable = false;
      if (canHover && cell.classList.contains('lg-bstat')) {
        /* 鼠标停上来就能拖大小，点卡片本身不做任何跳转 */
        try { cell.setAttribute('aria-label', block.name + '，鼠标停住可拖边角改大小，右上角三点改内容'); } catch (_) {}
      }
      const grip = el('button', 'lg-bool grip');
      grip.type = 'button';
      grip.title = '按住拖动排序 · 单击调整尺寸';
      grip.setAttribute('aria-label', grip.title);
      grip.innerHTML = '<svg width="16" height="10" viewBox="0 0 16 10" fill="currentColor" aria-hidden="true">'
        + '<circle cx="3" cy="2.5" r="1.3"/><circle cx="8" cy="2.5" r="1.3"/><circle cx="13" cy="2.5" r="1.3"/>'
        + '<circle cx="3" cy="7.5" r="1.3"/><circle cx="8" cy="7.5" r="1.3"/><circle cx="13" cy="7.5" r="1.3"/>'
        + '</svg>';
      grip.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        if (!cell.classList.contains('lg-cardlive')) return;
        /* 先挂起，移动超过 5px 才真正拖；原地松开则走 click（钉住 / 展开尺寸框） */
        pendingCardDrag = { cell, x: e.clientX, y: e.clientY, pointerId: e.pointerId, origin: e.currentTarget };
        document.addEventListener('pointermove', maybeStartCardDrag, { passive: false });
        document.addEventListener('pointerup', clearPendingCardDrag, { once: true });
        document.addEventListener('pointercancel', clearPendingCardDrag, { once: true });
      });
      grip.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleHoverPin(cell);
      });
      cell.appendChild(grip);
      const tools = el('div', 'lg-bools');
      const more = el('button', 'lg-bool lg-bmenu');
      more.type = 'button';
      more.title = '编辑卡片配置';
      more.setAttribute('aria-label', '编辑卡片配置');
      more.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">'
        + '<circle cx="8" cy="3.2" r="1.35"/><circle cx="8" cy="8" r="1.35"/><circle cx="8" cy="12.8" r="1.35"/>'
        + '</svg>';
      more.onclick = (e) => {
        e.stopPropagation();
        openBlockEditor(block);
      };
      more.addEventListener('pointerdown', (e) => e.stopPropagation());
      tools.appendChild(more);
      cell.appendChild(tools);
      /* 编辑态整卡都能拖：按住卡片任意位置（包括图表里大片白色空白）挪位置。
         移动不到 5px 就松开，仍按“点一下”处理，所以点空白进详情、点数据弹小卡片都不受影响。 */
      cell.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (!cell.classList.contains('lg-cardlive')) return;
        if (e.target.closest('.lg-bool, button, a, input, select, textarea, svg, [role="button"]')) return;
        pendingCardDrag = { cell, x: e.clientX, y: e.clientY, pointerId: e.pointerId, origin: e.currentTarget };
        document.addEventListener('pointermove', maybeStartCardDrag, { passive: false });
        document.addEventListener('pointerup', clearPendingCardDrag, { once: true });
        document.addEventListener('pointercancel', clearPendingCardDrag, { once: true });
      }, true);
      if (canHover) {
        try { if (cell.classList.contains('lg-bchart')) cell.style.cursor = ''; } catch (_) {}
        try { armHoverResize(cell, block); } catch (_) {}
      }
    }

    function boardCard(block) {
      const pos = block.pos || { w: 3, h: 2 };
      const chartCtx = { block, dashboardId: boardId, pointDelay: (block.type === 'pie' || block.type === 'ring') ? 240 : 130 };
      const cell = el('div', 'lg-b' + (['line', 'column', 'bar', 'area', 'pie', 'ring', 'ranking', 'combo', 'funnel', 'scatter', 'radar', 'wordCloud', 'unknown'].includes(block.type) ? ' lg-bchart' : ''));
      chartCtx.cell = cell;
      cell.dataset.type = block.type;
      cell.style.gridColumn = `span ${Math.max(2, Math.min(12, pos.w || 3))}`;
      /* 原有平台用绝对像素排布，本地网格不强行拉行高：卡片按自身内容高度排，避免大块留白 */
      cell.style.gridRow = 'auto';
      cell.style.alignSelf = 'start';
      const canHover = block.type !== 'text' && boardEditable && hoverResizeEnabled();
      /* V3 只读回归：详情/全屏/数据点/键盘入口无条件绑定（meta 403 → boardEditable=false 时照常可用） */
      try { bindReadonlyCard(cell, block); } catch (_) {}
      if (boardEditable) { try { armEditCard(cell, block); } catch (_) {} }
      if (!block.ok) {
        cell.appendChild(el('div', 'bt', block.name));
        cell.appendChild(el('div', 'bv', '—'));
        cell.appendChild(el('div', 'lg-btag', '待接'));
        cell.title = block.reason || '';
        return cell;
      }
      if (block.type === 'text') {
        cell.classList.add('lg-bnote', 'lg-btext');
        cell.classList.remove('lg-bchart');
        const raw = String(block.text || '');
        const isSection = /^(分节|标题)/.test(block.name || '') || /^#+\s/.test(raw);
        const isCaption = /口径|说明|读表提示|备注/.test(block.name || '');
        if (isSection) cell.classList.add('lg-sectionnote');
        else if (isCaption) cell.classList.add('lg-captionnote');
        const body = stripMd(block.text || '');
        if (!body) { cell.remove(); return cell; }
        for (const line of body.split('\n')) {
          const t = line.trim();
          if (!t) continue;
          const row = el('div', t.startsWith('-') ? 'lg-noteli' : 'lg-notep', t.replace(/^-\s*/, ''));
          cell.appendChild(row);
        }
        return cell;
      }
      /* 标题行：.bt 一律「单行 + 省略号」，窄卡 / 大字号下必然截断（如「全年单笔最高报销」→「全年单笔最高…」）。
         补一个原生 title（完整标题），鼠标悬停就能看到全名；不动字号、不换行，卡片高度不受影响。 */
      const titleRow = (name) => {
        const node = el('div', 'bt', name);
        const full = String(name == null ? '' : name).trim();
        if (full) node.title = full;
        return node;
      };
      const blockCfg = block.config || {};
      if (blockCfg.color_theme && ['blue', 'green', 'orange', 'purple'].includes(String(blockCfg.color_theme))) {
        cell.dataset.theme = String(blockCfg.color_theme);
      }
      if (blockCfg.show_legend === false) cell.classList.add('lg-hide-legend');
      if (blockCfg.show_labels === false) cell.classList.add('lg-hide-labels');
      const appendSub = () => {
        const subText = String(blockCfg.subtitle || '').trim();
        if (subText) cell.appendChild(el('div', 'lg-bsub', subText));
      };
      /* 原有平台里少数单值块会被识别成 unknown；只要只有一个系列一个数，就按指标卡渲染 */
      const singleStat = block.type === 'unknown'
        && Array.isArray(block.series) && block.series.length === 1
        && Array.isArray(block.series[0].data) && block.series[0].data.length === 1;
      if (!singleStat && ['line','area','column','bar','ring','pie','ranking','funnel','scatter','radar','wordCloud','combo','view','unknown'].includes(block.type)) {
        /* 不再画右上角「详情 ›」：点空白进详情页（见上面的点击处理），点数据弹小卡片。
           手机上没有 hover，但也常驻三点六点，所以点击逻辑统一走上面那份，这里只补光标。 */
        if (!canHover) cell.style.cursor = 'pointer';
      }
      if (singleStat && block.value == null) block.value = block.series[0].data[0];
      if (block.type === 'statistics' || singleStat) {
        cell.classList.remove('lg-bchart');
        cell.classList.add('lg-bstat');
        if (Math.max(2, Math.min(12, pos.w || 3)) >= 6) cell.classList.add('lg-bstat-wide');
        else cell.classList.add('lg-bstat-tight');
        if (/^(总|实际总)额$/.test(String(block.name || '')) && Math.max(2, Math.min(12, pos.w || 3)) >= 5) cell.classList.add('lg-bstat-hero');
        if (canHover) {
          /* 鼠标停上来就能拖大小，点卡片本身不做任何跳转 */
          cell.setAttribute('aria-label', block.name + '，鼠标停住可拖边角改大小，右上角三点改内容');
        }
        cell.appendChild(titleRow(block.name));
        appendSub();
        const wholeEmpty = !!(window.__lgDemo && window.__lgDemo.total === 0);
        const txt = (block.value == null || wholeEmpty) ? '暂无数据' : statText(block);
        /* 真值直接落 DOM（读屏/旧测试看到的始终是最终真实文本）；数字滚动在 paintBoard 后
           由 PageMotion.rollNumbers 按页面计划统一接管，数据未到不会启动、'暂无数据' 不参与。 */
        const v = el('div', 'bv' + (txt.length > 10 ? ' tiny' : txt.length > 8 ? ' small' : ''), txt);
        v.title = txt;
        cell.appendChild(v);
        return cell;
      }
      // 图表类
      cell.appendChild(titleRow(block.name));
      appendSub();

      /* 「表格视图」块：后端已经按视图定义取好记录了，直接画成小表格。
         不走通用图表分支 —— 那是给折线柱状用的，这里是明细行。 */
      if (block.type === 'view') {
        const sample = block.sample || [];
        if (!sample.length) {
          const empty = el('div', 'lg-emptychart');
          empty.appendChild(el('div', 'dot'));
          empty.appendChild(el('div', 't', '暂无数据'));
          if (block.reason) empty.appendChild(el('div', 'r', block.reason));
          cell.appendChild(empty);
          return cell;
        }
        cell.appendChild(viewTable(sample, block));
        const foot = el('div', 'lg-viewfoot', `共 ${block.rows || sample.length} 条`);
        cell.appendChild(foot);
        return cell;
      }

      const cats = block.categories || [];
      const ser = block.series || [];
      if (!cats.length || !ser.length) {
        const empty = el('div', 'lg-emptychart');
        empty.appendChild(el('div', 'dot'));
        empty.appendChild(el('div', 't', '暂无数据'));
        if (block.reason) empty.appendChild(el('div', 'r', block.reason));
        cell.appendChild(empty);
        return cell;
      }
      const body = el('div', 'lg-chart-body');
      const canvas = el('div', 'lg-canvas');
      body.appendChild(canvas);
      /* 关键改动：图表按"画布真实像素"重画，而不是把一张固定 viewBox 的图硬拉大。
         宽高怎么拖、拖到多怪的比例，柱子 / 折线 / 环都会重新排一遍，字也不会被拉变形。 */
      const paintChart = (w, h) => {
        const W = Math.max(120, Math.round(w));
        /* 下限只留 24px：卡片被压得很矮时宁图画小一点，也不要撑出卡片 */
        const H = Math.max(24, Math.round(h));
        canvas.__size = { w: W, h: H };
        if ((pointPopAnchor && canvas.contains(pointPopAnchor)) || (pendingPointAnchor && canvas.contains(pendingPointAnchor))) closeChartPointWithin(cell);
        canvas.innerHTML = '';
        const node = renderChartNode(block, cats, ser, W, H, chartCtx);
        /* 卡片拉大时图表里的刻度、数值、图例跟着一起放大（原有平台也是这个手感）：
           文字最多放到 1.24 倍，缩小时不跟着缩，保证小卡片里也看得清。 */
        canvas.appendChild(node);
        const interactivePlot = node.matches('svg') ? node : node.querySelector('svg');
        if (interactivePlot && interactivePlot.querySelector('[role=button], [data-lg-point][tabindex], [data-lg-bar][tabindex]')) bindChartPlotInput(interactivePlot);
        /* 兜底：内容画出来比画布大（卡片很扁 / 很窄时必然发生），就用内容包围盒当 viewBox，
           整张图（连刻度、标签、图例）等比缩进画布 —— 任何比例都不再被裁掉 */
        fitSvgContent(node, W, H);
        /* 图表绘制协议标记：折线/柱/组合已在各自构造函数里打 data-pm-draw / data-pm-grow；
           其它类型（环/饼/漏斗/散点/雷达/词云/排行/条形）在这里统一补主 svg 的 data-pm-chart
           或列表根节点的 data-pm-soft，由 PageMotion.drawCharts 整体轻柔显现，不逐点/不轮播。 */
        try {
          if (node && node.setAttribute) {
            const mainSvg = node.tagName === 'svg' ? node : (node.querySelector ? node.querySelector('svg') : null);
            if (mainSvg) {
              if (mainSvg !== node) {
                /* 外层是带图例/DOM 包裹的容器（环/饼）：只给整组容器 data-pm-soft 整体显现，不在内层再叠一层 */
                if (node.setAttribute && !node.hasAttribute('data-pm-soft') && !node.hasAttribute('data-pm-chart')) {
                  node.setAttribute('data-pm-soft', String(block.type || 'chart'));
                }
              } else if (!mainSvg.hasAttribute('data-pm-chart') && !mainSvg.hasAttribute('data-pm-soft')) {
                mainSvg.setAttribute('data-pm-chart', String(block.type || 'chart'));
              }
            } else if (!node.hasAttribute('data-pm-soft') && !node.hasAttribute('data-pm-chart')) {
              node.setAttribute('data-pm-soft', String(block.type || 'chart'));
            }
          }
        } catch (_) {}
        /* 卡片定高了 → 画布就按算好的高度铺满；卡片按内容自适应 → 画布自己定高，把卡片撑起来。
           条形图 / 排行榜是 DOM 列表，高度本来就由内容决定，不硬塞高度。 */
        const sized = !!cell.style.height;
        const domList = block.type === 'bar' || block.type === 'ranking';
        /* 环图 / 饼图：图例在画布内部，字号放大后行会变高。这里给"最小高度 H + 高度随内容"，
           图例长高了画布就跟着长高、卡片也就是长高，图例不会被卡片裁掉（100% 字号下
           内容 ≤ H，画布仍是 H，画面逐像素不变）。 */
        const growWithLegend = !sized && !!canvas.querySelector('.lg-donutwrap');
        if ((domList && !sized) || growWithLegend) {
          canvas.style.flex = '0 0 auto';
          canvas.style.height = growWithLegend ? 'auto' : '';
          canvas.style.minHeight = growWithLegend ? H + 'px' : '0';
        } else {
          canvas.style.flex = '0 0 auto';
          canvas.style.height = H + 'px';
          canvas.style.minHeight = '0';
        }
        /* 记下这次重画自己造成的画布高：ResizeObserver 用它区分"外部容器变了"和"重画回声" */
        canvas.__lgPaintH = ((domList && !sized) || growWithLegend) ? 0 : H;
        /* 最后一道兜底：图例真的越出卡片可视区就整行收起，绝不让它被裁掉半截字 */
        scaleChartText(node);
        settleLegend(cell);
        /* 方案 A：重画把柱子 / 圆点 / 扇区换成了新节点，选中高亮要按 canvas.__lgSel 重放一遍
           （不重放就会"重画一下高亮就没了"）。几何由各图自己的 __lgPaint 用同一套 P/W/H 重算，
           所以缩放到任何尺寸都贴得住。 */
        try { replayChartHighlight(canvas); } catch (_) {}
        /* 重画把柱子 / 圆点换成了新节点：摘要卡还开着就立刻重新贴回新的数据点，
           否则锚点失效、弹层会脱锚跑到视口角落（尺寸变化后最容易撞上）。 */
        if (document.getElementById(POINT_POP_ID)) {
          const a = pointPopAnchor;
          if (!pointPopAnchorAlive(a) || (a && typeof a.closest === 'function' && a.closest('.lg-b') === cell)) {
            placePointPop(false);
          }
        }
      };
      cell.__paintChart = paintChart;
      canvas.__paint = paintChart;
      /* 图表里没画到东西的空白（坐标区、留白）也算卡片空白：点一下直接进全屏详情。
         柱子 / 圆点 / 扇区 / 图例自己要弹小卡片的都 stopPropagation 了，不会误伤。 */
      canvas.addEventListener('click', (e) => {
        if (cell._lgSuppressClick) { e.stopPropagation(); return; }
        if (e.target.closest('.lg-bool')) return;
        /* 阶段3（方案 6.2）：触屏上点图表空白不再跳全屏 —— 柱子细、留白大，手指点偏就"乱跳"。
           跳转入口保留在小卡片里的「看大图」按钮；鼠标端行为不变。 */
        if (touchLikeTap()) { e.stopPropagation(); return; }
        e.preventDefault(); e.stopPropagation();
        closePointPop();
        openFull(block);
      });
      if (chartObserver) chartObserver.observe(cell);
      if (ser.length > 1 && !['ring', 'pie', 'ranking', 'wordCloud', 'bar'].includes(block.type)) body.appendChild(seriesLegend(ser));
      cell.appendChild(body);
      return cell;
    }

    /* 按类型把图表画出来；宽高由调用方给（卡片会随着缩放换一套尺寸） */
    function renderChartNode(block, cats, ser, W, H, ctx) {
      const base = { width: W, height: H, ctx };
      const items = cats.map((c, i) => ({ name: c, 金额: (ser[0] ? ser[0].data[i] : 0) }));
      switch (block.type) {
        case 'line':
        case 'area':
          return simpleLine(cats, ser, Object.assign({ area: block.type === 'area' }, base));
        case 'ring':
        case 'pie': {
          const label = /收入/.test(block.name) ? '收入合计'
            : /状态|审批|笔数|单量/.test(block.name) ? '单据合计'
            : /补票/.test(block.name) ? '补票合计'
            : /预支|备用金/.test(block.name) ? '预支合计'
            : /报销/.test(block.name) ? '报销合计'
            : '支出合计';
          return donutBlock(items, null, Object.assign({ label, hole: block.type === 'ring' }, base));
        }
        case 'ranking':
          return rankingList(items, { ctx });
        case 'column':
          return simpleBars(cats, ser, base);
        case 'combo':
          return comboChart(cats, ser, base);
        case 'funnel':
          return funnelChart(cats, ser, base);
        case 'scatter':
          return scatterChart(cats, ser, base);
        case 'radar':
          return radarChart(cats, ser, base);
        case 'wordCloud':
          return wordCloud(cats, ser, base);
        default:
          return horizontalBars(items, { ctx });
      }
    }

    /* 图表卡进入视口才画：手机端卡片是 content-visibility:auto，屏幕外本来就没布局，
       等它滚进来再按真实像素画一遍，既正确又省掉一堆首屏开销 */
    const chartObserver = (typeof IntersectionObserver === 'function')
      ? new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (!en.isIntersecting) return;
          /* 每次重新进入视口都重置重试计数：离屏 content-visibility 期间的重试耗尽后，滚回来仍能画出 */
          try { en.target.__pmRetryCount = 0; } catch (_) {}
          /* rootMargin 240px 的「预取式相交」不等于用户真的看到了这张图：首屏稳定/转场期间
             它会在页面静止时自动触发视口下方的一串图逐张 local180ms，把活动句柄拖到 plan+1262ms，
             拖垮 A1 总时长。这里只对真正与视口相交的图立即画；仅落在预取边距内的先记待办，
             等用户滚动/缩放真正进入视口时由滚动监听一次性扫出（local/单图，符合懒加载语义）。 */
          if (!pmChartTrulyVisible(en.target)) { try { en.target.__pmDeferredLazy = true; } catch (_) {} return; }
          try { en.target.__pmDeferredLazy = false; } catch (_) {}
          try { en.target.__pmLazy = true; } catch (_) {}
          scheduleChartPaint(en.target);
          /* IO 只在阈值跨越时来一次：万一这一拍画不出来（宽度 0 / 转场让出 / 队列被丢），
             看门狗会接着盯这张卡，直到它真的画出来或不再可见。 */
          try { pmStartPaintWatch('io'); } catch (_) {}
        });
      }, { rootMargin: '240px 0px' })
      : null;

    /* 容器自身尺寸变了（拖卡片改宽、侧栏折叠、系统字号放大、两列并排重排）也必须按新像素重画：
       以前只有 window.resize 才重画，容器变窄时 SVG 被 CSS 等比缩小，viewBox 停在旧尺寸
       （334×239 硬缩到 276 宽 → 内容缩水、字号变小、底部多出十几像素空白）。
       这里只用一个「全站单例」的 ResizeObserver：每个卡片各建一个会泄漏；
       回调只做轻活，真正重画交给 scheduleChartPaint（自带 rAF + 6px 去抖，滚动/拖动都不抖）。 */
    const chartResizeObserver = (typeof ResizeObserver === 'function')
      ? new ResizeObserver((entries) => {
        for (const en of entries) {
          const t = en.target;
          if (!t || !t.isConnected) continue;
          const cell = t.closest && t.closest('.lg-b');
          if (!cell || !cell.__paintChart) continue;
          const w = en.contentRect.width;
          const h = en.contentRect.height;
          const prev = t.__lgRoSize || null;
          t.__lgRoSize = { w, h };
          /* 还没画过的卡：只要画布这次拿到了可用宽度、且卡片真的在视口里，就补画一次。
             这正是「content-visibility 未布局时 IO 先到（canvas 宽 0）、几秒后浏览器才把它提升为
             真实布局」的唯一补画时机——以前这里直接 continue，于是永远不画。
             仍然要求 pmChartTrulyVisible，屏外的卡不会因为滚动条/布局微调被提前拽出来画。 */
          if (!cell.__pmChartDone) {
            if (w >= 80 && pmChartTrulyVisible(cell)) {
              try { cell.__pmLazy = true; } catch (_) {}
              try { scheduleChartPaint(cell); } catch (_) {}
              try { pmStartPaintWatch('ro', true); } catch (_) {}
            }
            continue;
          }
          /* 首次观察不画：首画交给 IntersectionObserver，免得一进页面每张图多算一遍 */
          if (!prev) continue;
          const dw = Math.abs(w - prev.w);
          const dh = Math.abs(h - prev.h);
          if (dw < 1 && dh < 1) continue;
          /* 高度变化正好等于"我们自己刚设的画布高"＝重画自己造成的回声，不是容器真的变了 */
          if (dw < 1 && Math.abs(h - (Number(t.__lgPaintH) || 0)) < 2) continue;
          scheduleChartPaint(cell);
        }
      })
      : null;
    /* 卡片层每次重建都是新节点：重建后重新观察，并把旧节点解绑（否则旧树会被一直留住） */
    function resetChartCanvasObservers() {
      if (!chartResizeObserver) return;
      chartResizeObserver.disconnect();
      document.querySelectorAll('.lg-board .lg-b.lg-bchart .lg-canvas').forEach((c) => {
        c.__lgRoSize = null;
        chartResizeObserver.observe(c);
      });
    }

    /* 根据最终 viewport / viewBox 比例校验，空间不足不硬挤压字形。 */
    function scaleChartText(node) {
      const root = node && (node.tagName === 'svg' ? node : node.querySelector && node.querySelector('svg'));
      if (!root || !root.viewBox || !root.viewBox.baseVal) return;
      const principal = /^(line|area|column|combo)$/.test(root.getAttribute('data-pm-chart') || '') ||
        (root.closest && root.closest('.lg-donutwrap'));
      if (!principal) return;
      const { width, height } = root.viewBox.baseVal;
      const scale = Math.min(root.clientWidth / width, root.clientHeight / height);
      if (!(scale > 0)) return;
      root.querySelectorAll('text').forEach((text) => {
        if (text.querySelector('title') || text.matches('.lg-pie-label-name,.lg-pie-label-sub')) return;
        const size = Number(text.getAttribute('font-size'));
        if (size > 0 && size * scale < 12.2) text.style.display = 'none';
      });
      if (scale * 12 < 9.5) {
        root.querySelectorAll('.lg-pie-label-name,.lg-pie-label-sub,.lg-pie-label-line').forEach((label) => { label.style.display = 'none'; });
      }
    }

    function settleLegend(cell) {
      const body = cell.querySelector(':scope > .lg-rs-body');
      const legend = body && body.querySelector('.lg-slegend, .lg-legend');
      if (!body || !legend) return;
      /* 内容自适应的卡片：卡片会跟着图例一起长高，永远放得下，之前收起的也在这里放回来 */
      if (!cell.style.height) {
        if (legend.style.display === 'none') { legend.style.display = ''; legend.__stashH = 0; }
        return;
      }
      if (!legend.offsetHeight) return;
      const br = body.getBoundingClientRect();
      const lr = legend.getBoundingClientRect();
      if (lr.bottom > br.bottom + 1) {
        legend.style.display = 'none';
        legend.__stashH = body.clientHeight;
      }
    }

    /* 让图表按当前画布尺寸重画：变化小于 6px 不重画（拖动时不抖不卡）。
       绘制走「分帧预算队列」：一次进看板会同时有几十张图卡进入视口，
       以前它们挤在同一个 rAF 里画完——实测单帧 35–122ms，平板/桌面首次进看板
       会明显卡一下。现在每帧最多画 6ms，剩下的排队到下一帧；
       首屏那几张仍然第一帧就画出来，用户在动画结束前看不到"图表逐渐出现"。 */
    const paintQueue = [];
    const paintQueued = new WeakSet();
    let paintRaf = 0;
    let paintPumpTimer = 0;
    const PAINT_BUDGET_MS = 6;

    function paintOneCell(cell) {
      if (!cell || !cell.__paintChart || !cell.isConnected) return;
      const canvas = cell.querySelector('.lg-canvas');
      if (!canvas || !canvas.isConnected) return;
      {
        const cw = canvas.clientWidth;
        if (cw < 80) {
          /* 手机端图标卡是 content-visibility:auto：IO 刚触发时卡片可能还没参与布局，canvas 宽度为 0。
             以前这里直接 return，IO 不会再回调 → 该图滚动到可见也永远不画（verifier 4 张 undrawn 的根因）。
             现在按短定时重试，直到卡片真正获得宽度并画出；滚动离开期间最多重试若干次后停手，再次进入由 IO 重置。 */
          pmRetryChartPaint(cell);
          return;
        }
        let ch;
        let avail = 0;
        if (cell.style.height) {
          /* 卡片定高了：可用高度 = 内容盒高度 − 画布上方的标题占位 − 下方图例占位。
             直接量排版位置，不靠字体/边距推算，避免差几个像素把图挤出卡片。 */
          const body = cell.querySelector(':scope > .lg-rs-body') || cell;
          const bodyTop = body.getBoundingClientRect().top + body.clientTop;
          const used = Math.max(0, Math.round(canvas.getBoundingClientRect().top - bodyTop));
          const legend = body.querySelector('.lg-slegend');
          avail = Math.max(0, Math.round(body.clientHeight - used));
          let legendH = 0;
          if (legend) {
            /* 卡片被压矮时图例先让位：宁可不显示这行小字，也不让它被卡片裁掉半截 */
            const stashH = Number(legend.__stashH) || 0;
            if (legend.style.display === 'none' && avail >= 150 && (!stashH || body.clientHeight > stashH + 10)) {
              legend.style.display = '';
              legend.__stashH = 0;
            }
            if (legend.style.display !== 'none') {
              const lh = legend.offsetHeight + 2;
              if (avail - lh < 96) { legend.style.display = 'none'; legendH = 0; }
              else legendH = lh;
            }
          }
          ch = Math.max(24, avail - legendH);
        } else {
          /* 卡片按内容自适应：按宽度推一个舒服的高度，画布自己把卡片撑起来 */
          ch = blockRatioOf(cell, cw);
        }
        const last = canvas.__size || { w: 0, h: 0 };
        if (Math.abs(cw - last.w) < 6 && Math.abs(ch - last.h) < 6) return;
        cell.__paintChart(cw, ch);
        /* 首次画完立刻交给 PageMotion.drawCharts：同批图表共用页面 plan 的绝对 chartStart 并行启动；
           后续 resize / 局部重画的同一张卡只走短局部，不重播整页。 */
        try { pmChartPainted(cell, canvas); } catch (_) {}
      }
    }

    /* 转场（body.fl-trans）期间不再把整个图表队列压到转场结束之后：
       只让出最早的交叉/展开阶段一小段（≤140ms，或 app.js 用 data-pm-cross 标出的窗口），
       随后队列照常画；drawCharts 用 plan.chartStart 的绝对延迟让同批图在同一时刻开始描线/生长。
       兜底上限确保 .fl-trans 异常残留也不会让图表一直不出现。 */
    const PAINT_PAUSE_MAX_MS = 140;
    let paintPausedAt = 0;
    function paintHeldForTransition() {
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (!document.body || !document.body.classList || !document.body.classList.contains('fl-trans')) {
        paintPausedAt = 0;
        return false;
      }
      if (!paintPausedAt) paintPausedAt = now;
      if (now - paintPausedAt > PAINT_PAUSE_MAX_MS) { paintPausedAt = 0; return false; }
      /* 上限之内让出（含 app.js 用 data-pm-cross 标出的交叉窗口）；过了上限一定恢复绘制 */
      return true;
    }
    function drainPaintQueue() {
      paintRaf = 0;
      if (paintHeldForTransition()) { if (paintQueue.length) paintRaf = requestAnimationFrame(drainPaintQueue); return; }
      const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      /* V3：滚动懒画一律按 6ms 帧预算分片；首屏内图已由 pmPaintVisibleBatch 在交接同批画完，不经过这里 */
      const budget = PAINT_BUDGET_MS;
      while (paintQueue.length) {
        const cell = paintQueue.shift();
        paintQueued.delete(cell);
        try { paintOneCell(cell); } catch (_) {}
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - t0 > budget) break;
      }
      if (paintQueue.length) paintRaf = requestAnimationFrame(drainPaintQueue);
    }

    /* 同一张卡重复调度只排一次；已经在队列里的不再入队（滚动/缩放高频触发也不抖） */
    /* rAF 兜底泵：个别环境下 requestAnimationFrame 会长时间不回调（后台标签被冻结后恢复、
       某些 WebView / 省电模式限流），队列里的图会一直卡着不画。这里用一个低频定时器兜底：
       只要队列里还有卡，就强制 drain 一次（先取消挂着的 rAF，避免同帧画两遍）。 */
    function armPaintPump() {
      if (paintPumpTimer) return;
      paintPumpTimer = setTimeout(() => {
        paintPumpTimer = 0;
        if (!paintQueue.length) return;
        if (paintRaf) { try { cancelAnimationFrame(paintRaf); } catch (_) {} paintRaf = 0; }
        try { drainPaintQueue(); } catch (_) {}
        if (paintQueue.length) armPaintPump();
      }, 260);
    }
    function scheduleChartPaint(cell) {
      if (!cell || !cell.__paintChart) return;
      /* 卡片首建期间 armHoverResize→applyCardSize 会给每张图预排一次绘制；此时元素还没进 DOM、
         统一由 paintBoard 末尾的首屏批量（一次 drawCharts）或后续 IO 懒画负责，不在队列里逐张播放。 */
      if (pmChartBuilding && !cell.__pmChartDone) return;
      /* 首画/批量描线正在进行：滚动条出现或布局微调引发的 resize/RO 重画直接忽略——
         动画节点与 data-pm-drawn 保留完整，不会在起播几十毫秒内被 canvas.innerHTML='' 替换；
         也不额外排队重画占用主线程（那会推迟数字句柄 settle、拖长 A1）。动画结束后用户再
         拖拽/改窗口大小时 resize 监听照常按新宽度重画；仅 15px 滚动条宽度差期间 SVG 由 CSS 轻微缩放。 */
      if (cell.__pmChartDone && cell.__pmChartAnimEndAt && nowMs() < cell.__pmChartAnimEndAt) return;
      if (paintQueued.has(cell)) return;
      paintQueued.add(cell);
      paintQueue.push(cell);
      if (!paintRaf) paintRaf = requestAnimationFrame(drainPaintQueue);
      armPaintPump();
    }
    /* 画布尚未获得布局宽度（content-visibility 卡片未渲染 / 卡片刚重建）时的有界重试 */
    function pmRetryChartPaint(cell) {
      if (!cell || !cell.isConnected || !cell.__paintChart) return;
      const n = (cell.__pmRetryCount = (cell.__pmRetryCount || 0) + 1);
      /* 快速重试只覆盖「布局马上到」的常见情况；耗尽后交给看门狗（400ms 一拍、有界），
         不再像以前那样直接停手等下一次 IO——而 IO 很可能永远不会再回调。 */
      if (n > 40) { try { pmStartPaintWatch('retry-exhausted'); } catch (_) {} return; }
      if (cell.__pmRetryTimer) return;
      const wait = n <= 4 ? 16 : (n <= 10 ? 60 : 150);
      cell.__pmRetryTimer = setTimeout(() => {
        cell.__pmRetryTimer = 0;
        if (!cell.isConnected || !cell.__paintChart) return;
        try { scheduleChartPaint(cell); } catch (_) {}
      }, wait);
    }
    /* 内容包围盒兜底：画布再扁，也把整张图（含刻度、标签、图例）等比缩进画布，绝不裁切。
       只有真的越界时才动 viewBox，正常比例下分毫不动。 */
    function fitSvgContent(node, W, H) {
      const svgEl = node && node.tagName === 'svg' ? node : (node && node.querySelector ? node.querySelector('svg') : null);
      if (!svgEl || !svgEl.getBBox) return;
      let bb = null;
      try { bb = svgEl.getBBox(); } catch (_) { return; }
      if (!bb || !bb.width || !bb.height) return;
      /* 以 svg 自己的 viewBox 为准（饼图这类外层还带图例行的，viewBox 比画布矮一截） */
      const vb = (svgEl.getAttribute('viewBox') || '').split(/\s+/).map(Number);
      const BW = vb.length === 4 && vb[2] > 0 ? vb[2] : W;
      const BH = vb.length === 4 && vb[3] > 0 ? vb[3] : H;
      const pad = 2;
      const over = bb.x < -0.5 || bb.y < -0.5 || (bb.x + bb.width) > BW + 0.5 || (bb.y + bb.height) > BH + 0.5;
      if (!over) return;
      svgEl.setAttribute('viewBox', `${(bb.x - pad).toFixed(1)} ${(bb.y - pad).toFixed(1)} ${(bb.width + pad * 2).toFixed(1)} ${(bb.height + pad * 2).toFixed(1)}`);
    }

    /* 卡片没定高时用多大的画布：折线/柱状跟宽度同比例长高（和旧版观感一致），
       饼图 / 条形列表保持原来的体型，不要把卡片撑高。 */
    function blockRatioOf(cell, cw) {
      const t = cell.dataset.type;
      /* 手机上卡片是一列，按宽度给更高的画布，图表才铺满卡片、标签才放得下 */
      const mobile = !!(window.matchMedia && window.matchMedia('(max-width:640px)').matches);
      if (t === 'pie' || t === 'ring') return mobile ? Math.max(240, Math.round(cw * 0.78)) : 176;
      if (t === 'bar' || t === 'ranking') return mobile ? Math.max(220, Math.round(cw * 0.64)) : 172;
      if (t === 'combo') return Math.max(120, Math.round(cw * (mobile ? 0.62 : 0.5)));
      if (t === 'column') return Math.max(110, Math.round(cw * (mobile ? 0.58 : 0.44)));
      return Math.max(110, Math.round(cw * (mobile ? 0.6 : 0.47)));
    }

    function sampleIndexes(n, maxPoints) {
      if (n <= maxPoints) return Array.from({ length: n }, (_, i) => i);
      const out = [];
      const step = (n - 1) / (maxPoints - 1);
      for (let i = 0; i < maxPoints; i++) out.push(Math.round(i * step));
      return Array.from(new Set(out));
    }

    function simpleLine(cats, ser, opts) {
      opts = opts || {};
      const W = opts.width || 340; const H = opts.height || 160;
      const flat = H < 130;
      const P = H < 48 ? { l: 9, r: 9, t: 5, b: 5 } : { l: W < 176 ? 9 : 58, r: 10, t: 15, b: 23 };
      const allVals = ser.flatMap((s) => (s.data || []).map((v) => Number(v) || 0));
      const max = Math.max(0, ...allVals);
      const min = Math.min(0, ...allVals);
      const span = (max - min) || 1;
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.area ? '面积趋势图' : '折线趋势图', 'data-pm-chart': opts.area ? 'area' : 'line' });
      const ids = sampleIndexes(cats.length, opts.maxPoints || 36);
      const X = (i) => P.l + (ids.length <= 1 ? (W - P.l - P.r) / 2 : ((W - P.l - P.r) * i) / (ids.length - 1));
      const Y = (v) => P.t + (H - P.t - P.b) * (1 - ((Number(v) || 0) - min) / span);
      const rows = flat ? 1 : 2;
      for (let g = 0; g <= rows; g++) {
        const yy = P.t + ((H - P.t - P.b) * g) / rows;
        chartGridline(root, P.l, yy, W - P.r, '#f0f1f3');
        if (H < 63 || P.l < 35) continue;
        const lab = svg('text', { x: 2, y: yy + 4, 'font-size': 14, fill: '#596771' });
        lab.textContent = fmtK(max - (span * g) / rows);
        root.appendChild(lab);
      }
      const selectPoint = (idx, at, node, si) => {
        /* 只把这一组里的可见圆点描蓝加粗，不再弹虚线参考线、也不给命中区描边；
           sel 记录"哪一项"，供重画后重放（光环/竖虚线由 root.__lgPaint 画） */
        clearPointPicked(root);
        const sel = { kind: 'line', i: idx, si: Number(si) || 0 };
        root.querySelectorAll(`[data-lg-dot="${idx}"]`).forEach((n) => markPointPicked(n, sel));
        const values = ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[ids[idx]] || 0) }));
        const anchor = node || root.querySelector(`[data-lg-dot="${idx}"]`);
        if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, at, values, opts.ctx, anchor);
        else dashToast(`${at} · ${values.map((x) => `${x.name} ${money(x.value)}`).join(' · ')}`);
      };
      ser.forEach((s, si) => {
        const vals = ids.map((i) => Number(s.data[i]) || 0);
        const d = vals.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(2)},${Y(v).toFixed(2)}`).join(' ');
        if (opts.area) {
          const base = Y(0).toFixed(2);
          root.appendChild(svg('path', {
            d: `${d} L${X(vals.length - 1).toFixed(2)},${base} L${X(0).toFixed(2)},${base} Z`,
            fill: PALETTE[si % PALETTE.length], 'fill-opacity': 0.12,
            'data-pm-soft': 'area',
          }));
        }
        /* 主折线标记 data-pm-draw：由 PageMotion.drawCharts 按计划统一描线一次（同一 svg 内多条系列共用同一时刻） */
        root.appendChild(svg('path', { d, fill: 'none', stroke: PALETTE[si % PALETTE.length], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'data-pm-draw': 'line-' + si }));
        vals.forEach((v, i) => {
          const at = cats[ids[i]];
          const dot = svg('circle', { cx: X(i), cy: Y(v), r: 2.8, fill: PALETTE[si % PALETTE.length], 'data-lg-dot': i });
          dot.dataset.r0 = '2.8';
          /* 原生 title 去掉：透明命中圈有 aria-label，点它走同一张浮卡 */
          dot.style.setProperty('cursor', 'pointer');
          root.appendChild(dot);
          /* 小圆点太难点：叠一个透明命中区，手机也能一次点中 */
          /* 阶段3（方案 6.2）：粗指针（手机 / 触屏笔）命中半径 12 → 16，鼠标端保持 12 */
          const hit = svg('circle', { cx: X(i), cy: Y(v), r: coarsePointer() ? 16 : 12, fill: 'transparent', 'data-lg-point': i, tabindex: 0, 'aria-label': `${at}，查看精确金额` });
          hit.style.setProperty('cursor', 'pointer');
          hit.addEventListener('click', (e) => { e.stopPropagation(); selectPoint(i, at, dot, si); });
          hit.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectPoint(i, at, dot, si); } });
          root.appendChild(hit);
        });
      });
      if (H >= 48) appendChartXTicks(root, W, H, ids.length, X, (i) => {
        const raw = String(cats[ids[i]] || '');
        return raw.replace(/^\d{4}-(?=\d)/, '');
      });
      /* 方案 A：选中折线点 → 放大 + 光环 + 落到 x 轴的竖虚线（十字准星的一半），其余点与折线变淡 */
      root.__lgPaint = (sel) => {
        const g = hlLayer(root);
        g.textContent = '';
        if (!sel || sel.kind !== 'line') return;
        const idx = Number(sel.i);
        const s = ser[Number(sel.si) || 0] || ser[0];
        if (!s) return;
        const v = Number((s.data || [])[ids[idx]]) || 0;
        const cx0 = X(idx); const cy0 = Y(v);
        g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cy0.toFixed(1), r: 10, class: 'lg-hl-halo' }));
        /* 竖虚线停在这个点自己的高度上，落到 x 轴基线（不落到刻度字上） */
        g.appendChild(svg('line', { x1: cx0.toFixed(1), y1: cy0.toFixed(1), x2: cx0.toFixed(1), y2: (H - P.b + 2).toFixed(1), class: 'lg-hl-guide' }));
        root.querySelectorAll('[data-lg-dot]').forEach((n) => {
          const on = String(n.getAttribute('data-lg-dot')) === String(idx);
          n.classList.toggle('lg-hl-on', on);
          if (on) { n.setAttribute('r', '5'); n.setAttribute('aria-selected', 'true'); }
          else n.classList.add('lg-hl-dim');
        });
        root.querySelectorAll('[data-pm-draw^="line-"]').forEach((n) => n.classList.add('lg-hl-dim-line'));
      };
      return root;
    }

    /* 原有平台「四类支出对比」这类块：每个系列只在自己的分类上有一个值。
       这种数据直接画成“一根柱子一个颜色”，比画四组、每组三根 0 柱更接近原图。 */
    function diagonalValues(cats, ser) {
      if (!cats.length || !ser.length || ser.length !== cats.length) return null;
      const out = [];
      for (let i = 0; i < cats.length; i++) {
        let hit = -1;
        for (let j = 0; j < ser.length; j++) {
          if (Math.abs(Number(ser[j].data[i]) || 0) > 0.005) {
            if (hit >= 0) return null;
            hit = j;
          }
        }
        if (hit !== i) return null;
        out.push(Number(ser[i].data[i]) || 0);
      }
      return out;
    }

    function simpleBars(cats, ser, opts) {
      opts = opts || {};
      const diag = diagonalValues(cats, ser);
      if (diag) {
        ser = [{ name: '金额', data: diag }];
        opts = Object.assign({}, opts, { colorByCategory: true });
      }
      const W = opts.width || 340; const H = opts.height || 150;
      /* 卡片很扁的时候把留白收紧、网格线减到两条，否则刻度字挤成一堆 */
      const flat = H < 130;
      const P = H < 48 ? { l: 9, r: 9, t: 5, b: 5 } : { l: W < 176 ? 9 : 58, r: 10, t: (opts.showValues && H >= 85 ? 27 : 15), b: 23 };
      const n = Math.max(1, cats.length);
      const groups = Math.max(1, ser.length);
      const allVals = ser.flatMap((s) => (s.data || []).map((v) => Number(v) || 0));
      /* 详情页可读性取舍：compressed 时用平方根压缩柱高，并给每根柱最小可见高度。
         刻度仍标真实数值，柱顶再标一次精确值，柱高只负责“看得出有差异”。 */
      const compressed = !!opts.compressed;
      const tf = (v) => (compressed ? Math.sign(Number(v) || 0) * Math.sqrt(Math.abs(Number(v) || 0)) : (Number(v) || 0));
      const max = Math.max(0, ...allVals.map(tf));
      const min = Math.min(0, ...allVals.map(tf));
      const span = (max - min) || 1;
      const Y = (v) => P.t + (H - P.t - P.b) * (1 - ((tf(v)) - min) / span);
      const minBar = Math.max(0, Number(opts.minBar) || 0);
      const zeroY = Y(0);
      const bw = (W - P.l - P.r) / n / (groups + 0.6);
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '柱状图', 'data-pm-chart': 'column' });
      const rows = flat ? 1 : 2;
      for (let g = 0; g <= rows; g++) {
        const yy = P.t + ((H - P.t - P.b) * g) / rows;
        chartGridline(root, P.l, yy, W - P.r, '#f0f1f3');
        if (H < 63 || P.l < 35) continue;
        const lab = svg('text', { x: 2, y: yy + 4, 'font-size': 14, fill: '#596771' });
        const tickT = max - (span * g) / rows;
        lab.textContent = fmtK(compressed ? Math.sign(tickT) * tickT * tickT : tickT);
        root.appendChild(lab);
      }
      cats.forEach((c, i) => {
        ser.forEach((s, si) => {
          const v = Number(s.data[i]) || 0;
          const x = P.l + i * bw * (groups + 0.6) + si * bw;
          /* 柱边贴齐整数像素：去掉竖边/顶边的半像素发虚；圆角随柱高收窄，矮柱不再被压成药丸。 */
          const visW = Math.max(1, Math.round(bw - 2));
          const bx = Math.round(x);
          /* 柱顶与底线都取整到整数坐标，再反推高度；这样正/负柱共用同一条零线，
             不会因先取整高度、再取整柱顶而错开 1px。圆角也只用整数，矮柱保留直角。 */
          const y0 = Math.round(zeroY);
          let y1 = Math.round(Y(v));
          if (v !== 0 && y1 === y0) y1 = v > 0 ? y0 - 1 : y0 + 1;
          let bh = v === 0 ? 0 : Math.max(1, Math.abs(y1 - y0));
          /* 详情大图会把柱高压到 8px 以上做成示意比例；保底值仍向下取整，
             并限制在零线到绘图区边界之间，既不丢小值，也不越出卡片。 */
          if (v !== 0 && minBar && bh < Math.round(minBar)) {
            const ceiling = v > 0 ? y0 - P.t : Math.floor(H - P.b) - y0;
            bh = Math.max(1, Math.min(Math.round(minBar), Math.max(1, ceiling)));
          }
          const by = v >= 0 ? y0 - bh : y0;
          const br = bh < 4 || visW < 4 ? 0 : Math.floor(Math.min(3, visW / 2, bh / 2));
          const rect = svg('rect', {
            x: bx, y: by, width: visW, height: bh,
            fill: opts.colorByCategory ? PALETTE[i % PALETTE.length] : PALETTE[si % PALETTE.length], rx: br,
            'data-lg-bar': `${i}-${si}`, tabindex: 0,
            /* 生长方向：正柱从底边基线向上长，负柱从顶边向下长（不再给每根柱单独延迟） */
            'data-pm-grow': 'bar', 'data-pm-origin': v >= 0 ? 'bottom' : 'top',
            'aria-label': `${c} ${s.name || '数值'} ${money(v)}`,
          });
          /* 原生 title 去掉：柱子可聚焦、有 aria-label，浮卡已含同一份数值 */
          rect.style.setProperty('cursor', 'pointer');
          const values = ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[i]) || 0 }));
          const pick = (node) => {
            clearPointPicked(root);
            markPointPicked(node || rect, { kind: 'bar', i: i, si: si });
            if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, c, values, opts.ctx, node || rect);
            else dashToast(`${c} · ${values.map((x) => `${x.name} ${money(x.value)}`).join(' · ')}`);
          };
          rect.addEventListener('click', (e) => { e.stopPropagation(); pick(rect); });
          rect.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(rect); } });
          root.appendChild(rect);
          /* 阶段3（方案 6.2）：手指容错 —— 再叠一层透明命中区，宽度至少 24px，只放命中不放视觉；
             data-lg-bar / tabindex / 选中态仍留在可见柱子上，既有测试与语义不变。 */
          if (coarsePointer()) {
            const hitW = Math.max(visW, 24);
            const hx0 = Math.max(P.l, Math.min(bx + (visW - hitW) / 2, W - P.r - hitW));
            const hx1 = Math.min(W - P.r, hx0 + hitW);
            const hit = svg('rect', {
              x: hx0, y: by, width: Math.max(1, hx1 - hx0), height: Math.max(bh, 4),
              fill: 'transparent', 'data-lg-hit': `${i}-${si}`,
            });
            hit.style.setProperty('cursor', 'pointer');
            hit.addEventListener('click', (e) => { e.stopPropagation(); pick(rect); });
            root.appendChild(hit);
          }
          if (H >= 55 && groups === 1 && n <= 10 && (v !== 0 || compressed || opts.showValues)) {
            const exact = compressed || opts.showValues;
            const value = exact ? money(v) : shortNum(v);
            const width = svgTextWidth(value, 14);
            const barTop = by;
            const inside = !exact && bh >= 26 && width + 4 <= visW;
            const xmid = bx + visW / 2;
            const y = inside ? barTop + 17 : (exact || v >= 0 ? barTop - 4 : barTop + bh + 15);
            if (width + 5 < visW && y >= 14 && y + 4 <= H - P.b + 8) {
              const lab = svg('text', { x: xmid, y, 'text-anchor': 'middle', 'font-size': 14,
                fill: inside ? '#fff' : '#374151', 'font-weight': inside || exact ? 600 : 400 });
              lab.textContent = value;
              root.appendChild(lab);
            }
          }
        });
      });
      if (H >= 48) appendChartXTicks(root, W, H, cats.length,
        (i) => P.l + i * bw * (groups + 0.6) + (bw * groups) / 2,
        (i) => compactChartCategory(cats[i]));
      root.__lgPaint = (sel) => {
        hlLayer(root).textContent = '';
        hlBarRestore(root);
        if (!sel || sel.kind !== 'bar') return;
        const i = Number(sel.i); const si = Number(sel.si);
        hlBarSelect(root, root.querySelector('[data-lg-bar="' + i + '-' + si + '"]'), W, H);
      };
      return root;
    }

    // Use conservative natural width; never use lengthAdjust to squeeze an oversized label.
    function svgTextWidth(str, size) {
      let w = 0;
      for (const ch of String(str == null ? '' : str)) w += /[MW@%]/.test(ch) ? 1 : (ch.charCodeAt(0) < 128 ? 0.66 : 1.05);
      return w * size;
    }
    function fitChartLabel(value, width, size = 14) {
      const raw = String(value == null ? '' : value);
      if (svgTextWidth(raw, size) <= width) return raw;
      const chars = Array.from(raw);
      while (chars.length && svgTextWidth(chars.join('') + '…', size) > width) chars.pop();
      return chars.length ? chars.join('') + '…' : '';
    }
    /* 图表横轴只保留识别月份的最短文案：2026-12 / 2026年12月 → 12月。
       完整年月仍保留在提示卡、aria-label 和系列数据中，避免小屏刻度被截成“2026…”。 */
    function compactChartCategory(raw) {
      const text = String(raw == null ? '' : raw).trim();
      const shortened = text.replace(/^全年/, '').replace(/(?:金额|合计)$/, '');
      const ym = shortened.match(/^(\d{4})(?:[-/.]|年)(\d{1,2})(?:月(?:\d{1,2}日)?|(?:[-/.]\d{1,2}日?)?)$/);
      const month = ym ? Number(ym[2]) : 0;
      if (month >= 1 && month <= 12) return month + '月';
      return shortened;
    }
    function appendChartXTicks(root, W, H, n, xAt, textAt) {
      if (!n) return;
      const indices = sampleIndexes(n, Math.min(7, Math.max(2, Math.floor(W / 54))));
      const first = indices[0];
      const last = indices[indices.length - 1];
      const placed = [];
      const limit = Math.min(104, Math.max(38, W / Math.max(2, indices.length) - 8));
      // Prefer endpoints; skip intermediate captions that would collide.
      [first, ...(last === first ? [] : [last]), ...indices.slice(1, -1)].forEach((i) => {
        const value = fitChartLabel(textAt(i), limit);
        if (!value) return;
        const half = svgTextWidth(value, 14) / 2;
        const x = Math.min(W - 4 - half, Math.max(4 + half, xAt(i)));
        if (placed.some((p) => Math.abs(x - p.x) < half + p.half + 6)) return;
        placed.push({ i, x, half, value });
      });
      placed.sort((a, b) => a.i - b.i).forEach(({ value, x }) => {
        const lab = svg('text', { x, y: H - 5, 'text-anchor': 'middle', 'font-size': 14, fill: '#596771' });
        lab.textContent = value;
        root.appendChild(lab);
      });
    }

    /* 柱 + 线组合图：原有平台里“结构组合图 / 总支出结构”就是这种形态 */
    function comboChart(cats, ser, opts) {
      opts = opts || {};
      if (!cats.length || !ser.length) return simpleBars(cats, ser, opts);
      if (ser.length < 2) return simpleBars(cats, ser, opts);
      const bars = ser.slice(0, -1);
      const line = ser[ser.length - 1];
      const W = opts.width || 340; const H = opts.height || 170;
      const flat = H < 130;
      const P = H < 48 ? { l: 9, r: 9, t: 5, b: 5 } : { l: W < 176 ? 9 : 58, r: 10, t: 15, b: 23 };
      const n = Math.max(1, cats.length);
      const groups = Math.max(1, bars.length);
      const allVals = ser.flatMap((s) => (s.data || []).map((v) => Number(v) || 0));
      const max = Math.max(0, ...allVals) || 1;
      const min = Math.min(0, ...allVals);
      const span = (max - min) || 1;
      const Y = (v) => P.t + (H - P.t - P.b) * (1 - ((Number(v) || 0) - min) / span);
      const zeroY = Y(0);
      const bw = (W - P.l - P.r) / n / (groups + 0.55);
      const X = (i) => P.l + i * bw * (groups + 0.55) + (bw * groups) / 2;
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '组合图', 'data-pm-chart': 'combo' });
      for (let g = 0; g <= (flat ? 1 : 2); g++) {
        const yy = P.t + ((H - P.t - P.b) * g) / (flat ? 1 : 2);
        chartGridline(root, P.l, yy, W - P.r, '#f0f1f3');
        if (H < 63 || P.l < 35) continue;
        const lab = svg('text', { x: 2, y: yy + 4, 'font-size': 14, fill: '#596771' });
        lab.textContent = fmtK(max - (span * g) / (flat ? 1 : 2));
        root.appendChild(lab);
      }
      bars.forEach((s, si) => {
        cats.forEach((c, i) => {
          const v = Number(s.data[i]) || 0;
          const y = Y(v); const x = P.l + i * bw * (groups + 0.55) + si * bw;
          const visW = Math.max(1, Math.round(bw - 2));
          const bx = Math.round(x);
          const y0 = Math.round(zeroY);
          let y1 = Math.round(y);
          if (v !== 0 && y1 === y0) y1 = v > 0 ? y0 - 1 : y0 + 1;
          const by = Math.min(y0, y1);
          const bh = v === 0 ? 0 : Math.max(1, Math.abs(y1 - y0));
          const br = bh < 4 || visW < 4 ? 0 : Math.floor(Math.min(3, visW / 2, bh / 2));
          const rect = svg('rect', {
            x: bx, y: by, width: visW, height: bh,
            fill: si === 0 ? '#3370ff' : PALETTE[(si + 1) % PALETTE.length], rx: br,
            'data-lg-bar': `${i}-${si}`, tabindex: 0,
            'data-pm-grow': 'bar', 'data-pm-origin': v >= 0 ? 'bottom' : 'top',
            'aria-label': `${c} ${s.name || '柱'} ${money(v)}`,
          });
          /* 原生 title 去掉：柱子可聚焦、有 aria-label，浮卡已含同一份数值 */
          rect.style.setProperty('cursor', 'pointer');
          const values = ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[i]) || 0 }));
          const pick = (node) => {
            clearPointPicked(root);
            markPointPicked(node || rect, { kind: 'bar', i: i, si: si });
            if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, c, values, opts.ctx, node || rect);
            else dashToast(`${c} · ${values.map((x) => `${x.name} ${money(x.value)}`).join(' · ')}`);
          };
          rect.addEventListener('click', (e) => { e.stopPropagation(); pick(rect); });
          rect.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(rect); } });
          root.appendChild(rect);
          /* 阶段3（方案 6.2）：组合图的柱子同样叠一层透明命中区（手指容错，宽度 ≥24px） */
          if (coarsePointer()) {
            const hitW = Math.max(visW, 24);
            const hx0 = Math.max(P.l, Math.min(bx + (visW - hitW) / 2, W - P.r - hitW));
            const hx1 = Math.min(W - P.r, hx0 + hitW);
            const hit = svg('rect', {
              x: hx0, y: by, width: Math.max(1, hx1 - hx0), height: Math.max(bh, 4),
              fill: 'transparent', 'data-lg-hit': `${i}-${si}`,
            });
            hit.style.setProperty('cursor', 'pointer');
            hit.addEventListener('click', (e) => { e.stopPropagation(); pick(rect); });
            root.appendChild(hit);
          }
        });
      });
      if (line) {
        const vals = cats.map((_, i) => Number(line.data[i]) || 0);
        const d = vals.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(2)},${Y(v).toFixed(2)}`).join(' ');
        root.appendChild(svg('path', { d, fill: 'none', stroke: '#ff8800', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'data-pm-draw': 'combo-line' }));
        vals.forEach((v, i) => {
          const dot = svg('circle', { cx: X(i), cy: Y(v), r: 2.8, fill: '#ff8800', 'data-lg-point': i });
          /* 原生 title 去掉，改成焦点 + aria-label：折线圆点也是数据点，键盘走同一张浮卡 */
          dot.setAttribute('tabindex', '0');
          dot.setAttribute('role', 'button');
          dot.setAttribute('aria-label', `${cats[i]} ${line.name || '线'} ${money(v)}`);
          dot.style.setProperty('cursor', 'pointer');
          const values = ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[i]) || 0 }));
          const pick = () => {
            root.querySelectorAll('[data-lg-point]').forEach((x) => x.classList.remove('lg-svg-picked'));
            markPointPicked(dot, { kind: 'cline', i: i });
            if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, cats[i], values, opts.ctx, dot);
            else dashToast(`${cats[i]} · ${values.map((x) => `${x.name} ${money(x.value)}`).join(' · ')}`);
          };
          dot.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
          dot.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
          root.appendChild(dot);
          /* 阶段3（方案 6.2）：组合图的折线圆点只有 2.8px，手指点不中 —— 叠一个半径 16px 的透明命中圈 */
          if (coarsePointer()) {
            const hit = svg('circle', { cx: X(i), cy: Y(v), r: 16, fill: 'transparent', 'data-lg-hit': `line-${i}` });
            hit.style.setProperty('cursor', 'pointer');
            hit.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
            root.appendChild(hit);
          }
        });
      }
      if (H >= 48) appendChartXTicks(root, W, H, cats.length, X,
        (i) => compactChartCategory(cats[i]));
      root.__lgPaint = (sel) => {
        const g = hlLayer(root);
        g.textContent = '';
        hlBarRestore(root);
        if (!sel) return;
        if (sel.kind === 'cline') {
          const i = Number(sel.i);
          const v = Number((line.data || [])[i]) || 0;
          const cx0 = X(i); const cy0 = Y(v);
          g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cy0.toFixed(1), r: 10, class: 'lg-hl-halo' }));
          g.appendChild(svg('line', { x1: cx0.toFixed(1), y1: cy0.toFixed(1), x2: cx0.toFixed(1), y2: (H - P.b + 2).toFixed(1), class: 'lg-hl-guide' }));
          root.querySelectorAll('[data-lg-point]').forEach((n) => {
            const on = String(n.getAttribute('data-lg-point')) === String(i);
            n.classList.toggle('lg-hl-on', on);
            if (on) { n.classList.add('lg-svg-picked'); n.setAttribute('r', '5'); n.setAttribute('aria-selected', 'true'); }
            else n.classList.add('lg-hl-dim');
          });
          root.querySelectorAll('[data-pm-draw^="combo-line"]').forEach((n) => n.classList.add('lg-hl-dim-line'));
          return;
        }
        if (sel.kind !== 'bar') return;
        const i = Number(sel.i); const si = Number(sel.si);
        hlBarSelect(root, root.querySelector('[data-lg-bar="' + i + '-' + si + '"]'), W, H);
      };
      return root;
    }
    /* ---------------- 点数据点：手机底部抽屉 / 桌面右侧抽屉 ----------------
       图表自己的点击回调只负责“选中哪一项”，这里负责把精确金额和逐笔来源摊开。
       权限沿用后端「读取视图」：普通成员即使能看图表，也不会因为点一下多拿到明细。 */
    const pointCache = new Map();
    let pointOpenTimer = null;
    let pendingPointAnchor = null;
    function cancelPendingPoint() {
      if (pointOpenTimer) clearTimeout(pointOpenTimer);
      pointOpenTimer = null;
      pendingPointAnchor = null;
    }
    /* 点击后先让图表自己完成选中反馈，再把明细抽屉推上来；
       不要在同一个点击事件里直接弹层，否则手机端会像“闪一下”。 */
    function openChartPoint(block, category, values, opts, node) {
      cancelPendingPoint();
      clearOtherChartSelections(opts && opts.cell || (node && node.closest && node.closest('.lg-bchart,.lg-chart')));
      /* 桌面：贴着小卡片弹出"数值 + 数据来源"；手机：仍然用底部抽屉（小卡片挤不下） */
      const narrow = window.matchMedia && window.matchMedia('(max-width:700px)').matches;
      const anchor = node || (opts && opts.cell);
      if (!pointPopAnchorAlive(anchor)) { clearChartSelection(document); return; }
      const current = document.getElementById(POINT_POP_ID);
      if (current) current._ppSeq = ++pointPopSeq;
      if (!narrow) { openPointPop(anchor, block, category, values, opts); return; }
      /* 窄屏（安卓手机等）也弹这张浮层小卡片，和 iOS / 桌面保持一致：
         先让图表完成"选中"动画再弹，避免同一个点击里直接出现像"闪一下"。
         底部抽屉仍然保留 —— 点小卡片上的「查看逐笔记录 ›」再进入。 */
      /* 这里原本会调 keepChartAboveSheet() 把图表滚到顶部 —— 那是给"底部抽屉占掉大半个屏幕"
         腾位置的老逻辑。现在窄屏也弹小卡片，卡片自己会上下翻转 + 四边夹取 + 内容超高时内部滚动，
         根本不需要页面让位；留着它只会让人点一下数据点、屏幕就往下滑一大截（观感很差）。
         所以这里不再滚动页面，让卡片自己找位置。抽屉仍是次要入口，由卡片里的「查看逐笔记录」进入。 */
      const wait = opts && Number.isFinite(Number(opts.pointDelay)) ? Math.max(0, Number(opts.pointDelay)) : 150;
      if (!wait) { openPointPop(anchor, block, category, values, opts); return; }
      pendingPointAnchor = anchor;
      bindPointPop();
      pointOpenTimer = setTimeout(() => {
        cancelPendingPoint();
        if (!pointPopAnchorAlive(anchor)) { clearChartSelection(document); return; }
        openPointPop(anchor, block, category, values, opts);
      }, wait);
    }

    /* 阶段3：顺带记下 pointerType / 时间 —— 触屏"点空白不跳全屏"靠它区分手指和鼠标 */
    document.addEventListener('pointerdown', (e) => {
      lastPointerType = e.pointerType || '';
      lastPointerAt = Date.now();
    }, true);

    /* 图表类型的中文名，放进"数据来源"里读起来更像人话 */
    const TYPE_LABEL = {
      line: '折线图', column: '柱状图', bar: '条形图', area: '面积图', pie: '饼图', ring: '环形图',
      ranking: '排行榜', combo: '组合图', funnel: '漏斗图', scatter: '散点图', radar: '雷达图',
      wordCloud: '词云', statistics: '指标卡', view: '表格视图', text: '文字块', unknown: '图表',
    };
    /* 汇总方式的中文名（服务端口径仍是 SUM / COUNT…，只在界面上翻译） */
    const ROLLUP_LABEL = {
      SUM: '求和', COUNT: '笔数', AVG: '平均值', MAX: '最大值', MIN: '最小值',
    };
    const rollupCn = (v) => ROLLUP_LABEL[v] || v || '';

    /* 这个点是从哪来的：表 / 视图 › 指标字段（汇总方式）· 分组字段 */
    function pointSource(block) {
      if (!block) return { main: '', detail: '' };
      const cfg = block.config || {};
      const table = cfg.table_name || block.table || (block.view ? block.view : '');
      const ser = (cfg.series || [])[0] || {};
      const field = ser.field_name || '';
      const roll = ser.rollup || '';
      const group = ((cfg.group_by || [])[0] || {}).field_name || '';
      const head = [];
      if (table) head.push(table);
      if (field) head.push(roll ? `${field}（${rollupCn(roll)}）` : field);
      const main = head.length ? head.join(' › ') : '本机年度账本（按当前口径实时汇总）';
      const detail = [group ? `按 ${group} 分组` : '', TYPE_LABEL[block.type] || ''].filter(Boolean).join(' · ');
      return { main, detail };
    }

    /* ---------------- 点数据点弹的小卡片（方案 5.2–5.6） ----------------
       四层：①选中对象 ②核心金额 ③补充上下文 ④深入操作。
       反复点不同数据点时不再"先关再建"（旧实现会闪一下）：卡片还在就原地换内容、
       平滑挪位置，旧动画也不会排队重播。 */
    const POINT_POP_ID = 'lg-point-pop';
    let pointPopAnchor = null;
    /* 锚点的「再定位配方」：图表重绘时 canvas.innerHTML='' 会把柱子 / 圆点节点整个换掉，
       旧节点 isConnected=false、rect 全 0，placePointPop 就会把弹层夹到视口左上角。
       记下卡 id + 数据点 key，重画后能在同一张卡里把新节点找回来。 */
    let pointPopAnchorKey = null;
    let pointPopSeq = 0;

    /* 锚点还站得住吗：真节点必须在文档里、且量得出非零尺寸；伪锚点（只有 rect 的对象）只要有坐标 */
    function pointPopAnchorAlive(node) {
      if (!node) return false;
      let r = null;
      try { r = node.getBoundingClientRect(); } catch (e) { return false; }
      if (!r) return false;
      if (typeof node.isConnected === 'boolean' && !node.isConnected) return false;
      return !!(r.width || r.height || r.left || r.top);
    }
    /* 记录锚点 + 重画后找它的配方 */
    function setPointPopAnchor(node) {
      pointPopAnchor = node || pointPopAnchor;
      pointPopAnchorKey = null;
      const n = pointPopAnchor;
      if (!n || typeof n.getAttribute !== 'function') return;      // 伪锚点：没有配方，靠坐标
      const card = typeof n.closest === 'function' ? n.closest('.lg-b') : null;
      const attrs = ['data-lg-bar', 'data-lg-point'];
      for (const attr of attrs) {
        const key = n.getAttribute(attr);
        if (key != null && key !== '') {
          pointPopAnchorKey = { cardId: (card && card.dataset && card.dataset.blockId) || '', attr, key };
          return;
        }
      }
    }
    /* 用配方在新画好的图里找回同一个数据点；顺带把选中样式补回去 */
    function restorePointPopAnchor() {
      const k = pointPopAnchorKey;
      if (!k || !k.cardId) return null;
      const card = document.querySelector('.lg-board .lg-b[data-block-id="' + k.cardId.replace(/["\\]/g, '\\$&') + '"]');
      if (!card) return null;
      const sel = '[' + k.attr + '="' + k.key.replace(/["\\]/g, '\\$&') + '"]';
      const node = card.querySelector(sel);
      if (!node || !pointPopAnchorAlive(node)) return null;
      pointPopAnchor = node;
      try {
        if (typeof markPointPicked === 'function') markPointPicked(node);
      } catch (e) { /* 选中样式补不回来不影响定位 */ }
      return node;
    }

    /* 进/退场时长直接从 tokens 读，和 CSS 保持同一份口径 */
    function popDuration(name, fallback) {
      try {
        const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
        return Number.isFinite(v) && v > 0 ? v : fallback;
      } catch (e) { return fallback; }
    }

    function unbindPointPop() {
      document.removeEventListener('keydown', onPointPopKey);
      document.removeEventListener('pointerdown', onPointPopOutside, true);
      window.removeEventListener('scroll', placePointPopScroll, true);
      window.removeEventListener('resize', placePointPopResize);
    }

    function bindPointPop() {
      unbindPointPop();
      document.addEventListener('keydown', onPointPopKey);
      document.addEventListener('pointerdown', onPointPopOutside, true);
      window.addEventListener('scroll', placePointPopScroll, true);
      window.addEventListener('resize', placePointPopResize);
    }

    function closePointPop(immediate) {
      const old = document.getElementById(POINT_POP_ID);
      cancelPendingPoint();
      pointPopAnchor = null;
      pointPopAnchorKey = null;
      if (!old) { unbindPointPop(); return; }
      old._ppSeq = ++pointPopSeq;
      if (old.__pmNumHandle) { try { old.__pmNumHandle.cancel(); } catch (_) {} old.__pmNumHandle = null; }
      /* 退出比进入更短：--dur-fast（减少动态效果时直接撤掉） */
      if (immediate || old._closing || motionReduced() || typeof old.animate !== 'function') {
        old._closing = false;
        old.remove();
        unbindPointPop();
        return;
      }
      old._closing = true;
      old.style.pointerEvents = 'none';
      unbindPointPop();
      const dur = popDuration('--dur-fast', 140);
      const anim = old.animate(
        [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(-3px) scale(.98)' }],
        { duration: dur, easing: 'cubic-bezier(.4,0,1,1)', fill: 'both' });
      const drop = () => { if (old._closing && old.isConnected) old.remove(); };
      anim.onfinish = drop;
      setTimeout(drop, dur + 80);
    }
    function onPointPopKey(e) { if (e.key === 'Escape') dismissPointPop(); }
    /* 用户主动放弃这张卡片（点空白 / 点 ✕）时，选中高亮不能一个人留在图上：
       卡片没了、却还亮着一根柱子和一条光带，看起来就像"卡住了"。
       顺序上是安全的：pointerdown 早于 click，所以点另一个数据点会先在这里清掉旧的、
       再由那次 click 的 pick() 设上新的，不会把刚点的那个清掉；
       卡片内部的「查看逐笔记录」「详细图表」是跳转不是关闭，不走这里（高亮保持）。 */
    function dismissPointPop() {
      closePointPop();
      try { cancelPendingPoint(); clearChartSelectionDom(document); } catch (_) {}
    }
    function onPointPopOutside(e) {
      const pop = document.getElementById(POINT_POP_ID);
      if (!pop && !pendingPointAnchor) return;
      if (pop && pop.contains(e.target)) return;
      const picked = e.target.closest && e.target.closest('.lg-trend-hit');
      if (picked && picked.closest('.lg-chart') === (pointPopAnchor && pointPopAnchor.closest('.lg-chart'))) return;
      if (e.target.closest && e.target.closest('.lg-point-pop')) return;
      dismissPointPop();
    }
    /* 尺寸变化后的一小段时间里，任何一次重排（浏览器自己会把滚动位置改掉，会再触发 scroll）
       都按"严格模式"审一次：放不下就关，不留一串"关掉又弹回来"的中间态 */
    let pointPopStrictUntil = 0;
    function placePointPopScroll() { if (pendingPointAnchor) clearChartSelection(document); else placePointPop(false); }
    /* 尺寸变化是"上下文变了"：重新解析锚点后还要再看一眼——放不下就安全关闭，
       绝不把弹层留在选中卡片的标题 / 金额上面（横屏时 390 高的视口里，266 高的卡片
       放在哪都会盖住标题，这种情况关掉比硬撑更合理，方案 5.5 / 6.2 允许自动调整或安全关闭）。 */
    function placePointPopResize() {
      clearChartSelection(document);
    }

    /* 弹层压住了锚点所在卡片的标题 / 金额吗（>1px² 就算压住） */
    function pointPopCoversCardText(pop) {
      if (!pop || !pointPopAnchor || typeof pointPopAnchor.closest !== 'function') return false;
      const card = pointPopAnchor.closest('.lg-b');
      if (!card) return false;
      const pr = pop.getBoundingClientRect();
      const hit = [...card.querySelectorAll('.bt, .bv')].some((n) => {
        const q = n.getBoundingClientRect();
        if (!q.width && !q.height) return false;
        const ow = Math.min(pr.right, q.right) - Math.max(pr.left, q.left);
        const oh = Math.min(pr.bottom, q.bottom) - Math.max(pr.top, q.top);
        return ow > 1 && oh > 1;
      });
      return hit;
    }

    /* 定位：四边都不越界。smooth=true 时位置变化走 --dur-base 过渡（换数据点用） */
    function placePointPop(smooth, strict) {
      const strictMode = !!strict || Date.now() < pointPopStrictUntil;
      const pop = document.getElementById(POINT_POP_ID);
      if (!pop) return;
      /* 先把锚点坐实：尺寸变化 → 图表重绘 → 旧节点被换掉（isConnected=false、rect 全 0）。
         这时用配方在重画后的图里找同一个数据点；找不到就安全关闭，
         绝不能让弹层靠"0 号坐标"被夹到视口左上角、压住选中卡片的标题。 */
      if (!pointPopAnchorAlive(pointPopAnchor)) {
        if (!restorePointPopAnchor()) { clearChartSelection(document); return; }
      }
      if (!pointPopAnchor) return;
      const vw = window.innerWidth || document.documentElement.clientWidth;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      const anchorRect = pointPopAnchor.getBoundingClientRect();
      if (anchorRect.bottom <= 0 || anchorRect.top >= vh || anchorRect.right <= 0 || anchorRect.left >= vw) {
        clearChartSelection(document); return;
      }
      const m = 12;          /* 四边安全边距 */
      const gap = 10;        /* 和选中元素的间距 */
      const arrow = pop.querySelector('.pp-arrow');
      /* 超高内容先夹住高度，量出来的 ph 才是最终高度 */
      pop.style.maxHeight = Math.max(160, vh - m * 2) + 'px';
      /* ≥360 才有必要贴着数据点（否则夹取后必然盖住选中元素）：贴底 + 隐藏箭头 */
      const narrow = vw < 360;
      pop.classList.toggle('pp-narrow', narrow);
      /* 先把上一次留下的内联尺寸清掉，量出来的 pw / ph 才是这次的最终尺寸 */
      pop.style.width = '';
      pop.style.left = 'auto';
      pop.style.top = 'auto';
      pop.style.bottom = 'auto';
      const pw = pop.offsetWidth || 0;
      if (narrow) {
        pop.style.width = Math.max(200, vw - m * 2) + 'px';
        pop.style.left = m + 'px';
        pop.style.bottom = m + 'px';
        return;
      }
      const ph = pop.offsetHeight || 0;
      const monthsRect = monthsEl.getBoundingClientRect();
      const navFloor = specNavFloor(monthsRect, vh, m, ph);
      const r = pointPopAnchor.getBoundingClientRect();
      /* 兜底：重新解析后仍然量不到尺寸（图还没画出来），就先别摆，等下一次 scroll/resize/重画再摆 */
      if (!r || (!r.width && !r.height && !r.left && !r.top)) { pop.style.visibility = 'hidden'; return; }
      pop.style.visibility = '';
      const cx = r.left + r.width / 2;
      let left = cx - pw / 2;
      left = Math.max(m, Math.min(vw - pw - m, left));
      /* ---- 挑上下侧：以"整张卡片"为参考，而不是只让开被点的那根柱子 ----
         以前页面会把图表滚到顶部，卡片往上翻不会盖到标题；现在不做任何滚屏，
         只让开柱子就会压住同一张卡片的标题 / 金额。所以：
           往上翻 → 让开卡片标题（.bt）的顶边；往下翻 → 让开金额（.bv）的底边。
         候选按"预想程度"排序，逐个试到不压住文字为止；全都压住就夹进视口（绝不越界）。 */
      pop.style.left = Math.round(left) + 'px';
      const card = (pointPopAnchor && typeof pointPopAnchor.closest === 'function') ? pointPopAnchor.closest('.lg-b') : null;
      let upRef = r.top;      /* 往上翻时，弹层底边不能低于这里 */
      let downRef = r.bottom; /* 往下翻时，弹层顶边不能高于这里 */
      if (card) {
        const bt = card.querySelector('.bt');
        const bv = card.querySelector('.bv');
        if (bt) { const q = bt.getBoundingClientRect(); if (q.height) upRef = Math.min(upRef, q.top); }
        if (bv) { const q = bv.getBoundingClientRect(); if (q.height) downRef = Math.max(downRef, q.bottom); }
      }
      const cands = [];
      const push = (v) => { const n = Math.round(v); if (cands.indexOf(n) < 0) cands.push(n); };
      const aboveCard = Math.round(upRef - ph - gap);
      const belowText = Math.round(downRef + gap);
      if (aboveCard >= navFloor) push(aboveCard);                    /* 整张卡片上方：最理想 */
      if (belowText + ph <= vh - m) push(belowText);          /* 卡片文字下方 */
      if (Math.round(r.top - ph - gap) >= navFloor) push(r.top - ph - gap);   /* 仅让开柱子（可能压标题） */
      if (Math.round(r.bottom + gap) + ph <= vh - m) push(r.bottom + gap);
      let top;
      let above;
      if (cands.length) {
        top = cands[0];
        above = top + ph / 2 <= r.top;   /* 弹层中心在锚点上方，就算"上方" */
        pop.style.top = top + 'px';
        if (pointPopCoversCardText(pop)) {
          for (let i = 1; i < cands.length; i++) {
            pop.style.top = cands[i] + 'px';
            if (!pointPopCoversCardText(pop)) { top = cands[i]; above = top + ph / 2 <= r.top; break; }
          }
        }
      } else {
        /* 两个方向都塞不下：夹进视口，哪一侧空间大往哪边靠 */
        above = r.top >= (vh - r.bottom);
        top = above ? m : (vh - ph - m);
      }
      /* 上下边都夹一次：任何一侧都不许越界 */
      if (top + ph > vh - m) top = vh - ph - m;
      if (top < navFloor) top = navFloor;
      above = top + ph / 2 <= r.top;
      if (smooth && !motionReduced()) {
        pop.classList.add('pp-move');
        clearTimeout(pop._ppMoveTimer);
        pop._ppMoveTimer = setTimeout(() => pop.classList.remove('pp-move'), 280);
      }
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(top) + 'px';
      if (arrow) {
        const size = 12;
        const ax = Math.max(12, Math.min(pw - size - 12, cx - left - size / 2));
        arrow.style.left = Math.round(ax) + 'px';
        if (above) { arrow.style.bottom = '-7px'; arrow.style.top = 'auto'; }
        else { arrow.style.top = '-7px'; arrow.style.bottom = 'auto'; }
      }
      /* 尺寸变化后的复核：换个方向再试一次；两个方向都压住标题 / 金额就安全关闭 */
      if (strictMode && pointPopCoversCardText(pop)) {
        const altTop = above ? vh - ph - m : navFloor;
        pop.style.top = Math.round(Math.max(navFloor, Math.min(vh - ph - m, altTop))) + 'px';
        if (arrow) {
          if (above) { arrow.style.top = '-7px'; arrow.style.bottom = 'auto'; }
          else { arrow.style.bottom = '-7px'; arrow.style.top = 'auto'; }
        }
        if (pointPopCoversCardText(pop)) { clearChartSelection(document); return; }
      }
    }

    function specNavFloor(rect, vh, margin, height) {
      const bottom = rect.height && rect.bottom > 0 && rect.top < vh ? Math.ceil(rect.bottom) + 8 : margin;
      return bottom > margin && bottom + height <= vh - margin ? bottom : margin;
    }

    /* 与图表一致的颜色标识：显式传入 > 刚被点亮图形的填充色 > 主题色 */
    function pointPopColor(node, opts) {
      const given = (opts && (opts.pointColor || opts.color)) || '';
      if (given) return given;
      const solid = (v) => !!v && v !== 'none'
        && !/^rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(v)
        && !/^rgba?\(\s*255,\s*255,\s*255(,\s*1)?\s*\)$/.test(v)
        && !/^#(fff|ffffff)$/i.test(v);
      const read = (n) => {
        /* 伪锚点（只有 getBoundingClientRect 的普通对象）读不到样式，直接跳过 */
        if (!n || typeof n.closest !== 'function' || typeof window.getComputedStyle !== 'function') return '';
        try {
          const cs = window.getComputedStyle(n);
          if (solid(cs.fill)) return cs.fill;
          if (solid(cs.stroke)) return cs.stroke;
        } catch (e) { /* 拿不到就退回主题色 */ }
        return '';
      };
      return read(node) || read(document.querySelector('.lg-svg-picked, .lg-pie-picked')) || '';
    }

    /* 占本图比例：只用这张图自己的数据算，不编造同比 / 环比 */
    function pointShare(block, category, values) {
      if (!block || !Array.isArray(block.categories) || !Array.isArray(block.series) || !block.series.length) return null;
      const idx = block.categories.findIndex((c) => String(c) === String(category));
      if (idx < 0) return null;
      const data = (block.series[0] && block.series[0].data) || [];
      if (data.length !== block.categories.length) return null;
      const v0 = values && values[0] ? values[0].value : null;
      const mine = Math.abs(Number(v0 != null ? v0 : data[idx]) || 0);
      const total = data.reduce((a, v) => a + Math.abs(Number(v) || 0), 0);
      if (!(total > 0) || !(mine > 0)) return null;
      const pct = (mine / total) * 100;
      return pct > 0 && pct <= 100.0001 ? pct : null;
    }

    /* 卡片骨架只建一次：换数据点时只换里面内容，不动外层节点（避免闪一下） */
    function buildPointPop() {
      const pop = el('div', 'lg-point-pop');
      pop.id = POINT_POP_ID;
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', '数据点数值');
      pop.appendChild(el('div', 'pp-accent'));
      const head = el('div', 'pp-head');
      const well = el('div', 'pp-well');
      well.appendChild(el('i', 'pp-swatch'));
      const ttl = el('div', 'pp-ttl');
      ttl.appendChild(el('div', 'pp-cat'));
      ttl.appendChild(el('div', 'pp-kicker'));
      well.appendChild(ttl);
      head.appendChild(well);
      const x = el('button', 'pp-x', '✕');
      x.type = 'button';
      x.setAttribute('aria-label', '关闭');
      /* 点 ✕ = 主动放弃，和点空白一致：卡片与高亮一起收 */
      x.onclick = () => dismissPointPop();
      head.appendChild(x);
      pop.appendChild(head);
      const body = el('div', 'pp-body');
      body.appendChild(el('div', 'pp-val'));
      body.appendChild(el('div', 'pp-ctx'));
      body.appendChild(el('div', 'pp-rows'));
      body.appendChild(el('div', 'pp-src'));
      pop.appendChild(body);
      pop.appendChild(el('div', 'pp-foot'));
      pop.appendChild(el('div', 'pp-arrow'));
      return pop;
    }

    /* 四层信息落位。isUpdate=true 表示原位换内容（不重播进场动画） */
    function renderPointPop(pop, model, isUpdate) {
      const block = model.block || null;
      const opts = model.opts || {};
      const category = model.category;
      const values = model.values || [];
      const vals = values.filter((x) => x && Number.isFinite(Number(x.value)));
      const first = vals[0] || { name: '', value: null };
      const countLike = !!first.name && /记录数|笔数|数量|件数|人数|次数/.test(String(first.name));
      const fmt = (v) => (countLike ? Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : money(Number(v)));
      const isStat = !!block && block.type === 'statistics';
      const src = opts.source || pointSource(block);

      /* ① 选中对象：分类 / 时间 / 系列名 + 与图表一致的颜色 */
      pop.querySelector('.pp-swatch').style.background = pointPopColor(model.node, opts) || 'var(--brand)';
      pop.querySelector('.pp-cat').textContent = String(category == null || category === '' ? '—' : category);
      /* 标题只报"系列名"，分组口径和图表类型放在下面的数据来源里，避免同一句话重复两遍 */
      const kick = String(first.name || '');
      const kickEl = pop.querySelector('.pp-kicker');
      kickEl.textContent = kick;
      if (kick) kickEl.setAttribute('title', kick); else kickEl.removeAttribute('title');
      kickEl.style.display = kick ? '' : 'none';

      /* ② 核心金额：视觉焦点，等宽数字 */
      const valEl = pop.querySelector('.pp-val');
      /* 原位换点时先取消上一轮还在跑的滚轮句柄，防止旧句柄收尾把旧金额原文写回新内容 */
      if (pop.__pmNumHandle) {
        try { if (typeof pop.__pmNumHandle.cancel === 'function') pop.__pmNumHandle.cancel(); } catch (_) {}
        pop.__pmNumHandle = null;
      }
      valEl.textContent = (opts && opts.valueText) || (first.value == null ? '—' : fmt(first.value));
      if (countLike && !(opts && opts.valueText)) valEl.appendChild(el('span', 'unit', '笔'));

      /* ③ 补充上下文：笔数（接口返回，随后补进来）+ 占本图比例（本图自己的数） */
      const ctxEl = pop.querySelector('.pp-ctx');
      ctxEl.textContent = '';
      if (Number.isFinite(opts.count)) ctxEl.appendChild(el('span', 'pp-chip', opts.count + ' 笔'));
      const pct = pointShare(block, category, vals);
      if (pct != null) {
        const chip = el('span', 'pp-chip brand');
        chip.appendChild(el('span', null, '占本图'));
        chip.appendChild(el('b', null, (pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)) + '%'));
        ctxEl.appendChild(chip);
      }
      ctxEl.style.display = ctxEl.childElementCount ? '' : 'none';

      /* 多数值（多系列）：逐系列列出来 */
      const rowsEl = pop.querySelector('.pp-rows');
      rowsEl.textContent = '';
      if (vals.length > 1) {
        vals.forEach((v, i) => {
          const r = el('div', 'r');
          const nm = el('div', 'nm');
          const dot = el('i');
          dot.style.background = PALETTE[i % PALETTE.length];
          nm.appendChild(dot);
          nm.appendChild(el('span', null, String(v.name || '数值')));
          r.appendChild(nm);
          r.appendChild(el('b', null, fmt(v.value)));
          rowsEl.appendChild(r);
        });
        rowsEl.style.display = '';
      } else {
        rowsEl.style.display = 'none';
      }

      /* 口径说明（不是操作，压在最后） */
      const srcEl = pop.querySelector('.pp-src');
      srcEl.textContent = '';
      srcEl.appendChild(el('span', 'k', '数据来源'));
      const line1 = el('div');
      line1.appendChild(el('b', null, src.main || '本机年度账本'));
      srcEl.appendChild(line1);
      if (src.detail) srcEl.appendChild(el('div', 'sub', src.detail));

      /* ④ 深入操作：查账核对是本产品主任务 —— 逐笔记录做实底主按钮 */
      const foot = pop.querySelector('.pp-foot');
      foot.textContent = '';
      foot.hidden = !block && !opts.action;
      foot.style.display = foot.hidden ? 'none' : '';
      if (!block && opts.action) {
        const btn = el('button', 'pp-btn primary', opts.action.label);
        btn.type = 'button';
        btn.onclick = () => { dismissPointPop(); opts.action.run(); };
        foot.appendChild(btn);
      } else if (isStat) {
        const b1 = el('button', 'pp-btn primary', '查看指标来源');
        b1.type = 'button';
        b1.onclick = () => { closePointPop(); openStat(block); };
        foot.appendChild(b1);
      } else if (block) {
        const config = block.config || {};
        const group = (config.group_by || [])[0];
        const hasRecords = !!(block.id && config.table_name && group && group.field_name && group.field_name !== '指标行');
        if (hasRecords) {
          const b1 = el('button', 'pp-btn primary', '查看逐笔记录');
          b1.type = 'button';
          b1.onclick = () => { clearChartSelection(document); openChartPointNow(block, category, values, opts); };
          foot.appendChild(b1);
        }
        const b2 = el('button', hasRecords ? 'pp-btn ghost' : 'pp-btn primary', '查看详细图表');
        b2.type = 'button';
        b2.onclick = () => { closePointPop(); openFull(block); };
        foot.appendChild(b2);
      }

      if (isUpdate && !motionReduced()) {
        const bodyEl = pop.querySelector('.pp-body');
        bodyEl.classList.remove('pp-swap');
        void bodyEl.offsetWidth;
        bodyEl.classList.add('pp-swap');
      }
    }

    /* 顺手核对笔数：和底部抽屉共用同一个缓存，进抽屉时就不用再等一次 */
    function loadPointCount(pop, model) {
      const opts = model.opts || {};
      const block = model.block;
      const category = model.category;
      const seq = ++pointPopSeq;
      pop._ppSeq = seq;
      const stale = pop.querySelector('.pp-chip-count');
      if (stale) stale.remove();
      const ctxEl = pop.querySelector('.pp-ctx');
      if (ctxEl && !ctxEl.childElementCount) ctxEl.style.display = 'none';
      const blockId = (block && block.id) || (opts && opts.blockId) || '';
      if (!block || !blockId || category == null || category === '') return;
      const first = (model.values || [])[0] || {};
      /* 数值本身就是笔数时不再重复报一遍 */
      if (/记录数|笔数|数量|件数|人数|次数/.test(String(first.name || ''))) return;
      const qs = new URLSearchParams({
        dashboard: String(opts.dashboardId || boardId || ''),
        block: String(blockId), category: String(category),
      }).toString();
      const show = (res) => {
        /* 内容已经换成别的数据点了：旧响应直接丢掉，不要串台 */
        if (!pop.isConnected || pop._ppSeq !== seq || pop._closing) return;
        if (!res || res.noDetail) return;
        const count = Number(res.count == null ? (res.total || 0) : res.count);
        if (!Number.isFinite(count)) return;
        const chip = el('span', 'pp-chip pp-chip-count');
        chip.appendChild(el('b', null, count.toLocaleString('zh-CN')));
        chip.appendChild(el('span', null, '笔'));
        const ctx = pop.querySelector('.pp-ctx');
        ctx.insertBefore(chip, ctx.firstChild);
        ctx.style.display = '';
        placePointPop(false);
      };
      const cached = pointCache.get(qs);
      if (cached && Date.now() - cached.t < 30000) { show(cached.body); return; }
      api('/api/ledger/chart-point?' + qs).then((r) => {
        if (r && r.status === 200 && r.body) { pointCache.set(qs, { t: Date.now(), body: r.body }); show(r.body); }
      }).catch(() => {});
    }

    /* 贴着数据点弹的小卡片。已有卡片时原地更新内容 + 平滑挪位置（可中断，不叠卡） */
    function openPointPop(node, block, category, values, opts) {
      if (!pointPopAnchorAlive(node)) return;
      const model = { node: node || pointPopAnchor, block, category, values, opts: opts || {} };
      let pop = document.getElementById(POINT_POP_ID);
      if (pop && pop._closing) {
        /* 正好在退场途中又被点了：救回来继续用，避免"闪一下再弹一张" */
        pop._closing = false;
        pop.style.pointerEvents = '';
        try { pop.getAnimations().forEach((a) => a.cancel()); } catch (e) { /* 老浏览器没有 WAAPI */ }
      }
      if (pop) {
        setPointPopAnchor(model.node);
        renderPointPop(pop, model, true);
        placePointPop(true);
        if (!pop.isConnected) return;
        loadPointCount(pop, model);
        bindPointPop();
        return pop;
      }
      pop = buildPointPop();
      document.body.appendChild(pop);
      setPointPopAnchor(model.node);
      renderPointPop(pop, model, false);
      placePointPop(false);
      if (!pop.isConnected) return;
      loadPointCount(pop, model);
      bindPointPop();
      /* 新弹的小卡片：短版局部进入，只让核心金额 .pp-val 落定一次；原位更新（上面 return 分支）不重播 */
      try {
        const popPlan = pmDetailEnter(pop, 'lg-point-pop');
        pop.__pmNumHandle = pmDetailNumbers(pop, popPlan, 'lg-point-pop');
      } catch (_) {}
      return pop;
    }
    function openChartPointNow(block, category, values, opts) {
      const old = document.getElementById('lg-point');
      if (old) old.remove();
      const lastFocus = document.activeElement;
      const ctx = opts || {};
      const vals = (values || []).filter((x) => x && Number.isFinite(Number(x.value)));
      const first = vals[0];
      const countLike = !!(first && /记录数|笔数|数量|件数|人数|次数/.test(String(first.name || '')));
      const fmtPointValue = (v) => {
        const n = Number(v) || 0;
        return countLike ? n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : money(n);
      };
      const wrap = el('div', 'lg-point');
      wrap.id = 'lg-point';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      const card = el('div', 'lg-point-card');
      const head = el('div', 'lg-point-head');
      const tx = el('div', 'tx');
      tx.appendChild(el('div', 'lg-point-kicker', '数据点'));
      tx.appendChild(el('div', 'lg-point-title', String((block && block.name) || category || '图表')));
      tx.appendChild(el('div', 'lg-point-sub', String(category == null ? '—' : category)));
      head.appendChild(tx);
      const close = el('button', 'lg-point-x', '✕');
      close.type = 'button';
      close.setAttribute('aria-label', '关闭');
      head.appendChild(close);
      card.appendChild(head);
      const body = el('div', 'lg-point-body');
      const summary = el('div', 'lg-point-summary');
      const big = el('div', 'big', first ? fmtPointValue(first.value) : '—');
      summary.appendChild(big);
      const cnt = el('span', 'cnt', '正在核对笔数…');
      summary.appendChild(cnt);
      if (vals.length > 1) summary.appendChild(el('span', 'nm', vals.map((v) => `${v.name} ${fmtPointValue(v.value)}`).join(' · ')));
      body.appendChild(summary);
      const tools = el('div', 'lg-point-tools');
      const fullBtn = el('button', 'primary', '打开大图');
      fullBtn.type = 'button';
      fullBtn.onclick = () => { wrap.remove(); openFull(block); };
      tools.appendChild(fullBtn);
      if (!block) fullBtn.style.display = 'none';
      body.appendChild(tools);
      const list = el('div', 'lg-point-list');
      list.setAttribute('aria-busy', 'true');
      list.appendChild(el('div', 'lg-point-hint', '正在读取逐笔记录…'));
      body.appendChild(list);
      card.appendChild(body);
      wrap.appendChild(card);
      document.body.appendChild(wrap);
      wrap.tabIndex = -1;
      try { wrap.focus({ preventScroll: true }); } catch (_) { try { wrap.focus(); } catch (__) {} }
      /* 数据点浮层：短版轻到达（无整页骨架/不重播页面到达），只让核心金额 .big 落定一次，其余字段/按钮静态 */
      try {
        const pointPlan = pmDetailEnter(wrap, 'lg-point');
        wrap.__pmNumHandle = pmDetailNumbers(wrap, pointPlan, 'lg-point');
      } catch (_) {}

      const onKey = (e) => { if (e.key === 'Escape') closeDrawer(); };
      let closing = false;
      const closeDrawer = () => {
        if (closing) return;
        closing = true;
        if (wrap.__pmNumHandle) { try { if (typeof wrap.__pmNumHandle.cancel === 'function') wrap.__pmNumHandle.cancel(); } catch (_) {} wrap.__pmNumHandle = null; }
        document.removeEventListener('keydown', onKey);
        wrap.classList.add('lg-point-closing');
        setTimeout(() => {
          wrap.remove();
          if (lastFocus && typeof lastFocus.focus === 'function') {
            try { lastFocus.focus({ preventScroll: true }); } catch (_) {}
          }
        }, 170);
      };
      close.onclick = closeDrawer;
      /* 打开后 320ms 内的点击不算"点背景关闭"：用户觉得"没反应"再补一下时，
         那一下正好落在遮罩上，会把刚弹出来的抽屉当场关掉。 */
      const openedAt = Date.now();
      wrap.addEventListener('click', (e) => {
        if (e.target !== wrap) return;
        if (Date.now() - openedAt < 320) return;
        closeDrawer();
      });
      document.addEventListener('keydown', onKey);

      function renderRows(res) {
        list.removeAttribute('aria-busy');
        list.innerHTML = '';
        if (!res) return;
        if (res.noDetail) {
          cnt.textContent = '';
          const hint = el('div', 'lg-point-hint', res.reason || '这个图表没有逐条记录可下钻。');
          list.appendChild(hint);
          return;
        }
        if (res.values && res.values.length) {
          const v0 = res.values[0];
          if (v0 && Number.isFinite(Number(v0.value))) {
            /* 明细返回的是更权威的金额：取消尚在滚的旧句柄并直接落真值，防止旧句柄收尾回写旧文本 */
            if (wrap.__pmNumHandle) { try { if (typeof wrap.__pmNumHandle.cancel === 'function') wrap.__pmNumHandle.cancel(); } catch (_) {} wrap.__pmNumHandle = null; }
            big.textContent = fmtPointValue(v0.value);
          }
        } else if (res.totalAmount != null) {
          if (wrap.__pmNumHandle) { try { if (typeof wrap.__pmNumHandle.cancel === 'function') wrap.__pmNumHandle.cancel(); } catch (_) {} wrap.__pmNumHandle = null; }
          big.textContent = /记录数|笔数|数量|件数|人数|次数/.test(String(res.amountField || ''))
            ? Number(res.totalAmount).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
            : (res.amountField ? money(res.totalAmount) : String(res.totalAmount));
        }
        const count = Number(res.count == null ? (res.total || 0) : res.count);
        if (Number.isFinite(count)) cnt.textContent = `${count} 笔`;
        if (res.mergedOther) list.appendChild(el('div', 'lg-point-hint', '「其他」是第 4 名以后分类的合并；下方为这些分类的全部记录。'));
        /* 数据来源：一张中性底色的小卡，写清楚表 / 字段 / 汇总方式，不再用黄色警示框 */
        const srcInfo = pointSource(block);
        if (srcInfo.main || res.amountField) {
          const srcBox = el('div', 'lg-point-src');
          srcBox.appendChild(el('span', 'k', '数据来源'));
          const l1 = el('div');
          l1.appendChild(el('b', null, srcInfo.main || '本机年度账本'));
          srcBox.appendChild(l1);
          const sub = [srcInfo.detail, res.amountField && res.amountField !== '金额'
            ? `${countLike ? '数值字段' : '金额字段'}：${res.amountField} · 汇总到分` : ''].filter(Boolean).join(' · ');
          if (sub) srcBox.appendChild(el('div', 'sub', sub));
          list.appendChild(srcBox);
        }
        const rows = res.rows || [];
        if (!rows.length) {
          list.appendChild(el('div', 'lg-point-empty', '没有逐笔记录可展示；图表值已经按当前口径汇总。'));
          return;
        }
        list.appendChild(el('div', 'lg-point-sec', '逐笔记录'));
        const scroller = el('div', 'lg-point-scroll');
        const keys = Object.keys(rows[0] || {}).filter((k) => !k.startsWith('_'));
        const pointCols = [];
        const dateKey = keys.find((k) => /完成时间|日期|时间/.test(k));
        const amountKey = keys.find((k) => /报销金额|金额|应付|费用|支出/.test(k));
        for (const k of ['单号', dateKey, amountKey, '完成时间', '报销金额', '金额', '申请状态', '提交人', '状态']) {
          if (k && keys.includes(k) && !pointCols.includes(k) && pointCols.length < 4) pointCols.push(k);
        }
        for (const k of keys) {
          if (pointCols.length >= 4) break;
          if (!pointCols.includes(k)) pointCols.push(k);
        }
        scroller.appendChild(viewTable(rows, block, pointCols.length, pointCols.length ? { cols: pointCols } : undefined));
        list.appendChild(scroller);
        list.appendChild(el('div', 'lg-point-empty', `共 ${count} 笔${rows.length < count ? `，显示前 ${rows.length} 笔` : ''}。点一行看记录全部字段。`));
      }

      const blockId = (block && block.id) || ctx.blockId || '';
      if (!block || !blockId || !category) {
        list.innerHTML = '';
        list.appendChild(el('div', 'lg-point-hint', '这是汇总图表，暂时没有可展开的逐笔记录。'));
        cnt.textContent = '';
        return;
      }
      const qs = new URLSearchParams({
        dashboard: String(ctx.dashboardId || boardId || ''),
        block: String(blockId),
        category: String(category),
      }).toString();
      const cached = pointCache.get(qs);
      if (cached && Date.now() - cached.t < 30000) {
        list.innerHTML = '';
        renderRows(cached.body);
        return;
      }
      api('/api/ledger/chart-point?' + qs).then((r) => {
        if (!wrap.isConnected) return;
        list.innerHTML = '';
        if (r.status === 403) {
          cnt.textContent = '';
          list.appendChild(el('div', 'lg-point-hint err', '明细需要成员管理员身份；汇总图仍可看。'));
          return;
        }
        if (r.status !== 200 || !r.body || r.body.ok === false) {
          cnt.textContent = '';
          list.appendChild(el('div', 'lg-point-hint err', (r.body && r.body.error) || '明细读取失败，可先看上方精确汇总。'));
          return;
        }
        pointCache.set(qs, { t: Date.now(), body: r.body });
        renderRows(r.body);
      }).catch(() => {
        if (!wrap.isConnected) return;
        list.innerHTML = '';
        cnt.textContent = '';
        list.appendChild(el('div', 'lg-point-hint err', '明细读取失败；图表上的精确汇总仍可用。'));
      });
    }

    /* ---------------- 全屏图表面板：从卡片位置展开 / 收回卡片（A+B 的空间连续性） ---------------- */
    function sheetCardEl(box) {
      const id = box && box.dataset ? box.dataset.blockId : '';
      if (!id) return null;
      return document.querySelector('.lg-b[data-block-id="' + String(id).replace(/["\\]/g, '') + '"]');
    }
    function cardFrames(box, card) {
      const r = box.getBoundingClientRect();
      const c = card && card.getBoundingClientRect();
      if (!r.width || !r.height || !c || !c.width || !c.height) return null;
      const sx = Math.max(0.06, c.width / r.width);
      const sy = Math.max(0.06, c.height / r.height);
      const ox = (c.left + c.width / 2) - (r.left + r.width / 2);
      const oy = (c.top + c.height / 2) - (r.top + r.height / 2);
      return { small: `translate(${Math.round(ox)}px,${Math.round(oy)}px) scale(${sx.toFixed(3)},${sy.toFixed(3)})` };
    }
    function animateSheetOpen(box, key) {
      if (!box) return null;
      /* 详情浮层（全屏图/指标来源/记录）：短版轻到达（arrive，无全页光/无 blur），不创建整页骨架；
         reduced 时由 arrive 只做 120ms 淡入直接真值；旧卡片位 WAAPI 仅在 PageMotion 完全缺席时兜底。 */
      const pmPlan = pmDetailEnter(box, key || 'ledger-detail');
      const P = pmGet();
      const pmHandled = !!(P && (typeof P.reveal === 'function' || typeof P.arrive === 'function' || typeof P.fade === 'function'));
      if (pmHandled || motionReduced() || typeof box.animate !== 'function') return pmPlan;
      /* PageMotion 缺席时的兜底：保留旧卡片位展开，但已由 pmDetailEnter 处理过的路径不会重复起。 */
      const frames = cardFrames(box, sheetCardEl(box));
      const anim = frames
        ? box.animate([{ transform: frames.small, opacity: 0.5 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2,.85,.25,1)' })
        : box.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
      try { anim.finished.catch(() => {}); } catch (_) {}
      return pmPlan;
    }
    function closeSheet(box) {
      if (!box || box._lgClosing) return;
      box._lgClosing = true;
      box.classList.add('lg-closing');
      const frames = motionReduced() || typeof box.animate !== 'function' ? null : cardFrames(box, sheetCardEl(box));
      if (!frames) { box.remove(); return; }
      const anim = box.animate([{ transform: 'none', opacity: 1 }, { transform: frames.small, opacity: 0 }],
        { duration: 200, easing: 'cubic-bezier(.4,0,.6,1)' });
      const gone = () => { if (box.parentElement) box.remove(); };
      anim.onfinish = gone;
      anim.oncancel = gone;
      setTimeout(gone, 340);
    }

    /* ---------------- 全屏图表：点卡片进来，点数据行看数值，没数据就说没数据 ---------------- */
    function openFull(block, preselect) {
      clearChartSelection(document);
      const old = document.getElementById('lg-full');
      if (old) old.remove();
      const box = document.createElement('div');
      box.id = 'lg-full';
      box.dataset.blockId = String(block.id || '');
      /* 带上 .lg：详情大图里的选中框 / 图例 / 表格等样式都写在 .lg 作用域下，
       少了这个 class，组合图与柱状图的透明选中框就会掉成 SVG 默认的黑色实心块 */
      box.className = 'lg-full lg';
      const head = document.createElement('div');
      head.className = 'lg-full-head';
      const ttl = el('div', 'lg-full-title', block.name);
      const close = el('button', 'lg-full-x', '✕');
      close.type = 'button';
      close.onclick = () => { closeChartPointWithin(box); closeSheet(box); };
      head.appendChild(ttl); head.appendChild(close);
      box.appendChild(head);

      const body = el('div', 'lg-full-body');
      const cats = block.categories || [];
      const ser = block.series || [];

      /* 表格视图块：展开时把记录整张表列出来，列数放宽 */
      if (block.type === 'view') {
        const sample = block.sample || [];
        if (!sample.length) {
          const empty = el('div', 'lg-full-empty');
          empty.appendChild(el('div', 'big', '暂无数据'));
          empty.appendChild(el('div', 'sub', block.reason || '这个视图还没有记录'));
          body.appendChild(empty);
        } else {
          const wrap = el('div', 'lg-full-chart');
          wrap.appendChild(viewTable(sample, Object.assign({}, block, { __full: true }), 8));
          body.appendChild(wrap);
          body.appendChild(el('div', 'lg-viewfoot', `共 ${block.rows || sample.length} 条${block.shown && block.shown < (block.rows || 0) ? `，显示前 ${block.shown} 条` : ''}`));
        }
      } else if (!cats.length || !ser.length) {
        const empty = el('div', 'lg-full-empty');
        empty.appendChild(el('div', 'big', '暂无数据'));
        empty.appendChild(el('div', 'sub', block.reason || '这一年还没有记录，报一笔后图表会自动出现'));
        body.appendChild(empty);
      } else {
        const chartWrap = el('div', 'lg-full-chart');
        const fullCtx = { block, dashboardId: boardId, big: true, pointDelay: (block.type === 'pie' || block.type === 'ring') ? 240 : 130 };
        /* 详情图按“实际像素”渲染：手机上 900 宽的 SVG 被缩到 330，字只有 4px。
           这里用视口算真实画布尺寸，保证 1:1 显示、字够大。 */
        const vw = Math.max(120, Math.min(1100, window.innerWidth - (window.innerWidth <= 640 ? 60 : 96)));
        const vh = Math.round(Math.max(260, Math.min(460, vw * (window.innerWidth <= 640 ? 0.82 : 0.42))));
        if (block.type === 'ring' || block.type === 'pie') {
          chartWrap.appendChild(donutBlock(cats.map((c, i) => ({ name: c, 金额: (ser[0] ? ser[0].data[i] : 0) })), null, {
            label: /收入/.test(block.name) ? '收入合计'
              : /预支|备用金/.test(block.name) ? '预支合计'
              : /报销/.test(block.name) ? '报销合计'
              : '支出合计',
            hole: block.type === 'ring', ctx: fullCtx, width: Math.min(460, vw), height: vh,
          }));
        } else if (block.type === 'ranking') {
          chartWrap.appendChild(rankingList(cats.map((c, i) => ({ name: c, 金额: (ser[0] ? ser[0].data[i] : 0) })), { ctx: fullCtx }));
        } else if (block.type === 'bar') {
          chartWrap.appendChild(horizontalBars(cats.map((c, i) => ({ name: c, 金额: (ser[0] ? ser[0].data[i] : 0) })), { ctx: fullCtx }));
        } else if (block.type === 'combo') {
          chartWrap.appendChild(comboChart(cats, ser, { width: vw, height: vh, ctx: fullCtx }));
        } else if (block.type === 'funnel') {
          chartWrap.appendChild(funnelChart(cats, ser, { ctx: fullCtx }));
        } else if (block.type === 'scatter') {
          chartWrap.appendChild(scatterChart(cats, ser, { ctx: fullCtx }));
        } else if (block.type === 'radar') {
          chartWrap.appendChild(radarChart(cats, ser, { ctx: fullCtx }));
        } else if (block.type === 'wordCloud') {
          chartWrap.appendChild(wordCloud(cats, ser, { ctx: fullCtx }));
        } else if (block.type === 'column') {
          /* 详情页：柱高用平方根压缩 + 最小可见高度，柱顶标精确值；比例只作示意 */
          chartWrap.appendChild(simpleBars(cats, ser, { width: vw, height: vh, compressed: true, showValues: true, minBar: 8, ctx: fullCtx }));
        } else {
          chartWrap.appendChild(simpleLine(cats, ser, { width: vw, height: vh, maxPoints: 120, area: block.type === 'area', ctx: fullCtx }));
        }
        body.appendChild(chartWrap);
        if (block.type === 'column') {
          chartWrap.appendChild(el('div', 'lg-full-note', '柱高为示意比例（平方根压缩），非精确线性比例；空间不足时省略柱顶标签，精确数值始终可在下方列表查看。'));
        }
        if (ser.length > 1 && !['ring', 'pie', 'ranking', 'bar'].includes(block.type)) chartWrap.appendChild(seriesLegend(ser));

        // 数值清单：点一行高亮，数字直接读
        const list = el('div', 'lg-full-list');
        const total = ser[0] ? ser[0].data.reduce((a, b) => a + (Number(b) || 0), 0) : 0;
        const withPct = ser.length === 1 && total > 0;
        const cols = `minmax(96px,1fr) repeat(${ser.length}, minmax(78px,max-content))${withPct ? ' 46px' : ''}`;
        /* 多列金额必须有表头：否则四列数字分不清对应哪个系列 */
        const head = el('div', 'lg-full-row head');
        head.style.gridTemplateColumns = cols;
        head.appendChild(el('span', 'n', '类别'));
        ser.forEach((s2) => head.appendChild(el('span', 'v', s2.name || '数值')));
        if (withPct) head.appendChild(el('span', 'p', '占比'));
        list.appendChild(head);
        cats.forEach((c, i) => {
          const row = el('button', 'lg-full-row');
          row.type = 'button';
          row.style.gridTemplateColumns = cols;
          row.appendChild(el('span', 'n', String(c)));
          ser.forEach((s2) => row.appendChild(el('span', 'v', money(s2.data[i] || 0))));
          if (withPct) {
            const pct = Math.round(((ser[0].data[i] || 0) / total) * 100);
            row.appendChild(el('span', 'p', pct + '%'));
          }
          row.onclick = () => {
            Array.from(list.children).forEach((x) => x.classList.remove('on'));
            row.classList.add('on');
            tip.textContent = `${c}：` + ser.map((s2) => `${s2.name} ${money(s2.data[i] || 0)}`).join('　');
            openChartPoint(block, c, ser.map((s2) => ({ name: s2.name || '数值', value: Number(s2.data[i]) || 0 })), fullCtx, row);
          };
          list.appendChild(row);
        });
        const tip = el('div', 'lg-full-tip', ser.length > 2 ? '点一行看具体数值；表格可左右滑动查看全部列' : '点一行看具体数值');
        body.appendChild(tip);
        const listWrap = el('div', 'lg-full-listwrap');
        listWrap.appendChild(list);
        body.appendChild(listWrap);
        /* 从卡片扇区放大进来的：先把点中的那行数据高亮出来，逐笔明细等用户再点 */
        if (preselect) {
          const idx = cats.indexOf(preselect);
          const pickedRow = idx >= 0 ? list.children[idx] : null;
          if (pickedRow) {
            pickedRow.classList.add('on');
            tip.textContent = `${preselect}：` + ser.map((s2) => `${s2.name} ${money(s2.data[idx] || 0)}`).join('　');
            try { pickedRow.scrollIntoView({ block: 'nearest' }); } catch (_) {}
          }
        }
      }
      box.appendChild(body);

      const foot = el('div', 'lg-full-foot');
      const drill = el('button', 'lg-btn primary', '看明细');
      drill.type = 'button';
      drill.onclick = () => {
        const cfg = block.config || {};
        window.dispatchEvent(new CustomEvent('ledger:drill', {
          detail: { table: cfg.table_name || '', group: block.name, month: state.month, year: state.year },
        }));
        closeSheet(box);
      };
      foot.appendChild(drill);
      box.appendChild(foot);
      document.body.appendChild(box);
      scaleChartText(box);
      const fullPlan = animateSheetOpen(box, 'lg-full');
      pmDetailDraw(box, fullPlan, 'lg-full-chart');
    }

    /* 指标卡点开：把这个数字从哪张表、哪个字段、什么聚合来，完整摊开。 */
    function openStat(block) {
      const old = document.getElementById('lg-stat');
      if (old) old.remove();
      const box = el('div', 'lg-full');
      box.id = 'lg-stat';
      box.dataset.blockId = String(block.id || '');
      box.style.zIndex = '114';
      const head = el('div', 'lg-full-head');
      head.appendChild(el('div', 'lg-full-title', '指标来源'));
      const close = el('button', 'lg-full-x', '✕');
      close.type = 'button';
      close.onclick = () => closeSheet(box);
      head.appendChild(close);
      box.appendChild(head);

      const body = el('div', 'lg-full-body');
      const card = el('div', 'lg-statcard');
      card.appendChild(el('div', 'lg-stat-kicker', '看板指标'));
      card.appendChild(el('div', 'lg-stat-name', block.name));
      card.appendChild(el('div', 'lg-stat-value', statText(block)));
      const config = block.config || {};
      const series = (config.series || [])[0] || {};
      const rows = [
        ['取值字段', series.field_name || '—'],
        ['来源表', config.table_name || '—'],
        ['统计方式', rollupCn(series.rollup) || '—'],
        ['统计范围', (config.viewModel && config.viewModel.rules && config.viewModel.rules.statistics && config.viewModel.rules.statistics.description) || '当前看板可见的全部记录'],
      ];
      rows.forEach(([k, v]) => {
        const row = el('div', 'lg-stat-row');
        row.appendChild(el('span', 'k', k));
        row.appendChild(el('span', 'v', String(v)));
        card.appendChild(row);
      });
      const preview = el('div', 'lg-stat-preview');
      preview.setAttribute('aria-busy', 'true');
      preview.appendChild(el('div', 'lg-point-hint', '正在读取来源记录…'));
      card.appendChild(preview);
      const drillToSource = () => {
        window.dispatchEvent(new CustomEvent('ledger:drill', {
          detail: { table: config.table_name || '', group: block.name, month: state.month, year: state.year },
        }));
        closeSheet(box);
      };
      const previewUrl = '/api/ledger/drilldown?metric=' + encodeURIComponent(config.table_name || '')
        + '&field=' + encodeURIComponent(series.field_name || '') + '&page=1';
      // 数据到达后清空骨架与来源记录占位，内容静态替换（不再逐段淡入）
      const replacePreview = (build) => {
        preview.removeAttribute('aria-busy');
        preview.innerHTML = '';
        /* 来源记录是次要信息：数据到达后静态替换，不再单独播淡入仪式 */
        const fade = el('div');
        build(fade);
        preview.appendChild(fade);
      };
      api(previewUrl).then((r) => {
        if (r.status !== 200 || !r.body || !Array.isArray(r.body.rows) || !r.body.rows.length) {
          replacePreview((f) => {
            f.appendChild(el('div', 'lg-stat-preview-empty', '这个指标暂时没有可展开的明细；口径见上方来源表与统计范围。'));
            const go = el('button', 'lg-stat-preview-more', '去记录页查看 ›');
            go.type = 'button'; go.onclick = drillToSource; f.appendChild(go);
          });
          return;
        }
        replacePreview((f) => {
          const head = el('div', 'lg-stat-preview-head');
          head.appendChild(el('span', null, '来源记录 · 前 5 条'));
          head.appendChild(el('span', 'lg-stat-preview-total', `共 ${r.body.total} 条`));
          f.appendChild(head);
          f.appendChild(viewTable(r.body.rows.slice(0, 5), block, 4));
          const more = el('button', 'lg-stat-preview-more', '查看全部来源记录 ›');
          more.type = 'button';
          more.onclick = drillToSource;
          f.appendChild(more);
        });
      }).catch(() => {
        replacePreview((f) => f.appendChild(el('div', 'lg-stat-preview-empty', '暂时读不到来源记录；口径见上方来源表与统计范围。')));
      });
      card.appendChild(el('div', 'lg-stat-note', '这个数字由本地账本引擎按来源表实时计算，源表新增或修改后会自动重算；上方已直接列出前 5 条来源记录。'));
      const acts = el('div', 'lg-stat-act');
      const shut = el('button', '', '关闭');
      shut.type = 'button';
      shut.onclick = () => closeSheet(box);
      acts.appendChild(shut);
      card.appendChild(acts);
      body.appendChild(card);
      box.appendChild(body);
      document.body.appendChild(box);
      const statPlan = animateSheetOpen(box, 'lg-stat');
      pmDetailNumbers(box, statPlan, 'lg-stat');
    }

    /* 表格行点开：显示这条记录的全部字段，不离开当前看板。 */
    function openRecord(row) {
      const old = document.getElementById('lg-record');
      if (old) old.remove();
      const box = el('div', 'lg-full');
      box.id = 'lg-record';
      box.style.zIndex = '118';
      const head = el('div', 'lg-full-head');
      head.appendChild(el('div', 'lg-full-title', '记录详情'));
      const close = el('button', 'lg-full-x', '✕');
      close.type = 'button';
      close.onclick = () => closeSheet(box);
      head.appendChild(close);
      box.appendChild(head);
      const body = el('div', 'lg-full-body');
      const card = el('div', 'lg-statcard');
      card.appendChild(el('div', 'lg-stat-kicker', 'SOURCE RECORD'));
      card.appendChild(el('div', 'lg-stat-name', String(row.单号 || row.序号 || '一条记录')));
      const fields = Object.keys(row).filter((k) => !k.startsWith('_'));
      const pretty = (v) => {
        if (v == null || v === '') return '—';
        if (Array.isArray(v)) return v.length ? v.map(pretty).join('、') : '—';
        if (typeof v === 'object') return JSON.stringify(v);
        if (typeof v === 'boolean') return v ? '是' : '否';
        return /^\d{4}-\d{2}-\d{2}T/.test(String(v)) ? String(v).slice(0, 19).replace('T', ' ') : String(v);
      };
      fields.forEach((k) => {
        const line = el('div', 'lg-stat-row');
        line.appendChild(el('span', 'k', k));
        line.appendChild(el('span', 'v', pretty(row[k])));
        card.appendChild(line);
      });
      body.appendChild(card);
      box.appendChild(body);
      document.body.appendChild(box);
      animateSheetOpen(box, 'lg-record');
    }

    function cleanBoardName(name) {
      return String(name || '看板')
        .replace(/^家庭备用金\s*·\s*预支专账\d{4}$/, '预支专账')
        .replace(/^家庭本月总账$/, '本月总账')
        .replace(/^家庭年度总账$/, '年度总账');
    }

    function boardKind(block) {
      if (block.type === 'statistics') return 'stat';
      if (block.type === 'view') return 'view';
      if (['line', 'area', 'column', 'bar', 'ring', 'pie', 'ranking', 'combo', 'funnel', 'scatter', 'radar', 'wordCloud', 'unknown'].includes(block.type)) return 'chart';
      return 'text';
    }

    function applyBoardFilter() {
      const q = boardQuery.trim().toLowerCase();
      const total = charts.querySelectorAll('.lg-b').length;
      let shown = 0;
      charts.querySelectorAll('.lg-sec').forEach((sec) => {
        let any = false;
        sec.querySelectorAll('.lg-b').forEach((b) => {
          const title = String((b.querySelector('.bt') || {}).textContent || '').toLowerCase();
          const typeOk = boardType === 'all' || boardKind({ type: b.dataset.type }) === boardType;
          const qOk = !q || title.includes(q) || String(b.textContent || '').toLowerCase().includes(q);
          const visible = typeOk && qOk;
          b.hidden = !visible;
          if (visible) any = true;
        });
        sec.hidden = !any;
        if (any) shown += sec.querySelectorAll('.lg-b:not([hidden])').length;
      });
      const count = boardFilter.querySelector('.lg-fcount');
      if (count) count.textContent = q || boardType !== 'all' ? `显示 ${shown} / ${total} 个区块` : `共 ${total} 个区块`;
    }

    function renderBoardFilter() {
      boardFilter.innerHTML = '';
      const inp = el('input');
      inp.type = 'search';
      inp.placeholder = '搜索指标、图表或视图';
      inp.value = boardQuery;
      inp.setAttribute('aria-label', '搜索看板区块');
      inp.oninput = () => { boardQuery = inp.value; applyBoardFilter(); };
      boardFilter.appendChild(inp);
      [['all', '全部'], ['stat', '指标卡'], ['chart', '图表'], ['view', '视图']].forEach(([v, label]) => {
        const b = el('button', 'lg-filterchip' + (boardType === v ? ' on' : ''), label);
        b.type = 'button';
        b.onclick = () => { boardType = v; renderBoardFilter(); applyBoardFilter(); };
        boardFilter.appendChild(b);
      });
      const count = el('span', 'lg-fcount');
      boardFilter.appendChild(count);
      applyBoardFilter();
      /* 首帧绘制：等这一帧的布局落定，按每张卡的画布真实像素把图表画一遍 */
      requestAnimationFrame(() => {
        try { pmScheduleLazyScan(); } catch (_) {}
      });
    }

    let boardCache = null;
    let boardLoading = false;
    /* 预加载铺进来的数据：先放这里，等对应的渲染函数来取（取完即删，只消费一次） */
    let seededBoard = null;
    let seededList = null;

    /* 页面生命周期：mount / reload 各开一轮，rAF 与定时器回调先比对 chunk 再动 DOM。
       预加载被取消、或者中途又 reload 了一次，老的这一批就地作废，不再画骨架、不再填充。 */
    let chunk = 0;
    const validChunk = (n) => n === chunk;

    // 配置尚未返回，只挂真实工具条；区块数量、类型与位置不做猜测。
    let skelShowing = false;
    let boardStatus = null;
    function boardHasContent() { return !!charts.querySelector('.lg-b'); }
    function boardChrome() {
      if (boardBar.childElementCount) return;
      const crumb = el('div', 'lg-bcrumb');
      crumb.append(el('span', 'k', '看板'), el('span', 'sep', '/'), el('strong', 'lg-value-slot'), el('span', 'lg-live', '本地实时'));
      const tabs = el('div', 'lg-btabs');
      const tools = el('div', 'lg-btools');
      const filter = el('button', 'lg-tool', '筛选');
      const refresh = el('button', 'lg-tool', '刷新');
      filter.type = refresh.type = 'button';
      filter.disabled = refresh.disabled = true;
      tools.append(filter, refresh);
      boardBar.append(crumb, tabs, tools);
    }

    function dropForeignSkeleton() {
      try {
        const inner = root && root.closest ? root.closest('.fl-inner') : null;
        if (inner) inner.querySelectorAll(':scope > [data-fl-skeleton]').forEach((x) => x.remove());
        if (root) root.querySelectorAll('[data-fl-skeleton]').forEach((x) => x.remove());
      } catch (_) {}
    }

    function scheduleSkeletonSoon() {
      if (skelShowing || boardHasContent()) return;
      dropForeignSkeleton();
      boardChrome();
      const name = boardBar.querySelector('strong');
      name.dataset.state = 'loading';
      name.setAttribute('aria-busy', 'true');
      charts.setAttribute('aria-busy', 'true');
      if (!boardStatus) { boardStatus = el('div', 'lg-board-status'); boardStatus.setAttribute('role', 'status'); }
      if (boardStatus.parentNode !== charts) charts.prepend(boardStatus);
      charts.querySelectorAll('.lg-error-state,.lg-empty-state').forEach((x) => x.remove());
      boardStatus.hidden = false;
      boardStatus.textContent = '正在读取看板配置…';
      skelShowing = true;
      setLgState('skeleton');
    }
    function cancelSkeleton() {
      skelShowing = false;
      charts.removeAttribute('aria-busy');
      if (boardStatus) boardStatus.hidden = true;
    }
    function clearBoardSkeleton() {
      cancelSkeleton();
      const name = boardBar.querySelector('strong[data-state="loading"]');
      if (name) { name.dataset.state = 'error'; name.textContent = '—'; name.removeAttribute('aria-busy'); }
    }

    /* 空态：数据侧没有可画的东西（不是失败）。标题 + 一句说明 + 去报一笔 */
    function emptyStateNode(opts) {
      const o = opts || {};
      const box = el('div', 'lg-empty-state');
      box.setAttribute('role', 'status');
      box.appendChild(el('div', 'lg-es-title', o.title || '还没有可展示的数据'));
      box.appendChild(el('div', 'lg-es-desc', o.desc || '本地账本里还没有能画成看板的记录。去报一笔，审批完成后看板会自动出现数据。'));
      if (o.action !== false) {
        const a = el('a', 'lg-es-act', o.action || '去报一笔');
        a.href = o.href || '/';
        box.appendChild(a);
      }
      return box;
    }

    /* 错态：读取失败 + 「重试」。retry 由调用方给，内部一律复用现有的 load() / loadBoard() */
    function errorStateNode(msg, retry) {
      const box = el('div', 'lg-error-state');
      box.setAttribute('role', 'alert');
      box.appendChild(el('div', 'lg-es-title', '看板没读出来'));
      box.appendChild(el('div', 'lg-es-desc', msg || '读取本地账本时出错了。数据都在本机，重新取一次通常就好了。'));
      const btn = el('button', 'lg-es-act', '重试');
      btn.type = 'button';
      btn.onclick = () => {
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = '正在重试…';
        const back = () => { btn.disabled = false; btn.textContent = '重试'; };
        Promise.resolve((retry || load)()).then(back, back);
      };
      box.appendChild(btn);
      return box;
    }

    /* 看板区整块换成错态（只在还没有真实内容时用） */
    function showBoardError(msg) {
      clearBoardSkeleton();
      dropForeignSkeleton();
      charts.querySelectorAll('.lg-error-state').forEach((x) => x.remove());
      clearOverviewSkeleton();
      const errBox = errorStateNode(msg, () => load({ cause: 'retry', force: true }));
      charts.appendChild(errBox);
      pmSoftFade(errBox);
      setLgState('error');
    }

    /* 已有内容时刷新失败：只补一条行内提示，已经画出来的卡一张都不撤 */
    function showBoardNote(msg, opts) {
      const soft = !!(opts && opts.soft);
      boardNoteClear();
      const note = el('div', 'lg-inline-note' + (soft ? ' is-soft' : ''));
      note.setAttribute('role', 'status');
      note.appendChild(el('span', null, msg));
      const btn = el('button', 'lg-inline-retry', '重试');
      btn.type = 'button';
      btn.onclick = () => {
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = '正在重试…';
        boardNoteClear();
        load({ cause: 'retry', force: true });
      };
      note.appendChild(btn);
      boardNoteMount(note);
      pmSoftFade(note);
    }

    function setToolsBusy(on) {
      const tools = boardBar.querySelector('.lg-btools');
      if (!tools) return;
      tools.classList.toggle('busy', !!on);
      tools.setAttribute('aria-busy', on ? 'true' : 'false');
    }

    /* ---------- 编辑能力后挂 + 桌面端新建卡片按钮 + 只读说明 ---------- */
    function syncBoardEditTools() {
      try {
        const tools = boardBar.querySelector('.lg-btools');
        if (!tools) return;
        tools.querySelectorAll('.lg-add-card-btn').forEach((n) => n.remove());
        if (boardEditable && isDesktopBoardEdit()) {
          const addStat = el('button', 'lg-tool lg-add-card-btn', '＋ 新建指标卡');
          addStat.type = 'button';
          addStat.title = '在当前看板新增一张数据指标卡';
          addStat.onclick = () => openBlockEditor(null, { name: '新指标卡', type: 'statistics', pos: { x: 0, y: 999, w: 3, h: 2 } });
          const addChart = el('button', 'lg-tool lg-add-card-btn primary', '＋ 新建图表卡');
          addChart.type = 'button';
          addChart.title = '在当前看板新增一张自定义图表卡';
          addChart.onclick = () => openBlockEditor(null, { name: '新图表卡', type: 'column', pos: { x: 0, y: 999, w: 6, h: 4 } });
          tools.insertBefore(addChart, tools.firstChild);
          tools.insertBefore(addStat, tools.firstChild);
        }
      } catch (_) {}
    }

    function updateReadonlyNote() {
      try {
        syncBoardEditTools();
        if (!boardReadonlyForRole) return;
        const tools = boardBar.querySelector('.lg-btools');
        if (!tools || tools.querySelector('.lg-readonly-note')) return;
        const note = el('span', 'lg-tool lg-readonly-note', '仅家庭初始管理员可编辑');
        note.title = '仅家庭初始管理员（FIA）可在电脑端编辑看板';
        note.style.cursor = 'default';
        tools.appendChild(note);
      } catch (_) {}
    }
    function armBoardEditing() {
      if (!boardEditable || !charts) return 0;
      let n = 0;
      if (isDesktopBoardEdit()) {
        charts.querySelectorAll('.lg-b').forEach((cell) => {
          if (!cell._lgBlock || cell.__lgEditArmed) return;
          try { armEditCard(cell, cell._lgBlock); n++; } catch (_) {}
        });
      }
      updateReadonlyNote();
      return n;
    }
    let editUpgradeQueued = false;
    function queueEditUpgrade() {
      if (!boardEditable || editUpgradeQueued) return;
      if (!charts || !boardHasContent()) return;   // 还没有真实内容：等首次 paintBoard 时同步挂（boardEditable 已为 true）
      editUpgradeQueued = true;
      const run = () => { editUpgradeQueued = false; try { armBoardEditing(); } catch (_) {} };
      /* 首屏已落定后才挂编辑手柄：不挡揭示/数字/图表，不改内容 */
      const idle = (typeof window.requestIdleCallback === 'function') ? window.requestIdleCallback.bind(window) : null;
      if (idle) { try { idle(run, { timeout: 500 }); return; } catch (_) {} }
      setTimeout(run, 80);
    }

    /* ---------- 构建分片：首屏同步只建到视口底部，其余卡片/图壳用 rAF 时间片补齐（不永缺） ---------- */
    let paintSeq = 0;
    let paintJob = null;
    let lastPaintSig = '';
    let lastSyncBuilt = 0;
    let lastBuilt = 0;
    let lgPaintPerf = null;
    function cancelPaintJob() {
      const j = paintJob;
      if (!j) return;
      j.cancelled = true;
      if (j.raf) { try { cancelAnimationFrame(j.raf); } catch (_) {} j.raf = 0; }
      if (j.timer) { clearTimeout(j.timer); j.timer = 0; }
      paintJob = null;
    }
    function appendSectionShell(sec) {
      const box = el('section', 'lg-sec');
      box._lgHeadBlock = sec.head || null;
      if (sec.head) {
        const lines = stripMd(sec.head.text || sec.head.name).split('\n').map((x) => x.trim()).filter(Boolean);
        box.appendChild(el('h4', null, lines[0] || sec.head.name));
        if (lines.length > 1) box.appendChild(el('div', 'lg-sectext', lines.slice(1).join(' ')));
      } else {
        box.appendChild(el('h4', null, sec.title));
      }
      const grid = el('div', 'lg-grid');
      box.appendChild(grid);
      charts.appendChild(box);
      return { box: box, grid: grid };
    }
    function finishSectionStats(grid) {
      try {
        const statsInGrid = [...grid.querySelectorAll(':scope > .lg-bstat')];
        if (statsInGrid.length % 2 === 1) statsInGrid[statsInGrid.length - 1].classList.add('lg-bstat-last');
      } catch (_) {}
    }
    /* 建卡片直到时间预算用完（budgetMs>0）或首屏视口下限（vpCheck）。返回 true 表示全部建完。 */
    function buildCards(job, budgetMs, vpCheck, vp0, maxCards) {
      const t0 = nowMs();
      const sections = job.sections;
      let builtThisCall = 0;
      while (!job.cancelled && job.si < sections.length) {
        const sec = sections[job.si];
        if (!job.cur) {
          const shell = appendSectionShell(sec);
          job.cur = { box: shell.box, grid: shell.grid, blocks: (sec && Array.isArray(sec.blocks)) ? sec.blocks : [], bi: 0, chunkStart: 0 };
        }
        const cur = job.cur;
        while (cur.bi < cur.blocks.length) {
          const b = cur.blocks[cur.bi];
          let card = null;
          pmChartBuilding = true;
          try {
            const __c0 = nowMs();
            card = boardCard(b);
            card._lgBlock = b;
            card.dataset.blockId = b.id;
            const __c1 = nowMs();
            armHoverResize(card, b);
            const __c2 = nowMs();
            job.tCard = (job.tCard || 0) + (__c1 - __c0);
            job.tResize = (job.tResize || 0) + (__c2 - __c1);
            cur.grid.appendChild(card);
            job.built = (job.built || 0) + 1;
            builtThisCall++;
          } catch (_) { card = null; }
          finally { pmChartBuilding = false; }
          cur.bi++;
          if (vpCheck && vp0) {
            /* 首屏同步阶段：先一口气建到首批上限（桌面 16 / 手机 12）或段末，再连续读一次 rect（只触发一次布局）；
               若其中有卡片已在视口下方就回滚并交回 rAF 分片。不再每 4 张强制一次布局。 */
            const totalNow = job.built || 0;
            const maxSync = job.maxSync || (job.maxSync = (vp0.width >= 900 ? 16 : 12));
            const atSectionEnd = cur.bi >= cur.blocks.length;
            if (totalNow >= maxSync || atSectionEnd) {
              let firstBelow = -1;
              try {
                const kids = cur.grid.children;
                for (let k = (cur.chunkStart || 0); k < cur.bi; k++) {
                  const elx = kids[k];
                  if (!elx) continue;
                  const r = elx.getBoundingClientRect();
                  if (r.height > 0 && r.top >= vp0.bottom - 2) { firstBelow = k; break; }
                }
              } catch (_) { firstBelow = -1; }
              if (firstBelow >= 0) {
                for (let k = cur.bi - 1; k >= firstBelow; k--) {
                  const elx = cur.grid.children[k];
                  if (elx && elx.remove) elx.remove();
                }
                job.built = Math.max(0, (job.built || 0) - (cur.bi - firstBelow));
                cur.bi = firstBelow;
                job.syncStopped = true;
                return false;
              }
              cur.chunkStart = cur.bi;
              if (totalNow >= maxSync) {
                /* 到首批上限：段已完整的收尾，其余交给 rAF 分片 */
                if (cur.bi >= cur.blocks.length) { finishSectionStats(cur.grid); job.cur = null; job.si++; }
                return false;
              }
            }
          } else {
            /* rAF 分片：每帧最多 maxCards 张 + 时间预算；样式/布局/绘制留给下一帧，避免一帧塞完 50 张 */
            if (maxCards && builtThisCall >= maxCards) return false;
            if (budgetMs > 0 && (nowMs() - t0) > budgetMs) return false;
          }
        }
        finishSectionStats(cur.grid);
        job.cur = null;
        job.si++;
        if (maxCards && builtThisCall >= maxCards) return job.si >= sections.length;
        if (budgetMs > 0 && (nowMs() - t0) > budgetMs && job.si < sections.length) return false;
      }
      return job.si >= sections.length;
    }
    function finalizePaint(job) {
      if (!job || job.cancelled || job.finished) return;
      job.finished = true;
      lastBuilt = job.built || 0;
      if (paintJob === job) paintJob = null;
      /* 全页卡片/区块已建完：次级区块与侧栏链接一次出现在最终位置（在首屏下方，不移动任何视口内元素） */
      try { wrap.classList.remove('lg-pre'); } catch (_) {}
      /* 首屏外后补的卡片也做语义标记并记下终值（不滚，只供后续变化比较） */
      try {
        markKeyDigitNodes();
        charts.querySelectorAll('.lg-bstat .bv[data-lg-key]').forEach((bv) => {
          const k = bv.getAttribute('data-lg-key') || '';
          if (k && !digitPrev.has(k) && pmIsNumText(pmNumTextOf(bv))) digitPrev.set(k, pmNumTextOf(bv));
        });
      } catch (_) {}
      try { applyBoardFilter(); } catch (_) {}
      try { charts.querySelectorAll('.lg-grid > .lg-b').forEach(rememberCardSize); writeSizeMem(); } catch (_) {}
      try { resetChartCanvasObservers(); } catch (_) {}
      try { pmScheduleSettleScan(); } catch (_) {}
      try { if (boardEditable) armBoardEditing(); } catch (_) {}
      try { scheduleFrame(measureFirstScreen); measureFirstScreenStable(); } catch (_) {}
    }
    function scheduleBuildPump(job) {
      if (!job || job.cancelled || job.si >= job.sections.length) return;
      const run = () => {
        if (job.raf) { try { cancelAnimationFrame(job.raf); } catch (_) {} job.raf = 0; }
        if (job.timer) { clearTimeout(job.timer); job.timer = 0; }
        if (paintJob !== job || job.cancelled) return;
        let done = false;
        /* 每帧最多 6 张卡 + 5ms 预算：把剩余 ~50 张摊到 ~9 帧（在 200ms 交接/淡出期间完成），避免一帧 60ms 长任务 */
        try { done = buildCards(job, 5, false, null, 6); } catch (_) { done = false; }
        if (done) {
          /* 收尾（移除 .lg-pre / 观察器 / 量尺）再隔一帧单独做，不压在最后一批建卡的样式/布局上 */
          try { requestAnimationFrame(() => { if (paintJob === job && !job.cancelled) { try { finalizePaint(job); } catch (_) {} } }); }
          catch (_) { try { finalizePaint(job); } catch (__) {} }
          return;
        }
        scheduleBuildPump(job);
      };
      try { job.raf = requestAnimationFrame(run); } catch (_) { job.raf = 0; }
      /* 后台标签 rAF 被限流时的兜底泵 */
      job.timer = setTimeout(() => { if (paintJob === job && !job.cancelled) run(); }, 140);
    }

    /* 把一份已经取回的看板模型画出来。
       V3：initial 只同步构建首屏可见卡片 + 4 个关键指标；首屏外卡片 rAF 时间片补齐；
       骨架→真实 = handoffNow(200) + reveal(.lg-main, 200/8)；refresh/local 不交接不 reveal；
       数字只滚语义命中的 4 项首屏可见指标；图表只画真正视口内的并同批并行。 */
    function paintBoard(body, opts) {
      if (!body || !Array.isArray(body.sections) || !boardList || !boardList.length) return;
      const __p0 = nowMs();
      let __pBar = 0, __pBuild = 0, __pReveal = 0;
      const o = opts || {};
      let mode = String(o.mode || 'local');
      if (mode === 'initial' && pmPaintedOnce) mode = 'local';
      const initial = mode === 'initial';
      cancelPaintJob();
      /* 收敛上一轮仍在跑的 reveal/handoff/数字，避免旧句柄叠在新内容上 */
      try { if (pmArriveHandle && typeof pmArriveHandle.cancel === 'function') pmArriveHandle.cancel(); } catch (_) {}
      pmArriveHandle = null;
      try { if (pmHandoffHandle && typeof pmHandoffHandle.cancel === 'function') pmHandoffHandle.cancel(); } catch (_) {}
      pmHandoffHandle = null;
      finishDigits();
      pmCurrentMode = mode;
      lastPaintSig = String(boardId || '') + '|' + JSON.stringify(body || null);
      /* 旧 DOM 的数字终值兜底进 prev（只认 data-lg-key 的 4 项） */
      try {
        charts.querySelectorAll('.lg-bstat[data-lg-key] .bv').forEach((bv) => {
          const k = bv.getAttribute('data-lg-key') || '';
          if (k && !digitPrev.has(k) && pmIsNumText(pmNumTextOf(bv))) digitPrev.set(k, pmNumTextOf(bv));
        });
      } catch (_) {}
      dropForeignSkeleton();
      noteBoardSeen(body);
      clearCardSelection();
      bindCardSelectionOutside();
      cancelSkeleton();
      for (const node of [...charts.children]) if (node !== boardStatus) node.remove();
      boardChrome();
      sideNav.innerHTML = '';
      pmPaintedOnce = true;
      const P = pmGet();
      const current = boardList.find((x) => x.id === boardId) || boardList[0] || { name: '' };
      const name = boardBar.querySelector('.lg-bcrumb strong');
      name.textContent = cleanBoardName(current.name) || '—';
      name.dataset.state = 'ready';
      name.removeAttribute('aria-busy');
      const tabs = boardBar.querySelector('.lg-btabs');
      tabs.replaceChildren();
      for (const b of boardList) {
        const t = el('button', 'lg-btab' + (b.id === boardId ? ' on' : ''), cleanBoardName(b.name));
        t.type = 'button';
        t.setAttribute('data-board-id', String(b.id || ''));
        t.onclick = () => { if (b.id === boardId) return; if (!setActiveBoard(b.id)) return; loadBoard({ force: true, intent: 'local' }); };
        tabs.appendChild(t);
      }
      const tools = boardBar.querySelector('.lg-btools');
      const filter = tools.firstElementChild;
      filter.disabled = false;
      filter.classList.toggle('on', !boardFilter.hidden);
      filter.type = 'button';
      filter.setAttribute('aria-expanded', String(!boardFilter.hidden));
      filter.onclick = () => {
        boardFilter.hidden = !boardFilter.hidden;
        filter.classList.toggle('on', !boardFilter.hidden);
        filter.setAttribute('aria-expanded', String(!boardFilter.hidden));
        if (!boardFilter.hidden && !boardFilter.childElementCount) renderBoardFilter();
      };
      const refresh = tools.children[1];
      if (!refresh.classList.contains('is-loading')) refresh.disabled = false;
      refresh.type = 'button';
      refresh.onclick = async () => {
        if (boardLoading || refresh.classList.contains('is-loading')) return;
        setToolsBusy(true);
        refresh.classList.add('is-loading');
        refresh.setAttribute('aria-busy', 'true');
        refresh.disabled = true;
        let ok = false;
        try { ok = await loadBoard({ force: true, refresh: true }); }
        finally {
          refresh.classList.remove('is-loading');
          refresh.removeAttribute('aria-busy');
          refresh.disabled = false;
        }
        if (ok) dashToast('已从本地账本重新取数');
      };
      tools.querySelectorAll('.lg-readonly-note').forEach((node) => node.remove());
      syncBoardEditTools();
      if (boardReadonlyForRole) {
        const note = el('span', 'lg-tool lg-readonly-note', '仅家庭初始管理员可编辑');
        note.title = '仅家庭初始管理员（FIA）可在电脑端编辑看板';
        note.style.cursor = 'default';
        tools.appendChild(note);
      }

      /* 左侧栏：三张看板 + 当前状态 */
      for (const b of boardList) {
        const btn = el('button', 'lg-side-item' + (b.id === boardId ? ' on' : ''));
        btn.type = 'button';
        btn.setAttribute('data-board-id', String(b.id || ''));
        btn.title = b.name;
        const ico = el('span', 'si-ico', /年度/.test(b.name) ? '年' : /本月/.test(b.name) ? '月' : '支');
        const text = el('span', 'si-t');
        text.appendChild(el('b', 'si-n', cleanBoardName(b.name)));
        text.appendChild(el('span', 'si-d', /年度/.test(b.name) ? '全年收支与专项' : /本月/.test(b.name) ? '本月发生与视图' : '预支、核销与补票'));
        const chev = el('span', 'si-chev', b.id === boardId ? '•' : '›');
        btn.appendChild(ico); btn.appendChild(text); btn.appendChild(chev);
        btn.onclick = () => {
          if (b.id === boardId) return;
          if (!setActiveBoard(b.id)) return;
          loadBoard({ force: true, intent: 'local' });
        };
        sideNav.appendChild(btn);
      }
      if (boardFilter.hidden) boardFilter.innerHTML = '';
      else if (!boardFilter.childElementCount) renderBoardFilter();

      boardBlocks = [];
      for (const sec of body.sections) {
        for (const b of (sec.blocks || [])) boardBlocks.push(b);
      }
      /* 看板壳回来了但一个区块都没有：走空态，不画一页空白 */
      if (!boardBlocks.length) {
        clearOverviewSkeleton();
        hideOverview('empty');
        cards.innerHTML = '';
        const emptyBox = emptyStateNode({
          desc: '这个看板里暂时没有区块，或者配置的区块一张都画不出来。先报一笔，记录进来后图表会自动出现。',
        });
        charts.appendChild(emptyBox);
        pmSoftFade(emptyBox);
        setLgState('empty');
        if (initial) {
          if (P && typeof P.reveal === 'function') { try { pmArriveHandle = P.reveal(charts || main || wrap, { duration: pmIsReduced() ? 120 : 200, distance: 0 }); } catch (_) { pmArriveHandle = null; } }
          try { wrap.setAttribute('data-lg-reveal', pmArriveHandle ? 'running' : 'skipped'); } catch (_) {}
          if (pmArriveHandle && pmArriveHandle.done && typeof pmArriveHandle.done.then === 'function') {
            const h = pmArriveHandle;
            pmArriveHandle.done.then(() => { if (pmArriveHandle === h) { pmArriveHandle = null; try { wrap.setAttribute('data-lg-reveal', 'done'); } catch (_) {} } }, () => {});
          }
        }
        return;
      }
      if (window.matchMedia && window.matchMedia('(max-width:640px)').matches) {
        charts.appendChild(el('div', 'lg-mobile-note', '手机端可直接看指标卡、图表和视图。点卡片看详情，点底部「视图」快速跳到保存的视图。'));
      }
      const __pBuild0 = nowMs();
      __pBar = Math.round((__pBuild0 - __p0) * 10) / 10;
      const job = { seq: ++paintSeq, cancelled: false, sections: body.sections, si: 0, cur: null, raf: 0, timer: 0, finished: false, syncStopped: false, built: 0 };
      paintJob = job;
      const vp0 = vpApi.bounds();
      let allDone = false;
      try { allDone = buildCards(job, 0, initial, vp0); } catch (_) { allDone = false; }
      __pBuild = Math.round((nowMs() - __pBuild0) * 10) / 10;
      lastSyncBuilt = job.built || 0;
      lastBuilt = job.built || 0;
      // 卡片落地即显示；仅动态值在自己的槽位内淡入。
      wrap.setAttribute('data-lg-reveal', 'done');
      setLgState('ready');
      __pReveal = Math.round((nowMs() - __p0) * 10) / 10 - __pBar - __pBuild;
      /* D1：真实首屏 DOM 已出现、交接（reveal/handoffNow）已在本任务起播 —— 4 个关键指标在同一任务内立即
         语义标记并启动 rollDigits（不再等下一帧），让「tap→关键数字开始滚动」紧跟真实内容出现；
         相对更重的首屏图表同批绘制/观察器/量尺仍留到下一帧。 */
      let __tMarkMs = 0, __tRollMs = 0, __rolledEarly = 0;
      try {
        let __a = nowMs();
        markKeyDigitNodes();
        __tMarkMs = Math.round((nowMs() - __a) * 10) / 10;
        __a = nowMs();
        __rolledEarly = pmRollKeyDigits(initial ? 'initial' : 'change');
        __tRollMs = Math.round((nowMs() - __a) * 10) / 10;
      } catch (_) {}
      try { resetChartCanvasObservers(); } catch (_) {}
      const __paintMeta = { initial: initial, mode: mode, barMs: __pBar, buildMs: __pBuild, revealMs: __pReveal, built: job.built || 0,
        cardMs: Math.round((job.tCard || 0) * 10) / 10, resizeMs: Math.round((job.tResize || 0) * 10) / 10,
        markMs: __tMarkMs, rollMs: __tRollMs, rolled: __rolledEarly, rolledAtMs: Math.round((nowMs() - __p0) * 10) / 10 };
      const postPaint = () => {
        const __t0 = nowMs();
        const __lag = Math.round((__t0 - __p0) * 10) / 10;
        const ms = (a, b) => Math.round((b - a) * 10) / 10;
        let a = nowMs();
        try { applyBoardFilter(); } catch (_) {}
        const tFilter = ms(a, nowMs());
        a = nowMs();
        try { if (boardEditable) armBoardEditing(); } catch (_) {}
        const tEdit = ms(a, nowMs());
        a = nowMs();
        try { pmScheduleSettleScan(); } catch (_) {}
        const tSettle = ms(a, nowMs());
        a = nowMs();
        try { scheduleFrame(measureFirstScreen); measureFirstScreenStable(); } catch (_) {}
        const tMeasure = ms(a, nowMs());
        lgPaintPerf = Object.assign({}, __paintMeta, {
          postLagMs: __lag, chartMs: 0, hasChartHandle: false,
          filterMs: tFilter, editMs: tEdit, settleMs: tSettle, measureMs: tMeasure, postTotalMs: ms(__t0, nowMs()),
        });
        try { window.__lgPaintPerf = lgPaintPerf; } catch (_) {}
        /* 首屏内可见图表同批绘制放在再下一帧单独执行（桌面 2 张约 19–21ms，避免与首绘/收尾同任务叠成 >50ms） */
        const drawVisible = () => {
          const __c0 = nowMs();
          let chartH = null;
          try { chartH = pmPaintVisibleBatch(pmChartModeNow()); } catch (_) {}
          if (lgPaintPerf) {
            lgPaintPerf.chartMs = Math.round((nowMs() - __c0) * 10) / 10;
            lgPaintPerf.chartLagMs = Math.round((__c0 - __p0) * 10) / 10;
            lgPaintPerf.hasChartHandle = !!chartH;
          }
        };
        try { requestAnimationFrame(drawVisible); } catch (_) { drawVisible(); }
      };
      if (initial) {
        try { requestAnimationFrame(postPaint); } catch (_) { postPaint(); }
      } else {
        try { applyBoardFilter(); } catch (_) {}
        try { pmScheduleSettleScan(); } catch (_) {}
        postPaint();
      }
      if (!allDone) scheduleBuildPump(job);
      else { try { finalizePaint(job); } catch (_) {} }
    }

    async function loadBoard(opts) {
      clearChartSelection(document);
      const o = opts || {};
      const force = !!o.force;
      const wantRefresh = !!o.refresh;
      const hadContent = boardHasContent();
      const y = state.year;
      if (!boardList || !boardList.length) {
        /* 列表都还没来（首轮失败/直接重试）：走完整 load() */
        await load({ cause: hadContent ? 'refresh' : 'retry', force: true });
        return boardHasContent();
      }
      if (!boardId) boardId = (boardList.find((x) => String(x.name).indexOf('年度') >= 0) || boardList[0]).id;
      ensureScopeForBoard(boardId);
      syncBoardNavDom();
      const seq = ++loadSeq;
      boardLoading = true;
      setToolsBusy(true);
      waitStart(hadContent ? 'refresh' : 'initial');
      if (!hadContent) scheduleSkeletonSoon();
      const kind = currentScopeKind();
      /* 总览与看板并行取数；先总览落地，再 paintBoard（即使用户快速连点，也由 overviewSeq/loadSeq 丢弃旧响应） */
      loadOverview({ reason: wantRefresh ? 'refresh' : 'board', force: !!wantRefresh });
      if (kind === 'year' && (cards.dataset.heroScope !== String(y) || !cards.childElementCount)) showHeroSlots('year', String(y));
      const annualP = (kind === 'year' || kind === 'month') ? ensureOverview(y, null, 'board', !!wantRefresh) : Promise.resolve(null);
      let res = null;
      try {
        try {
          annualP.then((ovAnnual) => {
            if (seq === loadSeq && ovAnnual) applyOverview(ovAnnual, { seq: seq, cause: wantRefresh ? 'refresh' : 'board', y: y });
          }, () => {});
        } catch (_) {}
        res = await api(dashboardUrl(boardId, y)).catch(() => null);
        if (seq !== loadSeq) return false;
        if (!res || res.status !== 200 || !res.body) {
          waitEnd();
          const msg = (res && res.body && res.body.error) || (res ? '看板读取失败' : '网络异常，看板读取失败');
          if (hadContent) { showBoardNote('这次刷新没成功：' + msg); setLgState('stale'); }
          else showBoardError(msg);
          return false;
        }
        boardNoteClear();
        waitEnd();
        boardCache = { id: boardId, year: y, body: res.body };
        const sig = String(boardId || '') + '|' + JSON.stringify(res.body || null);
        if (hadContent && sig === lastPaintSig) {
          /* 同签名：不重绘、不重播数字/图表（刷新未变完全静止；重复取数只更新了缓存时间） */
          setLgState('ready');
          boardPaintedAtMs = nowMs();
          publishBoardScopeDiag();
          return true;
        }
        paintBoard(res.body, { mode: !hadContent ? 'initial' : (wantRefresh ? 'refresh' : 'local') });
        boardPaintedAtMs = nowMs();
        publishBoardScopeDiag();
        return true;
      } finally {
        if (seq === loadSeq) { boardLoading = false; setToolsBusy(false); }
      }
    }

    /* ---------------- 区块编辑器：拖拽排序 + 改类型/尺寸/数据源/分组/指标/筛选 ---------------- */
    let boardBlocks = [];
    let meta = null;

    async function ensureMeta() {
      /* 与 probeBoardEditable 共用同一个 Promise 与缓存：整个实例只请求 1 次 meta */
      if (metaBody) return metaBody;
      await fetchMetaOnce();
      if (metaBody) return metaBody;
      return { types: ['statistics', 'column', 'line', 'ring', 'ranking', 'funnel', 'scatter', 'radar', 'wordCloud'], tables: [] };
    }

    function closeEditor(immediate) {
      const old = document.getElementById('lg-editor');
      if (!old) return;
      if (old._lgCleanup) old._lgCleanup();
      if (immediate) { old.remove(); return; }
      if (old.classList.contains('closing')) return;
      old.classList.add('closing');
      setTimeout(() => { if (old.parentElement) old.remove(); }, 180);
    }

    async function openBlockEditor(input, defaults) {
      const isNew = !input;
      const defPos = (defaults && defaults.pos) || { x: 0, y: 999, w: 3, h: 2 };
      const block = input || {
        name: (defaults && defaults.name) || '新指标卡',
        type: (defaults && defaults.type) || 'statistics',
        pos: Object.assign({ x: 0, y: 999, w: 3, h: 2 }, defPos),
        config: (defaults && defaults.config) || {},
      };
      const cfg = block.config || {};
      const pos = block.pos || { x: 0, y: 999, w: 3, h: 2 };
      /* 打开面板前的尺寸存档：点取消 / 关掉 / 按 Esc 都要原样还回去（含图表卡记住的像素高 ph） */
      const pos0 = JSON.parse(JSON.stringify(pos));
      closeEditor(true);
      const wrapEl = document.createElement('div');
      wrapEl.id = 'lg-editor';
      wrapEl.className = 'lg-drawer';
      wrapEl.dataset.blockId = isNew ? '' : String(block.id || '');
      wrapEl.setAttribute('role', 'dialog');
      wrapEl.setAttribute('aria-modal', 'true');
      wrapEl.setAttribute('aria-label', isNew ? '新建卡片' : '编辑卡片');
      wrapEl.append(el('div', 'lg-drawer-bg'), el('div', 'lg-drawer-card'));
      const barEl = document.querySelector('.lg-boardbar');
      const barBottom = barEl ? barEl.getBoundingClientRect().bottom : 80;
      wrapEl.style.setProperty('--lg-drawer-top', Math.min(108, Math.max(12, Math.round(barBottom + 8))) + 'px');
      document.body.appendChild(wrapEl);
      document.body.classList.add('lg-drawer-open');
      const initialBg = wrapEl.querySelector('.lg-drawer-bg');
      const restoreSize = () => {
        if (isNew || !block.id) return;
        const bid = String(block.id).replace(/["\\]/g, '');
        const card = document.querySelector('.lg-board .lg-b[data-block-id="' + bid + '"]');
        if (!card) return;
        const p = JSON.parse(JSON.stringify(pos0));
        block.pos = p;
        if (card._lgBlock) card._lgBlock.pos = JSON.parse(JSON.stringify(p));
        const cv = card.querySelector('.lg-canvas');
        if (cv && cv.__size) cv.__size = { w: 0, h: 0 };
        applyCardSize(card, p.w, p.h);
      };
      const closeNow = () => { restoreSize(); closeEditor(); };
      initialBg.onclick = closeNow;
      const escKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeNow(); } };
      document.addEventListener('keydown', escKey);
      wrapEl._lgCleanup = () => { document.removeEventListener('keydown', escKey); document.body.classList.remove('lg-drawer-open'); };

      const cardEl = wrapEl.querySelector('.lg-drawer-card');
      let m = metaBody || { types: [block.type], tables: [] };
      /* 全中文低代码配置项：不出现任何英文术语或技术缩写 */
      const TYPE_PICK = (m.types || []).map((t) => [t, TYPE_LABEL[t] || t]);
      const ROLLUP_PICK = [['SUM', '求和'], ['COUNT', '笔数'], ['AVG', '平均值'], ['MAX', '最大值'], ['MIN', '最小值']];
      const OP_PICK = [['is', '等于'], ['isNot', '不等于'], ['contains', '包含'], ['isGreater', '大于'], ['isLess', '小于'], ['isEmpty', '为空'], ['isNotEmpty', '不为空']];
      const W_PICK = [[3, '四分之一宽'], [4, '三分之一宽'], [6, '半屏宽'], [8, '三分之二宽'], [9, '四分之三宽'], [12, '整行宽']];
      const H_PICK = [[2, '紧凑'], [3, '标准'], [4, '适中'], [5, '偏高'], [6, '较高'], [8, '最高']];
      const THEME_PICK = [
        ['blue', '商务蓝', '#3370ff'],
        ['green', '清新绿', '#0f8a65'],
        ['orange', '暖阳橙', '#f08322'],
        ['purple', '优雅紫', '#6e5ce6'],
      ];
      const RANGE_PICK = [
        ['all', '全部时间'],
        ['year', '今年'],
        ['month', '本月'],
        ['last30', '最近 30 天'],
        ['custom', '自定义日期'],
      ];
      const pickOp = (list, cur, suffix) => {
        const v = String(cur);
        const all = list.slice();
        if (v && !all.some((x) => String(x[0]) === v)) all.push([cur, String(cur)]);
        return all.map(([val, label]) => `<option value="${escapeHtml(String(val))}" ${v === String(val) ? 'selected' : ''}>${escapeHtml(label + (suffix || ''))}</option>`).join('');
      };
      const rollupCur = ((cfg.series || [])[0] || {}).rollup || 'SUM';
      const themeCur = String(cfg.color_theme || 'blue');
      const drCur = (cfg.date_range && typeof cfg.date_range === 'object') ? cfg.date_range : { preset: 'all', start: '', end: '' };
      const showLabelsCur = cfg.show_labels !== false;
      const showLegendCur = cfg.show_legend !== false;
      const limitCur = Number(cfg.limit_size) || 0;
      const limitPresetCur = [0, 5, 10].includes(limitCur) ? String(limitCur) : 'custom';

      cardEl.innerHTML = `
        <div class="lg-drawer-head">
          <b>${isNew ? '新建看板卡片' : '编辑卡片配置'}</b>
          <button type="button" class="lg-drawer-x" aria-label="关闭">✕</button>
        </div>
        <div class="lg-ed-sub">像搭积木一样选好数据与样式，上方会实时预览效果。</div>
        <div class="lg-ed-preview" id="ed-preview" aria-label="效果实时预览"></div>
        <div class="lg-ed-sec">
          <div class="lg-ed-sc">外观与样式</div>
          <label>卡片标题<input id="ed-name" maxlength="40" placeholder="例如：全年家庭支出对比" value="${escapeHtml(block.name || '')}"></label>
          <label>副标题说明（选填）<input id="ed-subtitle" maxlength="60" placeholder="例如：只统计已通过的报销记录" value="${escapeHtml(cfg.subtitle || '')}"></label>
          <div class="lg-ed-grid">
            <label>图表样式<select id="ed-type">${pickOp(TYPE_PICK, block.type)}</select></label>
            <label>配色风格<select id="ed-theme">${THEME_PICK.map(([v, l]) => `<option value="${v}" ${themeCur === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          </div>
          <div class="lg-ed-toggles">
            <label class="lg-ed-chk"><input type="checkbox" id="ed-show-labels" ${showLabelsCur ? 'checked' : ''}><span>显示数值标签</span></label>
            <label class="lg-ed-chk"><input type="checkbox" id="ed-show-legend" ${showLegendCur ? 'checked' : ''}><span>显示图例说明</span></label>
          </div>
        </div>
        <div class="lg-ed-sec">
          <div class="lg-ed-sc">数据来源与范围</div>
          <label>数据来源（数据表）<select id="ed-table">${[''].concat((m.tables || []).map((t) => t.name)).map((n) => `<option value="${escapeHtml(n)}" ${cfg.table_name === n ? 'selected' : ''}>${escapeHtml(n || '请选择一张数据表')}</option>`).join('')}</select></label>
          <div class="lg-ed-grid">
            <label>时间范围<select id="ed-range">${pickOp(RANGE_PICK, drCur.preset || 'all')}</select></label>
            <label>怎么分组<select id="ed-group"></select></label>
          </div>
          <div class="lg-ed-grid lg-ed-custom-dates" id="ed-custom-dates" ${drCur.preset === 'custom' ? '' : 'hidden'}>
            <label>开始日期<input id="ed-date-start" type="date" value="${escapeHtml(drCur.start || '')}"></label>
            <label>结束日期<input id="ed-date-end" type="date" value="${escapeHtml(drCur.end || '')}"></label>
          </div>
          <div class="lg-ed-grid">
            <label>统计哪一列<select id="ed-metric"></select></label>
            <label>怎么计算<select id="ed-rollup">${pickOp(ROLLUP_PICK, rollupCur)}</select></label>
          </div>
          <div class="lg-ed-grid">
            <label>排序方式<select id="ed-sort">
              <option value="">按默认顺序</option>
              <option value="desc" ${cfg.sort && cfg.sort.order === 'desc' ? 'selected' : ''}>从高到低</option>
              <option value="asc" ${cfg.sort && cfg.sort.order === 'asc' ? 'selected' : ''}>从低到高</option>
            </select></label>
            <label>只看前几项<select id="ed-limit-preset">
              <option value="0" ${limitPresetCur === '0' ? 'selected' : ''}>显示全部</option>
              <option value="5" ${limitPresetCur === '5' ? 'selected' : ''}>只看前 5 项</option>
              <option value="10" ${limitPresetCur === '10' ? 'selected' : ''}>只看前 10 项</option>
              <option value="custom" ${limitPresetCur === 'custom' ? 'selected' : ''}>自定义条数</option>
            </select></label>
          </div>
          <label id="ed-limit-custom-wrap" ${limitPresetCur === 'custom' ? '' : 'hidden'}>自定义显示条数<input id="ed-limit" type="number" min="0" max="50" placeholder="填 0 表示显示全部" value="${limitCur}"></label>
        </div>
        <div class="lg-ed-sec">
          <div class="lg-ed-sc">筛选条件<button type="button" class="lg-ed-addcond" id="ed-add">＋ 添加筛选条件</button></div>
          <div class="lg-ed-logic" id="ed-logic-wrap" hidden>
            <span>满足条件方式：</span>
            <select id="ed-logic">
              <option value="and" ${((cfg.filter || {}).conjunction || 'and') === 'and' ? 'selected' : ''}>满足以下全部条件（且）</option>
              <option value="or" ${((cfg.filter || {}).conjunction || 'and') === 'or' ? 'selected' : ''}>满足以下任一条件（或）</option>
            </select>
          </div>
          <div class="lg-filters" id="ed-filters"></div>
          <div class="lg-ed-hint">不添加条件时，默认统计所选范围内的全部数据；日期字段会自动显示为「年月日」格式。</div>
          <div class="lg-ed-load-status" role="status"></div>
        </div>
        <div class="lg-ed-sec">
          <div class="lg-ed-sc">卡片大小</div>
          <div class="lg-ed-grid">
            <label>卡片宽度<select id="ed-w">${pickOp(W_PICK, Number(pos.w) || 3)}</select></label>
            <label>卡片高度<select id="ed-h">${pickOp(H_PICK, Number(pos.h) || 2)}</select></label>
          </div>
          <div class="lg-ed-hint">改完宽度或高度会在右侧看板实时联动；也可直接拖动卡片四角蓝点微调。</div>
        </div>
        <div class="lg-drawer-foot">
          ${isNew
            ? '<span class="lg-drawer-foot-gap"></span>'
            : '<div class="lg-drawer-foot-left"><button type="button" class="lg-drawer-dup" id="ed-dup">复制卡片</button><button type="button" class="lg-drawer-del" id="ed-del">删除卡片</button></div>'}
          <div class="lg-drawer-foot-btns">
            <button type="button" class="lg-btn" id="ed-cancel">取消</button>
            <button type="button" class="lg-btn primary" id="ed-save" disabled>${isNew ? '创建卡片' : '保存修改'}</button>
          </div>
        </div>`;

      const $e = (id) => wrapEl.querySelector('#' + id);
      const tableSel = $e('ed-table');
      const groupSel = $e('ed-group');
      const metricSel = $e('ed-metric');
      const filtersBox = $e('ed-filters');
      const logicWrap = $e('ed-logic-wrap');
      const logicSel = $e('ed-logic');
      const previewBox = $e('ed-preview');
      const rangeSel = $e('ed-range');
      const customDatesBox = $e('ed-custom-dates');
      const limitPresetSel = $e('ed-limit-preset');
      const limitCustomWrap = $e('ed-limit-custom-wrap');
      const rows = (((cfg.filter || {}).conditions) || []).slice(0, 5).map((r) => Object.assign({}, r));
      const saveBtn = $e('ed-save');
      const delBtn = $e('ed-del');
      const dupBtn = $e('ed-dup');
      if (delBtn) delBtn.onclick = () => { closeEditor(true); deleteBlock(block); };
      wrapEl.querySelector('.lg-drawer-x').onclick = closeNow;
      $e('ed-cancel').onclick = closeNow;

      const themeColorOf = (key) => {
        const hit = THEME_PICK.find((x) => x[0] === key);
        return hit ? hit[2] : '#3370ff';
      };

      /* 实时预览卡片：随名称、副标题、图表类型、配色风格、标签/图例开关即时刷新 */
      function renderLivePreview() {
        if (!previewBox) return;
        const t = $e('ed-type').value || 'column';
        const nm = ($e('ed-name').value || '').trim() || '未命名卡片';
        const sub = ($e('ed-subtitle').value || '').trim();
        const clr = themeColorOf($e('ed-theme').value);
        const showLbl = $e('ed-show-labels').checked;
        const showLeg = $e('ed-show-legend').checked;
        let graphic = '';
        if (t === 'statistics') {
          graphic = `<div class="pv-stat-val" style="color:${clr}">¥12,860.00</div><div class="pv-stat-meta">实时统计预览</div>`;
        } else if (t === 'line' || t === 'area') {
          graphic = `<svg viewBox="0 0 220 66" class="pv-svg"><polyline fill="none" stroke="${clr}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" points="14,50 62,32 110,40 158,18 206,24"/>`
            + `<circle cx="14" cy="50" r="3" fill="${clr}"/><circle cx="62" cy="32" r="3" fill="${clr}"/><circle cx="110" cy="40" r="3" fill="${clr}"/><circle cx="158" cy="18" r="3" fill="${clr}"/><circle cx="206" cy="24" r="3" fill="${clr}"/>`
            + (showLbl ? `<text x="158" y="12" text-anchor="middle" font-size="9" fill="#596771">4,820</text>` : '')
            + `</svg>`;
        } else if (t === 'ring' || t === 'pie') {
          const sw = t === 'ring' ? '12' : '24';
          const r = t === 'ring' ? '22' : '12';
          graphic = `<div class="pv-ring-row"><svg viewBox="0 0 64 64" class="pv-ring"><circle cx="32" cy="32" r="${r}" fill="none" stroke="#e9eef5" stroke-width="${sw}"/><circle cx="32" cy="32" r="${r}" fill="none" stroke="${clr}" stroke-width="${sw}" stroke-dasharray="86 60" transform="rotate(-90 32 32)"/></svg>`
            + (showLeg ? `<div class="pv-ring-leg"><span><i style="background:${clr}"></i>餐饮 62%</span><span><i style="background:#94b8ff"></i>日常 38%</span></div>` : '')
            + `</div>`;
        } else if (t === 'bar' || t === 'ranking') {
          graphic = `<div class="pv-bars">`
            + `<div class="pv-bar-r"><span>餐饮</span><b style="width:78%;background:${clr}"></b>${showLbl ? '<em>¥3,200</em>' : ''}</div>`
            + `<div class="pv-bar-r"><span>交通</span><b style="width:52%;background:${clr};opacity:.72"></b>${showLbl ? '<em>¥2,140</em>' : ''}</div>`
            + `<div class="pv-bar-r"><span>居家</span><b style="width:36%;background:${clr};opacity:.48"></b>${showLbl ? '<em>¥1,480</em>' : ''}</div>`
            + `</div>`;
        } else {
          graphic = `<svg viewBox="0 0 220 66" class="pv-svg">`
            + `<rect x="20" y="28" width="24" height="32" rx="4" fill="${clr}" opacity=".75"/>`
            + `<rect x="68" y="16" width="24" height="44" rx="4" fill="${clr}"/>`
            + `<rect x="116" y="34" width="24" height="26" rx="4" fill="${clr}" opacity=".62"/>`
            + `<rect x="164" y="22" width="24" height="38" rx="4" fill="${clr}" opacity=".88"/>`
            + (showLbl ? `<text x="80" y="12" text-anchor="middle" font-size="9" fill="#596771">3,840</text>` : '')
            + `</svg>`;
        }
        const legHtml = (showLeg && t !== 'statistics' && t !== 'ring' && t !== 'pie')
          ? `<div class="pv-leg"><span><i style="background:${clr}"></i>${escapeHtml(metricSel.value || '统计数值')}</span></div>` : '';
        previewBox.innerHTML = `<div class="pv-badge">实时预览 · ${escapeHtml(TYPE_LABEL[t] || t)}</div>`
          + `<div class="pv-card"><div class="pv-title">${escapeHtml(nm)}</div>`
          + (sub ? `<div class="pv-sub">${escapeHtml(sub)}</div>` : '')
          + graphic + legHtml + `</div>`;
      }

      rangeSel.addEventListener('change', () => {
        customDatesBox.hidden = rangeSel.value !== 'custom';
      });
      limitPresetSel.addEventListener('change', () => {
        const v = limitPresetSel.value;
        limitCustomWrap.hidden = v !== 'custom';
        if (v !== 'custom') $e('ed-limit').value = v;
      });
      ['ed-name', 'ed-subtitle', 'ed-type', 'ed-theme', 'ed-show-labels', 'ed-show-legend', 'ed-metric'].forEach((id) => {
        const node = $e(id);
        if (!node) return;
        node.addEventListener('input', renderLivePreview);
        node.addEventListener('change', renderLivePreview);
      });

      const fieldsControls = [$e('ed-type'), tableSel, groupSel, metricSel, $e('ed-add')];
      const statusNode = wrapEl.querySelector('.lg-ed-load-status');
      const showMetadata = async () => {
        fieldsControls.forEach((node) => { node.disabled = true; node.dataset.state = 'loading'; });
        saveBtn.disabled = true;
        statusNode.textContent = '正在读取可选数据表与字段…';
        try { m = await ensureMeta(); } catch (_) { m = null; }
        if (!wrapEl.isConnected || wrapEl.classList.contains('closing')) return false;
        fieldsControls.forEach((node) => { delete node.dataset.state; });
        if (!metaBody || !m) {
          const retry = el('button', 'lg-btn tiny', '重试读取');
          retry.type = 'button';
          statusNode.replaceChildren(document.createTextNode('数据表读取失败。'), retry);
          retry.onclick = async () => { if (!metaBody) metaPromise = null; if (await showMetadata()) dataReady(); };
          return false;
        }
        $e('ed-type').innerHTML = pickOp((m.types || []).map((t) => [t, TYPE_LABEL[t] || t]), block.type);
        tableSel.replaceChildren(new Option('请选择一张数据表', ''), ...(m.tables || []).map((t) => new Option(t.name, t.name, false, cfg.table_name === t.name)));
        fieldsControls.forEach((node) => { node.disabled = false; });
        saveBtn.disabled = false;
        statusNode.textContent = '';
        return true;
      };

      function fillFields() {
        const t = (m.tables || []).find((x) => x.name === tableSel.value);
        const fields = (t ? t.fields : []).map((f) => f.name);
        const curG = (cfg.group_by || [])[0] || {};
        const curS = (cfg.series || [])[0] || {};
        groupSel.innerHTML = '<option value="">（不分组）</option>' + fields.map((f) => `<option ${curG.field_name === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('');
        metricSel.innerHTML = fields.map((f) => `<option ${curS.field_name === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('');
        renderLivePreview();
      }
      tableSel.addEventListener('change', () => { fillFields(); renderConds(); });

      const currentDateRange = () => {
        const preset = rangeSel.value || 'all';
        if (preset === 'custom') return { preset: 'custom', start: $e('ed-date-start').value || '', end: $e('ed-date-end').value || '' };
        return preset === 'all' ? null : { preset };
      };
      const currentLimit = () => {
        if (limitPresetSel.value !== 'custom') return Number(limitPresetSel.value) || 0;
        return Math.max(0, Math.min(50, Number($e('ed-limit').value) || 0));
      };

      let cfg0;
      function dataReady() {
        fillFields();
        renderConds();
        renderLivePreview();
        cfg0 = {
          table: tableSel.value, group: groupSel.value, metric: metricSel.value,
          rollup: $e('ed-rollup').value, sort: $e('ed-sort').value,
          limit: String(currentLimit()), conds: JSON.stringify(rows),
          conjunction: logicSel ? logicSel.value : 'and',
          subtitle: $e('ed-subtitle').value.trim(),
          theme: $e('ed-theme').value,
          showLabels: $e('ed-show-labels').checked,
          showLegend: $e('ed-show-legend').checked,
          dateRange: JSON.stringify(currentDateRange()),
        };
      }
      const dataPatch = () => {
        const out = {};
        const table = tableSel.value, group = groupSel.value, metric = metricSel.value;
        const rollup = $e('ed-rollup').value, sort = $e('ed-sort').value;
        const limit = String(currentLimit());
        const subtitle = $e('ed-subtitle').value.trim();
        const theme = $e('ed-theme').value;
        const showLabels = $e('ed-show-labels').checked;
        const showLegend = $e('ed-show-legend').checked;
        const dr = currentDateRange();
        if (table !== cfg0.table) out.table_name = table || null;
        if (group !== cfg0.group) out.group_by = group ? [{ field_name: group, mode: 'enumerated' }] : [];
        if (metric !== cfg0.metric || rollup !== cfg0.rollup) out.series = metric ? [{ field_name: metric, rollup }] : [];
        if (limit !== cfg0.limit) out.limit_size = Number(limit) || null;
        if (sort !== cfg0.sort) out.sort = sort ? { type: 'value', order: sort, by: { field_name: metric, rollup, type: 'field' } } : null;
        const conj = logicSel ? logicSel.value : 'and';
        if (JSON.stringify(rows) !== cfg0.conds || conj !== cfg0.conjunction) out.filter = rows.length ? { conditions: rows, conjunction: conj } : null;
        if (subtitle !== cfg0.subtitle) out.subtitle = subtitle || null;
        if (theme !== cfg0.theme) out.color_theme = theme;
        if (showLabels !== cfg0.showLabels) out.show_labels = showLabels;
        if (showLegend !== cfg0.showLegend) out.show_legend = showLegend;
        if (JSON.stringify(dr) !== cfg0.dateRange) out.date_range = dr;
        return out;
      };

      const buildFullConfig = () => {
        const table = tableSel.value, group = groupSel.value, metric = metricSel.value;
        const rollup = $e('ed-rollup').value, sort = $e('ed-sort').value;
        const limit = currentLimit();
        const subtitle = $e('ed-subtitle').value.trim();
        const dr = currentDateRange();
        const conj = logicSel ? logicSel.value : 'and';
        return {
          table_name: table || undefined,
          group_by: group ? [{ field_name: group, mode: 'enumerated' }] : [],
          series: metric ? [{ field_name: metric, rollup }] : [],
          limit_size: limit || undefined,
          sort: sort ? { type: 'value', order: sort, by: { field_name: metric, rollup, type: 'field' } } : undefined,
          filter: rows.length ? { conditions: rows, conjunction: conj } : undefined,
          subtitle: subtitle || undefined,
          color_theme: $e('ed-theme').value || 'blue',
          show_labels: $e('ed-show-labels').checked,
          show_legend: $e('ed-show-legend').checked,
          date_range: dr || undefined,
        };
      };

      const DATE_TOKENS = [
        ['exact', '指定日期'],
        ['CurrentDay', '今天'],
        ['LastDay', '昨天'],
        ['CurrentWeek', '本周'],
        ['CurrentMonth', '本月'],
        ['LastMonth', '上月'],
        ['CurrentYear', '今年'],
        ['LastYear', '去年'],
      ];
      const DATE_TOKEN_SET = new Set(DATE_TOKENS.slice(1).map((x) => x[0]));
      const isDateField = (name) => /时间|日期|年月/.test(String(name || ''));
      const msToYmd = (ms) => {
        const n = Number(ms);
        if (!Number.isFinite(n) || n <= 0) return '';
        const t = n < 1e11 ? n * 1000 : n;
        const d = new Date(t + 8 * 3600 * 1000);
        if (Number.isNaN(d.getTime())) return '';
        return d.toISOString().slice(0, 10);
      };
      const ymdToZh = (ymdStr) => {
        const m = String(ymdStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!m) return '';
        return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`;
      };
      const unpackCondValue = (val, dateField) => {
        const raw = Array.isArray(val)
          ? (val[0] === 'ExactDate' ? val[1] : (val[1] != null ? val[1] : val[0]))
          : val;
        if (raw == null || raw === '') return { mode: dateField ? 'exact' : 'text', ymd: '', text: '' };
        if (DATE_TOKEN_SET.has(String(raw))) return { mode: String(raw), ymd: '', text: String(raw) };
        if (dateField || (Array.isArray(val) && val[0] === 'ExactDate')) {
          if (typeof raw === 'number' || /^\d{10,13}$/.test(String(raw).trim())) {
            const ymd = msToYmd(Number(raw));
            return { mode: 'exact', ymd, text: ymd };
          }
          const s = String(raw).trim();
          const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
          if (m) return { mode: 'exact', ymd: m[1], text: m[1] };
          const parsed = Date.parse(s);
          if (Number.isFinite(parsed)) {
            const ymd = msToYmd(parsed);
            return { mode: 'exact', ymd, text: ymd };
          }
        }
        return { mode: 'text', ymd: '', text: String(raw) };
      };
      const FIELD_SUGGESTIONS = {
        '申请状态': ['已通过', '审批中', '已驳回', '已撤回'],
        '状态': ['已通过', '审批中', '已驳回', '已确认'],
        '单据类型': ['报销', '预支', '上交', '退费', '采购'],
        '资金来源': ['公费资金池', '个人垫付', '备用金', '预支归还'],
      };

      function renderConds() {
        filtersBox.innerHTML = '';
        if (logicWrap) logicWrap.hidden = rows.length < 2;
        rows.forEach((c, i) => {
          const row = document.createElement('div');
          row.className = 'lg-cond';
          const table = (m.tables || []).find((x) => x.name === tableSel.value);
          const fields = (table ? table.fields : []).map((f) => f.name);
          const curField = c.field_name || fields[0] || '';
          const dateLike = isDateField(curField) || (Array.isArray(c.value) && c.value[0] === 'ExactDate');
          const curOp = c.operator || 'is';
          const noVal = curOp === 'isEmpty' || curOp === 'isNotEmpty';
          const opList = dateLike
            ? [['is', '在当天'], ['isGreater', '晚于'], ['isLess', '早于'], ['isNot', '不等于'], ['isEmpty', '为空'], ['isNotEmpty', '不为空']]
            : OP_PICK;
          const unpacked = unpackCondValue(c.value, dateLike);
          const dlId = `ed-dl-${i}`;
          const sug = FIELD_SUGGESTIONS[curField] || [];

          let valHtml = '';
          if (noVal) {
            valHtml = `<div class="lg-cond-valwrap"><div class="lg-cond-empty">无需填写值</div></div>`;
          } else if (dateLike) {
            const isExact = !DATE_TOKEN_SET.has(unpacked.mode);
            const zhLabel = isExact && unpacked.ymd ? ymdToZh(unpacked.ymd) : '';
            valHtml = `<div class="lg-cond-valwrap">
              <div class="lg-cond-daterow">
                <select data-k="dmode">${DATE_TOKENS.map(([v, l]) => `<option value="${v}" ${(isExact ? v === 'exact' : v === unpacked.mode) ? 'selected' : ''}>${l}</option>`).join('')}</select>
                <input data-k="dval" type="date" value="${escapeHtml(unpacked.ymd)}" ${isExact ? '' : 'hidden'}>
              </div>
              <div class="lg-cond-datehint" ${zhLabel ? '' : 'hidden'}>${escapeHtml(zhLabel)}</div>
            </div>`;
          } else {
            valHtml = `<div class="lg-cond-valwrap">
              <input data-k="value" ${sug.length ? `list="${dlId}"` : ''} placeholder="填写筛选值" value="${escapeHtml(unpacked.text)}">
              ${sug.length ? `<datalist id="${dlId}">${sug.map((s) => `<option value="${escapeHtml(s)}">`).join('')}</datalist>` : ''}
            </div>`;
          }

          row.innerHTML = `
            <select data-k="field">${fields.map((f) => `<option ${curField === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}</select>
            <select data-k="op">${pickOp(opList, curOp)}</select>
            ${valHtml}
            <button type="button" class="lg-btn tiny" data-del="${i}">移除</button>`;

          const syncRow = () => {
            const f = row.querySelector('[data-k="field"]').value;
            const op = row.querySelector('[data-k="op"]').value;
            if (op === 'isEmpty' || op === 'isNotEmpty') {
              rows[i] = { field_name: f, operator: op, value: [] };
              return;
            }
            const dmode = row.querySelector('[data-k="dmode"]');
            const dval = row.querySelector('[data-k="dval"]');
            if (dmode) {
              if (dmode.value !== 'exact') {
                rows[i] = { field_name: f, operator: op, value: [dmode.value] };
              } else {
                const ymdStr = dval ? dval.value : '';
                const ms = ymdStr ? Date.parse(ymdStr + 'T00:00:00+08:00') : NaN;
                rows[i] = {
                  field_name: f,
                  operator: op,
                  value: Number.isFinite(ms) ? ['ExactDate', ms] : [''],
                };
              }
              return;
            }
            const valInp = row.querySelector('[data-k="value"]');
            const v = valInp ? valInp.value : '';
            rows[i] = { field_name: f, operator: op, value: /^-?\d+(\.\d+)?$/.test(v) ? [Number(v)] : [v] };
          };

          row.querySelector('[data-k="field"]').addEventListener('change', () => {
            const f = row.querySelector('[data-k="field"]').value;
            const op = row.querySelector('[data-k="op"]').value;
            rows[i] = { field_name: f, operator: op, value: isDateField(f) ? ['CurrentMonth'] : [''] };
            renderConds();
          });
          row.querySelector('[data-k="op"]').addEventListener('change', () => {
            syncRow();
            renderConds();
          });
          const dmodeEl = row.querySelector('[data-k="dmode"]');
          const dvalEl = row.querySelector('[data-k="dval"]');
          if (dmodeEl) {
            dmodeEl.addEventListener('change', () => {
              syncRow();
              renderConds();
            });
          }
          if (dvalEl) {
            dvalEl.addEventListener('input', () => {
              const hint = row.querySelector('.lg-cond-datehint');
              const zh = ymdToZh(dvalEl.value);
              if (hint) { hint.textContent = zh; hint.hidden = !zh; }
              syncRow();
            });
            dvalEl.addEventListener('change', syncRow);
          }
          const valEl = row.querySelector('[data-k="value"]');
          if (valEl) {
            valEl.addEventListener('input', syncRow);
            valEl.addEventListener('change', syncRow);
          }
          row.querySelector('[data-del]').onclick = () => { rows.splice(i, 1); renderConds(); };
          filtersBox.appendChild(row);
        });
      }
      renderConds();
      renderLivePreview();
      if (await showMetadata()) dataReady();
      if (!wrapEl.isConnected || wrapEl.classList.contains('closing')) return;
      $e('ed-add').onclick = () => {
        const table = (m.tables || []).find((t) => t.name === tableSel.value);
        rows.push({ field_name: (table && table.fields[0] || {}).name || '', operator: 'is', value: [''] });
        renderConds();
      };

      if (dupBtn) {
        dupBtn.onclick = async () => {
          const type = $e('ed-type').value;
          const baseName = ($e('ed-name').value.trim() || '未命名').slice(0, 36);
          const name = baseName + '（副本）';
          const w = Math.max(2, Math.min(12, Number($e('ed-w').value) || 3));
          const h = Math.max(1, Math.min(8, Number($e('ed-h').value) || 2));
          const fullConfig = Object.assign({}, cfg, buildFullConfig());
          dupBtn.disabled = true;
          const ok = await editBoard({ op: 'add', dashboardId: boardId, name, type, x: 0, y: 999, w, h, data_config: fullConfig, table: tableSel.value }, { reload: false, silent: true });
          dupBtn.disabled = false;
          if (!ok) return;
          closeEditor();
          await loadBoard({ force: true, intent: 'local' });
          dashToast('已复制一张新卡片');
        };
      }

      /* 抽屉 ↔ 卡片双向：改「宽度」「高度」即时反映到卡片；落笔仍走保存按钮 */
      const editorCard = () => {
        if (isNew || !block.id) return null;
        const bid = String(block.id).replace(/["\\]/g, '');
        return document.querySelector('.lg-board .lg-b[data-block-id="' + bid + '"]');
      };
      const px0 = (() => { const c = editorCard(); return c ? Math.round(c.getBoundingClientRect().height) : 0; })();
      const applyEditorSize = () => {
        const wv = Number($e('ed-w').value);
        const hv = Number($e('ed-h').value);
        const card = editorCard();
        if (!card || !card.classList.contains('lg-resizable')) return;
        const W = Number.isFinite(wv) && wv ? wv : clampW((block.pos || {}).w);
        const H = Number.isFinite(hv) && hv ? hv : clampH((block.pos || {}).h);
        if (card._lgBlock && card.classList.contains('lg-bchart') && !card.classList.contains('lg-bstat')) {
          const ph0 = Number(pos0.ph) || 0;
          const h0 = Number(pos0.h) || 0;
          const basePx = ph0 > 0 ? ph0 : px0;
          const p = Object.assign({}, card._lgBlock.pos || {});
          if (H === h0 && basePx > 0) { if (ph0 > 0) p.ph = ph0; else delete p.ph; }
          else if (basePx > 0 && h0 > 0) p.ph = Math.round(basePx * H / h0);
          else p.ph = Math.round(clampH(H) * rowUnitOf(card));
          card._lgBlock.pos = p;
        }
        applyCardSize(card, W, H, { reflow: true });
      };
      $e('ed-w').addEventListener('input', applyEditorSize);
      $e('ed-w').addEventListener('change', applyEditorSize);
      $e('ed-h').addEventListener('input', applyEditorSize);
      $e('ed-h').addEventListener('change', applyEditorSize);

      wrapEl.querySelector('.lg-drawer-x').onclick = closeNow;
      wrapEl.querySelector('.lg-drawer-bg').onclick = closeNow;
      const cancelBtn = $e('ed-cancel');
      if (cancelBtn) cancelBtn.onclick = closeNow;
      cardEl.addEventListener('click', (e) => e.stopPropagation());

      saveBtn.onclick = async () => {
        const type = $e('ed-type').value;
        const name = $e('ed-name').value.trim() || '未命名';
        const w = Math.max(2, Math.min(12, Number($e('ed-w').value) || 3));
        const h = Math.max(1, Math.min(8, Number($e('ed-h').value) || 2));
        const table = tableSel.value;
        const fullConfig = buildFullConfig();
        const changedCfg = isNew ? null : dataPatch();
        const liveCard = editorCard();
        const livePh = liveCard && liveCard._lgBlock ? Number((liveCard._lgBlock.pos || {}).ph) || 0 : 0;
        const position = { x: pos.x, y: pos.y, w, h };
        position.ph = livePh > 0 ? livePh : 0;
        const patchBody = { op: 'patch', id: block.id, name, type, position };
        if (changedCfg && Object.keys(changedCfg).length) patchBody.data_config = changedCfg;
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        const opts = { reload: false, silent: true };
        const ok = isNew
          ? await editBoard({ op: 'add', dashboardId: boardId, name, type, x: 0, y: 999, w, h, data_config: fullConfig, table }, opts)
          : await editBoard(patchBody, opts);
        if (!ok) {
          saveBtn.disabled = false;
          saveBtn.textContent = isNew ? '创建卡片' : '保存修改';
          return;
        }
        closeEditor();
        await loadBoard({ force: true, intent: 'local' });
        dashToast(isNew ? '卡片已创建' : '卡片设置已保存');
      };
    }

    /* 看板编辑密码验证框（支持家庭初始管理员登录密码或管理员密码） */
    function askBoardPassword(title, sub) {
      return new Promise((resolve) => {
        const ov = el('div', 'lg-modal wf-pwd');
        ov.style.zIndex = '140';
        const sh = el('div', 'lg-sheet narrow');
        ov.appendChild(sh);
        sh.appendChild(el('h4', null, title));
        sh.appendChild(el('div', 'sub', sub || '请输入你的登录密码确认保存'));
        const inp = el('input');
        inp.type = 'password'; inp.autocomplete = 'current-password'; inp.placeholder = '输入登录密码';
        sh.appendChild(inp);
        const tip = el('div', 'tip', '');
        sh.appendChild(tip);
        const foot = el('div', 'foot');
        const cancel = el('button', null, '取消'); cancel.type = 'button';
        const ok = el('button', 'primary', '确定'); ok.type = 'button';
        foot.appendChild(cancel); foot.appendChild(ok);
        sh.appendChild(foot);
        let done = false;
        const close = (v) => { if (done) return; done = true; ov.remove(); resolve(v); };
        cancel.onclick = () => close(null);
        ok.onclick = () => {
          const v = String(inp.value || '');
          if (!v) { tip.textContent = '请输入密码'; inp.focus(); return; }
          close(v);
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok.click(); } });
        ov.addEventListener('click', (e) => { if (e.target === ov) close(null); });
        wrap.appendChild(ov);
        setTimeout(() => inp.focus(), 40);
      });
    }

    /* R3-4：看板结构属敏感设置，服务端每次写入都要验一次超级管理员密码。
       页面只在内存里记住最近一次验成功的口令 5 分钟（不写 localStorage/sessionStorage，
       刷新/关页即失效），免得拖一次卡片就弹一次密码框；服务端仍是每次写都现验。 */
    let boardPwd = '';
    let boardPwdAt = 0;
    const BOARD_PWD_TTL = 5 * 60 * 1000;
    function boardPwdFresh() { return !!boardPwd && Date.now() - boardPwdAt < BOARD_PWD_TTL; }

    async function editBoard(payload, opts) {
      const o = opts || {};
      const what = { add: '添加卡片', remove: '从看板移除', restore: '恢复卡片', layout: '保存看板布局', patch: '保存卡片设置', rename: '重命名卡片', move: '移动卡片' }[(payload && payload.op) || ''] || '修改看板';
      /* 识别为家庭初始管理员（FIA）时直接免密保存，不弹密码确认框 */
      if (boardNoPassword) {
        const res = await api('/api/ledger/dashboard/edit', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({}, payload)),
        }).catch((e) => ({ status: 0, body: { error: e.message } }));
        if (res && res.status === 200) {
          if (o.reload !== false) await loadBoard({ force: true, intent: 'local' });
          if (o.success) dashToast(o.success);
          return true;
        }
        if (!res || res.status !== 401) {
          dashToast((res && res.body && res.body.error) || '保存失败');
          return false;
        }
      }
      let pwd = boardPwdFresh() ? boardPwd : '';
      let askedNow = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!pwd) {
          pwd = await askBoardPassword(what, '看板布局与卡片设置需验证身份，请输入你的登录密码');
          if (pwd == null) {
            dashToast('已取消密码验证，修改未保存');
            return false;
          }
          askedNow = true;
        }
        const res = await api('/api/ledger/dashboard/edit', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({}, payload, { password: pwd })),
        }).catch((e) => ({ status: 0, body: { error: e.message } }));
        if (res && res.status === 200) {
          boardPwd = pwd; boardPwdAt = Date.now();
          if (o.reload !== false) await loadBoard({ force: true, intent: 'local' });
          if (o.success) dashToast(o.success);
          return true;
        }
        const msg = (res && res.body && res.body.error) || '保存失败';
        /* 上一次记住的口令失效/输错：清掉缓存再问一次；若这次就是刚输入的，直接把错误提示出来。 */
        if (res && res.status === 401) {
          boardPwd = ''; boardPwdAt = 0;
          if (!askedNow) { pwd = ''; continue; }
        }
        dashToast(msg);
        return false;
      }
      dashToast('保存失败');
      return false;
    }

    /* ---------------- 图表基础件（看板复用） ---------------- */
    const SVGNS = 'http://www.w3.org/2000/svg';
    /* 图表用蓝/青/黄/橙做区分，品牌绿只留给导航和选中态 */
    const PALETTE = ['#3370ff', '#33c3b5', '#ffc60a', '#ff8800', '#7b67ee', '#14c0ff', '#f54a45', '#9aa4b2'];
    function svg(tag, attrs) {
      const e = document.createElementNS(SVGNS, tag);
      for (const k of Object.keys(attrs || {})) e.setAttribute(k, attrs[k]);
      return e;
    }
    /* 网格线单独贴齐像素，避免 1px 线落在半个像素上发虚；折线、圆弧仍用平滑几何精度。 */
    function chartGridline(root, x1, yy, x2, stroke) {
      const y = Math.round(Number(yy)) + 0.5;
      root.appendChild(svg('line', {
        x1: Math.round(x1), y1: y, x2: Math.round(x2), y2: y,
        stroke: stroke || '#eef1ef', 'stroke-width': 1, 'shape-rendering': 'crispEdges',
      }));
    }
    const fmtK = (v) => (Math.abs(v) >= 10000 ? (v / 10000).toFixed(1) + '万' : String(Math.round(v)));
    const niceNum = (v) => Number(v || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
    const shortNum = (v) => (Math.abs(Number(v) || 0) >= 10000 ? (Number(v) / 10000).toFixed(1) + '万' : niceNum(v));
    /* 轴上标签最多 7 个；末尾如果离上一个太近就省略，避免「2026-2026-12」叠在一起 */
    const tickVisible = (i, n, max) => {
      const step = Math.max(1, Math.ceil(n / (max || 7)));
      if (i % step === 0) return true;
      if (i !== n - 1) return false;
      const prev = Math.floor((n - 1) / step) * step;
      return n - 1 - prev >= step;
    };

    /* 月度趋势：收入 / 支出两条折线 + 结余淡填充 */
    function trendChart(months, handlers, opts) {
      const W = Math.max(200, Math.round((opts && opts.width) || 320));
      const H = Math.max(100, Math.round((opts && opts.height) || 140));
      const P = { l: 20, r: 20, t: 20, b: 24 };
      const list = months.length ? months : [{ month: '—', 收入: 0, 支出: 0, 结余: 0 }];
      const max = Math.max(1, ...list.map((d) => Math.max(d.收入, d.支出, d.结余)));
      const min = Math.min(0, ...list.map((d) => Math.min(d.收入, d.支出, d.结余)));
      const n = list.length;
      const X = (i) => P.l + (n <= 1 ? (W - P.l - P.r) / 2 : ((W - P.l - P.r) * i) / (n - 1));
      const Y = (v) => P.t + (H - P.t - P.b) * (max - (Number(v) || 0)) / (max - min);
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': opts && opts.daily ? '本月收支趋势，按日' : '月度收支趋势' });
      const hits = [];
      if (months.length && handlers && handlers.onPick) bindChartPlotInput(root);
      root.__clear = () => {
        hits.forEach((mark) => { mark.classList.remove('lg-trend-picked'); mark.setAttribute('aria-pressed', 'false'); });
        hlClear(root);
        root.querySelectorAll('[data-lg-dot]').forEach((n) => {
          n.classList.remove('lg-hl-on', 'lg-hl-dim');
          n.removeAttribute('aria-selected');
          if (n.dataset && n.dataset.r0) n.setAttribute('r', n.dataset.r0);
        });
        root.querySelectorAll('[data-ov-line]').forEach((n) => n.classList.remove('lg-hl-dim-line'));
      };

      for (let g = 0; g <= 3; g++) {
        const yy = P.t + ((H - P.t - P.b) * g) / 3;
        chartGridline(root, P.l, yy, W - P.r, '#eef2f0');
      }
      const path = (key) => list.map((d, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(d[key]).toFixed(1)}`).join(' ');
      const area = `${path('结余')} L${X(n - 1).toFixed(1)},${Y(0).toFixed(1)} L${X(0).toFixed(1)},${Y(0).toFixed(1)} Z`;
      root.appendChild(svg('path', { d: area, fill: 'rgba(47,160,106,.12)', 'data-ov-line': '1' }));
      root.appendChild(svg('path', { d: path('收入'), fill: 'none', stroke: PALETTE[1], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'data-ov-line': '1' }));
      root.appendChild(svg('path', { d: path('支出'), fill: 'none', stroke: PALETTE[3], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'data-ov-line': '1' }));
      list.forEach((d, i) => {
        // 命中区：整列可点，手机上好按
        const left = i ? (X(i - 1) + X(i)) / 2 : 0;
        const right = i + 1 < n ? (X(i + 1) + X(i)) / 2 : W;
        const key = String(d.date || d.month || '');
        const hit = svg('g', {class:'lg-trend-hit', role:'button', tabindex:0, 'data-lg-day': key, 'aria-label':key + '，收入 ' + money(d.收入) + '，支出 ' + money(d.支出) + '，结余 ' + money(d.结余) + '，' + (Number(d.笔数) || 0) + ' 笔', 'aria-pressed':'false'});
        hit.appendChild(svg('rect', {x:left,y:0,width:right-left,height:H-P.b,fill:'transparent',class:'lg-trend-target'}));
        const expense = svg('circle', { cx: X(i), cy: Y(d.支出), r: 3, fill: PALETTE[3], class:'lg-trend-dot', 'data-lg-series':'支出', 'data-lg-dot': i });
        expense.dataset.r0 = '3';
        const income = svg('circle', { cx: X(i), cy: Y(d.收入), r: 3, fill: PALETTE[1], class:'lg-trend-dot', 'data-lg-series':'收入', 'data-lg-dot': i });
        income.dataset.r0 = '3';
        hit.appendChild(expense); hit.appendChild(income); hits.push(hit);
        const pick = (e) => {
          e.stopPropagation();
          if (!handlers || !handlers.onPick) return;
          root.__clear(); hit.classList.add('lg-trend-picked'); hit.setAttribute('aria-pressed','true');
          /* 锚点优先级：所点系列圆点 > 当天标记（整列命中区） */
          const hitTarget = e && e.target;
          const anchor = hitTarget === income ? income : (hitTarget === expense ? expense : hit);
          /* 对齐年度总账趋势图：高亮当前点（光环 + 放大）+ 一条落到 x 轴的细绿虚线 + 其余点/线变淡 */
          const g = hlLayer(root);
          g.textContent = '';
          const cx0 = X(i);
          const cyInc = Y(d.收入);
          const cyExp = Y(d.支出);
          const topY = hitTarget === income ? cyInc : (hitTarget === expense ? cyExp : Math.min(cyInc, cyExp));
          g.appendChild(svg('line', { x1: cx0.toFixed(1), y1: topY.toFixed(1), x2: cx0.toFixed(1), y2: (H - P.b + 2).toFixed(1), class: 'lg-hl-guide' }));
          if (hitTarget === income) {
            g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cyInc.toFixed(1), r: 10, class: 'lg-hl-halo' }));
          } else if (hitTarget === expense) {
            g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cyExp.toFixed(1), r: 10, class: 'lg-hl-halo' }));
          } else {
            g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cyInc.toFixed(1), r: 10, class: 'lg-hl-halo' }));
            if (Math.abs(cyExp - cyInc) > 4) g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cyExp.toFixed(1), r: 10, class: 'lg-hl-halo' }));
          }
          root.querySelectorAll('[data-lg-dot]').forEach((n) => {
            const sameIdx = String(n.getAttribute('data-lg-dot')) === String(i);
            const on = sameIdx && (hitTarget === income ? n === income : (hitTarget === expense ? n === expense : true));
            n.classList.toggle('lg-hl-on', on);
            if (on) { n.setAttribute('r', '5'); n.setAttribute('aria-selected', 'true'); }
            else n.classList.add('lg-hl-dim');
          });
          root.querySelectorAll('[data-ov-line]').forEach((n) => n.classList.add('lg-hl-dim-line'));
          handlers.onPick(d, anchor);
        };
        hit.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'keyboard') e.preventDefault(); });
        hit.addEventListener('click', pick);
        hit.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
        hit.addEventListener('mouseenter', () => handlers && handlers.onHover && handlers.onHover(d));
        root.appendChild(hit);
        /* 月度（12 点）沿用隔月标注；按日（28–31 点）不能每 2 点都写字（手机 320/390 宽会重叠成黑条），
           抽稀成约 5–6 个刻度（首、尾必标）。数据点/命中区仍保留全部 n 个，不受影响。 */
        const labelStep = n > 12 ? Math.max(2, Math.ceil((n - 1) / 5)) : 2;
        if (tickVisible(i, n, n > 12 ? 6 : 7)) {
          const dayAxis = !!(opts && opts.daily);
          /* 按日刻度只写两位“日”（01、07…），并让首尾刻度贴边对齐，避免 12-01 这种长标签在 320/390 宽两侧被裁掉。 */
          const t = svg('text', { x: X(i), y: H - 5, 'text-anchor': 'middle', 'font-size': 16, fill: '#596771' });
          t.textContent = dayAxis ? (String(d.date || d.month || '').slice(-2) || '—') : (String(d.month).slice(5) || '—');
          root.appendChild(t);
        }
      });
      const top = svg('text', { x: P.l, y: 14, 'font-size': 16, fill: '#596771' });
      top.textContent = fmtK(max);
      root.appendChild(top);
      return root;
    }

    /* 支出构成：环形图 */
    function pieItems(items, max) {
      const all = (items || [])
        .map((x) => ({ name: String(x.name == null ? '未分类' : x.name), 金额: Number(x.金额) || 0 }))
        .filter((x) => x.金额 > 0);
      if (all.length <= max) return all;
      const head = all.slice(0, max - 1);
      const rest = all.slice(max - 1);
      head.push({ name: '其他', 金额: rest.reduce((n, x) => n + x.金额, 0) });
      return head;
    }

    function donutChart(items, onPick, opts) {
      opts = opts || {};
      const hole = opts.hole !== false;
      const centerLabel = opts.label || '合计';
      /* 尺寸跟着卡片走：宽高怎么拖，环就怎么长，不再写死 360×238。
         下限压到很小，卡片被拖扁时也不撑出边框（宁可环画小）。 */
      const W = Math.max(80, Math.round(opts.width || 360));
      const H = Math.max(48, Math.round(opts.height || 238));
      const cx = W / 2;
      const cy = H / 2;
      /* 半径既要随卡片长，又不能把外圈指向性箭头标签挤出画布 */
      const labelMode = H >= 110 && W >= 230;
      const sidePad = W >= 360 ? 104 : 78;
      const R = labelMode
        ? Math.max(18, Math.min(Math.min(W, H) * 0.34, W / 2 - sidePad, H / 2 - 22))
        : Math.max(10, Math.min(W / 2 - 12, H / 2 - 12) / (hole ? 1.18 : 1));
      const SW = hole ? Math.max(6, Math.min(R * 0.36, R * 0.5)) : 0;
      const C = 2 * Math.PI * R;
      const list = pieItems(items, 4);
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': hole ? '环形占比图' : '饼图' });
      const total = list.reduce((n, x) => n + x.金额, 0);
      if (!total) {
        const t = svg('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', 'font-size': 14, fill: '#596771' });
        t.textContent = '暂无数据';
        root.appendChild(t);
        return root;
      }
      if (hole) {
        root.appendChild(svg('circle', { cx, cy, r: R, fill: 'none', stroke: '#f2f3f5', 'stroke-width': SW }));
      } else {
        root.appendChild(svg('circle', { cx, cy, r: R, fill: '#f7f8fa' }));
      }

      const arcPath = (a0, a1) => {
        const x0 = cx + R * Math.cos(a0); const y0 = cy + R * Math.sin(a0);
        const x1 = cx + R * Math.cos(a1); const y1 = cy + R * Math.sin(a1);
        const large = a1 - a0 > Math.PI ? 1 : 0;
        return `M${cx},${cy} L${x0.toFixed(2)},${y0.toFixed(2)} A${R},${R} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)} Z`;
      };
      const marks = [];
      const labels = [];
      const pendingLabels = [];
      let selectedKey = '';
      const piePose = (mark, target, base) => {
        const neutral = !target.dx && !target.dy && Math.abs(target.s - 1) < 0.001;
        if (neutral) {
          if (base) mark.setAttribute('transform', base);
          else mark.removeAttribute('transform');
          return;
        }
        mark.setAttribute('transform', `translate(${target.dx.toFixed(2)} ${target.dy.toFixed(2)}) translate(${cx} ${cy}) scale(${target.s.toFixed(3)}) translate(${-cx} ${-cy}) ${base || ''}`);
      };
      const animatePiePose = (mark, target, base) => {
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const from = mark.__pose || { dx: 0, dy: 0, s: 1 };
        if (reduce) { mark.__pose = target; piePose(mark, target, base); return; }
        if (mark.__poseRaf) cancelAnimationFrame(mark.__poseRaf);
        if (Math.abs(from.dx - target.dx) < 0.01 && Math.abs(from.dy - target.dy) < 0.01 && Math.abs(from.s - target.s) < 0.001) {
          mark.__pose = target; piePose(mark, target, base); return;
        }
        const started = performance.now();
        const duration = 220;
        const frame = (now) => {
          const p = Math.min(1, (now - started) / duration);
          const e = 1 - Math.pow(1 - p, 3);
          const pose = {
            dx: from.dx + (target.dx - from.dx) * e,
            dy: from.dy + (target.dy - from.dy) * e,
            s: from.s + (target.s - from.s) * e,
          };
          mark.__pose = pose;
          piePose(mark, pose, base);
          if (p < 1) mark.__poseRaf = requestAnimationFrame(frame);
          else { mark.__poseRaf = 0; mark.__pose = target; piePose(mark, target, base); }
        };
        mark.__poseRaf = requestAnimationFrame(frame);
      };
      /* 联动选中：选中的扇区沿中轴外移并放大，其他扇区变淡；再点一次收回。
         这里用 rAF 补间 SVG transform，确保 220ms 的“推出去”在手机上也看得见。 */
      const applySelection = (key) => {
        const onKey = key && marks.some((m) => m.item.name === key) ? key : '';
        selectedKey = onKey;
        marks.forEach(({ mark, item, mid, base }) => {
          mark.classList.remove('lg-pie-picked', 'lg-pie-muted');
          if (!onKey) {
            animatePiePose(mark, { dx: 0, dy: 0, s: 1 }, base);
          } else if (item.name === onKey) {
            mark.classList.add('lg-pie-picked');
            /* 方案 A：外移 7 → 10px、放大 1.03 → 1.05，一眼能看出"推出来的是哪一块" */
            animatePiePose(mark, { dx: Math.cos(mid) * 10, dy: Math.sin(mid) * 10, s: 1.05 }, base);
          } else {
            mark.classList.add('lg-pie-muted');
            animatePiePose(mark, { dx: 0, dy: 0, s: 1 }, base);
          }
        });
        labels.forEach(({ item, name, sub, line }) => {
          /* 卡片很矮或很窄时不画外圈标签（上方 5028 行会推入 name/sub/line 全为 null 的占位），
             这里必须跳过；否则窄屏（如安卓 390px，图表宽约 334px < 340）一点就抛
             "Cannot read properties of null (reading 'classList')"，连带把弹数值小卡片的流程一起打断。 */
          if (!name || !sub || !line) return;
          const on = !!onKey && item.name === onKey;
          const muted = !!onKey && !on;
          name.classList.toggle('lg-pie-label-muted', muted);
          sub.classList.toggle('lg-pie-label-muted', muted);
          line.classList.toggle('lg-pie-label-muted', muted);
          name.classList.toggle('lg-pie-label-picked', on);
          sub.classList.toggle('lg-pie-label-picked-sub', on);
        });
        /* 记下"选中了哪一块"，重画后由 replayChartHighlight → root.__lgPaint 重放 */
        try {
          const cnv = hlCanvasOf(root);
          if (cnv) cnv.__lgSel = onKey ? { kind: 'pie', key: onKey } : null;
        } catch (_) {}
      };
      const selectItem = (item, anchor) => {
        if (selectedKey === item.name) { applySelection(''); cancelPendingPoint(); closePointPop(); return; }
        applySelection(item.name);
        /* 把被点节点一并交给回调（扇区传环形块、图例传按钮），键盘 Enter 也锚在同一处 */
        if (onPick) onPick(item, anchor || null);
        else if (opts.ctx && opts.ctx.block) {
          /* 点扇区就弹"数值 + 数据来源"小卡片；想看大图用卡片上的「打开大图」 */
          openChartPoint(opts.ctx.block, item.name, [{ name: '金额', value: item.金额 }], opts.ctx, anchor);
        } else dashToast(`${item.name} · ${money(item.金额)}`);
      };

      let angle = -Math.PI / 2;
      let offset = 0;
      list.forEach((item, i) => {
        const frac = item.金额 / total;
        const a0 = angle;
        const a1 = angle + frac * Math.PI * 2;
        const mid = (a0 + a1) / 2;
        const pct = Math.round(frac * 1000) / 10;
        const color = PALETTE[i % PALETTE.length];
        let mark;
        let base = '';
        if (hole) {
          const len = frac * C;
          base = `rotate(-90 ${cx} ${cy})`;
          mark = svg('circle', {
            cx, cy, r: R, fill: 'none',
            stroke: color, 'stroke-width': SW,
            'stroke-dasharray': `${Math.max(0, len - 1.5)} ${C - Math.max(0, len - 1.5)}`,
            'stroke-dashoffset': -offset,
            transform: base,
            'aria-label': `${item.name} ${pct}%`,
            'data-key': item.name,
          });
        } else if (frac >= 0.9995) {
          mark = svg('circle', { cx, cy, r: R, fill: color, 'data-key': item.name });
        } else {
          mark = svg('path', { d: arcPath(a0, a1), fill: color, 'data-key': item.name });
        }
        /* 原生 title 去掉：点扇区弹的就是同一份数值，两套提示会一起冒浏览器黑框 */
        mark.setAttribute('aria-label', `${item.name} ${money(item.金额)}（${pct}%）`);
        mark.setAttribute('tabindex', '0');
        mark.setAttribute('role', 'button');
        mark.style.setProperty('cursor', 'pointer'); mark.style.setProperty('transition', 'opacity .18s,filter .2s');
        mark.addEventListener('mouseenter', () => { if (selectedKey !== item.name) mark.setAttribute('opacity', '0.82'); });
        mark.addEventListener('mouseleave', () => mark.removeAttribute('opacity'));
        mark.addEventListener('click', (e) => {
          e.stopPropagation();
          selectItem(item, mark);
        });
        mark.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectItem(item, mark); }
        });
        root.appendChild(mark);
        mark.__pose = { dx: 0, dy: 0, s: 1 };
        marks.push({ mark, item, mid, base });

        /* 外置标签：折线引线 + 指向性箭头 + 名称 + 金额与占比 */
        if (!labelMode) {
          labels.push({ item, name: null, sub: null, line: null });
          offset += frac * C;
          angle = a1;
          return;
        }
        const cos = Math.cos(mid); const sin = Math.sin(mid);
        const baseR = hole ? R + SW / 2 : R;
        const px = cx + cos * baseR; const py = cy + sin * baseR;
        const elbowR = baseR + Math.min(16, Math.max(10, R * 0.22));
        const ex = cx + cos * elbowR; const ey = cy + sin * elbowR;
        const isRight = cos >= 0;
        pendingLabels.push({ item, color, pct, px, py, ex, ey, isRight });
        offset += frac * C;
        angle = a1;
      });

      if (labelMode && pendingLabels.length) {
        const nameFs = W >= 360 ? 12.5 : 11.5;
        const subFs = W >= 360 ? 11.5 : 10.5;
        const minGap = 28;
        const clampY = (y) => Math.max(16, Math.min(H - 16, y));
        const layoutSide = (sideItems) => {
          sideItems.sort((a, b) => a.ey - b.ey);
          let prevY = -Infinity;
          sideItems.forEach((it) => {
            let y = clampY(it.ey);
            if (y < prevY + minGap) y = prevY + minGap;
            it.ly = y;
            prevY = y;
          });
          if (sideItems.length && sideItems[sideItems.length - 1].ly > H - 16) {
            let nextY = H - 16;
            for (let k = sideItems.length - 1; k >= 0; k--) {
              sideItems[k].ly = Math.min(sideItems[k].ly, nextY);
              nextY = sideItems[k].ly - minGap;
            }
          }
        };
        const rightSide = pendingLabels.filter((x) => x.isRight);
        const leftSide = pendingLabels.filter((x) => !x.isRight);
        layoutSide(rightSide);
        layoutSide(leftSide);

        pendingLabels.forEach((pl) => {
          const { item, color, pct, px, py, ex, isRight, ly } = pl;
          if (ly < 12 || ly > H - 12) {
            labels.push({ item, name: null, sub: null, line: null });
            return;
          }
          const maxLabelW = W >= 360 ? 94 : 68;
          const caption = fitChartLabel(item.name, maxLabelW);
          const valueText = `${shortNum(item.金额)} · ${pct}%`;
          const endX = isRight
            ? Math.min(W - maxLabelW - 8, Math.max(ex + 12, cx + R + 22))
            : Math.max(maxLabelW + 8, Math.min(ex - 12, cx - R - 22));
          const dir = isRight ? 1 : -1;
          const ax = endX - dir * 5;
          const tx = endX + dir * 3;
          const anchor = isRight ? 'start' : 'end';

          const leaderG = svg('g', { class: 'lg-pie-label-line' });
          leaderG.appendChild(svg('polyline', {
            points: `${px.toFixed(1)},${py.toFixed(1)} ${ex.toFixed(1)},${ly.toFixed(1)} ${ax.toFixed(1)},${ly.toFixed(1)}`,
            fill: 'none', stroke: color, 'stroke-width': 1.25, 'stroke-opacity': 0.85,
          }));
          leaderG.appendChild(svg('polygon', {
            points: `${endX.toFixed(1)},${ly.toFixed(1)} ${(endX - dir * 5.5).toFixed(1)},${(ly - 3).toFixed(1)} ${(endX - dir * 5.5).toFixed(1)},${(ly + 3).toFixed(1)}`,
            fill: color, opacity: 0.9,
          }));
          root.appendChild(leaderG);

          const name = svg('text', {
            x: tx, y: ly - 2, 'text-anchor': anchor, 'font-size': nameFs,
            fill: '#1f2329', 'font-weight': 600, class: 'lg-pie-label-name',
          });
          name.textContent = caption;
          root.appendChild(name);

          const sub = svg('text', {
            x: tx, y: ly + 12, 'text-anchor': anchor, 'font-size': subFs,
            fill: '#596771', class: 'lg-dlabel-sub lg-pie-label-sub',
          });
          sub.textContent = valueText;
          root.appendChild(sub);
          labels.push({ item, name, sub, line: leaderG });
        });
      }

      if (hole && R >= 36 && Math.max(svgTextWidth(centerLabel, 14), svgTextWidth(fmtK(total), 14)) <= (R - SW / 2) * 1.6) {
        const t1 = svg('text', { x: cx, y: cy - 4, 'text-anchor': 'middle', 'font-size': 14, fill: '#596771' });
        t1.textContent = centerLabel;
        const t2 = svg('text', { x: cx, y: cy + 13, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 600, fill: '#1f2329' });
        t2.textContent = fmtK(total);
        root.appendChild(t1); root.appendChild(t2);
      }
      root.__pick = (name, node) => {
        const hit = marks.find((m) => m.item.name === name);
        /* 从图例按钮点进来时锚在那枚按钮上（真实点击对象），没有就退回扇区本身 */
        if (hit) selectItem(hit.item, node || hit.mark);
      };
      root.__clear = () => applySelection('');
      root.__lgPaint = (sel) => { if (sel && sel.kind === 'pie') applySelection(sel.key); };
      return root;
    }

    function legendOf(items, opts) {
      opts = opts || {};
      const list = pieItems(items, opts.max || 7);
      const total = list.reduce((n, x) => n + x.金额, 0) || 1;
      const box = el('div', 'lg-legend');
      list.forEach((item, i) => {
        const s = el('button', 'lg-lg');
        s.type = 'button';
        s.dataset.key = item.name;
        s.setAttribute('aria-pressed', 'true');
        const dot = el('i');
        dot.style.background = PALETTE[i % PALETTE.length];
        s.appendChild(dot);
        const name = el('span', 'lg-ln', item.name);
        const pct = el('span', 'lg-lp', Math.round((item.金额 / total) * 100) + '%');
        s.appendChild(name); s.appendChild(pct);
        s.title = `${item.name} · ${money(item.金额)} · ${Math.round((item.金额 / total) * 100)}%`;
        if (opts.onPick) {
          s.removeAttribute('aria-pressed');
          s.setAttribute('aria-label', s.title);
          s.removeAttribute('title');
          s.onclick = (e) => { e.stopPropagation(); opts.onPick(item, s); };
        } else if (opts.onToggle) {
          s.onclick = (e) => {
            e.stopPropagation();
            const off = s.classList.toggle('off');
            s.setAttribute('aria-pressed', String(!off));
            opts.onToggle(item.name, off);
          };
        }
        box.appendChild(s);
      });
      return box;
    }

    function donutBlock(items, onPick, opts) {
      opts = opts || {};
      const list = pieItems(items, 4);
      const wrap = el('div', 'lg-donutwrap');
      const box = el('div', 'lg-donut');
      const W = Math.max(80, Math.round(opts.width || 360));
      const height = opts.height || 238;
      const columns = Math.max(1, Math.min(list.length || 1, Math.floor(W / 105)));
      const legendH = list.length ? Math.ceil(list.length / columns) * 33 + 6 : 0;
      const plotH = Math.max(0, Math.round(height - legendH));
      const H = Math.max(48, plotH);
      box.style.height = (plotH >= 48 ? plotH : 0) + 'px';
      if (plotH < 48) box.style.display = 'none';
      else box.style.flexShrink = '0';
      const total = list.reduce((n, x) => n + x.金额, 0) || 1;
      const pick = onPick || ((item, node) => {
        /* 点扇区/图例 → 弹"数值 + 数据来源"小卡片；想放大看就用卡片上的「打开大图」 */
        if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, item.name, [{ name: '金额', value: item.金额 }], opts.ctx, node || null);
        else dashToast(`${item.name} · ${money(item.金额)} · ${Math.round((item.金额 / total) * 100)}%`);
      });
      const chart = donutChart(list, pick, Object.assign({}, opts, { width: W, height: H }));
      box.appendChild(chart);
      wrap.appendChild(box);
      const lg = el('div', 'lg-donut-legend');
      lg.style.gridTemplateColumns = 'repeat(' + columns + ',minmax(0,1fr))';
      list.forEach((item, i) => {
        const b = el('button', 'lg-dleg');
        b.type = 'button';
        const dot = el('i'); dot.style.background = PALETTE[i % PALETTE.length];
        b.appendChild(dot);
        b.appendChild(el('em', null, item.name));
        b.appendChild(el('span', null, Math.round((item.金额 / total) * 100) + '%'));
        /* 原生 title 去掉：点图例走同一张浮卡，锚点就用这枚按钮，读屏文本移到 aria-label */
        b.setAttribute('aria-label', `${item.name}，${money(item.金额)}，占 ${Math.round((item.金额 / total) * 100)}%`);
        b.onclick = (e) => {
          e.stopPropagation();
          if (chart.__pick) chart.__pick(item.name, b);
          else pick(item, b);
        };
        lg.appendChild(b);
      });
      wrap.appendChild(lg);
      return wrap;
    }

    function seriesLegend(ser, opts) {
      opts = opts || {};
      const box = el('div', 'lg-slegend');
      (ser || []).forEach((s, i) => {
        const row = el('button', 'lg-lg');
        row.type = 'button';
        const dot = el('i');
        dot.style.background = PALETTE[i % PALETTE.length];
        row.appendChild(dot);
        row.appendChild(document.createTextNode(s.name || `系列${i + 1}`));
        const sum = (s.data || []).reduce((n, v) => n + (Number(v) || 0), 0);
        const name = s.name || `系列${i + 1}`;
        row.setAttribute('aria-label', `${name} · 合计 ${money(sum)}`);
        row.onclick = (e) => {
          e.stopPropagation();
          const cell = row.closest('.lg-bchart, .lg-full');
          if (cell) clearChartSelectionDom(cell);
          openChartPoint(null, name, [{ name: '合计', value: sum }], { source: { main: '当前图表 › 系列合计' } }, row);
        };
        box.appendChild(row);
      });
      return box;
    }

    function horizontalBars(items, opts) {
      opts = opts || {};
      const box = el('div', 'lg-hbars');
      const all = (items || []).filter((x) => Number.isFinite(Number(x.金额)));
      if (!all.length) { box.appendChild(el('div', 'lg-empty-chart', '暂无数据')); return box; }
      const max = Math.max(1, ...all.map((x) => Math.abs(Number(x.金额) || 0)));
      const total = all.reduce((n, x) => n + Math.max(0, Number(x.金额 || 0)), 0) || 1;
      all.forEach((item, idx) => {
        const v = Number(item.金额) || 0;
        const row = el('div', 'lg-hbar-row');
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-label', `${item.name}，${money(v)}`);
        row.appendChild(el('span', 'lg-hbar-name', String(item.name)));
        const track = el('div', 'lg-hbar-track');
        const fill = el('i');
        fill.style.width = Math.max(2, Math.round((Math.abs(v) / max) * 100)) + '%';
        fill.style.background = opts.colorByCategory ? PALETTE[idx % PALETTE.length] : '#3370ff';
        track.appendChild(fill);
        row.appendChild(track);
        row.appendChild(el('span', 'lg-hbar-val', shortNum(v)));
        const speak = () => {
          Array.from(box.children).forEach((x) => x.classList.remove('on'));
          row.classList.add('on');
          /* 方案 A：记下"选的是第几行"，同屏其它行降饱和；重画后 replayChartHighlight 按序号重放 */
          try {
            const cnv = box.closest('.lg-canvas');
            if (cnv) { cnv.__lgSel = { kind: 'row', i: idx }; replayChartHighlight(cnv); }
          } catch (_) {}
          if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, item.name, [{ name: '金额', value: v }], opts.ctx, row);
          else dashToast(`${item.name} · ${money(v)} · 占 ${Math.round((Math.max(0, v) / total) * 100)}%`);
        };
        row.onclick = (e) => { e.stopPropagation(); speak(); };
        row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); speak(); } };
        /* 原生 title 去掉：整行已是 role=button + aria-label，黑框提示由浮卡取代 */
        box.appendChild(row);
      });
      return box;
    }

    function rankingList(items, opts) {
      opts = opts || {};
      const box = el('div', 'lg-rank');
      const all = (items || [])
        .filter((x) => Number.isFinite(Number(x.金额)))
        .sort((a, b) => Number(b.金额) - Number(a.金额));
      const list = all.slice(0, 8);
      if (!list.length) { box.appendChild(el('div', 'lg-empty-chart', '暂无数据')); return box; }
      const max = Math.max(1, ...list.map((x) => Math.abs(Number(x.金额) || 0)));
      const total = all.reduce((n, x) => n + Math.max(0, Number(x.金额 || 0)), 0) || 1;
      list.forEach((item, idx) => {
        const v = Number(item.金额) || 0;
        const row = el('div', 'lg-rank-row');
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-label', `第 ${idx + 1} 名，${item.name}，${money(v)}`);
        const medal = el('span', 'lg-rank-medal');
        medal.textContent = idx < 3 ? ['🥇', '🥈', '🥉'][idx] : String(idx + 1);
        row.appendChild(medal);
        const av = el('span', 'lg-rank-avatar', String(item.name || '?').slice(0, 1));
        av.style.background = idx < 3 ? '#fff4d6' : '#eaf1ff';
        av.style.color = idx < 3 ? '#9a6500' : '#3370ff';
        row.appendChild(av);
        row.appendChild(el('span', 'lg-rank-name', String(item.name)));
        const track = el('div', 'lg-rank-track');
        const fill = el('i');
        fill.style.width = Math.max(4, Math.round((Math.abs(v) / max) * 100)) + '%';
        fill.style.background = idx === 0 ? '#3370ff' : idx === 1 ? '#33c3b5' : idx === 2 ? '#ffc60a' : '#a9b6ff';
        track.appendChild(fill);
        row.appendChild(track);
        row.appendChild(el('span', 'lg-rank-val', shortNum(v)));
        const speak = () => {
          Array.from(box.children).forEach((x) => x.classList.remove('on'));
          row.classList.add('on');
          /* 方案 A：记下"选的是第几行"，同屏其它行降饱和；重画后 replayChartHighlight 按序号重放 */
          try {
            const cnv = box.closest('.lg-canvas');
            if (cnv) { cnv.__lgSel = { kind: 'row', i: idx }; replayChartHighlight(cnv); }
          } catch (_) {}
          if (opts.ctx && opts.ctx.block) openChartPoint(opts.ctx.block, item.name, [{ name: '金额', value: v }], opts.ctx, row);
          else if (opts.source) openChartPoint(null, item.name, [{ name: '金额', value: v }], { source: { main: opts.source, detail: '第 ' + (idx + 1) + ' 名' } }, row);
          else dashToast(`第 ${idx + 1} 名 · ${item.name} · ${money(v)} · 占 ${Math.round((Math.max(0, v) / total) * 100)}%`);
        };
        row.onclick = (e) => { e.stopPropagation(); speak(); };
        row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); speak(); } };
        /* 原生 title 去掉：整行已是 role=button + aria-label，黑框提示由浮卡取代 */
        box.appendChild(row);
      });
      return box;
    }

    function barList(items, source) {
      return rankingList(items, { source });
    }

    function overviewDonutCard(types, scopeText) {
      const [donut, legend] = overviewDonutNodes(types, scopeText);
      const card = chartCard('支出构成', scopeText + ' · 按单据类型占比', donut);
      card.appendChild(legend);
      return card;
    }
    function overviewDonutNodes(types, scopeText) {
      const list = pieItems(types, 4);
      const total = list.reduce((sum, item) => sum + item.金额, 0);
      const pick = (item, anchor) => {
        if (!total) return;
        const pct = Math.round(item.金额 / total * 100);
        openChartPoint(null, item.name, [{ name: '支出', value: item.金额 }], {
          source: { main: '账本支出 › 按单据类型汇总', detail: scopeText + ' · 占 ' + pct + '%' },
        }, anchor);
      };
      const donut = el('div', 'lg-donut');
      const chart = donutChart(types, pick);
      donut.appendChild(chart);
      const legend = legendOf(types, { max: 4, onPick: (item, button) => chart.__pick(item.name, button) });
      return [donut, legend];
    }

    function chartCard(title, sub, node, wide) {
      const card = el('div', 'lg-chart' + (wide ? ' lg-chart-wide' : ''));
      card.appendChild(el('h4', null, title));
      if (sub) card.appendChild(el('div', 'sub', sub));
      card.appendChild(node);
      return card;
    }

    /* 本月总账卡：选了月份时替换年度卡 */
    function wireHeroCard(c) {
      c.tabIndex = 0;
      c.setAttribute('role', 'button');
      c.setAttribute('aria-label', '查看下方看板明细');
      c.title = '账本全口径流水；下方指标卡按年度总账口径，点击可查看来源';
      const jump = () => {
        const board = charts;
        if (board) scrollIntoViewIn(board, true);
        dashToast('顶部是全口径流水；下方指标卡按年度总账口径，可点开来源');
      };
      c.onclick = jump;
      c.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(); } };
    }

    function renderMonthCards(mc) {
      fillHeroSlots('month', mc.items, (it) => it.total ? 'total' : it.type);
    }

    /* 资金池余额：按月累计折线（无下方绿色面积块，支持悬停提示、点击弹浮卡与下钻该月明细） */
    function poolChart(pool, handlers) {
      const W = 320; const H = 132; const P = { l: 8, r: 10, t: 18, b: 22 };
      const vals = pool.length ? pool : [{ month: '—', 余额: 0 }];
      const nums = vals.map((v) => Number(v['余额']) || 0);
      const max = Math.max(1, ...nums);
      const min = Math.min(0, ...nums);
      const span = (max - min) || 1;
      const n = vals.length;
      const X = (i) => P.l + (n <= 1 ? (W - P.l - P.r) / 2 : ((W - P.l - P.r) * i) / (n - 1));
      const Y = (v) => P.t + (H - P.t - P.b) * (1 - ((Number(v) || 0) - min) / span);
      const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '资金池余额趋势' });
      const hits = [];
      if (pool.length && handlers && handlers.onPick) bindChartPlotInput(root);
      root.__clear = () => {
        hits.forEach((mark) => {
          mark.classList.remove('lg-trend-picked');
          mark.setAttribute('aria-pressed', 'false');
        });
        hlClear(root);
        root.querySelectorAll('[data-lg-dot]').forEach((n) => {
          n.classList.remove('lg-hl-on', 'lg-hl-dim');
          n.removeAttribute('aria-selected');
          if (n.dataset && n.dataset.r0) n.setAttribute('r', n.dataset.r0);
        });
        root.querySelectorAll('[data-ov-line]').forEach((n) => n.classList.remove('lg-hl-dim-line'));
      };
      for (let g = 0; g <= 2; g++) {
        const yy = P.t + ((H - P.t - P.b) * g) / 2;
        chartGridline(root, P.l, yy, W - P.r, '#eef2f0');
      }
      const d = vals.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v['余额']).toFixed(1)}`).join(' ');
      root.appendChild(svg('path', {
        d, fill: 'none', stroke: PALETTE[0], 'stroke-width': 2.2,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'data-ov-line': '1',
      }));
      vals.forEach((v, i) => {
        const bal = Number(v['余额']) || 0;
        const prev = i > 0 ? vals[i - 1] : null;
        const prevBal = prev ? (Number(prev['余额']) || 0) : null;
        const delta = prevBal == null ? null : (bal - prevBal);
        const key = String(v.month || '—');
        const left = i ? (X(i - 1) + X(i)) / 2 : 0;
        const right = i + 1 < n ? (X(i + 1) + X(i)) / 2 : W;
        const hit = svg('g', {
          class: 'lg-trend-hit', role: 'button', tabindex: 0,
          'data-lg-day': key, 'aria-pressed': 'false',
          'aria-label': key + '，资金池余额 ' + money(bal) + (delta == null ? '' : ('，较上月 ' + (delta >= 0 ? '+' : '') + money(delta))),
        });
        hit.appendChild(svg('rect', { x: left, y: 0, width: Math.max(12, right - left), height: H - P.b, fill: 'transparent', class: 'lg-trend-target' }));
        const dot = svg('circle', { cx: X(i), cy: Y(bal), r: 3.4, fill: PALETTE[0], stroke: '#fff', 'stroke-width': 1.2, class: 'lg-trend-dot', 'data-lg-series': '资金池余额', 'data-lg-dot': i });
        dot.dataset.r0 = '3.4';
        hit.appendChild(dot);
        hits.push(hit);
        const pick = (e) => {
          e.stopPropagation();
          if (!handlers || !handlers.onPick) return;
          root.__clear();
          hit.classList.add('lg-trend-picked');
          hit.setAttribute('aria-pressed', 'true');
          /* 对齐年度总账趋势图：高亮当前点（光环 + 放大）+ 落到 x 轴的细绿虚线 + 其余点/线变淡 */
          const g = hlLayer(root);
          g.textContent = '';
          const cx0 = X(i); const cy0 = Y(bal);
          g.appendChild(svg('circle', { cx: cx0.toFixed(1), cy: cy0.toFixed(1), r: 10, class: 'lg-hl-halo' }));
          g.appendChild(svg('line', { x1: cx0.toFixed(1), y1: cy0.toFixed(1), x2: cx0.toFixed(1), y2: (H - P.b + 2).toFixed(1), class: 'lg-hl-guide' }));
          root.querySelectorAll('[data-lg-dot]').forEach((n) => {
            const on = String(n.getAttribute('data-lg-dot')) === String(i);
            n.classList.toggle('lg-hl-on', on);
            if (on) { n.setAttribute('r', '5.5'); n.setAttribute('aria-selected', 'true'); }
            else n.classList.add('lg-hl-dim');
          });
          root.querySelectorAll('[data-ov-line]').forEach((n) => n.classList.add('lg-hl-dim-line'));
          handlers.onPick(v, prev, dot);
        };
        hit.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'keyboard') e.preventDefault(); });
        hit.addEventListener('click', pick);
        hit.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
        hit.addEventListener('mouseenter', () => handlers && handlers.onHover && handlers.onHover(v, prev));
        root.appendChild(hit);
        if (tickVisible(i, n, n > 10 ? 6 : 8)) {
          const t = svg('text', { x: X(i), y: H - 5, 'text-anchor': 'middle', 'font-size': 15, fill: '#596771' });
          t.textContent = key.length >= 7 ? key.slice(5) : key;
          root.appendChild(t);
        }
      });
      const topLbl = svg('text', { x: P.l, y: 12, 'font-size': 14, fill: '#596771' });
      topLbl.textContent = fmtK(max);
      root.appendChild(topLbl);
      return root;
    }

    let monthBoxShown = false;

    /* ---------------- 视图：165 个按表分组，点一下就地出结果 ---------------- */
    let currentChip = null;
    let viewsLoaded = false, viewsLoading = null;
    async function ensureViews(force) {
      if (!force && viewsLoaded) return null;
      if (viewsLoading && !force) return viewsLoading;
      viewsBox.innerHTML = '';
      viewsBody.innerHTML = '';
      const p = api('/api/ledger/views').catch(() => null).then((r) => {
        if (viewsLoading === p) viewsLoading = null;
        if (!r) { viewsBox.appendChild(el('div', 'lg-empty', '读取视图失败，请稍后重试')); return r; }
      if (r.status !== 200) {
        const hint = el('div', 'lg-empty', '视图需要成员管理员身份。点右上「管理后台」用超管验证一次，或让超管在后台把自己设为成员管理员。');
        viewsBox.appendChild(hint);
          return r;
      }
      const filters = r.body.filters || [];
        /* V3：唯一一次 /api/ledger/views 响应同时供视图 chips 与 state.views（表格筛选），不再发第二遍 */
        state.views = filters.map((f) => ({ table: f.table, name: f.name }));
      const byTable = new Map();
      for (const f of filters) {
        if (!byTable.has(f.table)) byTable.set(f.table, []);
        byTable.get(f.table).push(f);
      }
      const tables = [...byTable.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6);
        if (!tables.length) { viewsBox.appendChild(el('div', 'lg-empty', '没有可用的视图')); viewsLoaded = true; return r; }
      for (const [table, list] of tables) {
        const row = el('div', 'lg-row stack');
        row.appendChild(el('div', 'n', table));
        const chipsBox = el('div', 'lg-chips');
        chipsBox.style.margin = '5px 0 0';
        for (const f of list.slice(0, 8)) {
          const b = el('button', 'lg-chip', f.name);
          b.type = 'button';
          b.addEventListener('click', () => openView(table, f.name, b));
          chipsBox.appendChild(b);
        }
        row.appendChild(chipsBox);
        viewsBox.appendChild(row);
      }
      viewsBox.appendChild(el('div', 'lg-empty', `共 ${r.body.stats ? r.body.stats.filters : filters.length} 个保存的筛选器，点一下就地看结果`));
        viewsLoaded = true;
        return r;
      });
      viewsLoading = p;
      return p;
    }
    function loadViews() { return ensureViews(false); }

    async function openView(table, name, chip) {
      if (currentChip) currentChip.removeAttribute('aria-pressed');
      currentChip = chip;
      chip.setAttribute('aria-pressed', 'true');
      viewsBody.innerHTML = '';
      const head = el('div', 'lg-row');
      head.appendChild(el('div', 'n', table + ' · ' + name));
      const count = el('div', 'm lg-value-slot');
      count.style.minWidth = '8ch';
      count.dataset.state = 'loading';
      head.appendChild(count);
      const condition = el('div', 'lg-empty');
      const box = el('div', 'lg-box');
      const sc = el('div', 'lg-scroll');
      sc.setAttribute('aria-busy', 'true');
      sc.appendChild(el('div', 'lg-empty', '正在读取记录…'));
      box.appendChild(sc);
      viewsBody.append(head, condition, box);
      const qs = new URLSearchParams({ table, name, page: '1', size: '10', year: String(state.year) }).toString()
        + (state.month ? '&month=' + state.month : '');
      const r = await api('/api/ledger/view?' + qs).catch(() => null);
      if (!head.isConnected || currentChip !== chip) return;
      sc.removeAttribute('aria-busy');
      if (!r || r.status !== 200 || !r.body) {
        count.dataset.state = 'error'; count.textContent = '—';
        sc.replaceChildren(loadErrorNote((r && r.body && r.body.error) || '读取失败', () => openView(table, name, chip)));
        return;
      }
      count.dataset.state = 'ready'; count.textContent = '命中 ' + r.body.total + ' 条';
      condition.textContent = '条件：' + (r.body.where || '全部记录');
      sc.replaceChildren(renderRows(r.body.rows || []));
    }

    // 固定的服务端口径（ledger/registry.js annualCards、monthCards）；不猜可配置看板或列表数量。
    const heroSchemas = {
      year: [['year.income', '收入', '元'], ['year.expense', '支出', '元'], ['year.balance', '结余', '元', true], ['year.rate', '结余率', '%'], ['year.photos', '票据张数', '张']],
      month: [['baoxiao', '公共经费报销'], ['caigou', '采购本月实付'], ['daer', '大额支出'], ['gaojiazhi', '高价值物品'], ['guding', '固定支出'], ['zhuanxiang', '专项支出'], ['huankuan', '备用金核销'], ['yuzhi', '备用金预支（不计支出）'], ['total', '本月总支出', '元', true]],
    };
    function showHeroSlots(kind, scope) {
      if (cards.dataset.heroKind !== kind || !cards.childElementCount) {
        cards.replaceChildren();
        cards.dataset.heroKind = kind;
        for (const [id, title, unit, wide] of heroSchemas[kind]) {
          const c = el('div', 'lg-card' + (wide ? ' wide' : ''));
          c.dataset.heroId = id;
          c.append(el('div', 'k', title), el('div', 'v lg-value-slot'));
          if (unit && unit !== '元') c.lastElementChild.appendChild(el('small', null, unit));
          wireHeroCard(c);
          cards.appendChild(c);
        }
      }
      cards.dataset.heroScope = scope;
      for (const value of cards.querySelectorAll('.lg-value-slot')) {
        value.dataset.state = 'loading';
        value.removeAttribute('aria-label');
        value.setAttribute('aria-busy', 'true');
        for (const node of [...value.childNodes]) if (node.nodeType === 3) node.remove();
      }
    }
    function fillHeroSlots(kind, items, itemKey) {
      if (cards.dataset.heroKind !== kind || !Array.isArray(items)) return;
      const values = new Map(items.map((item) => [itemKey(item), item]));
      for (const c of cards.children) {
        const item = values.get(c.dataset.heroId);
        const value = c.lastElementChild;
        for (const node of [...value.childNodes]) if (node.nodeType === 3) node.remove();
        const empty = !item || item.value == null || item.value === '';
        value.prepend(document.createTextNode(empty ? '—' : String(kind === 'month' || item.unit === '元' ? money(item.value) : item.value)));
        value.dataset.state = empty ? 'empty' : 'ready';
        value.removeAttribute('aria-label');
        value.removeAttribute('aria-busy');
      }
    }
    function failHeroSlots(kind) {
      if (cards.dataset.heroKind !== kind) return;
      for (const slot of cards.querySelectorAll('.lg-value-slot[data-state="loading"]')) {
        slot.prepend(document.createTextNode('—'));
        slot.dataset.state = 'error';
        slot.setAttribute('aria-label', '读取失败');
        slot.removeAttribute('aria-busy');
      }
    }
    function clearOverviewSkeleton() {
      failHeroSlots(cards.dataset.heroKind);
    }

    /* 年度总览卡（hero .lg-cards）：V3 起同步渲染真实值，不参与数字滚动、不等待看板、不被整页动画包裹。
       overview 与首屏看板并行；回来后只填年度/实时/hero 区。 */
    function renderCards(annual) {
      if (!annual || !Array.isArray(annual.items)) { failHeroSlots('year'); return; }
      if (cards.dataset.heroKind !== 'year' || !cards.childElementCount) showHeroSlots('year', state.year);
      fillHeroSlots('year', annual.items, (item) => item.id);
    }

    function renderLive(list, hidden) {
      live.innerHTML = '';
      if (!list) { live.appendChild(el('div', 'lg-empty', hidden || '暂无实时指标')); return; }
      if (!list.length) { live.appendChild(el('div', 'lg-empty', '指标容器表里还没有可显示的值')); return; }
      for (const c of list.slice(0, 18)) {
        const row = el('div', 'lg-row');
        row.appendChild(el('div', 'n', c.label));
        row.appendChild(el('div', 'm', typeof c.value === 'number' ? money(c.value) : String(c.value)));
        if (c.verify && c.verify.checked && !c.verify.ok) row.appendChild(el('span', 'lg-tag', '口径异常 ' + c.verify.diff));
        live.appendChild(row);
      }
    }

    function renderTables(list) {
      tables.innerHTML = '';
      const kindOf = (t) => t.auxiliary ? '辅助表' : t.kind === 'derived' ? '派生' : t.kind === 'config' ? '配置' : '其他';
      const toolbar = el('div', 'lg-table-filter');
      const search = el('input'); search.type = 'search'; search.placeholder = '搜索数据表'; search.setAttribute('aria-label', '搜索数据表');
      const kind = el('select'); kind.setAttribute('aria-label', '数据表类型');
      kind.appendChild(el('option', null, '全部类型'));
      for (const k of new Set(list.map(kindOf))) kind.appendChild(el('option', null, k));
      toolbar.append(search, kind);
      const results = el('div', 'lg-table-list');
      tables.append(toolbar, results);
      const paint = () => {
        results.innerHTML = '';
        const q = search.value.trim().toLowerCase();
        const shown = list.filter(t => (!q || String(t.name).toLowerCase().includes(q)) && (!kind.selectedIndex || kind.value === kindOf(t)));
        const empty = shown.filter(t => t.hasLocalRecords === false || t.records === 0);
        const group = el('details');
        group.open = !!q || kind.selectedIndex > 0;
        group.appendChild(el('summary', null, `未见本地记录（${empty.length} 张）`));
        if (!shown.length) results.appendChild(el('div', 'lg-empty', '没有符合条件的数据表'));
        for (const t of shown) {
        const row = el('button', 'lg-row'); row.type = 'button';
        row.appendChild(el('div', 'n', t.name));
        row.appendChild(el('div', 'm', t.hasLocalRecords ? t.records + ' 条' : '无本地记录'));
        if (t.auxiliary) row.appendChild(el('span', 'lg-tag', '辅助表'));
        else if (t.kind === 'derived') row.appendChild(el('span', 'lg-tag', '派生'));
        else if (t.kind === 'config') row.appendChild(el('span', 'lg-tag', '配置'));
        row.addEventListener('click', () => {
          tableOpener = row; state.page = 1; state.view = '';
          openTable(t.name);
          closeTable.focus({ preventScroll: true });
          detail.scrollIntoView({ block: 'start' });
        });
        (empty.includes(t) ? group : results).appendChild(row);
        }
        if (empty.length) results.appendChild(group);
      };
      search.oninput = paint; kind.onchange = paint; paint();
    }

    function renderFilters(name) {
      chips.innerHTML = '';
      for (const f of state.views.filter((x) => x.table === name)) {
        const b = el('button', 'lg-chip', f.name);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(state.view === f.name));
        b.addEventListener('click', () => { state.view = state.view === f.name ? '' : f.name; state.page = 1; openTable(name); });
        chips.appendChild(b);
      }
    }

    // 纯日期和既有无时区文本保留原值；带时区的 ISO 时间统一按账本的中国标准时间显示。
    const tableClock = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const tableTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
    const tableMoneyColumn = /金额(?:\d+)?(?:[（(][^）)]*[）)])?$|^(?:上月结余|参考单价|当日总支出|当日公共经费报销|大额支出累计(?:[（(]已通过[）)])?)$/;
    function renderRows(rows) {
      if (!rows.length) return el('div', 'lg-empty', '这个筛选条件下没有记录');
      const cols = Object.keys(rows[0]).filter((k) => k !== '单号').slice(0, 7);
      const t = el('table');
      const head = el('tr');
      head.appendChild(el('th', null, '单号'));
      for (const c of cols) head.appendChild(el('th', null, c));
      const thead = el('thead'); thead.appendChild(head); t.appendChild(thead);
      const tb = el('tbody');
      const cny = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      for (const r of rows) {
        const line = el('tr');
        line.appendChild(el('td', null, r.单号 || ''));
        for (const c of cols) {
          const v = r[c];
          let text = v == null ? '' : String(typeof v === 'number' ? Math.round(v * 100) / 100 : v).slice(0, 36);
          const amount = typeof v === 'number' && Number.isFinite(v) && tableMoneyColumn.test(c);
          const temporal = /日期/.test(c) || /时间$/.test(c);
          const date = temporal || /^\d{4}-\d{2}-\d{2}$/.test(text);
          if (temporal && typeof v === 'string' && tableTimestamp.test(v)) {
            const instant = Date.parse(v);
            if (Number.isFinite(instant)) text = tableClock.format(instant);
          }
          line.appendChild(el('td', date ? 'lg-date' : typeof v === 'number' ? 'num' : null, amount ? `${v < 0 ? '-' : ''}¥${cny.format(Math.abs(v))}` : text));
        }
        tb.appendChild(line);
      }
      t.appendChild(tb);
      return t;
    }

    async function openTable(name) {
      const request = ++tableRequest;
      state.table = name;
      detail.hidden = false;
      pager.hidden = false;
      prev.disabled = next.disabled = true;
      info.textContent = '';
      info.classList.add('lg-value-slot');
      info.dataset.state = 'loading';
      info.style.minWidth = '14ch';
      dTitle.textContent = name;
      renderFilters(name);
      let sc = dBody.querySelector('.lg-table-scroll');
      if (!sc) { sc = el('div', 'lg-scroll lg-table-scroll'); dBody.replaceChildren(sc); }
      sc.tabIndex = 0;
      sc.setAttribute('role', 'region');
      sc.setAttribute('aria-label', name + '记录，可滚动');
      sc.setAttribute('aria-busy', 'true');
      sc.replaceChildren(el('div', 'lg-empty', '正在读取表格记录…'));
      const qs = new URLSearchParams({ page: String(state.page), year: String(state.year) }).toString()
        + (state.month ? '&month=' + state.month : '');
      const res = await api(state.view
        ? '/api/tables/' + encodeURIComponent(name) + '/rows?view=' + encodeURIComponent(state.view) + '&' + qs
        : '/api/ledger/table/' + encodeURIComponent(name) + '?' + qs).catch(() => null);
      if (request !== tableRequest) return;
      sc.removeAttribute('aria-busy');
      if (!res || res.status !== 200 || !res.body) {
        info.dataset.state = 'error'; info.textContent = '—';
        sc.replaceChildren(loadErrorNote((res && res.body && res.body.error) || '读取失败', () => openTable(name)));
        return;
      }
      state.pages = res.body.pages || 1;
      prev.disabled = state.page <= 1;
      next.disabled = state.page >= state.pages;
      info.dataset.state = 'ready';
      info.textContent = res.body.page + ' / ' + state.pages + '（共 ' + res.body.total + ' 条）';
      sc.replaceChildren(renderRows(res.body.rows || []));

    }

    function loadErrorNote(text, retry) {
      const note = el('div', 'lg-empty', text);
      note.setAttribute('role', 'alert');
      const button = el('button', 'lg-btn tiny', '重试');
      button.type = 'button';
      button.onclick = retry;
      note.appendChild(button);
      return note;
    }

    /* ---------- 尾部数据（notices / report / tables / views）：首屏真实内容 reveal 启动后或 idle 才拉；
       每类最多 1 个在途、1 次成功；views 只在 ensureViews 里发一次（响应同时供 chips 与 state.views）。 ---------- */
    let noticesState = { loaded: false, loading: null };
    let reportState = { year: 0, loading: null };
    let tablesState = { loaded: false, loading: null };
    function ensureNotices(force) {
      if (!force && noticesState.loaded) return Promise.resolve(null);
      if (noticesState.loading && !force) return noticesState.loading;
      if (!noticesState.loaded) notices.replaceChildren(el('div', 'lg-empty', '正在读取待办提醒…'));
      notices.setAttribute('aria-busy', 'true');
      const p = api('/api/ledger/notices?limit=20').catch(() => null).then((r) => {
        if (noticesState.loading !== p) return r;
        if (noticesState.loading === p) noticesState.loading = null;
        notices.removeAttribute('aria-busy');
        notices.innerHTML = '';
        if (!r || r.status !== 200) { notices.appendChild(el('div', 'lg-empty', (r && r.body && r.body.error) || '读取失败')); return r; }
        const list = r.body.notices || [];
        if (!list.length) { notices.appendChild(el('div', 'lg-empty', '没有待办提醒')); noticesState.loaded = true; return r; }
        for (const n of list) {
          const row = el('div', 'lg-row stack');
          const name = el('div', 'n');
          name.appendChild(el('span', 'lg-dot ' + n.level));
          name.appendChild(document.createTextNode(n.title + '　'));
          name.appendChild(el('span', 'lg-tag', n.person + (n.count > 1 ? ' · ' + n.count + ' 笔' : '')));
          row.appendChild(name);
          row.appendChild(el('div', 'm', n.text || ''));
          notices.appendChild(row);
        }
        noticesState.loaded = true;
        return r;
      });
      noticesState.loading = p;
      return p;
    }
    function ensureReport(year, force) {
      const y = Number(year) > 0 ? Number(year) : state.year;
      if (!force && reportState.year === y) return Promise.resolve(null);
      if (reportState.loading && reportState.loading.year === y) return reportState.loading.promise;
      if (reportState.year !== y) report.replaceChildren(el('div', 'lg-empty', '正在读取年度报告…'));
      report.setAttribute('aria-busy', 'true');
      const p = api('/api/report/' + y).catch(() => null).then((r) => {
        if (!reportState.loading || reportState.loading.promise !== p) return r;
        if (reportState.loading && reportState.loading.promise === p) reportState.loading = null;
        report.removeAttribute('aria-busy');
        report.innerHTML = '';
        if (!r) { report.appendChild(el('div', 'lg-empty', '读取失败')); return r; }
        if (r.status === 409) { report.appendChild(el('div', 'lg-empty', y + ' 年还没封印，年度结束后自动封存；封印后即可在这里下载 Word 年报')); reportState.year = y; return r; }
        if (r.status !== 200) { report.appendChild(el('div', 'lg-empty', (r.body && r.body.error) || '读取失败')); return r; }
        for (const s of r.body.sections) {
          const row = el('div', 'lg-row');
          row.appendChild(el('div', 'n', s.title));
          row.appendChild(el('div', 'm', s.rows + ' 行'));
          report.appendChild(row);
        }
        const actions = el('div', 'lg-report-actions');
        const dl = el('button', 'lg-report-download', '下载 Word 年报');
        dl.type = 'button';
        dl.setAttribute('data-report-year', String(y));
        dl.setAttribute('aria-label', y + ' 年度报告下载 Word 文档（.docx）');
        dl.onclick = async () => {
          if (dl.disabled) return;
          dl.disabled = true;
          dl.textContent = '正在生成 Word…';
          try {
            const name = await downloadReportDocx('/api/report/' + encodeURIComponent(y) + '/docx', y + '年度报告.docx');
            dashToast('已下载 Word 年报：' + name, { duration: 4200 });
          } catch (e) {
            dashToast('年报下载失败：' + ((e && e.message) || '请稍后重试'), { kind: 'error', duration: 5200 });
          } finally {
            if (dl.isConnected) { dl.disabled = false; dl.textContent = '下载 Word 年报'; }
          }
        };
        actions.appendChild(dl);
        report.appendChild(actions);
        reportState.year = y;
        return r;
      });
      reportState.loading = { year: y, promise: p };
      return p;
    }
    function ensureTables(force) {
      if (!force && tablesState.loaded) return Promise.resolve(null);
      if (tablesState.loading && !force) return tablesState.loading;
      if (!tablesState.loaded) tables.replaceChildren(el('div', 'lg-empty', '正在读取数据表…'));
      tables.setAttribute('aria-busy', 'true');
      const p = api('/api/ledger/tables').catch(() => null).then((r) => {
        if (tablesState.loading !== p) return r;
        if (tablesState.loading === p) tablesState.loading = null;
        tables.removeAttribute('aria-busy');
        if (r && r.status === 200) { renderTables(r.body.tables || []); tablesState.loaded = true; }
        else {
          /* 服务端的 error 文案一律按纯文本插入（不用 innerHTML 拼接） */
          tables.innerHTML = '';
          tables.appendChild(el('div', 'lg-empty', (r && r.body && r.body.error) || '无权查看表格'));
        }
        return r;
      });
      tablesState.loading = p;
      return p;
    }
    /* 首屏真实内容 reveal 启动之后才排尾部：idle（带 900ms 超时保底）或 180ms 定时兜底 */
    function scheduleTail(reason) {
      const run = () => {
        if (!root.isConnected) return;
        try {
          if (reason === 'initial') { ensureViews(false); ensureNotices(false); ensureReport(state.year, false); ensureTables(false); }
          else if (reason === 'refresh' || reason === 'retry' || reason === 'reload') {
            if (!viewsLoaded) ensureViews(false);
            if (!tablesState.loaded) ensureTables(false);
            ensureNotices(true);
            ensureReport(state.year, true);
          } else if (reason === 'year') {
            ensureReport(state.year, true);
          }
        } catch (_) {}
      };
      if (typeof window.requestIdleCallback === 'function') { try { window.requestIdleCallback(run, { timeout: 900 }); return; } catch (_) {} }
      setTimeout(run, 180);
    }

    /* ---------------- 底部 dock：只属于 board 页 ----------------
       V3：.lg-mobile-dock 仍挂 body fixed（不受轨道 transform 影响），但显隐由「board 是否为当前页」决定：
         · 显式信号：handle.setActive(bool)（TrackNav / app onChange 在切页提交的第一时刻调用，不等动画）；
         · DOM 信号：board .track-page 的 is-active/active/on/aria-current/aria-hidden/inert/hidden 变化（MutationObserver 立即同步）；
         · 兜底：root 真的在视口内（被轨道平移到视口外/隐藏时不算）；旧单页仍是「根节点可见」。
       离场（setActive(false) / 页面不可见）立即隐藏，数字同时收敛终值；不会等转场结束。 */
    let dockHost = null;
    let dockObserver = null;
    let savedBoardScrollTop = 0;
    let lastBoardScrollTop = 0;
    let lastUserScrollAt = 0;
    let scrollRestoreToken = 0;
    let pendingScrollRestore = null;
    let pendingRestoreUntil = 0;
    let pendingRestoreStartedAt = 0;
    let lastRestoreApplyAt = 0;
    let pmUserScrollBound = null;
    function bindBoardUserScroll() {
      if (!pmScrollBound || pmUserScrollBound === pmScrollBound) return;
      pmUserScrollBound = pmScrollBound;
      const markUser = () => { lastUserScrollAt = nowMs(); };
      ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((t) => {
        try { pmUserScrollBound.addEventListener(t, markUser, { passive: true }); } catch (_) {}
      });
    }
    /* 回场时把 board 滚回离开前的位置：隐藏/回场期间内容高度可能因图表补画、dock padding、壳层高度变化而变，
       scroll anchoring 会把 scrollTop 改掉（例如 240→221）。这里在回场后几帧内校准，直到用户主动滚动/点按为止。 */
    function restoreBoardScroll(target) {
      const el = scrollEl();
      if (!el || !(target > 0) || !boardHasContent()) return;
      const token = ++scrollRestoreToken;
      const startedAt = nowMs();
      pendingScrollRestore = target;
      pendingRestoreStartedAt = startedAt;
      pendingRestoreUntil = startedAt + 620;
      const apply = () => {
        if (token !== scrollRestoreToken || activeFlag === false || !el.isConnected) return;
        if (lastUserScrollAt && lastUserScrollAt > startedAt + 15) { pendingScrollRestore = null; return; }
        if (nowMs() >= pendingRestoreUntil) { pendingScrollRestore = null; return; }
        if (Math.abs((Number(el.scrollTop) || 0) - target) > 1) { try { el.scrollTop = target; lastRestoreApplyAt = nowMs(); } catch (_) {} }
      };
      apply();
      try { requestAnimationFrame(apply); } catch (_) {}
      [30, 70, 120, 180, 250, 330, 420, 500, 600].forEach((ms) => setTimeout(apply, ms));
    }
    /* 滚动跟踪：记录当前 scrollTop 供离开时保存。
       若回场保护窗内出现「不是我们校准写入」的滚动事件（用户/外部程序设置），立即放弃校准，尊重最新位置。 */
    function onBoardScrollTracking() {
      lastBoardScrollTop = scrollTopNow();
      const now = nowMs();
      if (pendingScrollRestore == null) return;
      if (now >= pendingRestoreUntil) { pendingScrollRestore = null; return; }
      if (lastUserScrollAt && lastUserScrollAt > pendingRestoreStartedAt + 15) { pendingScrollRestore = null; return; }
      if (now - lastRestoreApplyAt < 90) return;       // 自己校准写入触发的 scroll 事件
      pendingScrollRestore = null;                      // 外部/用户改了 scrollTop：放弃校准
    }
    function boardPageEl() {
      try {
        const el = scrollRoot && scrollRoot.closest ? scrollRoot.closest('.track-page') : null;
        if (el) return el;
        return (root && root.closest) ? root.closest('.track-page') : null;
      } catch (_) { return null; }
    }
    function pageFlag(page, names) {
      const cl = page.classList;
      for (const n of names) if (cl && cl.contains(n)) return true;
      return false;
    }
    function pageLooksActive(page) {
      if (!page) return null;
      if (page.hasAttribute && page.hasAttribute('hidden')) return false;
      if (page.getAttribute && page.getAttribute('aria-hidden') === 'true') return false;
      if (page.hasAttribute && page.hasAttribute('inert')) return false;
      if (page.getAttribute && page.getAttribute('aria-current') === 'page') return true;
      if (page.getAttribute && page.getAttribute('data-active') === 'true') return true;
      if (pageFlag(page, ['is-active', 'active', 'on', 'current', 'track-current', 'is-current', 'selected'])) return true;
      const parent = page.parentElement;
      if (parent) {
        const sibs = [...parent.children].filter((x) => x !== page && x.classList && x.classList.contains('track-page'));
        if (sibs.length) {
          const anyActive = sibs.some((x) => pageFlag(x, ['is-active', 'active', 'on', 'current', 'track-current', 'is-current', 'selected'])
            || (x.getAttribute && (x.getAttribute('aria-current') === 'page' || x.getAttribute('data-active') === 'true')));
          if (anyActive) return false;
          const allOthersHidden = sibs.every((x) => {
            try {
              return (x.hasAttribute && (x.hasAttribute('hidden') || x.hasAttribute('inert'))) || (x.getAttribute && x.getAttribute('aria-hidden') === 'true')
                || window.getComputedStyle(x).display === 'none' || window.getComputedStyle(x).visibility === 'hidden';
            } catch (_) { return false; }
          });
          if (allOthersHidden) return true;
        }
      }
      return null;
    }
    function dockWanted() {
      if (!window.matchMedia || !window.matchMedia('(max-width:640px)').matches) return false;
      if (!root || !root.isConnected) return false;
      if (activeFlag === false) return false;
      const page = boardPageEl();
      if (page) {
        const pa = pageLooksActive(page);
        if (pa === false) return false;
        if (activeFlag !== true && pa !== true && !rootVisible()) return false;
      }
      if (!rootVisible()) return false;
      return true;
    }
    function setDockMode(on) {
      if (!on) {
        document.body.classList.remove('lg-dock-on');
        /* 保留 .lg-dock-pad（底部留白不随显隐变化，避免离场/回场时 boardScroll 高度变化触发 scroll anchoring 漂移） */
        if (dockHost && dockHost.isConnected) dockHost.remove();
        dockHost = null;
        /* 兜底：别的实例/旧代码漏下的 dock 也一起撤掉，别留在别人的页面上 */
        document.querySelectorAll('.lg-mobile-dock').forEach((x) => {
          const h = x.parentElement;
          x.remove();
          if (h && h.parentElement === document.body && !h.childElementCount) h.remove();
        });
        return;
      }
      if (!dockHost) {
        const host = el('div', 'lg lg-dock-host');
        host.appendChild(buildDock());
        dockHost = host;
      }
      if (!dockHost.isConnected) document.body.appendChild(dockHost);
      document.body.classList.add('lg-dock-on');
      wrap.classList.add('lg-dock-pad');
    }
    function syncDock() { setDockMode(dockWanted()); }

    function buildDock() {
      const dock = el('nav', 'lg-mobile-dock');
      dock.setAttribute('aria-label', '看板快捷导航');
      const items = [
        ['总览', 'lg-sec-overview', '◉'],
        ['视图', 'lg-sec-views', '▤'],
        ['表格', 'lg-sec-tables', '▦'],
        ['顶部', '', '↑'],
      ];
      const buttons = [];
      const activate = (btn) => {
        buttons.forEach((x) => x.classList.toggle('on', x === btn));
      };
      items.forEach(([label, id, icon], i) => {
        const b = el('button', i === 0 ? 'on' : '');
        b.type = 'button';
        b.setAttribute('aria-label', label);
        b.appendChild(el('span', 'di', icon));
        b.appendChild(document.createTextNode(label));
        b.onclick = () => {
          activate(b);
          /* V3：全部改为当前 scrollRoot（无 scrollRoot 时回退 window） */
          if (!id) { scrollToY(0, true); return; }
          /* 底部 dock「总览」优先跳到当前可见的通用总览 #lgBoardOverview；预支专账等无总览时退回看板顶部/页签（#lg-sec-overview 仍是 boardBar） */
          if (label === '总览') {
            const ovEl = document.getElementById('lgBoardOverview');
            if (ovEl && !ovEl.hidden && root.contains(ovEl)) { scrollIntoViewIn(ovEl, true); return; }
          }
          const target = document.getElementById(id);
          if (target && root.contains(target)) scrollIntoViewIn(target, true);
          else scrollToY(0, true);
        };
        buttons.push(b);
        dock.appendChild(b);
      });
      return dock;
    }

    let dockTimer = null;
    function refreshDockVisibility() { try { syncDock(); } catch (_) {} }
    function installMobileDock() {
      syncDock();
      try { bindBoardUserScroll(); } catch (_) {}
      /* 显隐触发点：
         · 显式 handle.setActive（TrackNav 提交时同步调用）
         · board .track-page 的属性/类变化（MutationObserver 立即 syncDock，不等动画结束）
         · 视口变化 / 页面重新可见 / popstate / hashchange
         · 低频兜底轮询（仅状态真的不一致才动 DOM） */
      const afterGesture = () => setTimeout(syncDock, 0);
      document.addEventListener('click', afterGesture, true);
      document.addEventListener('keydown', afterGesture, true);
      window.addEventListener('resize', syncDock);
      document.addEventListener('visibilitychange', syncDock);
      window.addEventListener('popstate', syncDock);
      window.addEventListener('hashchange', syncDock);
      try {
        if (dockObserver) dockObserver.disconnect();
        const page = boardPageEl();
        if (page && typeof MutationObserver === 'function') {
          dockObserver = new MutationObserver(() => { syncDock(); });
          dockObserver.observe(page, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden', 'aria-current', 'data-active'] });
        }
      } catch (_) {}
      if (dockTimer) clearInterval(dockTimer);
      dockTimer = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        try { if (dockWanted() !== !!dockHost) syncDock(); } catch (_) {}
      }, 600);
    }

    /* ===== V3 数据编排：首屏只等看板链（dashboards → dashboard）；overview / meta / 尾部全部解耦 ===== */
    let loadSeq = 0;
    let loadJob = null;
    let readyResolve = null;

    function updateYearNote() {
      try {
        const curY = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
        if (state.year !== curY) {
          yearNote.hidden = false;
          yearNote.setAttribute('role', 'note');
          yearNote.textContent = `${state.year} 年：实时指标卡为当前账本口径（${curY} 年）；历史年度请看上方年度卡与下方趋势/构成图表。`;
        } else {
          yearNote.hidden = true;
          yearNote.textContent = '';
        }
      } catch (_) {}
    }

    /* ================= 看板总览（趋势与构成）范围状态机 / 渲染 =================
       规则：年度总账=全年（months 12 个月 + 6 类卡，含年累计资金池/备用金）；本月总账=仅当月（days 按日 + 当月构成，
       不画年累计卡）；预支专账=完全隐藏通用总览；其它看板=none。总览 DOM 始终位于 charts 之前（#lgBoardOverview），
       首屏先完成总览落地，再 paintBoard 指标卡，避免晚到插入/跳版。 */
    let overviewSeq = 0;
    let overviewState = 'empty';       // loading|ready|empty|error
    let overviewKind = 'none';         // year|month|none
    let overviewScope = 'none';        // year:YYYY|month:YYYY-MM|none
    let overviewFromCache = false;
    let overviewPaintedAtMs = 0;
    let boardPaintedAtMs = 0;
    let overviewReason = 'mount';
    function ovPad2(n) { return String(Number(n) || 0).padStart(2, '0'); }
    function ovSpecFor(kind, y, m) {
      const yy = Number(y) > 0 ? Number(y) : state.year;
      if (kind === 'year') return { kind: 'year', year: yy, month: null, key: 'year:' + yy, scope: 'year:' + yy, title: yy + ' 年全年 · 趋势与构成', badge: '全年' };
      if (kind === 'month') { const mm = Number(m); return { kind: 'month', year: yy, month: mm, key: 'month:' + yy + '-' + ovPad2(mm), scope: 'month:' + yy + '-' + ovPad2(mm), title: yy + ' 年 ' + mm + ' 月 · 趋势与构成', badge: mm + ' 月' }; }
      return { kind: 'none', year: '', month: null, key: 'none', scope: 'none', title: '', badge: '' };
    }
    function findBoardByKind(kind) {
      if (!boardList || !boardList.length) return null;
      return boardList.find((b) => b && ovKindOfName(b.name) === kind) || null;
    }
    function boardKindById(id) {
      const b = boardList && boardId ? boardList.find((x) => x && x.id === id) : null;
      return b ? ovKindOfName(b.name) : 'none';
    }
    function currentScopeKind() {
      if (!boardList || !boardList.length) return 'year'; /* 冷启动首屏默认年度总账 */
      const b = boardId ? boardList.find((x) => x && x.id === boardId) : null;
      if (b) return ovKindOfName(b.name);
      const f = boardList.find((x) => x && String(x.name || '').indexOf('年度') >= 0) || boardList[0];
      return f ? ovKindOfName(f.name) : 'year';
    }
    function activeBoardKind() { return boardList && boardList.length ? currentScopeKind() : 'none'; }
    function ensureScopeForBoard(id) {
      const kind = boardKindById(id);
      if (kind === 'month') {
        if (!(Number(state.month) >= 1 && Number(state.month) <= 12)) state.month = ovMonthSH();
      } else {
        /* 年度/预支/其它：月份视为空（全年）；回到本月时默认当前自然月或保留此前选月 */
        state.month = null;
      }
      try { renderMonths(); } catch (_) {}
    }
    function syncBoardNavDom() {
      try {
        Array.from(boardBar.querySelectorAll('.lg-btab[data-board-id]')).forEach((x) => {
          x.classList.toggle('on', x.getAttribute('data-board-id') === boardId);
        });
        Array.from(sideNav.querySelectorAll('.lg-side-item[data-board-id]')).forEach((x) => {
          const on = x.getAttribute('data-board-id') === boardId;
          x.classList.toggle('on', on);
          const chev = x.querySelector('.si-chev'); if (chev) chev.textContent = on ? '•' : '›';
        });
      } catch (_) {}
    }
    function setActiveBoard(id) {
      if (!id || !boardList) return false;
      const b = boardList.find((x) => x && x.id === id);
      if (!b) return false;
      if (id === boardId) return false;
      clearChartSelection(document);
      boardId = id; boardCache = null; boardSwapFade = true;
      ensureScopeForBoard(id);
      syncBoardNavDom();
      return true;
    }
    function boardScopeSnapshot() {
      let hidden = true; try { hidden = !!monthBox.hidden; } catch (_) {}
      return {
        boardKind: activeBoardKind(),
        overviewKind: hidden ? 'none' : overviewKind,
        overviewScope: hidden ? 'none' : overviewScope,
        overviewState: hidden ? 'empty' : overviewState,
        overviewFromCache: !!overviewFromCache,
        overviewPaintedAtMs: Number(overviewPaintedAtMs) || 0,
        boardPaintedAtMs: Number(boardPaintedAtMs) || 0,
      };
    }
    function publishBoardScopeDiag() {
      try { window.__lgBoardScope = Object.assign({}, boardScopeSnapshot(), { at: nowMs(), reason: overviewReason, cache: ovCacheInfo() }); } catch (_) {}
    }
    function setOverviewAttrs(spec, st, reason) {
      try {
        monthBox.setAttribute('data-ov-kind', spec.kind === 'none' ? 'none' : spec.kind);
        monthBox.setAttribute('data-ov-year', spec.kind === 'none' ? '' : String(spec.year));
        monthBox.setAttribute('data-ov-month', spec.kind === 'month' ? ovPad2(spec.month) : '');
        monthBox.setAttribute('data-ov-state', st);
        monthBox.setAttribute('data-ov-key', spec.key || 'none');
        monthBox.setAttribute('data-ov-reason', String(reason || overviewReason || 'mount'));
        monthBox.setAttribute('data-ov-from-cache', overviewFromCache ? '1' : '0');
        const _nowY = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
        const _isCurMonth = spec.kind === 'month' && Number(spec.year) === _nowY && Number(spec.month) === ovMonthSH();
        if (_isCurMonth) monthBox.setAttribute('data-ov-current', '1'); else monthBox.removeAttribute('data-ov-current');
        monthBox.setAttribute('data-lg-scope', spec.kind === 'none' ? '' : (spec.kind === 'month' ? (spec.year + ' 年 ' + spec.month + ' 月') : (spec.year + ' 年全年')));
      } catch (_) {}
    }
    function overviewHead(spec, badgeText) {
      const head = el('div', 'lg-ov-head');
      head.appendChild(el('h4', 'lg-monthhead lg-ov-title', spec.title));
      head.appendChild(el('span', 'lg-ov-badge', badgeText === undefined ? spec.badge : badgeText));
      return head;
    }
    function renderOverviewHead(spec) {
      let head = monthBox.querySelector(':scope > .lg-ov-head');
      if (!head) monthBox.prepend(head = overviewHead(spec));
      head.firstElementChild.textContent = spec.title;
      head.lastElementChild.textContent = spec.badge;
      if (spec.kind === 'month' && monthReport.parentNode !== monthBox) head.after(monthReport);
      else if (spec.kind !== 'month') monthReport.remove();
    }
    function overviewShell(spec) {
      renderOverviewHead(spec);
      const scope = spec.kind === 'month' ? spec.year + ' 年 ' + spec.month + ' 月' : spec.year + ' 年全年';
      let grid = monthBox.querySelector(':scope > .lg-ov-cards');
      if (!grid) monthBox.appendChild(grid = el('div', 'lg-ov-cards'));
      const defs = [
        ['trend', spec.kind === 'month' ? '本月收支趋势（按日）' : '月度收支趋势', spec.kind === 'month' ? scope + ' · 按日' : scope + ' · 点任意一月可切过去', true],
        ['donut', '支出构成', scope + ' · 按单据类型占比'],
        ['people', '谁花的（前六）', scope + ' · 按提交人'],
        ['types', '花在哪（前六）', scope + ' · 按单据类型'],
      ];
      if (spec.kind === 'year') defs.push(['pool', '资金池余额', spec.year + ' 年累计 · 点任意月查看详情', true], ['advance', '备用金未核销', '按借款人']);
      const ids = new Set(defs.map(([id]) => id));
      for (const card of [...grid.children]) if (!ids.has(card.dataset.ovCard)) card.remove();
      for (const [id, title, sub, wide] of defs) {
        let card = grid.querySelector('[data-ov-card="' + id + '"]');
        if (!card) {
          card = chartCard(title, sub, el('div', 'lg-ov-value'), wide);
          card.dataset.ovCard = id;
          grid.appendChild(card);
        }
        card.children[0].textContent = title;
        card.children[1].textContent = sub;
        const slot = card.lastElementChild;
        slot.replaceChildren();
        slot.dataset.state = 'loading';
        slot.setAttribute('aria-busy', 'true');
      }
    }
    function setOverviewValue(id, status, nodes) {
      const slot = monthBox.querySelector('[data-ov-card="' + id + '"] > .lg-ov-value');
      if (!slot) return;
      slot.replaceChildren(...nodes);
      slot.dataset.state = status;
      slot.removeAttribute('aria-busy');
    }
    function overviewValueMessage(ids, status, message, retry) {
      for (const [index, id] of ids.entries()) {
        const note = el('div', 'lg-empty-chart', index === 0 ? message : '—');
        if (index === 0) note.setAttribute('role', status === 'error' ? 'alert' : 'status');
        if (retry && index === 0) {
          const button = el('button', 'lg-ov-retry', '重试');
          button.type = 'button';
          button.onclick = () => loadOverview({ force: true, reason: 'retry' });
          note.appendChild(button);
        }
        setOverviewValue(id, status, [note]);
      }
    }
    let monthReportRequest;
    function resetMonthReport() {
      if (monthReportRequest) monthReportRequest.abort();
      monthReportRequest = null;
      monthReport.hidden = true;
      monthReport.replaceChildren();
      delete monthReport.dataset.period;
      delete monthReport.dataset.state;
    }
    async function loadMonthReport(spec) {
      if (spec.kind !== 'month') { resetMonthReport(); return; }
      if (monthReportRequest) monthReportRequest.abort();
      const period = spec.year + '-' + ovPad2(spec.month);
      const request = monthReportRequest = new AbortController();
      let head = monthReport.querySelector('.lg-month-report-head');
      if (!head) {
        head = el('div', 'lg-month-report-head');
        const title = el('h4'); title.id = 'lgBoardMonthlyReportTitle';
        const status = el('span', 'lg-ov-badge lg-value-slot');
        status.setAttribute('role', 'status');
        const body = el('div', 'lg-month-report-status');
        head.append(title, status);
        monthReport.append(head, body);
      }
      const [title, status] = head.children;
      const reportBody = monthReport.querySelector('.lg-month-report-status');
      title.textContent = spec.year + ' 年 ' + spec.month + ' 月财务月报';
      status.textContent = '读取中';
      status.dataset.state = 'loading';
      status.setAttribute('aria-busy', 'true');
      reportBody.replaceChildren();
      monthReport.dataset.period = period;
      monthReport.dataset.state = 'loading';
      monthReport.hidden = false;
      try {
        const { status: code, body } = await api('/api/family/ai/session/reports/drafts', { signal: request.signal, cache: 'no-store' });
        if (request !== monthReportRequest || !monthReport.isConnected) return;
        if (code !== 200 || !body || !Array.isArray(body.drafts)) throw new Error('report unavailable');
        // 同月多份已发布稿只展示最近一份；FIA 的未发布稿也不进入看板。
        const published = body.drafts.filter(r => r && r.period === period && r.status === 'published' && r.publishedAt)
          .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))[0];
        if (!published) {
          monthReport.dataset.state = 'empty';
          status.dataset.state = 'empty';
          status.removeAttribute('aria-busy');
          status.textContent = '未发布';
          reportBody.textContent = '该月暂无已发布月报。';
          return;
        }
        monthReport.dataset.state = 'ready';
        status.dataset.state = 'ready';
        status.removeAttribute('aria-busy');
        status.textContent = '已发布';
        const detail = el('details');
        detail.appendChild(el('summary', null, '查看月报全文'));
        if (published.title) detail.appendChild(el('h5', null, published.title));
        for (const section of Array.isArray(published.sections) ? published.sections : []) {
          if (!section) continue;
          if (section.heading) detail.appendChild(el('h5', null, section.heading));
          if (section.content) detail.appendChild(el('p', null, section.content));
        }
        for (const [label, items] of [['要点', published.insights], ['预算建议', published.budget_suggestions]]) {
          if (!Array.isArray(items) || !items.length) continue;
          const list = el('ul');
          for (const item of items) list.appendChild(el('li', null, item));
          detail.append(el('h5', null, label), list);
        }
        reportBody.appendChild(detail);
        const dl = el('button', 'lg-month-report-download', '下载 Word 月报');
        dl.type = 'button';
        dl.setAttribute('data-report-draft-id', String(published.draft_id || ''));
        dl.setAttribute('aria-label', (published.title || (spec.year + ' 年 ' + spec.month + ' 月财务月报')) + '下载 Word 文档（.docx）');
        dl.onclick = async () => {
          if (dl.disabled) return;
          dl.disabled = true;
          dl.textContent = '正在生成 Word…';
          try {
            const fallback = (published.title || title.textContent || '财务月报') + '.docx';
            const name = await downloadReportDocx('/api/family/ai/session/reports/drafts/' + encodeURIComponent(published.draft_id) + '/docx', fallback);
            dashToast('已下载 Word 月报：' + name, { duration: 4200 });
          } catch (e) {
            dashToast('月报下载失败：' + ((e && e.message) || '请稍后重试'), { kind: 'error', duration: 5200 });
          } finally {
            if (dl.isConnected) { dl.disabled = false; dl.textContent = '下载 Word 月报'; }
          }
        };
        reportBody.appendChild(dl);
      } catch (_) {
        if (request !== monthReportRequest || !monthReport.isConnected) return;
        monthReport.dataset.state = 'error';
        status.dataset.state = 'error';
        status.removeAttribute('aria-busy');
        status.textContent = '读取失败';
        const retry = el('button', null, '重试读取月报');
        retry.type = 'button';
        retry.onclick = () => loadMonthReport(spec);
        reportBody.appendChild(retry);
      }
    }
    function hideOverview(reason) {
      /* 动效层清理：预支专账/其他看板同步隐藏旧总览前，先取消 BOM 会话与 .bom-* 类 */
      try { if (window.BoardOverviewMotion && typeof window.BoardOverviewMotion.cancel === 'function') window.BoardOverviewMotion.cancel({ host: monthBox }); } catch (_) {}
      closeOverviewPointLayer();
      overviewSeq += 1;
      overviewKind = 'none'; overviewScope = 'none'; overviewState = 'empty'; overviewFromCache = false; overviewPaintedAtMs = 0;
      overviewReason = String(reason || 'board'); monthBoxShown = false;
      try { monthBox.hidden = true; monthBox.innerHTML = ''; } catch (_) {}
      resetMonthReport();
      cards.replaceChildren();
      delete cards.dataset.heroKind;
      delete cards.dataset.heroScope;
      setOverviewAttrs(ovSpecFor('none', state.year, null), 'empty', overviewReason);
      publishBoardScopeDiag();
    }
    function setOverviewMessage(spec, st, reason, msg, isError, fromCache) {
      closeOverviewPointLayer();
      overviewKind = spec.kind; overviewScope = spec.scope; overviewState = st; overviewFromCache = !!fromCache; overviewPaintedAtMs = nowMs();
      overviewReason = String(reason || overviewReason || 'mount');
      monthBox.hidden = false; monthBoxShown = true;
      overviewValueMessage(['trend', 'donut', 'people', 'types'], st, msg, isError || st === 'error');
      if (st === 'error' && spec.kind === 'month') failHeroSlots('month');
      setOverviewAttrs(spec, st, overviewReason);
      publishBoardScopeDiag();
    }
    async function loadOverview(opts) {
      const o = (opts && typeof opts === 'object') ? opts : {};
      const reason = String(o.reason || 'mount');
      const kind = currentScopeKind();
      const y = state.year;
      if (kind !== 'year' && kind !== 'month') { hideOverview(reason); return null; }
      let m = null;
      if (kind === 'month') {
        if (!(Number(state.month) >= 1 && Number(state.month) <= 12)) { state.month = ovMonthSH(); try { renderMonths(); } catch (_) {} }
        m = Number(state.month);
      }
      const spec = ovSpecFor(kind, y, m);
      try { if (window.BoardOverviewMotion && typeof window.BoardOverviewMotion.cancel === 'function') window.BoardOverviewMotion.cancel({ host: monthBox }); } catch (_) {}
      closeChartPointWithin(monthBox);
      const my = ++overviewSeq;
      overviewKind = kind; overviewScope = spec.scope; overviewState = 'loading'; overviewFromCache = false; overviewReason = reason;
      monthBox.hidden = false; monthBoxShown = true;
      overviewShell(spec);
      if (kind === 'month') showHeroSlots('month', y + '-' + m);
      setOverviewAttrs(spec, 'loading', reason);
      publishBoardScopeDiag();
      loadMonthReport(spec);
      let gotCharts = false, gotPool = false;
      const paintPart = (part, response, fromCache) => {
        if (my !== overviewSeq) return;
        if (part === 'charts' && !gotCharts) { gotCharts = true; paintOverview({ charts: response }, spec, my, fromCache, reason); }
        if (part === 'pool' && !gotPool && kind === 'year') {
          gotPool = true;
          if (!response || response.status !== 200 || !response.body) {
            overviewValueMessage(['pool', 'advance'], 'error', '资金池读取失败', true);
            return;
          }
          const { pool, advance } = response.body;
          if (Array.isArray(pool) && pool.length) {
            const poolTip = el('div', 'lg-tip');
            const poolNode = poolChart(pool, {
              onHover(item, prev) {
                const bal = Number(item['余额']) || 0;
                const prevBal = prev ? (Number(prev['余额']) || 0) : null;
                const delta = prevBal == null ? null : (bal - prevBal);
                poolTip.classList.add('on');
                poolTip.innerHTML = '<b>' + escapeHtml(String(item.month || '')) + '</b> 余额 ' + money(bal)
                  + (delta == null ? '' : (' · 较上月 ' + (delta >= 0 ? '+' : '') + money(delta)));
              },
              onPick(item, prev, node) {
                if (poolTip) poolTip.classList.remove('on');
                openPoolOverviewPoint(item, prev, node);
              },
            });
            setOverviewValue('pool', 'ready', [poolNode, poolTip]);
          } else overviewValueMessage(['pool'], 'empty', '暂无资金池记录');
          setOverviewValue('advance', 'ready', [barList(Array.isArray(advance) ? advance : [], '备用金未核销 › 按借款人汇总')]);
        }
      };
      try {
        if (!o.force) {
          const peeked = ovCachePeek(kind, y, m);
          if (peeked) {
            if (my !== overviewSeq) return null;
            paintPart('charts', peeked.charts, true);
            paintPart('pool', peeked.pool, true);
            return peeked;
          }
        }
        const data = await ovCacheGet(kind, y, m, (publish) => ovFetchData(kind, y, m, o.signal || null, publish), !!o.force, paintPart);
        if (my !== overviewSeq) return null;
        paintPart('charts', data.charts, false);
        paintPart('pool', data.pool, false);
        return data;
      } catch (err) {
        if (my !== overviewSeq) return null;
        let emsg = '图表读取失败';
        try { emsg = (err && err.message) || emsg; } catch (_) {}
        setOverviewMessage(spec, 'error', reason, emsg, true, false);
        return null;
      }
    }
    /* 总览「资金池余额」数据点：弹出统一摘要浮卡，展示余额、环比变化，并支持一键下钻查看该月明细。 */
    function openPoolOverviewPoint(item, prev, node) {
      const it = item || {};
      const monthStr = String(it.month || '—');
      const bal = Number(it['余额']) || 0;
      const values = [{ name: '资金池余额', value: bal }];
      if (prev) {
        const prevBal = Number(prev['余额']) || 0;
        values.push({ name: '较上月变动', value: bal - prevBal });
      }
      if (Number.isFinite(Number(it['入池'])) && Number(it['入池']) !== 0) values.push({ name: '当月入池', value: Number(it['入池']) });
      if (Number.isFinite(Number(it['出池'])) && Number(it['出池']) !== 0) values.push({ name: '当月出池', value: Number(it['出池']) });
      const mm = Number(monthStr.slice(5));
      const action = mm >= 1 && mm <= 12 ? {
        label: '查看 ' + mm + ' 月收支明细 ›',
        run() {
          const mb = findBoardByKind('month');
          state.month = mm;
          if (mb) { setActiveBoard(mb.id); renderMonths(); syncBoardNavDom(); loadBoard({ force: true, intent: 'local' }); }
          else { renderMonths(); load({ cause: 'month' }); }
        },
      } : null;
      try {
        openChartPoint(null, monthStr, values, {
          pointDelay: 0,
          pointColor: PALETTE[0],
          source: { main: '资金池账户 › 按月累计余额', detail: '点击下方按钮可切至该月查看明细' },
          cell: node && node.closest ? node.closest('.lg-chart') : null,
          action,
        }, node);
      } catch (_) {}
    }

    /* 总览「本月收支趋势（按日）」的数据点：用统一摘要浮卡承载日期与当日汇总。
       标题 = 所选日期；收入/支出/结余取日序列原值（零值、负结余都原样展示），笔数走 opts.count。 */
    function openDayOverviewPoint(item, node) {
      const it = item || {};
      const date = String(it.date || it.month || '');
      const income = Number(it['收入']) || 0;
      const expense = Number(it['支出']) || 0;
      const balance = Number(it['结余']) || 0;
      const count = Number(it['笔数']) || 0;
      const series = node && node.getAttribute('data-lg-series');
      const values = [{ name: '收入', value: income }, { name: '支出', value: expense }, { name: '结余', value: balance }];
      if (series === '支出') values.unshift(values.splice(1, 1)[0]);
      try {
        openChartPoint(null, date, values, {
          count,
          pointDelay: 0,
          pointColor: series === '支出' ? PALETTE[3] : series === '收入' ? PALETTE[1] : '',
          source: { main: '账本收支 › 按日汇总', detail: '本月收支趋势' },
          cell: node && node.closest ? node.closest('.lg-chart') : null,
        }, node);
      } catch (_) {}
    }

    /* 总览范围切换 / 重画统一收口：浮卡与选中态一起收，不留"框还在、锚点已经没了"的孤立态。 */
    function closeOverviewPointLayer() {
      closeChartPointWithin(monthBox);
    }

    function paintOverview(data, spec, my, fromCache, reason) {
      if (my !== overviewSeq) return;
      /* 旧卡片贴着的锚点马上要被 monthBox.innerHTML='' 拆掉：先收，别等下一次滚动才发现锚点没了 */
      closeOverviewPointLayer();
      const chartsRes = data && data.charts;
      if (!chartsRes || chartsRes.status !== 200 || !chartsRes.body) {
        setOverviewMessage(spec, 'error', reason, (chartsRes && chartsRes.body && chartsRes.body.error) || '图表读取失败', true, false);
        return;
      }
      const d = chartsRes.body;
      const isMonth = spec.kind === 'month';
      const y = spec.year;
      let rawSeries = [];
      if (isMonth) {
        if (!Array.isArray(d.days)) {
          try { monthBox.setAttribute('data-ov-reason', String(reason) + ':days_missing'); } catch (_) {}
          setOverviewMessage(spec, 'error', reason + ':days_missing', '当月按日趋势暂未就绪，请稍后再试（不会用全年数据代替）', false, false);
          return;
        }
        rawSeries = d.days.map((x) => {
          const it = (x && typeof x === 'object') ? x : {};
          return {
            month: String(it.date || it.month || ('')), date: String(it.date || it.month || ''),
            收入: Number(it['收入'] != null ? it['收入'] : (it.income != null ? it.income : 0)) || 0,
            支出: Number(it['支出'] != null ? it['支出'] : (it.expense != null ? it.expense : 0)) || 0,
            结余: Number(it['结余'] != null ? it['结余'] : (it.balance != null ? it.balance : 0)) || 0,
            笔数: Number(it['笔数'] != null ? it['笔数'] : (it.count != null ? it.count : 0)) || 0,
            原始: it,
          };
        });
        const hasAny = rawSeries.some((x) => x.收入 || x.支出 || x.笔数);
        if (d.monthCards) renderMonthCards(d.monthCards);
        else failHeroSlots('month');
        if (!hasAny) {
          setOverviewMessage(spec, 'empty', reason, '本月暂无收支记录，暂无趋势与构成可展示。', false, fromCache);
          return;
        }
      } else {
        rawSeries = (Array.isArray(d.months) ? d.months : []).map((x) => {
          const it = (x && typeof x === 'object') ? x : {};
          return {
            month: String(it.month || ''),
            收入: Number(it['收入'] != null ? it['收入'] : (it.income != null ? it.income : 0)) || 0,
            支出: Number(it['支出'] != null ? it['支出'] : (it.expense != null ? it.expense : 0)) || 0,
            结余: Number(it['结余'] != null ? it['结余'] : (it.balance != null ? it.balance : 0)) || 0,
            笔数: Number(it['笔数'] != null ? it['笔数'] : (it.count != null ? it.count : 0)) || 0,
          };
        });
      }
      if (!isMonth) {
        const hasAnyYear = rawSeries.some((x) => x.收入 || x.支出 || x.笔数);
        if (!hasAnyYear) {
          setOverviewMessage(spec, 'empty', reason, y + ' 年全年暂无收支记录，暂无趋势与构成可展示。', false, fromCache);
          return;
        }
      }
      const scopeText = isMonth ? (y + ' 年 ' + spec.month + ' 月') : (y + ' 年全年');
      const types = Array.isArray(d.types) ? d.types : [];
      const people = Array.isArray(d.people) ? d.people : [];
      monthBox.hidden = false; monthBoxShown = true;

      const tip = el('div', 'lg-tip');
      const trendNode = trendChart(rawSeries, {
        onHover(item) {
          if (isMonth) return;
          tip.classList.add('on');
          const label = item.month;
          tip.innerHTML = '<b>' + escapeHtml(label) + '</b> 收入 ' + money(item['收入']) + ' · 支出 ' + money(item['支出']) + ' · 结余 ' + money(item['结余']) + ' · ' + (Number(item['笔数']) || 0) + ' 笔';
        },
        onPick(item, node) {
          if (isMonth) { openDayOverviewPoint(item, node); return; }
          if (tip) tip.classList.remove('on');
          const mm = Number(String(item.month || '').slice(5));
          if (!mm) return;
          const mb = findBoardByKind('month');
          state.month = mm;
          if (mb) { setActiveBoard(mb.id); renderMonths(); syncBoardNavDom(); loadBoard({ force: true, intent: 'local' }); }
          else { renderMonths(); load({ cause: 'month' }); }
        },
      }, { daily: isMonth });
      const leg1 = el('div', 'lg-legend');
      for (const pair of [['收入', PALETTE[1]], ['支出', PALETTE[3]], ['结余', 'rgba(47,160,106,.35)']]) {
        const sp = el('span'); const i2 = el('i'); i2.style.background = pair[1];
        sp.appendChild(i2); sp.appendChild(document.createTextNode(pair[0])); leg1.appendChild(sp);
      }
      setOverviewValue('trend', 'ready', isMonth ? [trendNode, leg1] : [trendNode, leg1, tip]);
      setOverviewValue('donut', 'ready', overviewDonutNodes(types, scopeText));
      setOverviewValue('people', 'ready', [barList(people, '账本支出 › 按提交人汇总')]);
      setOverviewValue('types', 'ready', [barList(types, '账本支出 › 按单据类型汇总')]);
      overviewKind = spec.kind; overviewScope = spec.scope; overviewState = 'ready'; overviewFromCache = !!fromCache; overviewPaintedAtMs = nowMs();
      overviewReason = String(reason || 'mount');
      setOverviewAttrs(spec, 'ready', overviewReason);
      publishBoardScopeDiag();
    }

    /* 取当前年份的看板本体：
       · initial：走共享预取槽（命中/在途共享/预算 3s）；overview 不参与；
       · 其余（year/refresh/retry/reload）：真实网络重取，带 year（后端当前忽略，未来支持即生效）。 */
    function loadBoardData(year, opts) {
      const y = Number(year) > 0 ? Number(year) : state.year;
      const o = opts || {};
      const force = !!o.force;
      const st = prefStats();
      st.diag.lastReason = String(o.cause || 'mount');
      if (!force) {
        return acquireData([y], 'mount').then((d) => {
          if (d && d.ok) return { ok: true, data: d };
          return { ok: false, error: (d && d.error) || '读取看板失败', boardList: (d && d.boardList) || null };
        });
      }
      const s = slotFor(y);
      const ctl = needRoundSignal();
      const sigOpt = ctl ? { signal: ctl } : null;
      const useCurrent = !!(boardList && boardList.length && boardId);
      const run = useCurrent
        ? api(dashboardUrl(boardId, y), sigOpt).catch(() => null).then((res) => {
            if (res && res.status === 200 && res.body) return { ok: true, id: boardId, body: res.body, boardList: null };
            return { ok: false, error: (res && res.body && res.body.error) || (res ? '看板读取失败' : '网络异常，看板读取失败') };
          })
        : fetchBoardChain(y, ctl);
      return gate(() => run).catch(() => null).then((r) => {
        if (r && r.ok) {
          const data = { ok: true, year: y, id: r.id || boardId || null, body: r.body || null, boardList: r.boardList || null, empty: !!r.empty };
          if (data.body) {
            s.data = { ok: true, year: y, id: data.id, body: data.body, boardList: data.boardList || (boardList && boardList.length ? { dashboards: boardList } : null) };
            s.at = nowMs(); s.error = null;
            preBoard = data.body;
          }
          return { ok: true, data: data };
        }
        return { ok: false, error: (r && r.error) || '读取看板失败', boardList: (r && r.boardList) || null };
      });
    }

    function applyOverview(ov, job) {
      if (!ov || ov.status !== 200 || !ov.body) {
        if (currentScopeKind() === 'year') failHeroSlots('year');
        if (job && job.seq === loadSeq && job.cause !== 'month') say((ov && ov.body && ov.body.error) || '读取年度总览失败', () => load({ cause: 'retry', force: true }));
        return;
      }
      if (state.year !== job.y) return;
      if (currentScopeKind() === 'year') {
        renderCards(ov.body.annual);                 // hero 年度卡：真值直出，不滚数字
      }
      renderLive(ov.body.live, ov.body.liveHidden);
      const st = ov.body.stats;
      if (st && st.slow) console.warn('[ledger] 聚合扫描 ' + st.aggregateScans + ' 次，超过阈值，指标层建议改为物化。');
      if (ov.body.errors && ov.body.errors.length) say('有 ' + ov.body.errors.length + ' 个公式或查找引用算不出来（详见接口返回的 errors）。');
    }

    function applyBoardResult(res, job) {
      if (job.seq !== loadSeq) return;
      if (!res || !res.ok) {
        waitEnd();
        const msg = (res && res.error) || '看板读取失败';
        if (job.had) { showBoardNote('这次刷新没成功：' + msg); setLgState('stale'); }
        else { clearOverviewSkeleton(); showBoardError(msg); }
        if (readyResolve) { try { readyResolve({ ok: false, error: msg }); } catch (_) {} readyResolve = null; }
        return;
      }
      const data = res.data || {};
      if (data.boardList) {
        boardList = data.boardList.dashboards || [];
        window.__lgDemo = data.boardList.demo || { count: 0, total: null };
      }
      if (data.empty) {
        /* 这台电脑还没配置任何看板：真实空态（非 0、非错误） */
        waitEnd();
        cancelSkeleton();
        clearBoardSkeleton();
        dropForeignSkeleton();
        boardBar.innerHTML = '';
        charts.innerHTML = '';
        clearOverviewSkeleton();
        hideOverview('empty');
        const emptyBox = emptyStateNode({ desc: '这台电脑上的账本里还没有配置任何看板。先报一笔，看板会随记录一起出现。' });
        charts.appendChild(emptyBox);
        pmSoftFade(emptyBox);
        setLgState('empty');
        if (readyResolve) { try { readyResolve(data); } catch (_) {} readyResolve = null; }
        return;
      }
      if (!data.body) {
        waitEnd();
        const msg = '看板读取失败';
        if (job.had) { showBoardNote('这次刷新没成功：' + msg); setLgState('stale'); }
        else { clearOverviewSkeleton(); showBoardError(msg); }
        if (readyResolve) { try { readyResolve({ ok: false, error: msg }); } catch (_) {} readyResolve = null; }
        return;
      }
      if (data.id && (!boardId || job.cause === 'initial' || !boardList.some((b) => b.id === boardId))) boardId = data.id;
      if (!boardId) { const fb = boardList.find((x) => String(x.name).indexOf('年度') >= 0) || boardList[0]; boardId = fb ? fb.id : null; }
      ensureScopeForBoard(boardId);
      syncBoardNavDom();
      /* 默认看板若不是年度（无『年度』看板）时，总览范围按真实看板种类对齐 */
      try {
        const _k = currentScopeKind();
        const _exp = ovSpecFor(_k, job.y, state.month);
        if ((_k === 'year' || _k === 'month') && overviewScope !== _exp.scope) loadOverview({ reason: 'scope' });
        else if ((_k === 'advance' || _k === 'none') && overviewKind !== 'none') hideOverview('scope');
      } catch (_) {}
      boardCache = { id: boardId, year: job.y, body: data.body };
      boardNoteClear();
      waitEnd();
      const sig = String(boardId || '') + '|' + JSON.stringify(data.body || null);
      if (!job.had || sig !== lastPaintSig) {
        const pm = !job.had ? 'initial' : ((job.cause === 'refresh' || job.cause === 'retry' || job.cause === 'reload') ? 'refresh' : 'local');
        paintBoard(data.body, { mode: pm });
      } else {
        /* 年份切换但响应与已画内容逐字节相同：不重绘、不重播（值没变就是没变，不伪造变化） */
        cancelSkeleton();
        setLgState('ready');
      }
      updateYearNote();
      try { boardPaintedAtMs = nowMs(); publishBoardScopeDiag(); } catch (_) {}
      scheduleTail(job.cause);
      if (readyResolve) { try { readyResolve(data); } catch (_) {} readyResolve = null; }
    }

    /* 统一重载入口（V4 总览首屏与范围隔离）：
       · 年度总账：先总览（全年 charts/pool，12 月 + 6 类卡）→ 后 paintBoard 年度指标卡；
       · 本月总账：仅当月 charts?year&month（days 按日 + 当月构成，不画年累计卡）→ 后指标卡；
       · 预支专账/其它：通用总览同步隐藏，无任何旧总览残留；
       · 各分支都走同一个 loadOverview（带 overviewSeq 守卫）与 loadSeq 守卫；旧响应/旧骨架/旧图表全部丢弃。 */
    async function load(opts) {
      clearChartSelection(document);
      const o = (opts && typeof opts === 'object') ? opts : {};
      const cause = String(o.cause || (pmPaintedOnce ? 'refresh' : 'initial'));
      const seq = ++loadSeq;
      const y = state.year;
      if (boardList && boardList.length && boardId) ensureScopeForBoard(boardId);
      const m = state.month;
      const had = boardHasContent();
      const isRefreshCause = (cause === 'refresh' || cause === 'retry' || cause === 'reload');
      const mode = !had ? 'initial' : (isRefreshCause ? 'refresh' : 'local');
      const job = { seq, cause, y, m, had, mode };
      loadJob = job;
      pmCurrentMode = mode;
      say('');
      boardNoteClear();
      wrap.classList.remove('lg-slow');
      wrap.removeAttribute('data-lg-stale');
      wrap.setAttribute('data-lg-mode', mode);
      wrap.setAttribute('data-lg-reveal', 'done');
      beginRound(y);
      waitStart(had ? 'refresh' : 'initial');
      if (!had) scheduleSkeletonSoon();
      if (currentScopeKind() === 'year' && (cards.dataset.heroScope !== String(y) || !cards.childElementCount)) showHeroSlots('year', String(y));
      updateYearNote();

      /* 1) 总览（由 board 种类决定）：先发/先落；命中内存缓存时同步绘制，不等网络 */
      const ovP = loadOverview({ reason: cause, force: isRefreshCause });
      /* 2) 年度 overview（hero 年度卡/实时列表）：仅在年度或回到全年时；月度不覆盖 monthCards */
      let annualP = null;
      if (cause !== 'month' || !m) {
        annualP = ensureOverview(y, null, 'mount', isRefreshCause || cause === 'year');
      }
      /* 3) 看板本体并行请求（月度切换且已有看板时不重画本体） */
      let boardP = null;
      if (cause !== 'month' || !had) {
        const forceBoard = !had ? (cause !== 'initial') : (isRefreshCause || cause === 'year');
        boardP = loadBoardData(y, { force: forceBoard, cause: cause });
      }
      /* DOM 顺序由布局决定；独立数据到手后立即填入各自的区域。 */
      if (annualP) {
        try {
          annualP.then((ov) => {
            if (loadSeq === seq && ov) applyOverview(ov, job);
          }, () => {});
        } catch (_) {}
      }
      if (boardP) {
        let boardRes = null;
        try { boardRes = await boardP; } catch (_) { boardRes = null; }
        if (loadSeq !== seq) return;
        if (boardRes) applyBoardResult(boardRes, job);
        else { waitEnd(); if (!had) showBoardError('看板读取失败'); }
      } else {
        try { await ovP; } catch (_) {}
        if (loadSeq !== seq) return;
        /* 月份切换且已有看板：不动年度总账看板本体/4 个年度指标；等月度总览完成后收提示 */
        setLgState('ready');
        boardPaintedAtMs = nowMs();
        publishBoardScopeDiag();

      }
      if (loadSeq !== seq) return;
      try { waitEnd(); } catch (_) {}
    }

    prev.addEventListener('click', () => { if (state.page > 1) { state.page--; openTable(state.table); } });
    next.addEventListener('click', () => { if (state.page < state.pages) { state.page++; openTable(state.table); } });

    installMobileDock();
    try { pmScrollBound.addEventListener('scroll', onBoardScrollTracking, { passive: true }); } catch (_) {}
    try { bindBoardUserScroll(); } catch (_) {}

    /* 对外句柄（V3）：reload/openTable/ready/loadData 兼容旧契约；新增 update/setActive/isActive/finishDigits/destroy/getState */
    const ready = new Promise((res) => { readyResolve = res; });
    const handle = {
      __root: root,
      reload: () => load({ cause: 'refresh', force: true }),
      openTable,
      ready,
      loadData: (year) => loadBoardData(Number(year) > 0 ? Number(year) : state.year, { force: false, cause: 'loadData' }),
      update,
      setActive,
      isActive,
      finishDigits,
      destroy,
      getState,
    };
    try { root.__lgInstance = handle; } catch (_) {}

    function update(opts) {
      const o = opts || {};
      if (o.scrollRoot !== undefined) {
        const nr = (o.scrollRoot && o.scrollRoot.nodeType === 1 && o.scrollRoot !== window && o.scrollRoot !== document) ? o.scrollRoot : null;
        if (nr !== scrollRoot) {
          scrollRoot = nr;
          try { pmScrollBound.removeEventListener('scroll', pmScheduleLazyScan); } catch (_) {}
          pmScrollBound = scrollRoot || window;
          try { pmScrollBound.addEventListener('scroll', pmScheduleLazyScan, { passive: true }); } catch (_) {}
          try { pmScrollBound.addEventListener('scroll', onBoardScrollTracking, { passive: true }); } catch (_) {}
          try { if (scrollRoot) scrollRoot.style.overflowAnchor = 'none'; } catch (_) {}
          try {
            if (dockObserver) dockObserver.disconnect();
            const pg = boardPageEl();
            if (pg && typeof MutationObserver === 'function') {
              dockObserver = new MutationObserver(() => { syncDock(); });
              dockObserver.observe(pg, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden', 'aria-current', 'data-active'] });
            }
          } catch (_) {}
          syncDock();
        }
      }
      if (Array.isArray(o.years) && o.years.length) curOpts.years = o.years.map(Number).filter(Boolean);
      if (typeof o.onYear === 'function') curOpts.onYear = o.onYear;
      if (typeof o.active === 'boolean') setActive(!!o.active);
      if (Number(o.year) > 0) {
        const ny = Number(o.year);
        if (ny !== state.year) {
          state.year = ny;
          lastKnownYear = ny;
          if (pmPaintedOnce) load({ cause: 'year' });
          else updateYearNote();
        }
      }
      return handle;
    }

    function isActive() {
      if (activeFlag === true) return true;
      if (activeFlag === false) return false;
      return pageLooksActive(boardPageEl()) === true;
    }
    function setActive(on, navigation) {
      const next = !!on;
      const was = activeFlag;
      activeFlag = next;
      try {
        if (!next) {
          /* 离开：立即收敛数字、隐藏 dock（不等任何动画结束） */
          scrollRestoreToken++;
          pendingScrollRestore = null;
          finishDigits();
          { const cur = scrollTopNow(); savedBoardScrollTop = cur > 1 ? cur : lastBoardScrollTop; }
          if (waitCtx && waitCtx.hint) { try { if (typeof waitCtx.hint.done === 'function') waitCtx.hint.done(); } catch (_) {} }
        } else {
          /* 明确切换模式时回顶；普通激活保留原来的回场行为。 */
          if (navigation && navigation.resetScroll) {
            savedBoardScrollTop = 0;
            lastBoardScrollTop = 0;
            scrollToY(0, false);
          } else if (was !== true && savedBoardScrollTop > 0) restoreBoardScroll(savedBoardScrollTop);
          try { pmScheduleLazyScan(); } catch (_) {}
          try { bindBoardUserScroll(); } catch (_) {}
        }
      } finally { try { syncDock(); } catch (_) {} }
      return activeFlag;
    }
    function getState() {
      let st = '';
      try { st = wrap.getAttribute('data-lg-state') || ''; } catch (_) {}
      const rh = activeFlag === true || (activeFlag === null && isActive());
      const scopeSnap = boardScopeSnapshot();
      return {
        state: st,
        year: state.year,
        month: state.month,
        painted: pmPaintedOnce,
        mode: pmCurrentMode,
        reveal: (function () { try { return wrap.getAttribute('data-lg-reveal') || ''; } catch (_) { return ''; } })(),
        active: !!rh,
        boardId: boardId,
        hasContent: boardHasContent(),
        syncBuilt: lastSyncBuilt,
        built: lastBuilt,
        perf: lgPaintPerf,
        /* ---- V4 只读诊断字段（不改旧字段）---- */
        boardKind: scopeSnap.boardKind,
        overviewKind: scopeSnap.overviewKind,
        overviewScope: scopeSnap.overviewScope,
        overviewState: scopeSnap.overviewState,
        overviewFromCache: scopeSnap.overviewFromCache,
        overviewPaintedAtMs: scopeSnap.overviewPaintedAtMs,
        boardPaintedAtMs: scopeSnap.boardPaintedAtMs,
      };
    }
    function destroy() {
      try { loadSeq += 1; overviewSeq += 1; try { abortPreload(); } catch (_) {} ovCacheClear(); } catch (_) {}
      try { cancelPaintJob(); } catch (_) {}
      try { finishDigits(); } catch (_) {}
      try {
        if (pmWatchTimer) { clearTimeout(pmWatchTimer); pmWatchTimer = 0; }
        if (pmSettleTimer) { clearTimeout(pmSettleTimer); pmSettleTimer = 0; }
        if (pmLazyScanRaf) { cancelAnimationFrame(pmLazyScanRaf); pmLazyScanRaf = 0; }
      } catch (_) {}
      try {
        if (dockTimer) { clearInterval(dockTimer); dockTimer = null; }
        if (dockObserver) { dockObserver.disconnect(); dockObserver = null; }
      } catch (_) {}
      try { setDockMode(false); } catch (_) {}
      try { waitEnd(); } catch (_) {}
      try { if (noteLayer && noteLayer.isConnected) noteLayer.remove(); noteLayer = null; } catch (_) {}
      try { if (pmScrollBound) pmScrollBound.removeEventListener('scroll', pmScheduleLazyScan); } catch (_) {}
      try { if (slowLayer && slowLayer.isConnected) slowLayer.remove(); } catch (_) {}
      try { if (wrap.querySelector('.lg-slow-layer')) wrap.querySelectorAll('.lg-slow-layer').forEach((x) => x.remove()); } catch (_) {}
      try { closeChartPointWithin(root); } catch (_) {}
      try { root.__lgInstance = null; } catch (_) {}
      try { root.innerHTML = ''; } catch (_) {}
      try { if (head) head.innerHTML = ''; } catch (_) {}
      activeFlag = false;
      mountedFlag = false;
      try { syncDock(); } catch (_) {}
    }

    /* meta 与首屏看板并行发起（不 await、不挡首屏）；fetchMetaOnce 与 ensureMeta 共用同一 Promise/缓存 */
    try { fetchMetaOnce(); } catch (_) {}
    load({ cause: 'initial' });
    try { window.__lgMountMs = Math.round((nowMs() - __m0) * 10) / 10; } catch (_) {}
    return handle;
  }

  /* 契约（需求 3.4）：
       LedgerPage.preload({year?, reason?}) -> Promise<{ok, data?, cached?}>
       LedgerPage.prefetchReady() -> boolean
       LedgerPage.abortPreload()  -> void
     统计在 window.__flPrefetch = { hits, misses, aborted, ms } */
  window.LedgerPage = {
    mount,
    toast: dashToast,
    preload,
    prefetchReady,
    abortPreload: () => { abortPreload(); },
    stats: prefStats,
    getState: () => { try { const r = document.getElementById('ledgerRoot'); const inst = r && r.__lgInstance; if (inst && typeof inst.getState === 'function') return inst.getState(); } catch (_) {} return null; },
    setYear: setKnownYear,
    armIntent: () => { try { armIntent(); } catch (_) {} },
    /* 账号切换/注销：清内存槽与页内引用（不落任何明文持久化），下次 mount 重新取数 */
    reset: () => {
      try {
        try { abortPreload(); } catch (_) {}
        mountedFlag = false;
        lastKnownYear = 0;
        cur = null;
        slots.clear();
        acquireWaiters.clear();
        reqq.queue.length = 0;
        preBoard = null;
        preLastBody = null;
        ovCacheClear();
      } catch (_) {}
    },
  };

  /* V3：意图预取在脚本初始化即生效（不再等 mount 内才装监听）；pointerdown/touchstart/hover 命中真实请求 */
  try { armIntent(); } catch (_) {}

  /* 独立页面（/ledger.html）里有一个 #ledgerRoot 就自动挂载；
     在现有 App（含 V3 轨道 #appShell/#trackViewport）里则由 app/TrackNav 调用 mount(root, opts) */
  const auto = document.getElementById('ledgerRoot');
  const autoInTrack = !!(auto && auto.closest && (auto.closest('.track-page') || auto.closest('#appShell') || auto.closest('#trackViewport')));
  if (auto && !document.getElementById('viewLedger') && !autoInTrack) mount(auto);
})();

/* ---- 阶段3：账本页状态与可达性 ----
   只做「状态 + 可达性」，不碰图表计算、接口、摘要卡与骨架：
     · 七态：静态 / 悬停 / 按下 / 选中 / 聚焦 / 禁用 / 加载
     · 触控热区：视觉尺寸不变，命中区补到 --tap-min(44px)
     · 键盘：补在 boardCard 里（指标卡 / 图表卡 / 文字块的 tabindex + Enter/空格）
     · 减少动效：prefers-reduced-motion 下新增过渡一律退化
   颜色只走 tokens（--brand / --surface / --border / --ring-focus / --dur-* / --tap-min），
   需要透明处才出现 rgba。单独一张表，追加在 document.head 末尾，保证按顺序压过既有规则。 */
/* [CSP 2026-12-21] 阶段3 样式已迁至 /ledger-states3.css，由 index.html 与 ledger.html 以 <link> 静态加载（原追加到 head 末尾的层叠顺序保持不变）。 */
