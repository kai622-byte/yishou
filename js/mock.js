// 模拟的播放器：演示模式（网址加 ?demo）和测试用。
// 队列规则照 Spotify 的来：手动加进队列的排在当前这首之后、播放列表剩余部分之前，先进先出。

import { rowItem } from './engine.js';

const SONGS = [
  ['小星星', '⭐', '#FFD166', 28],
  ['两只老虎', '🐯', '#F4A261', 24],
  ['小兔子乖乖', '🐰', '#F7B2C4', 30],
  ['数鸭子', '🦆', '#8ECAE6', 26],
  ['拔萝卜', '🥕', '#FF9F68', 22],
  ['找朋友', '🤝', '#B8E0A5', 20],
  ['小燕子', '🐦', '#A5C8F0', 27],
  ['春天在哪里', '🌸', '#F9C6D8', 32],
  ['小毛驴', '🫏', '#D9C2A7', 25],
  ['蜗牛与黄鹂鸟', '🐌', '#C9E4A6', 29],
  ['丢手绢', '🧣', '#F2B5A0', 21],
  ['捉泥鳅', '🐟', '#9AD4D6', 31],
];

const POEMS = [
  ['静夜思', '李白', 9],
  ['春晓', '孟浩然', 8],
  ['咏鹅', '骆宾王', 7],
  ['登鹳雀楼', '王之涣', 9],
  ['悯农', '李绅', 8],
];

