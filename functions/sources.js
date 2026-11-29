// 远程订阅源聚合接口
// 数据来源：
//   1) https://raw.githubusercontent.com/ljfbin2/tv-sources/main/sources.json  （龙哥的影视源）
//   2) https://mylazily.github.io/ziyuanzhan/data/online.json
//      —— mylazily/ziyuanzhan 的产出：该 Python 项目每 2 小时拉取 ziyuanzu.com 的源列表、
//         逐个做健康检查后发布，这里直接消费其「在线源」结果，等于把该监测项目内置到后端。
//   3) 兜底：仓库内置快照 /js/sources.snapshot.json
//
// 2026-11-28 实测失效的接口会从此列表剔除（KNOWN_BAD），避免用户选到点不动的源。
const KNOWN_BAD = [
  'https://tyyszy.com/api.php/provide/vod',
  'https://zy.xmm.hk/api.php/provide/vod',
  'https://json.heimuer.xyz/api.php/provide/vod',
  'https://wolongzyw.com/api.php/provide/vod',
  'https://cjhwba.com/api.php/provide/vod',
  'https://dbzy.tv/api.php/provide/vod',
  'https://mozhuazy.com/api.php/provide/vod',
  'https://m3u8.apiyhzy.com/api.php/provide/vod',
  'https://wwzy.tv/api.php/provide/vod',
  'https://www.qiqidys.com/api.php/provide/vod',
  'https://caiji.dbzy5.com/api.php/provide/vod',
  'https://caiji.maotaizy.cc/api.php/provide/vod',
  'https://api.wwzy.tv/api.php/provide/vod',
  'https://p2100.net/api.php/provide/vod',
  'https://iptv-org.github.io/iptv/countries/cn.m3u',
  'https://raw.githubusercontent.com/YueChan/Live/main/GNTV.m3u',
  'https://api.niuniuzy.me/api.php/provide/vod/',
  'https://naixxzy.com/api.php/provide/vod/',
  'https://cj.yayazy.net/api.php/provide/vod/',
  'https://tyyszyapi.com/api.php/provide/vod/',
  'https://suonizy.net/api.php/provide/vod/',
  'https://p2100.net/api.php/provide/vod/',
  'https://www.xxibaozyw.com/api.php/provide/vod',
  'https://mtzy5.com/api.php/provide/vod/',
  'https://dbzy.tv/api.php/provide/vod/',
  'https://aosikazy.com/api.php/provide/vod/',
  'https://caiji.semaozy.net/inc/api.php',
  'https://www.xiangjiaozyw.com/api.php/provide/vod/',
  'https://dadiapi.com/api.php',
  'https://xxavs.com/api.php/provide/vod/',
  // 2026-11-28 二次实测：站点被 Cloudflare 人机校验拦截（返回 Just a moment），
  // 本站是服务端代理抓取、过不了 JS 挑战，搜索必然失败
  'https://api.wujinapi.me/api.php/provide/vod',
  'https://api.apibdzy.com/api.php/provide/vod',
  'https://lovedan.net/api.php/provide/vod',
  // 播放域名证书已于 2026-08 过期，浏览器必然拒绝连接
  'https://apilj.com/api.php/provide/vod/',
  // 播放页持续返回 502，解析不出 m3u8
  'https://api.ukuapi88.com/api.php/provide/vod',
  // 2026-11-29 用户实测：接口能搜到，但播放域名（video*.bpzy1.com 等）打不开，
  // 实际无法观看，按失效处理
  'https://www.kxgav.com/api/json.php',
  'https://www.msnii.com/api/json.php',
  'https://www.pgxdy.com/api/json.php',
  'https://www.xrbsp.com/api/json.php',
  'https://www.gdlsp.com/api/json.php',
  // 同样是 Cloudflare 人机校验（经本站代理稳定返回 403），搜索必然失败
  'https://jszyapi.com/api.php/provide/vod',
  'https://api.guangsuapi.com/api.php/provide/vod',
  // 2026-11-29 新上游带进来的源，实测结果：
  'https://www.huyaapi.com/api.php/provide/vod',   // Cloudflare 人机校验（403）
  'https://m3u8.apiyhzy.com/api.php/provide/vod',  // 边缘出口连接失败
  'https://api.wujinapi.net/api.php/provide/vod',  // 边缘出口连接失败
  'https://api.wujinapi.cc/api.php/provide/vod',   // 边缘出口连接失败
  'https://api.juliang.live/api/provide/vod',      // 边缘出口连接失败
  'https://api.niuniuzy.me/api.php/provide/vod',   // 接口返回「暂不支持搜索」
  'https://jyzyapi.com/api.php/provide/vod',       // Cloudflare 人机校验（403）；
                                                       // 同站的 /provide/vod 形态是好的，别误删
];
const UPSTREAMS = [
  {
    id: 'tv-sources',
    url: 'https://raw.githubusercontent.com/ljfbin2/tv-sources/main/sources.json',
    pick: (d) => (d && Array.isArray(d.sources) ? d.sources : []).map(s => ({
      name: s.name, api: s.url, detail: s.detail || null, tags: [], isAdult: !!s.isAdult,
    })),
  },
  {
    id: 'ziyuanzhan',
    url: 'https://mylazily.github.io/ziyuanzhan/data/online.json',
    pick: (d) => (d && Array.isArray(d.data) ? d.data : []).map(s => ({
      name: s.name, api: s.api, detail: s.link || null,
      tags: s.tags || [], isAdult: false,
    })),
  },
  {
    // 每 6 小时自动重建的 LibreTV 测活订阅：L1 验接口活性、L2 验 m3u8 真能播，
    // 死的直接剔除，属于目前质量最高的一份清单（上游自报不含成人源）。
    id: 'libretv-auto',
    url: 'https://raw.githubusercontent.com/loloshilele/libretv-sources/main/dist/libretv-sources.json',
    pick: (d) => (d && Array.isArray(d.sources) ? d.sources : []).map(s => ({
      name: s.name, api: s.url, detail: s.detail || null,
      tags: [], isAdult: !!s.isAdult,
    })),
  },
  {
    // 每日实测更新的清单：要求接口返回 code=1、列表非空且带 vod_play_url 才收录。
    id: 'libretv-daily',
    url: 'https://raw.githubusercontent.com/erxuw196/libretv-sources/main/libretv-sources.json',
    pick: (d) => (d && Array.isArray(d.sources) ? d.sources : []).map(s => ({
      name: s.name, api: s.url, detail: s.detail || null,
      tags: [], isAdult: !!s.isAdult,
    })),
  },
];

