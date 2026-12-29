// 自己的音频文件这一层（js/files.js）：用假的 <audio> 和假的存储（_fakefiles.js）钉住我们这边的逻辑。
// iPhone 上真的能不能出声，这里测不到。

import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOJI, LocalFiles, MAX_FILE_BYTES, cleanName, emojiArt, extOf, makeProbe, mimeOf, uniqueName } from '../js/files.js';
import { Controller, explain } from '../js/controller.js';
import { JPEG, PNG, id3, mp3, mp4, pictureFrame, textFrame, wav } from './_audiofiles.js';
import { FakeAudio, POEMS, SONGS, fakeFile, fakeUrls, memoryDb, poemFiles, songFiles } from './_fakefiles.js';
import { makeClock, memStore, rngFrom, run } from './_kit.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0)); // 让读文件这些异步的事做完

function makeApi({ thumb = async (bytes, type) => ({ bytes, type }), grace = 80, db = memoryDb(), probeTimeout = 30 } = {}) {
  const { clock, now, wait } = makeClock();
  const urls = fakeUrls();
  const audio = new FakeAudio({ now, registry: urls.registry });
  const aux = new FakeAudio({ now, registry: urls.registry });
  const probeEl = new FakeAudio({ now, registry: urls.registry });
  const events = { change: 0, problems: [] };
  let n = 0;
  const api = new LocalFiles({
    db,
    audio,
    aux,
    urls,
    probe: makeProbe({ createAudio: () => probeEl, urls, timeout: probeTimeout }),
    thumb,
    here: 'mobile',
    now,
    newId: () => `t${++n}`,
    grace,
    onChange: () => void events.change++,
    onProblem: (e) => void events.problems.push(e),
  });
  return { clock, now, wait, urls, audio, aux, probeEl, db, api, events };
}

// 歌库里放好 12 首歌、5 首唐诗
async function stocked(opts = {}) {
  const kit = makeApi(opts);
  await kit.api.refresh();
  await kit.api.importFiles(songFiles(), { list: 'songs' });
  await kit.api.importFiles(poemFiles(), { list: 'poems' });
  return kit;
}

async function setup({ poems = true, seed = 1, cfg = {}, warm = true, ...opts } = {}) {
  const kit = await stocked(opts);
  const rng = rngFrom(seed);
  const storage = memStore();
  const ctl = new Controller({ api: kit.api, storage, now: kit.now, rng, wait: kit.wait, here: 'mobile' });
  ctl.setConfig({
    songs: { id: 'songs', name: '小孩的歌' },
    poems: poems ? { id: 'poems', name: '唐诗' } : null,
    poemsOn: poems,
    shelf: 0,
    pickWindow: 0,
    sessionSongs: 0,
    ...cfg,
  });
  await ctl.loadLibrary();
  if (warm) await kit.api.warm([...ctl.lib.songs, ...ctl.lib.poems].map((s) => s.uri));
  return { ...kit, ctl, rng, storage };
}

const uri = (api, name) => `file:${api.rows.find((r) => r.name === name).id}`;
const kindOf = (id) => (POEMS.some(([n]) => n === id) ? 'poem' : SONGS.some(([n]) => n === id) ? 'song' : 'other');

// —— 文件名、类型 ——

test('歌名从文件名来：去掉扩展名和专辑里的曲目号，别的数字不动', () => {
  assert.equal(cleanName('小星星.mp3'), '小星星');
  assert.equal(cleanName('05 小星星.m4a'), '小星星');
  assert.equal(cleanName('05 - Twinkle Twinkle.mp3'), 'Twinkle Twinkle');
  assert.equal(cleanName('05.小星星.mp3'), '小星星');
  assert.equal(cleanName('10 Little Indians.mp3'), '10 Little Indians', '10 可能是歌名的一部分');
  assert.equal(cleanName('5 Little Monkeys.mp3'), '5 Little Monkeys');
  assert.equal(cleanName('007 Theme.mp3'), '007 Theme');
  assert.equal(cleanName('01.mp3'), '01', '只有数字就留着');
  assert.equal(cleanName('two_little__tigers.MP3'), 'two little tigers');
  assert.equal(cleanName('/private/var/tmp/新录音 3.m4a'), '新录音 3');
  assert.equal(cleanName('没有扩展名'), '没有扩展名');
  assert.equal(cleanName('很'.repeat(200) + '.mp3').length, 60);
  assert.equal(extOf('a.b.M4A'), 'm4a');
  assert.equal(extOf('noext'), '');
});

test('歌名不重复：重了加数字（不分大小写）', () => {
  const taken = new Set(['小星星', 'abc', 'abc 2']);
  assert.equal(uniqueName('两只老虎', taken), '两只老虎');
  assert.equal(uniqueName('小星星', taken), '小星星 2');
  assert.equal(uniqueName('ABC', taken), 'ABC 3');
  assert.equal(uniqueName('', taken), '没有名字');
});

test('文件类型：认得出内容就按内容；认不出再看浏览器说的、看扩展名', () => {
  assert.equal(mimeOf({ name: 'a.bin', type: 'application/octet-stream' }, 'mp3'), 'audio/mpeg');
  assert.equal(mimeOf({ name: 'a.m4a', type: 'audio/x-m4a' }, 'mp4'), 'audio/mp4', 'iPhone 给 m4a 报的类型，统一成 Safari 最认的写法');
  assert.equal(mimeOf({ name: 'a.mov', type: 'video/quicktime' }, 'mp4'), 'video/quicktime', '视频也能当歌放，只出声音');
  assert.equal(mimeOf({ name: 'a.m4a', type: '' }, 'mp4'), 'audio/mp4');
  assert.equal(mimeOf({ name: 'a.dat', type: '' }, 'mp4'), 'audio/mp4');
  assert.equal(mimeOf({ name: 'a.wav', type: 'audio/x-wav' }, 'wav'), 'audio/wav');
  assert.equal(mimeOf({ name: 'a.mp3', type: 'audio/mp3' }), 'audio/mpeg');
  assert.equal(mimeOf({ name: 'a.wma', type: '' }), 'audio/x-ms-wma');
  assert.equal(mimeOf({ name: 'a.pdf', type: 'application/pdf' }), '');
  assert.equal(mimeOf({ name: 'a.caf', type: 'audio/x-caf; codecs=lpcm' }), 'audio/x-caf');
});

// —— 导入 ——

test('导入：歌名取标签里的，没有就用文件名；时长听播放器的；顺序就是选的顺序', async () => {
  const { api, db } = makeApi();
  await api.refresh();
  const tagged = mp3({ tag: id3({ frames: [textFrame('TIT2', '小星星'), textFrame('TPE1', '儿歌合唱团')] }), frames: 2 });
  const steps = [];
  const res = await api.importFiles(
    [fakeFile('track01.mp3', { sec: 28, prefix: tagged }), fakeFile('05 两只老虎.mp3', { sec: 24 }), fakeFile('数鸭子.m4a', { sec: 26, type: 'audio/x-m4a' })],
    { list: 'songs', onProgress: (i, n, name) => steps.push([i, n, name]) },
  );
  assert.deepEqual(res.skipped, []);
  assert.equal(res.stopped, null);
  assert.deepEqual(
    api.list('songs').map((r) => [r.name, r.by, r.dur, r.order, r.type, r.broken]),
    [
      ['小星星', '儿歌合唱团', 28000, 1, 'audio/mpeg', false],
      ['两只老虎', '', 24000, 2, 'audio/mpeg', false],
      ['数鸭子', '', 26000, 3, 'audio/mp4', false], // iPhone 报的 audio/x-m4a 统一成 audio/mp4
    ],
  );
  assert.deepEqual(steps, [
    [0, 3, 'track01.mp3'],
    [1, 3, '05 两只老虎.mp3'],
    [2, 3, '数鸭子.m4a'],
    [3, 3, ''],
  ]);
  assert.equal(db.rows.size, 3);
  assert.ok(db.sounds.get('t1') instanceof ArrayBuffer, '音频按原始字节存，不存 Blob');
  assert.equal(api.totalBytes(), [...db.sounds.values()].reduce((n, b) => n + b.byteLength, 0));

  // 再加两首：接在后面
  await api.importFiles([fakeFile('拔萝卜.mp3', { sec: 22 }), fakeFile('找朋友.mp3', { sec: 20 })], { list: 'songs' });
  assert.deepEqual(
    api.list('songs').map((r) => r.name),
    ['小星星', '两只老虎', '数鸭子', '拔萝卜', '找朋友'],
  );
});

