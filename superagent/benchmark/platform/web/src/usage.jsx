// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { ChevronDown, Timer } from 'lucide-react';
import { count, InfoTip } from './shared.jsx';
import { Hint } from './ui.jsx';

export const tokens = n => n == null ? '—' : count(n);
export function duration(ms) {
  if (ms == null) return '—';
  if (ms < 1000) return ms + ' ms';
  if (ms < 60000) return +(ms / 1000).toFixed(2) + ' 秒';
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
}

const tokenRows = [
  ['输入', 'inputTokens'], ['其中已缓存', 'cachedTokens'], ['未缓存输入', 'uncachedTokens'],
  ['输出', 'outputTokens'], ['总 Token', 'tokens'], ['输入缓存命中率', 'cacheHitRate'],
];
const timeRows = [
  ['模型调用', 'calls'], ['单次请求中位数', 'p50Ms'], ['单次请求 P95', 'p95Ms'], ['累计请求耗时', 'modelMs'],
];

function change(a, b, rate) {
  if (a == null || b == null) return '—';
  if (a === b) return '持平';
  if (!rate && !a) return '—';
  const delta = Math.abs((b - a) * 100 / (rate ? 1 : a));
  if (delta < 0.1) return b > a ? '略升' : '略降';
  return (b > a ? '+' : '−') + delta.toFixed(1) + (rate ? ' 个百分点' : '%');
}

function Breakdown({ title, rows, left, right, format }) {
  const show = (data, key) => {
    if (key === 'calls') return tokens(data[key]);
    if (key === 'cacheHitRate' && data[key] != null) return (data[key] * 100).toFixed(1) + '%';
    return format(data[key]);
  };
  return <table className="w-full text-right text-[13px] tabular-nums">
    <thead className="text-muted-foreground"><tr>
      <th className="text-left">{title}</th><th>{right ? 'A' : '本场'}</th>
      {right && <><th>B</th><th>变化</th></>}
    </tr></thead>
    <tbody>{rows.map(([name, key]) => <tr key={key} className="border-t border-border/70">
      <th scope="row" className="py-1.5 text-left font-normal">{name}
        {key === 'calls' && <span className="ml-1 inline-flex align-middle"><InfoTip name="模型调用的计算方法">
          同一题的多次模型请求分别计数，执行工具本身不计入模型调用。例如第一次参数有误，再请求模型纠正一次，共计 2 次。
        </InfoTip></span>}
      </th>
      <td>{show(left, key)}</td>
      {right && <><td>{show(right, key)}</td>
        <td className="text-muted-foreground">{change(left[key], right[key], key === 'cacheHitRate')}</td></>}
    </tr>)}</tbody>
  </table>;
}

function Coverage({ data, side }) {
  const { calls, tokenCalls, timedCalls, knownTokens } = data;
  if (!calls || (calls === tokenCalls && calls === timedCalls)) return null;
  return <p className="mt-2 text-xs text-amber-800">{side}共 {count(calls)} 次请求，{count(tokenCalls)} 次有总 Token 读数
    {knownTokens != null && '（已知 ' + count(knownTokens) + '）'}，{count(timedCalls)} 次有计时。缺失项不按零计算。</p>;
}

const costs = [
  ['模型调用', 'calls', tokens], ['总 Token', 'tokens', tokens], ['未缓存输入', 'uncachedTokens', tokens],
  ['累计请求耗时', 'modelMs', duration], ['单次 P95', 'p95Ms', duration],
];

function Overview({ left, right }) {
  return <>{costs.map(([label, key, format]) => {
    const a = left[key], b = right?.[key];
    if (a == null && b == null) return null;
    return <span className="cost-item" key={key}>
      <span>{label}</span><strong>{format(right ? b : a)}</strong>
      {right && a != null && b != null && <small>{change(a, b)}</small>}
    </span>;
  })}</>;
}

