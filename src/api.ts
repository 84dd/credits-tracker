import type { UsageRow } from './state';
import { invoke } from '@tauri-apps/api/core';

/** 本机登录态里的账号身份（不含 token） */
export interface LocalAccount {
  uid: string;
  accountType: string;
  uniqueUserId?: string | null;
  enterprise: boolean;
  /** 企业号明文展示名，如「张三」 */
  displayName?: string | null;
  /** 企业名称，如「深圳市示例科技有限公司」 */
  enterpriseName?: string | null;
  enterpriseId?: string | null;
  /** 昵称，个人号可能是脱敏手机号或邮箱 */
  nickname?: string | null;
  uin?: string | null;
  sso?: string | null;
  domain?: string | null;
  expiresAt?: number | null;
  expired: boolean;
  file: string;
  modifiedAt: number;
}

export interface QuotaGroup {
  kind: string;
  name: string;
  total: number;
  remain: number;
  used: number;
}

export interface QuotaSnapshot {
  totalCredits: number;
  planName: string;
  isPaidUser: boolean;
  groups: QuotaGroup[];
  fetchedAt: number;
}

export const inDesktop = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** 读取本机凭证目录中的账号列表 */
export async function listAccounts(): Promise<LocalAccount[]> {
  if (!inDesktop()) throw new Error('账号导入需在桌面端运行');
  return invoke<LocalAccount[]>('list_local_accounts');
}

/** 通过本机 IPC 读取当前登录账号的额度 */
export async function fetchQuota(): Promise<QuotaSnapshot> {
  if (!inDesktop()) throw new Error('额度同步需在桌面端运行');
  const raw = await invoke<{ data?: Record<string, unknown> }>('fetch_quota');
  const data = (raw?.data ?? {}) as Record<string, unknown>;
  const groups = Array.isArray(data.CreditGroups) ? data.CreditGroups : [];

  return {
    totalCredits: Number(data.TotalCredits ?? 0),
    planName: String(data.SubscriptionPackageName ?? ''),
    isPaidUser: Boolean(data.IsPaidUser),
    groups: groups.map((g: Record<string, unknown>) => ({
      kind: String(g.Kind ?? ''),
      name: String(g.Name ?? ''),
      total: Number(g.CycleTotalCapacity ?? 0),
      remain: Number(g.CycleRemainCapacity ?? 0),
      used: Number(g.CycleUsedCapacity ?? 0),
    })),
    fetchedAt: Date.now(),
  };
}

/** 企业额度（直读 meter 接口，剩余 = 限额 − 已消耗） */
export interface EnterpriseQuota {
  total: number;
  used: number;
  remaining: number;
  cycleStart: string;
  cycleEnd: string;
  resetDate: string;
  enterpriseId: string;
  displayName: string;
}

export async function fetchEnterpriseQuota(): Promise<EnterpriseQuota> {
  if (!inDesktop()) throw new Error('需在桌面端运行');
  const raw = await invoke<{
    total: number;
    used: number;
    remaining: number;
    cycle_start: string;
    cycle_end: string;
    reset_date: string;
    enterprise_id: string;
    display_name: string;
  }>('fetch_enterprise_quota');
  return {
    total: raw.total,
    used: raw.used,
    remaining: raw.remaining,
    cycleStart: raw.cycle_start,
    cycleEnd: raw.cycle_end,
    resetDate: raw.reset_date,
    enterpriseId: raw.enterprise_id,
    displayName: raw.display_name,
  };
}

/** 周期内全部请求明细（自动翻页拉全），用于模型/客户端/用途统计 */
export async function fetchRequestUsage(start: string, end: string): Promise<UsageRow[]> {
  if (!inDesktop()) return [];
  return invoke<UsageRow[]>('fetch_request_usage', { start, end });
}

/** 每日用量（日期 → 当天消耗），用于自动填充日历 */
export async function fetchDailyUsage(
  start: string,
  end: string,
): Promise<Array<{ date: string; credit: number }>> {
  if (!inDesktop()) return [];
  return invoke<Array<{ date: string; credit: number }>>('fetch_daily_usage', { start, end });
}

