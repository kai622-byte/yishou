// 自己的音频文件：家长把歌的文件导进来，存在这台设备上，由这个页面自己放。不连任何音乐服务，不用账号。
// 接口和 spotify.js / apple.js / mock.js 相同；和 Apple Music 一样，播放器就在页面里（local = true）。
//
// 在 iPhone 上要小心的几件事（WebKit 的缺陷记录里都查得到，见 README）：
// - 音频按原始字节存，要放的时候才包成 Blob。存进 IndexedDB 的 Blob 在 iPhone 上重开页面后常常读不出来。
// - 整轮只用一个 <audio>。iPhone 只让"手指点击当下碰过的播放器"出声；同一个播放器换歌，不用再点。
// - 换好地址就直接 play()，不等 canplay 之类的事件：有的 iOS 版本上，blob 地址等不来这些事件。
// - Blob 的类型要写对：blob 地址没有扩展名，Safari 全靠类型认格式。

import { imageType, readTags, sniff } from './tags.js';

export const MAX_FILE_BYTES = 64 * 1024 * 1024; // 一个文件最大这么多：放的时候要整个读进内存
const WARM_BYTES = 48 * 1024 * 1024; // 提前读进内存备着的音频，总共不超过这么多
const RAW_ART_BYTES = 1.5 * 1024 * 1024; // 封面缩不了的时候，原图不超过这么大才留着
const START_GRACE_MS = 8000; // 说了"播放"，这么久还没动静，就算没放出来
const STUCK_AT_END_MS = 2500; // 停在结尾这么久却没等到"放完了"：当它放完了
const STUCK_MS = 15000; // 中途这么久不往前走：告诉家长
const FAIL_STREAK = 3; // 连着这么多首放不出来就停下，不空转

export const LISTS = { songs: '小孩的歌', poems: '唐诗' };

function coded(code, message, extra) {
  return Object.assign(new Error(message || code), { code }, extra);
}

const uriOf = (id) => `file:${id}`;
const idOf = (uri) => String(uri).replace(/^file:/, '');
const nameKey = (s) => String(s || '').trim().toLowerCase();

// —— 文件名、类型 ——

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

