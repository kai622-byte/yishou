#!/usr/bin/env node
// 生成 Apple Music 的开发者令牌（JWT，ES256），并拼好发到手机上用的链接。只在本机读密钥，不联网。
//
//   node tools/apple-token.mjs --key ~/Downloads/AuthKey_ABC123DEFG.p8 --team TEAM123456
//
//   --key     Apple 后台下载的 .p8 私钥文件
//   --team    Team ID（10 位，developer.apple.com/account 的 Membership details 里）
//   --kid     Key ID（10 位）。不给就从文件名 AuthKey_XXXXXXXXXX.p8 里取
//   --days    有效天数，默认 180。Apple 最长允许 15777000 秒（约 182 天）
//   --site    网页放在哪，默认 https://kai622-byte.github.io/yishou/
//   --origin  这个令牌允许在哪个网址上用，可以给多次。不给就是 --site 所在的网址
//   --any-origin  不限制网址（不建议：令牌会出现在链接里）
//
// .p8 是私钥：不要提交到 git，不要发给别人。令牌（那一长串 eyJ…）到期就作废，重新运行一次即可。

import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_LIFETIME_S = 15777000; // Apple 的上限：六个月
const DEFAULT_SITE = 'https://kai622-byte.github.io/yishou/';
const ID_RE = /^[A-Za-z0-9]{10}$/;

const b64url = (input) => Buffer.from(input).toString('base64url');

// keyPem：.p8 文件的内容。origins：允许使用的网址（只留 协议 + 域名），空数组 = 不限制。
export function makeToken({ keyPem, kid, team, days = 180, origins = [], now = Date.now() }) {
  if (!ID_RE.test(String(kid || ''))) throw new Error('Key ID 应该是 10 位的字母和数字');
  if (!ID_RE.test(String(team || ''))) throw new Error('Team ID 应该是 10 位的字母和数字');
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) throw new Error('--days 要是一个正数');

  let key;
  try {
    key = createPrivateKey(keyPem);
  } catch {
    throw new Error('读不懂这个密钥文件。要的是 Apple 后台下载的 AuthKey_XXXXXXXXXX.p8');
  }
  if (key.asymmetricKeyType !== 'ec' || (key.asymmetricKeyDetails || {}).namedCurve !== 'prime256v1') {
    throw new Error('这个密钥不是 Apple 用的那种（要 P-256 椭圆曲线密钥）');
  }

  const iat = Math.floor(now / 1000) - 30; // 往回拨半分钟：电脑的钟稍微快一点时，Apple 不至于嫌它"来自未来"
  const exp = iat + Math.min(MAX_LIFETIME_S, Math.round(d * 86400));
  const list = [...new Set(origins.map((o) => new URL(o).origin))];
  const payload = { iss: String(team), iat, exp, ...(list.length ? { origin: list } : {}) };
  const head = `${b64url(JSON.stringify({ alg: 'ES256', kid: String(kid) }))}.${b64url(JSON.stringify(payload))}`;
  // JWT 要的是 r||s 拼起来的 64 字节签名，不是 OpenSSL 默认的 DER 格式
  const signature = sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' });
  return { token: `${head}.${b64url(signature)}`, iat, exp, origins: list };
}

export function setupLink(site, token) {
  const u = new URL(site);
  u.hash = `am=${token}`;
  return u.href;
}

function parseArgs(argv) {
  const out = { origin: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--any-origin') out.anyOrigin = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--')) {
      const value = argv[++i];
      if (value == null) throw new Error(`${a} 后面要跟一个值`);
      if (a === '--origin') out.origin.push(value);
      else out[a.slice(2)] = value;
    } else throw new Error(`看不懂的参数：${a}`);
  }
  return out;
}

const USAGE = `用法：node tools/apple-token.mjs --key AuthKey_XXXXXXXXXX.p8 --team XXXXXXXXXX
可选：--kid <Key ID>  --days <天数，默认 180>  --site <网页地址>  --origin <允许的网址>  --any-origin`;

export function main(argv, print = console.log) {
  const args = parseArgs(argv);
  if (args.help || !args.key || !args.team) {
    print(USAGE);
    return args.help ? 0 : 1;
  }
  const kid = args.kid || (basename(args.key).match(/^AuthKey_([A-Za-z0-9]{10})\.p8$/) || [])[1];
  if (!kid) throw new Error('文件名不是 AuthKey_XXXXXXXXXX.p8 的样子，请用 --kid 给出 Key ID');
  const site = args.site || DEFAULT_SITE;
  const origins = args.anyOrigin ? [] : args.origin.length ? args.origin : [site];
  const { token, exp, origins: allowed } = makeToken({ keyPem: readFileSync(args.key, 'utf8'), kid, team: args.team, days: args.days || 180, origins });
  const until = new Date(exp * 1000);
  const day = `${until.getFullYear()} 年 ${until.getMonth() + 1} 月 ${until.getDate()} 日`;

  print(`开发者令牌（有效期到 ${day}）：\n\n${token}\n`);
  print(`把下面这个链接发到小孩用的那台 iPhone 上，用 Safari 打开：\n\n${setupLink(site, token)}\n`);
  print(allowed.length ? `这个令牌只能在 ${allowed.join('、')} 上用。` : '这个令牌没有限制网址：谁拿到它都能以你的开发者账号的名义调用 Apple Music。');
  print(`到期后 Apple Music 就连不上了。到期前重新运行一次这个命令，然后在“一首一首”的家长首页最下面点“换令牌”，把新链接粘贴进去。`);
  return 0;
}

// 是不是直接运行的这个文件（而不是被测试 import 进去）。两边都换成真实路径再比：
// 仓库放在带符号链接的目录下时，Node 给的两个路径写法不一样，直接比会以为"不是"，结果什么都不打印。
function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (runDirectly()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`没有生成令牌：${e.message}`);
    process.exitCode = 1;
  }
}
