import { sha256 } from '../js/sha256.js';

// 需要每次都重新校验的静态资源：前端脚本与样式。
// 这些文件的 URL 不含内容哈希（只有 ?v=日期），缓存太久会让浏览器继续跑旧副本，
// 表现为「按钮在、功能没了」这种静默失败——例如缓存的 app.js 里没有测速实现，
// 点击时只抛一条 ReferenceError，界面上什么都不显示。
const NO_CACHE_ASSETS = /^\/(js|css|libs)\//;

export async function onRequest(context) {
  const { request, env, next } = context;
  const response = await next();
  const contentType = response.headers.get("content-type") || "";
  const pathname = new URL(request.url).pathname;

  // 静态资源：不让浏览器/CDN 长期缓存
  if (NO_CACHE_ASSETS.test(pathname)) {
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    return new Response(response.body, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  if (contentType.includes("text/html")) {
    let html = await response.text();

    // 处理普通密码
    const password = env.PASSWORD || "";
    let passwordHash = "";
    if (password) {
      passwordHash = await sha256(password);
    }
    html = html.replace('window.__ENV__.PASSWORD = "{{PASSWORD}}";',
      `window.__ENV__.PASSWORD = "${passwordHash}";`);

    return new Response(html, {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  return response;
}
