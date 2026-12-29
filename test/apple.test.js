// Apple Music 这一层：用假的 MusicKit（_fakemusickit.js）钉住我们这边的逻辑。
// 真机上能不能出声、Apple 的登录窗口能不能弹出来，这里测不到。

import test from 'node:test';
import assert from 'node:assert/strict';
import { AppleMusic, MUSICKIT_SRC, appleError, artUrl, connect, guardMediaSession, loadMusicKit, tokenInfo, tokenStatus, uniqueRuns } from '../js/apple.js';
import { Controller, explain } from '../js/controller.js';
import { FakeMusic, PlaybackStates, PlayerRepeatMode, PlayerShuffleMode, fakeMusicKit, libSong, mkError } from './_fakemusickit.js';
import { makeClock, memStore, rngFrom, run } from './_kit.js';

function makeApi(opts = {}) {
  const { clock, now, wait } = makeClock();
  const music = new FakeMusic({ now, ...opts });
  music.musicUserToken = 'mut-saved';
  const MusicKit = fakeMusicKit(music);
  const events = { change: 0, problems: [], auth: 0 };
  const api = new AppleMusic({
    MusicKit,
    music,
    here: 'mobile',
    sleep: wait,
    onChange: () => void events.change++,
    onProblem: (e) => void events.problems.push(e),
    onAuth: () => void events.auth++,
  });
  return { clock, now, wait, music, MusicKit, api, events };
}

async function setup({ poems = true, seed = 1, cfg = {}, ...opts } = {}) {
  const kit = makeApi(opts);
  const rng = rngFrom(seed);
  const storage = memStore();
  const ctl = new Controller({ api: kit.api, storage, now: kit.now, rng, wait: kit.wait, here: 'mobile' });
  ctl.setConfig({
    songs: { id: 'p.songs', name: '宝宝的歌' },
    poems: poems ? { id: 'p.poems', name: '唐诗' } : null,
    poemsOn: poems,
    shelf: 0,
    pickWindow: 0,
    sessionSongs: 0,
    ...cfg,
  });
  await ctl.loadLibrary();
  return { ...kit, ctl, rng, storage };
}

const kindOf = (id) => (id.startsWith('i.p') ? 'poem' : id.startsWith('i.s') ? 'song' : 'other');

// —— 读歌单 ——

test('歌单列表：翻页读完，封面地址填上尺寸', async () => {
  const { api, music } = makeApi({ pageSize: 2 });
  music.playlists[0].artwork = { url: 'https://is1-ssl.mzstatic.com/image/thumb/x/{w}x{h}bb.jpg' };
  const lists = await api.playlists();
  assert.deepEqual(
    lists.map((p) => [p.id, p.name]),
    [
      ['p.songs', '宝宝的歌'],
      ['p.poems', '唐诗'],
      ['p.empty', '空的'],
    ],
  );
  assert.equal(lists[0].img, 'https://is1-ssl.mzstatic.com/image/thumb/x/160x160bb.jpg');
  assert.equal(lists[1].img, '');
  assert.deepEqual(
    music.calls.api.map((c) => [c.path, c.query.offset]),
    [
      ['/v1/me/library/playlists', 0],
      ['/v1/me/library/playlists', 2],
    ],
  );
});

test('歌单内容：翻页；放不了的、MV 不要；空歌单（Apple 回 404）是空列表', async () => {
  const playlists = [
    {
      id: 'p.mix',
      name: '混着的',
      tracks: [
        libSong('i.a', '能放的', '儿歌', 100),
        { id: 'i.gone', type: 'library-songs', attributes: { name: '下架了', artistName: '谁', durationInMillis: 1000 } },
        { ...libSong('i.mv', 'MV', '谁', 100), type: 'library-music-videos' },
        libSong('i.b', '也能放', '儿歌', 120),
      ],
    },
    { id: 'p.empty', name: '空的', tracks: [] },
  ];
  const { api, music } = makeApi({ playlists, pageSize: 3 });
  const items = await api.playlistItems('p.mix');
  assert.deepEqual(items, [
    { uri: 'apple:i.a', name: '能放的', by: '儿歌', img: 'https://is1-ssl.mzstatic.com/image/thumb/i.a/300x300bb.jpg', dur: 100000 },
    { uri: 'apple:i.b', name: '也能放', by: '儿歌', img: 'https://is1-ssl.mzstatic.com/image/thumb/i.b/300x300bb.jpg', dur: 120000 },
  ]);
  assert.equal(music.calls.api.length, 2, '4 行、每页 3 行：读了两页');
  assert.deepEqual(await api.playlistItems('p.empty'), []);
});

