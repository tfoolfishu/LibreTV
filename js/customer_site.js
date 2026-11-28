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

async function loadRemoteSources() {
  try {
    const res = await fetch(SOURCES_ENDPOINT + '?t=' + Date.now(), {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data || !Array.isArray(data.sources) || !data.sources.length) return;

    // 归一化：忽略 http/https、末尾斜杠差异，避免与内置源重复出现
    const normApi = (u) => {
      try {
        const x = new URL(u);
        return (x.host + x.pathname).toLowerCase().replace(/\/+$/, '');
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
    renderSourceList();
  } catch (e) {
    console.warn('[订阅源] 加载失败，使用内置源:', e && e.message);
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
