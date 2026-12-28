import { CLIENT_ID } from './config.js';
import * as auth from './auth.js';
import { store, memoryStore } from './store.js';
import { Spotify } from './spotify.js';
import { MockSpotify } from './mock.js';
import { Controller, explain } from './controller.js';
import * as ui from './ui.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

let ctl = null;
let kid = null;
let screen = '';
let starting = false;
let pollTimer = 0;
let ticker = 0;

function makeController() {
  const c = DEMO
    ? new Controller({ api: new MockSpotify(), storage: memoryStore() })
    : new Controller({ api: new Spotify({ token: (o) => auth.accessToken(o) }), storage: store });
  c.subscribe(onChange);
  return c;
}

function onChange() {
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
  if (!auth.getAuth()) return showConnect();
  if (IOS && !STANDALONE && !store.get('browserOk')) {
    screen = 'install';
    return ui.mount(
      ui.installScreen({
        onUseHere: () => {
          store.set('browserOk', true);
          route();
        },
      }),
    );
  }
  if (!ctl) ctl = makeController();
  if (ctl.session && ctl.session.active) return showKid();
  if (!ctl.cfg.songs) return chooseSongs(false);
  return showHome();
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
  const saved = (store.get('auth') || {}).clientId || store.get('clientId') || params.get('client_id') || CLIENT_ID || '';
  ui.mount(
    ui.connectScreen({
      clientId: saved,
      redirect: auth.redirectUri(),
      notice: base && { title: base.title, body: detail ? `${base.body}（${detail}）` : base.body },
      prepare: (id) => auth.prepareLogin(id),
      begin: (prepared) => {
        store.set('clientId', prepared.pending.clientId);
        return auth.beginLogin(prepared);
      },
      demoHref: '?demo',
    }),
  );
}

function chooseSongs(canGoBack) {
  screen = 'choose';
  ui.mount(
    ui.chooserScreen({
      title: '小孩听哪个歌单？',
      hint: '在 Spotify 里把小孩的歌放进一个歌单，然后在这里选它。',
      load: () => ctl.api.playlists(),
      toProblem: explain,
      onBack: canGoBack && showHome,
      onPick: (p) => {
        ctl.setConfig({ songs: { id: p.id, name: p.name } });
        if (canGoBack || ctl.cfg.poems) afterConfig();
        else choosePoems(false);
      },
    }),
  );
}

function choosePoems(canGoBack) {
  screen = 'choose';
  ui.mount(
    ui.chooserScreen({
      title: '唐诗放在哪个歌单？',
      hint: '每首歌放完会自动插一首。还没有的话先跳过，以后再加。',
      load: async () => (await ctl.api.playlists()).filter((p) => p.id !== ctl.cfg.songs.id),
      toProblem: explain,
      onBack: canGoBack && showHome,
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
    ctl.clearProblem();
  } catch (e) {
    ctl.fail(e);
  }
  starting = false;
  showHome();
}

function showHome() {
  stopLoops();
  kid = null;
  screen = 'home';
  const a = DEMO ? null : auth.getAuth();
  ui.mount(
    ui.homeScreen({
      demo: DEMO,
      cfg: ctl.cfg,
      lib: ctl.lib,
      busy: starting,
      problem: ctl.problem,
      expiresOn: a && a.authorizedAt ? new Date(a.authorizedAt + auth.REFRESH_LIFETIME_MS) : null,
      onStart: startSession,
      onSongs: () => chooseSongs(true),
      onPoems: () => choosePoems(true),
      onTogglePoems: (on) => ctl.setConfig({ poemsOn: on }),
      onForgetDevice: () => ctl.setConfig({ deviceId: null, deviceName: null }),
      onSignOut: async () => {
        await ctl.end();
        auth.signOut();
        ctl = null;
        route();
      },
      problemActions: problemActions(),
    }),
  );
}

async function startSession() {
  if (starting) return;
  starting = true;
  showHome();
  try {
    await ctl.loadLibrary(); // 歌单可能刚加了新歌
  } catch (e) {
    if (!ctl.lib.songs.length) {
      starting = false;
      ctl.fail(e);
      return;
    }
    // 读不到新的就用上次存下来的
  }
  const result = await ctl.start();
  starting = false;
  if (result === 'started') showKid();
  else showHome();
}

function problemActions() {
  return {
    retry: async () => {
      ctl.clearProblem();
      if (!ctl.session || !ctl.session.active) return startSession();
      if (ctl.view().kind === 'paused') return ctl.resume();
      return ctl.poll();
    },
    chooseDevice: (d) => {
      ctl.setConfig({ deviceId: d.id, deviceName: d.name });
      ctl.clearProblem();
      return startSession();
    },
    relogin: () => {
      auth.signOut();
      ctl = null;
      route();
    },
  };
}

// —— 小孩的画面 ——

function showKid() {
  screen = 'kid';
  kid = ui.kidScreen({
    songs: ctl.lib.songs,
    onTap: async (song) => {
      const result = await ctl.tap(song);
      if (kid && (result === 'locked' || result === 'busy')) kid.nudge();
    },
    onGear: () => ui.overlay(ui.gate({ onPass: openPanel })),
  });
  ui.mount(kid.el);
  renderKid();
  ticker = setInterval(renderKid, 500);
  ctl.poll().then(schedulePoll);
}

function renderKid() {
  if (kid && ctl) kid.update(ctl.view(), ctl.problem);
}

function openPanel() {
  ui.overlay(
    ui.parentPanel({
      demo: DEMO,
      view: ctl.view(),
      problem: ctl.problem,
      deviceName: ctl.cfg.deviceName,
      actions: problemActions(),
      onPause: () => ctl.pause(),
      onResume: () => ctl.resume(),
      onSkip: () => ctl.skip(),
      onEnd: () => ctl.end(),
      onFastForward: () => {
        const cur = ctl.api.cur;
        if (cur) cur.startAt -= Math.max(0, cur.dur - (Date.now() - cur.startAt) - 8000);
        return ctl.poll();
      },
    }),
  );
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

// 屏幕亮起或回到这个页面：马上问一次 Spotify。
// 还停在登录页时：看看登录是不是已经在别的窗口里完成了（iOS 的 app 内浏览器）。
function onWake() {
  if (document.hidden) return clearTimeout(pollTimer);
  if (screen === 'kid') return ctl.poll().then(schedulePoll);
  if (screen === 'connect' && auth.getAuth()) return route();
  return undefined;
}
document.addEventListener('visibilitychange', onWake);
window.addEventListener('pageshow', onWake);
window.addEventListener('storage', onWake);

// —— 启动 ——

async function boot() {
  if (DEMO) {
    ctl = makeController();
    ctl.setConfig({ songs: { id: 'songs', name: '宝宝的歌' }, poems: { id: 'poems', name: '唐诗' }, poemsOn: true });
    await ctl.loadLibrary();
    window.demo = { ctl }; // 方便在控制台里看状态
    return showHome();
  }
  const cb = await auth.completeLogin(location.search);
  if (cb.status !== 'none') history.replaceState(null, '', auth.redirectUri()); // 把网址里的 code 去掉
  if (cb.status === 'none' || cb.status === 'ok') return route();
  return showConnect(cb.status, cb.error);
}

boot();