test('封面地址：只认 https，模板里的占位符都填上', () => {
  assert.equal(artUrl({ url: 'https://a.mzstatic.com/x/{w}x{h}{c}.{f}' }, 300), 'https://a.mzstatic.com/x/300x300bb.jpg');
  assert.equal(artUrl({ url: 'http://a.example/x.jpg' }), '');
  assert.equal(artUrl({ url: 'javascript:alert(1)' }), '');
  assert.equal(artUrl(null), '');
});

// —— 播放状态 ——

test('没在放东西时状态是 null；放起来以后和 Spotify 的状态一个形状', async () => {
  const { api, music, clock } = makeApi();
  assert.equal(api.state(), null);
  await api.playlistItems('p.songs');
  music.gesture = true;
  await api.play({ uris: ['apple:i.s3', 'apple:i.s5'], loop: false });
  clock.t += 5000;
  const st = api.state();
  assert.equal(st.is_playing, true);
  assert.equal(st.progress_ms, 5000);
  assert.deepEqual(st.item, {
    type: 'track',
    uri: 'apple:i.s3',
    name: '数鸭子',
    duration_ms: 26000,
    artists: [{ name: '儿歌' }],
    album: { images: [{ url: 'https://is1-ssl.mzstatic.com/image/thumb/i.s3/300x300bb.jpg', width: 300, height: 300 }] },
  });
  assert.deepEqual(st.device, { id: 'this-page', name: '这台手机', type: 'Smartphone', is_active: true, is_restricted: false, volume_percent: null });

  await api.pause();
  clock.t += 60_000;
  assert.equal(api.state().is_playing, false);
  assert.equal(api.state().progress_ms, 5000);
});

test('正在放的曲目只报了目录编号（不是资料库编号）：照样认得出是歌单里的哪一首', async () => {
  const { api, music } = makeApi();
  await api.playlistItems('p.songs');
  await api.play({ uris: ['apple:i.s0'] });
  const real = music.current.item;
  // MusicKit 换了一种编号来报
  music.current.item = { id: real.attributes.playParams.catalogId, attributes: { name: real.attributes.name, artistName: real.attributes.artistName, durationInMillis: 28000 } };
  assert.equal(api.state().item.uri, 'apple:i.s0');

  // 连编号都对不上（页面重开过，还没重新读歌单）：uri 是新的，但歌名和歌手还在，规则层靠这个认
  const fresh = makeApi();
  await fresh.music.setQueue({ songs: ['i.s0'] });
  await fresh.music.play();
  const st = fresh.api.state();
  assert.equal(st.item.uri, 'apple:i.s0');
  assert.equal(st.item.name, '小星星');
});

test('缓冲、加载中也算在放（不能趁机重新开始）；放完了、停了就不算', () => {
  const { api, music } = makeApi();
  for (const [state, want] of [
    ['playing', true],
    ['loading', true],
    ['waiting', true],
    ['stalled', true],
    ['seeking', true],
    ['paused', false],
    ['stopped', false],
    ['ended', false],
    ['completed', false],
    ['none', false],
  ]) {
    music.state = PlaybackStates[state];
    assert.equal(api.active(), want, state);
  }
});

test('只放得出 30 秒试听：报给家长，每首只报一次', async () => {
  const { api, music, events, clock } = makeApi();
  await api.playlistItems('p.songs');
  music.previewOnly = true;
  await api.play({ uris: ['apple:i.s7', 'apple:i.s2'] }); // 32 秒和 30 秒的歌：太短，判断不了
  api.state();
  assert.equal(events.problems.length, 0);

  const long = makeApi({ playlists: [{ id: 'p.l', name: '长的', tracks: [libSong('i.l0', '长歌', '儿歌', 200), libSong('i.l1', '长歌二', '儿歌', 180)] }] });
  await long.api.playlistItems('p.l');
  long.music.previewOnly = true;
  await long.api.play({ uris: ['apple:i.l0', 'apple:i.l1'] });
  const st = long.api.state();
  long.api.state();
  assert.equal(st.item.duration_ms, 30000, '时长按实际放得出来的算');
  assert.deepEqual(
    long.events.problems.map((e) => e.code),
    ['apple-preview'],
  );
  long.clock.t += 31_000;
  long.api.state();
  assert.equal(long.events.problems.length, 2, '下一首又是试听，再报一次');
  assert.equal(explain(long.events.problems[0]).kind, 'apple-preview');
  void clock;
});

// —— 指令 ——