test('导入：文件里带封面就用它（缩小以后存）；没有就给一个图案，一首一个样', async () => {
  const shrunk = [];
  const { api, db, urls } = makeApi({
    thumb: async (bytes, type) => {
      shrunk.push([bytes.byteLength, type]);
      return { bytes: new Uint8Array([1, 2, 3]).buffer, type: 'image/jpeg' };
    },
  });
  await api.refresh();
  const withCover = mp4({ title: '两只老虎', artist: '儿歌', cover: PNG, duration: 24000 });
  await api.importFiles([fakeFile('a.m4a', { sec: 24, prefix: withCover, type: 'audio/x-m4a' }), fakeFile('小星星.mp3'), fakeFile('数鸭子.mp3')], { list: 'songs' });

  const [tiger, star, duck] = api.list('songs');
  assert.equal(tiger.name, '两只老虎');
  assert.equal(tiger.type, 'audio/mp4');
  assert.deepEqual([tiger.art.kind, tiger.art.from, tiger.art.type, tiger.hasCover], ['image', 'cover', 'image/jpeg', true]);
  assert.deepEqual(shrunk, [[PNG.length, 'image/png']], '交给缩图的只有图片那一段，不是整个文件');
  assert.equal(db.rows.get(tiger.id).art.bytes.byteLength, 3, '存下来的是缩小后的图');

  assert.equal(star.art.kind, 'emoji');
  assert.equal(star.hasCover, false);
  assert.notEqual(star.art.emoji, duck.art.emoji, '两首歌的图案不一样');
  assert.ok(EMOJI.includes(star.art.emoji));

  const items = await api.playlistItems('songs');
  assert.equal(items[0].img, api.imgOf(tiger));
  assert.ok(items[0].img.startsWith('fake:'), '封面是一个 blob 地址');
  assert.equal(urls.registry.get(items[0].img).type, 'image/jpeg');
  assert.equal(api.imgOf(tiger), items[0].img, '同一张图不重复建地址');
  assert.ok(items[1].img.startsWith('data:image/svg+xml'));
  assert.equal(items[1].img, emojiArt(star.art.emoji, star.art.color));

  // 唐诗没有封面时都用同一个图案
  await api.importFiles([fakeFile('静夜思.mp3', { sec: 9 })], { list: 'poems' });
  assert.equal(api.list('poems')[0].art.emoji, '📜');
});

test('导入：缩不了的封面，原图不大就直接留着；标签里读出来的那一段要单独拷一份再存', async () => {
  const { api, db } = makeApi({ thumb: async () => null });
  await api.refresh();
  const withCover = mp3({ tag: id3({ frames: [textFrame('TIT2', '歌'), pictureFrame(JPEG)] }), frames: 3 });
  await api.importFiles([fakeFile('a.mp3', { prefix: withCover })], { list: 'songs' });
  const saved = db.rows.get(api.list('songs')[0].id);
  assert.equal(saved.art.type, 'image/jpeg');
  assert.equal(saved.art.bytes.byteLength, JPEG.length, '只存了图片本身，没有把整首歌再存一遍');
  assert.deepEqual(Array.from(new Uint8Array(saved.art.bytes)), Array.from(JPEG));
});

test('导入：重复的、空的、太大的、读不出来的、不是音频的，各有各的说法，不影响别的文件', async () => {
  const { api } = makeApi();
  await api.refresh();
  await api.importFiles([fakeFile('小星星.mp3', { sec: 28 })], { list: 'songs' });

  const unreadable = { name: '云盘里没下载的.mp3', type: 'audio/mpeg', size: 1000, arrayBuffer: async () => Promise.reject(new Error('WebKitBlobResource error 1')) };
  const huge = { name: '有声书.m4a', type: 'audio/x-m4a', size: MAX_FILE_BYTES + 1, arrayBuffer: async () => assert.fail('太大的文件不该读进内存') };
  const res = await api.importFiles(
    [
      fakeFile('换了个名字.mp3', { sec: 28, label: '小星星' }), // 内容和已有的一模一样
      new File([], '空的.mp3', { type: 'audio/mpeg' }),
      huge,
      unreadable,
      fakeFile('说明书.pdf', { bad: true, type: 'application/pdf' }),
      fakeFile('照片.jpg', { bad: true, type: 'image/jpeg' }),
      fakeFile('两只老虎.mp3', { sec: 24 }),
    ],
    { list: 'songs' },
  );
  assert.deepEqual(res.skipped, [
    { name: '换了个名字.mp3', why: 'dup' },
    { name: '空的.mp3', why: 'empty' },
    { name: '有声书.m4a', why: 'big' },
    { name: '云盘里没下载的.mp3', why: 'unreadable' },
    { name: '说明书.pdf', why: 'format' },
    { name: '照片.jpg', why: 'format' },
  ]);
  assert.deepEqual(
    res.added.map((r) => r.name),
    ['两只老虎'],
  );

  // 已经在"小孩的歌"里的，不能再加进"唐诗"：一首曲子只能算一边
  const again = await api.importFiles([fakeFile('小星星.mp3', { sec: 28 })], { list: 'poems' });
  assert.deepEqual(again.skipped, [{ name: '小星星.mp3', why: 'dup-other' }]);

  // 同一次里选了两个一样的
  const twice = await api.importFiles([fakeFile('数鸭子.mp3'), fakeFile('数鸭子 副本.mp3', { label: '数鸭子' })], { list: 'songs' });
  assert.deepEqual(twice.skipped, [{ name: '数鸭子 副本.mp3', why: 'dup' }]);
  assert.equal(api.list('songs').length, 3);
});

test('导入：歌名和已有的重了就加数字，哪怕一个在歌里、一个在唐诗里', async () => {
  const { api } = makeApi();
  await api.refresh();
  await api.importFiles([fakeFile('新录音.m4a', { label: 'a' }), fakeFile('新录音.m4a', { label: 'b' })], { list: 'songs' });
  await api.importFiles([fakeFile('新录音.m4a', { label: 'c' })], { list: 'poems' });
  assert.deepEqual(
    api.rows.map((r) => r.name),
    ['新录音 3', '新录音', '新录音 2'],
  ); // 唐诗排在前面（按表名），歌在后面
});

