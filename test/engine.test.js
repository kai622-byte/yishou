import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IDLE_CONFIRM_MS,
  PICK_GUARD_MS,
  applyPoll,
  buildList,
  classify,
  deriveView,
  makeSets,
  normPlayer,
  rowItem,
} from '../js/engine.js';

const song = (i, dur = 180000) => ({ uri: `spotify:track:s${i}`, name: `歌${i}`, by: '儿歌', img: '', dur });
const poem = (i, dur = 40000) => ({ uri: `spotify:track:p${i}`, name: `诗${i}`, by: '李白', img: '', dur });
const songs = [0, 1, 2, 3, 4].map((i) => song(i));
const poems = [0, 1, 2].map((i) => poem(i));
const sets = makeSets({ songs, poems });

const rawState = (item, { playing = true, progress = 30000 } = {}) => ({
  is_playing: playing,
  progress_ms: progress,
  item: item && {
    type: 'track',
    uri: item.uri,
    name: item.name,
    duration_ms: item.dur,
    artists: [{ name: item.by }],
    album: { images: [] },
  },
  device: { id: 'd', name: 'iPhone' },
});

const session = (over = {}) => ({ active: true, pick: null, pausedAt: null, silentSince: null, settleUntil: 0, ...over });

test('歌单的一行：新格式 item、旧格式 track、track 变成布尔值、空行、本地文件', () => {
  const t = { type: 'track', uri: 'spotify:track:a', name: 'A', duration_ms: 1000, artists: [{ name: 'X' }, { name: 'Y' }], album: { images: [{ url: 'big', width: 640 }, { url: 'mid', width: 300 }, { url: 'small', width: 64 }] } };
  assert.deepEqual(rowItem({ item: t }), { uri: 'spotify:track:a', name: 'A', by: 'X、Y', img: 'mid', dur: 1000 });
  assert.equal(rowItem({ item: t, track: true }).uri, 'spotify:track:a');
  assert.equal(rowItem({ track: t }).uri, 'spotify:track:a');
  assert.equal(rowItem({ track: true }), null);
  assert.equal(rowItem({ item: null }), null);
  assert.equal(rowItem({ is_local: true, item: t }), null);
  assert.equal(rowItem({ item: { ...t, is_playable: false } }), null);
  assert.equal(rowItem({ item: { ...t, uri: 'spotify:local:x' } }), null);

  const ep = { type: 'episode', uri: 'spotify:episode:e', name: '静夜思', duration_ms: 96000, show: { name: '宝宝巴士' }, images: [{ url: 'cover', width: 300 }] };
  assert.deepEqual(rowItem({ item: ep }), { uri: 'spotify:episode:e', name: '静夜思', by: '宝宝巴士', img: 'cover', dur: 96000 });
});

test('播放列表：歌和唐诗交替，开头是指定的那首，短歌单会循环凑够', () => {
  const uris = buildList(songs, poems, { first: songs[3], rng: () => 0.42 });
  assert.equal(uris[0], songs[3].uri);
  assert.equal(uris.length, 40);
  uris.forEach((u, i) => assert.equal(sets[i % 2 ? 'poems' : 'songs'].has(u), true));
  for (let i = 2; i < uris.length; i += 2) assert.notEqual(uris[i], uris[i - 2], '同一首歌不连着放');
  for (let i = 3; i < uris.length; i += 2) assert.notEqual(uris[i], uris[i - 2], '同一首诗不连着放');

  const noPoems = buildList(songs, [], {});
  assert.equal(noPoems.length, 20);
  assert.ok(noPoems.every((u) => sets.songs.has(u)));

  const many = Array.from({ length: 80 }, (_, i) => song(100 + i));
  assert.equal(buildList(many, poems, {}).length, 60, '一次最多 30 组');
  assert.deepEqual(buildList([], poems, {}), []);
});

test('认歌：URI 对不上时用歌名 + 歌手兜底', () => {
  assert.equal(classify(songs[1], sets), 'song');
  assert.equal(classify({ uri: 'spotify:track:relinked', name: ' 歌1 ', by: '儿歌、别人' }, sets), 'song');
  assert.equal(classify({ uri: 'spotify:track:relinked', name: '诗2', by: '李白' }, sets), 'poem');
  assert.equal(classify({ uri: 'spotify:track:zzz', name: '别的', by: '谁' }, sets), 'other');
  assert.equal(classify({ uri: 'spotify:track:zzz', name: '', by: '' }, sets), 'other');
});

