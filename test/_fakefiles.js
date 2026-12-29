// 假的 <audio>、假的存储、假的文件：只模拟 js/files.js 用到的那部分，行为照 HTML 标准写。时间是虚拟的。
//
// "音频文件"其实是一小段文字：FAKE|秒数|名字|。假的播放器看到这个记号就认它是能放的、有这么长；
// 没有记号的一律放不了。它替不了真的浏览器：iPhone 上真的能不能出声，这里测不到。

const text = new TextEncoder();

function domError(name) {
  return Object.assign(new Error(name), { name });
}

// URL.createObjectURL 的替身。registry 记着每个地址背后是什么。
export function fakeUrls() {
  const registry = new Map();
  const revoked = [];
  let n = 0;
  return {
    registry,
    revoked,
    get live() {
      return registry.size;
    },
    create(bytes, type) {
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const m = /FAKE\|(\d+(?:\.\d+)?)\|([^|]*)\|/.exec(new TextDecoder().decode(u8));
      const url = `fake:${++n}`;
      registry.set(url, m ? { dur: Math.round(Number(m[1]) * 1000), id: m[2], type: type || '', size: u8.byteLength } : { bad: true, type: type || '', size: u8.byteLength });
      return url;
    },
    revoke(url) {
      revoked.push(url);
      registry.delete(url);
    },
  };
}

export class FakeAudio {
  constructor({ now, registry }) {
    this.now = now;
    this.registry = registry;
    this.listeners = new Map();
    this.preload = '';
    this.error = null;
    this.paused = true;
    this.meta = null;
    this.srcValue = '';
    this.isEnded = false;
    this.pos = 0; // 暂停着的时候停在哪（毫秒）
    this.startedAt = 0;
    this.chainAt = null;
    this.loadSeq = 0;
    this.begun = false; // 现在装着的这一首出过声没有
    this.waiting = []; // 还没有结果的 play()
    this.history = []; // 放过的每一首：{ id, startAt, endAt, natural }
    this.calls = { play: 0, load: 0, pause: 0 };

    // —— 测试用的开关 ——
    this.gesture = true; // false：这一下不是手指点的
    this.unlocked = false; // 在点击里碰过（load / play）以后就一直是 true
    this.lazy = false; // true：没在点击里碰过就不读数据（iPhone 的脾气），loadedmetadata 不来
    this.hang = false; // true：play() 一直没有结果
    this.dropEnded = false; // true：放完了却不发通知
    this.stuckAt = null; // 设成毫秒数：放到这里就不往前走了，也不算放完
    this.liveDur = null; // 设成毫秒数：播放器报的时长和文件里写的不一样
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
  }

  removeEventListener(name, fn) {
    const set = this.listeners.get(name);
    if (set) set.delete(fn);
  }

  fire(name) {
    for (const fn of [...(this.listeners.get(name) || [])]) fn({ type: name });
  }

  get playable() {
    return !!(this.srcValue && this.meta && !this.meta.bad);
  }

  get src() {
    return this.srcValue;
  }

  set src(value) {
    this.reset();
    this.srcValue = String(value);
    this.meta = this.registry.get(this.srcValue) || null;
    this.announce();
  }

  removeAttribute(name) {
    if (name !== 'src') return;
    this.reset();
    this.srcValue = '';
    this.meta = null;
  }

  // 换地址、load() 都会把正在放的打断。出过声却没放完的（哪怕是先暂停再换走的），都记成"被切了"。
  reset() {
    this.advance();
    if (this.meta && this.begun && !this.isEnded) this.history.push({ id: this.meta.id, startAt: this.startedAt, endAt: this.now(), natural: false });
    this.begun = false;
    for (const p of this.waiting.splice(0)) p.reject(domError('AbortError'));
    this.paused = true;
    this.isEnded = false;
    this.pos = 0;
    this.error = null;
    this.loadSeq += 1;
  }

  // 读开头的信息，读到了就通知（真的浏览器也是过一会儿才通知）
  announce() {
    const seq = this.loadSeq;
    queueMicrotask(() => {
      if (seq !== this.loadSeq || !this.srcValue) return;
      if (!this.playable) {
        // 标准里的顺序：先记下错误、发 error 通知，再让等着的 play() 失败
        this.error = { code: 4 };
        this.fire('error');
        for (const p of this.waiting.splice(0)) p.reject(domError('NotSupportedError'));
        return;
      }
      if (this.lazy && !this.unlocked) return;
      this.fire('loadedmetadata');
      this.fire('durationchange');
    });
  }

  load() {
    this.calls.load += 1;
    if (this.gesture) this.unlocked = true;
    this.reset();
    this.announce();
  }