test('导入：认得出格式、播放器却放不了（比如带版权保护）：收下但标成放不出来，不摆给小孩；试听放出来了就摘掉标记', async () => {
  const { api, aux } = makeApi();
  await api.refresh();
  // 内容是正经的 M4A 结构，但假的播放器不认（没有 FAKE 记号）
  const locked = new File([mp4({ title: '带保护的歌', duration: 200000 })], 'protected.m4p', { type: 'audio/x-m4p' });
  const res = await api.importFiles([locked, fakeFile('小星星.mp3')], { list: 'songs' });
  assert.equal(res.added.length, 2);
  const row = api.list('songs')[0];
  assert.deepEqual([row.name, row.broken, row.dur], ['带保护的歌', true, 200000]);
  assert.deepEqual(
    (await api.playlistItems('songs')).map((s) => s.name),
    ['小星星'],
    '放不出来的不在给小孩的歌单里',
  );
  assert.equal((await api.playlists())[0].count, 1);

  // 家长点试听：还是放不出来
  await assert.rejects(api.preview(row.id), (e) => e.code === 'file-broken' && explain(e).detail === '带保护的歌');
  assert.equal(api.list('songs')[0].broken, true);
  assert.equal(api.previewing, null);

  // 换一种情况：导入时误判了，试听其实放得出来
  await api.save(api.list('songs')[1], { broken: true });
  assert.equal((await api.playlistItems('songs')).length, 0);
  let stopped = 0;
  assert.equal(await api.preview(api.list('songs')[1].id, { onStop: () => void stopped++ }), true);
  assert.equal(aux.paused, false);
  assert.equal(api.list('songs')[1].broken, false, '放出来了：标记自动摘掉');
  assert.equal((await api.playlistItems('songs')).length, 1);
  api.stopPreview();
  assert.equal(stopped, 1);
  assert.equal(aux.paused, true);
});

test('导入：iPhone 不肯在点击之外读文件信息时，不干等：连着两次等不来就不试了，时长先用文件里写的', async () => {
  const { api, probeEl } = makeApi({ probeTimeout: 25 });
  await api.refresh();
  probeEl.lazy = true; // 没在点击里碰过，就不读
  probeEl.gesture = false;
  const files = [1, 2, 3, 4].map((i) => fakeFile(`歌${i}.m4a`, { sec: 30, type: 'audio/x-m4a', prefix: mp4({ duration: 30000 + i }) }));
  const t0 = Date.now();
  const res = await api.importFiles(files, { list: 'songs' });
  assert.ok(Date.now() - t0 < 25 * 2 + 200, '只等了两次');
  assert.equal(res.added.length, 4);
  assert.deepEqual(
    api.list('songs').map((r) => [r.dur, r.broken]),
    [
      [30001, false],
      [30002, false],
      [30003, false],
      [30004, false],
    ],
  );

  // 点"添加"的那一下先碰一下播放器（bless）：之后就读得出来了
  probeEl.gesture = true;
  api.probe.bless();
  probeEl.gesture = false;
  const more = await api.importFiles([fakeFile('歌5.mp3', { sec: 41 })], { list: 'songs' });
  assert.equal(more.added[0].dur, 41000);

  // 没试出来、内容也认不出是什么的：自称是音频才收
  probeEl.unlocked = false;
  const odd = await api.importFiles([fakeFile('怪格式.wma', { type: '' }), fakeFile('文档.txt', { type: 'text/plain' })], { list: 'songs' });
  assert.deepEqual(
    odd.added.map((r) => [r.name, r.dur]),
    [['怪格式', 0]],
  );
  assert.deepEqual(odd.skipped, [{ name: '文档.txt', why: 'format' }]);
});

test('导入：存储空间满了就停下，前面加好的留着，后面的都算没加', async () => {
  const { api, db } = makeApi();
  await api.refresh();
  const files = songFiles().slice(0, 4);
  const original = db.add;
  let n = 0;
  db.add = async (row, bytes) => {
    if (++n > 2) throw Object.assign(new Error('QuotaExceededError'), { code: 'file-full' });
    return original(row, bytes);
  };
  const res = await api.importFiles(files, { list: 'songs' });
  assert.equal(res.stopped, 'full');
  assert.deepEqual(
    res.added.map((r) => r.name),
    ['小星星', '两只老虎'],
  );
  assert.deepEqual(
    res.skipped.map((s) => s.why),
    ['full', 'full'],
  );
  assert.equal(api.list('songs').length, 2);
  assert.equal(n, 3, '满了以后不再往里写');
});

// —— 管理歌单 ——

test('改名、挪顺序、删除：都立刻存下来', async () => {
  const { api, db, urls } = await stocked();
  const names = () => api.list('songs').map((r) => r.name);
  const [star, tiger, rabbit] = api.list('songs');

  assert.equal((await api.rename(star.id, '  一闪一闪   亮晶晶 ')).name, '一闪一闪 亮晶晶');
  assert.equal((await api.rename(tiger.id, '一闪一闪 亮晶晶')).name, '一闪一闪 亮晶晶 2', '不能和别的歌重名');
  assert.equal((await api.rename(rabbit.id, '   ')).name, '小兔子乖乖', '空名字不算');
  assert.equal(db.rows.get(star.id).name, '一闪一闪 亮晶晶');

  assert.equal(await api.move(rabbit.id, -1), true);
  assert.deepEqual(names().slice(0, 3), ['一闪一闪 亮晶晶', '小兔子乖乖', '一闪一闪 亮晶晶 2']);
  assert.equal(await api.move(star.id, -1), false, '已经在最前面');
  assert.equal(await api.move(star.id, 1), true);
  assert.deepEqual(names().slice(0, 3), ['小兔子乖乖', '一闪一闪 亮晶晶', '一闪一闪 亮晶晶 2']);
  const last = api.list('songs').at(-1);
  assert.equal(await api.move(last.id, 1), false, '已经在最后面');
  assert.deepEqual(
    api.list('poems').map((r) => r.name),
    POEMS.map(([n]) => n),
    '挪歌不影响唐诗',
  );

  await api.warm([`file:${star.id}`]);
  const warmUrl = api.warmed.get(star.id).url;
  await api.remove(star.id);
  assert.equal(names().includes('一闪一闪 亮晶晶'), false);
  assert.equal(db.rows.has(star.id), false);
  assert.equal(db.sounds.has(star.id), false, '音频也一起删了');
  assert.ok(urls.revoked.includes(warmUrl), '备在内存里的那份也放掉');
  await assert.rejects(api.remove(star.id), (e) => e.code === 'file-missing');
});

test('换图：选图案、选照片、换回文件自带的封面', async () => {
  const { api, urls } = makeApi();
  await api.refresh();
  const withCover = mp3({ tag: id3({ frames: [textFrame('TIT2', '小星星'), pictureFrame(JPEG)] }), frames: 2 });
  await api.importFiles([fakeFile('a.mp3', { prefix: withCover })], { list: 'songs' });
  const id = api.list('songs')[0].id;
  const coverUrl = api.imgOf(api.byId.get(id));

  const emoji = await api.setEmoji(id, '🐯');
  assert.deepEqual([emoji.art.kind, emoji.art.emoji], ['emoji', '🐯']);
  assert.equal(emoji.hasCover, true, '文件里还是有封面的，只是现在没用它');
  assert.ok(api.imgOf(emoji).startsWith('data:image/svg+xml'));

  const photo = await api.setPhoto(id, new File([PNG], 'IMG_0001.png', { type: 'image/png' }));
  assert.deepEqual([photo.art.kind, photo.art.from, photo.art.type], ['image', 'photo', 'image/png']);
  const photoUrl = api.imgOf(photo);
  assert.notEqual(photoUrl, coverUrl);

  const back = await api.restoreCover(id);
  assert.deepEqual([back.art.kind, back.art.from, back.art.type], ['image', 'cover', 'image/jpeg']);
  const again = api.imgOf(back);
  assert.notEqual(again, photoUrl);
  assert.ok(urls.revoked.includes(photoUrl), '换掉的图的地址要收回');

  // 不是图片的文件当照片：不收
  const none = makeApi({ thumb: async () => null });
  await none.api.refresh();
  await none.api.importFiles([fakeFile('b.mp3')], { list: 'songs' });
  await assert.rejects(none.api.setPhoto(none.api.list('songs')[0].id, new File(['not an image'], 'x.txt')), (e) => e.code === 'file-image');
});

