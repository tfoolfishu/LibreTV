// functions/account.js
// 账号同步接口：同步码 + 用户口令。
//
// 设计要点：
//   - 同步码（code）是随机串，只用来定位数据；口令（secret）由用户自定，永远不离开浏览器。
//   - 客户端用 PBKDF2(口令, salt) 派生 AES-GCM 密钥，把数据加密后才上传；
//     服务端只存密文、口令的 SHA-256 和随机 salt/iv——解不开内容，也校验不了口令。
//   - KV 键：acc:<code>:<sha256(口令)>。口令不对就取不到数据（键对不上 → 404），
//     所以口令本身就是凭证，别外传。
//   - 沿用代理那套鉴权（auth + t），避免被人当成刷 KV 的写入口。
//
// KV 绑定名：LIBRETV_ACCOUNT_KV（未绑定时退回 LIBRETV_PROXY_KV 复用）。

const KEY_PREFIX = 'acc:';

function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Cache-Control': 'no-store',
        },
    });
}

async function sha256Hex(text) {
    const data = new TextEncoder().encode(text);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 与代理一致的口令鉴权：auth = sha256(站点密码)，t 为时间戳（10 分钟内有效）
async function validateAuth(request, env) {
    const url = new URL(request.url);
    const authHash = url.searchParams.get('auth');
    const timestamp = url.searchParams.get('t');
    const serverPassword = env.PASSWORD;
    if (!serverPassword || !authHash) return false;
    try {
        const expected = await sha256Hex(serverPassword);
        if (authHash !== expected) return false;
    } catch (e) {
        return false;
    }
    if (timestamp) {
        const now = Date.now();
        if (now - parseInt(timestamp, 10) > 10 * 60 * 1000) return false;
    }
    return true;
}

export async function onRequest(context) {
    const { request, env } = context;
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': '*',
            },
        });
    }

    if (!(await validateAuth(request, env))) {
        return json({ success: false, error: '账号同步未授权：请先通过站点密码验证' }, 401);
    }

    const kv = env.LIBRETV_ACCOUNT_KV || env.LIBRETV_PROXY_KV;
    if (!kv) {
        return json({ success: false, error: '服务端未绑定 KV 命名空间' }, 500);
    }

    if (request.method === 'GET') {
        const code = String(url.searchParams.get('code') || '');
        const hash = String(url.searchParams.get('hash') || '');
        if (!code || !hash) return json({ success: false, error: '缺少 code 或 hash' }, 400);
        const record = await kv.get(KEY_PREFIX + code + ':' + hash);
        if (!record) return json({ success: false, error: '同步码或口令不对' }, 404);
        try {
            return json({ success: true, record: JSON.parse(record) });
        } catch (e) {
            return json({ success: false, error: '记录已损坏' }, 500);
        }
    }

    if (request.method === 'POST') {
        let body;
        try {
            body = await request.json();
        } catch (e) {
            return json({ success: false, error: '请求体不是合法 JSON' }, 400);
        }
        const code = String(body.code || '');
        const hash = String(body.hash || '');
        if (!code || !hash) return json({ success: false, error: '缺少 code 或 hash' }, 400);
        if (!/^[A-Za-z0-9_-]{8,64}$/.test(code)) return json({ success: false, error: '同步码格式不对' }, 400);
        if (!/^[0-9a-f]{64}$/.test(hash)) return json({ success: false, error: '口令摘要格式不对' }, 400);
        if (typeof body.data !== 'string' || body.data.length > 200000) {
            return json({ success: false, error: '数据为空或过大' }, 400);
        }
        const record = {
            salt: String(body.salt || ''),
            iv: String(body.iv || ''),
            data: body.data,
            updated_at: Date.now(),
        };
        await kv.put(KEY_PREFIX + code + ':' + hash, JSON.stringify(record));
        return json({ success: true, updated_at: record.updated_at });
    }

    return json({ success: false, error: '不支持的方法' }, 405);
}