const TTL_MS = 30 * 60 * 1000;
let cache = { at: 0, body: null };

function stripEmoji(n) {
  return String(n || '').replace(/[\u{1F3AC}\u{1F3A5}\u{1F37F}]/gu, '').replace(/^[-—\s]+|[-—\s]+$/g, '').trim();
}
function normKey(api) {
  try {
    const u = new URL(api);
    // 归一化：www 前缀与重复斜杠都视作同一个接口，避免同一站点被拆成多条
    const host = u.host.replace(/^www\./, '');
    const path = u.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    return (host + path).toLowerCase();
  } catch (e) { return String(api).toLowerCase(); }
}
function unwrap(u) {
  try {
    const x = new URL(u);
    const inner = x.searchParams.get('url');
    if (inner) return decodeURIComponent(inner);
  } catch (e) {}
  return u;
}

// 成人源识别：上游标记 + 名称/域名特征（与仓库快照保持一致）
// 域名名单按 2026-11-28 实测的 CMS 分类名整理：这些站的分类全是
// 「日韩无码 / 国产自拍 / AV明星 / 伦理片 / 麻豆传媒」这类，属于纯成人片库。
const ADULT_NAMES = [
  '黑料', '老色', '黄色', '番号', '白嫖', '美少女', '搜av', '香X儿', '精品X', 'X水机', '大X子',
  'JKUN', 'Jkun', '155资源', '玉兔', '百万', 'ckzy', 'bwzy', 'av资源',
  '新极品资源', '辣椒资源', '鲨鱼资源', '百花资源', '森林资源', '乐播资源',
  '麻豆资源', '桃花资源', '小鸡资源', '杏吧资源', '滴滴资源', '番茄资源', '蕃茄资源', '越南资源',
];
const ADULT_HOSTS = [
  'jkunzyapi', 'hsckzy', 'souavzy', 'kxgav', 'msnii', 'douapi', 'pgxdy', 'xrbsp', 'gdlsp',
  'apilsbzy', 'apiyutu', 'heiliaozyapi', 'apidanaizi', 'jingpinx', '155api', 'ckzy1',
  'jipinvip1', 'apilj', 'shayuapi', 'bhziyuan', 'slapibf', 'lbapi9', '91md',
  'thzy1', 'xiaojizy', 'xingba222', 'ddapi', 'fqzy', 'vnzyz',
];
function isAdultSource(name, api, tags, flag) {
  if (flag) return true;
  if (Array.isArray(tags) && tags.some(t => /成人|黄/.test(t))) return true;
  const n = String(name || '');
  const h = String(api || '').toLowerCase();
  for (const w of ADULT_NAMES) { if (n.indexOf(w) >= 0) return true; }
  for (const w of ADULT_HOSTS) { if (h.indexOf(w) >= 0) return true; }
  return false;
}