// —— 播放 ——

test('没在放东西时状态是 null；放起来以后和 Spotify 的状态一个形状', async () => {
  const { api, clock, urls } = await stocked();
  assert.equal(api.state(), null);
  const a = uri(api, '数鸭子');
  const b = uri(api, '找朋友');
  await api.play({ uris: [a, b], loop: false });
  clock.t += 5000;
  const st = api.state();
  assert.equal(st.is_playing, true);
  assert.equal(st.ended, false);
  assert.equal(st.progress_ms, 5000);
  assert.equal(st.item.uri, a);
  assert.equal(st.item.name, '数鸭子');
  assert.equal(st.item.duration_ms, 26000);
  assert.deepEqual(st.item.artists, [{ name: '' }]);
  assert.equal(st.item.album.images.length, 1);
  assert.ok(st.item.album.images[0].url.startsWith('data:image/svg+xml'));
  assert.deepEqual(st.device, { id: 'this-page', name: '这台手机', type: 'Smartphone', is_active: true, is_restricted: false, volume_percent: null });
  assert.equal(urls.registry.get(api.audio.src).type, 'audio/mpeg', 'Blob 带着类型：blob 地址没有扩展名，Safari 靠它认格式');

  await api.pause();
  clock.t += 60_000;
  assert.equal(api.state().is_playing, false);
  assert.equal(api.state().progress_ms, 5000);
  await api.resume();
  clock.t += 1000;
  assert.equal(api.state().is_playing, true);
  assert.equal(api.state().progress_ms, 6000);
});

test('文件备在内存里时：点下去的当下就发出"播放"，中间一步都不等', async () => {
  const { api, audio, db } = await stocked();
  const first = uri(api, '小星星');
  await api.warm([first, uri(api, '两只老虎')]);
  const reads = db.reads;
  audio.gesture = false; // 只有同步发出的那一下才算是手指点的
  let inTap = true;
  const realPlay = audio.play.bind(audio);
  audio.play = () => {
    audio.gesture = inTap;
    return realPlay();
  };
  const pending = api.play({ uris: [first, uri(api, '两只老虎')], loop: false });
  inTap = false;
  assert.equal(audio.calls.play, 1, '调用 play 的当下就发出了，没有先等别的');
  assert.equal(audio.calls.load, 0, '已经装着要放的歌，不需要另外领资格');
  await pending;
  assert.equal(db.reads, reads, '没有再去读文件');
  assert.equal(audio.paused, false);
  assert.equal(api.unlocked, true);
});

test('文件还没读进内存：先趁点击碰一下播放器领好资格，读完再放；出过声以后不用再领', async () => {
  const { api, audio, db } = await stocked();
  const first = uri(api, '小星星');
  assert.equal(api.warmed.size, 0);
  audio.gesture = false;
  let inTap = true;
  const realLoad = audio.load.bind(audio);
  audio.load = () => {
    audio.gesture = inTap;
    return realLoad();
  };
  const pending = api.play({ uris: [first], loop: false });
  inTap = false;
  assert.equal(audio.calls.load, 1, '点击的当下先 load() 一下');
  assert.equal(audio.calls.play, 0, '文件还在读');
  await pending;
  assert.equal(audio.calls.play, 1);
  assert.equal(audio.paused, false, '读完以后的 play() 不在点击里，但播放器已经领过资格');
  assert.equal(db.reads >= 1, true);

  // 第二次开始：这个播放器已经出过声，不再 load()（否则会把别的东西清掉）
  await api.play({ uris: [uri(api, '拔萝卜')], loop: false });
  assert.equal(audio.calls.load, 1);
  assert.equal(audio.paused, false);
});

test('小孩一点格子就先领资格（bless）；播放器里装着歌的时候不碰它', async () => {
  const { api, audio, clock } = await stocked();
  api.bless();
  assert.equal(audio.calls.load, 1);
  assert.equal(audio.unlocked, true);

  await api.warm([uri(api, '小星星')]);
  await api.play({ uris: [uri(api, '小星星')], loop: false });
  clock.t += 3000;
  api.bless();
  api.bless();
  assert.equal(audio.calls.load, 1, '在放的时候 load() 会把歌掐掉');
  assert.equal(api.state().progress_ms, 3000);
  assert.equal(audio.history.length, 0);
});

test('浏览器不让出声：报 tap-to-play，歌已经装好；再点一下（resume）在点击的当下直接放', async () => {
  const { api, audio } = await stocked();
  const list = [uri(api, '小星星'), uri(api, '两只老虎')];
  await api.warm(list);
  audio.gesture = false;
  await assert.rejects(api.play({ uris: list, loop: false }), (e) => e.code === 'tap-to-play' && explain(e).kind === 'tap-to-play');
  assert.equal(api.cur.uri, list[0], '队已经排好了');
  assert.equal(api.state().is_playing, false);
  assert.equal(api.unlocked, false);

  api.bless();
  assert.equal(audio.calls.load, 0, '装着歌的播放器不能 load()');

  audio.gesture = true;
  const calls = audio.calls.play;
  const pending = api.resume();
  assert.equal(audio.calls.play, calls + 1, 'resume 的当下就发出了播放');
  await pending;
  assert.equal(api.state().is_playing, true);
  assert.equal(api.state().item.name, '小星星');
});

test('一首放完自动接下一首，中间没有空档；队放完就停，并且明说"放完了"', async () => {
  const { api, audio, clock, events } = await stocked();
  const list = ['小星星', '静夜思', '两只老虎'].map((n) => uri(api, n));
  await api.warm(list);
  await api.play({ uris: list, loop: false });
  const t0 = clock.t;
  clock.t += 28_000 + 4000; // 小星星 28 秒
  let st = api.state();
  assert.equal(st.item.name, '静夜思');
  assert.equal(st.progress_ms, 4000, '下一首从上一首结束的那一刻开始');
  assert.equal(st.is_playing, true);
  assert.ok(events.change > 0, '换歌会主动通知');

  clock.t += 5000 + 24_000 + 10_000; // 静夜思 9 秒，两只老虎 24 秒
  st = api.state();
  assert.equal(st.is_playing, false);
  assert.equal(st.ended, true);
  assert.equal(st.item.name, '两只老虎', '停在最后一首上');
  assert.deepEqual(
    audio.history.map((h) => [h.id, h.startAt - t0, h.natural]),
    [
      ['小星星', 0, true],
      ['静夜思', 28_000, true],
      ['两只老虎', 37_000, true],
    ],
  );
  await api.resume(); // 放完了，没有可以接着放的
  assert.equal(api.state().is_playing, false);
});

test('循环：放到队尾再从头来', async () => {
  const { api, audio, clock } = await stocked();
  const list = ['找朋友', '咏鹅'].map((n) => uri(api, n)); // 20 秒 + 7 秒
  await api.warm(list);
  await api.play({ uris: list, loop: true });
  clock.t += 27_000 * 3 + 5000;
  const st = api.state();
  assert.equal(st.item.name, '找朋友');
  assert.equal(st.progress_ms, 5000);
  assert.equal(st.ended, false);
  assert.deepEqual(
    audio.history.map((h) => h.id),
    ['找朋友', '咏鹅', '找朋友', '咏鹅', '找朋友', '咏鹅'],
  );
});