test('歌在放：可以点下一首；快放完了、已经点过、唐诗在放，都不行', () => {
  const now = 1_000_000;
  const p = normPlayer(rawState(songs[0], { progress: 30000 }), now);
  assert.equal(deriveView(session(), p, sets, now).canPick, true);

  const late = normPlayer(rawState(songs[0], { progress: 180000 - PICK_GUARD_MS + 500 }), now);
  assert.equal(deriveView(session(), late, sets, now).canPick, false);

  // 状态是 30 秒进度时拿的，过了 146 秒没再更新：按时间推算也快放完了
  assert.equal(deriveView(session(), p, sets, now + 146000).canPick, false);

  const picked = session({ pick: { uri: songs[2].uri, name: '歌2', eta: now + 190000, until: now + 370000, during: songs[0].uri } });
  const v = deriveView(picked, p, sets, now);
  assert.equal(v.kind, 'song');
  assert.equal(v.canPick, false);
  assert.equal(v.pick.uri, songs[2].uri);

  const inPoem = deriveView(session(), normPlayer(rawState(poems[0], { progress: 5000 }), now), sets, now);
  assert.equal(inPoem.kind, 'poem');
  assert.ok(!inPoem.canPick && !inPoem.canStart);
});

test('换歌瞬间的空档不是后门：短暂没声音不让开始，持续够久才算停了', () => {
  const t0 = 2_000_000;
  let s = session();
  const stopped = normPlayer(rawState(songs[0], { playing: false, progress: 90000 }), t0);
  s = applyPoll(s, stopped, sets, t0);
  let v = deriveView(s, stopped, sets, t0 + 3000);
  assert.equal(v.kind, 'wait');
  assert.ok(!v.canStart && !v.canPick);

  v = deriveView(s, stopped, sets, t0 + IDLE_CONFIRM_MS + 1);
  assert.equal(v.kind, 'idle');
  assert.equal(v.canStart, true);

  // 中间又响了，重新计时
  const playing = normPlayer(rawState(songs[1]), t0 + 5000);
  s = applyPoll(s, playing, sets, t0 + 5000);
  assert.equal(s.silentSince, null);

  // 完全拿不到状态（Spotify 没有活动设备）也一样
  let n = applyPoll(session(), null, sets, t0);
  assert.equal(deriveView(n, null, sets, t0 + 1000).kind, 'wait');
  assert.equal(deriveView(n, null, sets, t0 + IDLE_CONFIRM_MS + 1).canStart, true);
  n = applyPoll(n, null, sets, t0 + 9000);
  assert.equal(n.silentSince, t0, '空档从第一次发现时算起');
});

test('点的歌出场就解锁；一直没见到（页面睡过头）到时间也解锁', () => {
  const t0 = 3_000_000;
  const pick = { uri: songs[2].uri, name: '歌2', by: '儿歌', during: songs[0].uri, eta: t0 + 60000, until: t0 + 240000 };
  let s = session({ pick });

  s = applyPoll(s, normPlayer(rawState(poems[1]), t0 + 30000), sets, t0 + 30000);
  assert.ok(s.pick, '唐诗还在放，没轮到');
  assert.equal(s.lastPoem, poems[1].uri);

  const arrived = applyPoll(s, normPlayer(rawState(songs[2], { progress: 1000 }), t0 + 61000), sets, t0 + 61000);
  assert.equal(arrived.pick, null);
  assert.equal(arrived.nowPicked.uri, songs[2].uri);

  const overslept = applyPoll(s, normPlayer(rawState(songs[4]), t0 + 600000), sets, t0 + 600000);
  assert.equal(overslept.pick, null);
  assert.equal(overslept.nowPicked ?? null, null);
});

test('刚发完指令的几秒内什么都不能点', () => {
  const now = 4_000_000;
  const p = normPlayer(rawState(songs[0]), now);
  const v = deriveView(session({ settleUntil: now + 3000 }), p, sets, now);
  assert.equal(v.kind, 'wait');
  assert.ok(!v.canPick && !v.canStart);
  assert.equal(deriveView(null, p, sets, now).kind, 'off');
});

test('播放状态里记着声音在哪台设备、音量多少（家长面板要显示）', () => {
  const raw = { is_playing: true, progress_ms: 0, item: null, device: { id: 'd1', name: '客厅音箱', type: 'Speaker', volume_percent: 0 } };
  assert.deepEqual(normPlayer(raw, 0).device, { id: 'd1', name: '客厅音箱', type: 'Speaker', volume: 0 });
  // 手机通常不报音量
  assert.equal(normPlayer({ ...raw, device: { id: 'd2', name: 'iPhone' } }, 0).device.volume, null);
  assert.equal(normPlayer({ ...raw, device: null }, 0).device, null);
});