  play() {
    this.calls.play += 1;
    if (this.gesture) this.unlocked = true;
    if (!this.unlocked) return Promise.reject(domError('NotAllowedError'));
    if (!this.playable) {
      // 已经确认放不了的地址：马上失败。还没来得及看的（或者根本没有地址）：等看完再说。
      if (this.error) return Promise.reject(domError('NotSupportedError'));
      this.paused = false; // 标准规定：调用 play() 的当下 paused 就变成 false，哪怕后来发现放不了
      return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
    }
    if (this.hang) return new Promise(() => {});
    if (this.paused) {
      if (this.isEnded) this.pos = 0;
      this.begun = true;
      // 在"放完了"的通知里马上接着放：下一首从上一首结束的那一刻算起，中间没有空档
      this.startedAt = (this.chainAt ?? this.now()) - this.pos;
      this.paused = false;
      this.isEnded = false;
      queueMicrotask(() => this.fire('playing'));
    }
    return Promise.resolve();
  }

  pause() {
    this.calls.pause += 1;
    this.advance();
    if (this.paused) return;
    this.pos = this.elapsed();
    this.paused = true;
    this.fire('pause');
  }

  elapsed() {
    const ms = this.now() - this.startedAt;
    return this.stuckAt == null ? ms : Math.min(ms, this.stuckAt);
  }

  // 虚拟的时间走过了这首的结尾：记一笔，发"放完了"的通知。通知里要是马上接着放了下一首，继续往下算。
  advance() {
    if (this.advancing) return;
    this.advancing = true;
    try {
      while (!this.paused && this.playable) {
        const endAt = this.startedAt + this.meta.dur;
        if (this.now() < endAt || (this.stuckAt != null && this.stuckAt < this.meta.dur)) break;
        this.history.push({ id: this.meta.id, startAt: this.startedAt, endAt, natural: true });
        this.paused = true;
        this.isEnded = true;
        this.pos = this.meta.dur;
        if (this.dropEnded) break;
        this.chainAt = endAt;
        this.fire('pause');
        this.fire('ended');
        this.chainAt = null;
      }
    } finally {
      this.advancing = false;
    }
  }

  get ended() {
    this.advance();
    return this.isEnded;
  }

  get currentTime() {
    this.advance();
    if (!this.playable) return 0;
    return (this.paused ? this.pos : Math.min(this.elapsed(), this.meta.dur)) / 1000;
  }

  get duration() {
    return this.playable ? (this.liveDur ?? this.meta.dur) / 1000 : NaN;
  }
}

// filedb.js 的替身：存在内存里。读出来的都是拷贝，和真的数据库一样。
export function memoryDb() {
  const rows = new Map();
  const sounds = new Map();
  const db = {
    rows,
    sounds,
    failAdd: null, // 设成 'file-full' / 'file-storage'：写不进去
    failPatch: null, // 同上，改资料的时候
    reads: 0,
    gate: null, // 设成一个 Promise：读音频要等它（模拟读得慢）
    failRead: 0, // 接下来这么多次读音频会失败（存储一时读不出来）
    all: async () => [...rows.values()].map((r) => structuredClone(r)),
    audio: async (id) => {
      db.reads += 1;
      if (db.gate) await db.gate;
      if (db.failRead > 0) {
        db.failRead -= 1;
        throw Object.assign(new Error('file-storage'), { code: 'file-storage' });
      }
      const hit = sounds.get(id);
      return hit ? hit.slice(0) : null;
    },
    add: async (row, bytes) => {
      if (db.failAdd) throw Object.assign(new Error(db.failAdd), { code: db.failAdd });
      rows.set(row.id, structuredClone(row));
      sounds.set(row.id, bytes.slice(0));
    },
    patch: async (changes) => {
      if (db.failPatch) throw Object.assign(new Error(db.failPatch), { code: db.failPatch });
      for (const { id, ...fields } of changes) {
        if (rows.has(id)) rows.set(id, structuredClone({ ...rows.get(id), ...fields }));
      }
    },
    remove: async (id) => {
      rows.delete(id);
      sounds.delete(id);
    },
  };
  return db;
}

// 一个"能放的音频文件"。prefix：放在前面的真标签（见 _audiofiles.js）；bad：内容不是音频
export function fakeFile(name, { sec = 30, label = null, type = 'audio/mpeg', prefix = null, bad = false } = {}) {
  const id = label ?? name.replace(/\.[^.]+$/, '');
  const body = text.encode(bad ? `this is not audio: ${id}` : `FAKE|${sec}|${id}|`);
  return new File(prefix ? [prefix, body] : [body], name, { type });
}

export const SONGS = [
  ['小星星', 28],
  ['两只老虎', 24],
  ['小兔子乖乖', 30],
  ['数鸭子', 26],
  ['拔萝卜', 22],
  ['找朋友', 20],
  ['小燕子', 27],
  ['春天在哪里', 32],
  ['小毛驴', 25],
  ['蜗牛与黄鹂鸟', 29],
  ['丢手绢', 21],
  ['捉泥鳅', 31],
];
export const POEMS = [
  ['静夜思', 9],
  ['春晓', 8],
  ['咏鹅', 7],
  ['登鹳雀楼', 9],
  ['悯农', 8],
];

export const songFiles = (list = SONGS) => list.map(([name, sec]) => fakeFile(`${name}.mp3`, { sec }));
export const poemFiles = (list = POEMS) => list.map(([name, sec]) => fakeFile(`${name}.m4a`, { sec, type: 'audio/x-m4a' }));
