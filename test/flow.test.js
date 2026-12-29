// 用模拟的 Spotify 跑完整流程：验证"怎么点都切不了歌"。时间是虚拟的，几小时的播放一瞬间跑完。

import test from 'node:test';
import assert from 'node:assert/strict';
import { Controller } from '../js/controller.js';
import { MockSpotify } from '../js/mock.js';

function memStore() {
  const m = new Map();
  return {
    get: (k) => (m.has(k) ? structuredClone(m.get(k)) : null),
    set: (k, v) => void m.set(k, structuredClone(v)),
    del: (k) => void m.delete(k),
  };
}

function rngFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 这个文件测的是"切不了歌"这条底线，所以把后来加的三个家长设置都关掉：
// 整个歌单都摆出来（shelf 0）、随时可以点（pickWindow 0）、不限首数（sessionSongs 0）。
// 那三个设置自己的测试在 rounds.test.js。
async function setup({ poems = true, seed = 1, here = null, cfg = {} } = {}) {
  const clock = { t: 1_700_000_000_000 };
  const now = () => clock.t;
  const rng = rngFrom(seed);
  const api = new MockSpotify({ now });
  const storage = memStore();
  const ctl = new Controller({
    api,
    storage,
    now,
    rng,
    here,
    wait: async (ms) => {
      clock.t += ms;
    },
  });
  ctl.setConfig({
    songs: { id: 'songs', name: '宝宝的歌' },
    poems: poems ? { id: 'poems', name: '唐诗' } : null,
    poemsOn: poems,
    shelf: 0,
    pickWindow: 0,
    sessionSongs: 0,
    ...cfg,
  });
  await ctl.loadLibrary();
  return { clock, api, ctl, rng, storage, now };
}

function kindsOf(api) {
  const poemUris = new Set(api.catalog.poems.map((p) => p.uri));
  return api.history.map((h) => (poemUris.has(h.uri) ? 'poem' : 'song'));
}

function assertAlternates(api) {
  kindsOf(api).forEach((k, i) => assert.equal(k, i % 2 === 0 ? 'song' : 'poem', `第 ${i + 1} 首应该是${i % 2 ? '唐诗' : '歌'}`));
}

const randomSong = (ctl, rng) => ctl.lib.songs[Math.floor(rng() * ctl.lib.songs.length)];

test('狂点 4000 次：没有一首被切掉，歌和唐诗严格交替，点的歌正好排在下一首', async () => {
  const { clock, api, ctl, rng } = await setup({ seed: 7 });
  assert.equal(await ctl.start(), 'started');

  const picks = [];
  let locked = 0;
  for (let i = 0; i < 4000; i++) {
    clock.t += 300 + Math.floor(rng() * 2700);
    if (i % 4 === 0) await ctl.poll();
    const song = randomSong(ctl, rng);
    const result = await ctl.tap(song);
    if (result === 'picked') picks.push({ uri: song.uri, at: clock.t });
    if (result === 'locked') locked++;
  }
  await api.state();

  const h = api.history;
  assert.ok(h.length > 200, `只放了 ${h.length} 首`);
  assert.ok(h.every((x) => x.natural), '有曲目没放完就被切了');
  assertAlternates(api);

  assert.ok(picks.length > 50, `只成功点了 ${picks.length} 首`);
  assert.ok(locked > 3000, '大部分点击应该被锁住');
  const kinds = kindsOf(api);
  let checked = 0;
  for (const p of picks) {
    const i = h.findIndex((x) => x.startAt <= p.at && p.at < x.endAt);
    if (i < 0 || i + 2 >= h.length) continue;
    assert.equal(kinds[i], 'song', '只有歌在放的时候才能点歌');
    assert.equal(kinds[i + 1], 'poem', '点的歌前面先放一首唐诗');
    assert.equal(h[i + 2].uri, p.uri, '点的歌就是下一首歌');
    checked++;
  }
  assert.ok(checked > 50);
  // 一首歌期间最多只接受一次点歌
  const songsPlayed = kinds.filter((k) => k === 'song').length;
  assert.ok(picks.length <= songsPlayed + 1);
});

test('页面睡着也不乱：好几分钟才醒一次（锁屏时就是这样）', async () => {
  const { clock, api, ctl, rng } = await setup({ seed: 21 });
  await ctl.start();
  let picked = 0;
  for (let i = 0; i < 300; i++) {
    clock.t += 40_000 + Math.floor(rng() * 260_000);
    await ctl.poll();
    for (let j = 0; j < 3; j++) {
      if ((await ctl.tap(randomSong(ctl, rng))) === 'picked') picked++;
      clock.t += 700;
    }
  }
  await api.state();
  assert.ok(picked > 40, `只成功点了 ${picked} 首`);
  assert.ok(api.history.every((x) => x.natural));
  assertAlternates(api);
});

