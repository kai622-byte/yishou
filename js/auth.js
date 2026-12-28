// Spotify 登录：Authorization Code + PKCE，纯浏览器，没有 Client Secret。
// 文档：https://developer.spotify.com/personal/documentation/web-api/concepts/authorization-code-pkce-flow

import { store, readAuthCookie, writeAuthCookie, clearAuthCookie } from './store.js';

const AUTHORIZE = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';

export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'playlist-read-private',
  'playlist-read-collaborative',
];

// 2026 年 7 月起，Spotify 的 refresh token 从授权那天算起 180 天后失效，刷新也不会延长
export const REFRESH_LIFETIME_MS = 180 * 86400 * 1000;

export class AuthError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// 回调地址 = 这个 app 所在的目录。必须和 Spotify 后台登记的 Redirect URI 一字不差。
export function redirectUri(href = location.href) {
  const u = new URL('.', href);
  u.search = '';
  u.hash = '';
  return u.href;
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomVerifier() {
  return b64url(crypto.getRandomValues(new Uint8Array(48))); // 64 个字符，规范要求 43–128
}

export async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

// 提前算好登录地址。点按钮时要立刻跳转：iOS 的主屏幕 web app 里，跳转前再等别的请求容易出问题。
export async function prepareLogin(clientId, redirect = redirectUri()) {
  const verifier = randomVerifier();
  const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const query = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirect,
    code_challenge_method: 'S256',
    code_challenge: await challengeFor(verifier),
    state,
    scope: SCOPES.join(' '),
  });
  return { url: `${AUTHORIZE}?${query}`, pending: { verifier, state, clientId, redirect, at: Date.now() } };
}

export function beginLogin(prepared) {
  store.set('pkce', prepared.pending);
  const saved = store.get('pkce');
  if (!saved || saved.state !== prepared.pending.state) return false; // 存不进去（比如无痕模式），回来时就对不上
  location.assign(prepared.url);
  return true;
}

export function getAuth() {
  let auth = store.get('auth');
  if (!auth || !auth.refreshToken) {
    const fromCookie = readAuthCookie();
    if (fromCookie) {
      auth = { ...fromCookie, accessToken: null, expiresAt: 0 };
      store.set('auth', auth);
    }
  }
  return auth && auth.refreshToken ? auth : null;
}

function saveAuth(auth) {
  store.set('auth', auth);
  writeAuthCookie(auth);
}

export function signOut() {
  const auth = store.get('auth');
  if (auth && auth.clientId) store.set('clientId', auth.clientId);
  store.del('auth');
  clearAuthCookie();
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new AuthError((data && data.error) || `http_${res.status}`, (data && data.error_description) || '');
  return data;
}

// 页面是从 Spotify 跳回来的（网址里带 ?code=...）就把登录做完。
//   none   不是回调      ok     登录成功      denied 用户点了取消
//   lost   找不到出发前存的校验码：回调落在了别的窗口（iOS 的 app 内浏览器、Safari）
//   failed Spotify 拒绝了
export async function completeLogin(search = location.search) {
  const q = new URLSearchParams(search);
  const code = q.get('code');
  const error = q.get('error');
  if (!code && !error) return { status: 'none' };
  if (error) {
    store.del('pkce');
    return { status: 'denied', error };
  }
  const pending = store.get('pkce');
  if (!pending || pending.state !== q.get('state')) return { status: getAuth() ? 'ok' : 'lost' };
  try {
    const t = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirect,
      client_id: pending.clientId,
      code_verifier: pending.verifier,
    });
    const now = Date.now();
    saveAuth({
      clientId: pending.clientId,
      accessToken: t.access_token,
      refreshToken: t.refresh_token,
      expiresAt: now + (t.expires_in || 3600) * 1000,
      authorizedAt: now,
    });
    store.del('pkce');
    return { status: 'ok' };
  } catch (e) {
    return { status: 'failed', error: [e.code, e.message].filter(Boolean).join('：') };
  }
}

const fresh = (auth) => !!auth.accessToken && auth.expiresAt - 60000 > Date.now();

async function refresh(stale) {
  const auth = getAuth(); // 拿到锁之后重新读：别的窗口可能刚刷新过
  if (!auth) throw new AuthError('signed_out');
  if (fresh(auth) && auth.accessToken !== stale) return auth.accessToken;
  try {
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: auth.refreshToken, client_id: auth.clientId });
    // 返回里不一定带新的 refresh token；带了就必须换上，旧的会作废
    saveAuth({
      ...auth,
      accessToken: t.access_token,
      refreshToken: t.refresh_token || auth.refreshToken,
      expiresAt: Date.now() + (t.expires_in || 3600) * 1000,
    });
    return t.access_token;
  } catch (e) {
    if (e instanceof AuthError && (e.code === 'invalid_grant' || e.code === 'invalid_client')) {
      signOut();
      throw new AuthError('relogin', e.message);
    }
    throw e;
  }
}

let refreshing = null;

// 拿一个能用的 access token（一小时过期，自动刷新）。stale：刚被 Spotify 拒绝的那个令牌。
export function accessToken({ stale = null } = {}) {
  const auth = getAuth();
  if (!auth) return Promise.reject(new AuthError('signed_out'));
  if (fresh(auth) && auth.accessToken !== stale) return Promise.resolve(auth.accessToken);
  if (!refreshing) {
    const run = () => refresh(stale);
    const locks = typeof navigator !== 'undefined' && navigator.locks;
    refreshing = (locks ? locks.request('yishou-refresh', run) : run()).finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}
