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
];

const TTL_MS = 30 * 60 * 1000;
let cache = { at: 0, body: null };

function stripEmoji(n) {
  return String(n || '').replace(/[\u{1F3AC}\u{1F3A5}\u{1F37F}]/gu, '').replace(/^[-—\s]+|[-—\s]+$/g, '').trim();
}
function normKey(api) {
  try {
    const u = new URL(api);
    return (u.host + u.pathname).toLowerCase().replace(/\/+$/, '');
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
  '麻豆资源', '桃花资源', '小鸡资源', '杏吧资源', '滴滴资源', '番茄资源', '越南资源',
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

function merge(lists) {
  const map = new Map();
  const bad = new Set(KNOWN_BAD.map(normKey));
  for (const { id, items } of lists) {
    for (const it of items) {
      const api = unwrap(it.api);
      if (!api || !/^https?:\/\//.test(api)) continue;
      if (/\.m3u($|\?)/.test(api)) continue; // 1.x 不支持直播 m3u
      const k = normKey(api);
      if (bad.has(k)) continue;
      const adult = isAdultSource(it.name, api, it.tags, it.isAdult);
      const prev = map.get(k);
      if (!prev) {
        map.set(k, {
          key: 'sub_' + k.replace(/[^a-z0-9]+/g, '_').slice(0, 60),
          name: stripEmoji(it.name) || k,
          api,
          detail: it.detail || null,
          adult,
          origin: id,
        });
      } else {
        if (prev.api.startsWith('http://') && api.startsWith('https://')) prev.api = api;
        if (!prev.detail && it.detail) prev.detail = it.detail;
        prev.adult = prev.adult || adult;
        if (!prev.origin.includes(id)) prev.origin += '+' + id;
      }
    }
  }
  return Array.from(map.values());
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
