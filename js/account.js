// 账号与同步：同步码 + 用户口令
//
// 口令永远不离开浏览器：
//   - 用 PBKDF2(口令, salt) 派生 AES-GCM 256 密钥，数据加密后才上传；
//   - 服务端只拿到密文 + 口令的 SHA-256（作为 KV 键的一部分），解不开、也校验不了口令；
//   - 口令错了就取不到数据，所以口令本身就是凭证，别外传。
//
// 同步内容：观影记录 + 选中的源 + 自定义源。
// 同步时机：页面打开时拉一次、每 30 秒比对一次本地指纹有变就上传、页面切到后台时上传。
//
// 口令只放在 sessionStorage（关掉标签页就没了），同步码放 localStorage。

const ACCOUNT_CODE_KEY = 'accountCode';
const ACCOUNT_SECRET_KEY = 'accountSecret';       // sessionStorage
const ACCOUNT_ENABLED_KEY = 'accountSyncEnabled'; // localStorage
const ACCOUNT_SYNCED_KEY = 'accountLastSynced';  // localStorage: 上次同步到的远端 updated_at
const ACCOUNT_FP_KEY = 'accountLastFingerprint';
const SYNC_LOCAL_KEYS = ['viewingHistory', 'selectedAPIs', 'customAPIs'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉容易混淆的 I/O/0/1
// PBKDF2 迭代次数：100000 是通行强度（慢设备上约 0.1 秒）。
// 做成变量是为了便于自动化测试把强度调低，正常使用保持默认值即可。
let ACCOUNT_PBKDF2_ITERATIONS = 100000;

function accountB64(bytes) {
    const arr = new Uint8Array(bytes);
    let bin = '';
    for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
}

function accountUnB64(s) {
    const bin = atob(s);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
}

async function accountSha256Hex(text) {
    const data = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function accountDeriveKey(secret, saltBytes) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: saltBytes, iterations: ACCOUNT_PBKDF2_ITERATIONS, hash: 'SHA-256' },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
    );
}

async function accountEncrypt(payload, secret) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await accountDeriveKey(secret, salt);
    const data = new TextEncoder().encode(JSON.stringify(payload));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
    return { salt: accountB64(salt), iv: accountB64(iv), data: accountB64(ct) };
}

async function accountDecrypt(record, secret) {
    const key = await accountDeriveKey(secret, accountUnB64(record.salt));
    const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: accountUnB64(record.iv) },
        key,
        accountUnB64(record.data)
    );
    return JSON.parse(new TextDecoder().decode(plain));
}

// 生成同步码：16 位随机串
function accountRandomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    let out = '';
    for (let i = 0; i < 16; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    return out;
}

function accountStatus(text, tone) {
    const el = document.getElementById('accountStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'text-xs mt-2 ' + (
        tone === 'error' ? 'text-red-400' : tone === 'ok' ? 'text-green-400' : 'text-gray-500'
    );
}

function accountReadLocalPayload() {
    const payload = {};
    for (const k of SYNC_LOCAL_KEYS) {
        const v = localStorage.getItem(k);
        payload[k] = v === null ? null : v;
    }
    return payload;
}

function accountFingerprint() {
    return SYNC_LOCAL_KEYS.map((k) => localStorage.getItem(k) || '').join('');
}

// 观影记录并集：按 url 去重，保留 timestamp 大的那条；源配置直接用一方的
function accountSafeParse(json, fallback) {
    try {
        const v = JSON.parse(json);
        return Array.isArray(v) ? v : fallback;
    } catch (e) {
        return fallback;
    }
}

function accountMergePayload(local, remote) {
    const merged = {};
    merged.selectedAPIs = remote.selectedAPIs !== null && remote.selectedAPIs !== undefined ? remote.selectedAPIs : local.selectedAPIs;
    merged.customAPIs = remote.customAPIs !== null && remote.customAPIs !== undefined ? remote.customAPIs : local.customAPIs;

    const localHistory = accountSafeParse(local.viewingHistory, []);
    const remoteHistory = accountSafeParse(remote.viewingHistory, []);
    const map = new Map();
    for (const item of localHistory) if (item && item.url) map.set(item.url, item);
    for (const item of remoteHistory) {
        if (!item || !item.url) continue;
        const old = map.get(item.url);
        if (!old || (item.timestamp || 0) > (old.timestamp || 0)) map.set(item.url, item);
    }
    const mergedHistory = Array.from(map.values())
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
        .slice(0, 50);
    merged.viewingHistory = JSON.stringify(mergedHistory);
    return merged;
}

