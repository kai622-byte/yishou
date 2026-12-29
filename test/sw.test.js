// sw.js：断网时页面还打得开。这里把它放进一个假的 Service Worker 环境里跑，钉住两件事：
// 该存的文件一个不少；永远先问网络，断网或者太慢才用存着的。真的浏览器里装不装得上，这里测不到。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const SOURCE = readFileSync(new URL('sw.js', ROOT), 'utf8');
const SITE = 'https://example.test/yishou/';

// 一个假的 Cache Storage：钥匙是完整的网址
function fakeCaches() {
  const stores = new Map();
  const urlOf = (key) => (typeof key === 'string' ? key : key.url);
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      map,
      addAll: async (requests) => {
        for (const request of requests) map.set(urlOf(request), new Response(`precached ${urlOf(request)}`));
      },
      put: async (key, response) => void map.set(urlOf(key), response),
      match: async (key) => {
        const hit = map.get(urlOf(key));
        return hit ? hit.clone() : undefined;
      },
    };
  };
  return { stores, open, keys: async () => [...stores.keys()], delete: async (name) => stores.delete(name) };
}

// 把 sw.js 装进假环境。net(request) 决定"网络"怎么回答。
function load({ net = async () => new Response('fresh'), timers = { setTimeout, clearTimeout } } = {}) {
  const handlers = {};
  const caches = fakeCaches();
  const self = {
    location: { href: `${SITE}sw.js` },
    addEventListener: (name, fn) => void (handlers[name] = fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const calls = [];
  const sandbox = {
    self,
    caches,
    URL,
    Request,
    Response,
    Promise,
    fetch: (request) => {
      calls.push(request.url);
      return net(request);
    },
    ...timers,
  };
  vm.runInNewContext(SOURCE, sandbox, { filename: 'sw.js' });
  const shell = vm.runInNewContext(`${SOURCE}\n;SHELL`, { ...sandbox, self: { ...self, addEventListener() {} } });

  // 像浏览器那样发一个事件，等它办完
  const dispatch = async (name) => {
    let done = Promise.resolve();
    handlers[name]({ waitUntil: (p) => void (done = p) });
    await done;
  };
  // 一个请求：返回 Service Worker 的回答；它不管的话返回 undefined
  const ask = (url, { mode = 'no-cors', method = 'GET' } = {}) => {
    let answer;
    handlers.fetch({ request: { url, method, mode }, respondWith: (p) => void (answer = p) });
    return answer;
  };
  return { caches, calls, shell: Array.from(shell), dispatch, ask };
}

const ok = (body) => {
  const response = new Response(body);
  Object.defineProperty(response, 'type', { value: 'basic' });
  return response;
};

test('要存的文件一个不少：页面用到的脚本、样式、图标、清单都在单子上', () => {
  const { shell } = load();
  const shipped = [
    './',
    'manifest.webmanifest',
    ...readdirSync(new URL('js/', ROOT))
      .filter((f) => f.endsWith('.js'))
      .map((f) => `js/${f}`),
    ...readdirSync(new URL('css/', ROOT))
      .filter((f) => f.endsWith('.css'))
      .map((f) => `css/${f}`),
    ...readdirSync(new URL('icons/', ROOT))
      .filter((f) => f.endsWith('.png'))
      .map((f) => `icons/${f}`),
  ];
  assert.deepEqual([...shell].sort(), shipped.sort());

  // index.html 里引用的每个本站文件也都在单子上
  const html = readFileSync(new URL('index.html', ROOT), 'utf8');
  const refs = [...html.matchAll(/(?:href|src)="([^"#?]+)"/g)].map((m) => m[1]).filter((r) => !/^[a-z]+:/i.test(r));
  assert.ok(refs.length >= 5);
  for (const ref of refs) assert.ok(shell.includes(ref), `${ref} 不在要存的单子上`);

  // 每个脚本里 import 的文件也都在
  for (const file of shell.filter((f) => f.startsWith('js/'))) {
    const code = readFileSync(new URL(file, ROOT), 'utf8');
    for (const m of code.matchAll(/from '\.\/([\w.-]+\.js)'/g)) assert.ok(shell.includes(`js/${m[1]}`), `${file} 引用的 ${m[1]} 不在单子上`);
  }
});

test('装上的时候把外壳都存下来；换版本时清掉旧的那份', async () => {
  const sw = load();
  sw.caches.stores.set('yishou-shell-v0', new Map([['old', 1]]));
  sw.caches.stores.set('someone-elses-cache', new Map());
  await sw.dispatch('install');
  const kept = sw.caches.stores.get('yishou-shell-v1');
  assert.equal(kept.size, sw.shell.length);
  assert.ok(kept.has(SITE), '页面本身');
  assert.ok(kept.has(`${SITE}js/main.js`));
  await sw.dispatch('activate');
  assert.deepEqual([...sw.caches.stores.keys()].sort(), ['someone-elses-cache', 'yishou-shell-v1'], '只清自己的旧版本');
});

test('有网：用网络给的新内容，顺手把存着的那份换成新的', async () => {
  const sw = load({ net: async () => ok('fresh') });
  await sw.dispatch('install');
  const response = await sw.ask(`${SITE}js/main.js`);
  assert.equal(await response.text(), 'fresh');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(await sw.caches.stores.get('yishou-shell-v1').get(`${SITE}js/main.js`).text(), 'fresh');
});

test('断网：用存着的。打开页面的请求不管带什么参数，给的都是同一个外壳，参数不会被存下来', async () => {
  let online = true;
  const sw = load({ net: async () => (online ? ok('fresh shell') : Promise.reject(new TypeError('offline'))) });
  await sw.dispatch('install');
  const first = await sw.ask(`${SITE}?code=SECRET&state=abc`, { mode: 'navigate' });
  assert.equal(await first.text(), 'fresh shell');
  await new Promise((resolve) => setTimeout(resolve, 0));

  online = false;
  for (const url of [SITE, `${SITE}?files`, `${SITE}?demo`, `${SITE}index.html?x=1`]) {
    const response = await sw.ask(url, { mode: 'navigate' });
    assert.equal(await response.text(), 'fresh shell', url);
  }
  assert.match(await (await sw.ask(`${SITE}css/app.css`)).text(), /precached/);
  const keys = [...sw.caches.stores.get('yishou-shell-v1').keys()];
  assert.ok(keys.every((key) => !key.includes('?') && !key.includes('SECRET')), '钥匙里没有网址参数');

  // 没存过的东西，断网时就是拿不到
  await assert.rejects(sw.ask(`${SITE}js/not-there.js`), TypeError);
});

test('网络太慢：等一会儿就先用存着的；没存过的只好接着等', async () => {
  let fire = null;
  const timers = {
    setTimeout: (fn, _ms, ...args) => {
      fire = () => fn(...args);
      return 1;
    },
    clearTimeout: () => {},
  };
  let release;
  const hung = new Promise((resolve) => {
    release = resolve;
  });
  const sw = load({ net: () => hung, timers });
  await sw.dispatch('install');
  const pending = sw.ask(`${SITE}js/ui.js`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fire(); // 等够了
  assert.match(await (await pending).text(), /precached/);

  const unknown = sw.ask(`${SITE}js/new-file.js`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  fire();
  let settled = false;
  unknown.then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, false, '没有存着的可用，接着等网络');
  release(ok('late'));
  assert.equal(await (await unknown).text(), 'late');
});

test('服务器出错（比如 503）：有存着的就用存着的，没有就把服务器的回答原样给出去', async () => {
  const sw = load({ net: async () => new Response('down', { status: 503 }) });
  await sw.dispatch('install');
  assert.match(await (await sw.ask(`${SITE}js/ui.js`)).text(), /precached/);
  const response = await sw.ask(`${SITE}js/unknown.js`);
  assert.equal(response.status, 503);
  assert.match(await (await sw.caches.open('yishou-shell-v1')).match(`${SITE}js/ui.js`).then((r) => r.text()), /precached/, '出错的回答不会盖掉存着的');
});

test('不归它管的请求不经手：别家的网址、这个目录之外的、不是读取的', async () => {
  const sw = load();
  assert.equal(sw.ask('https://api.spotify.com/v1/me/player'), undefined);
  assert.equal(sw.ask('https://js-cdn.music.apple.com/musickit/v3/musickit.js'), undefined);
  assert.equal(sw.ask('https://example.test/other-site/index.html'), undefined);
  assert.equal(sw.ask('https://example.test/yishou'), undefined, '不带斜杠的那个地址交给服务器去转');
  assert.equal(sw.ask(`${SITE}js/main.js`, { method: 'POST' }), undefined);
  assert.equal(sw.calls.length, 0);
});
