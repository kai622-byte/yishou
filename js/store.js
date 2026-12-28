// 本地存储。另外把登录信息镜像到一个 cookie 里：
// iPhone "添加到主屏幕"时只会把 cookie 复制进新的 web app（iOS 17.2 起），localStorage 不会。
// 这样在 Safari 里登录好再添加到主屏幕，登录就跟过去了。

const NS = 'yishou.';
const COOKIE = 'yishou_auth';

export const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(NS + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(NS + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  del(key) {
    try {
      localStorage.removeItem(NS + key);
    } catch {
      /* 存储不可用时没有东西可删 */
    }
  },
};

export function memoryStore() {
  const m = new Map();
  return {
    get: (k, fallback = null) => (m.has(k) ? JSON.parse(m.get(k)) : fallback),
    set: (k, v) => (m.set(k, JSON.stringify(v)), true),
    del: (k) => void m.delete(k),
  };
}

const basePath = () => new URL('.', location.href).pathname;

export function writeAuthCookie(auth) {
  if (!auth || !auth.refreshToken) return;
  const value = btoa(JSON.stringify({ c: auth.clientId, r: auth.refreshToken, t: auth.authorizedAt || 0 }));
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${COOKIE}=${encodeURIComponent(value)}; Max-Age=${180 * 86400}; Path=${basePath()}; SameSite=Lax${secure}`;
}

export function readAuthCookie() {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=([^;]+)`));
    if (!m) return null;
    const o = JSON.parse(atob(decodeURIComponent(m[1])));
    return o && o.c && o.r ? { clientId: o.c, refreshToken: o.r, authorizedAt: o.t || 0 } : null;
  } catch {
    return null;
  }
}

export function clearAuthCookie() {
  document.cookie = `${COOKIE}=; Max-Age=0; Path=${basePath()}; SameSite=Lax`;
}