test('开始播放：关掉随机和"自动播放"，顺序就是我们排的；循环看要不要', async () => {
  const { api, music } = makeApi();
  assert.equal(music.shuffleMode, PlayerShuffleMode.songs, '假的 MusicKit 默认开着随机');
  await api.play({ uris: ['apple:i.s1', 'apple:i.p0', 'apple:i.s2'], loop: true });
  assert.equal(music.shuffleMode, PlayerShuffleMode.off);
  assert.equal(music.autoplayEnabled, false);
  assert.equal(music.repeatMode, PlayerRepeatMode.all);
  assert.deepEqual(
    music.queue.items.map((i) => i.id),
    ['i.s1', 'i.p0', 'i.s2'],
  );
  assert.equal(music.nowPlayingItem.id, 'i.s1');

  await api.play({ uris: ['apple:i.s4'], loop: false });
  assert.equal(music.repeatMode, PlayerRepeatMode.none);
});

test('点歌入队：唐诗和歌排在当前这首的紧后面，先唐诗后歌', async () => {
  const { api, music } = makeApi();
  await api.play({ uris: ['apple:i.s0', 'apple:i.p0', 'apple:i.s1', 'apple:i.p1'] });
  await api.enqueueNext(['apple:i.p4', 'apple:i.s9']);
  assert.deepEqual(
    music.queue.items.map((i) => i.id),
    ['i.s0', 'i.p4', 'i.s9', 'i.p0', 'i.s1', 'i.p1'],
  );
  await api.enqueueNext(['apple:i.s5']);
  assert.equal(music.queue.items[1].id, 'i.s5', '不开唐诗时只插一首歌');
});

test('入队时唐诗插不进去：不念诗了，点的歌照样是下一首；歌插不进去才算失败', async () => {
  const { api, music } = makeApi();
  await api.play({ uris: ['apple:i.s0', 'apple:i.s1'] });
  music.failPlayNext = (id) => (id === 'i.p2' ? mkError('NETWORK_ERROR') : null);
  await api.enqueueNext(['apple:i.p2', 'apple:i.s8']);
  assert.deepEqual(
    music.queue.items.map((i) => i.id),
    ['i.s0', 'i.s8', 'i.s1'],
  );

  music.failPlayNext = (id) => (id === 'i.s7' ? mkError('CONTENT_UNAVAILABLE') : null);
  await assert.rejects(api.enqueueNext(['apple:i.p3', 'apple:i.s7']), (e) => e.code === 'apple-content');
  assert.equal(music.queue.items.length, 3, '歌没插进去，唐诗也不该单独留下');
});

test('浏览器不让出声：报 tap-to-play；别的原因没放出来：等一会儿后报 apple-silent', async () => {
  const { api, music, clock } = makeApi();
  music.gesture = false;
  await assert.rejects(api.play({ uris: ['apple:i.s0'] }), (e) => e.code === 'tap-to-play');
  assert.equal(music.queue.length, 1, '队已经排好了');

  music.gesture = true;
  music.silentFail = true;
  const t0 = clock.t;
  await assert.rejects(api.resume(), (e) => e.code === 'apple-silent');
  assert.ok(clock.t - t0 >= 2500);

  music.silentFail = false;
  await api.resume();
  assert.equal(music.isPlaying, true);
});

test('MusicKit 自己吞掉的播放错误（比如账号正在别的设备上放）：也拿得到具体原因', async () => {
  const { api, music, events } = makeApi();
  music.swallowed = mkError('DEVICE_LIMIT');
  await assert.rejects(api.play({ uris: ['apple:i.s0'] }), (e) => e.code === 'apple-elsewhere');
  assert.equal(music.handled.length, 1, 'MusicKit 自己的处理照常进行');
  assert.equal(events.problems[0].code, 'apple-elsewhere');

  // 上一次的原因不会串到下一次
  music.swallowed = null;
  music.silentFail = true;
  await assert.rejects(api.resume(), (e) => e.code === 'apple-silent');
});

test('趁点击备好播放器：开始、继续时都先做这一步，而且是同步做的（在第一次等待之前）', async () => {
  const { api, music } = makeApi();
  const pending = api.play({ uris: ['apple:i.s0'] });
  assert.equal(music.blessed, 1, '调用 play 的当下就做了，没有等任何东西');
  assert.equal(music.calls.setQueue, 1, '排队的指令也是当下发出的');
  await pending;
  assert.ok(music.blessed >= 2);

  // 没有这个方法的 MusicKit 版本：照常工作
  const bare = makeApi();
  bare.music.deferPlayback = undefined;
  bare.music._handlePlaybackError = undefined;
  const again = new AppleMusic({ MusicKit: bare.MusicKit, music: bare.music, sleep: bare.wait });
  await again.play({ uris: ['apple:i.s1'] });
  assert.equal(bare.music.isPlaying, true);
});

