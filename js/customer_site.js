// 本站点自定义源 + 远程订阅源加载
//
// 远程订阅源由后端 /sources 聚合（Cloudflare Pages Functions）：
//   - 龙哥的影视源 (ljfbin2/tv-sources)
//   - ziyuanzhan 的健康检查在线源 (mylazily/ziyuanzhan 的产出)
// 后端已做去重、成人源标记与 30 分钟缓存；这里只负责合并进 API_SITES 并刷新勾选框。
//
// 注意：七七资源此前在此硬编码，实测接口已无法连接，已移除；如需恢复请重新加入 CUSTOMER_SITES。

// 本地硬编码的自定义源（优先于远程同名源）
const CUSTOMER_SITES = {};

// 合并本地自定义源
if (window.extendAPISites) {
  window.extendAPISites(CUSTOMER_SITES);
}

// 远程订阅源
const SOURCES_ENDPOINT = '/sources';

// 远程源加载完成后要修正的默认源（tyyszy 接口已失效）
const REPLACED_SOURCES = { tyyszy: 'mdzy' };

function sanitizeSelected() {
  if (typeof selectedAPIs === 'undefined' || !Array.isArray(selectedAPIs)) return;
  let changed = false;
  const next = [];
  for (const key of selectedAPIs) {
    if (key.startsWith('custom_')) { next.push(key); continue; }
    if (!window.API_SITES || !window.API_SITES[key]) { changed = true; continue; }
    const repl = REPLACED_SOURCES[key];
    if (repl && window.API_SITES[repl] && !next.includes(repl)) { next.push(repl); changed = true; continue; }
    next.push(key);
  }
  if (changed) {
    selectedAPIs = next;
    try { localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs)); } catch (e) {}
  }
}

function renderSourceList() {
  sanitizeSelected();
  if (typeof initAPICheckboxes === 'function') {
    try { initAPICheckboxes(); } catch (e) { console.warn('刷新源列表失败', e); }
  }
}

// 默认启用的源：2026-11-29 实测（走本站代理、请求形状与真实搜索一致）最快的几个。
// 用 API 域名标识，而不是会随上游列表变动的 key。
// 选得少 + 选得快，搜索时就不用等最慢的那个源（前端是 Promise.all 等全部源）。
// 这批数据是用「不加任何额外参数」的请求测的——加了陌生参数的源会返回空列表，测出来是假的。
const DEFAULT_FAST_SOURCES = [
  'jyzyapi.com',          // 金鹰资源站  中位 0.4s
  'caiji.moduapi.cc',     // 魔都动漫    中位 0.5s
  'ffzy5.tv',             // 非凡影视    中位 0.6s
  'caiji.dyttzyapi.com',  // 电影天堂    中位 0.8s
  'hhzyapi.com',          // 豪华资源    中位 0.8s
  'api.xinlangapi.com',   // 新浪资源    中位 0.8s
  'huyazy.net',           // 虎牙资源站  中位 0.8s
  'api.zuidapi.com',      // 最大资源    中位 0.8s
];
// 默认源版本号：版本变化时把用户选中的源重置成上面这批（只重置一次，之后用户自己改的不受影响）
const DEFAULT_SOURCES_VERSION = 'v3';

function applyDefaultSources() {
  try {
    if (localStorage.getItem('defaultSourcesVersion') === DEFAULT_SOURCES_VERSION) return;
    if (typeof selectedAPIs === 'undefined') return;

    const picked = [];
    for (const host of DEFAULT_FAST_SOURCES) {
      const host0 = String(host).toLowerCase();
      for (const key of Object.keys(window.API_SITES || {})) {
        const site = window.API_SITES[key];
        if (!site || !site.api || site.adult) continue; // 成人源不进默认组
        try {
          const host = new URL(site.api).host.replace(/^www\./, '').toLowerCase();
          if (host === host0.replace(/^www\./, '')) { picked.push(key); break; }
        } catch (e) { /* 忽略非法 URL */ }
      }
    }
    if (!picked.length) return;

    selectedAPIs = picked;
    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
    localStorage.setItem('defaultSourcesVersion', DEFAULT_SOURCES_VERSION);
    console.log('[默认源] 已启用最快的 ' + picked.length + ' 个源');
  } catch (e) {
    console.warn('[默认源] 应用失败', e);
  }
}

async function loadRemoteSources() {
  try {
    const res = await fetch(SOURCES_ENDPOINT + '?t=' + Date.now(), {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data || !Array.isArray(data.sources) || !data.sources.length) return;

    // 归一化：忽略 http/https、www 前缀、末尾与重复斜杠差异，避免与内置源重复出现
    const normApi = (u) => {
      try {
        const x = new URL(u);
        const host = x.host.replace(/^www\./, '');
        const path = x.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
        return (host + path).toLowerCase();
      } catch (e) { return String(u).toLowerCase(); }
    };
    const existing = new Set();
    for (const key of Object.keys(window.API_SITES || {})) {
      const s = window.API_SITES[key];
      if (s && s.api) existing.add(normApi(s.api));
    }

    const map = {};
    let skipped = 0;
    for (const s of data.sources) {
      if (!s || !s.api || !s.name) continue;
      const norm = normApi(s.api);
      if (existing.has(norm)) { skipped++; continue; }
      existing.add(norm);
      const key = s.key || ('sub_' + String(s.api).replace(/[^a-z0-9]+/gi, '_').slice(-48));
      map[key] = {
        api: s.api,
        name: s.name,
        detail: s.detail || undefined,
        adult: !!s.adult,
      };
    }
    if (!Object.keys(map).length) return;
    if (window.extendAPISites) window.extendAPISites(map);
    console.log('[订阅源] 已加载 ' + Object.keys(map).length + ' 个远程源，跳过重复 ' + skipped + ' 个（来源: ' + (data.from || 'live') + '）');
    applyDefaultSources();
    renderSourceList();
  } catch (e) {
    console.warn('[订阅源] 加载失败，使用内置源:', e && e.message);
    applyDefaultSources();
  }
}

// 页面就绪后加载；DOMContentLoaded 时 app.js 会写入默认选中源，故加载完成后再做一次修正
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { loadRemoteSources(); renderSourceList(); });
} else {
  loadRemoteSources();
  renderSourceList();
}
window.addEventListener('load', () => renderSourceList());
