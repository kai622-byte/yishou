// 三个家长设置：摆几首歌（shelf）、什么时候可以点下一首（pickWindow）、一轮听几首（sessionSongs）。
// 前半是纯规则，后半用模拟的播放器走完整流程。

import test from 'node:test';
import assert from 'node:assert/strict';
import { IDLE_CONFIRM_MS, LAST_CUT_MS, applyPoll, buildList, deriveView, makeSets, normPlayer } from '../js/engine.js';
import { Controller, DEFAULT_CFG } from '../js/controller.js';
import { MockSpotify } from '../js/mock.js';
import { makeClock, memStore, rngFrom, run } from './_kit.js';

const song = (i, dur = 180000) => ({ uri: `spotify:track:s${i}`, name: `歌${i}`, by: '儿歌', img: '', dur });
const poem = (i, dur = 40000) => ({ uri: `spotify:track:p${i}`, name: `诗${i}`, by: '李白', img: '', dur });
const songs = [0, 1, 2, 3, 4].map((i) => song(i));
const poems = [0, 1, 2].map((i) => poem(i));
const sets = makeSets({ songs, poems });

const playing = (item, progress, now) =>
  normPlayer(
    {
      is_playing: true,
      progress_ms: progress,
      item: { type: 'track', uri: item.uri, name: item.name, duration_ms: item.dur, artists: [{ name: item.by }], album: { images: [] } },
      device: { id: 'd', name: 'iPhone' },
    },
    now,
  );

const session = (over = {}) => ({ active: true, pick: null, pausedAt: null, silentSince: null, settleUntil: 0, ...over });

// —— 规则 ——

test('默认设置：摆 4 首、最后 30 秒才能点、一轮 3 首', () => {
  assert.equal(DEFAULT_CFG.shelf, 4);
  assert.equal(DEFAULT_CFG.pickWindow, 30);
  assert.equal(DEFAULT_CFG.sessionSongs, 3);
});

test('快唱完才能点：窗口没开时点不了，并且知道还要等多久', () => {
  const now = 1_000_000;
  const s = session({ window: 30000 });

  const early = deriveView(s, playing(songs[0], 30000, now), sets, now);
  assert.equal(early.kind, 'song');
  assert.equal(early.canPick, false);
  assert.equal(early.opensIn, 120000, '180 秒的歌放到 30 秒：再过 120 秒窗口才开');

  const open = deriveView(s, playing(songs[0], 151000, now), sets, now);
  assert.equal(open.canPick, true);
  assert.equal(open.opensIn, 0);

  // 手上的状态是早先拿的，时间走到了窗口里：按时间推算也算开了
  assert.equal(deriveView(s, playing(songs[0], 30000, now), sets, now + 125000).canPick, true);

  // 窗口开着，但只剩几秒了：来不及，不接受
  assert.equal(deriveView(s, playing(songs[0], 176000, now), sets, now).canPick, false);

  // 已经点过：不再提"还要等多久"
  const picked = deriveView({ ...s, pick: { uri: songs[1].uri, name: '歌1', during: songs[0].uri, eta: now + 9e5, until: now + 9e6 } }, playing(songs[0], 30000, now), sets, now);
  assert.equal(picked.canPick, false);
  assert.equal(picked.opensIn, 0);

  // 窗口设成 0 = 随时可以点
  assert.equal(deriveView(session({ window: 0 }), playing(songs[0], 1000, now), sets, now).canPick, true);
  // 比歌还长的窗口 = 一开始就可以点
  assert.equal(deriveView(session({ window: 600000 }), playing(songs[0], 1000, now), sets, now).canPick, true);
});

