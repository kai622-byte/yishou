// 从音频文件的字节里读出歌名、歌手、封面和时长。纯函数：不碰网络、不碰 DOM，可以在 node 里直接测。
// 只认最常见的几种：MP3（ID3v2 标签）、M4A / MP4（iTunes 的 ilst）、WAV（只有时长）。
// 读不出来不算错：歌名退回去用文件名，时长等放起来再问播放器。

const MAX_COVER = 8 * 1024 * 1024; // 封面图再大就不要了
const MAX_FRAMES = 400; // 一个标签里最多看这么多项，防着坏文件把人绕进去

const EMPTY = () => ({ title: '', artist: '', cover: null, durMs: 0 });

const latin1 = (u8, from, to) => {
  let s = '';
  for (let i = from; i < to; i++) s += String.fromCharCode(u8[i]);
  return s;
};
const be16 = (u8, i) => (u8[i] << 8) | u8[i + 1];
const be24 = (u8, i) => (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
const be32 = (u8, i) => u8[i] * 0x1000000 + ((u8[i + 1] << 16) | (u8[i + 2] << 8) | u8[i + 3]);
const le32 = (u8, i) => (u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16)) + u8[i + 3] * 0x1000000;
const synchsafe = (u8, i) => ((u8[i] & 0x7f) << 21) | ((u8[i + 1] & 0x7f) << 14) | ((u8[i + 2] & 0x7f) << 7) | (u8[i + 3] & 0x7f);