function accountApplyPayload(payload) {
    if (payload.viewingHistory !== null && payload.viewingHistory !== undefined) {
        localStorage.setItem('viewingHistory', payload.viewingHistory);
    }
    if (payload.selectedAPIs !== null && payload.selectedAPIs !== undefined) {
        localStorage.setItem('selectedAPIs', payload.selectedAPIs);
    }
    if (payload.customAPIs !== null && payload.customAPIs !== undefined) {
        localStorage.setItem('customAPIs', payload.customAPIs);
    }
    // 刷新界面上的源勾选
    try {
        if (typeof renderSourceList === 'function') renderSourceList();
        if (typeof updateSelectedApiCount === 'function') updateSelectedApiCount();
        if (typeof loadViewingHistory === 'function') loadViewingHistory();
    } catch (e) { /* 界面刷新失败不影响数据 */ }
}

// 带鉴权地访问 /account（沿用代理那套 auth + t）
async function accountUrl(path) {
    const url = '/account' + path;
    if (window.ProxyAuth && typeof window.ProxyAuth.addAuthToProxyUrl === 'function') {
        try {
            return await window.ProxyAuth.addAuthToProxyUrl(url);
        } catch (e) { /* 下面再兜底 */ }
    }
    // 兜底：直接用页面里的密码哈希
    const hash = (window.__ENV__ && window.__ENV__.PASSWORD) || '';
    return url + (url.includes('?') ? '&' : '?') + 'auth=' + encodeURIComponent(hash) + '&t=' + Date.now();
}

function accountGetSecret() {
    return sessionStorage.getItem(ACCOUNT_SECRET_KEY) || '';
}