test('不开唐诗：全是歌，照样切不了', async () => {
  const { clock, api, ctl, rng } = await setup({ poems: false, seed: 3 });
  await ctl.start();
  const picks = [];
  for (let i = 0; i < 1500; i++) {
    clock.t += 300 + Math.floor(rng() * 2700);
    if (i % 4 === 0) await ctl.poll();
    const song = randomSong(ctl, rng);
    if ((await ctl.tap(song)) === 'picked') picks.push({ uri: song.uri, at: clock.t });
  }
  await api.state();
  const h = api.history;
  assert.ok(h.every((x) => x.natural));
  assert.ok(kindsOf(api).every((k) => k === 'song'));
  assert.ok(picks.length > 30);
  for (const p of picks) {
    const i = h.findIndex((x) => x.startAt <= p.at && p.at < x.endAt);
    if (i < 0 || i + 1 >= h.length) continue;
    assert.equal(h[i + 1].uri, p.uri);
  }
});

test('点当前正在放的这首（想再听一遍）：要等这一遍放完，期间一直锁着', async () => {
  const { clock, api, ctl } = await setup({ seed: 5 });
  await ctl.start();
  clock.t += 4000;
  await ctl.poll();
  const current = ctl.view().item;
  const song = ctl.lib.songs.find((s) => s.uri === current.uri);
  assert.equal(await ctl.tap(song), 'picked');
  clock.t += 2000;
  await ctl.poll();
  assert.ok(ctl.session.pick, '当前这一遍还没放完，不能算已经轮到');
  assert.equal(await ctl.tap(ctl.lib.songs[0]), 'locked');

  // 走到它第二次出场
  while (ctl.session.pick) {
    clock.t += 2000;
    await ctl.poll();
  }
  await api.state();
  const v = ctl.view();
  assert.equal(v.item.uri, song.uri);
  assert.equal(v.mine, true);
  assert.equal(api.history.length, 2, '中间只放完了第一遍和一首唐诗');
});

test('Spotify 在后台睡着了：开始失败并提示家长，叫醒后正常', async () => {
  const { api, ctl } = await setup();
  api.awake = false;
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'no-device');
  assert.equal(ctl.session, null);

  api.awake = true;
  assert.equal(await ctl.start(), 'started');
  assert.equal(ctl.problem, null);
  assert.equal(ctl.cfg.deviceName, '演示 iPhone');
});

test('入队失败：不留下假的"已选"', async () => {
  const { clock, api, ctl } = await setup();
  await ctl.start();
  clock.t += 5000;
  await ctl.poll();
  api.enqueue = async () => {
    throw Object.assign(new Error('boom'), { status: 404 });
  };
  assert.equal(await ctl.tap(ctl.lib.songs[2]), 'problem');
  assert.equal(ctl.session.pick, null);
  assert.equal(ctl.problem.kind, 'no-device');
});

test('家长暂停再继续：已选的歌不丢，暂停期间小孩什么都点不了', async () => {
  const { clock, api, ctl } = await setup({ seed: 9 });
  await ctl.start();
  clock.t += 5000;
  await ctl.poll();
  const song = ctl.lib.songs[4];
  assert.equal(await ctl.tap(song), 'picked');

  await ctl.pause();
  clock.t += 10 * 60_000;
  await ctl.poll();
  assert.equal(ctl.view().kind, 'paused');
  assert.equal(await ctl.tap(ctl.lib.songs[1]), 'locked');
  assert.ok(ctl.session.pick, '暂停很久也不该把已选的歌清掉');

  assert.equal(await ctl.resume(), 'resumed');
  while (ctl.session.pick) {
    clock.t += 2000;
    await ctl.poll();
  }
  assert.equal(ctl.view().item.uri, song.uri);
  await api.state();
  assert.ok(api.history.every((x) => x.natural));
  assertAlternates(api);
});

test('在放别的东西（不是我们的歌单）：点一首直接开始；开始后就又锁上了', async () => {
  const { clock, api, ctl } = await setup({ seed: 11 });
  await ctl.start();
  // 妈妈自己在 Spotify 里放了别的歌
  const foreign = {
    type: 'track',
    uri: 'spotify:track:mama',
    name: '妈妈的歌',
    duration_ms: 200000,
    artists: [{ name: '某歌手' }],
    album: { images: [] },
  };
  api.byUri.set(foreign.uri, foreign);
  await api.play({ uris: [foreign.uri] });
  clock.t += 5000;
  await ctl.poll();
  assert.equal(ctl.view().kind, 'other');
  assert.equal(ctl.view().canStart, true);

  const song = ctl.lib.songs[3];
  assert.equal(await ctl.tap(song), 'started');
  clock.t += 4000;
  await ctl.poll();
  const v = ctl.view();
  assert.equal(v.kind, 'song');
  assert.equal(v.item.uri, song.uri);
  assert.equal(await ctl.tap(ctl.lib.songs[5]), 'picked');
  assert.equal(await ctl.tap(ctl.lib.songs[6]), 'locked');
});

