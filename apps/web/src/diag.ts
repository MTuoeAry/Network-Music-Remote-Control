/**
 * 手机端排查面板（仅在 ?diag=1 时挂载，默认不创建任何界面）。
 *
 * 只记录指令名称、实际发送路径（直连/云端）、回执与真实状态确认相对发送时刻的耗时、
 * 结果与分组统计。不记录令牌、绑定码、SDP、地址、歌曲或队列内容，也不参与控制与授权判断。
 */

import type { CommandName } from '@nmrc/protocol';
import type { LinkState } from './remote';

export type CommandPath = 'lan' | 'cloud';
export type TraceOutcome = 'pending' | 'confirmed' | 'failed' | 'timeout' | 'superseded' | 'cancelled';
export type ClearReason = 'confirmed-state' | 'confirmed-result' | 'failed' | 'timeout' | 'superseded' | 'cancelled';

/** 连接与直连可用性快照。直连口径与发包判定一致，由 LanLink.health 提供。 */
export interface DiagnosticsStatus {
  link: LinkState;
  deviceOnline: boolean;
  lan: { connected: boolean; pongAgeMs: number | null };
}

export interface CommandTrace {
  commandId: string;
  name: CommandName;
  path: CommandPath;
  sentAt: number;
  resultAt: number | null;
  resultOk: boolean | null;
  confirmedAt: number | null;
  confirmedBy: 'state' | 'result' | null;
  outcome: TraceOutcome;
}

export interface TraceRow {
  /** 指令编号前 8 位，仅用于排查时和电脑端日志对照。 */
  id: string;
  name: CommandName;
  path: CommandPath;
  resultMs: number | null;
  ok: boolean | null;
  confirmMs: number | null;
  confirmedBy: 'state' | 'result' | null;
  outcome: TraceOutcome;
}

export interface GroupStats {
  name: CommandName;
  path: CommandPath;
  count: number;
  confirmed: number;
  failed: number;
  timeout: number;
  cancelled: number;
  superseded: number;
  pending: number;
  resultSamples: number;
  resultMedianMs: number | null;
  resultP95Ms: number | null;
  confirmSamples: number;
  confirmMedianMs: number | null;
  confirmP95Ms: number | null;
}

export interface DiagReport {
  exportedAt: string;
  status: DiagnosticsStatus;
  totals: { commands: number; confirmed: number; failed: number; timeout: number; cancelled: number; superseded: number; pending: number };
  groups: GroupStats[];
  traces: TraceRow[];
}

const MAX_TRACES = 500;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 最近秩百分位：小样本也给出真实出现过的值，不做插值。 */
function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  const value = sorted[index];
  return value === undefined ? null : round1(value);
}

