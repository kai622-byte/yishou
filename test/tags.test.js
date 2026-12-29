// 从文件里读歌名、歌手、封面、时长（js/tags.js）。文件是照着格式拼出来的最小结构，见 _audiofiles.js。

import test from 'node:test';
import assert from 'node:assert/strict';
import { imageType, readTags, sniff } from '../js/tags.js';
import { JPEG, PNG, bytes, cat, frame, id3, latin1, mp3, mp4, pictureFrame, synchsafe, textFrame, u32, wav, zeros } from './_audiofiles.js';
import { rngFrom } from './_kit.js';

const same = (a, b) => assert.deepEqual(Array.from(a), Array.from(b));

// —— MP3（ID3v2） ——

test('ID3v2.3：UTF-16 的歌名和歌手、封面正面', () => {
  const tag = id3({ frames: [textFrame('TIT2', '小星星'), textFrame('TPE1', '儿歌合唱团'), pictureFrame(JPEG)], padding: 64 });
  const t = readTags(mp3({ tag, frames: 4 }));
  assert.equal(t.title, '小星星');
  assert.equal(t.artist, '儿歌合唱团');
  assert.equal(t.cover.type, 'image/jpeg');
  same(t.cover.bytes, JPEG);
});

test('ID3v2.4：UTF-8，长度是"同步安全"的写法；不带 BOM 的 UTF-16BE 也认', () => {
  const long = '很长的歌名'.repeat(40); // 超过 127 字节：两种长度写法从这里开始不一样
  const tag = id3({ version: 4, frames: [textFrame('TIT2', long, { encoding: 3, version: 4 }), textFrame('TPE1', '歌手', { encoding: 2, version: 4 })] });
  const t = readTags(mp3({ tag }));
  assert.equal(t.title, long);
  assert.equal(t.artist, '歌手');
});

test('ID3v2.4 里有的软件照旧写普通的长度（老版 iTunes）：也读得出后面的项', () => {
  const title = cat(bytes(3), new TextEncoder().encode('歌'.repeat(60))); // 181 字节
  const plain = cat(latin1('TIT2'), u32(title.length), bytes(0, 0), title); // 长度没按 2.4 的规矩写
  const tag = id3({ version: 4, frames: [plain, textFrame('TPE1', '后面的歌手', { encoding: 3, version: 4 })] });
  const t = readTags(mp3({ tag }));
  assert.equal(t.title, '歌'.repeat(60));
  assert.equal(t.artist, '后面的歌手');
});

test('ID3v2.2（老的 iTunes 转出来的）：三个字母的项，PIC 里的 PNG', () => {
  const tag = id3({ version: 2, frames: [textFrame('TT2', 'Twinkle Twinkle', { encoding: 0, version: 2 }), textFrame('TP1', 'Kids', { encoding: 0, version: 2 }), pictureFrame(PNG, { version: 2, mime: 'image/png' })] });
  const t = readTags(mp3({ tag }));
  assert.equal(t.title, 'Twinkle Twinkle');
  assert.equal(t.artist, 'Kids');
  assert.equal(t.cover.type, 'image/png');
  same(t.cover.bytes, PNG);
});

test('标着 Latin-1 却塞了 GBK 的老标签：不拿乱码当歌名；塞的是 UTF-8 就照 UTF-8 读', () => {
  const gbk = bytes(0xd0, 0xa1, 0xd0, 0xc7, 0xd0, 0xc7); // "小星星" 的 GBK
  const garbled = readTags(mp3({ tag: id3({ frames: [textFrame('TIT2', '', { encoding: 0, raw: gbk }), textFrame('TPE1', 'Kids', { encoding: 0 })] }) }));
  assert.equal(garbled.title, '', '歌名留空，外面会改用文件名');
  assert.equal(garbled.artist, 'Kids', '纯英文的照常读');

  const utf = readTags(mp3({ tag: id3({ frames: [textFrame('TIT2', '', { encoding: 0, raw: new TextEncoder().encode('小星星') })] }) }));
  assert.equal(utf.title, '小星星');
});

test('一项里有好几个值、结尾带 0：只要第一个，不带多余的空白', () => {
  const tag = id3({ version: 4, frames: [textFrame('TIT2', '', { encoding: 3, version: 4, raw: new TextEncoder().encode('  歌名 \u0000别的版本\u0000') })] });
  assert.equal(readTags(mp3({ tag })).title, '歌名');
});