test('点歌入队：唐诗和歌排在当前这首的紧后面，先唐诗后歌；后面原来排着的往后挪', async () => {
  const { api, audio, clock } = await stocked();
  const [a, pa, b] = ['小星星', '静夜思', '两只老虎'].map((n) => uri(api, n));
  await api.warm([a, pa, b, uri(api, '春晓'), uri(api, '捉泥鳅')]);
  await api.play({ uris: [a, pa, b], loop: false });
  clock.t += 5000;
  await api.enqueueNext([uri(api, '春晓'), uri(api, '捉泥鳅')]);
  assert.deepEqual(
    api.queue.map((u) => api.byId.get(u.replace('file:', '')).name),
    ['小星星', '春晓', '捉泥鳅', '静夜思', '两只老虎'],
  );
  clock.t += 200_000;
  api.state();
  assert.deepEqual(
    audio.history.map((h) => h.id),
    ['小星星', '春晓', '捉泥鳅', '静夜思', '两只老虎'],
  );
  assert.ok(audio.history.every((h) => h.natural));
  await assert.rejects(api.enqueueNext([a]), (e) => e.code === 'file-other', '队放完了，没有"当前这首"可以插在后面');
});

test('家长的暂停、继续、跳过；暂停着跳过：换到下一首但不出声', async () => {
  const { api, audio, clock } = await stocked();
  const list = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(api, n));
  await api.warm(list);
  await api.play({ uris: list, loop: false });
  clock.t += 10_000;
  await api.next();
  let st = api.state();
  assert.deepEqual([st.item.name, st.progress_ms, st.is_playing], ['两只老虎', 0, true]);
  assert.deepEqual(
    audio.history.map((h) => [h.id, h.natural]),
    [['小星星', false]],
  );

  clock.t += 4000;
  await api.pause();
  await api.next();
  st = api.state();
  assert.deepEqual([st.item.name, st.is_playing], ['数鸭子', false]);
  clock.t += 30_000;
  assert.equal(api.state().progress_ms, 0, '暂停着，没有往前走');
  await api.resume();
  clock.t += 2000;
  assert.deepEqual([api.state().progress_ms, api.state().is_playing], [2000, true]);

  await api.next(); // 最后一首也跳过：队放完了
  assert.equal(api.state().ended, true);
});

test('"放完这首就停"：这首完整放完，后面排着的不放', async () => {
  const { api, audio, clock } = await stocked();
  const list = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(api, n));
  await api.warm(list);
  await api.play({ uris: list, loop: true });
  clock.t += 28_000 + 3000;
  api.state();
  api.stopAfterCurrent();
  api.stopAfterCurrent();
  clock.t += 60_000;
  const st = api.state();
  assert.equal(st.ended, true);
  assert.equal(st.is_playing, false);
  assert.deepEqual(
    audio.history.map((h) => [h.id, h.natural]),
    [
      ['小星星', true],
      ['两只老虎', true],
    ],
  );
  assert.equal(audio.history[1].endAt - audio.history[1].startAt, 24_000, '放到了最后一毫秒');
});

test('换歌的那一下文件还没读完：照样算在放，读完自己接上；这期间家长按了暂停就先不出声', async () => {
  const { api, audio, clock, db } = await stocked();
  const [a, b, c] = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(api, n));
  await api.warm([a]);
  let open;
  db.gate = new Promise((resolve) => {
    open = resolve;
  });
  await api.play({ uris: [a, b, c], loop: false });
  clock.t += 28_500; // 小星星放完了，下一首还卡在读文件上
  let st = api.state();
  assert.deepEqual([st.item.name, st.is_playing, st.progress_ms], ['两只老虎', true, 0], '读文件的空档里也算在放，不能让小孩趁机重新开始');
  clock.t += 700;
  open();
  db.gate = null;
  await tick();
  clock.t += 1000;
  st = api.state();
  assert.deepEqual([st.item.name, st.is_playing, st.progress_ms], ['两只老虎', true, 1000]);
  assert.equal(audio.history.length, 1);

  // 同样的空档里家长按了暂停
  db.gate = new Promise((resolve) => {
    open = resolve;
  });
  api.dropWarm(c.replace('file:', ''));
  clock.t += 24_000;
  api.state();
  assert.equal(api.cur.pending, true);
  await api.pause();
  open();
  db.gate = null;
  await tick();
  st = api.state();
  assert.deepEqual([st.item.name, st.is_playing], ['数鸭子', false]);
  clock.t += 5000;
  assert.equal(api.state().progress_ms, 0);
  await api.resume();
  clock.t += 1500;
  assert.deepEqual([api.state().progress_ms, api.state().is_playing], [1500, true]);
});

// 这首歌在这台设备上还没确认放得出来过（导入时没试出来）
function unverified(kit, name) {
  const id = uri(kit.api, name).replace('file:', '');
  kit.api.byId.get(id).played = false;
  kit.db.rows.get(id).played = false;
  return id;
}

const garbage = () => new TextEncoder().encode('corrupted').buffer;
const settle = async (n = 8) => {
  for (let i = 0; i < n; i++) await tick();
};

test('放到一首放不出来的：换个新地址再试一次，还不行就告诉家长、接着放下一首；从没放出来过的才标上"放不出来"', async () => {
  const { api, audio, clock, db, events } = await stocked();
  const names = ['小星星', '两只老虎', '数鸭子', '拔萝卜', '找朋友'];
  const list = names.map((n) => uri(api, n));
  const badId = unverified({ api, db }, '两只老虎');
  db.sounds.set(badId, garbage());
  await api.warm(list);
  await api.play({ uris: list, loop: false });
  const reads = db.reads;
  clock.t += 28_000 + 2000;
  api.state();
  // 第一次没放出来：先不报，占着位置重读一遍
  assert.equal(api.state().item.name, '两只老虎');
  assert.equal(api.state().is_playing, true, '重试的空档里也算在放，小孩不能趁机重新开始');
  assert.equal(events.problems.length, 0);
  await settle();
  assert.equal(db.reads, reads + 1, '从存储里重新读了一遍');
  clock.t += 1000;
  const st = api.state();
  assert.equal(st.item.name, '数鸭子', '跳过了放不出来的那首');
  assert.equal(st.is_playing, true);
  assert.deepEqual(
    events.problems.map((e) => [e.code, e.message, e.uri]),
    [['file-broken', '两只老虎', list[1]]],
  );
  assert.equal(explain(events.problems[0]).kind, 'file-broken');
  assert.equal(api.byId.get(badId).broken, true);
  assert.equal(db.rows.get(badId).broken, true, '记进了存储');
  assert.equal((await api.playlistItems('songs')).some((s) => s.name === '两只老虎'), false, '下次不再摆给小孩');
  assert.deepEqual(
    audio.history.map((h) => [h.id, h.natural]),
    [['小星星', true]],
  );

  // 连着三首都坏了：不空转
  const all = await stocked();
  const uris = names.map((n) => uri(all.api, n));
  for (const u of uris.slice(1)) all.db.sounds.set(u.replace('file:', ''), garbage());
  await all.api.warm(uris);
  await all.api.play({ uris, loop: true });
  all.clock.t += 28_000 + 500;
  all.api.state();
  await settle(30);
  const end = all.api.state();
  assert.equal(end.ended, true);
  assert.equal(end.is_playing, false);
  assert.equal(all.events.problems.length, 3);
});