export class DiagRecorder {
  private readonly traces: CommandTrace[] = [];
  private readonly byId = new Map<string, CommandTrace>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly clock: () => number = () => performance.now()) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* 排查面板出错不能影响控制流程 */
      }
    }
  }

  /** 指令已发出（直连通道接受或云端发送成功）。 */
  sent(commandId: string, name: CommandName, path: CommandPath): void {
    if (this.byId.has(commandId)) return;
    const trace: CommandTrace = {
      commandId,
      name,
      path,
      sentAt: this.clock(),
      resultAt: null,
      resultOk: null,
      confirmedAt: null,
      confirmedBy: null,
      outcome: 'pending',
    };
    this.traces.push(trace);
    this.byId.set(commandId, trace);
    if (this.traces.length > MAX_TRACES) {
      const evicted = this.traces.shift();
      if (evicted) this.byId.delete(evicted.commandId);
    }
    this.emit();
  }

  /** 收到执行回执；重复回执只认第一次。 */
  result(commandId: string, ok: boolean): void {
    const trace = this.byId.get(commandId);
    if (!trace || trace.resultAt !== null) return;
    trace.resultAt = this.clock();
    trace.resultOk = ok;
    if (!ok && trace.outcome === 'pending') trace.outcome = 'failed';
    this.emit();
  }

  /** 等待态结束。已进入终态的记录不会被迟到的原因覆盖。 */
  cleared(commandId: string, reason: ClearReason): void {
    const trace = this.byId.get(commandId);
    if (!trace || trace.outcome !== 'pending') return;
    if (reason === 'confirmed-state' || reason === 'confirmed-result') {
      trace.outcome = 'confirmed';
      trace.confirmedBy = reason === 'confirmed-state' ? 'state' : 'result';
      trace.confirmedAt = this.clock();
    } else if (reason === 'failed') {
      trace.outcome = 'failed';
    } else if (reason === 'timeout') {
      trace.outcome = 'timeout';
    } else if (reason === 'superseded') {
      trace.outcome = 'superseded';
    } else {
      trace.outcome = 'cancelled';
    }
    this.emit();
  }

  clear(): void {
    if (!this.traces.length) return;
    this.traces.length = 0;
    this.byId.clear();
    this.emit();
  }

  entries(): CommandTrace[] {
    return this.traces.map(trace => ({ ...trace }));
  }

  report(status: DiagnosticsStatus): DiagReport {
    const totals = { commands: this.traces.length, confirmed: 0, failed: 0, timeout: 0, cancelled: 0, superseded: 0, pending: 0 };
    const byGroup = new Map<string, { name: CommandName; path: CommandPath; traces: CommandTrace[] }>();
    for (const trace of this.traces) {
      totals[trace.outcome]++;
      const key = `${trace.name}|${trace.path}`;
      let group = byGroup.get(key);
      if (!group) {
        group = { name: trace.name, path: trace.path, traces: [] };
        byGroup.set(key, group);
      }
      group.traces.push(trace);
    }

    const groups: GroupStats[] = [];
    for (const group of byGroup.values()) {
      const stats: GroupStats = {
        name: group.name,
        path: group.path,
        count: group.traces.length,
        confirmed: 0,
        failed: 0,
        timeout: 0,
        cancelled: 0,
        superseded: 0,
        pending: 0,
        resultSamples: 0,
        resultMedianMs: null,
        resultP95Ms: null,
        confirmSamples: 0,
        confirmMedianMs: null,
        confirmP95Ms: null,
      };
      const results: number[] = [];
      const confirms: number[] = [];
      for (const trace of group.traces) {
        stats[trace.outcome]++;
        if (trace.resultAt !== null) results.push(trace.resultAt - trace.sentAt);
        if (trace.confirmedAt !== null) confirms.push(trace.confirmedAt - trace.sentAt);
      }
      results.sort((a, b) => a - b);
      confirms.sort((a, b) => a - b);
      stats.resultSamples = results.length;
      stats.resultMedianMs = percentile(results, 0.5);
      stats.resultP95Ms = percentile(results, 0.95);
      stats.confirmSamples = confirms.length;
      stats.confirmMedianMs = percentile(confirms, 0.5);
      stats.confirmP95Ms = percentile(confirms, 0.95);
      groups.push(stats);
    }
    groups.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));

    const traces: TraceRow[] = this.traces.map(trace => ({
      id: trace.commandId.slice(0, 8),
      name: trace.name,
      path: trace.path,
      resultMs: trace.resultAt === null ? null : round1(trace.resultAt - trace.sentAt),
      ok: trace.resultOk,
      confirmMs: trace.confirmedAt === null ? null : round1(trace.confirmedAt - trace.sentAt),
      confirmedBy: trace.confirmedBy,
      outcome: trace.outcome,
    }));

    return { exportedAt: new Date().toISOString(), status, totals, groups, traces };
  }
}

const PATH_LABEL: Record<CommandPath, string> = { lan: '直连', cloud: '云端' };
const OUTCOME_LABEL: Record<TraceOutcome, string> = {
  pending: '等待中',
  confirmed: '已确认',
  failed: '失败',
  timeout: '超时',
  superseded: '被新指令覆盖',
  cancelled: '已取消',
};