test('封面：有好几张时要"封面正面"那张；说是图片其实是网址的不要；格式看内容不看标签', () => {
  const back = cat(JPEG, latin1('-back'));
  const tag = id3({ frames: [pictureFrame(back, { kind: 4 }), pictureFrame(PNG, { kind: 3, mime: 'image/jpeg', description: 'cover' })] });
  const t = readTags(mp3({ tag }));
  same(t.cover.bytes, PNG);
  assert.equal(t.cover.type, 'image/png', '标签说是 JPEG，内容是 PNG：信内容');

  const only = readTags(mp3({ tag: id3({ frames: [pictureFrame(back, { kind: 4 })] }) }));
  same(only.cover.bytes, back);

  const link = frame('APIC', cat(bytes(0), latin1('-->'), bytes(0), bytes(3), bytes(0), latin1('http://example.invalid/a.jpg')));
  assert.equal(readTags(mp3({ tag: id3({ frames: [link] }) })).cover, null);
  const notImage = readTags(mp3({ tag: id3({ frames: [pictureFrame(latin1('this is not an image'))] }) }));
  assert.equal(notImage.cover, null);
});

test('整个标签做过"防误认"处理（FF 后面塞了 00）：还原以后再读', () => {
  const text = cat(bytes(1, 0xff, 0xfe), latin1('A\u0000B\u0000')); // UTF-16LE 的 "AB"，BOM 是 FF FE
  const plain = frame('TIT2', text);
  const stuffed = [];
  for (let i = 0; i < plain.length; i++) {
    stuffed.push(plain[i]);
    if (plain[i] === 0xff) stuffed.push(0);
  }
  const body = Uint8Array.from(stuffed);
  const tag = cat(latin1('ID3'), bytes(3, 0, 0x80), synchsafe(body.length), body);
  assert.equal(readTags(mp3({ tag })).title, 'AB');
});

test('MP3 的时长：第一帧里记着总帧数就按它算；没记就按码率估；结尾的旧式标签不算在内', () => {
  // 一帧 1152 个采样、44100 Hz
  const withXing = readTags(mp3({ tag: id3({ frames: [textFrame('TIT2', '歌')], padding: 100 }), xing: 6890, frames: 3 }));
  assert.equal(withXing.durMs, Math.round((6890 * 1152 * 1000) / 44100)); // 约 180 秒
  assert.equal(readTags(cat(zeros(0), mp3({ xing: 100, frames: 1 }))).durMs, Math.round((100 * 1152 * 1000) / 44100), '没有标签、直接是音频的也行');

  const cbr = readTags(mp3({ frames: 100 }));
  assert.equal(cbr.durMs, Math.round((100 * 417 * 8 * 1000) / 128000)); // 约 2.6 秒
  assert.equal(readTags(mp3({ frames: 100, trailer: true })).durMs, cbr.durMs);
});

// —— M4A / MP4 ——

test('M4A：歌名、歌手、封面、时长', () => {
  const t = readTags(mp4({ title: '两只老虎', artist: '儿歌', cover: JPEG, timescale: 44100, duration: 44100 * 95 }));
  assert.equal(t.title, '两只老虎');
  assert.equal(t.artist, '儿歌');
  assert.equal(t.cover.type, 'image/jpeg');
  same(t.cover.bytes, JPEG);
  assert.equal(t.durMs, 95000);
});

test('M4A 的各种写法：信息放在文件最后（语音备忘录）、meta 不带版本号、64 位的时长、PNG 封面、只有专辑歌手', () => {
  const tail = readTags(mp4({ title: '新录音 3', duration: 12345, moovLast: true, audio: zeros(5000) }));
  assert.equal(tail.title, '新录音 3');
  assert.equal(tail.durMs, 12345);

  assert.equal(readTags(mp4({ title: 'QuickTime 写的', metaVersion: false })).title, 'QuickTime 写的');
  assert.equal(readTags(mp4({ title: 'x', mvhdV1: true, timescale: 600, duration: 600 * 7 })).durMs, 7000);
  assert.equal(readTags(mp4({ title: 'x', cover: PNG })).cover.type, 'image/png');
  assert.equal(readTags(mp4({ title: 'x', albumArtist: '合辑' })).artist, '合辑');
  assert.equal(readTags(mp4({ title: 'x', albumArtist: '合辑', artist: '歌手' })).artist, '歌手', '有歌手就用歌手');
  assert.equal(readTags(mp4({})).title, '', '没有标签不算错');
});

