// 生成 Apple 开发者令牌的小工具。用临时生成的密钥来测，不碰任何真的密钥。

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_LIFETIME_S, makeToken, setupLink } from '../tools/apple-token.mjs';
import { tokenInfo, tokenStatus } from '../js/apple.js';

const TOOL = fileURLToPath(new URL('../tools/apple-token.mjs', import.meta.url));
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }); // Apple 的 .p8 就是这种格式
const NOW = Date.UTC(2027, 0, 1);

const part = (token, i) => JSON.parse(Buffer.from(token.split('.')[i], 'base64url').toString());

test('令牌：ES256 签名验得过，带着 Key ID、Team ID、有效期和允许的网址', () => {
  const { token, exp, iat } = makeToken({ keyPem, kid: 'ABC123DEFG', team: 'TEAM123456', days: 180, origins: ['https://family.example/yishou/?x=1'], now: NOW });
  const [h, p, sig] = token.split('.');
  assert.deepEqual(part(token, 0), { alg: 'ES256', kid: 'ABC123DEFG' });
  assert.deepEqual(part(token, 1), { iss: 'TEAM123456', iat, exp, origin: ['https://family.example'] });
  assert.equal(iat, NOW / 1000 - 30);
  assert.equal(exp - iat, 180 * 86400);

  const raw = Buffer.from(sig, 'base64url');
  assert.equal(raw.length, 64, 'JWT 要的是 64 字节的 r||s，不是 DER');
  assert.equal(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw), true);

  // 页面这边拆得开、认得出
  assert.deepEqual(tokenInfo(token), { kid: 'ABC123DEFG', teamId: 'TEAM123456', iat, exp, origins: ['https://family.example'] });
  assert.equal(tokenStatus(token, { now: NOW, origin: 'https://family.example' }), 'ok');
  assert.equal(tokenStatus(token, { now: NOW, origin: 'https://evil.example' }), 'origin');
});

test('有效期不会超过 Apple 的上限；不给网址就不带 origin；重复的网址只留一个', () => {
  const long = makeToken({ keyPem, kid: 'ABC123DEFG', team: 'TEAM123456', days: 400, now: NOW });
  assert.equal(long.exp - long.iat, MAX_LIFETIME_S);
  assert.equal('origin' in part(long.token, 1), false);

  const two = makeToken({ keyPem, kid: 'ABC123DEFG', team: 'TEAM123456', origins: ['https://a.example/x', 'https://a.example/y', 'http://127.0.0.1:5173/'], now: NOW });
  assert.deepEqual(two.origins, ['https://a.example', 'http://127.0.0.1:5173']);
});

test('给错东西时说人话：Key ID、Team ID、密钥文件、不是 P-256 的密钥', () => {
  const base = { keyPem, kid: 'ABC123DEFG', team: 'TEAM123456', now: NOW };
  assert.throws(() => makeToken({ ...base, kid: 'short' }), /Key ID/);
  assert.throws(() => makeToken({ ...base, team: 'TEAM-12345' }), /Team ID/);
  assert.throws(() => makeToken({ ...base, days: 0 }), /days/);
  assert.throws(() => makeToken({ ...base, keyPem: 'hello' }), /读不懂这个密钥文件/);
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => makeToken({ ...base, keyPem: rsa }), /P-256/);
  const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => makeToken({ ...base, keyPem: p384 }), /P-256/);
  assert.throws(() => makeToken({ ...base, origins: ['not a url'] }));
});

test('链接：令牌放在 # 后面（# 后面的内容不会发给服务器）', () => {
  assert.equal(setupLink('https://family.example/yishou/', 'aaa.bbb.ccc'), 'https://family.example/yishou/#am=aaa.bbb.ccc');
  assert.equal(setupLink('https://family.example/yishou/?demo', 'a.b.c'), 'https://family.example/yishou/?demo#am=a.b.c');
});

test('命令行：Key ID 从文件名里取，打印令牌和链接，不打印密钥', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yishou-token-'));
  try {
    const file = join(dir, 'AuthKey_ABC123DEFG.p8');
    writeFileSync(file, keyPem);
    const out = execFileSync(process.execPath, [TOOL, '--key', file, '--team', 'TEAM123456', '--site', 'https://family.example/yishou/'], { encoding: 'utf8' });
    const link = out.match(/https:\/\/family\.example\/yishou\/#am=(\S+)/);
    assert.ok(link, out);
    assert.equal(part(link[1], 0).kid, 'ABC123DEFG');
    assert.deepEqual(part(link[1], 1).origin, ['https://family.example']);
    assert.match(out, /有效期到 \d{4} 年 \d{1,2} 月 \d{1,2} 日/);
    assert.match(out, /只能在 https:\/\/family\.example 上用/);
    assert.equal(out.includes('PRIVATE KEY'), false);
    assert.equal(out.includes(keyPem.split('\n')[1]), false, '输出里不能有密钥的内容');

    // 文件名看不出 Key ID，又没给 --kid
    const odd = join(dir, 'mykey.p8');
    writeFileSync(odd, keyPem);
    const bad = spawnSync(process.execPath, [TOOL, '--key', odd, '--team', 'TEAM123456'], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--kid/);
    const ok = spawnSync(process.execPath, [TOOL, '--key', odd, '--team', 'TEAM123456', '--kid', 'ZZZ999YYY8', '--any-origin'], { encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /没有限制网址/);

    // 什么都不给：打印用法，退出码非 0
    const none = spawnSync(process.execPath, [TOOL], { encoding: 'utf8' });
    assert.equal(none.status, 1);
    assert.match(none.stdout, /用法/);

    // 到期怎么办：说的是页面里那个按钮的名字
    assert.match(out, /换令牌/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('命令行：仓库放在带符号链接的目录下，或者路径里有空格和中文，照样打印', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yishou-token-'));
  try {
    const file = join(dir, 'AuthKey_ABC123DEFG.p8');
    writeFileSync(file, keyPem);
    const linked = join(dir, '我的 仓库');
    symlinkSync(dirname(TOOL), linked, 'dir');
    const out = spawnSync(process.execPath, [join(linked, 'apple-token.mjs'), '--key', file, '--team', 'TEAM123456'], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /#am=\S+/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
