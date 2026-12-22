import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LogicalSize } from '@tauri-apps/api/dpi';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { buildDailyLines, calcAsOf } from './core/engine';
import { addDays, weekdayCn, weekdayOf } from './core/date';
import CalendarBoard from './components/CalendarBoard';
import ActivityHeatmap from './components/ActivityHeatmap';
import UsageStats from './components/UsageStats';
import ModelCharts from './components/ModelCharts';
import { ModelIcon } from './components/ModelIcon';
import type { CycleConfig } from './core/types';
import {
  accountName,
  dataLocation,
  exportCsv,
  fetchAccountProfile,
  fetchDailyUsage,
  fetchEnterpriseQuota,
  fetchRequestUsage,
  fetchQuota,
  inDesktop,
  listAccounts,
  loadState,
  notifyTest,
  onTraySync,
  onQuotaUpdated,
  pushTrayStats,
  saveState,
  shortUid,
  type EnterpriseQuota,
  type LocalAccount,
} from './api';
import {
  applyKnownCycleTotals,
  archiveCycle,
  backfillCycles,
  defaultAccount,
  emptyState,
  groupUsage,
  latestAnchor,
  latestAnchorIn,
  maskName,
  newAnchor,
  rollCycle,
  toCsv,
  updateArchivedTotal,
  upsertAnchor,
  type AccountState,
  type Anchor,
  type AppState,
  type CycleSnapshot,
  type UsageGroup,
  type UsageRow,
} from './state';

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const prevDayISO = (iso: string) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const fmt = (n: number, digits = 2) =>
  n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** 用接口数据重建整个周期的快照：剩余 = 总额 − 累计消耗，日历因此可以全自动 */