const AccountSync = {
    isEnabled() {
        return localStorage.getItem(ACCOUNT_ENABLED_KEY) === 'true';
    },
    getCode() {
        return localStorage.getItem(ACCOUNT_CODE_KEY) || '';
    },

    generateCode() {
        const code = accountRandomCode();
        localStorage.setItem(ACCOUNT_CODE_KEY, code);
        const input = document.getElementById('accountCodeInput');
        if (input) input.value = code;
        accountStatus('已生成同步码：' + code + '（把它和口令一起给同伴）', 'ok');
        if (typeof showToast === 'function') showToast('同步码已生成', 'success');
        return code;
    },

    async enable() {
        const codeInput = document.getElementById('accountCodeInput');
        const secretInput = document.getElementById('accountSecretInput');
        const code = (codeInput ? codeInput.value : '').trim() || this.getCode();
        const secret = secretInput ? secretInput.value : '';
        if (!code) { accountStatus('请先填同步码或点「生成同步码」', 'error'); return; }
        if (secret.length < 4) { accountStatus('口令至少 4 位', 'error'); return; }
        localStorage.setItem(ACCOUNT_CODE_KEY, code);
        sessionStorage.setItem(ACCOUNT_SECRET_KEY, secret);
        localStorage.setItem(ACCOUNT_ENABLED_KEY, 'true');
        accountStatus('同步已开启，正在与云端对齐…', 'busy');
        // 先尝试从云端恢复。
        // 只有「云端确实还没有这个码的数据」才把本机数据传上去；
        // 如果是口令错/网络错，绝不能拿本机（可能是空）状态去覆盖云端已有的数据。
        const restored = await this.downloadNow(true);
        if (restored === 'empty') {
            await this.uploadNow(true);
            accountStatus('同步已开启，本机数据已上传到云端', 'ok');
        } else if (restored === 'ok') {
            accountStatus('同步已开启，已从云端恢复', 'ok');
        } else {
            accountStatus('同步已开启，但没能读取云端数据（本机数据未改动）', 'error');
        }
    },

    disable() {
        localStorage.setItem(ACCOUNT_ENABLED_KEY, 'false');
        sessionStorage.removeItem(ACCOUNT_SECRET_KEY);
        accountStatus('已停止同步（云端数据保留）', 'ok');
        if (typeof showToast === 'function') showToast('已停止同步', 'success');
    },

    async uploadNow(silent) {
        if (!this.isEnabled()) { if (!silent) accountStatus('同步未开启', 'error'); return false; }
        const secret = accountGetSecret();
        const code = this.getCode();
        if (!secret || !code) { if (!silent) accountStatus('缺少同步码或口令', 'error'); return false; }
        try {
            const hash = await accountSha256Hex(secret);
            const payload = accountReadLocalPayload();
            const enc = await accountEncrypt(payload, secret);
            const url = await accountUrl('?code=' + encodeURIComponent(code) + '&hash=' + hash);
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code, hash, salt: enc.salt, iv: enc.iv, data: enc.data }),
            });
            const out = await res.json();
            if (!res.ok || !out.success) throw new Error(out.error || ('HTTP ' + res.status));
            localStorage.setItem(ACCOUNT_SYNCED_KEY, String(out.updated_at || Date.now()));
            localStorage.setItem(ACCOUNT_FP_KEY, accountFingerprint());
            if (!silent) {
                accountStatus('已上传到云端（' + new Date().toLocaleTimeString() + '）', 'ok');
                if (typeof showToast === 'function') showToast('已上传到云端', 'success');
            }
            return true;
        } catch (e) {
            console.warn('账号同步上传失败', e);
            if (!silent) {
                accountStatus('上传失败：' + (e && e.message ? e.message : '未知错误'), 'error');
                if (typeof showToast === 'function') showToast('同步上传失败', 'error');
            }
            return false;
        }
    },

    async downloadNow(silent) {
        if (!this.isEnabled()) { if (!silent) accountStatus('同步未开启', 'error'); return 'off'; }
        const secret = accountGetSecret();
        const code = this.getCode();
        if (!secret || !code) { if (!silent) accountStatus('缺少同步码或口令', 'error'); return 'error'; }
        try {
            const hash = await accountSha256Hex(secret);
            const url = await accountUrl('?code=' + encodeURIComponent(code) + '&hash=' + hash);
            const res = await fetch(url);
            if (res.status === 404) {
                // 云端还没有这个码的数据（或口令不对）
                if (!silent) accountStatus('云端还没有数据，或同步码/口令不对', 'error');
                return 'empty';
            }
            const out = await res.json();
            if (!res.ok || !out.success) throw new Error(out.error || ('HTTP ' + res.status));
            const remote = await accountDecrypt(out.record, secret);
            const local = accountReadLocalPayload();
            const beforeFp = accountFingerprintSaved;
            const merged = accountMergePayload(local, remote);
            accountApplyPayload(merged);
            localStorage.setItem(ACCOUNT_SYNCED_KEY, String(out.record.updated_at || Date.now()));
            const afterFp = accountFingerprint();
            localStorage.setItem(ACCOUNT_FP_KEY, afterFp);
            accountFingerprintSaved = afterFp;
            if (!silent) {
                accountStatus('已从云端恢复', 'ok');
                if (typeof showToast === 'function') showToast('已从云端恢复', 'success');
            }
            // 合并后本机状态有变化（云端没有的条目）→ 回传一次，保证云端是并集
            if (afterFp !== beforeFp) await this.uploadNow(true);
            return 'ok';
        } catch (e) {
            console.warn('账号同步下载失败', e);
            if (!silent) {
                accountStatus('恢复失败：' + (e && e.message ? e.message : '未知错误'), 'error');
                if (typeof showToast === 'function') showToast('同步恢复失败', 'error');
            }
            return 'error';
        }
    },
};

// 记录上一次同步时的本地指纹，用来判断本机有没有新改动
let accountFingerprintSaved = localStorage.getItem(ACCOUNT_FP_KEY) || '';

window.AccountSync = AccountSync;

// 页面加载：把同步码填进输入框
document.addEventListener('DOMContentLoaded', function () {
    const codeInput = document.getElementById('accountCodeInput');
    if (codeInput && !codeInput.value && AccountSync.getCode()) codeInput.value = AccountSync.getCode();
    if (AccountSync.isEnabled()) {
        accountStatus('同步已开启（口令每次刷新后需重新输入）', 'busy');
        setTimeout(function () { AccountSync.downloadNow(true); }, 1500);
    } else {
        accountStatus('未开启。同步码 + 口令 = 你的账号，两样都别外传', 'idle');
    }
});

// 定时同步：本地指纹变了就上传
setInterval(function () {
    if (!AccountSync.isEnabled()) return;
    const fp = accountFingerprint();
    if (fp !== accountFingerprintSaved) AccountSync.uploadNow(true);
}, 30000);

// 切到后台时同步一次
document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') AccountSync.uploadNow(true);
});
