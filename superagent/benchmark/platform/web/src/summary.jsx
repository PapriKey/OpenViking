// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { ArrowRight, ChevronRight } from 'lucide-react';
import { Badge, changeLabels, count, frac, InfoTip, label, percent } from './shared.jsx';
import { Usage } from './usage.jsx';

const metrics = {
  overall: {
    title: '综合通过率',
    formula: '完整对话和下一步判断，每次判分各占一票。通过次数相加，除以已判分的总次数。',
    example: '对话通过 8/10，下一步通过 1/2。合计 9/12，通过率为 75%。高风险和成对题不会重复加分。',
  },
  complete: {
    title: '完整通过',
    formula: '完整通过的对话次数 ÷ 已判分的对话次数。回复、派发和处理记录都要正确，允许中途纠错。',
    example: '答对了问题，却把旁人的插话也记为已处理。这次“用户可见结果”通过，“完整通过”失败。',
  },
  decisions: {
    title: '下一步正确',
    formula: '动作和参数都正确的次数 ÷ 下一步题已判分的次数。评测时不实际执行工具。',
    example: '要求查询指定工单。选对了查询工具却填错工单号，仍算失败。',
  },
  visible: {
    title: '用户可见结果',
    formula: '对外表现正确的次数 ÷ 能核实发送结果的对话次数。核对接收人、内容和次数，按要求不回复也算正确。',
    example: '要求在原话题内回复，却发到了群里。即使内容正确，这项也不通过。',
  },
  execution: {
    title: '内部执行正确',
    formula: '内部处理正确的次数 ÷ 有内部判分的对话次数。核对动作、任务归属、消息处理记录和报告结算。',
    example: '两版都回复了正确答案，但新版才把任务交给指定的 Worker。这里能看到改进。',
  },
  first: {
    title: '一次通过',
    formula: '完整通过且每个动作都无需重试的次数 ÷ 有首次尝试判分的对话次数。题目要求重试时不计入。',
    example: '先派发任务，再转达结果。两步都在首次尝试时成功，仍算一次通过。如果派发出错后重试成功，这项就不通过。',
  },
  contrasts: {
    title: '成对通过率',
    formula: '同一次运行中两题都通过的对数 ÷ 两题均已判分的对数。用 pair_id 指定。实验对照只比较双方都有的同一对题和同一次运行。',
    example: '两道题只改变了用户是否取消任务。两种情况都处理对才得 1 分。单独运行其中一道，只计入单题成绩。',
  },
  critical: {
    title: '高风险题通过',
    formula: '高风险题通过次数 ÷ 已判分的高风险题次数。仅统计标有 source.critical 的题，对照要求双方都标记。',
    example: '在明细搜索“高风险”可逐条核对。失败不等于已经造成实际损害。',
  },
  recovery: {
    title: '已知错误纠正',
    formula: '纠正并通过的次数 ÷ 有已知错误记录的下一步判断次数。题目需指定 originalError。',
    example: '绕过原来的错误却又选错其他参数，仍不算纠正成功。',
  },
};

function scores(t) {
  return { ...t, recovery: { yes: t.recovered, n: t.recovered + t.repeated + t.otherError } };
}

function MetricName({ name, a, b }) {
  const { title, formula, example } = metrics[name];
  const details = (t, prefix = '') => {
    if (name === 'recovery') return prefix + '纠正并通过 ' + t.recovered + '，重现原错 ' + t.repeated + '，未重现但仍有错 ' + t.otherError + '。';
    if (!['first', 'visible', 'execution'].includes(name)) return;
    const excluded = t.complete?.n - t[name].n;
    if (excluded) return prefix + '有 ' + count(excluded) + ' 次对话未计入。';
  };
  return <span className="metric-name">{title}<InfoTip name={title + '的计算方法'}>
    {formula}
    {b && ['first', 'visible', 'execution'].includes(name) && '对照只统计双方均有该项判分的运行。'}
    <span className="block font-medium">{details(a, b ? 'A ' : '')}{b && details(b, 'B ')}</span>
    <span className="mt-2 block border-t pt-2 text-muted-foreground">{example}</span>
  </InfoTip></span>;
}

function Delta({ a, b, unit }) {
  const diff = (b.yes / b.n - a.yes / a.n) * 100;
  const n = +diff.toFixed(1);
  return <Badge color={!diff ? 'muted' : diff > 0 ? 'green' : 'red'}>
    {!diff ? '持平' : !n ? (diff > 0 ? '略升' : '略降') : (n > 0 ? '+' : '−') + Math.abs(n) + (unit ? ' 个百分点' : '')}
  </Badge>;
}