test('MusicKit 的各种错误 -> 家长该怎么办', () => {
  const kind = (e) => explain(appleError(e)).kind;
  assert.equal(kind(mkError('USER_INTERACTION_REQUIRED')), 'tap-to-play');
  assert.equal(kind(mkError('UNAUTHORIZED_ERROR')), 'apple-token');
  assert.equal(kind(mkError('ACCESS_DENIED')), 'apple-signin');
  assert.equal(kind(mkError('TOKEN_EXPIRED')), 'apple-signin');
  assert.equal(kind(mkError('SUBSCRIPTION_ERROR')), 'apple-subscription');
  assert.equal(kind(mkError('DEVICE_LIMIT')), 'apple-elsewhere');
  assert.equal(kind(mkError('STREAM_UPSELL')), 'apple-elsewhere');
  assert.equal(kind(mkError('CONTENT_RESTRICTED')), 'apple-content');
  assert.equal(kind(mkError('MEDIA_LICENSE')), 'apple-drm');
  assert.equal(kind(mkError('NETWORK_ERROR')), 'network');
  assert.equal(kind(mkError('QUOTA_EXCEEDED')), 'quota');
  assert.equal(kind(mkError('SOMETHING_NEW')), 'apple-other');
  // 有的地方抛出来的是原始的 Response
  assert.equal(kind({ ok: false, status: 401, statusText: 'Unauthorized' }), 'apple-token');
  assert.equal(kind({ ok: false, status: 403, statusText: 'Forbidden' }), 'apple-signin');
  assert.equal(kind({ ok: false, status: 503 }), 'network');
  // 浏览器自己的错误
  assert.equal(kind(Object.assign(new Error('x'), { name: 'NotAllowedError' })), 'tap-to-play');
  assert.equal(kind(new TypeError('Load failed')), 'network');
  // 取消登录时是个数字
  assert.equal(kind(0), 'apple-other');
  // 细节留给家长截图用，但不会太长
  const e = appleError(mkError('UNAUTHORIZED_ERROR', 'x'.repeat(500)));
  assert.equal(e.status, 401);
  assert.ok(e.message.startsWith('UNAUTHORIZED_ERROR · 401'));
  assert.ok(e.message.length <= 180);
  assert.equal(appleError(e), e, '已经翻译过的不再翻译');
});

test('读歌单时令牌不行、登录过期：报对类别', async () => {
  const { api, music } = makeApi();
  music.apiError = mkError('UNAUTHORIZED_ERROR');
  await assert.rejects(api.playlists(), (e) => e.code === 'apple-token');
  music.apiError = { ok: false, status: 403, statusText: 'Forbidden' };
  await assert.rejects(api.playlistItems('p.songs'), (e) => e.code === 'apple-signin');
});

// —— 登录 ——

test('登录：成功拿到令牌；取消（不管它是抛数字还是返回空）都是 null，不算出错', async () => {
  const { api, music } = makeApi();
  await api.signOut();
  assert.equal(api.authorized, false);

  music.authOutcome = 'cancel';
  assert.equal(await api.authorize(), null);
  music.authOutcome = 'closed';
  assert.equal(await api.authorize(), null);

  music.authOutcome = 'ok';
  assert.equal(await api.authorize(), 'mut-from-apple');
  assert.equal(api.authorized, true);
  assert.equal(await api.hasSubscription(), true);
  music.subscribed = false;
  assert.equal(await api.hasSubscription(), false);
  music.hasMusicSubscription = async () => {
    throw new Error('boom');
  };
  assert.equal(await api.hasSubscription(), null, '问不出来就说不知道');
});

test('连接：把开发者令牌交给 MusicKit；存着的登录令牌只在它自己没登录时才塞进去', async () => {
  const music = new FakeMusic();
  const MusicKit = fakeMusicKit(music);
  const out = await connect({ developerToken: 'dev.jwt.sig', userToken: 'mut-from-cookie', MusicKit });
  assert.equal(out.music, music);
  assert.equal(MusicKit.configured[0].developerToken, 'dev.jwt.sig');
  assert.equal(MusicKit.configured[0].app.name, '一首一首');
  assert.equal(MusicKit.configured[0].suppressErrorDialog, true, 'MusicKit 自带的报错对话框要关掉');
  assert.equal(music.musicUserToken, 'mut-from-cookie');
  assert.equal(music.isAuthorized, true);

  const own = new FakeMusic();
  own.musicUserToken = 'mut-own';
  await connect({ developerToken: 'd', userToken: 'mut-old', MusicKit: fakeMusicKit(own) });
  assert.equal(own.musicUserToken, 'mut-own', 'MusicKit 自己有登录，就不拿旧的盖掉');

  const broken = { ...fakeMusicKit(music), configure: async () => Promise.reject(mkError('CONFIGURATION_ERROR')) };
  await assert.rejects(connect({ developerToken: 'bad', MusicKit: broken }), (e) => e.code === 'apple-token');
});

