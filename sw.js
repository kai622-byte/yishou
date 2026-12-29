// 页面的外壳（HTML、样式、脚本、图标）在这台设备上存一份：没有网的时候也打得开。
// 用得上它的只有"自己的音频文件"（歌本来就存在手机里），所以只有选了那一种才会装上它（见 js/main.js 的 keepShell）。
//
// 永远先问网络：网络给了就用新的，顺手把存着的那份换掉；断网、或者等了很久都没等到，才用存着的。
// 所以它不会把旧版本卡在手机里：有网的时候看到的总是最新的。

const CACHE = 'yishou-shell-v1';
const TIMEOUT_MS = 4000;

// 这个页面用到的每一个文件。少列一个，断网时就打不开：test/sw.test.js 会对着目录检查。
const SHELL = [
  './',
  'manifest.webmanifest',
  'css/app.css',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'js/apple.js',
  'js/auth.js',
  'js/config.js',
  'js/controller.js',
  'js/engine.js',
  'js/filedb.js',
  'js/files.js',
  'js/main.js',
  'js/mock.js',
  'js/spotify.js',
  'js/store.js',
  'js/tags.js',
  'js/ui.js',
];

const scope = new URL('./', self.location.href); // sw.js 所在的目录：只管这里面的东西

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // cache: 'reload'：存的这一份直接向服务器要，不拿浏览器手上可能过时的
      .then((cache) => cache.addAll(SHELL.map((path) => new Request(new URL(path, scope).href, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('yishou-shell-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// 存的时候用什么当钥匙。打开页面的请求不管带着什么参数（?files、?demo、登录回来带的 ?code=…），要的都是同一个外壳；
// 参数不进钥匙，也就不会被存下来。
function keyOf(request, url) {
  return request.mode === 'navigate' ? scope.href : url.origin + url.pathname;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return; // 别家的请求（Spotify、Apple）不经手
  event.respondWith(networkFirst(request, keyOf(request, url)));
});

async function networkFirst(request, key) {
  const cache = await caches.open(CACHE);
  const network = fetch(request).then((response) => {
    // 只存自己网站上正常给出来的内容；被转到别处去的不存（那种内容不能拿来回答"打开页面"的请求）
    if (response && response.ok && response.type === 'basic' && !response.redirected) cache.put(key, response.clone()).catch(() => {});
    return response;
  });
  network.catch(() => {}); // 下面可能已经不等它了，失败了也不用再报一遍

  let timer = 0;
  const slow = new Promise((resolve) => {
    timer = setTimeout(resolve, TIMEOUT_MS, null);
  });
  let response = null;
  try {
    response = await Promise.race([network, slow]);
  } catch {
    response = null; // 断网
  }
  clearTimeout(timer);

  // 正常的回答直接用。服务器要把人转到别处去（opaqueredirect）也照办。
  if (response && (response.ok || response.type === 'opaqueredirect')) return response;
  const kept = await cache.match(key);
  if (kept) return kept;
  return response || network; // 没存过：只能接着等网络（等不到就是打不开）
}
