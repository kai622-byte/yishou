import { CLIENT_ID } from './config.js';
import * as auth from './auth.js';
import { store, memoryStore, scoped, getService, setService, getApple, saveApple } from './store.js';
import { Spotify } from './spotify.js';
import { MockSpotify, demoCatalog } from './mock.js';
import * as apple from './apple.js';
import { openDb } from './filedb.js';
import { EMOJI, LISTS, LocalFiles, makeProbe, shrinkImage } from './files.js';
import { Controller, explain } from './controller.js';
import * as ui from './ui.js';

const params = new URLSearchParams(location.search);
const UA = navigator.userAgent;
const DEMO = params.has('demo');
const IOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
// iPhone 上别的 app 自带的浏览器（微信之类）没有“添加到主屏幕”，第三方浏览器装出来的也带不走登录。
// 这些浏览器的 UA 要么没有 Safari/，要么带着自己的标记。
const IOS_NOT_SAFARI = IOS && !STANDALONE && (!/Safari\//.test(UA) || /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|MicroMessenger|QQ\/|Weibo|DingTalk|AlipayClient|Line\/|FBAN|FBAV|Instagram/i.test(UA));
// 页面开在手机还是电脑上：只找到一台设备时，用来判断它是不是眼前这台
const HERE = IOS || /Android|Mobi/.test(UA) ? 'mobile' : 'desktop';
const SITE = auth.redirectUri(); // 这个 app 所在的目录，不带 ? 和 #
const LIB_MAX_AGE_MS = 5 * 60_000;

let ctl = null;
let kid = null;
let screen = '';
let starting = false;
let pollTimer = 0;
let ticker = 0;
let routeSeq = 0; // 每换一次画面加一：等网络的那一步回来时，发现画面已经换了就不再插手
let am = null; // 连上 Apple Music 以后：{ api }
let amPending = null;
let lf = null; // 自己的音频文件，打开存储以后：{ api }
let lfPending = null;
let metaFor = '';
let shellAsked = false;
let libFresh = false; // 这次打开页面以后读过歌单没有
let libTriedAt = 0;
let subChecked = false;
let wake = null;
let wakeBusy = false;

// 现在用的是哪家：'demo' | 'spotify' | 'apple' | 'files' | null（还没选）
function service() {
  if (DEMO) return 'demo';
  return getService() || (auth.getAuth() ? 'spotify' : getApple() ? 'apple' : null);
}

function makeController(svc) {
  let c;
  if (svc === 'demo') {
    c = new Controller({ api: new MockSpotify({ catalog: demoCatalog(2) }), storage: memoryStore() });
  } else if (svc === 'apple') {
    c = new Controller({ api: am.api, storage: scoped(store, 'apple.'), here: HERE });
    am.api.recall([...c.lib.songs, ...c.lib.poems]);
  } else if (svc === 'files') {
    c = new Controller({ api: lf.api, storage: scoped(store, 'files.'), here: HERE });
  } else {
    c = new Controller({ api: new Spotify({ token: (o) => auth.accessToken(o) }), storage: store, here: HERE });
  }
  c.subscribe(onChange);
  return c;
}

function onChange() {
  syncWake();
  if (screen === 'kid') {
    if (!ctl.session || !ctl.session.active) showHome();
    else renderKid();
  } else if (screen === 'home') {
    showHome();
  }
}

// —— 路由 ——

function route() {
  stopLoops();
  routeSeq += 1;
  const svc = service();
  ui.setService(svc);
  if (!svc) return showService();
  if (svc === 'files') return routeFiles(routeSeq);
  return svc === 'apple' ? routeApple(routeSeq) : routeSpotify();
}

const onFiles = () => !!(lf && ctl && ctl.api === lf.api);

// 已经连上了：该去哪个画面
function enter() {
  if (ctl.session && ctl.session.active) return showKid();
  if (!ctl.cfg.songs) return onFiles() ? showLibrary('songs') : chooseSongs(false);
  return showHome();
}

const needsInstall = () => IOS && !STANDALONE && !store.get('browserOk');

function showInstall(url, files = false) {
  screen = 'install';
  ui.mount(
    ui.installScreen({
      notSafari: IOS_NOT_SAFARI,
      url,
      files,
      onUseHere: () => {
        store.set('browserOk', true);
        route();
      },
    }),
  );
}

// canGoBack：已经在用一家了，只是来看看别的；不换就原样回去
function showService(canGoBack = false) {
  screen = 'service';
  const current = canGoBack ? service() : null;
  const choose = (svc) => async () => {
    if (svc !== current) {
      routeSeq += 1;
      if (lf) lf.api.stopPreview();
      if (ctl) await ctl.end(); // 换一家：把正在放的停掉
      ctl = null;
      kid = null;
      setService(svc);
    }
    route();
  };
  ui.mount(
    ui.serviceScreen({
      notSafari: IOS_NOT_SAFARI,
      url: location.href,
      current,
      onFiles: choose('files'),
      onApple: choose('apple'),
      onSpotify: choose('spotify'),
      onBack: canGoBack ? route : null,
      demoHref: '?demo',
    }),
  );
}

function switchService() {
  routeSeq += 1;
  stopLoops();
  showService(!!service());
}

// —— Spotify ——

function routeSpotify() {
  if (!auth.getAuth()) return showConnect();
  if (needsInstall()) return showInstall(`${SITE}?client_id=${auth.getAuth().clientId}`);
  if (!ctl) ctl = makeController('spotify');
  return enter();
}

const NOTICES = {
  lost: {
    title: '登录结果没有送回这个页面',
    body: IOS
      ? 'iPhone 有时会把 Spotify 的登录页开在一个独立的小窗口里。点左上角的“完成”关掉它，然后改走这条路：用 Safari 打开这个网址，在 Safari 里连接 Spotify，再“添加到主屏幕”（旧图标先删掉）。'
      : '请再点一次“连接 Spotify”。',
  },
  denied: { title: '没有授权', body: '你在 Spotify 的页面上点了取消。需要同意才能遥控播放。' },
  failed: { title: 'Spotify 没有通过这次登录', body: '检查 Client ID 和 Redirect URI 是否和 Spotify 后台里的一字不差。' },
};

function showConnect(status, detail) {
  screen = 'connect';
  const base = status && NOTICES[status];
  // 别人准备好的链接（?client_id=…）优先：收到链接的人只需要点“连接 Spotify”
  const saved = (params.get('client_id') || (store.get('auth') || {}).clientId || store.get('clientId') || CLIENT_ID || '').trim();
  ui.mount(
    ui.connectScreen({
      clientId: saved,
      // Client ID 已经有了就只留一个按钮；上次登录没通过的话，把步骤摆出来方便核对
      simple: /^[0-9a-f]{32}$/i.test(saved) && status !== 'failed',
      notSafari: IOS_NOT_SAFARI,
      redirect: SITE,
      notice: base && { title: base.title, body: detail ? `${base.body}（${detail}）` : base.body },
      prepare: (id) => auth.prepareLogin(id),
      begin: (prepared) => {
        store.set('clientId', prepared.pending.clientId);
        return auth.beginLogin(prepared);
      },
      demoHref: '?demo',
      onSwitch: switchService,
    }),
  );
}

// —— Apple Music ——

const tokenLink = (dev) => `${SITE}#am=${dev}`;

function checkToken(token) {
  const info = apple.tokenInfo(token);
  return { status: apple.tokenStatus(token, { origin: location.origin }), until: info ? new Date(info.exp * 1000) : null, origins: info ? info.origins : [] };
}

function connectApple(saved) {
  if (!amPending) {
    amPending = apple.connect({ developerToken: saved.dev, userToken: saved.mut || null }).then(({ MusicKit, music }) => ({
      api: new apple.AppleMusic({ MusicKit, music, here: HERE, onChange: onPlayerEvent, onProblem: onPlayerProblem, onAuth: keepUserToken }),
    }));
    amPending.catch(() => {
      amPending = null; // 没连上，下次可以重来
    });
  }
  return amPending;
}

async function routeApple(mine) {
  const saved = getApple();
  const status = saved ? apple.tokenStatus(saved.dev, { origin: location.origin }) : 'none';
  if (status !== 'ok') return showApple('token', { notice: status });
  if (!am) {
    showApple('loading');
    try {
      am = await connectApple(saved);
    } catch (e) {
      if (mine === routeSeq) showApple('failed', { problem: explain(e) });
      return undefined;
    }
    if (mine !== routeSeq) return undefined;
  }
  if (!am.api.authorized) return showApple('signin');
  keepUserToken();
  if (needsInstall()) return showInstall(tokenLink(saved.dev));
  if (!ctl) ctl = makeController('apple');
  checkSubscription();
  return enter();
}

// stage：'loading' | 'failed' | 'token' | 'signin'
function showApple(stage, extra = {}) {
  screen = 'apple';
  const saved = getApple();
  const info = saved ? apple.tokenInfo(saved.dev) : null;
  ui.mount(
    ui.appleScreen({
      stage,
      notSafari: IOS_NOT_SAFARI,
      standalone: STANDALONE,
      // 给人复制到 Safari 里打开的网址：已经有令牌就带上，对方不用再找一遍链接
      url: saved && stage !== 'token' ? tokenLink(saved.dev) : location.href,
      origin: location.origin,
      until: info ? new Date(info.exp * 1000) : null,
      check: checkToken,
      onToken: (token) => {
        saveApple({ dev: token });
        setService('apple');
        location.replace(SITE); // 重新载入：Apple 的播放器要用新令牌重新配置
      },
      onSignIn: signInApple,
      onRetry: () => location.reload(),
      onReplace: replaceToken,
      onBack: extra.canGoBack ? route : null,
      onSwitch: switchService,
      demoHref: stage === 'token' && !extra.replacing ? '?demo' : null,
      ...extra,
    }),
  );
}

// 换一个令牌（快到期了，或者 Apple 不认了）。有“返回”：旧的还能用的话可以不换。
function replaceToken() {
  routeSeq += 1;
  stopLoops();
  showApple('token', { replacing: true, canGoBack: true });
}

// 在点击里直接调用（见 ui.js）：Apple 的登录窗口是弹出来的
function signInApple() {
  return am.api.authorize().then((token) => {
    if (!token) return false;
    saveApple({ mut: token });
    route();
    return true;
  });
}

// 登录拿到的 Music User Token 存一份（连同 cookie）：添加到主屏幕以后靠它把登录带过去。
// 只存不删：Apple 那边一时说“没登录”不等于真的失效了，删不删由家长点“退出登录”决定。
function keepUserToken() {
  if (!am || !am.api.authorized) return;
  const mut = am.api.userToken;
  const saved = getApple();
  if (mut && saved && saved.mut !== mut) saveApple({ mut });
}

// 登录的账户有没有订阅：问得出来“没有”才提醒，问不出来就不吓人
function checkSubscription() {
  if (subChecked) return;
  subChecked = true;
  am.api.hasSubscription().then((yes) => {
    if (yes === false && ctl && ctl.api.local && !ctl.problem) ctl.fail(Object.assign(new Error('apple-subscription'), { code: 'apple-subscription' }));
  });
}

// 播放器就在页面里：换歌、停下来，它会主动说
function onPlayerEvent() {
  if (!ctl || !ctl.api.local) return;
  if (onFiles()) nowPlayingInfo();
  if (screen === 'kid') ctl.poll().then(schedulePoll);
}

// 放着放着出了错。正在“开始 / 点歌”的那一步自己会报，这里不抢；只放得出试听不是哪一步的错，照报。
function onPlayerProblem(e) {
  if (!ctl || !ctl.api.local) return;
  if (onFiles() && e.uri) fileTrouble(e);
  if (!ctl.session || !ctl.session.active) return;
  if (ctl.busy && e.code !== 'apple-preview') return;
  ctl.fail(e);
}

// 在页面里放歌时，“开始”那一下来不及先读歌单（要等网络），所以回到首页时在后台读一次，让新加的歌进来。
// 自己的文件不用：歌单就在手机上，每次改动都当场读过了。
function refreshLibrary() {
  if (!ctl || !am || ctl.api !== am.api || screen !== 'home' || starting || !ctl.cfg.songs) return;
  const now = Date.now();
  if ((libFresh && now - (ctl.lib.at || 0) < LIB_MAX_AGE_MS) || now - libTriedAt < 30_000) return;
  libTriedAt = now;
  const c = ctl;
  c.loadLibrary().then(
    () => {
      libFresh = true;
    },
    (e) => {
      // 断网不打扰；令牌、登录、歌单空了这些，趁家长还在首页说出来
      if (c === ctl && screen === 'home' && explain(e).kind !== 'network') c.fail(e);
    },
  );
}

// 歌是这个页面自己放的时候，屏幕一锁就接不上下一首：小孩在听的时候尽量让屏幕亮着
async function syncWake() {
  if (!('wakeLock' in navigator) || wakeBusy) return;
  const want = !!(ctl && ctl.api.local && screen === 'kid' && ctl.session && ctl.session.active && !ctl.session.done && !document.hidden);
  if (want === !!wake) return;
  wakeBusy = true;
  try {
    if (want) {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => {
        if (wake === lock) wake = null;
      });
      wake = lock;
    } else {
      const lock = wake;
      wake = null;
      await lock.release();
    }
  } catch {
    /* 省电模式之类的情况下系统会拒绝：那就靠家长把自动锁定关掉 */
  }
  wakeBusy = false;
}