test('加载 MusicKit：往页面里加 Apple 的脚本，等它说准备好了；加载失败可以重来', async () => {
  const handlers = {};
  const scripts = [];
  const doc = {
    createElement: () => {
      const s = { remove: () => void (s.removed = true) };
      scripts.push(s);
      return s;
    },
    addEventListener: (name, fn) => void (handlers[name] = fn),
    head: { append: () => {} },
  };
  const win = {};

  const failing = loadMusicKit({ doc, win, timeout: 5000 });
  assert.equal(scripts[0].src, MUSICKIT_SRC);
  scripts[0].onerror();
  await assert.rejects(failing, (e) => e.code === 'apple-load');
  assert.equal(scripts[0].removed, true);

  const ok = loadMusicKit({ doc, win, timeout: 5000 });
  assert.equal(scripts.length, 2, '第二次是新的脚本标签');
  win.MusicKit = { configure: () => {} };
  handlers.musickitloaded();
  assert.equal(await ok, win.MusicKit);
  assert.equal(await loadMusicKit({ doc, win }), win.MusicKit, '已经有了就不再加载');
  assert.equal(scripts.length, 2);
});

test('锁屏上的"上一首 / 下一首 / 快进"：换成按了没用；播放、暂停照常', () => {
  const registered = new Map();
  const nav = { mediaSession: { setActionHandler: (action, handler) => void registered.set(action, handler) } };
  assert.equal(guardMediaSession(nav), true);
  for (const action of ['nexttrack', 'previoustrack', 'seekforward', 'seekbackward', 'seekto']) {
    assert.equal(typeof registered.get(action), 'function', `${action} 有一个什么都不做的处理函数`);
  }

  // MusicKit 后来想把"下一首"接到切歌上
  let skipped = 0;
  nav.mediaSession.setActionHandler('nexttrack', () => void skipped++);
  nav.mediaSession.setActionHandler('previoustrack', undefined);
  registered.get('nexttrack')();
  registered.get('previoustrack')();
  assert.equal(skipped, 0, '按"下一首"不会切歌');

  let paused = 0;
  nav.mediaSession.setActionHandler('pause', () => void paused++);
  registered.get('pause')();
  assert.equal(paused, 1);

  assert.equal(guardMediaSession(nav), false, '只装一次');
  assert.equal(guardMediaSession({}), false, '浏览器没有这个功能就算了');
});

// —— 开发者令牌 ——

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt = (head, body) => `${b64(head)}.${b64(body)}.c2lnbmF0dXJl`;

test('开发者令牌：拆得出是谁签的、什么时候过期、限定在哪个网址', () => {
  const token = jwt({ alg: 'ES256', kid: 'ABC123DEFG' }, { iss: 'TEAM123456', iat: 1_800_000_000, exp: 1_815_000_000, origin: ['https://family.example'] });
  assert.deepEqual(tokenInfo(token), { kid: 'ABC123DEFG', teamId: 'TEAM123456', iat: 1_800_000_000, exp: 1_815_000_000, origins: ['https://family.example'] });
  assert.equal(tokenStatus(token, { now: 1_800_000_000_000, origin: 'https://family.example' }), 'ok');
  assert.equal(tokenStatus(token, { now: 1_815_000_000_001, origin: 'https://family.example' }), 'expired');
  assert.equal(tokenStatus(token, { now: 1_800_000_000_000, origin: 'https://other.example' }), 'origin');

  const anywhere = jwt({ alg: 'ES256', kid: 'ABC123DEFG' }, { iss: 'TEAM123456', iat: 1, exp: 2_000_000_000 });
  assert.deepEqual(tokenInfo(anywhere).origins, []);
  assert.equal(tokenStatus(anywhere, { now: 0, origin: 'https://other.example' }), 'ok', '没限定网址的令牌哪里都能用');

  for (const bad of ['', 'hello', 'a.b', 'a.b.c', jwt({ alg: 'HS256', kid: 'x' }, { iss: 'T', exp: 9 }), jwt({ alg: 'ES256' }, { iss: 'T', exp: 9 }), jwt({ alg: 'ES256', kid: 'x' }, { exp: 9 }), `${token} extra`, 'eyJ.<script>.x']) {
    assert.equal(tokenInfo(bad), null, JSON.stringify(bad));
    assert.equal(tokenStatus(bad), 'bad');
  }
  assert.ok(tokenInfo(`  ${token}\n`), '前后的空白不算数');
});

// —— 和会话控制接起来 ——

