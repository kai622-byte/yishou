// 本地存储。另外把登录信息镜像到 cookie 里：
// iPhone "添加到主屏幕"时只会把 cookie 复制进新的 web app（iOS 17.2 起），localStorage 不会。
// 这样在 Safari 里登录好再添加到主屏幕，登录就跟过去了。

const NS = 'yishou.';
const COOKIE = 'yishou_auth'; // Spotify 的登录
const SERVICE = 'yishou_svc'; // 用的是哪家音乐服务
const AM_DEV = 'yishou_am_dev'; // Apple 的开发者令牌
const AM_MUT = 'yishou_am_mut'; // 登录 Apple Music 后拿到的 Music User Token
const COOKIE_MAX = 3800; // 一个 cookie 大约 4KB 的上限，留点余量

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

// 给一段存储加上前缀：两家音乐服务各用各的歌单设置，互不干扰
export function scoped(base, prefix) {
  return {
    get: (key, fallback = null) => base.get(prefix + key, fallback),
    set: (key, value) => base.set(prefix + key, value),
    del: (key) => base.del(prefix + key),
  };
}

const basePath = () => new URL('.', location.href).pathname;

function setCookie(name, value, days = 180) {
  const encoded = encodeURIComponent(value);
  if (encoded.length > COOKIE_MAX) return false; // 太长带不过去：装到主屏幕以后要重新登录一次
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encoded}; Max-Age=${days * 86400}; Path=${basePath()}; SameSite=Lax${secure}`;
  return true;
}

function getCookie(name) {
  try {
    const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

function delCookie(name) {
  document.cookie = `${name}=; Max-Age=0; Path=${basePath()}; SameSite=Lax`;
}

// —— 用的是哪家音乐服务（'spotify' | 'apple' | 'files'）——

export function getService() {
  const s = store.get('service') || getCookie(SERVICE);
  return s === 'spotify' || s === 'apple' || s === 'files' ? s : null;
}

export function setService(service) {
  if (service) {
    store.set('service', service);
    setCookie(SERVICE, service);
  } else {
    store.del('service');
    delCookie(SERVICE);
  }
}

// —— Apple Music 的两个令牌：{ dev, mut } ——

export function getApple() {
  let am = store.get('apple');
  if (!am || !am.dev) {
    const dev = getCookie(AM_DEV);
    if (dev) {
      am = { dev, mut: getCookie(AM_MUT) || null };
      store.set('apple', am);
    }
  }
  return am && am.dev ? am : null;
}

export function saveApple(patch) {
  const next = { ...(store.get('apple') || {}), ...patch };
  store.set('apple', next);
  if (next.dev) setCookie(AM_DEV, next.dev);
  else delCookie(AM_DEV);
  if (next.mut) setCookie(AM_MUT, next.mut);
  else delCookie(AM_MUT);
  return next;
}

export function clearApple() {
  store.del('apple');
  delCookie(AM_DEV);
  delCookie(AM_MUT);
}

// —— Spotify 的登录 ——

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
