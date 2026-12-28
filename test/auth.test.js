// 登录和 Spotify 请求这一层没法对着真的 Spotify 测，这里用假的 fetch / localStorage / cookie 把协议细节钉住。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// —— 假的浏览器环境 ——
const ls = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null),
    setItem: (k, v) => void ls.set(k, String(v)),
    removeItem: (k) => void ls.delete(k),
  },
});
const jar = new Map();
globalThis.document = {
  get cookie() {
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  },
  set cookie(str) {
    const [pair, ...attrs] = str.split('; ');
    const eq = pair.indexOf('=');
    const name = pair.slice(0, eq);
    if (attrs.some((a) => a === 'Max-Age=0')) jar.delete(name);
    else jar.set(name, pair.slice(eq + 1));
  },
};
globalThis.location = { href: 'https://family.example/yishou/', protocol: 'https:', search: '', assign: () => {} };

const calls = [];
let respond = () => ({ status: 200, body: {} });
globalThis.fetch = async (url, init = {}) => {
  const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? String(init.body) : '' };
  calls.push(call);
  const r = respond(call);
  const text = r.body == null ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: (h) => (r.headers || {})[h] ?? null },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
};

const auth = await import('../js/auth.js');
const { store } = await import('../js/store.js');
const { Spotify } = await import('../js/spotify.js');

function reset() {
  ls.clear();
  jar.clear();
  calls.length = 0;
  respond = () => ({ status: 200, body: {} });
}

const CLIENT = '0123456789abcdef0123456789abcdef';
const form = (call) => Object.fromEntries(new URLSearchParams(call.body));

test('回调地址就是 app 所在的目录，不带参数', () => {
  assert.equal(auth.redirectUri('https://u.github.io/yishou/?code=1&state=2'), 'https://u.github.io/yishou/');
  assert.equal(auth.redirectUri('https://u.github.io/yishou/index.html#x'), 'https://u.github.io/yishou/');
  assert.equal(auth.redirectUri('http://127.0.0.1:5173/?demo'), 'http://127.0.0.1:5173/');
});

test('PKCE：校验码长度合规，challenge 是它的 SHA-256', async () => {
  const v = auth.randomVerifier();
  assert.match(v, /^[A-Za-z0-9_-]{64}$/);
  assert.notEqual(v, auth.randomVerifier());
  assert.equal(await auth.challengeFor(v), createHash('sha256').update(v).digest('base64url'));
});

test('登录地址带齐参数', async () => {
  const { url, pending } = await auth.prepareLogin(CLIENT);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://accounts.spotify.com/authorize');
  const q = Object.fromEntries(u.searchParams);
  assert.equal(q.client_id, CLIENT);
  assert.equal(q.response_type, 'code');
  assert.equal(q.redirect_uri, 'https://family.example/yishou/');
  assert.equal(q.code_challenge_method, 'S256');
  assert.equal(q.code_challenge, createHash('sha256').update(pending.verifier).digest('base64url'));
  assert.equal(q.state, pending.state);
  for (const s of ['user-read-playback-state', 'user-modify-playback-state', 'playlist-read-private']) assert.ok(q.scope.split(' ').includes(s));
});

test('从 Spotify 跳回来：换到令牌，存进 localStorage 和 cookie', async () => {
  reset();
  const p = await auth.prepareLogin(CLIENT);
  assert.equal(auth.beginLogin(p), true);
  respond = () => ({ status: 200, body: { access_token: 'A1', refresh_token: 'R1', expires_in: 3600 } });

  const r = await auth.completeLogin(`?code=CODE&state=${p.pending.state}`);
  assert.deepEqual(r, { status: 'ok' });
  assert.equal(calls[0].url, 'https://accounts.spotify.com/api/token');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(form(calls[0]), {
    grant_type: 'authorization_code',
    code: 'CODE',
    redirect_uri: 'https://family.example/yishou/',
    client_id: CLIENT,
    code_verifier: p.pending.verifier,
  });
  assert.equal(calls[0].headers.Authorization, undefined, 'PKCE 不带 Client Secret');

  const saved = auth.getAuth();
  assert.equal(saved.refreshToken, 'R1');
  assert.equal(saved.clientId, CLIENT);
  assert.equal(store.get('pkce'), null);
  assert.ok(jar.has('yishou_auth'));
  assert.equal(await auth.accessToken(), 'A1');
});

test('跳回来但对不上出发时存的校验码：不发请求，报 lost；用户取消：报 denied', async () => {
  reset();
  assert.deepEqual(await auth.completeLogin(''), { status: 'none' });
  assert.deepEqual(await auth.completeLogin('?code=CODE&state=whatever'), { status: 'lost' });

  const p = await auth.prepareLogin(CLIENT);
  auth.beginLogin(p);
  assert.deepEqual(await auth.completeLogin('?code=CODE&state=not-mine'), { status: 'lost' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await auth.completeLogin('?error=access_denied&state=x'), { status: 'denied', error: 'access_denied' });
});

test('Spotify 拒绝换令牌：报 failed 并带上原因', async () => {
  reset();
  const p = await auth.prepareLogin(CLIENT);
  auth.beginLogin(p);
  respond = () => ({ status: 400, body: { error: 'invalid_client', error_description: 'Invalid client' } });
  const r = await auth.completeLogin(`?code=CODE&state=${p.pending.state}`);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /invalid_client/);
  assert.equal(auth.getAuth(), null);
});