test('会话存在本地：页面重开后接着锁', async () => {
  const { clock, api, ctl, storage, now, rng } = await setup({ seed: 13 });
  await ctl.start();
  clock.t += 5000;
  await ctl.poll();
  assert.equal(await ctl.tap(ctl.lib.songs[2]), 'picked');

  const reopened = new Controller({ api, storage, now, rng, wait: async (ms) => void (clock.t += ms) });
  assert.equal(reopened.view().kind, 'wait', '还没拿到状态之前什么都不能点');
  await reopened.poll();
  assert.equal(reopened.view().kind, 'song');
  assert.equal(reopened.view().canPick, false);
  assert.equal(await reopened.tap(reopened.lib.songs[7]), 'locked');
});

// —— 声音从哪台设备出来 ——
// 页面只是遥控器。画面显示在放、声音却从另一台设备出来（或者根本没人听得到），家长是看不出原因的，
// 所以规则是：不确定就问，记住了就只用那一台。

const MAC = { id: 'mac-1', name: '书房的 Mac', type: 'Computer', is_active: false, is_restricted: false };
const SPEAKER = { id: 'spk-1', name: '客厅音箱', type: 'Speaker', is_active: true, is_restricted: false };

test('只有眼前这一台设备：直接用，并记住它', async () => {
  const { api, ctl } = await setup({ here: 'mobile' });
  assert.equal(await ctl.start(), 'started');
  assert.equal(api.playedOn, 'demo-phone');
  assert.equal(ctl.cfg.deviceName, '演示 iPhone');
});

test('还没记住设备、账号下不止一台：先问家长，哪怕其中一台正在用', async () => {
  const { api, ctl } = await setup({ here: 'mobile' });
  api.device.is_active = false;
  api.others = [SPEAKER];
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'choose-device');
  assert.deepEqual(
    ctl.problem.devices.map((d) => d.name),
    ['演示 iPhone', '客厅音箱'],
  );
  assert.equal(api.playedOn, null, '家长没选之前，不能在任何设备上开始放');
  assert.equal(ctl.session, null);

  ctl.setConfig({ deviceId: 'demo-phone', deviceName: '演示 iPhone' });
  assert.equal(await ctl.start(), 'started');
  assert.equal(api.playedOn, 'demo-phone');
});

test('手机上的 Spotify 睡着了，只看得到一台电脑：不替家长做主', async () => {
  const { api, ctl } = await setup({ here: 'mobile' });
  api.awake = false;
  api.others = [MAC];
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'choose-device');
  assert.equal(api.playedOn, null);
});

test('在电脑上打开页面、只看得到一台手机：也先问一句', async () => {
  const { api, ctl } = await setup({ here: 'desktop' });
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'choose-device');
  assert.equal(api.playedOn, null);
});

test('记住的设备不在线、别的设备在线：报出来，不悄悄换到别的设备上放', async () => {
  const { api, ctl } = await setup({ here: 'mobile' });
  await ctl.start();
  await ctl.end();
  api.awake = false;
  api.others = [SPEAKER];
  api.playedOn = null;

  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'device-missing');
  assert.equal(ctl.problem.deviceName, '演示 iPhone');
  assert.deepEqual(
    ctl.problem.devices.map((d) => d.name),
    ['客厅音箱'],
  );
  assert.equal(api.playedOn, null);
  assert.equal(ctl.cfg.deviceName, '演示 iPhone', '记住的设备不能被换掉');

  api.awake = true; // 家长把手机上的 Spotify 叫醒了
  assert.equal(await ctl.start(), 'started');
  assert.equal(api.playedOn, 'demo-phone');
});

test('记住的设备换了 ID（Spotify 会这样）：按名字还认得出来', async () => {
  const { api, ctl } = await setup({ here: 'mobile' });
  await ctl.start();
  await ctl.end();
  api.device.id = 'demo-phone-new-id';
  api.others = [MAC];
  assert.equal(await ctl.start(), 'started');
  assert.equal(api.playedOn, 'demo-phone-new-id');
  assert.equal(ctl.cfg.deviceId, 'demo-phone-new-id');
});

test('家长选了另一台设备：就在那一台上放，状态里也看得到是它', async () => {
  const { api, ctl } = await setup({ here: 'mobile' });
  api.others = [SPEAKER];
  ctl.setConfig({ deviceId: SPEAKER.id, deviceName: SPEAKER.name });
  assert.equal(await ctl.start(), 'started');
  assert.equal(api.playedOn, 'spk-1');
  assert.equal(ctl.player.device.name, '客厅音箱');
  assert.equal(ctl.player.device.type, 'Speaker');
});