/** 后台推送的企业额度更新（Rust 每 30 分钟拉一次） */
export async function onQuotaUpdated(
  handler: (quota: EnterpriseQuota) => void,
): Promise<() => void> {
  if (!inDesktop()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<Record<string, unknown>>('quota://updated', (event) => {
    const d = event.payload;
    handler({
      total: Number(d.total),
      used: Number(d.used),
      remaining: Number(d.remaining),
      cycleStart: String(d.cycle_start ?? ''),
      cycleEnd: String(d.cycle_end ?? ''),
      resetDate: String(d.reset_date ?? ''),
      enterpriseId: String(d.enterprise_id ?? ''),
      displayName: String(d.display_name ?? ''),
    });
  });
}

/** 当前登录账号资料（uid 用于核对额度归属，nickname/uin 用于展示） */
export interface AccountProfile {
  uid: string;
  nickname?: string;
  uin?: string;
  type?: string;
  enterprise: boolean;
  lastLogin: boolean;
}

export async function fetchAccountProfile(): Promise<AccountProfile> {
  if (!inDesktop()) throw new Error('需在桌面端运行');
  const raw = await invoke<{ data?: Record<string, unknown> }>('fetch_account_profile');
  const d = (raw?.data ?? {}) as Record<string, unknown>;
  return {
    uid: String(d.uid ?? ''),
    nickname: typeof d.nickname === 'string' ? d.nickname : undefined,
    uin: typeof d.uin === 'string' ? d.uin : undefined,
    type: typeof d.type === 'string' ? d.type : undefined,
    enterprise: Boolean(d.enterpriseId),
    lastLogin: Boolean(d.lastLogin),
  };
}

/** 账号展示名：真名 > 昵称 > uin > uid 前 8 位 */
export function accountName(account: LocalAccount): string {
  return (
    account.displayName ||
    account.nickname ||
    (account.uin ? `账号 ${account.uin}` : '') ||
    shortUid(account.uid)
  );
}

/** 账号副标题：企业名 > 套餐类型 */
export function accountSub(account: LocalAccount): string {
  if (account.enterpriseName) return account.enterpriseName;
  if (account.enterprise) return '企业账号';
  if (account.accountType === 'ultimate') return 'Ultimate';
  if (account.accountType === 'personal') return '个人账号';
  return account.accountType || '未知';
}

export function shortUid(uid: string): string {
  return uid.length > 8 ? `${uid.slice(0, 8)}…` : uid;
}

/* ── 本地状态持久化 ─────────────────────────── */

export async function loadState<T>(): Promise<T | null> {
  if (!inDesktop()) return null;
  return invoke<T | null>('load_state');
}

export async function saveState(state: unknown): Promise<void> {
  if (!inDesktop()) return;
  await invoke('save_state', { state });
}

export async function exportCsv(filename: string, content: string): Promise<string> {
  if (!inDesktop()) throw new Error('导出需在桌面端运行');
  return invoke<string>('export_csv', { filename, content });
}

export async function notifyTest(): Promise<void> {
  if (!inDesktop()) throw new Error('提醒需在桌面端运行');
  await invoke('notify_test');
}

export async function dataLocation(): Promise<string> {
  if (!inDesktop()) return '—';
  return invoke<string>('data_location');
}

/** 读系统剪贴板文本（只读，不上传） */
export async function readClipboard(): Promise<string> {
  if (!inDesktop()) return '';
  try {
    return await invoke<string>('read_clipboard');
  } catch {
    return '';
  }
}

/** 托盘菜单的“立即同步额度” */
export async function onTraySync(handler: () => void): Promise<() => void> {
  if (!inDesktop()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen('tray://sync', () => handler());
  return unlisten;
}

/** 剪贴板变化（由 Rust 后台线程推送，不受窗口后台节流影响） */
export async function onClipboardText(handler: (text: string) => void): Promise<() => void> {
  if (!inDesktop()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>('clipboard://text', (event) => handler(event.payload));
}