// "05 小星星.mp3" -> "小星星"。开头是 0 的两位数多半是专辑里的曲目号；"10 Little Indians" 这种不动。
export function cleanName(fileName) {
  return String(fileName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/_+/g, ' ')
    .replace(/^\s*0\d(?:\s*[-.、．]\s*|\s+)(?=\S)/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
}

// 歌名不能重复：小孩靠名字和图认歌，规则那一层也靠名字兜底认歌。重了就加个数字。
export function uniqueName(name, taken) {
  const base = name || '没有名字';
  if (!taken.has(nameKey(base))) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

const MIME_OF_KIND = { mp3: 'audio/mpeg', wav: 'audio/wav', aiff: 'audio/aiff', caf: 'audio/x-caf', flac: 'audio/flac', ogg: 'audio/ogg', aac: 'audio/aac', webm: 'audio/webm' };
const MIME_OF_EXT = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  m4b: 'audio/mp4',
  m4r: 'audio/mp4',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  '3gp': 'video/3gpp',
  aac: 'audio/aac',
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  aifc: 'audio/aiff',
  caf: 'audio/x-caf',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
  weba: 'audio/webm',
  amr: 'audio/amr',
  wma: 'audio/x-ms-wma',
};
// 同一种格式的各种叫法，统一成 Safari 最认的那个
const ALIAS = {
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/mpeg3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-aiff': 'audio/aiff',
  'audio/x-flac': 'audio/flac',
  'audio/x-aac': 'audio/aac',
  'audio/aacp': 'audio/aac',
};

// 这个文件该标成什么类型。kind 是看内容认出来的格式（tags.js 的 sniff），认出来了就以它为准。
export function mimeOf({ name = '', type = '' } = {}, kind = '') {
  const given = String(type || '').toLowerCase().split(';')[0].trim();
  const media = /^(audio|video)\//.test(given) ? ALIAS[given] || given : '';
  const byExt = MIME_OF_EXT[extOf(name)] || '';
  if (kind === 'mp4') {
    const mp4ish = (t) => /^(audio|video)\/(mp4|quicktime|x-m4v|3gpp)/.test(t);
    return mp4ish(media) ? media : mp4ish(byExt) ? byExt : 'audio/mp4';
  }
  if (kind) return MIME_OF_KIND[kind] || media || byExt;
  return media || byExt;
}

// —— 没有封面的歌：一个颜色加一个图案 ——

export const EMOJI = ['⭐', '🐯', '🐰', '🦆', '🥕', '🐦', '🌸', '🐌', '🐟', '🌙', '☀️', '🌈', '🚗', '🚂', '✈️', '🚀', '🎈', '🎂', '🍎', '🍌', '🐶', '🐱', '🐻', '🐼', '🐸', '🐘', '🦁', '🐝', '🦋', '🐢', '🐳', '🌻', '🎵', '🥁', '🎹', '🎺', '👶', '🧸', '❤️', '📜'];
const COLORS = ['#FFD166', '#F4A261', '#F7B2C4', '#8ECAE6', '#FF9F68', '#B8E0A5', '#A5C8F0', '#F9C6D8', '#D9C2A7', '#C9E4A6', '#F2B5A0', '#9AD4D6'];
const POEM_ART = { emoji: '📜', color: '#E8DCC2' };

export function emojiArt(emoji, color) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">` +
    `<rect width="300" height="300" fill="${color}"/>` +
    `<circle cx="244" cy="52" r="92" fill="#fff" opacity=".2"/>` +
    `<text x="150" y="196" font-size="132" text-anchor="middle">${emoji}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const colorOf = (emoji) => (emoji === POEM_ART.emoji ? POEM_ART.color : COLORS[Math.max(0, EMOJI.indexOf(emoji)) % COLORS.length]);

// —— 浏览器里才有的东西（测试里换成假的） ——

export const browserUrls = {
  create: (bytes, type) => URL.createObjectURL(new Blob([bytes], type ? { type } : undefined)),
  revoke: (url) => URL.revokeObjectURL(url),
};

// 把图片裁成正方形、缩小、存成 JPEG：封面原图常常有几 MB，格子里用不着那么大
export async function shrinkImage(bytes, type, size = 480) {
  const blob = new Blob([bytes], type ? { type } : undefined);
  let src = null;
  let url = '';
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        src = await createImageBitmap(blob);
      } catch {
        src = null;
      }
    }
    if (!src) {
      url = URL.createObjectURL(blob);
      src = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('image'));
        img.src = url;
      });
    }
    const w = src.naturalWidth || src.width;
    const h = src.naturalHeight || src.height;
    if (!w || !h) return null;
    const side = Math.min(w, h);
    const out = Math.min(size, side);
    const canvas = document.createElement('canvas');
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff'; // 透明的图存成 JPEG 时垫一层白
    ctx.fillRect(0, 0, out, out);
    ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
    const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    return jpeg ? { bytes: await jpeg.arrayBuffer(), type: 'image/jpeg' } : null;
  } finally {
    if (url) URL.revokeObjectURL(url);
    if (src && typeof src.close === 'function') src.close();
  }
}

async function sha1(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) return ''; // 不是 https 时没有这个功能：改用"文件名 + 大小"认重复
  const digest = new Uint8Array(await subtle.digest('SHA-1', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

// 导入时先试一下这个文件放不放得了、有多长：交给一个不出声的 <audio>，只读开头的信息。
// iPhone 上没经过点击的 <audio> 可能连信息都不肯读，所以 bless() 要在点"添加"的那一下里调用。
// 还是等不来（连着两次）的话，后面的文件就不试了，先收下，等真的放的时候再说。
export function makeProbe({ createAudio = () => new Audio(), urls = browserUrls, timeout = 4000 } = {}) {
  let el = null;
  let misses = 0;
  const get = () => {
    if (!el) {
      el = createAudio();
      el.preload = 'metadata';
    }
    return el;
  };
  return {
    bless() {
      misses = 0;
      try {
        get().load();
      } catch {
        /* 领不到就算了，后面有超时兜着 */
      }
    },
    // 返回 { ok: true, durMs } | { ok: false }（放不了）| { ok: null }（没试出来）
    async check(bytes, type) {
      if (misses >= 2) return { ok: null, durMs: 0 };
      const a = get();
      const url = urls.create(bytes, type);
      try {
        const res = await new Promise((resolve) => {
          let timer = 0;
          const done = (value) => {
            clearTimeout(timer);
            a.removeEventListener('loadedmetadata', onMeta);
            a.removeEventListener('error', onError);
            resolve(value);
          };
          const onMeta = () => done({ ok: true, durMs: Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration * 1000) : 0 });
          const onError = () => {
            const code = a.error && a.error.code;
            done({ ok: code === 3 || code === 4 ? false : null, durMs: 0 }); // 3 = 解不开，4 = 不认识这种格式
          };
          timer = setTimeout(() => done({ ok: null, durMs: 0, slow: true }), timeout);
          a.addEventListener('loadedmetadata', onMeta);
          a.addEventListener('error', onError);
          a.src = url;
        });
        misses = res.slow ? misses + 1 : 0;
        return { ok: res.ok, durMs: res.durMs };
      } finally {
        try {
          a.removeAttribute('src');
          a.load();
        } catch {
          /* 清不掉也不要紧 */
        }
        urls.revoke(url);
      }
    },
  };
}

// —— 歌库 + 播放器 ——

export class LocalFiles {
  // db：filedb.js 的 openDb()；audio：放歌用的那一个 <audio>；aux：家长试听用的另一个
  // probe：makeProbe()；thumb：shrinkImage；onChange：换歌了、播放状态变了；onProblem：放着放着出错了
  constructor({ db, audio, aux = null, probe = null, urls = browserUrls, thumb = null, here = 'mobile', now = Date.now, newId = null, hash = sha1, grace = START_GRACE_MS, onChange = null, onProblem = null }) {
    this.db = db;
    this.audio = audio;
    this.aux = aux;
    this.probe = probe;
    this.urls = urls;
    this.thumb = thumb || (async () => null);
    this.local = true;
    this.here = here;
    this.now = now;
    this.newId = newId || (() => (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`));
    this.hash = hash;
    this.grace = grace;
    this.onChange = onChange || (() => {});
    this.onProblem = onProblem || (() => {});

    this.rows = []; // 所有歌的资料，按表、按顺序排好
    this.byId = new Map();
    this.artUrls = new Map(); // id -> { at, url }：封面图的地址
    this.warmed = new Map(); // id -> { url, size }：已经读进内存、随时能放的音频
    this.loading = new Map(); // id -> 正在读的那个 Promise

    this.queue = []; // 这一轮排好的队
    this.pos = -1;
    this.loop = false;
    this.cur = null; // 播放器里现在装着的那一首：{ uri, row, pending, done, starting, … }
    this.ended = false; // 队放完了
    this.stopAfter = false; // 放完当前这首就停
    this.wantPlaying = false; // 现在应该有声音（家长没按暂停）
    this.unlocked = false; // 这个播放器出过声：以后换歌不用再经过点击
    this.token = 0; // 每次重新排队加一：等文件读完回来时，发现已经换了队就不再插手
    this.failStreak = 0;
    this.previewing = null;
    this.lastStamp = 0;

    audio.preload = 'auto';
    audio.addEventListener('ended', () => {
      if (audio.ended) this.onEnded(); // 换了歌以后才迟到的通知不算
    });
    audio.addEventListener('error', () => this.onError());
    for (const name of ['playing', 'pause', 'waiting']) audio.addEventListener(name, () => this.onChange());
    audio.addEventListener('durationchange', () => this.learnDuration(this.cur && this.cur.row, audio));
    if (aux) aux.addEventListener('ended', () => this.stopPreview());
  }

  get device() {
    const desktop = this.here === 'desktop';
    return { id: 'this-page', name: desktop ? '这台电脑' : '这台手机', type: desktop ? 'Computer' : 'Smartphone', is_active: true, is_restricted: false };
  }

  async devices() {
    return [this.device];
  }

  // 图的版本号：只增不减。同一毫秒里换两次图，也要认得出是两张不同的图。
  stamp() {
    this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
    return this.lastStamp;
  }

  // —— 歌库 ——

  async refresh() {
    const rows = await this.db.all();
    rows.sort((a, b) => (a.list === b.list ? a.order - b.order || a.addedAt - b.addedAt : a.list < b.list ? -1 : 1));
    this.rows = rows;
    this.byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of [...this.artUrls.keys()]) if (!this.byId.has(id)) this.dropArt(id);
    for (const id of [...this.warmed.keys()]) if (!this.byId.has(id)) this.dropWarm(id);
    return rows;
  }

  // 这张表里的全部（包括放不出来的）：歌单管理用
  list(kind) {
    return this.rows.filter((r) => r.list === kind);
  }

  // 能放的：摆给小孩、排进队里的只有这些
  usable(kind) {
    return this.rows.filter((r) => r.list === kind && !r.broken);
  }

  totalBytes() {
    return this.rows.reduce((sum, r) => sum + (r.size || 0), 0);
  }

  need(id) {
    const row = this.byId.get(id);
    if (!row) throw coded('file-missing');
    return row;
  }

  imgOf(row) {
    const art = row && row.art;
    if (art && art.kind === 'image' && art.bytes) {
      const hit = this.artUrls.get(row.id);
      if (hit && hit.at === art.at) return hit.url;
      if (hit) this.urls.revoke(hit.url);
      const url = this.urls.create(art.bytes, art.type);
      this.artUrls.set(row.id, { at: art.at, url });
      return url;
    }
    if (row) this.dropArt(row.id); // 以前是照片、现在换成了图案：照片的地址收回
    if (art && art.kind === 'emoji') return emojiArt(art.emoji, art.color);
    return '';
  }

  dropArt(id) {
    const hit = this.artUrls.get(id);
    if (!hit) return;
    this.artUrls.delete(id);
    this.urls.revoke(hit.url);
  }

  itemOf(row) {
    return { uri: uriOf(row.id), name: row.name, by: row.by || '', img: this.imgOf(row), dur: row.dur || 0 };
  }

  async playlists() {
    return ['songs', 'poems'].map((id) => ({ id, name: LISTS[id], count: this.usable(id).length, img: '', owner: '' }));
  }

  async playlistItems(id) {
    return this.usable(id === 'poems' ? 'poems' : 'songs').map((r) => this.itemOf(r));
  }

  defaultArt(list, rows) {
    if (list === 'poems') return { kind: 'emoji', ...POEM_ART, at: this.stamp() };
    const pool = EMOJI.filter((e) => e !== POEM_ART.emoji);
    const used = new Set(rows.filter((r) => r.art && r.art.kind === 'emoji').map((r) => r.art.emoji));
    const emoji = pool.find((e) => !used.has(e)) || pool[rows.length % pool.length];
    return { kind: 'emoji', emoji, color: colorOf(emoji), at: this.stamp() };
  }

  // 文件里带的封面 -> 存下来的小图。缩不了的话，原图不大就直接留着。
  async imageArt(bytes, type, from) {
    // 先拷一份只有图片的：标签读出来的是整个文件上的一段，原样存的话会把整首歌再存一遍
    const own = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes;
    let small = null;
    try {
      small = await this.thumb(own, type);
    } catch {
      small = null;
    }
    if (small && small.bytes) return { kind: 'image', from, bytes: small.bytes, type: small.type, at: this.stamp() };
    const kind = imageType(new Uint8Array(own));
    if (kind && own.byteLength <= RAW_ART_BYTES) return { kind: 'image', from, bytes: own, type: kind, at: this.stamp() };
    return null;
  }

  // 把选中的文件一个一个收进来。files 是 File（或者形状一样的东西）。onProgress(第几个, 一共几个, 文件名)。
  // 返回 { added: [资料], skipped: [{ name, why }], stopped: null | 'full' | 'storage' }
  //   why：'empty' 空文件 | 'big' 太大 | 'unreadable' 读不出来 | 'dup' 已经有了 | 'dup-other' 在另一张表里
  //        | 'format' 不是能放的音频 | 'full' 存储空间不够 | 'storage' 存不进去
  async importFiles(files, { list = 'songs', onProgress = null } = {}) {
    const all = Array.from(files || []);
    const added = [];
    const skipped = [];
    let stopped = null;
    const taken = new Set(this.rows.map((r) => nameKey(r.name)));
    let order = this.list(list).reduce((max, r) => Math.max(max, r.order || 0), 0);

    for (let i = 0; i < all.length; i++) {
      const file = all[i];
      const name = String((file && file.name) || '');
      const skip = (why) => skipped.push({ name, why });
      if (stopped) {
        skip(stopped);
        continue;
      }
      if (onProgress) onProgress(i, all.length, name);
      if (!file || !file.size) {
        skip('empty');
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        skip('big');
        continue;
      }
      let bytes;
      try {
        bytes = await file.arrayBuffer();
      } catch {
        skip('unreadable');
        continue;
      }
      let digest = '';
      try {
        digest = await this.hash(bytes);
      } catch {
        digest = '';
      }
      const twin = [...this.rows, ...added].find((r) => (digest ? r.hash === digest : r.file === name && r.size === bytes.byteLength));
      if (twin) {
        skip(twin.list === list ? 'dup' : 'dup-other');
        continue;
      }

      const kind = sniff(bytes);
      const type = mimeOf(file, kind);
      const tags = readTags(bytes);
      let probed = { ok: null, durMs: 0 };
      if (this.probe) {
        try {
          probed = await this.probe.check(bytes, type);
        } catch {
          probed = { ok: null, durMs: 0 };
        }
      }
      // 内容认不出是什么格式的：播放器说能放才收；没试出来的，至少得自称是音频或视频
      if (!kind && (probed.ok === false || (probed.ok !== true && !/^(audio|video)\//.test(type)))) {
        skip('format');
        continue;
      }

      const row = {
        id: this.newId(),
        list,
        order: ++order,
        name: uniqueName(tags.title || cleanName(name), taken),
        by: tags.artist || '',
        dur: probed.durMs || tags.durMs || 0,
        type,
        size: bytes.byteLength,
        file: name,
        hash: digest,
        art: null,
        hasCover: false,
        // 认得出格式、播放器却说放不了（比如带版权保护）：照样收下，标成"放不出来"，不摆给小孩。
        // 家长在歌单里点一下试听，放得出来就自动摘掉这个标记。
        broken: probed.ok === false,
        played: probed.ok === true, // 这台设备确认过放得出来
        addedAt: this.now(),
      };
      taken.add(nameKey(row.name));
      if (tags.cover) row.art = await this.imageArt(tags.cover.bytes, tags.cover.type, 'cover');
      row.hasCover = !!row.art;
      if (!row.art) row.art = this.defaultArt(list, [...this.rows, ...added]);

      try {
        await this.db.add(row, bytes);
      } catch (e) {
        stopped = e && e.code === 'file-full' ? 'full' : 'storage';
        skip(stopped);
        continue;
      }
      added.push(row);
    }
    if (onProgress) onProgress(all.length, all.length, '');
    await this.refresh();
    return { added, skipped, stopped };
  }

  // 只改这几项，别的不动（不整条重写：免得把同时发生的另一处改动盖掉）
  async save(row, patch) {
    await this.db.patch([{ id: row.id, ...patch }]);
    await this.refresh();
    return this.byId.get(row.id);
  }

  async rename(id, name) {
    const row = this.need(id);
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
    if (!clean || clean === row.name) return row;
    const taken = new Set(this.rows.filter((r) => r.id !== id).map((r) => nameKey(r.name)));
    return this.save(row, { name: uniqueName(clean, taken) });
  }

  // 往前（-1）或往后（+1）挪一位
  async move(id, delta) {
    const row = this.need(id);
    const list = this.list(row.list);
    const other = list[list.findIndex((r) => r.id === id) + delta];
    if (!other) return false;
    await this.db.patch([
      { id: row.id, order: other.order },
      { id: other.id, order: row.order },
    ]);
    await this.refresh();
    return true;
  }

  async remove(id) {
    this.need(id);
    if (this.previewing && this.previewing.id === id) this.stopPreview();
    await this.db.remove(id);
    await this.refresh();
  }

  async setEmoji(id, emoji) {
    return this.save(this.need(id), { art: { kind: 'emoji', emoji, color: colorOf(emoji), at: this.stamp() } });
  }

  // 家长从照片里选的图
  async setPhoto(id, file) {
    const row = this.need(id);
    const bytes = await file.arrayBuffer();
    const art = await this.imageArt(bytes, file.type || imageType(new Uint8Array(bytes)), 'photo');
    if (!art) throw coded('file-image');
    return this.save(row, { art });
  }

  // 换回文件自带的封面
  async restoreCover(id) {
    const row = this.need(id);
    const bytes = await this.db.audio(id);
    if (!bytes) throw coded('file-missing', row.name);
    const cover = readTags(bytes).cover;
    const art = cover ? await this.imageArt(cover.bytes, cover.type, 'cover') : null;
    if (!art) return row;
    return this.save(row, { art, hasCover: true });
  }

  // 存一下这几项，存不上也不拦着播放
  async note(id, fields) {
    try {
      await this.db.patch([{ id, ...fields }]);
    } catch {
      /* 记不下来就算了：下次还会再发现 */
    }
  }

  async markBroken(row, broken) {
    const fresh = row && this.byId.get(row.id);
    if (!fresh || !!fresh.broken === broken) return;
    fresh.broken = broken; // 马上生效：给小孩的歌单里立刻就没有（或者又有）它了
    await this.note(fresh.id, { broken });
  }

  // 这首在这台设备上放出来了：记一笔，顺手摘掉"放不出来"的标记
  played(row) {
    const fresh = row && this.byId.get(row.id);
    if (!fresh || (fresh.played && !fresh.broken)) return;
    fresh.played = true;
    fresh.broken = false;
    this.note(fresh.id, { played: true, broken: false });
  }

  // 这首放不出来。从来没放出来过的，才标成"放不出来"（以后不摆给小孩）；
  // 以前放得出来的，多半是一时的毛病，不标：不能让小孩熟悉的歌因为一次意外就从格子里消失。
  async flunk(row) {
    const fresh = row && this.byId.get(row.id);
    if (fresh && !fresh.played) await this.markBroken(fresh, true);
  }

  // 播放器报的时长比导入时估的准：记下来
  learnDuration(row, el) {
    const fresh = row && this.byId.get(row.id);
    const d = el && el.duration;
    if (!fresh || !Number.isFinite(d) || d <= 0) return;
    const ms = Math.round(d * 1000);
    if (Math.abs((fresh.dur || 0) - ms) < 1000) return;
    fresh.dur = ms;
    this.note(fresh.id, { dur: ms });
  }

  // —— 把音频读进内存 ——

  // 这一首的 blob 地址；没读过就现在读。同一首同时只读一次。
  ensureUrl(id) {
    const hit = this.warmed.get(id);
    if (hit) {
      this.warmed.delete(id); // 挪到最后：最近用过
      this.warmed.set(id, hit);
      return Promise.resolve(hit.url);
    }
    if (this.loading.has(id)) return this.loading.get(id);
    const job = (async () => {
      const row = this.byId.get(id);
      if (!row) throw coded('file-missing');
      const bytes = await this.db.audio(id);
      if (!bytes) throw coded('file-missing', row.name);
      const url = this.urls.create(bytes, row.type);
      this.warmed.set(id, { url, size: bytes.byteLength });
      this.trim();
      return url;
    })();
    this.loading.set(id, job);
    const clear = () => {
      if (this.loading.get(id) === job) this.loading.delete(id);
    };
    job.then(clear, clear);
    return job;
  }

  // 正在用的地址不能收回：播放器是边放边读的
  inUse() {
    const ids = new Set();
    if (this.cur) ids.add(idOf(this.cur.uri));
    const next = this.nextId();
    if (next) ids.add(next);
    if (this.previewing) ids.add(this.previewing.id);
    return ids;
  }

  trim() {
    let total = 0;
    for (const v of this.warmed.values()) total += v.size;
    if (total <= WARM_BYTES) return;
    const keep = this.inUse();
    for (const [id, v] of [...this.warmed]) {
      if (total <= WARM_BYTES) break;
      if (keep.has(id)) continue;
      this.warmed.delete(id);
      this.urls.revoke(v.url);
      total -= v.size;
    }
  }

  dropWarm(id) {
    const hit = this.warmed.get(id);
    if (!hit) return;
    this.warmed.delete(id);
    this.urls.revoke(hit.url);
  }

  // 提前把这几首读进内存。这样点下去的那一刻不用等，直接出声（iPhone 只认点击当下发出的"播放"）。
  // 一次只跑一趟：同时跑两趟的话，各算各的总量，会超出上限又被挤掉。
  warm(uris) {
    const list = (uris || []).slice();
    const job = (this.warming || Promise.resolve()).then(() => this.warmNow(list));
    this.warming = job.catch(() => {});
    return job;
  }

  async warmNow(uris) {
    let total = 0;
    for (const v of this.warmed.values()) total += v.size;
    for (const uri of uris || []) {
      const id = idOf(uri);
      const row = this.byId.get(id);
      if (!row || this.warmed.has(id)) continue;
      if (total + (row.size || 0) > WARM_BYTES) break;
      try {
        await this.ensureUrl(id);
        total += row.size || 0;
      } catch {
        /* 读不出来的，等真的放到它再报 */
      }
    }
  }

  // —— 播放 ——

  // 趁手指还在屏幕上，给播放器领好"可以出声"的资格（在点击里碰过它一下就算）。
  // 已经出过声的不用再领；播放器里装着歌的时候也不碰，load() 会把它清掉。
  bless() {
    if (this.unlocked || this.cur) return;
    try {
      this.audio.load();
    } catch {
      /* 领不到的话，待会儿会提示"再点一下" */
    }
  }

  // 把这一首装进播放器（还没出声）。retried：这已经是换了新地址以后的第二次
  attach(uri, url, retried = false) {
    this.cur = { uri, row: this.byId.get(idOf(uri)) || null, pending: false, done: false, starting: false, retried, lastT: -1, moveAt: 0, stallTold: false };
    this.audio.src = url;
    return this.cur;
  }

  // 等"播放"有结果，但不无限等
  within(promise) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(coded('file-silent')), this.grace);
      Promise.resolve(promise).then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  callPlay(el) {
    try {
      return Promise.resolve(el.play());
    } catch (e) {
      return Promise.reject(e);
    }
  }

  // 放出来了
  started(c) {
    this.unlocked = true;
    this.played(c.row);
    if (!c.retried) return;
    // 换了新地址才放出来：说明内存里备着的旧地址失效了（浏览器在后台清掉了它们背后的数据），别的多半也一样
    const keep = idOf(c.uri);
    for (const id of [...this.warmed.keys()]) if (id !== keep) this.dropWarm(id);
    this.prefetch();
  }

  // 让播放器里这首出声，等到它真的放起来。调用它的那一下（audio.play()）是同步发出的。
  // 放不出来的话，换一个新的地址再试一次；还不行才报。
  async begin(my) {
    for (;;) {
      const c = this.cur;
      c.starting = true;
      try {
        await this.within(this.callPlay(this.audio));
        this.started(c);
        return;
      } catch (e) {
        if (my !== this.token || this.cur !== c) return; // 这期间已经换了别的，不关这一次的事
        const name = e && e.name;
        if (name === 'AbortError') return; // 被后来的暂停或换歌顶掉了
        if (name === 'NotAllowedError') throw coded('tap-to-play'); // 浏览器不让出声：歌已经装好，再点一下就行
        if (e && e.code === 'file-silent') throw e;
        if (!c.retried) {
          const id = idOf(c.uri);
          let url = '';
          try {
            this.dropWarm(id);
            url = await this.ensureUrl(id);
          } catch {
            url = '';
          }
          if (my !== this.token || this.cur !== c) return;
          if (url) {
            this.attach(c.uri, url, true); // 点击的那一下已经让播放器领过资格，这次不在点击里也能放
            continue;
          }
        }
        this.flunk(c.row);
        throw coded('file-broken', c.row ? c.row.name : '', { uri: c.uri });
      } finally {
        c.starting = false;
      }
    }
  }

  // 排好整轮的队，开始放第一首。从点击到 audio.play() 之间：文件已经备在内存里的话，一步都不等。
  async play({ uris, loop = false }) {
    this.stopPreview();
    const my = ++this.token;
    this.queue = (uris || []).slice();
    this.pos = 0;
    this.loop = !!loop;
    this.stopAfter = false;
    this.ended = false;
    this.failStreak = 0;
    if (!this.queue.length) throw coded('empty');
    this.wantPlaying = true;
    const uri = this.queue[0];
    const id = idOf(uri);
    const hit = this.warmed.get(id);
    let url = hit ? hit.url : '';
    if (!hit) {
      // 文件还没读进内存：先趁点击把资格领了，再去读
      if (!this.unlocked) {
        this.cur = null;
        try {
          this.audio.load();
        } catch {
          /* 见 bless */
        }
      }
      try {
        url = await this.ensureUrl(id);
      } catch (e) {
        if (my !== this.token) return;
        const row = this.byId.get(id);
        const missing = !(e && e.code === 'file-storage');
        if (missing) this.markBroken(row, true); // 文件不在了：不再摆给小孩
        throw coded(missing ? 'file-missing' : 'file-storage', row ? row.name : '', { uri });
      }
      if (my !== this.token) return;
    }
    this.attach(uri, url);
    await this.begin(my);
    this.prefetch();
  }

  async resume() {
    this.stopPreview();
    const c = this.cur;
    if (!c || this.ended) return; // 没有可以接着放的东西
    this.wantPlaying = true;
    if (c.pending) return; // 下一首正在读，读好了自己会放
    await this.begin(this.token);
  }

  async pause() {
    this.wantPlaying = false;
    try {
      this.audio.pause();
    } catch {
      /* 本来就停着 */
    }
  }

  // 家长按"跳过这一首"
  async next() {
    const c = this.cur;
    if (!c || this.ended) return;
    c.done = true;
    try {
      this.audio.pause();
    } catch {
      /* 本来就停着 */
    }
    this.advance();
  }

  // 把曲目插到"当前这首"的紧后面，顺序就是 uris 的顺序（唐诗、歌）
  async enqueueNext(uris) {
    if (this.pos < 0 || this.ended || this.stopAfter) throw coded('file-other', 'nothing playing');
    this.queue.splice(this.pos + 1, 0, ...uris);
    this.prefetch();
  }

  // 一轮的最后一首：放完它就停，后面排着的不放。因为播放器是自己的，可以让这首完整放完，不用提前掐。
  stopAfterCurrent() {
    this.stopAfter = true;
  }

  nextId() {
    if (this.stopAfter || this.ended || this.pos < 0) return null;
    let n = this.pos + 1;
    if (n >= this.queue.length) {
      if (!this.loop) return null;
      n = 0;
    }
    return this.queue[n] ? idOf(this.queue[n]) : null;
  }

  // 趁当前这首在放，把下一首读进内存：换歌的那一下不用等
  prefetch() {
    const id = this.nextId();
    if (id) this.ensureUrl(id).catch(() => {});
  }

  runOut() {
    this.ended = true;
    this.wantPlaying = false;
    this.onChange();
  }

  // 换下一首。文件已经在内存里的话，这里一步都不等：在"放完了"的通知里直接换地址、直接播放。
  advance() {
    if (this.stopAfter) return this.runOut();
    let n = this.pos + 1;
    if (n >= this.queue.length) {
      if (!this.loop) return this.runOut();
      n = 0;
    }
    this.pos = n;
    const uri = this.queue[n];
    const hit = this.warmed.get(idOf(uri));
    if (hit) {
      this.attach(uri, hit.url);
      this.kick(this.token);
    } else {
      this.fetchThenPlay(uri, false);
    }
    this.prefetch();
    this.onChange();
    return undefined;
  }

  // 这一首还没在内存里：先占着"当前这首"的位置，读好了再放。这段空档里也算在放。
  fetchThenPlay(uri, retried) {
    const my = this.token;
    const waiting = { uri, row: this.byId.get(idOf(uri)) || null, pending: true, done: false, retried };
    this.cur = waiting;
    this.ensureUrl(idOf(uri)).then(
      (url) => {
        if (my !== this.token || this.cur !== waiting) return;
        this.attach(uri, url, retried);
        this.kick(my);
        this.onChange();
      },
      (e) => {
        if (my === this.token && this.cur === waiting) this.skipBad(waiting, e);
      },
    );
  }

  // 接着放（不在点击里）：这个播放器已经出过声，浏览器不会拦
  kick(my) {
    if (!this.wantPlaying) return; // 家长按了暂停：歌换好了，先不出声
    const c = this.cur;
    this.callPlay(this.audio).then(
      () => {
        if (my === this.token && this.cur === c) this.started(c);
      },
      (e) => {
        if (my !== this.token || this.cur !== c || c.done) return;
        const name = e && e.name;
        if (name === 'AbortError') return;
        if (name === 'NotAllowedError') {
          this.wantPlaying = false;
          this.onProblem(coded('tap-to-play'));
          this.onChange();
        } else if (!this.audio.error) {
          this.skipBad(c, e); // 有 error 的话，下面的 onError 会管
        }
      },
    );
  }

  // 这一首没放出来。
  //   先换一个新的地址再试一次：内存里备着的地址偶尔会失效，存储也偶尔会读不出来。
  //   还是不行：记下来，告诉家长，接着放下一首（不让小孩对着没声音的画面干等）。
  skipBad(c, e) {
    if (c.done) return;
    c.done = true;
    const code = e && e.code;
    const missing = code === 'file-missing';
    if (!c.retried && !missing) {
      this.dropWarm(idOf(c.uri));
      this.fetchThenPlay(c.uri, true);
      this.onChange();
      return;
    }
    const storage = code === 'file-storage';
    const row = this.byId.get(idOf(c.uri)) || null;
    // 文件不在了，或者这台设备从来没把它放出来过：以后也放不出来。标上记号，从排好的队里拿掉。
    // 以前放得出来的、存储一时读不出来的：多半是一时的毛病，留着。
    const gone = missing || (!storage && !!row && !row.played);
    if (gone) {
      this.markBroken(row, true);
      this.dropFromQueue(c.uri);
    }
    this.onProblem(coded(missing ? 'file-missing' : storage ? 'file-storage' : 'file-broken', row ? row.name : '', { uri: c.uri }));
    this.failStreak += 1;
    if (!this.queue.length || this.failStreak >= FAIL_STREAK || this.failStreak >= this.queue.length) this.runOut();
    else this.advance();
  }

  // 循环回来的时候不再撞上它
  dropFromQueue(uri) {
    let before = 0;
    this.queue = this.queue.filter((u, i) => {
      if (u !== uri) return true;
      if (i <= this.pos) before += 1;
      return false;
    });
    this.pos -= before;
  }

  onError() {
    const c = this.cur;
    if (!c || c.pending || c.done || c.starting) return; // 刚开始放的那一下由 begin() 自己报
    const err = this.audio.error;
    // 播放器身上已经没有错误了：这是上一首迟到的通知（已经换了歌），不能算到现在这首头上。
    // code 1 是我们自己换歌打断的。
    if (!err || err.code === 1) return;
    this.skipBad(c, null);
  }

  onEnded() {
    const c = this.cur;
    if (!c || c.pending || c.done) return;
    c.done = true;
    this.failStreak = 0;
    this.advance();
  }

  // 每次问状态时顺便看一眼：万一"放完了"的通知没来（页面睡着过，或者浏览器的毛病），在这里补上
  sync() {
    const c = this.cur;
    const a = this.audio;
    if (!c || c.pending || c.done || this.ended) return;
    const over = a.ended; // 假的播放器会在这里面触发"放完了"，所以先读，再看 cur 变没变
    if (this.cur !== c || c.done) return;
    if (over) {
      this.onEnded();
      return;
    }
    if (!this.wantPlaying || a.paused) {
      c.moveAt = 0;
      return;
    }
    const t = Number(a.currentTime) || 0;
    const now = this.now();
    if (t !== c.lastT || !c.moveAt) {
      c.lastT = t;
      c.moveAt = now;
      return;
    }
    const stuck = now - c.moveAt;
    const d = a.duration;
    if (Number.isFinite(d) && d > 0 && d - t <= 1.5 && stuck >= STUCK_AT_END_MS) {
      this.onEnded();
    } else if (stuck >= STUCK_MS && !c.stallTold) {
      c.stallTold = true;
      this.onProblem(coded('file-stalled', c.row ? c.row.name : ''));
    }
  }

  // 拼成和 Spotify 的 GET /me/player 一样的形状，规则层不用知道是谁在放
  state() {
    this.sync();
    const c = this.cur;
    if (!c) return null;
    const a = this.audio;
    const row = this.byId.get(idOf(c.uri)) || c.row || {}; // 资料可能刚改过（换了名字、换了图）
    const live = !c.pending && Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration * 1000) : 0;
    const img = row.id ? this.imgOf(row) : '';
    return {
      // 换歌的那一小会儿（下一首还在读）也算在放：这时候不能让小孩点一首重新开始
      is_playing: this.wantPlaying && !this.ended && (!!c.pending || !a.paused),
      ended: this.ended,
      progress_ms: c.pending ? 0 : Math.max(0, Math.round((Number(a.currentTime) || 0) * 1000)),
      item: {
        type: 'track',
        uri: c.uri,
        name: row.name || '',
        duration_ms: live || row.dur || 0,
        artists: [{ name: row.by || '' }],
        album: { images: img ? [{ url: img, width: 300, height: 300 }] : [] },
      },
      device: { ...this.device, volume_percent: null },
    };
  }

  // —— 家长在歌单里试听 ——

  // 用另一个播放器放，不碰正在进行的那一轮。在点击里直接调用。放得出来就顺手摘掉"放不出来"的标记。
  async preview(id, { onStop = null } = {}) {
    const a = this.aux;
    if (!a) return false;
    this.stopPreview();
    const row = this.need(id);
    const mine = { id, onStop };
    this.previewing = mine;
    const quit = () => {
      if (this.previewing === mine) this.stopPreview();
    };
    for (let attempt = 0; ; attempt++) {
      const hit = this.warmed.get(id);
      let url = hit ? hit.url : '';
      if (!hit) {
        if (!attempt) {
          try {
            a.load(); // 趁点击领资格，见 bless
          } catch {
            /* 同上 */
          }
        }
        try {
          url = await this.ensureUrl(id);
        } catch (e) {
          quit();
          const missing = !(e && e.code === 'file-storage');
          if (missing) await this.markBroken(row, true);
          throw coded(missing ? 'file-missing' : 'file-storage', row.name);
        }
        if (this.previewing !== mine) return false;
      }
      a.src = url;
      try {
        await this.within(this.callPlay(a));
        break;
      } catch (e) {
        if (this.previewing !== mine) return false;
        const name = e && e.name;
        if (name === 'AbortError') {
          quit();
          return false;
        }
        if (name === 'NotAllowedError' || (e && e.code === 'file-silent')) {
          quit();
          throw name === 'NotAllowedError' ? coded('tap-to-play') : e;
        }
        if (!attempt) {
          this.dropWarm(id); // 换一个新的地址再试一次
          continue;
        }
        quit();
        await this.flunk(row);
        throw coded('file-broken', row.name);
      }
    }
    if (this.previewing !== mine) return false;
    this.played(row);
    this.learnDuration(row, a);
    return true;
  }

  stopPreview() {
    const p = this.previewing;
    if (!p) return;
    this.previewing = null;
    const a = this.aux;
    try {
      a.pause();
      a.removeAttribute('src');
      a.load();
    } catch {
      /* 清不掉也不要紧 */
    }
    if (p.onStop) p.onStop();
  }

  // Spotify 才需要的指令，这里没有对应的东西
  async shuffle() {}
  async repeat() {}
  async transfer() {}
}