test('循环着放的时候，放不出来的那首只撞上一次：标上记号以后就从队里拿掉了', async () => {
  const kit = await stocked();
  const { api, audio, clock, events } = kit;
  const names = ['找朋友', '丢手绢', '拔萝卜']; // 20、21、22 秒
  const list = names.map((n) => uri(api, n));
  const badId = unverified(kit, '丢手绢');
  kit.db.sounds.set(badId, garbage());
  await api.warm(list);
  // 排在第一首：这一轮开始失败，它被标上记号
  await assert.rejects(api.play({ uris: [list[1], list[0], list[1], list[2]], loop: true }), (e) => e.code === 'file-broken');
  await settle();
  assert.equal(api.byId.get(badId).broken, true);
  assert.equal(events.problems.length, 0, '开始的那一步自己报，不另外通知');

  // 家长没管它，上次排好的队里还有它（比如页面一直开着）

  await api.play({ uris: [list[0], list[1], list[2], list[1]], loop: true });
  for (let i = 0; i < 400; i++) {
    clock.t += 1000;
    api.state();
    if (i % 5 === 0) await settle(4);
  }
  assert.deepEqual(api.queue, [list[0], list[2]], '队里只剩放得出来的');
  assert.ok(audio.history.length >= 15, `放了 ${audio.history.length} 首`);
  assert.ok(audio.history.every((h) => h.natural && h.id !== '丢手绢'));
  audio.history.forEach((h, i) => assert.equal(h.id, i % 2 ? '拔萝卜' : '找朋友'));
  assert.deepEqual(
    events.problems.map((e) => e.code),
    ['file-broken'],
    '只报了一次',
  );
});

test('以前放得出来的歌，一次意外放不出来：跳过、告诉家长，但不标成"放不出来"，格子里的歌不会少', async () => {
  const { api, clock, db, events } = await stocked();
  const list = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(api, n));
  const id = list[1].replace('file:', '');
  assert.equal(api.byId.get(id).played, true, '导入时试过，放得出来');
  db.sounds.set(id, garbage());
  await api.warm(list);
  await api.play({ uris: list, loop: false });
  clock.t += 28_500;
  api.state();
  await settle();
  clock.t += 500;
  assert.equal(api.state().item.name, '数鸭子');
  assert.deepEqual(
    events.problems.map((e) => e.code),
    ['file-broken'],
  );
  assert.equal(api.byId.get(id).broken, false);
  assert.equal((await api.playlistItems('songs')).length, 12);
});

test('内存里备着的地址失效了（浏览器在后台清掉了它们）：换一个新的就放出来了，谁也不用知道；别的旧地址一起换掉', async () => {
  const { api, audio, clock, db, events, urls } = await stocked();
  const list = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(api, n));
  await api.warm(list);
  await api.play({ uris: list, loop: true });
  const ids = list.map((u) => u.replace('file:', ''));
  const old = ids.map((id) => api.warmed.get(id).url);
  urls.registry.delete(old[1]); // 这些地址背后的数据没了，但我们还不知道
  urls.registry.delete(old[2]);
  const reads = db.reads;
  clock.t += 28_200;
  api.state();
  await settle();
  clock.t += 3000;
  const st = api.state();
  assert.deepEqual([st.item.name, st.is_playing, st.progress_ms], ['两只老虎', true, 3000]);
  assert.equal(events.problems.length, 0, '没有打扰家长');
  assert.equal(api.byId.get(ids[1]).broken, false);
  assert.notEqual(api.warmed.get(ids[1]).url, old[1]);
  assert.ok(db.reads > reads);
  // 下一首的旧地址也是坏的：已经提前换成新的了，换歌时不用再绕一圈
  await settle();
  assert.notEqual(api.warmed.get(ids[2]).url, old[2]);
  clock.t += 21_000 + 4000;
  assert.deepEqual([api.state().item.name, api.state().progress_ms], ['数鸭子', 4000]);
  assert.ok(audio.history.every((h) => h.natural));
  assert.equal(audio.history[2] === undefined || audio.history[2].startAt === audio.history[1].endAt, true);

  // 第一首（点击里开始的那一首）的地址失效：同样重试一次就放出来
  const first = await stocked();
  const u = [uri(first.api, '小星星')];
  await first.api.warm(u);
  first.urls.registry.delete(first.api.warmed.get(u[0].replace('file:', '')).url);
  await first.api.play({ uris: u, loop: false });
  assert.equal(first.api.state().is_playing, true);
  assert.equal(first.api.state().item.name, '小星星');
  assert.equal(first.audio.calls.play, 2);
});

test('存储一时读不出来：再读一次；真读不出来就跳过这一首，但不标成"放不出来"', async () => {
  const { api, clock, db, events } = await stocked();
  const [a, b, c] = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(api, n));
  await api.warm([a]);
  await api.play({ uris: [a, b, c], loop: false });
  await settle();
  api.dropWarm(c.replace('file:', ''));
  api.dropWarm(b.replace('file:', ''));
  db.failRead = 1;
  clock.t += 28_300;
  api.state();
  await settle();
  clock.t += 700;
  assert.deepEqual([api.state().item.name, api.state().is_playing], ['两只老虎', true]);
  assert.equal(events.problems.length, 0);

  db.failRead = 2; // 两次都读不出来
  api.dropWarm(c.replace('file:', ''));
  clock.t += 24_000;
  api.state();
  await settle();
  assert.deepEqual(
    events.problems.map((e) => [e.code, e.message]),
    [['file-storage', '数鸭子']],
  );
  assert.equal(explain(events.problems[0]).kind, 'file-storage');
  assert.equal(api.byId.get(c.replace('file:', '')).broken, false);
  assert.equal(api.state().ended, true, '后面没有歌了');
});

test('第一首就放不出来：重试一次后开始失败，说清是哪一首；文件在存储里找不到了，也说清楚', async () => {
  const kit = await stocked();
  const { api, db } = kit;
  const first = uri(api, '小星星');
  const id = unverified(kit, '小星星');
  db.sounds.set(id, garbage());
  await api.warm([first]);
  await assert.rejects(api.play({ uris: [first, uri(api, '两只老虎')], loop: false }), (e) => e.code === 'file-broken' && e.message === '小星星' && e.uri === first);
  await settle();
  assert.equal(kit.audio.calls.play, 2, '换了新地址又试了一次');
  assert.equal(api.byId.get(id).broken, true);
  assert.equal(db.rows.get(id).broken, true);

  const gone = await stocked();
  const u = uri(gone.api, '数鸭子');
  gone.db.sounds.delete(u.replace('file:', ''));
  await assert.rejects(gone.api.play({ uris: [u], loop: false }), (e) => e.code === 'file-missing' && e.message === '数鸭子');
  assert.equal(explain(Object.assign(new Error('数鸭子'), { code: 'file-missing' })).detail, '数鸭子');
  assert.equal(gone.api.byId.get(u.replace('file:', '')).broken, true, '文件不在了：不再摆给小孩');

  // 放到一半才发现下一首的文件没了：跳过它
  const mid = await stocked();
  const [a, b, c] = ['小星星', '两只老虎', '数鸭子'].map((n) => uri(mid.api, n));
  await mid.api.warm([a]);
  mid.db.sounds.delete(b.replace('file:', ''));
  await mid.api.play({ uris: [a, b, c], loop: false });
  mid.clock.t += 28_500;
  mid.api.state();
  await settle();
  mid.clock.t += 500;
  assert.equal(mid.api.state().item.name, '数鸭子');
  assert.deepEqual(
    mid.events.problems.map((e) => [e.code, e.message]),
    [['file-missing', '两只老虎']],
  );
  assert.equal(mid.api.byId.get(b.replace('file:', '')).broken, true);
  assert.equal((await mid.api.playlistItems('songs')).length, 11);
});