test('数一轮放到第几首：换了曲目才数，唐诗不数，同一首从头再来也数', () => {
  let t = 2_000_000;
  let s = session({ limit: 3, songs: 0, track: null });
  const step = (item, progress) => {
    t += 1000;
    s = applyPoll(s, playing(item, progress, t), sets, t);
    return s;
  };

  assert.equal(step(songs[0], 1000).songs, 1);
  assert.equal(step(songs[0], 60000).songs, 1, '同一首往后放，不重复数');
  assert.equal(step(poems[0], 1000).songs, 1, '唐诗不算一首歌');
  assert.equal(step(songs[1], 1000).songs, 2);
  assert.equal(step(songs[1], 170000).songs, 2);
  assert.equal(step(songs[1], 500).songs, 3, '同一首从头再来（点了再听一遍），算新的一首');
  assert.equal(s.over, undefined);

  const v = deriveView(s, playing(songs[1], 500, t), sets, t);
  assert.deepEqual(v.round, { total: 3, at: 3 });
  assert.equal(v.last, true);
  assert.equal(v.canPick, false, '最后一首不再接受点歌');

  // 最后一首之后又响起了别的：标记出来，好让控制层马上停
  assert.equal(step(poems[1], 800).over, true);
  assert.equal(s.songs, 3, '不再往上数');
});

test('一轮结束：什么都点不动，只告诉画面这一轮听了几首', () => {
  const now = 3_000_000;
  const s = session({ limit: 3, songs: 3, done: true });
  const v = deriveView(s, playing(songs[2], 179500, now), sets, now);
  assert.equal(v.kind, 'done');
  assert.deepEqual(v.round, { total: 3, at: 3 });
  assert.ok(!v.canPick && !v.canStart);

  // 听够了但还没来得及收尾、声音已经停了很久：不能让小孩自己点一首重新开始
  const spent = session({ limit: 3, songs: 3, silentSince: now - IDLE_CONFIRM_MS - 1 });
  const idle = deriveView(spent, null, sets, now);
  assert.equal(idle.kind, 'idle');
  assert.equal(idle.canStart, false);

  // 不限首数：没有"第几首"
  assert.equal(deriveView(session({ limit: 0, songs: 7 }), playing(songs[0], 1000, now), sets, now).round, null);
});

test('限定首数的播放列表：正好这么多首歌，最后一首后面什么都不跟', () => {
  const sets3 = makeSets({ songs, poems });
  const withPoems = buildList(songs, poems, { rng: rngFrom(1), maxPairs: 3, minPairs: 3, trailingPoem: false });
  assert.equal(withPoems.length, 5);
  assert.deepEqual(
    withPoems.map((u) => (sets3.poems.has(u) ? 'poem' : 'song')),
    ['song', 'poem', 'song', 'poem', 'song'],
  );
  assert.equal(new Set(withPoems.filter((u) => sets3.songs.has(u))).size, 3, '三首歌各不相同');

  assert.equal(buildList(songs, [], { rng: rngFrom(1), maxPairs: 3, minPairs: 3, trailingPoem: false }).length, 3);
  // 可选的歌比一轮的首数少：循环凑够
  assert.equal(buildList(songs.slice(0, 2), [], { rng: rngFrom(1), maxPairs: 5, minPairs: 5, trailingPoem: false }).length, 5);
  // 指定第一首
  assert.equal(buildList(songs, poems, { first: songs[4], rng: rngFrom(2), maxPairs: 3, minPairs: 3, trailingPoem: false })[0], songs[4].uri);
});

// —— 完整流程 ——

async function setup({ poems: withPoems = false, seed = 1, cfg = {} } = {}) {
  const { clock, now, wait } = makeClock();
  const rng = rngFrom(seed);
  const api = new MockSpotify({ now });
  const storage = memStore();
  const ctl = new Controller({ api, storage, now, rng, wait });
  ctl.setConfig({
    songs: { id: 'songs', name: '宝宝的歌' },
    poems: withPoems ? { id: 'poems', name: '唐诗' } : null,
    poemsOn: withPoems,
    ...cfg,
  });
  await ctl.loadLibrary();
  return { clock, api, ctl, rng, storage, now };
}

const isSong = (api, uri) => api.catalog.songs.some((s) => s.uri === uri);
const songsHeard = (api) => api.history.filter((h) => isSong(api, h.uri)).length + (api.cur && isSong(api, api.cur.uri) ? 1 : 0);