function art(emoji, color) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">` +
    `<rect width="300" height="300" fill="${color}"/>` +
    `<circle cx="244" cy="52" r="92" fill="#fff" opacity=".2"/>` +
    `<text x="150" y="196" font-size="132" text-anchor="middle">${emoji}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function track(id, name, artist, seconds, img) {
  return {
    type: 'track',
    uri: `spotify:track:${id}`,
    name,
    duration_ms: seconds * 1000,
    artists: [{ name: artist }],
    album: { images: [{ url: img, width: 300, height: 300 }] },
  };
}

// stretch：把歌拉长几倍。演示里用 2，这样"快唱完才能点下一首"看得出来；测试用原长，跑得快。
export function demoCatalog(stretch = 1) {
  const songs = SONGS.map(([name, emoji, color, sec], i) => track(`demo-song-${i}`, name, '儿歌', sec * stretch, art(emoji, color)));
  const poems = POEMS.map(([name, poet, sec], i) => track(`demo-poem-${i}`, name, poet, sec, art('📜', '#E8DCC2')));
  return { songs, poems };
}

function notFound(message) {
  return Object.assign(new Error(message), { status: 404, reason: 'NO_ACTIVE_DEVICE' });
}

export class MockSpotify {
  constructor({ now = Date.now, catalog = demoCatalog() } = {}) {
    this.now = now;
    this.catalog = catalog;
    this.byUri = new Map([...catalog.songs, ...catalog.poems].map((t) => [t.uri, t]));
    this.ctx = [];
    this.idx = -1;
    this.q = [];
    this.cur = null;
    this.playing = false;
    this.repeatState = 'off';
    this.shuffleState = false;
    this.awake = true; // 置为 false 模拟"Spotify 在后台睡着了"
    this.history = []; // 每首放过的曲目：{ uri, from, startAt, endAt, natural }
    this.device = { id: 'demo-phone', name: '演示 iPhone', type: 'Smartphone', is_active: true, is_restricted: false };
    this.others = []; // 同一个账号下别的设备（电脑、音箱……），测试"声音跑到别处去"用
    this.playedOn = null; // 最近一次"开始播放"指定的设备
  }

  durOf(uri) {
    const t = this.byUri.get(uri);
    return t ? t.duration_ms : 30000;
  }

  begin(uri, from, at) {
    this.cur = { uri, from, startAt: at, dur: this.durOf(uri), pausedPos: 0 };
  }

  advance() {
    while (this.cur && this.playing) {
      const endAt = this.cur.startAt + this.cur.dur;
      if (this.now() < endAt) break;
      this.history.push({ uri: this.cur.uri, from: this.cur.from, startAt: this.cur.startAt, endAt, natural: true });
      this.step(endAt);
    }
  }

  step(at) {
    if (this.q.length) return this.begin(this.q.shift(), 'queue', at);
    this.idx += 1;
    if (this.idx >= this.ctx.length) {
      if (this.repeatState !== 'context' || !this.ctx.length) {
        this.cur = null;
        this.playing = false;
        return undefined;
      }
      this.idx = 0;
    }
    return this.begin(this.ctx[this.idx], 'context', at);
  }

  cut() {
    if (this.cur && this.playing) {
      this.history.push({
        uri: this.cur.uri,
        from: this.cur.from,
        startAt: this.cur.startAt,
        endAt: this.now(),
        natural: false,
      });
    }
  }

  // 声音现在从哪台设备出来
  speaker() {
    return this.others.find((d) => d.id === this.playedOn) || this.device;
  }

  need() {
    if (!this.awake && this.speaker() === this.device) throw notFound('Device not found');
  }

  async me() {
    return { id: 'demo', display_name: '演示' };
  }

  async playlists() {
    const img = (t) => t.album.images[0].url;
    return [
      { id: 'songs', name: '宝宝的歌', count: this.catalog.songs.length, img: img(this.catalog.songs[0]), owner: '演示' },
      { id: 'poems', name: '唐诗', count: this.catalog.poems.length, img: img(this.catalog.poems[0]), owner: '演示' },
    ];
  }

  async playlistItems(id) {
    const list = id === 'poems' ? this.catalog.poems : this.catalog.songs;
    return list.map((item) => rowItem({ is_local: false, item })).filter(Boolean);
  }

  async devices() {
    return [...(this.awake ? [this.device] : []), ...this.others].map((d) => ({ ...d }));
  }

  async state() {
    if (!this.awake && this.speaker() === this.device) return null;
    this.advance();
    if (!this.cur) return null;
    return {
      device: { ...this.speaker() },
      is_playing: this.playing,
      progress_ms: this.playing ? this.now() - this.cur.startAt : this.cur.pausedPos,
      item: this.byUri.get(this.cur.uri) || null,
      currently_playing_type: 'track',
      shuffle_state: this.shuffleState,
      repeat_state: this.repeatState,
    };
  }

  async queue() {
    this.advance();
    const rest = [...this.q, ...this.ctx.slice(this.idx + 1)].slice(0, 20);
    return {
      currently_playing: this.cur ? this.byUri.get(this.cur.uri) : null,
      queue: rest.map((u) => this.byUri.get(u)),
    };
  }

  async play({ uris, deviceId = null }) {
    const other = this.others.find((d) => d.id === deviceId);
    if (!other && !this.awake) throw notFound('Device not found');
    this.playedOn = other ? other.id : this.device.id;
    this.advance();
    this.cut();
    this.ctx = uris.slice();
    this.idx = 0;
    this.begin(this.ctx[0], 'context', this.now());
    this.playing = true;
  }

  async resume() {
    this.need();
    if (!this.cur) throw notFound('Player command failed: No active device found');
    if (!this.playing) {
      this.cur.startAt = this.now() - this.cur.pausedPos;
      this.playing = true;
    }
  }

  async pause() {
    this.need();
    this.advance();
    if (this.cur && this.playing) {
      this.cur.pausedPos = this.now() - this.cur.startAt;
      this.playing = false;
    }
  }

  async next() {
    this.need();
    this.advance();
    this.cut();
    this.step(this.now());
  }

  async enqueue(uri) {
    this.need();
    this.advance();
    if (!this.cur) throw notFound('Player command failed: No active device found');
    this.q.push(uri);
  }

  async shuffle(state) {
    this.need();
    this.shuffleState = !!state;
  }

  async repeat(state) {
    this.need();
    this.repeatState = state;
  }

  async transfer() {
    this.need();
  }
}
