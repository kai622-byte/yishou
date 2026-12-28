// 真正的 Spotify Web API（Personal 档，2026 年 12 月的文档）。接口和 mock.js 相同。
// 参考：https://developer.spotify.com/personal/documentation/web-api/reference

import { pickImage, rowItem } from './engine.js';

const API = 'https://api.spotify.com/v1';

export class SpotifyError extends Error {
  constructor(status, reason, message, retryAfter) {
    super(message || `HTTP ${status}`);
    this.status = status;
    this.reason = reason || '';
    this.retryAfter = retryAfter;
  }
}

export class Spotify {
  // token({ stale }) -> Promise<string>
  constructor({ token }) {
    this.token = token;
  }

  async request(method, path, { query, body } = {}, retried = false) {
    const token = await this.token();
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(query || {})) {
      if (v != null && v !== '') url.searchParams.set(k, v);
    }
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) {
      // 令牌过期。401 说明这条指令没有执行，换个令牌重发是安全的。
      // 其他失败一律不自动重试：切歌、入队这类指令重发可能执行两次。
      await this.token({ stale: token });
      return this.request(method, path, { query, body }, true);
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null; // 有些错误（比如账号不在白名单）返回的是纯文本
      }
    }
    if (!res.ok) {
      const err = data && data.error;
      const message = (err && typeof err === 'object' ? err.message : typeof err === 'string' ? err : '') || text.slice(0, 200);
      throw new SpotifyError(res.status, err && err.reason, message, res.headers.get('Retry-After'));
    }
    return data;
  }

  me() {
    return this.request('GET', '/me');
  }

  async playlists(max = 200) {
    const out = [];
    for (let offset = 0; offset < max; offset += 50) {
      const page = await this.request('GET', '/me/playlists', { query: { limit: 50, offset } });
      for (const p of (page && page.items) || []) {
        if (!p || !p.id) continue;
        out.push({
          id: p.id,
          name: p.name || '',
          count: (p.items && p.items.total) ?? (p.tracks && p.tracks.total) ?? null, // `tracks` 已弃用，改叫 `items`
          img: pickImage(p.images, 160),
          owner: (p.owner && p.owner.display_name) || '',
        });
      }
      if (!page || !page.next) break;
    }
    return out;
  }

  async playlistItems(id, max = 500) {
    const out = [];
    for (let offset = 0; offset < max; offset += 100) {
      const page = await this.request('GET', `/playlists/${encodeURIComponent(id)}/items`, {
        query: { limit: 100, offset, additional_types: 'track,episode' },
      });
      for (const row of (page && page.items) || []) {
        const item = rowItem(row);
        if (item) out.push(item);
      }
      if (!page || !page.next) break;
    }
    return out;
  }

  async devices() {
    const data = await this.request('GET', '/me/player/devices');
    return (data && data.devices) || [];
  }

  // 没有活动设备时返回 204，这里得到 null
  state() {
    return this.request('GET', '/me/player', { query: { additional_types: 'track,episode' } });
  }

  queue() {
    return this.request('GET', '/me/player/queue');
  }

  play({ deviceId, uris }) {
    return this.request('PUT', '/me/player/play', { query: { device_id: deviceId }, body: { uris } });
  }

  resume() {
    return this.request('PUT', '/me/player/play');
  }

  pause() {
    return this.request('PUT', '/me/player/pause');
  }

  next() {
    return this.request('POST', '/me/player/next');
  }

  enqueue(uri) {
    return this.request('POST', '/me/player/queue', { query: { uri } });
  }

  shuffle(state, deviceId) {
    return this.request('PUT', '/me/player/shuffle', { query: { state: state ? 'true' : 'false', device_id: deviceId } });
  }

  repeat(state, deviceId) {
    return this.request('PUT', '/me/player/repeat', { query: { state, device_id: deviceId } });
  }

  transfer(deviceId, play = false) {
    return this.request('PUT', '/me/player', { body: { device_ids: [deviceId], play } });
  }
}