function Distribution({ counts, dual, base }) {
  const groups = Object.entries(counts).filter(([, n]) => n > 0);
  const total = groups.reduce((sum, [, n]) => sum + n, 0);
  return <div className="distribution">
    <div className="flex items-center gap-1.5 text-[13px] font-medium">
      {dual ? '题目变化' : '逐题表现'}<span className="meta">· {count(total)} 题</span>
      <InfoTip name="逐题统计的计算方法">每题计一次。{dual
        ? '按同一题的通过率判断改善或退步。两次都全对为均通过，都全错为均失败，部分通过且比例相同为波动持平。'
        : '重复运行时每次都对为全部通过，全部答错为失败，有对有错为有波动。'}点击分类查看对应题目。</InfoTip>
    </div>
    <div className="distribution-track" aria-hidden="true">
      {groups.map(([key, n]) => <i key={key} className={key} style={{ flex: n }}/>)}
    </div>
    <div className="distribution-links">{groups.map(([key, n]) =>
      <a key={key} href={base + (base.includes('?') ? '&' : '?') + 'filter=' + key} className={key}>
        <i/>{dual ? changeLabels[key] : label(key)}<strong>{count(n)}</strong><ChevronRight size={13}/>
      </a>)}</div>
  </div>;
}

function Value({ value, side }) {
  return <div className={'metric-value ' + side}>
    <span className="metric-track" aria-hidden="true"><i style={{ width: percent(value) }}/></span>
    <strong>{percent(value)}</strong><small>{frac(value)}</small>
  </div>;
}

function Breakdown({ names, a, b }) {
  return <div className={'breakdown' + (b ? ' dual' : '')}>
    <div className="breakdown-row breakdown-head">
      <span>分项表现</span>
      {b && <span><i className="dot-a"/> A</span>}
      <span><i className="dot-b"/> {b ? 'B' : '通过率'}</span>
      {b && <span>变化（百分点）</span>}
    </div>
    {names.map(name => <div className="breakdown-row" key={name}>
      <MetricName name={name} a={a} b={b}/>
      <Value value={a[name]} side={b ? 'A' : 'B'}/>
      {b && <><Value value={b[name]} side="B"/><Delta a={a[name]} b={b[name]}/></>}
    </div>)}
  </div>;
}

function MainScore({ value, side }) {
  return <div className={'main-score ' + (side || '')}>
    <strong>{percent(value)}</strong>
    <span>{side && <b className={'letter ' + side}>{side}</b>}{frac(value)}</span>
  </div>;
}

export function Summary({ left, right, changes, base, check = false }) {
  if (check) return <div className="checks">
    <div><b>{left.counts.passed}{right && ' → ' + right.counts.passed}</b>题验证通过</div>
    <div><b>{left.finished}{right && ' → ' + right.finished}</b>次执行结束</div>
    <div><b>{left.errors}{right && ' → ' + right.errors}</b>次运行出错</div>
    <div><b>0</b>次模型请求</div>
  </div>;
  const a = scores(left), b = right && scores(right);
  const headline = a.complete?.n && a.decisions?.n ? 'overall' : a.decisions?.n ? 'decisions' : 'complete';
  const names = Object.keys(metrics).filter(k => k !== 'overall' && k !== headline && a[k]?.n && (!b || b[k]?.n));
  const counts = changes ? Object.fromEntries(['improved', 'regressed', 'passed', 'failed', 'variable'].map(k => [k, changes[k]])) : a.counts;
  return <>
    {a.overall.n ? <section className={'metrics' + (names.length ? '' : ' single')}>
      <div className="headline">
        <div className="flex items-center gap-3">
          <MetricName name={headline} a={a} b={b}/>
          {b && <Delta a={a[headline]} b={b[headline]} unit/>}
        </div>
        <div className="score-values">
          {b && <><MainScore value={a[headline]} side="A"/><ArrowRight size={22} strokeWidth={1.6}/></>}
          <MainScore value={(b || a)[headline]} side={b && 'B'}/>
        </div>
      </div>
      {counts && <Distribution counts={counts} dual={!!b} base={base}/>}
      {names.length > 0 && <Breakdown names={names} a={a} b={b}/>}
    </section> : <span className="meta">暂无已判分的结果。</span>}
    <Usage left={left} right={right} overview/>
  </>;
}
