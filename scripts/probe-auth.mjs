#!/usr/bin/env node
/**
 * probe-auth.mjs — 探测本机 CodeBuddy / WorkBuddy 登录态
 *
 * 用途：M0 可行性验证。只读取官方客户端凭证文件，输出账号身份与 token 状态。
 * 安全约定：绝不输出 token 明文、密文或 envelope 内容，只输出加密元信息（算法/keyId）。
 *
 * 用法：
 *   node scripts/probe-auth.mjs
 *   node scripts/probe-auth.mjs --json
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir, platform } from 'node:os';

const AUTH_DIRS = {
  darwin: join(homedir(), 'Library/Application Support/CodeBuddyExtension/Data/Public/auth'),
  win32: join(process.env.LOCALAPPDATA || '', 'CodeBuddyExtension/Data/Public/auth'),
  linux: join(homedir(), '.config/CodeBuddyExtension/Data/Public/auth'),
};

function resolveAuthDir() {
  const dir = AUTH_DIRS[platform()];
  if (!dir) throw new Error(`不支持的平台: ${platform()}`);
  return dir;
}

/** base64url / base64 → 解析 envelope 头部元信息，不碰密文本体 */
function envelopeMeta(token) {
  if (!token || typeof token !== 'object') return null;
  if (!token.$wbEncrypted) return { encrypted: false };
  const env = token.envelope;
  if (typeof env !== 'string') return { encrypted: true, envelope: 'missing' };
  try {
    const buf = Buffer.from(env, 'base64');
    // 头部是 JSON，后面才是密文；取第一个完整 JSON 对象
    const text = buf.toString('utf8');
    const end = text.indexOf('}');
    if (end > 0 && text.trimStart().startsWith('{')) {
      const head = JSON.parse(text.slice(0, end + 1));
      return {
        encrypted: true,
        suite: head.suite ?? head.alg ?? '?',
        keyId: head.keyId ?? '?',
        declaredLen: head.len ?? head.length ?? null,
        cipherBytes: buf.length,
      };
    }
    return { encrypted: true, format: 'unknown-binary', cipherBytes: buf.length };
  } catch {
    return { encrypted: true, format: 'unparsable' };
  }
}

function fmtTime(ms) {
  if (!ms || typeof ms !== 'number') return '—';
  const d = new Date(ms);
  const days = Math.round((ms - Date.now()) / 86400000);
  return `${d.toLocaleDateString('zh-CN')} (${days > 0 ? days + '天后' : '已过期 ' + -days + '天'})`;
}

function readInfoFile(path) {
  const raw = readFileSync(path, 'utf8');
  const data = JSON.parse(raw);
  const auth = data.auth || {};
  const acc = data.account || {};
  return {
    file: basename(path),
    mtime: statSync(path).mtime.toISOString().slice(0, 16).replace('T', ' '),
    uid: acc.uid || null,
    nickname: acc.nickname?.$wbEncrypted ? '<加密>' : acc.nickname || null,
    accountType: acc.type || null,
    uniqueUserId: acc.uniqueUserId || null,
    enterprise:
      acc.isCurrentOneIdEnterprise === true ||
      (typeof acc.enterpriseId === 'string' && acc.enterpriseId.length > 0),
    personal: acc.isCurrentOneIdPersonal === true,
    sso: acc.sso?.domain || null,
    domain: auth.domain || null,
    accessToken: envelopeMeta(auth.accessToken),
    refreshToken: envelopeMeta(auth.refreshToken),
    expiresAt: auth.expiresAt || null,
    refreshExpiresAt: auth.refreshExpiresAt || null,
    accountCount: Array.isArray(data.allAccounts) ? data.allAccounts.length : 0,
  };
}

function main() {
  const asJson = process.argv.includes('--json');
  const dir = resolveAuthDir();

  if (!existsSync(dir)) {
    console.error(`凭证目录不存在：${dir}`);
    console.error('请先在 CodeBuddy / WorkBuddy 桌面端登录一次。');
    process.exit(1);
  }

  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.info'))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);

  const records = [];
  for (const file of files) {
    try {
      records.push(readInfoFile(file));
    } catch (e) {
      records.push({ file: basename(file), error: e.message });
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ dir, records }, null, 2));
    return;
  }

  console.log(`\n凭证目录：${dir}`);
  console.log(`共找到 ${records.length} 个 .info 文件\n`);

  const ok = records.filter((r) => !r.error);
  console.log('账号身份（明文部分）');
  console.log('─'.repeat(96));
  console.log(
    ['文件'.padEnd(30), 'uid'.padEnd(14), '类型'.padEnd(11), '企业', '过期'].join(' '),
  );
  for (const r of ok) {
    console.log(
      [
        r.file.slice(0, 29).padEnd(30),
        (r.uid || '—').slice(0, 8).padEnd(14),
        (r.accountType || '—').padEnd(11),
        (r.enterprise ? '是' : '否').padEnd(4),
        fmtTime(r.expiresAt),
      ].join(' '),
    );
  }

  const latest = ok[0];
  if (latest) {
    console.log('\n最新一条明细');
    console.log('─'.repeat(96));
    console.log(`  uniqueUserId : ${latest.uniqueUserId ?? '—'}`);
    console.log(`  企业 / 个人  : ${latest.enterprise ? '企业' : '个人'}${latest.personal ? '（isCurrentOneIdPersonal）' : ''}`);
    console.log(`  SSO 域       : ${latest.sso ?? '—'}`);
    console.log(`  API 域       : ${latest.domain ?? '—'}`);
    console.log(`  账号数       : allAccounts=${latest.accountCount}`);
    console.log(`  accessToken  : ${describeToken(latest.accessToken)}`);
    console.log(`  refreshToken : ${describeToken(latest.refreshToken)}`);
    console.log(`  access 过期  : ${fmtTime(latest.expiresAt)}`);
    console.log(`  refresh 过期 : ${fmtTime(latest.refreshExpiresAt)}`);
  }

  const distinct = new Map();
  for (const r of ok) if (r.uid) distinct.set(r.uid, r);
  console.log(`\n去重后账号数：${distinct.size}`);
  for (const [uid, r] of distinct) {
    const kind = r.enterprise ? '企业' : r.accountType === 'personal' ? '个人' : r.accountType;
    console.log(`  · ${uid.slice(0, 8)}…  ${kind}  ${r.uniqueUserId ?? ''}`);
  }
  console.log('');
}

function describeToken(meta) {
  if (!meta) return '缺失';
  if (!meta.encrypted) return '明文';
  const parts = [`加密${meta.suite ? ' suite=' + meta.suite : ''}`];
  if (meta.keyId) parts.push(`keyId=${meta.keyId}`);
  if (meta.cipherBytes) parts.push(`${meta.cipherBytes}B`);
  return parts.join(' ');
}

main();