// 只保留「能当搜索接口用」的地址：
//   - 基础地址自带查询串的（如 ?ac=list）：后面再拼 ?wd= 会拼坏
//   - 指向 m3u8 / xml 播放列表的：返回的不是 CMS JSON，搜索必然失败
//   - /from/xxx 备用格式入口的：与主接口是同一份数据，多为 XML，重复还占位
// 上游清单里混着这些条目，不筛的话它们会变成点不动的源。
function isSearchApi(api) {
  try {
    const u = new URL(api);
    if (u.search) return false;
    const p = u.pathname.toLowerCase();
    if (/\.(m3u8|m3u|xml|json)$/.test(p)) return false;
    if (p.includes('/at/m3u8') || p.includes('/at/xml') || p.includes('seaxml')) return false;
    if (p.includes('/from/')) return false;
    return true;
  } catch (e) {
    return false;
  }
}

// 上游有些源的名字是内部标识（cms_bfzy2 / csp_xml_新浪 / jinying 这种），
// 直接显示给用户不友好，这里统一清洗成可读名称。
const GENERIC_LABEL = new Set(['www', 'cj', 'caiji', 'api', 'm', 'app', 'b', 'w', 'vip', 's', 't', 'www1', 'www2', 'data', 'cdn']);
function domainLabel(host) {
  const parts = String(host || '').replace(/^www\./, '').split('.').filter(Boolean);
  for (const p of parts) {
    if (!GENERIC_LABEL.has(p.toLowerCase()) && p.length > 1) return p;
  }
  return parts[0] || '';
}
function friendlyName(name, api) {
  const raw = String(name || '').trim();
  if (!raw) return domainLabel(api) || '未命名源';
  // 先去掉上游的内部前缀，剩下的如果还是中文名就用它
  const stripped = raw.replace(/^(csp_xml|csp|cms|api|tv|xml)[_-]/i, '');
  if (stripped && stripped !== raw && /[\u4e00-\u9fa5]/.test(stripped)) return stripped;
  // 纯机器名（cms_bfzy2 这类）改用域名推导
  if (/^[a-z0-9_]+$/i.test(raw)) {
    try {
      const label = domainLabel(new URL(api).hostname);
      if (label) return label + ' 资源';
    } catch (e) { /* 忽略非法 URL */ }
  }
  return raw;
}

// 同一接口被多个上游收录时的命名规则：
//   - 上游原名含中文（人工起的名）优先于机器名派生的名字
//   - 两个都是人工名时，取描述更完整（更长）的那个
//   - 两个都是机器名时，取派生后更长的那个
function hasChinese(n) {
  return /[\u4e00-\u9fa5]/.test(String(n || ''));
}
function pickName(prev, rawName, displayName) {
  const upstreamReadable = hasChinese(rawName);
  if (prev.nameAuto && upstreamReadable) return { name: displayName, nameAuto: false };
  if (!prev.nameAuto && !upstreamReadable) return { name: prev.name, nameAuto: false };
  if (prev.nameAuto && !upstreamReadable) {
    return displayName.length > prev.name.length
      ? { name: displayName, nameAuto: true }
      : { name: prev.name, nameAuto: true };
  }
  // 两边都是人工名：取描述更完整（更长）的那个
  return displayName.length > prev.name.length
    ? { name: displayName, nameAuto: false }
    : { name: prev.name, nameAuto: false };
}