// —— 自己的音频文件 ——

function connectFiles() {
  if (!lfPending) {
    lfPending = (async () => {
      const db = await openDb();
      apple.guardMediaSession(); // 锁屏上的“上一首 / 下一首 / 拖进度”按了没用
      const api = new LocalFiles({ db, audio: new Audio(), aux: new Audio(), probe: makeProbe(), thumb: shrinkImage, here: HERE, onChange: onPlayerEvent, onProblem: onPlayerProblem });
      await api.refresh();
      return { api };
    })();
    lfPending.catch(() => {
      lfPending = null; // 没打开，下次可以重来
    });
  }
  return lfPending;
}

async function routeFiles(mine) {
  // 先装到主屏幕再加歌：歌是存在主屏幕那个图标里的，在 Safari 里加的带不过去
  if (needsInstall()) return showInstall(`${SITE}?files`, true);
  keepShell();
  if (!lf) {
    showFiles('loading');
    try {
      lf = await connectFiles();
    } catch (e) {
      if (mine === routeSeq) showFiles('failed', explain(e));
      return undefined;
    }
    if (mine !== routeSeq) return undefined;
  }
  if (!ctl) {
    ctl = makeController('files');
    await syncLibrary();
    if (mine !== routeSeq) return undefined;
  }
  return enter();
}