test('Apple Music + 狂点 3000 次：没有一首被切掉，歌和唐诗严格交替，点的歌是下一首', async () => {
  const { clock, music, ctl, rng } = await setup({ seed: 7 });
  assert.equal(await ctl.start(), 'started');
  assert.equal(music.repeatMode, PlayerRepeatMode.all, '不限首数时循环播放');

  const picks = [];
  for (let i = 0; i < 3000; i++) {
    clock.t += 300 + Math.floor(rng() * 2700);
    if (i % 3 === 0) await ctl.poll();
    const song = ctl.lib.songs[Math.floor(rng() * ctl.lib.songs.length)];
    if ((await ctl.tap(song)) === 'picked') picks.push({ id: song.uri.replace('apple:', ''), at: clock.t });
  }
  void music.nowPlayingItem;

  const h = music.history;
  assert.ok(h.length > 150, `只放了 ${h.length} 首`);
  assert.ok(h.every((x) => x.natural), '有曲目没放完就被切了');
  h.forEach((x, i) => assert.equal(kindOf(x.id), i % 2 ? 'poem' : 'song', `第 ${i + 1} 首`));
  assert.ok(picks.length > 40, `只成功点了 ${picks.length} 首`);
  let checked = 0;
  for (const p of picks) {
    const i = h.findIndex((x) => x.startAt <= p.at && p.at < x.endAt);
    if (i < 0 || i + 2 >= h.length) continue;
    assert.equal(kindOf(h[i].id), 'song');
    assert.equal(kindOf(h[i + 1].id), 'poem');
    assert.equal(h[i + 2].id, p.id, '点的歌就是下一首歌');
    checked++;
  }
  assert.ok(checked > 40);
});

test('Apple Music + 一轮 3 首：点了歌也只放三首；放完就停，Apple 的"自动播放"接不上来', async () => {
  const { clock, music, ctl } = await setup({ seed: 3, cfg: { sessionSongs: 3, shelf: 4 } });
  await ctl.start();
  assert.equal(music.repeatMode, PlayerRepeatMode.none);
  assert.equal(music.queue.length, 5, '三首歌，中间夹两首唐诗');
  let picked = 0;
  for (let i = 0; i < 400 && ctl.view().kind !== 'done'; i++) {
    await run(ctl, clock, 1000);
    if (ctl.view().canPick && (await ctl.tap(ctl.shelf()[picked % 4])) === 'picked') picked++;
  }
  assert.equal(ctl.view().kind, 'done');
  assert.equal(picked, 2);
  assert.equal(music.isPlaying, false);

  await run(ctl, clock, 15 * 60_000);
  void music.nowPlayingItem;
  const heard = [...music.history.map((x) => x.id), music.current.item.id];
  assert.deepEqual(heard.map(kindOf), ['song', 'poem', 'song', 'poem', 'song']);
  assert.ok(music.history.every((x) => x.natural));
  assert.equal(music.isPlaying, false);

  // 不点歌的一轮：队列正好放完。这时候"自动播放"要是没关，Apple 会自己接着放别的歌。
  const quiet = await setup({ seed: 4, poems: false, cfg: { sessionSongs: 3, shelf: 4 } });
  await quiet.ctl.start();
  await run(quiet.ctl, quiet.clock, 15 * 60_000);
  void quiet.music.nowPlayingItem;
  assert.equal(quiet.ctl.view().kind, 'done');
  const all = [...quiet.music.history.map((x) => x.id), quiet.music.current.item.id];
  assert.equal(all.length, 3);
  assert.ok(all.every((id) => kindOf(id) === 'song'), '没有放出歌单以外的东西');
});

test('Apple Music + 第一下没放出声音：记住排好的队，再点一下直接放，不重新排', async () => {
  const { music, ctl } = await setup({ seed: 5 });
  music.gesture = false;
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'tap-to-play');
  assert.equal(ctl.session, null, '没放出来就不进入小孩的画面');
  assert.equal(music.calls.setQueue, 1);

  music.gesture = true; // 家长点了"开始放歌"
  assert.equal(await ctl.start(), 'started');
  assert.equal(music.calls.setQueue, 1, '用的还是上次排好的队');
  assert.equal(music.isPlaying, true);
  assert.equal(ctl.problem, null);
  assert.equal(ctl.cfg.deviceName, '这台手机');

  // 换了设置以后，排好的队作废
  await ctl.end();
  music.gesture = false;
  await ctl.start();
  ctl.setConfig({ sessionSongs: 5 });
  music.gesture = true;
  assert.equal(await ctl.start(), 'started');
  assert.equal(music.calls.setQueue, 3);
  assert.equal(music.queue.length, 9, '按新设置排的：5 首歌夹 4 首唐诗');
});

test('Apple Music + 放着放着出错又好了：已经在响，就不再挂着"放不出来"', async () => {
  const { clock, ctl, events, music } = await setup({ seed: 6 });
  await ctl.start();
  await run(ctl, clock, 3000);
  music.fire('mediaPlaybackError', mkError('CONTENT_UNAVAILABLE'));
  assert.equal(events.problems[0].code, 'apple-content');
  ctl.fail(events.problems[0]);
  assert.equal(ctl.problem.kind, 'apple-content');
  await run(ctl, clock, 2000);
  assert.equal(ctl.problem, null);

  // 试听的提示不会自己消失：歌是在响，但只有 30 秒
  ctl.fail(Object.assign(new Error('x'), { code: 'apple-preview' }));
  await run(ctl, clock, 2000);
  assert.equal(ctl.problem.kind, 'apple-preview');
});