function decode(label, bytes, fatal = false) {
  try {
    return new TextDecoder(label, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

const tidy = (s) =>
  String(s || '')
    .replace(/\u0000[\s\S]*$/, '') // 一项里有好几个值时用 0 隔开，只要第一个
    .replace(/[\u0000-\u001f\u007f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// 图片是什么格式，看开头几个字节，不信标签里写的
export function imageType(u8) {
  if (u8.length > 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'image/jpeg';
  if (u8.length > 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return 'image/png';
  if (u8.length > 12 && latin1(u8, 0, 4) === 'RIFF' && latin1(u8, 8, 12) === 'WEBP') return 'image/webp';
  if (u8.length > 6 && latin1(u8, 0, 3) === 'GIF') return 'image/gif';
  return '';
}

// —— ID3v2（MP3） ——

// ID3 的文字：第一个字节说编码。
// 编码 0 名义上是 Latin-1，但中文歌的老标签常常是 GBK 硬塞进来的，照着解会是一串乱码。
// 所以编码 0 里只要有非 ASCII 的字节：是合法的 UTF-8 就按 UTF-8，否则这一项不要了（歌名改用文件名）。
function id3Text(data) {
  if (!data.length) return '';
  const enc = data[0];
  const body = data.subarray(1);
  if (enc === 1 || enc === 2) {
    let bytes = body;
    let label = 'utf-16be';
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      label = 'utf-16le';
      bytes = bytes.subarray(2);
    } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      bytes = bytes.subarray(2);
    } else if (enc === 1) {
      label = 'utf-16le'; // 说好带 BOM 却没带：多半是 Windows 上写的
    }
    return tidy(decode(label, bytes) || '');
  }
  if (enc === 3) return tidy(decode('utf-8', body) || '');
  if (body.every((b) => b < 0x80)) return tidy(latin1(body, 0, body.length));
  return tidy(decode('utf-8', body, true) || '');
}

// 跳过一段以 0 结尾的文字，返回它后面的位置（UTF-16 的结尾是两个 0，而且要对齐）
function skipText(data, at, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = at; i + 1 < data.length; i += 2) if (data[i] === 0 && data[i + 1] === 0) return i + 2;
    return data.length;
  }
  for (let i = at; i < data.length; i++) if (data[i] === 0) return i + 1;
  return data.length;
}

function id3Picture(data, v22) {
  if (data.length < 6) return null;
  const enc = data[0];
  let at;
  if (v22) {
    at = 4; // 三个字母的格式名
  } else {
    at = skipText(data, 1, 0); // MIME 类型，Latin-1
    if (latin1(data, 1, Math.max(1, at - 1)) === '-->') return null; // 不是图片，是一个网址
  }
  if (at >= data.length) return null;
  const kind = data[at];
  at = skipText(data, at + 1, enc);
  const bytes = data.subarray(at);
  const type = imageType(bytes);
  if (!type || bytes.length > MAX_COVER) return null;
  return { kind, bytes, type };
}

// 老标签的"防误认"处理：FF 后面被塞了一个 00，读的时候拿掉
function unsync(bytes) {
  const out = new Uint8Array(bytes.length);
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    out[n++] = bytes[i];
    if (bytes[i] === 0xff && bytes[i + 1] === 0x00) i++;
  }
  return out.subarray(0, n);
}

// 返回 { end, title, artist, cover }；end 是标签结束、音频开始的位置
function readId3(u8) {
  const out = { end: 0, title: '', artist: '', cover: null };
  if (u8.length < 10 || latin1(u8, 0, 3) !== 'ID3') return out;
  const major = u8[3];
  const flags = u8[5];
  const size = synchsafe(u8, 6);
  out.end = Math.min(u8.length, 10 + size + (major === 4 && flags & 0x10 ? 10 : 0));
  if (major < 2 || major > 4) return out;

  let body = u8.subarray(10, Math.min(u8.length, 10 + size));
  if (flags & 0x80 && major < 4) body = unsync(body);
  let at = 0;
  if (flags & 0x40 && major >= 3) {
    // 扩展头：2.3 的长度不含自己这 4 个字节，2.4 的含
    at = major === 3 ? 4 + be32(body, 0) : synchsafe(body, 0);
  }

  const v22 = major === 2;
  const head = v22 ? 6 : 10;
  let front = null;
  let anyPic = null;
  for (let n = 0; n < MAX_FRAMES && at + head <= body.length; n++) {
    const id = latin1(body, at, at + (v22 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(id)) break; // 到填充区了
    let len;
    if (v22) len = be24(body, at + 3);
    else if (major === 4) {
      len = synchsafe(body, at + 4);
      // 有的软件（老版 iTunes）在 2.4 里照旧写普通的长度：按规矩读出来对不上，就按普通的读
      const plain = be32(body, at + 4);
      const fits = (l) => at + head + l === body.length || /^[A-Z0-9]{4}$|^\u0000{4}$/.test(latin1(body, at + head + l, at + head + l + 4));
      if (len !== plain && !fits(len) && fits(plain)) len = plain;
    } else len = be32(body, at + 4);
    const fflags = v22 ? 0 : be16(body, at + 8);
    const start = at + head;
    if (len <= 0 || start + len > body.length) break;
    at = start + len;

    let data = body.subarray(start, start + len);
    if (major === 4) {
      if (fflags & 0x000c) continue; // 压缩或加密的，不看
      if (fflags & 0x0001) data = data.subarray(4); // 开头多了 4 个字节的"原始长度"
      if (fflags & 0x0002) data = unsync(data);
    } else if (major === 3) {
      if (fflags & 0x00c0) continue;
      if (fflags & 0x0020) data = data.subarray(1);
    }

    if (id === 'TIT2' || id === 'TT2') out.title = out.title || id3Text(data);
    else if (id === 'TPE1' || id === 'TP1') out.artist = out.artist || id3Text(data);
    else if (id === 'APIC' || id === 'PIC') {
      const pic = id3Picture(data, v22);
      if (pic && pic.kind === 3 && !front) front = pic; // 3 = 封面正面
      if (pic && !anyPic) anyPic = pic;
    }
  }
  const pic = front || anyPic;
  if (pic) out.cover = { bytes: pic.bytes, type: pic.type };
  return out;
}

// —— MP3 的时长 ——

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

// 第三层（Layer III）的一帧：返回 { rate, bitrate, samples, side } 或 null
function mp3Frame(u8, i) {
  if (i + 4 > u8.length || u8[i] !== 0xff || (u8[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (u8[i + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (u8[i + 1] >> 1) & 3; // 1 = Layer III
  const bitrateIx = u8[i + 2] >> 4;
  const rateIx = (u8[i + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIx === 0 || bitrateIx === 15 || rateIx === 3) return null;
  const v1 = version === 3;
  const mono = u8[i + 3] >> 6 === 3;
  return {
    rate: RATES[version][rateIx],
    bitrate: (v1 ? BITRATES_V1 : BITRATES_V2)[bitrateIx] * 1000,
    samples: v1 ? 1152 : 576,
    side: v1 ? (mono ? 17 : 32) : mono ? 9 : 17,
  };
}

function mp3Duration(u8, from) {
  // 标签后面可能垫着一些 0，往后找第一帧
  let at = -1;
  const limit = Math.min(u8.length - 4, from + 64 * 1024);
  for (let i = from; i <= limit; i++) {
    if (u8[i] === 0xff && mp3Frame(u8, i)) {
      at = i;
      break;
    }
  }
  if (at < 0) return 0;
  const f = mp3Frame(u8, at);

  // 多数 MP3 的第一帧里记着一共有多少帧（Xing / Info / VBRI），有就按它算，最准
  const xing = at + 4 + f.side;
  const tag = xing + 12 <= u8.length ? latin1(u8, xing, xing + 4) : '';
  let frames = 0;
  if ((tag === 'Xing' || tag === 'Info') && be32(u8, xing + 4) & 1) frames = be32(u8, xing + 8);
  else if (at + 36 + 18 <= u8.length && latin1(u8, at + 36, at + 40) === 'VBRI') frames = be32(u8, at + 36 + 14);
  if (frames > 0) return Math.round((frames * f.samples * 1000) / f.rate);

  // 没记的话按"码率不变"估一个：放起来以后播放器会报准的
  let end = u8.length;
  if (end - at > 128 && latin1(u8, end - 128, end - 125) === 'TAG') end -= 128;
  return f.bitrate ? Math.round(((end - at) * 8 * 1000) / f.bitrate) : 0;
}

// —— MP4 / M4A ——

// 在 [from, to) 里列出一层盒子：[{ type, start, end }]，start 是内容开始的位置
function boxes(u8, from, to) {
  const out = [];
  let at = from;
  for (let n = 0; n < MAX_FRAMES && at + 8 <= to; n++) {
    let size = be32(u8, at);
    const type = latin1(u8, at + 4, at + 8);
    let start = at + 8;
    if (size === 1) {
      if (at + 16 > to) break;
      const hi = be32(u8, at + 8);
      if (hi > 0x1fffff) break; // 大得离谱，不是正常文件
      size = hi * 0x100000000 + be32(u8, at + 12);
      start = at + 16;
    } else if (size === 0) {
      size = to - at; // 一直到结尾
    }
    if (size < start - at) break;
    const end = Math.min(to, at + size);
    out.push({ type, start, end });
    at += size;
  }
  return out;
}

const child = (u8, box, type) => (box ? boxes(u8, box.start, box.end).find((b) => b.type === type) : null);

// ilst 里的一项：它的 data 盒子说了类型（1 = UTF-8，2 = UTF-16，13 = JPEG，14 = PNG）和内容
function mp4Data(u8, item) {
  const data = child(u8, item, 'data');
  if (!data || data.end - data.start < 8) return null;
  return { kind: be32(u8, data.start) & 0xffffff, bytes: u8.subarray(data.start + 8, data.end) };
}

function mp4Text(u8, item) {
  const d = mp4Data(u8, item);
  if (!d) return '';
  if (d.kind === 2) return tidy(decode('utf-16be', d.bytes) || '');
  return tidy(decode('utf-8', d.bytes) || '');
}

function readMp4(u8) {
  const out = EMPTY();
  const moov = boxes(u8, 0, u8.length).find((b) => b.type === 'moov');
  if (!moov) return out;

  const mvhd = child(u8, moov, 'mvhd');
  if (mvhd && mvhd.end - mvhd.start >= 20) {
    const v1 = u8[mvhd.start] === 1;
    const at = mvhd.start + (v1 ? 20 : 12);
    if (at + (v1 ? 12 : 8) <= mvhd.end) {
      const scale = be32(u8, at);
      const dur = v1 ? be32(u8, at + 4) * 0x100000000 + be32(u8, at + 8) : be32(u8, at + 4);
      // 全是 1 表示"不知道"
      if (scale > 0 && dur > 0 && dur !== 0xffffffff) out.durMs = Math.round((dur * 1000) / scale);
    }
  }

  // 标签在 moov / udta / meta / ilst 里；meta 开头通常多 4 个字节（版本号），QuickTime 写的没有
  const meta = child(u8, child(u8, moov, 'udta'), 'meta') || child(u8, moov, 'meta');
  if (!meta) return out;
  let ilst = null;
  for (const skip of [4, 0]) {
    ilst = boxes(u8, meta.start + skip, meta.end).find((b) => b.type === 'ilst');
    if (ilst) break;
  }
  if (!ilst) return out;
  for (const item of boxes(u8, ilst.start, ilst.end)) {
    if (item.type === '\u00a9nam') out.title = out.title || mp4Text(u8, item);
    else if (item.type === '\u00a9ART') out.artist = mp4Text(u8, item) || out.artist;
    else if (item.type === 'aART') out.artist = out.artist || mp4Text(u8, item);
    else if (item.type === 'covr' && !out.cover) {
      const d = mp4Data(u8, item);
      const type = d ? imageType(d.bytes) : '';
      if (type && d.bytes.length <= MAX_COVER) out.cover = { bytes: d.bytes, type };
    }
  }
  return out;
}

// —— WAV ——

function wavDuration(u8) {
  let byteRate = 0;
  let at = 12;
  for (let n = 0; n < MAX_FRAMES && at + 8 <= u8.length; n++) {
    const id = latin1(u8, at, at + 4);
    const size = le32(u8, at + 4);
    if (id === 'fmt ' && at + 20 <= u8.length) byteRate = le32(u8, at + 16);
    if (id === 'data') {
      const bytes = Math.min(size, u8.length - at - 8);
      return byteRate > 0 ? Math.round((bytes * 1000) / byteRate) : 0;
    }
    at += 8 + size + (size & 1);
  }
  return 0;
}

// —— 对外 ——

// 这是哪种文件，只看内容不看文件名：'mp3' | 'mp4' | 'wav' | 'aiff' | 'caf' | 'flac' | 'ogg' | 'aac' | 'webm' | ''
export function sniff(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (u8.length < 12) return '';
  const head = latin1(u8, 0, 4);
  if (head.startsWith('ID3')) return 'mp3';
  if (latin1(u8, 4, 8) === 'ftyp') return 'mp4';
  if (head === 'RIFF' && latin1(u8, 8, 12) === 'WAVE') return 'wav';
  if (head === 'FORM' && /^AIF[FC]$/.test(latin1(u8, 8, 12))) return 'aiff';
  if (head === 'caff') return 'caf';
  if (head === 'fLaC') return 'flac';
  if (head === 'OggS') return 'ogg';
  if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) return 'webm';
  if (u8[0] === 0xff && (u8[1] & 0xf6) === 0xf0) return 'aac'; // ADTS：层号那两位是 0
  if (mp3Frame(u8, 0)) return 'mp3';
  return '';
}

const MAX_DUR_MS = 24 * 3600 * 1000;
// 坏文件里读出来的时长可能离谱：不像话的就当不知道
const sane = (ms) => (Number.isFinite(ms) && ms > 0 && ms <= MAX_DUR_MS ? Math.round(ms) : 0);

// 返回 { title, artist, cover: { bytes: Uint8Array, type } | null, durMs }。任何情况下都不抛错。
export function readTags(input) {
  try {
    const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
    const kind = sniff(u8);
    if (kind === 'mp4') {
      const t = readMp4(u8);
      return { ...t, durMs: sane(t.durMs) };
    }
    if (kind === 'wav') return { ...EMPTY(), durMs: sane(wavDuration(u8)) };
    if (kind === 'mp3') {
      const id3 = readId3(u8);
      return { title: id3.title, artist: id3.artist, cover: id3.cover, durMs: sane(mp3Duration(u8, id3.end)) };
    }
    return EMPTY();
  } catch {
    return EMPTY();
  }
}