test('"放完了"的通知没来（页面睡着过，或者浏览器的毛病）：问状态时自己补上', async () => {
  const { api, audio, clock } = await stocked();
  const list = ['小星星', '两只老虎'].map((n) => uri(api, n));
  await api.warm(list);
  await api.play({ uris: list, loop: false });
  audio.dropEnded = true;
  clock.t += 28_000 + 3000;
  const st = api.state();
  assert.equal(st.item.name, '两只老虎');
  assert.equal(st.is_playing, true);
  audio.dropEnded = false;

  // 更糟的：停在离结尾不到一秒的地方不动了，也不说放完
  const stuck = await stocked();
  const uris = ['小星星', '两只老虎'].map((n) => uri(stuck.api, n));
  await stuck.api.warm(uris);
  await stuck.api.play({ uris, loop: false });
  stuck.audio.stuckAt = 27_400;
  stuck.clock.t += 27_500;
  assert.equal(stuck.api.state().item.name, '小星星');
  stuck.clock.t += 1000;
  assert.equal(stuck.api.state().item.name, '小星星', '刚停住，再等等');
  stuck.clock.t += 2600;
  stuck.audio.stuckAt = null;
  assert.equal(stuck.api.state().item.name, '两只老虎', '停在结尾够久了：当它放完');
  assert.equal(stuck.events.problems.length, 0);
});

test('放到一半不往前走了：过一阵告诉家长，只说一次；又动起来就不算', async () => {
  const { api, audio, clock, events } = await stocked();
  const list = ['春天在哪里'].map((n) => uri(api, n)); // 32 秒
  await api.warm(list);
  await api.play({ uris: list, loop: true });
  audio.stuckAt = 8000;
  for (let i = 0; i < 12; i++) {
    clock.t += 1000;
    api.state();
  }
  assert.equal(events.problems.length, 0, '才停了几秒');
  for (let i = 0; i < 14; i++) {
    clock.t += 1000;
    api.state();
  }
  assert.deepEqual(
    events.problems.map((e) => [e.code, e.message]),
    [['file-stalled', '春天在哪里']],
  );
  for (let i = 0; i < 30; i++) {
    clock.t += 1000;
    api.state();
  }
  assert.equal(events.problems.length, 1);
  assert.equal(explain(events.problems[0]).kind, 'file-stalled');

  // 家长暂停着的时候当然不往前走，不算卡住
  const paused = await stocked();
  const u = [uri(paused.api, '小星星')];
  await paused.api.warm(u);
  await paused.api.play({ uris: u, loop: true });
  await paused.api.pause();
  for (let i = 0; i < 40; i++) {
    paused.clock.t += 1000;
    paused.api.state();
  }
  assert.equal(paused.events.problems.length, 0);
});

test('说了播放却一直没动静：等一会儿后报 file-silent，不无限等', async () => {
  const { api, audio } = await stocked({ grace: 40 });
  const list = [uri(api, '小星星')];
  await api.warm(list);
  audio.hang = true;
  const t0 = Date.now();
  await assert.rejects(api.play({ uris: list, loop: false }), (e) => e.code === 'file-silent');
  assert.ok(Date.now() - t0 >= 35);
  audio.hang = false;
  await api.resume();
  assert.equal(api.state().is_playing, true);
});

test('开始新的一轮会顶掉上一次还没完成的开始：晚回来的那一次不再插手', async () => {
  const { api, db } = await stocked();
  const [a, b] = ['小星星', '两只老虎'].map((n) => uri(api, n));
  let open;
  db.gate = new Promise((resolve) => {
    open = resolve;
  });
  const first = api.play({ uris: [a], loop: false }); // 卡在读文件上
  db.gate = null;
  await api.warm([b]);
  await api.play({ uris: [b], loop: false });
  open();
  await first;
  await tick();
  assert.equal(api.state().item.name, '两只老虎');
  assert.equal(api.queue.length, 1);
});

test('备在内存里的音频有上限：超了先放掉最久没用的，正在放的和下一首不放掉', async () => {
  const kit = makeApi();
  await kit.api.refresh();
  // 5 个 12 MB 的"大文件"
  const big = (name) => {
    const body = new Uint8Array(12 * 1024 * 1024);
    body.set(new TextEncoder().encode(`FAKE|30|${name}|`));
    return new File([body], `${name}.mp3`, { type: 'audio/mpeg' });
  };
  const names = ['一', '二', '三', '四', '五'];
  await kit.api.importFiles(names.map(big), { list: 'songs' });
  const uris = names.map((n) => uri(kit.api, n));

  await kit.api.warm(uris);
  assert.equal(kit.api.warmed.size, 4, '48 MB 的上限：只备了前 4 首，第 5 首等用到再读');
  const total = () => [...kit.api.warmed.values()].reduce((n, v) => n + v.size, 0);
  assert.ok(total() <= 48 * 1024 * 1024);

  await kit.api.play({ uris, loop: false });
  // 放到第 4 首：要把第 5 首读进来，得放掉一首；放掉的是最久没用的，不是正在放的
  kit.clock.t += 30_000 * 3 + 1000;
  kit.api.state();
  await tick();
  await tick();
  const ids = uris.map((u) => u.replace('file:', ''));
  assert.equal(kit.api.state().item.name, '四');
  assert.equal(kit.api.warmed.has(ids[3]), true, '正在放的');
  assert.equal(kit.api.warmed.has(ids[4]), true, '下一首');
  assert.ok(total() <= 48 * 1024 * 1024);
  assert.equal(kit.urls.registry.has(kit.api.audio.src), true, '正在放的地址没有被收回');
  assert.ok(kit.urls.revoked.length >= 1);
});

// —— 和会话控制接起来 ——

test('自己的文件 + 狂点 3000 次：没有一首被切掉，歌和唐诗严格交替，点的歌是下一首', async () => {
  const { clock, audio, ctl, rng } = await setup({ seed: 7 });
  assert.equal(await ctl.start(), 'started');
  const picks = [];
  for (let i = 0; i < 3000; i++) {
    clock.t += 300 + Math.floor(rng() * 2700);
    if (i % 3 === 0) await ctl.poll();
    const song = ctl.lib.songs[Math.floor(rng() * ctl.lib.songs.length)];
    if ((await ctl.tap(song)) === 'picked') picks.push({ id: song.name, at: clock.t });
  }
  void audio.ended;

  const h = audio.history;
  assert.ok(h.length > 150, `只放了 ${h.length} 首`);
  assert.ok(h.every((x) => x.natural), '有曲目没放完就被切了');
  h.forEach((x, i) => assert.equal(kindOf(x.id), i % 2 ? 'poem' : 'song', `第 ${i + 1} 首`));
  for (let i = 1; i < h.length; i++) assert.equal(h[i].startAt, h[i - 1].endAt, `第 ${i + 1} 首和上一首之间有空档`);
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
  assert.equal(audio.calls.load, 0, '整个过程没有对播放器 load() 过（会把正在放的掐掉）');
});

