// 歌的文件存在这台设备的 IndexedDB 里，不上传到任何地方。
//
// 存的是原始字节（ArrayBuffer），不是 Blob：iPhone 的 Safari 里，存进 IndexedDB 的 Blob 在页面重开以后
// 经常读不出来（WebKit 缺陷 235687，报了几年还开着）。字节没有这个毛病。
//
// 两张表：songs 放每首歌的资料（歌名、顺序、封面……），audio 放音频本身。分开放，列歌单时不用把音频读进内存。

const NAME = 'yishou-files';
const VERSION = 1;
const SONGS = 'songs';
const AUDIO = 'audio';

function coded(code, cause) {
  return Object.assign(new Error((cause && cause.message) || code), { code });
}

// 存不进去多半是两种情况：空间不够；或者浏览器根本不让存（无痕浏览、存储被关了）
function failure(e) {
  if (e && e.code && String(e.code).startsWith('file-')) return e;
  return coded(e && e.name === 'QuotaExceededError' ? 'file-full' : 'file-storage', e);
}

function open(idb, name) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = idb.open(name, VERSION);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SONGS)) db.createObjectStore(SONGS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(AUDIO)) db.createObjectStore(AUDIO);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('open'));
    req.onblocked = () => reject(new Error('blocked'));
  });
}

// 返回 { all, audio, add, patch, remove }，都是异步的。打不开就抛 file-storage。
export async function openDb({ idb = globalThis.indexedDB, name = NAME } = {}) {
  if (!idb) throw coded('file-storage');
  let handle = null;

  async function connect() {
    if (!handle) {
      const db = await open(idb, name);
      const drop = () => {
        if (handle === db) handle = null;
      };
      db.onversionchange = () => {
        db.close();
        drop();
      };
      db.onclose = drop;
      handle = db;
    }
    return handle;
  }

  // 一次事务。work 拿到各张表，发出请求；它返回的那个请求的结果，就是这次事务的结果。
  async function once(stores, mode, work) {
    const db = await connect();
    return new Promise((resolve, reject) => {
      let tx;
      let req;
      try {
        tx = db.transaction(stores, mode);
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onabort = () => reject(tx.error || new Error('aborted'));
        req = work(...stores.map((s) => tx.objectStore(s)));
      } catch (e) {
        try {
          if (tx) tx.abort();
        } catch {
          /* 已经结束了 */
        }
        reject(e);
      }
    });
  }

  // iPhone 上页面开久了，和数据库的连接有时会自己断掉（报 "Connection to Indexed Database server lost"）。
  // 所以失败了先重连再试一次；空间不够这种，再试也没用，直接报。
  async function run(stores, mode, work) {
    try {
      return await once(stores, mode, work);
    } catch (e) {
      if (e && e.name === 'QuotaExceededError') throw failure(e);
      try {
        if (handle) handle.close();
      } catch {
        /* 本来就断了 */
      }
      handle = null;
      try {
        return await once(stores, mode, work);
      } catch (again) {
        throw failure(again);
      }
    }
  }

  try {
    await connect();
  } catch (e) {
    throw failure(e);
  }

  return {
    all: async () => (await run([SONGS], 'readonly', (songs) => songs.getAll())) || [],
    audio: async (id) => (await run([AUDIO], 'readonly', (audio) => audio.get(id))) || null,
    // 资料和音频一起写：要么都在，要么都不在
    add: (row, bytes) =>
      run([SONGS, AUDIO], 'readwrite', (songs, audio) => {
        audio.put(bytes, row.id);
        songs.put(row);
      }),
    // 只改给出的那几项：[{ id, 要改的项… }]。在同一次事务里先读后写，别处同时改的其他项不会被盖掉。
    // 已经删掉的歌不会被它写回来。
    patch: (changes) =>
      run([SONGS], 'readwrite', (songs) => {
        for (const { id, ...fields } of changes) {
          const req = songs.get(id);
          req.onsuccess = () => {
            if (req.result) songs.put({ ...req.result, ...fields });
          };
        }
      }),
    remove: (id) =>
      run([SONGS, AUDIO], 'readwrite', (songs, audio) => {
        songs.delete(id);
        audio.delete(id);
      }),
  };
}