test('一轮 3 首、不点歌：放满三首就停在最后一首的结尾，之后怎么点都没用', async () => {
  const { clock, api, ctl } = await setup({ poems: true, seed: 4 });
  assert.equal(await ctl.start(), 'started');
  assert.equal(await run(ctl, clock, 10 * 60_000, () => ctl.view().kind === 'done'), true);

  assert.equal(api.playing, false, '播放器停下来了');
  assert.equal(songsHeard(api), 3);
  assert.deepEqual(
    api.history.map((h) => (isSong(api, h.uri) ? 'song' : 'poem')),
    ['song', 'poem', 'song', 'poem'],
    '前两首歌和两首唐诗完整放完',
  );
  assert.ok(api.history.every((h) => h.natural));
  const left = api.cur.dur - api.cur.pausedPos;
  assert.ok(left >= 0 && left <= LAST_CUT_MS, `最后一首停在结尾前 ${left} 毫秒`);
  assert.deepEqual(ctl.view().round, { total: 3, at: 3 });

  // 结束以后：小孩点什么都没用，过多久都一样
  for (let i = 0; i < 20; i++) {
    clock.t += 30_000;
    await ctl.poll();
    assert.equal(await ctl.tap(ctl.shelf()[i % 4]), 'locked');
  }
  assert.equal(api.playing, false);
  assert.equal(songsHeard(api), 3);

  // 家长再开一轮：从头数
  assert.equal(await ctl.start(), 'started');
  assert.deepEqual(ctl.view().round, { total: 3, at: 1 });
  assert.equal(api.playing, true);
});

test('一轮 3 首、每首都点：点的歌正好是下一首，总数还是三首，多出来的不会响', async () => {
  const { clock, api, ctl } = await setup({ poems: true, seed: 8, cfg: { pickWindow: 0 } });
  await ctl.start();
  const picks = [];
  for (let i = 0; i < 600 && ctl.view().kind !== 'done'; i++) {
    await run(ctl, clock, 1500);
    const v = ctl.view();
    if (v.kind === 'song' && v.canPick) {
      const s = ctl.shelf()[picks.length % 4];
      assert.equal(await ctl.tap(s), 'picked');
      picks.push({ uri: s.uri, during: v.item.uri });
    }
  }
  assert.equal(ctl.view().kind, 'done');
  assert.equal(picks.length, 2, '第一、第二首各点了一次；最后一首不接受点歌');
  assert.equal(songsHeard(api), 3);

  const order = [...api.history.map((h) => h.uri), api.cur.uri];
  assert.deepEqual(
    order.map((u) => (isSong(api, u) ? 'song' : 'poem')),
    ['song', 'poem', 'song', 'poem', 'song'],
  );
  assert.equal(order[0], picks[0].during);
  assert.equal(order[2], picks[0].uri, '第一次点的歌是第二首');
  assert.equal(order[4], picks[1].uri, '第二次点的歌是第三首');

  // 队列里还排着没放的（每点一首就多出一组）：停着就一直停着
  const before = api.history.length;
  await run(ctl, clock, 10 * 60_000);
  assert.equal(api.playing, false);
  assert.equal(api.history.length, before);
});

test('页面睡过了最后一首的结尾，后面排着的响了起来：醒来马上停，算这一轮结束', async () => {
  const { clock, api, ctl } = await setup({ seed: 5, cfg: { pickWindow: 0 } });
  await ctl.start();
  await run(ctl, clock, 3000);
  assert.equal(await ctl.tap(ctl.shelf()[0]), 'picked'); // 多排了一首
  await run(ctl, clock, 10 * 60_000, () => ctl.view().last === true);
  assert.equal(ctl.session.songs, 3);

  clock.t += 40_000; // 睡着了：最后一首放完，多出来的那首开始响
  await api.state();
  assert.equal(api.playing, true);
  await ctl.poll();
  assert.equal(ctl.view().kind, 'done');
  assert.equal(api.playing, false);
});