function CommonSteps({ left, right }) {
  if (!left.common) return null;
  return <div className="meta mt-2 flex flex-wrap gap-x-5 gap-y-1 border-t pt-2">
    {left.common.turns > 0 && <span>共同执行 {count(left.common.turns)} 个对话步骤，调用 {count(left.common.conversationCalls)} → {count(right.common.conversationCalls)} 次</span>}
    {left.common.decisions > 0 && <span>共同判断 {count(left.common.decisions)} 次下一步，调用 {count(left.common.decisionCalls)} → {count(right.common.decisionCalls)} 次</span>}
    {(left.calls !== left.rawCalls || right.calls !== right.rawCalls) &&
      <span>可比题实际总调用 {count(left.rawCalls)} → {count(right.rawCalls)} 次，未共同执行的步骤不计差值</span>}
  </div>;
}

export function Usage({ left, right, title = 'Token 与耗时', overview = false }) {
  if (!left.calls && !right?.calls) return left.rawCalls || right?.rawCalls
    ? <p className="meta">没有双方共同执行的步骤记录，无法比较模型调用、Token 和耗时。</p> : null;
  const pair = (key, format) => format(left[key]) + (right ? ' → ' + format(right[key]) : '');
  return <details className={'usage group rounded-lg border bg-zinc-50/60 px-3 py-2.5' + (overview ? ' overview' : '')}>
    <summary className={'flex list-none flex-wrap items-center tabular-nums ' + (overview ? 'justify-between gap-2' : 'gap-x-5 gap-y-1')}>
      <span className="cost-title"><Timer size={15}/>{title}
        {overview && right && <small>共同步骤 · B 相对 A</small>}</span>
      {overview ? <Overview left={left} right={right}/> :
        costs.slice(1).map(([label, key, format]) => <span key={key}>{label}　<b>{pair(key, format)}</b></span>)}
      <span className={'flex items-center gap-1 text-xs text-indigo-600' + (overview ? '' : ' ml-auto')}>明细<ChevronDown size={14} className="group-open:rotate-180"/></span>
    </summary>
    <div className="grid grid-cols-2 items-start gap-10 border-t pt-3">
      <div>
        <Breakdown title="Token" rows={tokenRows} left={left} right={right} format={tokens}/>
        <p className="meta mt-2">输入已包含缓存命中。未缓存输入 = 输入 − 已缓存。命中率按缓存总量除以输入总量计算。Token 数不能直接换算费用。</p>
      </div>
      <div>
        <Breakdown title="模型请求" rows={timeRows} left={left} right={right} format={duration}/>
        <p className="meta mt-2">从发起请求到返回或报错，含网络等待。P95 表示至少 95% 的请求在该时间内结束。工具执行和测试环境启动另计。</p>
        <p className="meta mt-1">{right ? '只比较双方都执行过的步骤，保留各自的重试。变化按 B 相对 A 计算。' : '统计本场已记录的全部请求，包含重试和失败请求。'}缺少完整读数时显示“—”。</p>
      </div>
    </div>
    {right && <CommonSteps left={left} right={right}/>}
    <Coverage data={left} side={right ? 'A ' : ''}/>{right && <Coverage data={right} side="B "/>}
  </details>;
}

// In a comparison the sortable value is B minus A, not the later run's raw cost.
export function costColumn(key, title, format, dual, excluded) {
  const value = row => {
    const a = row.left?.[key], b = row.right?.[key];
    if (a == null || (dual && (excluded.has(row.change) || b == null))) return undefined;
    return dual ? b - a : a;
  };
  return { id: key, header: title + (dual ? '变化' : ''), meta: { width: dual ? 112 : 102 },
    accessorFn: value, sortUndefined: 'last', sortDescFirst: true,
    cell: ({ row: { original: r } }) => {
      const n = value(r);
      if (!dual || n == null) return format(n);
      const text = '共同步骤 · ' + format(r.left[key]) + ' → ' + format(r.right[key]);
      return <Hint text={text}><span className="cursor-help tabular-nums" tabIndex={0}>
        {n === 0 ? '持平' : (n > 0 ? '+' : '−') + format(Math.abs(n))}
      </span></Hint>;
    } };
}