test('添加到主屏幕后只有 cookie 跟过来：从 cookie 认领登录', async () => {
  reset();
  store.set('auth', { clientId: CLIENT, accessToken: 'A', refreshToken: 'R-safari', expiresAt: Date.now() + 3600e3, authorizedAt: 123 });
  const p = await auth.prepareLogin(CLIENT);
  auth.beginLogin(p);
  respond = () => ({ status: 200, body: { access_token: 'A1', refresh_token: 'R-safari', expires_in: 3600 } });
  await auth.completeLogin(`?code=C&state=${p.pending.state}`);
  ls.clear(); // 新装的主屏幕 app：localStorage 是空的

  const adopted = auth.getAuth();
  assert.equal(adopted.refreshToken, 'R-safari');
  assert.equal(adopted.clientId, CLIENT);
  assert.equal(adopted.accessToken, null);
  respond = () => ({ status: 200, body: { access_token: 'A2', expires_in: 3600 } });
  assert.equal(await auth.accessToken(), 'A2');
  assert.equal(form(calls.at(-1)).grant_type, 'refresh_token');
  assert.equal(form(calls.at(-1)).refresh_token, 'R-safari');
  assert.equal(form(calls.at(-1)).client_id, CLIENT);
});

test('令牌过期自动刷新：同时来的请求只刷新一次，新的 refresh token 要换上', async () => {
  reset();
  store.set('auth', { clientId: CLIENT, accessToken: 'OLD', refreshToken: 'R1', expiresAt: Date.now() - 1, authorizedAt: 1 });
  respond = () => ({ status: 200, body: { access_token: 'NEW', refresh_token: 'R2', expires_in: 3600 } });
  const [a, b, c] = await Promise.all([auth.accessToken(), auth.accessToken(), auth.accessToken()]);
  assert.deepEqual([a, b, c], ['NEW', 'NEW', 'NEW']);
  assert.equal(calls.length, 1);
  assert.equal(auth.getAuth().refreshToken, 'R2');

  // 没过期就不再请求
  assert.equal(await auth.accessToken(), 'NEW');
  assert.equal(calls.length, 1);

  // Spotify 说这个令牌不行了（401）：即使没到期也要换
  respond = () => ({ status: 200, body: { access_token: 'NEWER', expires_in: 3600 } });
  assert.equal(await auth.accessToken({ stale: 'NEW' }), 'NEWER');
  assert.equal(auth.getAuth().refreshToken, 'R2', '返回里没带新的 refresh token 就沿用旧的');
});

test('refresh token 失效（半年到期）：清掉登录，报 relogin，Client ID 留着', async () => {
  reset();
  store.set('auth', { clientId: CLIENT, accessToken: 'OLD', refreshToken: 'DEAD', expiresAt: 0, authorizedAt: 1 });
  respond = () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'Refresh token revoked' } });
  await assert.rejects(auth.accessToken(), (e) => e.code === 'relogin');
  assert.equal(auth.getAuth(), null);
  assert.equal(store.get('clientId'), CLIENT);
  assert.equal(jar.has('yishou_auth'), false);
});

// —— Spotify 请求层 ——

function api() {
  let token = 'T1';
  const refreshed = [];
  const client = new Spotify({
    token: async (o) => {
      if (o && o.stale) {
        refreshed.push(o.stale);
        token = 'T2';
      }
      return token;
    },
  });
  return { client, refreshed };
}

test('指令的地址、方法和参数', async () => {
  reset();
  const { client } = api();
  respond = () => ({ status: 204, body: null });
  await client.play({ deviceId: 'dev 1', uris: ['spotify:track:a', 'spotify:track:b'] });
  await client.enqueue('spotify:track:c');
  await client.shuffle(false, 'dev 1');
  await client.repeat('context');
  await client.pause();
  await client.next();
  await client.resume();
  await client.transfer('dev 1', false);

  const [play, queue, shuffle, repeat, pause, next, resume, transfer] = calls;
  assert.equal(play.method, 'PUT');
  assert.equal(play.url, 'https://api.spotify.com/v1/me/player/play?device_id=dev+1');
  assert.deepEqual(JSON.parse(play.body), { uris: ['spotify:track:a', 'spotify:track:b'] });
  assert.equal(play.headers.Authorization, 'Bearer T1');
  assert.equal(queue.method, 'POST');
  assert.equal(queue.url, 'https://api.spotify.com/v1/me/player/queue?uri=spotify%3Atrack%3Ac');
  assert.equal(shuffle.url, 'https://api.spotify.com/v1/me/player/shuffle?state=false&device_id=dev+1');
  assert.equal(repeat.url, 'https://api.spotify.com/v1/me/player/repeat?state=context');
  assert.equal(`${pause.method} ${pause.url}`, 'PUT https://api.spotify.com/v1/me/player/pause');
  assert.equal(`${next.method} ${next.url}`, 'POST https://api.spotify.com/v1/me/player/next');
  assert.equal(`${resume.method} ${resume.url}`, 'PUT https://api.spotify.com/v1/me/player/play');
  assert.equal(resume.body, '');
  assert.equal(`${transfer.method} ${transfer.url}`, 'PUT https://api.spotify.com/v1/me/player');
  assert.deepEqual(JSON.parse(transfer.body), { device_ids: ['dev 1'], play: false });
});