test('最后一首自己放完、后面没有别的：确认真的停了才算结束，期间不能点歌重新开始', async () => {
  const { clock, api, ctl } = await setup({ seed: 6 });
  await ctl.start();
  await run(ctl, clock, 10 * 60_000, () => ctl.view().last === true);

  clock.t += 70_000; // 睡过了结尾；这次没点过歌，队列正好放完
  await ctl.poll();
  assert.equal(api.cur, null);
  assert.notEqual(ctl.view().kind, 'done');
  assert.equal(await ctl.tap(ctl.shelf()[1]), 'locked');

  await run(ctl, clock, IDLE_CONFIRM_MS + 2000);
  assert.equal(ctl.view().kind, 'done');
  assert.equal(await ctl.tap(ctl.shelf()[1]), 'locked');
  assert.equal(songsHeard(api), 3);
});

test('家长在最后一首按"跳过"：这一轮直接结束，不会放出后面排着的', async () => {
  const { clock, api, ctl } = await setup({ seed: 7, cfg: { pickWindow: 0 } });
  await ctl.start();
  await run(ctl, clock, 3000);
  await ctl.tap(ctl.shelf()[2]);
  await run(ctl, clock, 10 * 60_000, () => ctl.view().last === true);
  const heard = api.history.length;
  assert.equal(await ctl.skip(), 'skipped');
  assert.equal(ctl.view().kind, 'done');
  assert.equal(api.playing, false);
  assert.equal(api.history.length, heard);
});

test('快唱完才能点（模拟的播放器）：前面点不动，最后一段点得动，点的歌照样是下一首', async () => {
  const { clock, api, ctl } = await setup({ seed: 9, cfg: { pickWindow: 10, sessionSongs: 0 } });
  await ctl.start();
  await run(ctl, clock, 4000);
  const v = ctl.view();
  assert.equal(v.kind, 'song');
  assert.ok(v.opensIn > 0);
  for (const s of ctl.shelf()) assert.equal(await ctl.tap(s), 'locked');

  await run(ctl, clock, v.opensIn + 500 - 0, () => ctl.view().canPick);
  assert.equal(ctl.view().canPick, true);
  const want = ctl.shelf()[3];
  assert.equal(await ctl.tap(want), 'picked');
  assert.equal(await ctl.tap(ctl.shelf()[0]), 'locked');

  const current = ctl.view().item.uri;
  await run(ctl, clock, 60_000, () => ctl.view().item && ctl.view().item.uri !== current);
  assert.equal(ctl.view().item.uri, want.uri);
  assert.ok(api.history.every((h) => h.natural));
});

test('只摆 4 首：自动往下放的也只在这 4 首里；设成 0 就是整个歌单', async () => {
  const { clock, api, ctl } = await setup({ seed: 10, cfg: { shelf: 4, sessionSongs: 0, pickWindow: 0 } });
  assert.deepEqual(
    ctl.shelf().map((s) => s.uri),
    ctl.lib.songs.slice(0, 4).map((s) => s.uri),
    '摆出来的是歌单最前面的 4 首',
  );
  await ctl.start();
  await run(ctl, clock, 30 * 60_000);
  await api.state();
  const allowed = new Set(ctl.shelf().map((s) => s.uri));
  assert.ok(api.history.length > 40);
  assert.ok(api.history.every((h) => allowed.has(h.uri)), '放过的每一首都在摆出来的 4 首里');

  ctl.setConfig({ shelf: 0 });
  assert.equal(ctl.shelf().length, ctl.lib.songs.length);
  ctl.setConfig({ shelf: 6 });
  assert.equal(ctl.shelf().length, 6);
});

test('不限首数：和以前一样一直放下去，没有"第几首"', async () => {
  const { clock, api, ctl } = await setup({ seed: 11, cfg: { sessionSongs: 0 } });
  await ctl.start();
  await run(ctl, clock, 20 * 60_000);
  assert.equal(ctl.view().round, null);
  assert.notEqual(ctl.view().kind, 'done');
  assert.equal(api.playing, true);
});
