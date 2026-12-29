// 测试共用的小工具：假的存储、可重复的随机数、虚拟时钟。

export function memStore() {
  const m = new Map();
  return {
    get: (k) => (m.has(k) ? structuredClone(m.get(k)) : null),
    set: (k, v) => void m.set(k, structuredClone(v)),
    del: (k) => void m.delete(k),
  };
}

export function rngFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeClock(start = 1_700_000_000_000) {
  const clock = { t: start };
  return { clock, now: () => clock.t, wait: async (ms) => void (clock.t += ms) };
}

// 像页面里的定时器那样走：每次睡到"下一次该问播放器"的时候，问一次。走满 ms 毫秒，或者 until() 为真就停。
export async function run(ctl, clock, ms, until = null) {
  let left = ms;
  while (left > 0) {
    const step = Math.min(left, Math.max(1, ctl.nextPollDelay()));
    clock.t += step;
    left -= step;
    await ctl.poll();
    if (until && until()) return true;
  }
  return false;
}