test('Apple Music 换歌时会主动通知：不用等下一次定时去问', async () => {
  const { clock, events, ctl } = await setup({ seed: 8 });
  await ctl.start();
  const before = events.change;
  clock.t += 40_000;
  await ctl.poll();
  assert.ok(events.change > before);
});

test('Apple Music + 第一下没放出声音，第二下点了别的歌：先点的那首算数，不重新排队', async () => {
  const { music, ctl } = await setup({ seed: 9 });
  const [a, b] = ctl.lib.songs;
  music.gesture = false;
  assert.equal(await ctl.start(a), 'problem');
  assert.equal(ctl.problem.kind, 'tap-to-play');

  music.gesture = true;
  assert.equal(await ctl.start(b), 'started');
  assert.equal(music.calls.setQueue, 1, '重新排队要等网络，等完又放不出来了，所以不排');
  assert.equal(music.nowPlayingItem.id, a.uri.replace('apple:', ''));
});

test('Apple Music + 排好的队放不出来（不是因为没点击）：下次从头排', async () => {
  const { music, ctl } = await setup({ seed: 10 });
  music.gesture = false;
  await ctl.start();
  music.gesture = true;
  music.silentFail = true;
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'apple-silent');
  assert.equal(ctl.primed, null);

  music.silentFail = false;
  assert.equal(await ctl.start(), 'started');
  assert.equal(music.calls.setQueue, 2);
});

test('Apple Music + 小孩一点格子，当下就给播放器领好"可以出声"的资格', async () => {
  const { music, ctl } = await setup({ seed: 11 });
  await ctl.start();
  const before = music.blessed;
  const pending = ctl.tap(ctl.lib.songs[2]);
  assert.equal(music.blessed, before + 1, '在点击的当下，没有先等别的');
  await pending;
});

test('Apple Music + 页面重开（声音跟着没了）：不干等，回到"点一首歌开始"；听够了的一轮照样是休息', async () => {
  const first = await setup({ seed: 12, cfg: { sessionSongs: 3 } });
  await first.ctl.start();
  await run(first.ctl, first.clock, 5000);
  assert.equal(first.ctl.view().kind, 'song');
  await first.ctl.tap(first.ctl.lib.songs[1]);
  assert.ok(first.ctl.session.pick);

  // 新的页面：播放器是空的，存储还是原来那份
  const again = makeApi();
  again.clock.t = first.clock.t + 1000;
  const ctl = new Controller({ api: again.api, storage: first.storage, now: again.now, rng: rngFrom(1), wait: again.wait, here: 'mobile' });
  assert.equal(ctl.session.pick, null, '上次点的"下一首"已经不在队列里了');
  await ctl.poll();
  const v = ctl.view();
  assert.equal(v.kind, 'idle');
  assert.equal(v.canStart, true);
  assert.equal(await ctl.tap(ctl.lib.songs[3]), 'started');
  assert.equal(again.music.nowPlayingItem.id, 'i.s3');

  // 一轮已经听够、还没来得及收尾就重开了：不能再点，直接算结束
  const spent = await setup({ seed: 13, poems: false, cfg: { sessionSongs: 1 } });
  await spent.ctl.start();
  await run(spent.ctl, spent.clock, 3000);
  assert.equal(spent.ctl.session.songs, 1);
  const reopened = makeApi();
  reopened.clock.t = spent.clock.t + 1000;
  const ctl2 = new Controller({ api: reopened.api, storage: spent.storage, now: reopened.now, rng: rngFrom(1), wait: reopened.wait, here: 'mobile' });
  await ctl2.poll();
  assert.equal(ctl2.view().kind, 'done');
  assert.equal(await ctl2.tap(ctl2.lib.songs[0]), 'locked');

  // 遥控别处的播放器（Spotify）时，页面重开不影响声音：存下来的状态照旧
  const remote = new Controller({ api: { local: false }, storage: first.storage, now: again.now });
  assert.equal(remote.session.silentSince, null);
});

// —— 同一首歌在队里出现不止一次 ——
// 读 MusicKit 的源码发现：一次调用里编号有重复，它内部按编号建的表会互相覆盖，队列的顺序和长度都不对。
// 假的 MusicKit 碰到这种调用直接报错，所以下面这些只要能跑通，就说明每次调用里都没有重复。