// —— WAV、认格式 ——

test('WAV：只有时长', () => {
  const t = readTags(wav({ seconds: 3, rate: 8000 }));
  assert.equal(t.durMs, 3000);
  assert.equal(t.title, '');
  assert.equal(t.cover, null);
});

test('认格式：看内容，不看文件名', () => {
  assert.equal(sniff(mp3({ tag: id3({}) })), 'mp3');
  assert.equal(sniff(mp3({})), 'mp3', '没有标签、直接是音频帧');
  assert.equal(sniff(mp4({})), 'mp4');
  assert.equal(sniff(wav({})), 'wav');
  assert.equal(sniff(cat(latin1('FORM'), u32(100), latin1('AIFF'), zeros(20))), 'aiff');
  assert.equal(sniff(cat(latin1('caff'), zeros(20))), 'caf');
  assert.equal(sniff(cat(latin1('fLaC'), zeros(20))), 'flac');
  assert.equal(sniff(cat(latin1('OggS'), zeros(20))), 'ogg');
  assert.equal(sniff(cat(bytes(0xff, 0xf1, 0x50, 0x80), zeros(20))), 'aac');
  assert.equal(sniff(latin1('%PDF-1.7 this is a document, not a song')), '');
  assert.equal(sniff(zeros(4)), '');
  assert.equal(sniff(mp3({}).buffer), 'mp3', 'ArrayBuffer 也收');

  assert.equal(imageType(JPEG), 'image/jpeg');
  assert.equal(imageType(PNG), 'image/png');
  assert.equal(imageType(latin1('GIF89a......')), 'image/gif');
  assert.equal(imageType(latin1('hello world!')), '');
});

// —— 坏文件 ——

test('截断的、乱写的文件：读不出来就算了，绝不抛错，也不会转不出来', () => {
  const good = [
    mp3({ tag: id3({ frames: [textFrame('TIT2', '小星星'), pictureFrame(JPEG)], padding: 30 }), xing: 500, frames: 2 }),
    mp3({ tag: id3({ version: 4, frames: [textFrame('TIT2', '歌', { encoding: 3, version: 4 })] }) }),
    mp3({ tag: id3({ version: 2, frames: [textFrame('TT2', 'x', { encoding: 0, version: 2 }), pictureFrame(PNG, { version: 2 })] }) }),
    mp4({ title: '两只老虎', artist: '儿歌', cover: JPEG }),
    mp4({ title: 'x', moovLast: true, mvhdV1: true }),
    wav({ seconds: 1 }),
  ];
  const rng = rngFrom(20261229);
  let tried = 0;
  for (const file of good) {
    // 每个长度都截一次
    for (let n = 0; n <= file.length; n += file.length > 600 ? 7 : 1) {
      assert.doesNotThrow(() => readTags(file.subarray(0, n)));
      tried++;
    }
    // 随机改坏几个字节
    for (let round = 0; round < 300; round++) {
      const copy = file.slice();
      for (let k = 0; k < 1 + Math.floor(rng() * 6); k++) copy[Math.floor(rng() * copy.length)] = Math.floor(rng() * 256);
      const t = readTags(copy);
      assert.equal(typeof t.title, 'string');
      assert.ok(Number.isInteger(t.durMs) && t.durMs >= 0 && t.durMs <= 24 * 3600 * 1000, `时长 ${t.durMs}`);
      tried++;
    }
  }
  // 纯随机的内容
  for (let round = 0; round < 300; round++) {
    const junk = Uint8Array.from({ length: 16 + Math.floor(rng() * 400) }, () => Math.floor(rng() * 256));
    for (const head of ['ID3', '\u0000\u0000\u0000\u0018ftypM4A ', 'RIFF\u0010\u0000\u0000\u0000WAVE']) {
      junk.set(latin1(head));
      const t = readTags(junk);
      assert.ok(Number.isFinite(t.durMs) && t.durMs >= 0);
      tried++;
    }
  }
  assert.ok(tried > 2500);
  assert.deepEqual(readTags(new Uint8Array(0)), { title: '', artist: '', cover: null, durMs: 0 });
  assert.deepEqual(readTags(null), { title: '', artist: '', cover: null, durMs: 0 });
});