test('自己的文件 + 一轮 3 首：最后一首完整放完才停（不提前掐），点了歌也只放三首', async () => {
  const { clock, audio, ctl } = await setup({ seed: 3, cfg: { sessionSongs: 3, shelf: 4 } });
  await ctl.start();
  assert.equal(ctl.api.queue.length, 5, '三首歌，中间夹两首唐诗');
  assert.equal(ctl.api.loop, false);
  let picked = 0;
  for (let i = 0; i < 400 && ctl.view().kind !== 'done'; i++) {
    await run(ctl, clock, 1000);
    if (ctl.view().canPick && (await ctl.tap(ctl.shelf()[picked % 4])) === 'picked') picked++;
  }
  assert.equal(ctl.view().kind, 'done');
  assert.equal(picked, 2);
  assert.deepEqual(audio.history.map((x) => kindOf(x.id)), ['song', 'poem', 'song', 'poem', 'song']);
  assert.ok(audio.history.every((x) => x.natural), '每一首都是自己放完的，包括最后一首');
  const last = audio.history.at(-1);
  const full = SONGS.find(([n]) => n === last.id)[1] * 1000;
  assert.equal(last.endAt - last.startAt, full, '最后一首放到了最后一毫秒');
  assert.equal(ctl.api.state().is_playing, false);

  await run(ctl, clock, 10 * 60_000);
  assert.equal(audio.history.length, 5, '之后再也没有东西响');
  assert.equal(await ctl.tap(ctl.shelf()[0]), 'locked', '音乐盒睡觉了，点不动');

  // 家长点"再听一轮"
  assert.equal(await ctl.start(), 'started');
  await run(ctl, clock, 2000);
  assert.equal(ctl.view().kind, 'song');
  assert.equal(ctl.view().round.at, 1);
});

test('自己的文件 + 一轮 3 首、不点歌：正好三首，收尾不用等那十几秒的"确认真的停了"', async () => {
  const { clock, audio, ctl } = await setup({ seed: 4, poems: false, cfg: { sessionSongs: 3, shelf: 4 } });
  await ctl.start();
  let doneAt = 0;
  for (let i = 0; i < 400 && !doneAt; i++) {
    await run(ctl, clock, 500);
    if (ctl.view().kind === 'done') doneAt = clock.t;
  }
  assert.equal(audio.history.length, 3);
  assert.ok(audio.history.every((x) => x.natural && ctl.shelf().some((s) => s.name === x.id)), '只放摆出来的那几首');
  assert.ok(doneAt - audio.history[2].endAt <= 1500, `最后一首放完 ${doneAt - audio.history[2].endAt} 毫秒后才显示"睡觉了"`);
});

test('自己的文件 + 家长在最后一首按"跳过"：这一轮直接结束', async () => {
  const { clock, audio, ctl } = await setup({ seed: 5, poems: false, cfg: { sessionSongs: 1 } });
  await ctl.start();
  await run(ctl, clock, 5000);
  assert.equal(ctl.view().last, true);
  await ctl.skip();
  assert.equal(ctl.view().kind, 'done');
  assert.equal(ctl.api.state().is_playing, false);
  await run(ctl, clock, 120_000);
  assert.equal(audio.history.length, 0, '没有别的歌接着响');
});

test('自己的文件 + 第一下没放出声音：记住排好的队，再点一下直接放，先点的那首算数', async () => {
  const { audio, ctl } = await setup({ seed: 9 });
  const [a, b] = ctl.lib.songs;
  audio.gesture = false;
  assert.equal(await ctl.start(a), 'problem');
  assert.equal(ctl.problem.kind, 'tap-to-play');
  assert.equal(ctl.session, null, '没放出来就不进入小孩的画面');
  assert.deepEqual(ctl.primed, { first: a.uri });

  assert.equal(await ctl.tap(b), 'locked', '还没开始过的一轮，小孩点格子不算数：得家长按"再点一下"');

  audio.gesture = true;
  const calls = audio.calls.play;
  const pending = ctl.start(b); // 家长按"再点一下"
  assert.equal(audio.calls.play, calls + 1, '这一下点击的当下就发出了播放');
  assert.equal(await pending, 'started');
  assert.equal(ctl.api.state().item.name, a.name, '放的是先点的那首，不重新排队');
  assert.equal(ctl.problem, null);
  assert.equal(ctl.cfg.deviceName, '这台手机');
});

test('自己的文件 + 页面重开（声音跟着没了）：回到"点一首歌开始"；听够了的一轮照样是休息', async () => {
  const first = await setup({ seed: 12, cfg: { sessionSongs: 3 } });
  await first.ctl.start();
  await run(first.ctl, first.clock, 5000);
  await first.ctl.tap(first.ctl.lib.songs[1]);
  assert.ok(first.ctl.session.pick);

  // 新的页面：播放器是空的，歌库和设置还在
  const again = makeApi({ db: first.db });
  await again.api.refresh();
  again.clock.t = first.clock.t + 1000;
  const ctl = new Controller({ api: again.api, storage: first.storage, now: again.now, rng: rngFrom(1), wait: again.wait, here: 'mobile' });
  await ctl.loadLibrary();
  assert.equal(ctl.session.pick, null);
  await ctl.poll();
  assert.equal(ctl.view().kind, 'idle');
  assert.equal(ctl.view().canStart, true);
  await again.api.warm(ctl.shelf().map((s) => s.uri));
  assert.equal(await ctl.tap(ctl.lib.songs[3]), 'started');
  assert.equal(again.api.state().item.name, ctl.lib.songs[3].name);
});

test('自己的文件 + 小孩点的那首放不出来：撤掉"已选"，不让小孩白等', async () => {
  const { clock, db, ctl, events } = await setup({ seed: 14, poems: false });
  await ctl.start();
  await run(ctl, clock, 3000);
  const bad = ctl.lib.songs.find((s) => s.uri !== ctl.view().item.uri);
  db.sounds.set(bad.uri.replace('file:', ''), garbage());
  ctl.api.dropWarm(bad.uri.replace('file:', ''));
  assert.equal(await ctl.tap(bad), 'picked');
  assert.equal(ctl.session.pick.uri, bad.uri);
  await tick();

  await run(ctl, clock, 40_000, () => events.problems.length > 0);
  await tick();
  assert.equal(events.problems[0].code, 'file-broken');
  // 页面（main.js）收到这个通知以后做的事
  ctl.unpick(events.problems[0].uri);
  ctl.fail(events.problems[0]);
  assert.equal(ctl.session.pick, null);
  assert.equal(ctl.problem.kind, 'file-broken');

  await run(ctl, clock, 3000);
  assert.equal(ctl.view().kind, 'song', '后面的歌照常放');
  assert.equal(ctl.problem, null, '已经在响了，提示自己消失');
  ctl.unpick('file:nothing'); // 没有已选的时候调用也没事
});

test('自己的文件：歌全删了以后，上次存下来的歌单不能再用', async () => {
  const { api, ctl } = await setup({ seed: 15 });
  for (const row of [...api.list('songs')]) await api.remove(row.id);
  await assert.rejects(ctl.loadLibrary(), (e) => e.code === 'empty');
  assert.equal(ctl.lib.songs.length, 12, '读歌单失败时，规则层默认留着上次的（Spotify 断网时要靠它）');
  ctl.clearLibrary();
  assert.equal(ctl.lib.songs.length, 0);
  assert.equal(ctl.shelf().length, 0);
  assert.equal(await ctl.start(), 'problem');
  assert.equal(ctl.problem.kind, 'empty');
});

test('文件丢了、放不出来这些错误 -> 家长该怎么办的类别', () => {
  const kind = (code, msg = '') => explain(Object.assign(new Error(msg || code), { code }));
  assert.deepEqual(kind('file-missing', '小星星'), { kind: 'file-missing', detail: '小星星' });
  assert.deepEqual(kind('file-broken', '两只老虎'), { kind: 'file-broken', detail: '两只老虎' });
  assert.equal(kind('file-silent').kind, 'file-silent');
  assert.equal(kind('file-storage').kind, 'file-storage');
  assert.equal(kind('file-full').kind, 'file-full');
  assert.equal(kind('tap-to-play').kind, 'tap-to-play');
  void wav;
});