test('把列表切成几段，每段里没有重复；顺序不变，拼起来还是原来那一串', () => {
  assert.deepEqual(uniqueRuns([]), []);
  assert.deepEqual(uniqueRuns(['a', 'b', 'c']), [['a', 'b', 'c']]);
  assert.deepEqual(uniqueRuns(['a', 'p', 'b', 'p', 'c']), [['a', 'p', 'b'], ['p', 'c']]);
  assert.deepEqual(uniqueRuns(['a', 'a', 'a']), [['a'], ['a'], ['a']]);
  const long = ['a', 'p1', 'b', 'p2', 'c', 'p1', 'd', 'p2', 'a', 'p1'];
  const runs = uniqueRuns(long);
  assert.deepEqual(runs.flat(), long);
  assert.ok(runs.every((r) => new Set(r).size === r.length));
});

test('Apple Music + 一轮 5 首、只摆 4 首（有一首要放两遍）：分两次排进队里，顺序不乱，放满 5 首就停', async () => {
  const { clock, music, ctl } = await setup({ seed: 21, poems: false, cfg: { sessionSongs: 5, shelf: 4 } });
  assert.equal(await ctl.start(), 'started');
  assert.equal(music.calls.setQueue, 1);
  assert.equal(music.calls.playLater, 1, '重复的那一首接在队尾');
  const queued = music.queue.items.map((i) => i.id);
  assert.equal(queued.length, 5);
  assert.equal(new Set(queued).size, 4);
  assert.ok(queued.every((id) => ctl.shelf().some((s) => s.uri === `apple:${id}`)), '只放摆出来的那几首');

  await run(ctl, clock, 15 * 60_000);
  void music.nowPlayingItem;
  assert.equal(ctl.view().kind, 'done');
  assert.deepEqual([...music.history.map((x) => x.id), music.current.item.id], queued, '放的顺序就是排的顺序');
  assert.equal(music.isPlaying, false);
});

test('Apple Music + 只有一首唐诗、一轮 3 首：同一首唐诗念两遍，照样是 歌、诗、歌、诗、歌', async () => {
  const playlists = [
    { id: 'p.songs', name: '歌', tracks: [0, 1, 2, 3].map((i) => libSong(`i.s${i}`, `歌${i}`, '儿歌', 30)) },
    { id: 'p.poems', name: '诗', tracks: [libSong('i.p0', '静夜思', '李白', 9)] },
  ];
  const { clock, music, ctl } = await setup({ seed: 22, playlists, cfg: { sessionSongs: 3, shelf: 4 } });
  assert.equal(await ctl.start(), 'started');
  assert.deepEqual(music.queue.items.map((i) => kindOf(i.id)), ['song', 'poem', 'song', 'poem', 'song']);
  await run(ctl, clock, 10 * 60_000);
  assert.equal(ctl.view().kind, 'done');
  assert.ok(music.history.every((x) => x.natural));
});

test('Apple Music + 不限首数、只摆 4 首：排一遍就开始，循环由播放器自己来；点歌照样是下一首', async () => {
  const { clock, music, ctl, rng } = await setup({ seed: 23, cfg: { shelf: 4 } });
  assert.equal(await ctl.start(), 'started');
  assert.equal(music.repeatMode, PlayerRepeatMode.all);
  assert.equal(music.queue.length, 8, '4 首歌各带一首唐诗，只排一遍');
  assert.ok(music.calls.setQueue + music.calls.playLater <= 2, '从点击到出声之间，最多多等一次网络');

  const picks = [];
  for (let i = 0; i < 600; i++) {
    clock.t += 300 + Math.floor(rng() * 2700);
    if (i % 3 === 0) await ctl.poll();
    const song = ctl.shelf()[Math.floor(rng() * 4)];
    if ((await ctl.tap(song)) === 'picked') picks.push({ id: song.uri.replace('apple:', ''), at: clock.t });
  }
  void music.nowPlayingItem;
  const h = music.history;
  assert.ok(h.length > 30, `只放了 ${h.length} 首`);
  assert.ok(h.every((x) => x.natural));
  h.forEach((x, i) => assert.equal(kindOf(x.id), i % 2 ? 'poem' : 'song', `第 ${i + 1} 首`));
  assert.ok(h.filter((x) => kindOf(x.id) === 'song').every((x) => ctl.shelf().some((s) => s.uri === `apple:${x.id}`)), '放出来的歌都是摆着的那 4 首');
  let checked = 0;
  for (const p of picks) {
    const i = h.findIndex((x) => x.startAt <= p.at && p.at < x.endAt);
    if (i < 0 || i + 2 >= h.length) continue;
    assert.equal(h[i + 2].id, p.id, '点的歌就是下一首歌');
    checked++;
  }
  assert.ok(checked > 5, `只核对了 ${checked} 次`);
});
