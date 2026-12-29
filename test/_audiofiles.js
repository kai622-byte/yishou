// 测试用：照着格式拼出最小的 MP3（ID3v2 标签）、M4A、WAV 文件。里面没有真的音频，只有结构。

const utf8 = new TextEncoder();

export function cat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export const bytes = (...list) => new Uint8Array(list);
export const zeros = (n) => new Uint8Array(n);
export const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export const u32 = (n) => bytes((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const u24 = (n) => bytes((n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const le32 = (n) => bytes(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
export const le16 = (n) => bytes(n & 255, (n >>> 8) & 255);
export const synchsafe = (n) => bytes((n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127);

export function utf16(text, { bom = true, le = true } = {}) {
  const out = [];
  if (bom) out.push(...(le ? [0xff, 0xfe] : [0xfe, 0xff]));
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out.push(...(le ? [c & 255, c >> 8] : [c >> 8, c & 255]));
  }
  return Uint8Array.from(out);
}

// 一小张图：只有开头的几个字节是真的（认格式够了）
export const JPEG = cat(bytes(0xff, 0xd8, 0xff, 0xe0), latin1('....JFIF.fake-jpeg-bytes'));
export const PNG = cat(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), latin1('fake-png-bytes'));

// —— ID3v2 ——

export function frame(id, data, { version = 3, flags = 0 } = {}) {
  if (version === 2) return cat(latin1(id), u24(data.length), data);
  return cat(latin1(id), version === 4 ? synchsafe(data.length) : u32(data.length), bytes(flags >> 8, flags & 255), data);
}

// encoding：0 = Latin-1，1 = UTF-16 带 BOM，2 = UTF-16BE，3 = UTF-8；raw 给了就原样用
export function textFrame(id, text, { encoding = 1, version = 3, raw = null } = {}) {
  const body = raw || (encoding === 1 ? utf16(text) : encoding === 2 ? utf16(text, { bom: false, le: false }) : encoding === 3 ? utf8.encode(text) : latin1(text));
  return frame(id, cat(bytes(encoding), body), { version });
}

export function pictureFrame(image, { version = 3, kind = 3, mime = 'image/jpeg', description = '' } = {}) {
  if (version === 2) return frame('PIC', cat(bytes(0), latin1(mime.includes('png') ? 'PNG' : 'JPG'), bytes(kind), latin1(description), bytes(0), image), { version });
  return frame('APIC', cat(bytes(0), latin1(mime), bytes(0), bytes(kind), latin1(description), bytes(0), image), { version });
}

export function id3({ version = 3, frames = [], padding = 0, flags = 0 } = {}) {
  const body = cat(...frames, zeros(padding));
  return cat(latin1('ID3'), bytes(version, 0, flags), synchsafe(body.length), body);
}

// —— MP3 的帧 ——

const FRAME_BYTES = 417; // MPEG1 Layer III，128 kbps，44.1 kHz：一帧 417 字节、1152 个采样

export function mp3Frame() {
  return cat(bytes(0xff, 0xfb, 0x90, 0x00), zeros(FRAME_BYTES - 4));
}

// 第一帧里记着总帧数（Xing / Info）
export function xingFrame(frames, tag = 'Xing') {
  const head = cat(bytes(0xff, 0xfb, 0x90, 0x00), zeros(32), latin1(tag), u32(1), u32(frames));
  return cat(head, zeros(FRAME_BYTES - head.length));
}

export function mp3({ tag = zeros(0), frames = 10, xing = null, trailer = false } = {}) {
  const body = [];
  if (xing != null) body.push(xingFrame(xing));
  for (let i = 0; i < frames; i++) body.push(mp3Frame());
  return cat(tag, ...body, trailer ? cat(latin1('TAG'), zeros(125)) : zeros(0));
}

// —— MP4 / M4A ——

export function box(type, ...kids) {
  const body = cat(...kids);
  return cat(u32(8 + body.length), latin1(type), body);
}

const data = (kind, payload) => box('data', u32(kind), u32(0), payload);

export function mp4({ title = '', artist = '', albumArtist = '', cover = null, timescale = 1000, duration = 30000, moovLast = false, metaVersion = true, mvhdV1 = false, audio = zeros(16), brand = 'M4A ' } = {}) {
  const mvhd = mvhdV1
    ? box('mvhd', bytes(1, 0, 0, 0), zeros(16), u32(timescale), u32(0), u32(duration), zeros(80))
    : box('mvhd', zeros(4), zeros(8), u32(timescale), u32(duration), zeros(80));
  const items = [];
  if (title) items.push(box('\u00a9nam', data(1, utf8.encode(title))));
  if (artist) items.push(box('\u00a9ART', data(1, utf8.encode(artist))));
  if (albumArtist) items.push(box('aART', data(1, utf8.encode(albumArtist))));
  if (cover) items.push(box('covr', data(cover[0] === 0x89 ? 14 : 13, cover)));
  const meta = box('meta', ...(metaVersion ? [zeros(4)] : []), box('hdlr', zeros(25)), box('ilst', ...items));
  const moov = box('moov', mvhd, box('trak', zeros(40)), box('udta', meta));
  const ftyp = box('ftyp', latin1(brand), u32(0), latin1('M4A mp42isom'));
  const mdat = box('mdat', audio);
  return moovLast ? cat(ftyp, mdat, moov) : cat(ftyp, moov, mdat);
}

// —— WAV ——

export function wav({ seconds = 2, rate = 8000 } = {}) {
  const pcm = zeros(seconds * rate); // 8 位单声道
  return cat(latin1('RIFF'), le32(36 + pcm.length), latin1('WAVE'), latin1('fmt '), le32(16), le16(1), le16(1), le32(rate), le32(rate), le16(1), le16(8), latin1('data'), le32(pcm.length), pcm);
}