function formatMs(value: number | null): string {
  if (value === null) return '—';
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const PANEL_STYLE = `
#nmrc-diag { position: fixed; right: 8px; bottom: 8px; z-index: 2147483000; width: min(344px, calc(100vw - 16px));
  max-height: 46vh; display: flex; flex-direction: column; box-sizing: border-box; padding: 8px 10px;
  background: rgba(18, 18, 22, .92); color: #f4f4f5; border-radius: 10px; box-shadow: 0 6px 24px rgba(0, 0, 0, .35);
  font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-align: left; }
#nmrc-diag.collapsed .diag-body { display: none; }
#nmrc-diag .diag-head { display: flex; align-items: center; gap: 6px; flex: none; }
#nmrc-diag .diag-title { flex: 1; font-weight: 600; }
#nmrc-diag .diag-head button { font: inherit; color: #f4f4f5; background: rgba(255, 255, 255, .14); border: 0;
  border-radius: 6px; padding: 2px 7px; }
#nmrc-diag .diag-body { overflow: auto; margin-top: 6px; }
#nmrc-diag .diag-status { white-space: pre-line; margin-bottom: 6px; }
#nmrc-diag .diag-lan-on { color: #86efac; }
#nmrc-diag .diag-lan-off { color: #fcd34d; }
#nmrc-diag table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
#nmrc-diag th, #nmrc-diag td { text-align: left; padding: 1px 3px; border-bottom: 1px solid rgba(255, 255, 255, .1); white-space: nowrap; }
#nmrc-diag th { font-weight: 500; color: rgba(244, 244, 245, .65); }
#nmrc-diag .diag-recent div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#nmrc-diag .diag-empty { color: rgba(244, 244, 245, .55); }
#nmrc-diag textarea { width: 100%; height: 120px; margin-top: 6px; box-sizing: border-box; font: inherit; color: inherit;
  background: rgba(0, 0, 0, .35); border: 1px solid rgba(255, 255, 255, .18); border-radius: 6px; }
`;

export interface DiagPanelSource {
  recorder: DiagRecorder;
  status: () => DiagnosticsStatus;
  subscribe: (listener: () => void) => () => void;
}

/**
 * 挂载排查面板。返回卸载函数（测试或无界面环境使用）。
 * 面板只在显式启用诊断时由入口调用，生产默认路径不创建它。
 */
export function mountDiagPanel(source: DiagPanelSource): () => void {
  if (!document.getElementById('nmrc-diag-style')) {
    const style = document.createElement('style');
    style.id = 'nmrc-diag-style';
    style.textContent = PANEL_STYLE;
    (document.head ?? document.documentElement).append(style);
  }

  const root = element('div');
  root.id = 'nmrc-diag';

  const head = element('div', 'diag-head');
  const title = element('span', 'diag-title', '排查面板 · 仅本机');
  const copyButton = element('button', undefined, '复制');
  copyButton.type = 'button';
  const clearButton = element('button', undefined, '清空');
  clearButton.type = 'button';
  const toggleButton = element('button', undefined, '收起');
  toggleButton.type = 'button';
  head.append(title, copyButton, clearButton, toggleButton);

  const body = element('div', 'diag-body');
  const statusBox = element('div', 'diag-status');
  const tableHost = element('div');
  const recentBox = element('div', 'diag-recent');
  const jsonBox = element('textarea');
  jsonBox.hidden = true;
  jsonBox.readOnly = true;
  jsonBox.spellcheck = false;
  body.append(statusBox, tableHost, recentBox, jsonBox);
  root.append(head, body);
  (document.body ?? document.documentElement).append(root);

  const renderStatus = (status: DiagnosticsStatus): void => {
    statusBox.replaceChildren();
    const cloud = status.link === 'online'
      ? (status.deviceOnline ? '云端已连接 · 电脑在线' : '云端已连接 · 电脑离线')
      : status.link === 'reconnecting' ? '云端重连中…'
      : status.link === 'offline' ? '手机离线'
      : status.link === 'connecting' ? '正在连接云端…' : '未连接';
    statusBox.append(element('div', undefined, cloud));
    let lanText: string;
    if (status.lan.connected) {
      const age = status.lan.pongAgeMs === null ? '' : `（最近 pong ${(status.lan.pongAgeMs / 1000).toFixed(1)}s 前）`;
      lanText = `直连已建立${age}`;
    } else if (status.lan.pongAgeMs !== null && status.lan.pongAgeMs > 4000) {
      lanText = '直连心跳超时，控制走云端';
    } else {
      lanText = '直连未建立，控制走云端';
    }
    statusBox.append(element('div', status.lan.connected ? 'diag-lan-on' : 'diag-lan-off', lanText));
  };

  const renderGroups = (report: DiagReport): void => {
    tableHost.replaceChildren();
    if (!report.groups.length) {
      tableHost.append(element('div', 'diag-empty', '暂无指令记录'));
      return;
    }
    const table = element('table');
    const headRow = element('tr');
    for (const label of ['指令', '路径', '次', '回执 中位/P95', '确认 中位/P95']) headRow.append(element('th', undefined, label));
    table.append(headRow);
    for (const group of report.groups) {
      const row = element('tr');
      row.dataset.group = `${group.name}|${group.path}`;
      row.append(
        element('td', undefined, group.name),
        element('td', undefined, PATH_LABEL[group.path]),
        element('td', undefined, String(group.count)),
        element('td', undefined, `${formatMs(group.resultMedianMs)} / ${formatMs(group.resultP95Ms)}`),
        element('td', undefined, `${formatMs(group.confirmMedianMs)} / ${formatMs(group.confirmP95Ms)}`),
      );
      table.append(row);
    }
    tableHost.append(table);
  };

  const renderRecent = (report: DiagReport): void => {
    recentBox.replaceChildren();
    const rows = report.traces.slice(-10).reverse();
    for (const row of rows) {
      const line = `${row.name} · ${PATH_LABEL[row.path]} · 回执 ${formatMs(row.resultMs)} · 确认 ${formatMs(row.confirmMs)} · ${OUTCOME_LABEL[row.outcome]}`;
      const item = element('div', undefined, line);
      item.dataset.outcome = row.outcome;
      recentBox.append(item);
    }
  };

  const render = (): void => {
    const status = source.status();
    const report = source.recorder.report(status);
    renderStatus(status);
    renderGroups(report);
    renderRecent(report);
  };

  copyButton.addEventListener('click', () => {
    const text = JSON.stringify(source.recorder.report(source.status()), null, 2);
    const restore = (): void => {
      copyButton.textContent = '复制';
    };
    const fallback = (): void => {
      jsonBox.hidden = false;
      jsonBox.value = text;
      jsonBox.focus();
      jsonBox.select();
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        copyButton.textContent = '已复制';
        window.setTimeout(restore, 1500);
      }, fallback);
    } else {
      fallback();
    }
  });

  clearButton.addEventListener('click', () => {
    jsonBox.hidden = true;
    jsonBox.value = '';
    source.recorder.clear();
  });

  toggleButton.addEventListener('click', () => {
    const collapsed = root.classList.toggle('collapsed');
    toggleButton.textContent = collapsed ? '展开' : '收起';
  });

  const unsubscribeRecorder = source.recorder.subscribe(render);
  const unsubscribeSource = source.subscribe(render);
  const timer = window.setInterval(render, 1000);
  render();

  return () => {
    window.clearInterval(timer);
    unsubscribeRecorder();
    unsubscribeSource();
    root.remove();
  };
}