// 把地址里的重复斜杠收拾干净（/provide//vod 与 /provide/vod 是同一个接口）
function cleanApiUrl(api) {
  try {
    const u = new URL(api);
    u.pathname = u.pathname.replace(/\/{2,}/g, '/');
    return u.toString();
  } catch (e) { return api; }
}

function merge(lists) {
  const map = new Map();
  const bad = new Set(KNOWN_BAD.map(normKey));
  for (const { id, items } of lists) {
    for (const it of items) {
      const api = cleanApiUrl(unwrap(it.api));
      if (!api || !/^https?:\/\//.test(api)) continue;
      if (/\.m3u($|\?)/.test(api)) continue; // 1.x 不支持直播 m3u
      if (!isSearchApi(api)) continue;       // 非搜索接口（xml / m3u8 / 备用格式入口）
      const k = normKey(api);
      if (bad.has(k)) continue;
      const rawName = stripEmoji(String(it.name || '')).trim();
      const displayName = friendlyName(rawName, api);
      const adult = isAdultSource(displayName, api, it.tags, it.isAdult);
      const prev = map.get(k);
      if (!prev) {
        map.set(k, {
          key: 'sub_' + k.replace(/[^a-z0-9]+/g, '_').slice(0, 60),
          name: displayName || k,
          nameAuto: !hasChinese(rawName),
          api,
          detail: it.detail || null,
          adult,
          origin: id,
        });
      } else {
        if (prev.api.startsWith('http://') && api.startsWith('https://')) prev.api = api;
        if (!prev.detail && it.detail) prev.detail = it.detail;
        const picked = pickName(prev, rawName, displayName);
        prev.name = picked.name || prev.name;
        prev.nameAuto = picked.nameAuto;
        prev.adult = prev.adult || adult;
        if (!prev.origin.includes(id)) prev.origin += '+' + id;
      }
    }
  }
  const out = disambiguate(Array.from(map.values()));
  for (const s of out) delete s.nameAuto; // 内部标记不对外输出
  return out;
}

// 同名源（不同域名的同一品牌）加域名后缀区分，免得界面上两个「非凡资源」分不清
function disambiguate(list) {
  const byName = new Map();
  for (const s of list) {
    if (!byName.has(s.name)) byName.set(s.name, []);
    byName.get(s.name).push(s);
  }
  for (const [name, arr] of byName) {
    if (arr.length < 2) continue;
    for (const s of arr) {
      try {
        const label = domainLabel(new URL(s.api).hostname);
        if (label) s.name = name + '·' + label;
      } catch (e) { /* 忽略非法 URL */ }
    }
  }
  return list;
}

async function fetchUpstream(up) {
  const res = await fetch(up.url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LibreTV-Sources/1.0)', Accept: 'application/json' },
    cf: { cacheTtl: 1800, cacheEverything: true },
  });
  if (!res.ok) throw new Error(up.id + ' HTTP ' + res.status);
  return up.pick(await res.json());
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (url.searchParams.get('refresh') === '1') cache = { at: 0, body: null };

  if (cache.body && Date.now() - cache.at < TTL_MS) {
    return new Response(cache.body, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
    });
  }

  let lists = [];
  const errors = [];
  await Promise.all(UPSTREAMS.map(async (up) => {
    try { lists.push({ id: up.id, items: await fetchUpstream(up) }); }
    catch (e) { errors.push(up.id + ': ' + e.message); }
  }));

  let sources = merge(lists);
  let from = 'live';

  if (!sources.length) {
    // 上游全挂 -> 回落到仓库内置快照
    try {
      const snapUrl = new URL('/js/sources.snapshot.json', request.url);
      const snapRes = await env.ASSETS.fetch(snapUrl);
      if (snapRes.ok) {
        const snap = await snapRes.json();
        sources = (snap.sources || []).map(s => Object.assign({}, s, { origin: 'snapshot' }));
        from = 'snapshot';
      }
    } catch (e) { errors.push('snapshot: ' + e.message); }
  }

  const body = JSON.stringify({
    updated_at: new Date().toISOString(),
    count: sources.length,
    from,
    errors,
    sources,
  });

  cache = { at: Date.now(), body };
  return new Response(body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=600',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