function applyUsageToState(
  prev: AppState,
  uid: string,
  quota: EnterpriseQuota,
  daily: Array<{ date: string; credit: number }>,
): AppState {
  const base = prev.accounts[uid] ?? { ...defaultAccount(uid), tracked: true };
  const today = todayISO();
  const anchors: Anchor[] = [];

  if (daily.length > 0 && quota.cycleStart) {
    const byDate = new Map(daily.map((d) => [d.date, d.credit]));
    const last = quota.resetDate && quota.resetDate < today ? quota.resetDate : today;
    const cursor = new Date(`${quota.cycleStart}T00:00:00Z`);
    const end = new Date(`${last}T00:00:00Z`);
    let cum = 0;
    while (cursor <= end) {
      const iso = cursor.toISOString().slice(0, 10);
      cum += byDate.get(iso) ?? 0;
      anchors.push({
        id: `auto-${iso}`,
        date: iso,
        remaining: Math.round((quota.total - cum) * 100) / 100,
        recordedAt: Date.now(),
        source: 'auto',
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  } else {
    // 拿不到每日明细时，至少把当前这一刻记下来
    anchors.push(newAnchor(today, quota.remaining, 'auto'));
  }

  const nextStart = quota.cycleStart || base.config.periodStart;
  const nextEnd = quota.resetDate || base.config.periodEnd;
  // 周期发生滚动：先把旧周期的快照归档，再写入新周期的数据
  let cycles = base.cycles;
  if (nextStart !== base.config.periodStart && base.anchors.length > 0) {
    cycles = archiveCycle(cycles, base.config, base.anchors);
  }
  cycles = backfillCycles({ ...base.config, periodStart: nextStart, periodEnd: nextEnd }, base.history, cycles);
  cycles = applyKnownCycleTotals(cycles, base.history);

  return {
    ...prev,
    activeUid: uid,
    accounts: {
      ...prev.accounts,
      [uid]: {
        ...base,
        label: base.label || quota.displayName,
        anchors,
        cycles,
        config: {
          ...base.config,
          totalCredits: quota.total,
          periodStart: nextStart,
          periodEnd: nextEnd,
        },
      },
    },
  };
}

/** 迷你月历弹层：顶栏与设置共用的日期选择器 */
function MiniDatePop(props: {
  value: string;
  min: string;
  max: string;
  onChange: (v: string) => void;
  ariaLabel: string;
  /** 靠右列时弹层改为向左展开，避免溢出容器 */
  alignRight?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(props.value.slice(0, 7));
  const openPop = () => {
    setViewMonth(props.value.slice(0, 7));
    setOpen((v) => !v);
  };
  const daysInMonth = new Date(
    Date.UTC(Number(viewMonth.slice(0, 4)), Number(viewMonth.slice(5, 7)), 0),
  ).getUTCDate();

  return (
    <div className="date-picker">
      <button
        className="date-value"
        onClick={(e) => {
          e.preventDefault();
          openPop();
        }}
        aria-label={props.ariaLabel}
      >
        {props.value}
      </button>
      {open && (
        <>
          <div
            className="date-pop-backdrop"
            onClick={(e) => {
              // 阻断冒泡到 <label>：label 的默认行为会再次"点击"日期按钮，导致关了又开
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }}
          />
          <div className={`date-pop${props.alignRight ? ' right' : ''}`}>
            <div className="date-pop-head">
              <button
                className="date-step"
                onClick={() => setViewMonth(shiftMonth(viewMonth, -1))}
                aria-label="上个月"
              >
                ‹
              </button>
              <span className="date-pop-title">
                {Number(viewMonth.slice(0, 4))} 年 {Number(viewMonth.slice(5, 7))} 月
              </span>
              <button
                className="date-step"
                onClick={() => setViewMonth(shiftMonth(viewMonth, 1))}
                aria-label="下个月"
              >
                ›
              </button>
            </div>
            <div className="date-pop-grid">
              {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
                <div key={w} className="dp-w">
                  {w}
                </div>
              ))}
              {Array.from({ length: weekdayOf(`${viewMonth}-01`) - 1 }, (_, i) => (
                <div key={`b${i}`} />
              ))}
              {Array.from({ length: daysInMonth }, (_, i) => {
                const day = i + 1;
                const date = `${viewMonth}-${String(day).padStart(2, '0')}`;
                const disabled = date < props.min || date > props.max;
                return (
                  <button
                    key={date}
                    className={`dp-cell${date === props.value ? ' selected' : ''}`}
                    disabled={disabled}
                    onClick={(e) => {
                      e.preventDefault();
                      props.onChange(date);
                      setOpen(false);
                    }}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** 月份平移：'2026-11' ± n */
function shiftMonth(ym: string, delta: number) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

/** 让窗口高度跟随内容：内容多高就多高，不留白也不出滚动条 */
function useAutoHeight(fitKey: unknown) {
  useEffect(() => {
    if (!inDesktop()) return;
    let cancelled = false;
    const fit = async () => {
      try {
        const win = getCurrentWindow();
        const isWin = navigator.userAgent.includes('Windows');
        for (let pass = 0; pass < 2; pass++) {
          const main = document.querySelector('.main');
          if (!main || cancelled) return;
          const kids = Array.from(main.children) as HTMLElement[];
          if (kids.length === 0) return;
          const pad = parseFloat(getComputedStyle(main).paddingBottom) || 0;
          const contentBottom = Math.max(...kids.map((k) => k.getBoundingClientRect().bottom));
          const innerH = window.innerHeight;
          const outer = await win.outerSize();
          const scale = await win.scaleFactor();
          const pos = await win.outerPosition();
          if (cancelled) return;
          const outerW = outer.width / scale;
          const outerH = outer.height / scale;
          // 标题栏高度（外框 − 内容）：macOS 透明标题栏也占 ~32pt，Windows 同理
          const frameH = Math.max(0, outerH - innerH);
          // 屏幕可用区域下沿：排除顶部菜单栏（availTop）与底部 Dock（availHeight 已扣除）
          const scr = window.screen as Screen & { availTop?: number };
          const availTop = typeof scr?.availTop === 'number' ? scr.availTop : 0;
          const availBottom = availTop + (scr?.availHeight ?? 900);
          const top = pos.y / scale;
          const GAP = 12;
          // 外框底边不得越过可用区域下沿，超出部分交给 .main 内部滚动
          const maxInner = Math.max(480, Math.floor(availBottom - top - GAP - frameH));
          const desired = Math.min(Math.ceil(contentBottom + pad), maxInner);
          // 已到位就不再 resize（Windows 上 WebView2 每次 resize 都会白闪）
          if (Math.abs(desired - innerH) <= 3) return;
          // macOS：setSize 的逻辑高度直接成为内容高度；Windows：setSize 是外框高度，需补标题栏
          const target = isWin ? Math.round(desired + frameH) : desired;
          if (isWin && Math.abs(target - outerH) <= 2) return;
          await win.setSize(new LogicalSize(outerW, target));
          await new Promise((r) => setTimeout(r, 160));
        }
      } catch {
        /* 拿不到窗口 API 时保持原样 */
      }
    };
    // 数据是异步到的，多试几次确保内容已就位
    const timers = [300, 1200, 2600].map((d) => window.setTimeout(() => void fit(), d));
    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [fitKey]);
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [remote, setRemote] = useState<LocalAccount[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  /** 本地通道当前登录者（由通道自己回答，不依赖文件名或修改时间） */
  const [channelUid, setChannelUid] = useState<string | null>(null);
  const [channelName, setChannelName] = useState<string>('');
  /** 企业额度直读是否已打通（打通后就不再提示"登录已过期"这类通道问题） */
  const [enterpriseOk, setEnterpriseOk] = useState(false);
  const [asOf, setAsOf] = useState(todayISO());
  /** 正在查看的历史周期（按 periodStart 匹配）；null = 当前周期 */
  const [viewCycle, setViewCycle] = useState<string | null>(null);
  /** 周期选择菜单是否展开 */
  const [cycleMenuOpen, setCycleMenuOpen] = useState(false);
  /** 时钟 tick：每分钟刷新一次，驱动“应消耗”的当天实时折算 */
  const [nowTick, setNowTick] = useState(() => Date.now());
  /** 最近一次成功同步数据的时间（用于托盘“更新 HH:MM”）；0 = 本次启动尚未同步 */
  const [lastSyncAt, setLastSyncAt] = useState(0);
  /** 上一次推给托盘的统计快照：内容没变就不重复重建菜单 */
  const lastTrayPayloadRef = useRef('');
  const [showSettings, setShowSettings] = useState(false);
  /** 姓名/公司默认打码，点眼睛才显示；每次启动都回到打码状态 */
  const [reveal, setReveal] = useState(false);
  const revealRef = useRef(false);
  useEffect(() => {
    revealRef.current = reveal;
  }, [reveal]);
  const show = (text: string) => (reveal ? text : maskName(text));
  /** 回调里用（拿不到最新 render 的值，只能读 ref） */
  const maskIfHidden = (text: string) => (revealRef.current ? text : maskName(text));
  const [toast, setToast] = useState<string | null>(null);
  /** 热力图选中的日期：选中后用量统计展示该日 */
  const [focusDate, setFocusDate] = useState<string | null>(null);
  /** 模型构成里点选的模型：展开该模型的两个范围统计 + 明细 */
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const usageRef = useRef<HTMLDivElement>(null);
  /** 周期内的请求明细（趋势、明细表、模型构成都从这里派生） */
  const [usageRows, setUsageRows] = useState<UsageRow[] | null>(null);
  // 窗口高度跟着内容走：只在数据首次就绪时校准一次，之后不再干扰用户手动调整
  useAutoHeight(`${state ? 'ready' : 'empty'}-${enterpriseOk ? 'on' : 'off'}-${usageRows?.length ?? 0}`);
  const [dataPath, setDataPath] = useState('');
  const savedRef = useRef<string>('');
  /** 供 useCallback 读取最新 state（避免依赖变化） */
  const stateRef = useRef<AppState | null>(null);
  /** 本次运行是否已做过一次完整同步（首次必须重建锚点） */
  const fullSyncedRef = useRef(false);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  /** 企业额度 + 每日明细一起拉，成功返回 true */
  const syncEnterprise = useCallback(async (list: LocalAccount[]): Promise<boolean> => {
    try {
      const quota = await fetchEnterpriseQuota();
      const uid = list.find((a) => a.enterpriseId === quota.enterpriseId)?.uid;
      if (!uid) return false;
      setLastSyncAt(Date.now());
      const accNow0 = stateRef.current?.accounts[uid];
      const cachedRows0 = accNow0?.requestCache ?? [];
      const coversCycle =
        (accNow0?.requestsBackfilled ?? false) &&
        cachedRows0.length > 0 &&
        cachedRows0[0].requestTime.slice(0, 10) <= quota.cycleStart;
      // 额度与上次一致 → 没有任何新增，全部走本地缓存，不发明细请求
      const unchanged =
        fullSyncedRef.current &&
        coversCycle &&
        accNow0?.lastUsed !== undefined &&
        Math.abs(accNow0.lastUsed - quota.used) < 0.005;

      // 额度没变：没有任何新增，锚点与明细都保持原样，直接返回
      if (unchanged) {
        setChannelUid(uid);
        setChannelName(quota.displayName);
        setEnterpriseOk(true);
        return true;
      }

      // 每日明细是余额的权威来源（请求明细合计会少约 8%，不能用来推余额）
      let daily: Array<{ date: string; credit: number }> = [];
      try {
        daily = await fetchDailyUsage(quota.cycleStart, todayISO());
      } catch {
        /* 明细失败不影响总额 */
      }

      // 历史：首次回填到接口能给的最早日期，之后只增量合并
      let backfill: Array<{ date: string; credit: number }> = [];
      const accNow = stateRef.current?.accounts[uid];
      if (!accNow?.historyBackfilled) {
        try {
          backfill = await fetchDailyUsage('2026-01-01', quota.cycleStart);
        } catch {
          /* 回填失败下次再试 */
        }
      }
      // 请求明细：本地缓存 + 增量合并（跨周期保留，避免重复拉取）
      try {
        const acc = stateRef.current?.accounts[uid];
        const cached = acc?.requestCache ?? [];
        // 增量起点：上次缓存到的最后一天（通常就是今天）
        const lastCachedDay = cached.length
          ? cached[cached.length - 1].requestTime.slice(0, 10)
          : quota.cycleStart;
        const fromDay = lastCachedDay > quota.cycleStart ? lastCachedDay : quota.cycleStart;
        const fresh = unchanged ? [] : await fetchRequestUsage(fromDay, todayISO());

        // 历史回填：接口对长区间返回空，按月分片拉取
        let backfillRows: UsageRow[] = [];
        let backfillDone = acc?.requestsBackfilled ?? false;
        if (!backfillDone) {
          const isoOf = (d: Date) =>
            `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
              d.getDate(),
            ).padStart(2, '0')}`;
          const hardEnd = new Date(`${quota.cycleStart}T00:00:00`);
          hardEnd.setDate(hardEnd.getDate() - 1);
          const cursor = new Date('2026-08-01T00:00:00');
          let ok = true;
          while (cursor <= hardEnd && ok) {
            const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
            const chunkEnd = monthEnd < hardEnd ? monthEnd : hardEnd;
            try {
              backfillRows.push(
                ...(await fetchRequestUsage(isoOf(cursor), isoOf(chunkEnd))),
              );
            } catch {
              ok = false;
            }
            cursor.setMonth(cursor.getMonth() + 1, 1);
          }
          backfillDone = ok;
        }

        const map = new Map<string, UsageRow>();
        const keyOf = (r: UsageRow) =>
          r.requestId || `${r.requestTime}|${r.model}|${r.credit}`;
        const compact = (r: UsageRow): UsageRow => ({
          requestId: r.requestId,
          credit: r.credit,
          model: r.model,
          requestTime: r.requestTime,
          client: '',
          agentPurpose: '',
          appType: '',
        });
        for (const r of [...cached, ...backfillRows, ...fresh]) map.set(keyOf(r), compact(r));
        const merged = [...map.values()].sort((a, b) =>
          a.requestTime.localeCompare(b.requestTime),
        );
        setUsageRows(merged);
        setState((prev) => {
          if (!prev) return prev;
          const target = prev.accounts[uid];
          if (!target) return prev;
          return {
            ...prev,
            accounts: {
              ...prev.accounts,
              [uid]: {
                ...target,
                requestCache: merged,
                requestsBackfilled: target.requestsBackfilled || backfillDone,
                lastUsed: quota.used,
              },
            },
          };
        });
      } catch {
        /* 用量构成失败不影响额度 */
      }
      const merged = [...backfill, ...daily];
      setState((prev) => {
        if (!prev) return prev;
        const next = applyUsageToState(prev, uid, quota, daily);
        const acc = next.accounts[uid];
        if (!acc) return next;
        const history = { ...(acc.history ?? {}) };
        for (const row of merged) {
          if (row.date) history[row.date] = row.credit;
        }
        return {
          ...next,
          accounts: {
            ...next.accounts,
            [uid]: {
              ...acc,
              history,
              historyBackfilled: acc.historyBackfilled || backfill.length > 0,
            },
          },
        };
      });
      fullSyncedRef.current = true;
      setChannelUid(uid);
      setChannelName(quota.displayName);
      setEnterpriseOk(true);
      return true;
    } catch {
      return false;
    }
  }, []);

  /** 直接问本地通道「现在登的是谁」，不根据文件名或修改时间去猜 */
  const probeChannel = useCallback(async () => {
    try {
      const profile = await fetchAccountProfile();
      setChannelUid(profile.uid || null);
      setChannelName(profile.nickname || profile.uin || shortUid(profile.uid));
    } catch {
      setChannelUid(null);
      setChannelName('');
    }
  }, []);

  /* ── 启动：读远端账号 + 本地状态 ───────────── */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const today = todayISO();
      let accounts: LocalAccount[] = [];
      try {
        accounts = await listAccounts();
      } catch (e) {
        setBootError(String(e instanceof Error ? e.message : e));
      }
      if (cancelled) return;
      setRemote(accounts);

      let base = (await loadState<AppState>()) ?? emptyState();
      base = { ...base, accounts: { ...base.accounts } };

      // 只统计企业账号：个人号既不建档，也不出现在界面上
      const enterpriseAccounts = accounts.filter((a) => a.enterprise);

      for (const account of enterpriseAccounts) {
        const existing = base.accounts[account.uid];
        if (!existing) {
          const seeded = defaultAccount(account.uid);
          base.accounts[account.uid] = { ...seeded, tracked: true };
        } else {
          const rolled = rollCycle(existing.config, today);
          let cycles = existing.cycles;
          if (rolled.rolled && existing.anchors.length > 0) {
            cycles = archiveCycle(cycles, existing.config, existing.anchors);
          }
          cycles = backfillCycles(rolled.config, existing.history, cycles);
          cycles = applyKnownCycleTotals(cycles, existing.history);
          base.accounts[account.uid] = {
            ...existing,
            config: rolled.config,
            cycles,
          };
        }
      }

      // 清掉历史遗留的个人号记录（仅限本机能扫到、且没有任何快照的）
      for (const remoteAccount of accounts) {
        if (remoteAccount.enterprise) continue;
        const stale = base.accounts[remoteAccount.uid];
        if (stale && (stale.anchors ?? []).length === 0) {
          delete base.accounts[remoteAccount.uid];
        }
      }

      const activeIsEnterprise =
        base.activeUid !== null && enterpriseAccounts.some((a) => a.uid === base.activeUid);
      if (!activeIsEnterprise) {
        const preferred = enterpriseAccounts.find((a) => !a.expired) ?? enterpriseAccounts[0];
        base.activeUid = preferred?.uid ?? null;
      }

      setState(base);
      const cachedRows = base.accounts[base.activeUid ?? '']?.requestCache;
      if (cachedRows?.length) setUsageRows(cachedRows);
      void dataLocation().then(setDataPath).catch(() => {});
      void probeChannel();

      // 启动时静默拉一次企业额度与每日明细
      void syncEnterprise(accounts);
    })();
    return () => {
      cancelled = true;
    };
  }, [probeChannel]);

  /* ── 变更后落盘（300ms 防抖） ──────────────── */
  useEffect(() => {
    if (!state) return;
    const text = JSON.stringify(state);
    if (text === savedRef.current) return;
    const timer = window.setTimeout(() => {
      savedRef.current = text;
      void saveState(state).catch((e) => notify(`保存失败：${e}`));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [state, notify]);

  const enterpriseUids = useMemo(
    () => new Set(remote.filter((r) => r.enterprise).map((r) => r.uid)),
    [remote],
  );

  /** 仅统计企业账号；本机账号扫描失败时不过滤，避免白屏 */
  const visibleAccounts = useMemo(() => {
    if (!state) return [];
    const all = Object.values(state.accounts);
    return remote.length === 0 ? all : all.filter((a) => enterpriseUids.has(a.uid));
  }, [state, remote, enterpriseUids]);

  const account: AccountState | null =
    visibleAccounts.find((a) => a.uid === state?.activeUid) ?? visibleAccounts[0] ?? null;

  /** 已归档的历史周期（含用逐日历史补出来的） */
  const cycles = account?.cycles ?? [];
  /** 正在查看的历史周期快照；null = 当前周期 */
  const viewSnap =
    viewCycle && account && viewCycle !== account.config.periodStart
      ? cycles.find((c) => c.config.periodStart === viewCycle) ?? null
      : null;
  const viewingPast = !!viewSnap;

  /** 当前查看范围对应的配置与快照（当前周期或历史周期） */
  const effConfig: CycleConfig | null = viewSnap ? viewSnap.config : account?.config ?? null;
  const effAnchors: Anchor[] = viewSnap ? viewSnap.anchors : account?.anchors ?? [];

  /**
   * 按当前查看的周期过滤请求明细：
   * 当前周期直接沿用全量缓存；历史周期只取落在该周期内的行。
   */
  const scopedRows = useMemo<UsageRow[] | null>(() => {
    if (!usageRows) return null;
    if (!viewSnap) return usageRows;
    const { periodStart, periodEnd } = viewSnap.config;
    return usageRows.filter((r) => {
      const d = r.requestTime.slice(0, 10);
      return d >= periodStart && d < periodEnd;
    });
  }, [usageRows, viewSnap]);

  /** 全部范围的模型统计（默认视图，不随选中日期变化） */
  const allUsage = useMemo<UsageGroup[] | null>(
    () => (scopedRows && scopedRows.length ? groupUsage(scopedRows, 'model') : null),
    [scopedRows],
  );
  /** 当前选中日期范围的模型统计（未选日期时为 null） */
  const dayUsage = useMemo<UsageGroup[] | null>(() => {
    if (!focusDate || !scopedRows) return null;
    const rows = scopedRows.filter((r) => r.requestTime.slice(0, 10) === focusDate);
    return rows.length ? groupUsage(rows, 'model') : null;
  }, [scopedRows, focusDate]);
  /** 卡片列表数据：默认展示全部模型；选中日期后切换为该日模型 */
  const usage = focusDate ? dayUsage : allUsage;
  /** 点选模型在两个范围的明细（全部 / 当前选中日） */
  const modelDetail = useMemo(() => {
    if (!selectedModel || !scopedRows) return null;
    const all = scopedRows.filter((r) => r.model === selectedModel);
    const day = focusDate ? all.filter((r) => r.requestTime.slice(0, 10) === focusDate) : null;
    return { all, day };
  }, [selectedModel, focusDate, scopedRows]);

  const patchAccount = useCallback((patch: Partial<AccountState>) => {
    setState((prev) => {
      if (!prev || !prev.activeUid) return prev;
      const current = prev.accounts[prev.activeUid];
      if (!current) return prev;
      return {
        ...prev,
        accounts: { ...prev.accounts, [prev.activeUid]: { ...current, ...patch } },
      };
    });
  }, []);

  const patchConfig = useCallback(
    (patch: Partial<CycleConfig>) => {
      if (!account) return;
      patchAccount({ config: { ...account.config, ...patch } });
    },
    [account, patchAccount],
  );

  /** 当前周期滚动后，确保「历史周期」视图不会停留在已被替换的快照上 */
  useEffect(() => {
    if (viewCycle && viewCycle === account?.config.periodStart) setViewCycle(null);
  }, [viewCycle, account?.config.periodStart]);

  const remaining = useMemo(
    () => (account ? (latestAnchorIn(effAnchors, asOf)?.remaining ?? 0) : 0),
    [account, effAnchors, asOf],
  );

  const stats = useMemo(
    () => (effConfig ? calcAsOf(effConfig, asOf, remaining, new Date(nowTick)) : null),
    [effConfig, asOf, remaining, nowTick],
  );

  const lines = useMemo(() => (effConfig ? buildDailyLines(effConfig) : []), [effConfig]);

  /**
   * 推送给托盘菜单的统计：始终按「今天」的真实数据计算，与窗口同一口径
   * （窗口里翻看历史日期时，托盘仍展示当前状态）。
   * 每次同步、跨天或统计变化都刷新，内容没变就不重复重建菜单。
   */
  useEffect(() => {
    if (!account) return;
    const today = todayISO();
    const anchor = latestAnchor(account, today);
    if (!anchor) return;
    const nowStats = calcAsOf(account.config, today, anchor.remaining, new Date());

    // 今日消耗：优先用每日明细缓存；没有则用「昨日剩余 − 今日剩余」推
    const history = account.history ?? {};
    const dayUsed = history[today];
    let todayUsed = dayUsed ?? 0;
    if (dayUsed === undefined) {
      const prevAnchor = latestAnchor(account, prevDayISO(today));
      if (prevAnchor) todayUsed = Math.max(0, prevAnchor.remaining - anchor.remaining);
    }

    // 保留两位小数：避免分钟级实时折算让托盘菜单每分钟都重建
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const payload = {
      remaining: r2(anchor.remaining),
      total: account.config.totalCredits,
      todayUsed: r2(todayUsed),
      dailyTarget: r2(nowStats.perWorkday + nowStats.catchUpPerDay),
      baseline: r2(nowStats.perWorkday),
      catchUp: r2(nowStats.catchUpPerDay),
      behindDays: r2(nowStats.behindWorkdays),
      behindCredits: r2(nowStats.behindCredits),
      elapsed: nowStats.elapsedWorkdays,
      totalWorkdays: nowStats.totalWorkdays,
      cycleStart: account.config.periodStart,
      resetDate: account.config.periodEnd,
      updatedAt: lastSyncAt
        ? new Date(lastSyncAt).toLocaleTimeString('zh-CN', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
          })
        : '',
    };
    const key = JSON.stringify(payload);
    if (key === lastTrayPayloadRef.current) return;
    lastTrayPayloadRef.current = key;
    void pushTrayStats(payload).catch(() => {});
  }, [account, lastSyncAt]);

  const doSync = useCallback(async () => {
    setSyncState('loading');
    setSyncMsg(null);
    try {
      // 1) 企业额度 + 每日明细（解密客户端会话直读，不受「当前登录是谁」限制）
      if (await syncEnterprise(remote)) {
        setSyncState('ok');
        notify('已同步额度与每日明细');
        return;
      }

      // 2) 本机通道：额度数字永远属于「当前登录者」，先问清楚是谁再记到谁名下
      let probeUid: string | null = null;
      let probeName = '';
      try {
        const profile = await fetchAccountProfile();
        probeUid = profile.uid || null;
        probeName = profile.nickname || profile.uin || shortUid(profile.uid);
        setChannelUid(probeUid);
        setChannelName(probeName);
      } catch {
        const fallback = (await listAccounts()).find((r) => !r.expired) ?? null;
        probeUid = fallback?.uid ?? null;
        probeName = fallback ? accountName(fallback) : '';
      }
      if (!probeUid) throw new Error('无法确认当前登录账号');

      const isEnterprise = remote.some((r) => r.uid === probeUid && r.enterprise);
      if (!isEnterprise && !state?.accounts[probeUid]) {
        throw new Error(
          `当前登录的是「${maskIfHidden(probeName)}」，不是企业账号，本工具只统计企业账号，已跳过。`,
        );
      }

      const snapshot = await fetchQuota();
      const today = todayISO();
      const ownerUid = probeUid;
      setState((prev) => {
        if (!prev) return prev;
        const base = prev.accounts[ownerUid] ?? { ...defaultAccount(ownerUid), tracked: true };
        const next = upsertAnchor(base, newAnchor(today, snapshot.totalCredits, 'auto'));
        return {
          ...prev,
          activeUid: ownerUid,
          accounts: {
            ...prev.accounts,
            [ownerUid]: {
              ...next,
              quota: {
                totalCredits: snapshot.totalCredits,
                planName: snapshot.planName,
                isPaidUser: snapshot.isPaidUser,
                groups: snapshot.groups,
                fetchedAt: snapshot.fetchedAt,
              },
            },
          },
        };
      });
      setSyncState('ok');
      notify(`已同步「${probeName}」：剩余 ${fmt(snapshot.totalCredits)} 分`);
    } catch (e) {
      const message = String(e instanceof Error ? e.message : e);
      setSyncState('error');
      setSyncMsg(message === 'AUTH_EXPIRED' ? '登录已过期，请在客户端重新登录' : message);
    }
  }, [notify, remote, state]);

  /** 重新扫一遍本机登录态：切完账号回到这里点一下即可，不必重启应用 */
  const recheck = useCallback(async () => {
    try {
      const list = await listAccounts();
      setRemote(list);
      const enterprise = list.filter((a) => a.enterprise);
      setState((prev) => {
        if (!prev) return prev;
        const accounts = { ...prev.accounts };
        for (const a of enterprise) {
          if (!accounts[a.uid]) accounts[a.uid] = { ...defaultAccount(a.uid), tracked: true };
        }
        let activeUid = prev.activeUid;
        if (!activeUid || !enterprise.some((a) => a.uid === activeUid)) {
          activeUid = (enterprise.find((a) => !a.expired) ?? enterprise[0])?.uid ?? null;
        }
        return { ...prev, accounts, activeUid };
      });
      notify('已重新检测本机登录态');
      await probeChannel();
    } catch (e) {
      notify(`检测失败：${e}`);
    }
  }, [notify, probeChannel]);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    void onTraySync(() => void doSync()).then((fn) => {
      dispose = fn;
    });
    return () => dispose?.();
  }, [doSync]);

  /* ── 后台额度刷新：Rust 每 30 分钟推一次，静默更新 ── */
  useEffect(() => {
    let disposed = false;
    let dispose: (() => void) | undefined;
    void onQuotaUpdated(() => {
      if (disposed) return;
      void syncEnterprise(remote);
    }).then((fn) => {
      dispose = fn;
    });
    return () => {
      disposed = true;
      dispose?.();
    };
  }, [remote, syncEnterprise]);

  /* ── 跨天跟随：过了零点自动把计算日期切到今天，并静默重拉数据；同时驱动实时折算 ── */
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
      const t = todayISO();
      // 只向前切换：手动选过未来日期时不会被拉回；查看历史周期时保持不动
      if (!viewingPast && t > asOf) {
        setAsOf(t);
        void syncEnterprise(remote);
      }
    }, 60000);
    return () => window.clearInterval(timer);
  }, [asOf, remote, syncEnterprise, viewingPast]);

  if (!state) {
    return (
      <div className="boot">
        正在读取账号与本地数据…
        {bootError && <div className="warn-text">{bootError}</div>}
      </div>
    );
  }

  if (!account || !stats) {
    return (
      <div className="boot">
        未发现企业账号。
        <div className="muted">
          本工具只统计企业账号。请在客户端用公司账号登录后，点「重新检测」。
        </div>
        <button className="btn" style={{ marginTop: 12 }} onClick={() => void recheck()}>
          重新检测
        </button>
      </div>
    );
  }

  const currentAnchor = latestAnchorIn(effAnchors, asOf);
  const hasAnchor = !!currentAnchor;

  /** 可选周期列表：历史归档（含估算）+ 当前周期，按时间倒序（最近的在最上面） */
  const cycleOptions = (() => {
    const list: Array<{
      start: string;
      end: string;
      past: boolean;
      estimated: boolean;
      current: boolean;
    }> = [];
    for (const c of cycles) {
      list.push({
        start: c.config.periodStart,
        end: c.config.periodEnd,
        past: true,
        estimated: !!c.estimatedTotal && !c.totalKnown,
        current: false,
      });
    }
    list.push({
      start: account.config.periodStart,
      end: account.config.periodEnd,
      past: false,
      estimated: false,
      current: true,
    });
    return list.sort((a, b) => b.start.localeCompare(a.start));
  })();
  /** 当前正在查看的周期起点 */
  const activeCycleStart = effConfig?.periodStart ?? account.config.periodStart;

  /** 切换查看的周期：历史周期自动把计算日期落到该周期最后一天 */
  const switchCycle = (start: string | null) => {
    if (!start || start === account.config.periodStart) {
      setViewCycle(null);
      setAsOf(todayISO());
      setFocusDate(null);
      setSelectedModel(null);
      return;
    }
    const snap = cycles.find((c) => c.config.periodStart === start);
    if (!snap) return;
    setViewCycle(start);
    setAsOf(addDays(snap.config.periodEnd, -1));
    setFocusDate(null);
    setSelectedModel(null);
  };

  /** 修正历史周期（估算）的总额度：按逐日历史重算剩余曲线 */
  const patchPastTotal = (total: number) => {
    if (!viewSnap || !Number.isFinite(total)) return;
    patchAccount({
      cycles: updateArchivedTotal(
        account.cycles,
        viewSnap.config.periodStart,
        total,
        account.history,
      ),
    });
  };
  /** 计算日期步进：±1 天，夹在周期范围内（用本地日期，避免 toISOString 跨时区少一天） */
  const stepDate = (days: number) => {
    if (!effConfig) return;
    const next = addDays(asOf, days);
    if (next >= effConfig.periodStart && next <= effConfig.periodEnd) {
      setAsOf(next);
    }
  };

  const progressPct =
    stats && stats.totalWorkdays > 0
      ? Math.round((stats.elapsedWorkdays / stats.totalWorkdays) * 100)
      : 0;
  const effTotal = effConfig?.totalCredits ?? 0;
  const pct = (v: number) => (effTotal > 0 ? Math.round((v / effTotal) * 100) : 0);
  const remainPct =
    currentAnchor && effTotal > 0
      ? Math.max(0, Math.min(100, (currentAnchor.remaining / effTotal) * 100))
      : 0;

  const statusText = !hasAnchor
    ? '等待首次同步'
    : stats.status === 'behind'
      ? `消耗落后 ${fmt(Math.abs(stats.behindWorkdays))} 个工作日`
      : stats.status === 'ahead'
        ? `消耗超前 ${fmt(Math.abs(stats.behindWorkdays))} 个工作日`
        : '消耗与进度一致';

  const remoteInfo = remote.find((a) => a.uid === account.uid);
  /** 通道自报的登录者优先；拿不到时才退回按凭证文件推断 */
  const fallbackLoggedIn = remote.find((r) => !r.expired) ?? null;
  const effectiveUid = channelUid ?? fallbackLoggedIn?.uid ?? null;
  const accountMismatch = !!effectiveUid && effectiveUid !== account.uid;
  const channelLabel = channelName || (fallbackLoggedIn ? accountName(fallbackLoggedIn) : '');
  /** 通道当前登录的是不是企业账号 —— 个人账号的信息一律不上界面 */
  const channelIsEnterprise = !!channelUid && remote.some((r) => r.uid === channelUid && r.enterprise);
  /** 本机存在的企业账号（可能已过期） */
  const enterpriseRemote = remote.find((r) => r.enterprise) ?? null;
  const selectedLabel = remoteInfo
    ? accountName(remoteInfo)
    : account.label || shortUid(account.uid);
  const headerName = selectedLabel;

  const doExport = async () => {
    const rows = lines.map((l) => ({
      日期: l.date,
      星期: weekdayCn(l.date),
      工作日: l.isResetDay ? '重置日' : l.isWorkday ? '是' : '否',
      累计工作日: l.cumulativeWorkdays,
      达标剩余上限: l.targetRemaining.toFixed(2),
      实际剩余: effAnchors.find((a) => a.date === l.date)?.remaining.toFixed(2) ?? '',
    }));
    const csv = toCsv(rows, ['日期', '星期', '工作日', '累计工作日', '达标剩余上限', '实际剩余']);
    try {
      const path = await exportCsv(
        `credits-${account.uid.slice(0, 8)}-${effConfig?.periodStart ?? account.config.periodStart}.csv`,
        `\ufeff${csv}`,
      );
      notify(`已导出到 ${path}`);
    } catch (e) {
      notify(`导出失败：${e}`);
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <span className="app-title">积分追踪</span>
          <div className="cycle-nav" role="group" aria-label="切换周期">
            <button
              className={`cycle-btn${viewingPast ? ' past' : ''}`}
              aria-haspopup="listbox"
              aria-expanded={cycleMenuOpen}
              title="切换周期"
              onClick={() => setCycleMenuOpen((v) => !v)}
            >
              <span className="cycle-btn-text">
                {effConfig?.periodStart} – {effConfig?.periodEnd}
              </span>
              <span className={`cycle-caret${cycleMenuOpen ? ' open' : ''}`}>▾</span>
            </button>
            {cycleMenuOpen && (
              <>
                <div className="cycle-menu-backdrop" onClick={() => setCycleMenuOpen(false)} />
                <div className="cycle-menu" role="listbox" aria-label="选择周期">
                  {cycleOptions.map((c) => {
                    const active = c.start === activeCycleStart;
                    return (
                      <button
                        key={c.start}
                        role="option"
                        aria-selected={active}
                        className={`cycle-item${active ? ' active' : ''}`}
                        onClick={() => {
                          setCycleMenuOpen(false);
                          switchCycle(c.start);
                        }}
                      >
                        <span className="cycle-item-range">
                          {c.start} – {c.end}
                        </span>
                        <span className="cycle-item-tags">
                          {c.current ? (
                            <span className="cycle-tag now">当前</span>
                          ) : c.estimated ? (
                            <span className="cycle-tag est">估算</span>
                          ) : (
                            <span className="cycle-tag past">历史</span>
                          )}
                        </span>
                        {active && <span className="cycle-item-check">✓</span>}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
          {viewingPast && <span className="chip past-tag">历史周期</span>}
          {hasAnchor ? (
            <span
              className="app-quota"
              title={`总额度 ${fmt(effTotal, 0)} 分 · 已用 ${fmt(
                effTotal - currentAnchor.remaining,
              )} 分 · 剩余 ${Math.round(remainPct)}%`}
            >
              <span className="app-quota-text">
                <span>
                  <b>{fmt(currentAnchor.remaining)}</b>
                  <span className="app-quota-total">
                    {' '}
                    / {fmt(effTotal, 0)} 分
                  </span>
                </span>
                <span className="app-quota-pct">{Math.round(remainPct)}%</span>
              </span>
              <span className="progress">
                <i style={{ width: `${remainPct}%` }} />
              </span>
            </span>
          ) : (
            <span className="app-total">
              总额度 {fmt(effTotal, 0)} 分
            </span>
          )}
          <span className="app-account" title={reveal ? '' : '点「显示」查看完整账号'}>
            {show(headerName)}
            <button
              className="reveal-btn"
              onClick={() => setReveal((v) => !v)}
              title={reveal ? '隐藏账号信息' : '显示账号信息'}
              aria-label={reveal ? '隐藏账号信息' : '显示账号信息'}
            >
              {reveal ? '隐藏' : '显示'}
            </button>
          </span>
          {visibleAccounts.length > 1 && (
            <select
              className="acct-select"
              value={account.uid}
              onChange={(e) =>
                setState((prev) => (prev ? { ...prev, activeUid: e.target.value } : prev))
              }
            >
              {visibleAccounts.map((a) => {
                const info = remote.find((r) => r.uid === a.uid);
                return (
                  <option key={a.uid} value={a.uid}>
                    {show(a.label || (info ? accountName(info) : shortUid(a.uid)))}
                    {info?.expired && !enterpriseOk ? '（已过期）' : ''}
                  </option>
                );
              })}
            </select>
          )}
        </div>
        <div className="topbar-right">
          <span className={`chip ${enterpriseOk || channelIsEnterprise ? 'ok' : 'off'}`}>
            {enterpriseOk
              ? '额度自动同步'
              : channelIsEnterprise
                ? '企业账号已登录'
                : '企业账号未登录'}
          </span>
          <div className="date-picker" role="group" aria-label="计算日期">
            <button
              className="date-step"
              onClick={() => stepDate(-1)}
              disabled={!effConfig || asOf <= effConfig.periodStart}
              aria-label="前一天"
            >
              ‹
            </button>
            <MiniDatePop
              value={asOf}
              min={effConfig?.periodStart ?? asOf}
              max={effConfig?.periodEnd ?? asOf}
              onChange={setAsOf}
              ariaLabel="选择计算日期"
            />
            <button
              className="date-step"
              onClick={() => stepDate(1)}
              disabled={!effConfig || asOf >= effConfig.periodEnd}
              aria-label="后一天"
            >
              ›
            </button>
          </div>
            <button
              className="btn primary"
              onClick={() => void doSync()}
              disabled={syncState === 'loading'}
              title="读取当前登录账号的剩余额度，并记到该账号名下"
            >
              {syncState === 'loading' ? '同步中' : '同步额度'}
            </button>
          <button className="btn" onClick={() => setShowSettings((v) => !v)}>
            {showSettings ? '收起设置' : '设置'}
          </button>
        </div>
      </header>

      <main className="main">
        {accountMismatch && !enterpriseOk && (
          <div className="banner info">
            {channelIsEnterprise
              ? `当前登录的是「${show(channelLabel)}」，同步会把额度记到它名下，不会写到「${show(selectedLabel)}」上。`
              : enterpriseRemote?.expired
                ? `企业账号「${show(accountName(enterpriseRemote))}」的登录已过期${
                    enterpriseRemote.expiresAt
                      ? `（${new Date(enterpriseRemote.expiresAt).toLocaleDateString('zh-CN')}）`
                      : ''
                  }，需要在客户端重新登录一次，额度才能自动读取。`
                : '本机当前没有登录企业账号 —— 请在客户端用公司账号登录一次。'}
            <button className="link" style={{ marginLeft: 6 }} onClick={() => void recheck()}>
              重新检测
            </button>
          </div>
        )}

        {syncState === 'error' && syncMsg && (
          <div className="banner warn">
            自动同步不可用：{syncMsg}　—— 复制面板上的数字，工具会自动捕获。
          </div>
        )}

        {viewingPast && viewSnap && (
          <div className="banner info past-banner">
            <span>
              正在查看历史周期 <b>{viewSnap.config.periodStart} ~ {viewSnap.config.periodEnd}</b>
              {viewSnap.estimatedTotal
                ? viewSnap.totalKnown
                  ? '（由每日消耗记录重建；总额度按当时套餐口径）'
                  : '（由每日消耗记录重建；该周期总额度没有存档，暂按当前周期额度估算）'
                : '（已归档快照）'}
            </span>
            {viewSnap.estimatedTotal && (
              <label className="past-total">
                总额度
                <input
                  type="number"
                  value={viewSnap.config.totalCredits}
                  onChange={(e) => patchPastTotal(Number(e.target.value))}
                />
                分
              </label>
            )}
            {viewSnap.estimatedTotal && !viewSnap.totalKnown && (
              <span className="past-hint">按当前周期额度估算，可改</span>
            )}
            {viewSnap.estimatedTotal &&
              (() => {
                const last = viewSnap.anchors[viewSnap.anchors.length - 1];
                if (!last || last.remaining >= 0) return null;
                return (
                  <span className="past-hint warn-text">
                    {viewSnap.totalKnown
                      ? `该周期累计已超总额度 ${fmt(-last.remaining)} 分`
                      : `该周期累计已超估算额度 ${fmt(-last.remaining)} 分，请调整总额度`}
                  </span>
                );
              })()}
            <button className="link" onClick={() => switchCycle(null)}>
              回到当前周期
            </button>
          </div>
        )}

        <section className={`status ${hasAnchor ? stats.status : 'pending'}`}>
          <div className="status-head">
            <div>
              <div className="status-main">{statusText}</div>
              {!hasAnchor && (
                <div className="status-sub">
                  今日达标线 {fmt(stats.targetRemaining)} 分 · 已过 {stats.elapsedWorkdays}/
                  {stats.totalWorkdays} 个工作日 · 等待首次同步
                </div>
              )}
            </div>
            {hasAnchor && (
              <span className="pill">
                {stats.status === 'behind' ? '偏慢' : stats.status === 'ahead' ? '偏快' : '正常'}
              </span>
            )}
          </div>
          {hasAnchor && stats.status === 'behind' && stats.catchUpPerDay > 0 && (
            <div className="status-advice">
              余下 {stats.remainingWorkdays} 个工作日，每天需消耗{' '}
              <b>{fmt(stats.perWorkday + stats.catchUpPerDay)} 分</b> 才能追平
              <span className="status-note">
                （基准 {fmt(stats.perWorkday)} + 追平 {fmt(stats.catchUpPerDay)}）
              </span>
            </div>
          )}
        </section>

        <section className="metrics">
          <div className="metric">
            <div className="metric-label">周期进度</div>
            <div className="metric-value">
              {stats.elapsedWorkdays}
              <span className="unit muted"> / {stats.totalWorkdays} 天</span>
            </div>
            <div className="progress">
              <i style={{ width: `${progressPct}%` }} />
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">应消耗</div>
            <div className="metric-value">
              {fmt(stats.shouldConsumed)}
              <span className="unit">分</span>
              <span className="metric-inline">，占总额度的 {pct(stats.shouldConsumed)}%</span>
            </div>
            <div className="metric-sub">
              {stats.dayFraction < 1
                ? `${fmt(stats.perWorkday)} × ${stats.completedWorkdays} 天 + 今日已过 ${Math.round(stats.dayFraction * 100)}%`
                : `${fmt(stats.perWorkday)} × ${stats.elapsedWorkdays} 天`}
            </div>
          </div>
          <div className="metric">
            <div className="metric-label">实际消耗</div>
            <div className="metric-value">
              {hasAnchor ? fmt(stats.actualConsumed) : '—'}
              <span className="unit">分</span>
              {hasAnchor && (
                <span className="metric-inline">，占总额度的 {pct(stats.actualConsumed)}%</span>
              )}
            </div>
            {hasAnchor && (
              <div className="metric-sub">
                {fmt(stats.elapsedWorkdays > 0 ? stats.actualConsumed / stats.elapsedWorkdays : 0)} ×{' '}
                {stats.elapsedWorkdays} 天
              </div>
            )}
          </div>
          <div className={`metric ${hasAnchor && stats.behindCredits > 0 ? 'alert' : ''}`}>
            <div className="metric-label">{stats.behindCredits >= 0 ? '落后' : '超前'}</div>
            <div className="metric-value">
              {hasAnchor ? fmt(Math.abs(stats.behindCredits)) : '—'}
              <span className="unit">分</span>
              {hasAnchor && (
                <span className="metric-inline">
                  ，占总额度的 {pct(Math.abs(stats.behindCredits))}%
                </span>
              )}
            </div>
            <div className="metric-sub">
              {hasAnchor ? `≈ ${Math.abs(stats.behindWorkdays).toFixed(2)} 个工作日` : '—'}
            </div>
          </div>
        </section>

        {!viewingPast && account.quota && account.quota.groups.length > 0 && (
          <section className="card">
            <div className="card-head">
              <span className="card-title">额度构成</span>
              <span className="card-note">
                {new Date(account.quota.fetchedAt).toLocaleString('zh-CN', { hour12: false })} 同步
              </span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>分组</th>
                  <th className="num">总额</th>
                  <th className="num">剩余</th>
                  <th className="num">已用</th>
                </tr>
              </thead>
              <tbody>
                {account.quota.groups.map((g) => (
                  <tr key={g.kind}>
                    <td>{g.name || g.kind}</td>
                    <td className="num">{fmt(g.total, 0)}</td>
                    <td className="num">{fmt(g.remain)}</td>
                    <td className="num">{fmt(g.used)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <CalendarBoard
          lines={lines}
          anchors={effAnchors}
          total={effTotal}
          dailyTarget={stats.perWorkday + stats.catchUpPerDay}
          onSelectDate={setFocusDate}
          selectedDate={focusDate}
          asOf={stats.effectiveDate}
          today={todayISO()}
          past={viewingPast}
          ended={viewingPast}
          onExport={() => void doExport()}
        />

        <div ref={usageRef}>
          {scopedRows && scopedRows.length > 0 && (
            <UsageStats
              rows={scopedRows}
              focusDate={focusDate}
              onFocusChange={setFocusDate}
              cycleStart={effConfig?.periodStart ?? account.config.periodStart}
              cycleEnd={effConfig?.periodEnd ?? account.config.periodEnd}
              anchorDate={viewingPast && effConfig ? addDays(effConfig.periodEnd, -1) : undefined}
            />
          )}
        </div>

        {account.history && Object.keys(account.history).length > 0 && (
          <ActivityHeatmap
            history={account.history}
            selected={focusDate}
            onSelect={(d) => {
              setFocusDate(d);
              requestAnimationFrame(() =>
                usageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
              );
            }}
          />
        )}

        {scopedRows && scopedRows.length > 0 && (
          <ModelCharts
            rows={scopedRows}
            focusDate={focusDate}
            onFocusChange={setFocusDate}
            cycleStart={effConfig?.periodStart ?? account.config.periodStart}
            cycleEnd={effConfig?.periodEnd ?? account.config.periodEnd}
            anchorDate={viewingPast && effConfig ? addDays(effConfig.periodEnd, -1) : undefined}
          />
        )}

        {usage && usage.length > 0 && (
          <section className="card">
            <div className="card-head">
              <div className="card-title-group">
                <span className="card-title">模型构成</span>
                <span className="card-note">{focusDate ? `${focusDate}（已选日期）` : '全部'}</span>
                {focusDate && (
                  <button
                    className="chip"
                    title="取消日期选择，回到全部模型"
                    onClick={() => {
                      setFocusDate(null);
                      setSelectedModel(null);
                    }}
                  >
                    显示全部 ✕
                  </button>
                )}
              </div>
              <span className="card-note">
                {usage.length} 个模型 · {usage.reduce((n, g) => n + g.count, 0)} 次 ·{' '}
                {fmt(usage.reduce((n, g) => n + g.credit, 0))} 分
              </span>
            </div>
            <div className="model-list">
              {usage.map((g) => {
                const total = usage.reduce((n, x) => n + x.credit, 0) || 1;
                const share = (g.credit / total) * 100;
                const avg = g.credit / g.count;
                const recent = g.last.slice(5, 16);
                const isOpen = selectedModel === g.name;
                const allGroup = allUsage?.find((x) => x.name === g.name) ?? null;
                const dayGroup = focusDate ? dayUsage?.find((x) => x.name === g.name) ?? null : null;
                const select = () => setSelectedModel(isOpen ? null : g.name);
                const dailyRows = (() => {
                  if (!isOpen || !modelDetail) return [];
                  const map = new Map<string, { count: number; credit: number }>();
                  for (const r of modelDetail.all) {
                    const d = r.requestTime.slice(0, 10);
                    const e = map.get(d) ?? { count: 0, credit: 0 };
                    e.count += 1;
                    e.credit += r.credit;
                    map.set(d, e);
                  }
                  return [...map.entries()]
                    .map(([date, v]) => ({ date, ...v }))
                    .sort((a, b) => b.date.localeCompare(a.date));
                })();
                return (
                  <div
                    className={`model-row${isOpen ? ' selected' : ''}`}
                    key={g.name}
                    onClick={select}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        select();
                      }
                    }}
                    title="点击查看该模型在全部 / 当前日期的统计与明细"
                  >
                    <div className="model-row-top">
                      <span className="model-name-wrap">
                        <ModelIcon name={g.name} size={18} />
                        <span className="model-name" title={g.name}>
                          {g.name}
                        </span>
                      </span>
                      <span className="model-stats">
                        <b>{fmt(g.credit)}</b> 分 · {g.count} 次 · {share >= 99.95 ? 100 : share.toFixed(1)}%
                      </span>
                    </div>
                    <div className="progress model-bar">
                      <i style={{ width: `${share}%` }} />
                    </div>
                    <div className="model-sub">
                      平均 {fmt(avg)} 分/次{recent ? ` · 最近 ${recent}` : ''}
                    </div>

                    {isOpen && modelDetail && (
                      <div className="model-detail" onClick={(e) => e.stopPropagation()}>
                        <div className="model-detail-scopes">
                          {allGroup && (
                            <div className="scope">
                              <span className="scope-label">全部</span>
                              <span className="scope-num">
                                <b>{fmt(allGroup.credit)}</b> 分 · {allGroup.count} 次
                              </span>
                              <span className="scope-sub">
                                平均 {fmt(allGroup.credit / allGroup.count)} 分/次 · 最近{' '}
                                {allGroup.last.slice(5, 16)}
                              </span>
                            </div>
                          )}
                          {focusDate && (
                            <div className="scope">
                              <span className="scope-label">{focusDate}</span>
                              <span className="scope-num">
                                {dayGroup ? (
                                  <>
                                    <b>{fmt(dayGroup.credit)}</b> 分 · {dayGroup.count} 次
                                  </>
                                ) : (
                                  '该日无此模型请求'
                                )}
                              </span>
                              {dayGroup && (
                                <span className="scope-sub">
                                  平均 {fmt(dayGroup.credit / dayGroup.count)} 分/次
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="model-detail-head">
                          <span>按日明细（全部）</span>
                          <span className="muted">{dailyRows.length} 天</span>
                        </div>
                        <div className="model-detail-list">
                          {dailyRows.map((d) => (
                            <div className="detail-row" key={d.date}>
                              <span className="detail-time">{d.date.slice(5)}</span>
                              <span className="detail-model">{d.count} 次</span>
                              <b className="detail-credit">{fmt(d.credit)}</b>
                            </div>
                          ))}
                        </div>

                        {focusDate && modelDetail.day && modelDetail.day.length > 0 && (
                          <>
                            <div className="model-detail-head">
                              <span>按次明细（{focusDate}）</span>
                              <span className="muted">{modelDetail.day.length} 次</span>
                            </div>
                            <div className="model-detail-list">
                              {[...modelDetail.day]
                                .sort((a, b) => b.requestTime.localeCompare(a.requestTime))
                                .map((r, i) => (
                                  <div className="detail-row" key={`${r.requestTime}-${i}`}>
                                    <span className="detail-time">{r.requestTime.slice(11, 16)}</span>
                                    <span className="detail-model">{r.model}</span>
                                    <b className="detail-credit">{fmt(r.credit)}</b>
                                  </div>
                                ))}
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div className="footnote">
          {stats.flags.map((f) => (
            <div key={f}>· {f}</div>
          ))}
          {bootError && <div className="warn-text">· 账号扫描失败：{bootError}</div>}
          {!inDesktop() && <div>· 当前在浏览器中运行，账号与额度功能不可用</div>}
        </div>
      </main>

      {showSettings && (
        <aside className="drawer">
          <div className="drawer-head">
            <div>
              <div className="drawer-title">设置</div>
              <div className="drawer-sub">改动即时生效，自动保存</div>
            </div>
            <button className="icon-btn" onClick={() => setShowSettings(false)} aria-label="关闭设置">
              ✕
            </button>
          </div>

          <div className="drawer-group">
            <div className="group-title">账号</div>
            <label className="field">
              <span>备注名</span>
              <input
                value={account.label ?? ''}
                placeholder={remoteInfo ? accountName(remoteInfo) : '给账号起个名字'}
                onChange={(e) => patchAccount({ label: e.target.value })}
              />
            </label>
          </div>

          <div className="drawer-group">
            <div className="group-title">周期</div>
            <div className="field-grid">
              <label className="field">
                <span>总额度</span>
                <input
                  type="number"
                  value={account.config.totalCredits}
                  onChange={(e) => patchConfig({ totalCredits: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                <span>每日工时</span>
                <input
                  type="number"
                  step="0.5"
                  value={account.config.dailyHours}
                  onChange={(e) => patchConfig({ dailyHours: Number(e.target.value) })}
                />
              </label>
              <div className="field">
                <span>周期起点</span>
                <MiniDatePop
                  value={account.config.periodStart}
                  min="2000-01-01"
                  max={account.config.periodEnd}
                  onChange={(v) => patchConfig({ periodStart: v })}
                  ariaLabel="选择周期起点"
                />
              </div>
              <div className="field">
                <span>重置日（不含）</span>
                <MiniDatePop
                  value={account.config.periodEnd}
                  min={account.config.periodStart}
                  max="2100-12-31"
                  onChange={(v) => patchConfig({ periodEnd: v })}
                  ariaLabel="选择重置日"
                  alignRight
                />
              </div>
            </div>
            <label className="field">
              <span>工作日口径</span>
              <select
                value={account.config.workdayRule.mode}
                onChange={(e) =>
                  patchConfig({
                    workdayRule: {
                      ...account.config.workdayRule,
                      mode: e.target.value as 'weekday' | 'chinese',
                    },
                  })
                }
              >
                <option value="weekday">周一至周五</option>
                <option value="chinese">法定节假日 + 调休</option>
              </select>
            </label>
          </div>

          <div className="drawer-group">
            <div className="group-title">操作</div>
            <div className="drawer-actions">
              <button
                className="btn"
                onClick={() =>
                  void notifyTest()
                    .then(() => notify('测试提醒已发送'))
                    .catch((e) => notify(`发送失败：${e}`))
                }
              >
                测试提醒
              </button>
              <button className="btn" onClick={() => void doExport()}>
                导出 CSV
              </button>
            </div>
          </div>

          <div className="drawer-group meta-group">
            <div className="meta-block">
              <div>数据目录</div>
              <code>{dataPath || '—'}</code>
            </div>
            <div className="meta-block">
              <div>账号来源</div>
              <code>本机登录态（不读取 token）</code>
            </div>
          </div>
        </aside>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