test('没有活动设备（204）时状态是 null；401 换令牌重发一次；其他错误不重发', async () => {
  reset();
  const { client, refreshed } = api();
  respond = () => ({ status: 204, body: null });
  assert.equal(await client.state(), null);
  assert.equal(calls[0].url, 'https://api.spotify.com/v1/me/player?additional_types=track%2Cepisode');

  calls.length = 0;
  respond = (c) => (c.headers.Authorization === 'Bearer T1' ? { status: 401, body: { error: { status: 401, message: 'The access token expired' } } } : { status: 204, body: null });
  await client.enqueue('spotify:track:x');
  assert.equal(calls.length, 2);
  assert.deepEqual(refreshed, ['T1']);
  assert.equal(calls[1].headers.Authorization, 'Bearer T2');

  calls.length = 0;
  respond = () => ({ status: 404, body: { error: { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' } } });
  await assert.rejects(client.next(), (e) => e.status === 404 && e.reason === 'NO_ACTIVE_DEVICE');
  assert.equal(calls.length, 1, '切歌这类指令失败后不自动重发');
});

test('错误内容：JSON、纯文本（账号不在白名单）、限流', async () => {
  reset();
  const { client } = api();
  respond = () => ({ status: 403, body: 'Check settings on https://developer.spotify.com/dashboard, the user may not be registered.' });
  await assert.rejects(client.me(), (e) => e.status === 403 && /may not be registered/.test(e.message));

  respond = () => ({ status: 403, body: { error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } } });
  await assert.rejects(client.pause(), (e) => e.status === 403 && e.reason === 'PREMIUM_REQUIRED');

  respond = () => ({ status: 429, headers: { 'Retry-After': '7' }, body: { error: { status: 429, message: 'API rate limit exceeded' } } });
  await assert.rejects(client.state(), (e) => e.status === 429 && e.retryAfter === '7');
});

test('歌单列表和歌单内容：翻页、新旧字段都认', async () => {
  reset();
  const { client } = api();
  const tr = (id) => ({ type: 'track', uri: `spotify:track:${id}`, name: `歌${id}`, duration_ms: 1000, artists: [{ name: '歌手' }], album: { images: [{ url: `img${id}`, width: 300 }] } });

  respond = (c) => {
    const u = new URL(c.url);
    if (u.searchParams.get('offset') === '0') {
      return {
        status: 200,
        body: {
          next: 'more',
          items: [
            { id: 'p1', name: '宝宝的歌', items: { total: 12 }, images: [{ url: 'cover', width: 300 }], owner: { display_name: '妈妈' } },
            { id: 'p2', name: '旧字段', tracks: { total: 3 }, images: null, owner: {} },
            null,
          ],
        },
      };
    }
    return { status: 200, body: { next: null, items: [{ id: 'p3', name: '唐诗', items: { total: 5 }, images: [] }] } };
  };
  const lists = await client.playlists();
  assert.deepEqual(lists, [
    { id: 'p1', name: '宝宝的歌', count: 12, img: 'cover', owner: '妈妈' },
    { id: 'p2', name: '旧字段', count: 3, img: '', owner: '' },
    { id: 'p3', name: '唐诗', count: 5, img: '', owner: '' },
  ]);
  assert.equal(calls[0].url, 'https://api.spotify.com/v1/me/playlists?limit=50&offset=0');
  assert.equal(calls[1].url, 'https://api.spotify.com/v1/me/playlists?limit=50&offset=50');

  calls.length = 0;
  respond = (c) => {
    const first = new URL(c.url).searchParams.get('offset') === '0';
    return first
      ? { status: 200, body: { next: 'more', items: [{ item: tr(1) }, { item: null }, { is_local: true, item: tr(9) }, { track: tr(2) }] } }
      : { status: 200, body: { next: null, items: [{ item: tr(3), track: true }] } };
  };
  const items = await client.playlistItems('p1');
  assert.deepEqual(items.map((i) => i.uri), ['spotify:track:1', 'spotify:track:2', 'spotify:track:3']);
  assert.equal(items[0].img, 'img1');
  assert.equal(calls[0].url, 'https://api.spotify.com/v1/playlists/p1/items?limit=100&offset=0&additional_types=track%2Cepisode');
  assert.equal(calls[1].url, 'https://api.spotify.com/v1/playlists/p1/items?limit=100&offset=100&additional_types=track%2Cepisode');
});
