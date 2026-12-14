#!/usr/bin/env node
/**
 * probe-billing.mjs — 通过 WorkBuddy 本机 IPC 读取账户额度
 *
 * 原理：WorkBuddy 桌面端在本机开了一个受 ticket 保护的 unix socket 代理
 * （~/.workbuddy/wbipc/endpoint.json），相对路径的 billing 请求由守护进程
 * 自行附加登录凭证。因此**不需要解密 token**，也不需要知道密码。
 *
 * 协议：换行分隔的 JSON 帧
 *   1. session_hello  → session_challenge（验证 server_proof）
 *   2. session_prove  → session_hello_ack（pipes 含 wb.request）
 *   3. broker/GetPipe {pipe:"wb.request"} → {channel, methods}
 *   4. {channel}/http.fetch {method,path,headers,body_b64} → {status,body_b64}
 *
 * 用法：node scripts/probe-billing.mjs [--raw]
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';

const HOME = process.env.WORKBUDDY_HOME || join(homedir(), '.workbuddy');
const DISCOVERY = join(HOME, 'wbipc', 'endpoint.json');
const MAX_FRAME = 1024 * 1024;
const TIMEOUT = 15000;

function loadDiscovery() {
  const raw = JSON.parse(readFileSync(DISCOVERY, 'utf8'));
  if (typeof raw.ticket !== 'string' || !/^[\w-]{43}$/.test(raw.ticket)) {
    throw new Error('endpoint.json 中的 ticket 形态不符');
  }
  if (typeof raw.endpoint !== 'string' || !raw.endpoint.startsWith('/')) {
    throw new Error('endpoint.json 中的 socket 路径不符');
  }
  return raw;
}

/** HMAC-SHA256(ticket) over 长度前缀字段串，base64url */
function proof(ticket, role, endpoint, clientNonce, serverNonce) {
  const parts = [];
  for (const field of [role, '1', endpoint, clientNonce, serverNonce]) {
    const bytes = Buffer.from(field, 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(bytes.length);
    parts.push(len, bytes);
  }
  return crypto.createHmac('sha256', ticket).update(Buffer.concat(parts)).digest('base64url');
}

async function main() {
  const raw = process.argv.includes('--raw');
  const argOf = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
  };
  const apiPath = argOf('path', '/billing/meter/get-user-resource-summary');
  const httpMethod = argOf('method', 'POST').toUpperCase();
  const bodyJson = argOf('body', '{}');
  const { endpoint, ticket } = loadDiscovery();
  console.log(`socket : ${endpoint.slice(0, 12)}…`);
  console.log(`ticket : ${ticket.length} 字符\n`);

  const clientNonce = crypto.randomBytes(16).toString('base64url');
  const pending = new Map();
  let phase = 'challenge';
  let channel = null;
  let nextId = 1;
  let buffer = Buffer.alloc(0);

  const socket = net.createConnection(endpoint);
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('超时')), TIMEOUT);
    const finish = (fn, v) => { clearTimeout(timer); socket.destroy(); fn(v); };
    const send = (p) => socket.write(JSON.stringify(p) + '\n');
    const rpc = (method, params, mode) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        send({ jsonrpc: '2.0', id, method, params, ...(mode ? { mode } : {}) });
      });

    socket.on('connect', () => {
      send({
        type: 'session_hello',
        protocol_min: 1,
        protocol_max: 1,
        client_nonce: clientNonce,
        ticket_id: crypto.createHash('sha256').update(ticket, 'utf8').digest('hex').slice(0, 16),
        client: { kind: 'credits-tracker', id: 'probe', version: '0.1.0' },
      });
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_FRAME) return finish(reject, new Error('帧过大'));
      let i;
      while ((i = buffer.indexOf(10)) >= 0) {
        const line = buffer.subarray(0, i);
        buffer = buffer.subarray(i + 1);
        if (!line.length) continue;
        let packet;
        try { packet = JSON.parse(line.toString('utf8')); } catch { return finish(reject, new Error('帧解析失败')); }
        try { onPacket(packet); } catch (e) { return finish(reject, e); }
      }
    });

    socket.on('error', (e) => finish(reject, new Error('连接失败: ' + e.code)));
    socket.on('close', () => finish(reject, new Error('连接被关闭')));

    function onPacket(p) {
      if (phase === 'challenge') {
        if (p.type !== 'session_challenge' || p.protocol !== 1) throw new Error('未收到 challenge，守护进程可能未运行');
        const expect = Buffer.from(proof(ticket, 'wbipc-s', endpoint, clientNonce, p.server_nonce));
        const actual = Buffer.from(p.server_proof || '');
        if (expect.length !== actual.length || !crypto.timingSafeEqual(expect, actual)) {
          throw new Error('server proof 校验失败（ticket 不匹配）');
        }
        phase = 'ack';
        send({ type: 'session_prove', client_proof: proof(ticket, 'wbipc-c', endpoint, clientNonce, p.server_nonce) });
        return;
      }
      if (phase === 'ack') {
        if (p.type !== 'session_hello_ack' || !Array.isArray(p.pipes) || !p.pipes.includes('wb.request')) {
          throw new Error('握手未通过或缺少 wb.request 通道');
        }
        if (process.argv.includes('--verbose')) {
          console.log('ack.pipes:', JSON.stringify(p.pipes));
          if (p.capabilities) console.log('ack.capabilities:', JSON.stringify(p.capabilities).slice(0, 500));
        }
        phase = 'ready';
        const pipeArg = argOf('pipe', '');
        if (pipeArg) {
          const rpcMethod = argOf('rpc', '');
          const rpcParams = JSON.parse(argOf('params', '{}'));
          rpc('broker/GetPipe', { pipe: pipeArg })
            .then((r) => rpc(`${r.channel}/${rpcMethod}`, rpcParams, 'call'))
            .then(
              (res) => {
                console.log(JSON.stringify(res, null, 2).slice(0, 2500));
                finish(resolve, { summary: null, packages: null });
              },
              (e) => finish(reject, e),
            );
          return;
        }
        if (process.argv.includes('--inspect')) {          Promise.all(
            p.pipes.map((pipe) =>
              rpc('broker/GetPipe', { pipe })
                .then((r) => ({ pipe, channel: r?.channel, methods: r?.methods }))
                .catch((e) => ({ pipe, error: String(e) })),
            ),
          ).then((rows) => {
            for (const row of rows) console.log(JSON.stringify(row));
            finish(resolve, { summary: null, packages: null });
          });
          return;
        }
        rpc('broker/GetPipe', { pipe: 'wb.request' }).then((r) => {
          if (!r?.channel || !Array.isArray(r.methods) || !r.methods.includes('http.fetch')) {
            return finish(reject, new Error('billing 代理不可用'));
          }
          channel = r.channel;
          console.log(`通道   : ${channel}  方法: ${r.methods.join(',')}\n`);
          const post = (p, body, m = 'POST') => rpc(`${channel}/http.fetch`, {
            method: m,
            path: p,
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            ...(m === 'GET'
              ? {}
              : { body_b64: Buffer.from(JSON.stringify(body ?? {})).toString('base64') }),
          }, 'call');
          const decode = (res) => {
            if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
            return JSON.parse(Buffer.from(res.body_b64, 'base64').toString('utf8'));
          };
          if (apiPath !== '/billing/meter/get-user-resource-summary') {
            return post(apiPath, JSON.parse(bodyJson), httpMethod)
              .then((res) => {
                const payload = decode(res);
                console.log(JSON.stringify(payload, null, 2).slice(0, 4000));
                return finish(resolve, { summary: null, packages: null });
              }, (e) => finish(reject, e));
          }
          return post('/billing/meter/get-user-resource-summary', {})
            .then((res) => {
              const summary = decode(res);
              const codes = (summary?.data?.Packages || []).map((p) => p.PackageCode).filter(Boolean);
              if (!codes.length) return { summary, packages: null };
              return Promise.all(['free', 'paid'].map((kind) =>
                post(`/billing/meter/get-user-resource-${kind}-packages`, {
                  PageNumber: 1, PageSize: 100, PackageCodes: codes, Status: [0, 3],
                  ...(kind === 'paid' ? { NeedRenewInfo: true } : {}),
                }).then((r) => [kind, decode(r)]).catch(() => [kind, null]),
              )).then((pairs) => ({ summary, packages: Object.fromEntries(pairs) }));
            })
            .then((v) => finish(resolve, v), (e) => finish(reject, e));
        }).then(undefined, (e) => finish(reject, e));
        return;
      }
      if (phase === 'ready' && p.jsonrpc === '2.0' && pending.has(p.id)) {
        const h = pending.get(p.id);
        pending.delete(p.id);
        p.error ? h.rej(new Error(JSON.stringify(p.error))) : h.res(p.result);
      }
    }
  });

  const { summary, packages } = result;
  if (!summary) return;
  console.log('=== 额度总览 ===');
  const d = summary.data || {};
  const n = (v) => Number(v || 0);
  console.log(`  总额度   : ${n(d.TotalCredits).toFixed(2)}`);
  console.log(`  套餐     : ${d.SubscriptionPackageName || '—'}（付费用户: ${d.IsPaidUser ? '是' : '否'}）`);
  for (const g of d.CreditGroups || []) {
    console.log(`  · ${String(g.Name).padEnd(8)} 总额 ${n(g.CycleTotalCapacity).toFixed(0).padStart(6)}  剩余 ${n(g.CycleRemainCapacity).toFixed(2).padStart(9)}  已用 ${n(g.CycleUsedCapacity).toFixed(2)}`);
  }
  for (const p of d.Packages || []) {
    console.log(`  · 包 ${String(p.PackageCode).slice(-10)} 总额 ${n(p.CycleTotalCapacity)}  剩余 ${n(p.CycleRemainCapacity).toFixed(2)}`);
  }

  console.log('\n=== 周期信息 ===');
  let found = false;
  for (const [kind, payload] of Object.entries(packages || {})) {
    const rows = payload?.data?.Accounts || payload?.data?.Packages || [];
    for (const r of rows) {
      const end = r.CycleEndTime || r.ExpiringAt || r.ExpireTime;
      if (!end) continue;
      found = true;
      console.log(`  [${kind}] ${r.PackageCode}  周期结束 ${typeof end === 'number' ? new Date(end).toISOString().slice(0, 10) : end}`);
    }
  }
  if (!found) console.log('  （本次未返回周期结束时间）');

  if (raw) {
    console.log('\n=== 原始 JSON ===');
    console.log(JSON.stringify(result, null, 2));
    return;
  }
}

function walk(o, prefix) {
  if (Array.isArray(o)) {
    console.log(`${prefix} [${o.length}]`);
    if (o.length) walk(o[0], prefix + '[0]');
    return;
  }
  if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object') walk(v, key);
      else console.log(`${key} = ${typeof v === 'string' && v.length > 60 ? v.slice(0, 60) + '…' : v}`);
    }
    return;
  }
  console.log(`${prefix} = ${o}`);
}

main().catch((e) => {
  console.error('失败：' + e.message);
  process.exit(1);
});