function showFiles(stage, problem = null) {
  screen = 'files';
  ui.mount(ui.filesScreen({ stage, problem, onRetry: route, onSwitch: switchService }));
}

// 自己的音频文件不靠网络放歌：把页面本身也存一份（sw.js），没有网的时候照样打得开
function keepShell() {
  if (shellAsked || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  shellAsked = true;
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// 歌单变了（加了、删了、挪了、改了名、有一首放不出来了）：让规则那一层重新认一遍
async function syncLibrary() {
  const c = ctl;
  const api = lf.api;
  const songs = api.usable('songs').length;
  const poems = api.usable('poems').length;
  const patch = {};
  if (!!c.cfg.songs !== songs > 0) patch.songs = songs ? { id: 'songs', name: LISTS.songs } : null;
  if (!!c.cfg.poems !== poems > 0) {
    patch.poems = poems ? { id: 'poems', name: LISTS.poems } : null;
    if (poems) patch.poemsOn = true; // 刚加了唐诗：就是想听，直接打开
  }
  if (Object.keys(patch).length) c.setConfig(patch);
  if (!songs) {
    c.clearLibrary();
    if (c.session) await c.end(); // 没有歌了，这一轮进行不下去
    return;
  }
  try {
    await c.loadLibrary();
    if (c.problem && c.problem.kind === 'empty') c.clearProblem();
  } catch (e) {
    c.fail(e);
  }
  warmShelf();
}

// 把摆出来的那几首提前读进内存：点下去的那一刻不用等，直接出声
function warmShelf() {
  if (!onFiles()) return;
  lf.api.warm([...ctl.shelf(), ...(ctl.cfg.poemsOn ? ctl.lib.poems : [])].map((it) => it.uri));
}

const shelfKey = () => ctl.shelf().map((it) => it.uri).join('|');

// 有一首放不出来：小孩要是点了它，把“已选”撤掉；它要是被标成放不出来了，格子里就不再摆它
function fileTrouble(e) {
  const c = ctl;
  const before = shelfKey();
  c.unpick(e.uri);
  syncLibrary().then(() => {
    if (c === ctl && screen === 'kid' && c.session && c.session.active && shelfKey() !== before) showKid();
  });
}

// 锁屏和控制中心上显示歌名（不设的话显示的是一串没有意义的地址）
function nowPlayingInfo() {
  if (!('mediaSession' in navigator) || typeof MediaMetadata !== 'function') return;
  const cur = lf.api.cur;
  const row = cur ? lf.api.byId.get(String(cur.uri).replace(/^file:/, '')) : null;
  const key = row ? `${row.id}|${row.name}` : '';
  if (key === metaFor) return;
  metaFor = key;
  try {
    navigator.mediaSession.metadata = row
      ? new MediaMetadata({ title: row.name, artist: '一首一首', artwork: [{ src: new URL('icons/icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] })
      : null;
  } catch {
    /* 没有也不影响放歌 */
  }
}

const rowInfo = (row, shelf) => ({ id: row.id, name: row.name, img: lf.api.imgOf(row), dur: row.dur, size: row.size, broken: !!row.broken, shelf: !!shelf && shelf.has(`file:${row.id}`) });

function showLibrary(list, extra = {}) {
  const again = screen === `library:${list}`;
  stopLoops();
  kid = null;
  screen = `library:${list}`;
  const api = lf.api;
  const shelf = list === 'songs' ? new Set(ctl.shelf().map((it) => it.uri)) : null;
  ui.mount(
    ui.libraryScreen({
      list,
      ios: IOS,
      rows: api.list(list).map((row) => rowInfo(row, shelf)),
      total: { count: api.rows.length, bytes: api.totalBytes() },
      volatile: IOS && !STANDALONE,
      onBack: () => {
        api.stopPreview();
        showHome();
      },
      onBless: () => api.probe.bless(),
      onAdd: (files, say) => addFiles(list, files, say),
      onPreview: (id, onStop) => previewSong(id, onStop),
      onStopPreview: () => api.stopPreview(),
      onMove: (id, delta) => moveSong(list, id, delta),
      onEdit: (id) => openEditor(list, id),
      ...extra,
    }),
    { keep: again },
  );
}

async function addFiles(list, files, say) {
  const api = lf.api;
  api.stopPreview();
  let res;
  try {
    res = await api.importFiles(files, { list, onProgress: (i, n, name) => say(i < n ? `正在加第 ${i + 1} 个，共 ${n} 个：${name}` : '快好了…') });
  } catch {
    res = { added: [], skipped: files.map((f) => ({ name: f.name, why: 'storage' })), stopped: 'storage' };
  }
  // 请浏览器别清这里存的东西（装到主屏幕以后一般都会答应）
  if (res.added.length && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  await syncLibrary();
  if (screen !== `library:${list}`) return;
  showLibrary(list, {
    report: { added: res.added.length, broken: res.added.filter((r) => r.broken).map((r) => r.name), skipped: res.skipped, other: LISTS[list === 'songs' ? 'poems' : 'songs'] },
  });
}

// 在点击里直接调用（试听的声音要在点击的当下发出）。返回 { ok, row, text }
function previewSong(id, onStop) {
  const api = lf.api;
  const was = !!(api.byId.get(id) || {}).broken;
  const done = (ok, text) => {
    const row = api.byId.get(id);
    if (row && !!row.broken !== was) syncLibrary(); // 放得出来 / 放不出来变了：给小孩的歌单跟着变
    return { ok, text, row: row ? rowInfo(row, null) : null };
  };
  return api.preview(id, { onStop }).then(
    (ok) => done(ok, ''),
    (e) => done(false, ui.problemSentence(explain(e))),
  );
}

async function moveSong(list, id, delta) {
  lf.api.stopPreview();
  try {
    await lf.api.move(id, delta);
  } catch (e) {
    return showLibrary(list, { notice: ui.problemSentence(explain(e)) });
  }
  await syncLibrary();
  return showLibrary(list);
}

function openEditor(list, id, notice = '') {
  const api = lf.api;
  const row = api.byId.get(id);
  if (!row) return;
  // 改完重画歌单，再把这一首重新打开
  const run = async (work) => {
    let text = '';
    try {
      await work();
    } catch (e) {
      text = ui.problemSentence(explain(e));
    }
    await syncLibrary();
    if (screen !== `library:${list}`) return;
    showLibrary(list);
    openEditor(list, id, text);
  };
  const art = row.art || {};
  ui.overlay(
    ui.songEditor({
      row: { id, name: row.name, img: api.imgOf(row), broken: !!row.broken, emoji: art.kind === 'emoji' ? art.emoji : '', canRestore: !!row.hasCover && !(art.kind === 'image' && art.from === 'cover') },
      emojis: EMOJI,
      notice,
      onRename: (name) => run(() => api.rename(id, name)),
      onPhoto: (file) => run(() => api.setPhoto(id, file)),
      onEmoji: (emoji) => run(() => api.setEmoji(id, emoji)),
      onCover: () => run(() => api.restoreCover(id)),
      onPreview: (onStop) => previewSong(id, onStop),
      onStopPreview: () => api.stopPreview(),
      onDelete: async () => {
        let text = '';
        try {
          await api.remove(id);
        } catch (e) {
          text = ui.problemSentence(explain(e));
        }
        await syncLibrary();
        if (screen === `library:${list}`) showLibrary(list, { notice: text });
      },
    }),
    { top: true, onClose: () => api.stopPreview() },
  );
}

// —— 选歌单 ——

function chooseSongs(canGoBack) {
  screen = 'choose';
  const local = !!ctl.api.local;
  ui.mount(
    ui.chooserScreen({
      title: '小孩听哪个歌单？',
      hint: local
        ? '这里列的是登录的那个 Apple 账户资料库里的歌单。在那个账户的 Apple Music 里建一个歌单，把小孩的歌加进去（“设置 → 音乐 → 同步资料库”要开着），再点“重新读取”。'
        : '在 Spotify 里把小孩的歌放进一个歌单，然后在这里选它。',
      load: () => ctl.api.playlists(),
      toProblem: explain,
      onBack: canGoBack && showHome,
      onPick: (p) => {
        ctl.setConfig({ songs: { id: p.id, name: p.name } });
        afterConfig();
      },
    }),
  );
}

function choosePoems() {
  screen = 'choose';
  ui.mount(
    ui.chooserScreen({
      title: '唐诗放在哪个歌单？',
      hint: '单独建一个只放唐诗的歌单。打开以后，每首歌唱完会念一首。',
      load: async () => (await ctl.api.playlists()).filter((p) => p.id !== ctl.cfg.songs.id),
      toProblem: explain,
      onBack: showHome,
      skipLabel: '不用唐诗',
      onSkip: () => {
        ctl.setConfig({ poems: null });
        afterConfig();
      },
      onPick: (p) => {
        ctl.setConfig({ poems: { id: p.id, name: p.name }, poemsOn: true });
        afterConfig();
      },
    }),
  );
}

async function afterConfig() {
  starting = true;
  showHome();
  try {
    await ctl.loadLibrary();
    libFresh = true;
    ctl.clearProblem();
  } catch (e) {
    ctl.fail(e);
  }
  starting = false;
  showHome();
}

// —— 家长首页 ——

function showHome() {
  const again = screen === 'home';
  stopLoops();
  kid = null;
  screen = 'home';
  const svc = service();
  const a = svc === 'spotify' ? auth.getAuth() : null;
  const saved = svc === 'apple' ? getApple() : null;
  const info = saved ? apple.tokenInfo(saved.dev) : null;
  const files = onFiles();
  ui.mount(
    ui.homeScreen({
      demo: DEMO,
      local: !!ctl.api.local,
      files,
      broken: files ? lf.api.rows.filter((r) => r.broken).length : 0,
      cfg: ctl.cfg,
      lib: ctl.lib,
      busy: starting,
      problem: ctl.problem,
      expiresOn: a && a.authorizedAt ? new Date(a.authorizedAt + auth.REFRESH_LIFETIME_MS) : null,
      tokenUntil: info ? new Date(info.exp * 1000) : null,
      onStart: startSession,
      onSongs: files ? () => showLibrary('songs') : () => chooseSongs(true),
      onPoems: files ? () => showLibrary('poems') : choosePoems,
      onSet: (patch) => ctl.setConfig(patch),
      onChooseDevice: chooseDevice,
      realHref: location.pathname,
      onSignOut: signOut,
      onSwitch: switchService,
      onReplaceToken: svc === 'apple' ? replaceToken : null,
      problemActions: problemActions(),
    }),
    { keep: again },
  );
  syncWake();
  refreshLibrary();
  warmShelf();
}

async function signOut() {
  routeSeq += 1;
  const local = !!(ctl && ctl.api.local);
  if (ctl) await ctl.end();
  if (local) {
    await am.api.signOut();
    saveApple({ mut: null });
  } else {
    auth.signOut();
  }
  ctl = null;
  route();
}

// 从点击里直接调用，中间不等别的（见 startLocal）
function startSession() {
  if (starting || !ctl) return undefined;
  return ctl.api.local ? startLocal() : startRemote();
}

// 播放器就在页面里：iPhone 只认点击当下发出的“播放”，所以“开始”是点击里的第一件事，歌单用上次读好的
async function startLocal() {
  starting = true;
  const pending = ctl.start();
  showHome();
  const result = await pending;
  starting = false;
  if (result !== 'started') return showHome();
  return showKid();
}

async function startRemote() {
  starting = true;
  showHome();
  try {
    await ctl.loadLibrary(); // 歌单可能刚加了新歌
  } catch (e) {
    if (!ctl.lib.songs.length) {
      starting = false;
      ctl.fail(e);
      return undefined;
    }
    // 读不到新的就用上次存下来的
  }
  const result = await ctl.start();
  starting = false;
  if (result !== 'started') return showHome();
  showKid();
  // 家长刚点完“开始”，还看着屏幕：这时候说清楚声音在哪台设备上。以 Spotify 报的为准。
  const name = (ctl.player && ctl.player.device && ctl.player.device.name) || ctl.cfg.deviceName;
  if (!DEMO && kid && name) kid.announce(`🔊 声音在“${name}”上`);
  return undefined;
}

function chooseDevice() {
  ui.overlay(
    ui.devicePicker({
      current: ctl.cfg.deviceName,
      load: () => ctl.usableDevices(),
      toProblem: explain,
      onPick: (d) => ctl.setConfig({ deviceId: d.id, deviceName: d.name }),
    }),
  );
}

// 这些都从点击里直接调用，开头不等别的：在页面里放歌时，“再试一次”的这一下就是可以出声的那一下
function problemActions() {
  return {
    retry: () => {
      const kind = ctl.problem && ctl.problem.kind;
      ctl.clearProblem();
      if (!ctl.session || !ctl.session.active) return startSession();
      const v = ctl.view();
      if (v.kind === 'paused' || kind === 'file-stalled') return ctl.resume(); // 卡住了：再说一次“播放”
      if (ctl.api.local && v.kind !== 'done') {
        // 没有东西在放：重新开始（排好的队还在就直接放）。放到一半停了：接着放。
        if (v.canStart || kind === 'tap-to-play' || !ctl.player || !ctl.player.item) return ctl.start();
        if (!ctl.player.isPlaying) return ctl.resume();
      }
      return ctl.poll();
    },
    chooseDevice: (d) => {
      ctl.setConfig({ deviceId: d.id, deviceName: d.name });
      ctl.clearProblem();
      return startSession();
    },
    relogin: signOut,
    token: replaceToken,
    reload: () => location.reload(),
    // 自己的文件：去歌单里处理。小孩还在听的时候不给（歌单要等这一轮结束再动）
    manage: onFiles() && !(ctl.session && ctl.session.active) ? () => showLibrary('songs') : null,
  };
}

// —— 小孩的画面 ——

function showKid() {
  screen = 'kid';
  kid = ui.kidScreen({
    demo: DEMO,
    songs: ctl.shelf(),
    // 直接调用：在页面里放歌时，点格子的这一下就是可以出声的那一下
    onTap: (song) => void ctl.tap(song),
    onGear: () => ui.overlay(ui.gate({ onPass: openPanel })),
  });
  ui.mount(kid.el);
  renderKid();
  clearInterval(ticker);
  ticker = setInterval(renderKid, 500);
  ctl.poll().then(schedulePoll);
  syncWake();
  warmShelf();
}

function renderKid() {
  if (kid && ctl) kid.update(ctl.view(), ctl.problem);
}

function openPanel() {
  ui.overlay(
    ui.parentPanel({
      demo: DEMO,
      local: !!ctl.api.local,
      view: ctl.view(),
      problem: ctl.problem,
      device: ctl.player && ctl.player.device,
      deviceName: ctl.cfg.deviceName,
      actions: problemActions(),
      onPause: () => ctl.pause(),
      onResume: () => ctl.resume(),
      onSkip: () => ctl.skip(),
      onEnd: () => ctl.end(),
      onAgain: () => ctl.start(),
      onFastForward: fastForward,
    }),
  );
}

// 演示用：第一下快进到“可以点下一首了”，再按一下快进到快唱完
function fastForward() {
  const cur = ctl.api.cur;
  if (cur) {
    const left = cur.dur - (Date.now() - cur.startAt);
    cur.startAt -= Math.max(0, left - (left > 24000 ? 20000 : 7000));
  }
  return ctl.poll();
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (screen !== 'kid' || document.hidden || !ctl || !ctl.session || !ctl.session.active) return;
  pollTimer = setTimeout(async () => {
    await ctl.poll();
    schedulePoll();
  }, ctl.nextPollDelay());
}

function stopLoops() {
  clearTimeout(pollTimer);
  clearInterval(ticker);
}

// 屏幕亮起或回到这个页面：马上问一次播放器。
// 还停在 Spotify 的登录页时：看看登录是不是已经在别的窗口里完成了（iOS 的 app 内浏览器）。
function onWake() {
  syncWake();
  if (document.hidden) return clearTimeout(pollTimer);
  if (screen === 'kid') return ctl.poll().then(schedulePoll);
  if (screen === 'connect' && auth.getAuth()) return route();
  return undefined;
}
document.addEventListener('visibilitychange', onWake);
window.addEventListener('pageshow', onWake);
window.addEventListener('storage', onWake);

// —— 启动 ——

const TOKEN_LINK = /(?:^#|&)am=([^&]*)/;

// 别人准备好的 Apple Music 链接：…/#am=<开发者令牌>。# 后面的内容不会发给服务器。
function takeTokenLink() {
  const m = TOKEN_LINK.exec(location.hash);
  if (!m) return null;
  // 令牌不留在地址栏里。不在 Safari 里时留着：对方要靠“在 Safari 中打开”把整条链接带过去。
  if (!IOS_NOT_SAFARI) history.replaceState(null, '', location.pathname + location.search);
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

// 页面开着的时候又点了一条新链接：从头来一遍
window.addEventListener('hashchange', () => {
  if (TOKEN_LINK.test(location.hash)) location.reload();
});

async function boot() {
  if (DEMO) {
    ui.setService('demo');
    ctl = makeController('demo');
    ctl.setConfig({ songs: { id: 'songs', name: '宝宝的歌' }, poems: { id: 'poems', name: '唐诗' }, poemsOn: false });
    await ctl.loadLibrary();
    window.demo = { ctl }; // 方便在控制台里看状态
    return showHome();
  }

  const linked = takeTokenLink();
  if (linked != null) {
    const ok = (token) => apple.tokenStatus(token, { origin: location.origin }) === 'ok';
    const saved = getApple();
    if (ok(linked)) {
      saveApple({ dev: linked }); // 登录留着：同一个开发者账号换新令牌，不用重新登录
      setService('apple');
    } else if (!saved || !ok(saved.dev)) {
      // 链接里的令牌不能用，手上也没有能用的：说清楚哪里不对
      setService('apple');
      ui.setService('apple');
      const status = apple.tokenStatus(linked, { origin: location.origin });
      return showApple('token', { notice: status === 'bad' ? 'bad-link' : status });
    }
    return route();
  }

  const cb = await auth.completeLogin(location.search);
  if (cb.status !== 'none') {
    history.replaceState(null, '', SITE); // 把网址里的 code 去掉
    setService('spotify');
  } else if (params.has('client_id')) {
    setService('spotify');
  } else if (params.has('files')) {
    setService('files'); // 别人发来的、或者从别的浏览器带过来的链接：直接用自己的音频文件
  }
  if (cb.status === 'none' || cb.status === 'ok') return route();
  ui.setService('spotify');
  return showConnect(cb.status, cb.error);
}

boot();
