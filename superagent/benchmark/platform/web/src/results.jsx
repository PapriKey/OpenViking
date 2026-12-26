// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { lazy, Suspense, useEffect, useMemo } from 'react';
import { Button, Empty, Choice, DataTable, Hint, SearchBox, Switcher } from './ui.jsx';
import { Card } from '@/components/ui/card';
import { ArrowLeftRight, ChevronRight, CircleAlert, Check, X, Minus } from 'lucide-react';
import { compare, resultFor, ratio } from '../../metrics.mjs';
import { Back, Badge, count, changeLabels, active, frac, isCheck, Json, label, Launch, linkFor,
  Loading, percent, State, stamp, useData, version } from './shared.jsx';
import { ReviewCopy, RunAction, Title, replaceHash, setQuery } from './shared.jsx';
import { Summary } from './summary.jsx';
import { DeleteButton } from './delete.jsx';
import { costColumn, duration, tokens } from './usage.jsx';

const Groups = lazy(() => import('./charts.jsx'));
const excluded = new Set(['incomplete', 'missing', 'changed']);
function RunSelect({ value, runs, other, onChange, letter }) {
  return <div className="run-select">
    <b className={'letter ' + letter}>{letter}</b>
    <Choice name={'实验 ' + letter} value={value.id} plain onChange={onChange}
      options={runs.filter((r) => isCheck(r) === isCheck(value)).map((r) => ({ value: r.id, disabled: other.id === r.id,
        label: r.id + ' · ' + r.name }))}/>
    <div><a href={linkFor(value.id)}>{version(value)}</a> · 每题 {value.repeat} 次 · {value.set.count} 题</div>
  </div>;
}

function RunMeta({ run }) {
  const router = run.target.router;
  return <details className="runmeta"><summary>{run.id} · {label(run.mode)} · {version(run)}{router?.layout && ' · ' + label(router.layout)}　查看运行配置</summary>
    <dl><dt>来源</dt><dd>{run.origin ?? run.target.checkout} · {run.target.branch} {run.target.commit}</dd>
      <dt>模型</dt><dd>{run.model ?? '无模型调用'}</dd>
      {router && <><dt>本次可用工具</dt><dd>{router.tools.join('、')}。每题实际提供的工具可在「输入与动作」查看。</dd></>}
      <dt>题集</dt><dd>{run.set.title} · {run.set.key.slice(0, 12)} · {run.scoring}</dd>
      {!isCheck(run) && <><dt>全部请求</dt><dd>{count(run.totals.calls)} 次 · {tokens(run.totals.tokens)} Token · 累计 {duration(run.totals.modelMs)}</dd></>}
      <dt>实验总耗时</dt><dd>{duration(run.elapsedMs)} · 含测试环境启动、工具执行和本地记录</dd>
      {run.target.changes?.length > 0 && <><dt>本地改动</dt><dd>{run.target.changes.join('，')}</dd></>}
      {run.mode === 'import' && <><dt>限制</dt><dd>由旧实验的输入与观察记录重新判分，未从旧答案发起新调用。时间为导入时间。</dd></>}
    </dl><Json data={{ target: run.target, settings: run.settings, prompt: run.prompt, set: run.set, scoring: run.scoring,
      model: run.model, createdAt: run.createdAt, finishedAt: run.finishedAt }} title="全部版本信息"/></details>;
}

export function Comparison({ runs, sets, left, right, hash, launch }) {
  const a = useData(left && 'runs/' + left, active(runs.find((r) => r.id === left)));
  const b = useData(right && 'runs/' + right, active(runs.find((r) => r.id === right)));
  if (!left || !right) return <section className="rounded-xl border"><Empty description="需要至少两次模型实验才能对照。"><Launch open={() => launch({})}/></Empty></section>;
  if (!a.data || !b.data) return <Loading error={a.error || b.error}/>;
  if (isCheck(a.data) !== isCheck(b.data) || left === right) return <Loading error="请选择两次不同且类型一致的实验。"/>;
  const x = a.data, y = b.data;
  const pair = compare(x, y);
  const check = isCheck(x);
  const first = new Map(x.cases.map((c) => [c.id, c])), last = new Map(y.cases.map((c) => [c.id, c]));
  const rows = pair.rows.map((r) => ({ ...r, a: first.get(r.id), b: last.get(r.id) }));
  const jump = (l, r) => { location.hash = linkFor(l, r); };
  return <>
    <Title title={check ? '验证记录对照' : '实验对照'} info={'共 ' + pair.paired + ' 道题可比较 · 按题目内容与评分版本配对'}
      action={<div className="row"><ReviewCopy run={x} other={y}/><RunAction run={y} sets={sets} launch={launch}/></div>}/>
    <Card className="gap-3 px-5">
      <div className="selectors">
        <RunSelect letter="A" value={x} runs={runs} other={y} onChange={(v) => jump(v, right)}/>
        <Button aria-label="交换实验" icon={<ArrowLeftRight size={16}/>} onClick={() => jump(right, left)}/>
        <RunSelect letter="B" value={y} runs={runs} other={x} onChange={(v) => jump(left, v)}/>
      </div>
      {pair.paired > 0 && <Summary left={pair.left} right={pair.right} changes={pair.changes} base={linkFor(left, right)} check={check}/>}
      {x.scoring !== y.scoring ? <p className="warning">评分版本不同（{x.scoring} 与 {y.scoring}），仅展示原始结果，不计算改善或退步。</p>
        : pair.paired !== pair.rows.length && <p className="warning">{pair.rows.length - pair.paired} 题只在单侧、版本有变或未跑全，已从上方统计排除。</p>}
      {x.repeat !== y.repeat && <div className="warning">每题运行次数不同。通过率按各自次数计算，分项判分和用量只比较双方都有对应记录的部分。</div>}
      {x.model !== y.model && <p className="warning">两个实验使用不同接入点，差异可能来自模型。</p>}
      <div className="metapair"><RunMeta run={x}/><RunMeta run={y}/></div>
    </Card>
    <CaseTable key={left + right} base={linkFor(left, right)} hash={hash} rows={rows} run={x} second={y}/>
  </>;
}

export function Report({ runs, sets, id, launch, hash, askDelete }) {
  const { data: run, error } = useData('runs/' + id, active(runs.find((r) => r.id === id)));
  if (!run) return <Loading error={error}/>;
  const t = run.totals;
  return <>
    <Back href={isCheck(run) ? '#/?tab=check' : '#/'}>实验记录</Back>
    <Title title={run.name} info={<>{id} · {run.set.title} · {run.set.count} 题 × {run.repeat} 次 · {stamp(run.createdAt)}　<State value={run.state}/></>}
      action={<div className="row"><DeleteButton compact items={[run]} askDelete={askDelete}/><ReviewCopy run={run}/>
        {runs.some(r => r.id === run.baseline) && <Button href={linkFor(run.baseline, id)}>与 {run.baseline} 对照</Button>}
        <RunAction run={run} sets={sets} launch={launch}/></div>}/>
    <Card className="gap-3 px-5">
      <div className="section-header"><h2>{isCheck(run) ? '用例验证 · 不计入模型表现' : '实验结果'}</h2>
        <span className="meta">{t.finished}/{t.planned} 次已结束 {run.elapsedMs != null && ' · 实验总耗时 ' + duration(run.elapsedMs)}{active(run) && run.current && ' · 正在执行 ' + run.current.id + ' 第 ' + run.current.trial + ' 次'}</span></div>
      <Summary left={t} base={linkFor(id)} check={isCheck(run)}/>
      {(t.errors > 0 || run.error || t.unknownVisible > 0) && <div className="warning">
        <CircleAlert size={15}/>{run.error} {t.errors} 次执行错误，{t.unknownVisible} 次缺少可见结果证据。对应指标排除缺失项。</div>}
      <RunMeta run={run}/>
    </Card>
    <CaseTable key={id} rows={run.cases.map((c) => ({ ...c, a: c, left: resultFor(c, run.repeat) }))} run={run} hash={hash} base={linkFor(id)}/>
  </>;
}

function groupData(rows, second) {
  const groups = new Map();
  for (const row of rows) {
    if (second && excluded.has(row.change)) continue;
    if (!groups.has(row.group)) groups.set(row.group, { group: row.group, left: [], right: [] });
    const data = groups.get(row.group);
    data.left.push(...row.a.trials.filter((t) => t.status === 'ok'));
    if (second) data.right.push(...row.b.trials.filter((t) => t.status === 'ok'));
  }
  return [...groups.values()].map(({ group, left, right }) => ({ group, left: ratio(left, 'pass'), right: ratio(right, 'pass') }));
}


function Trials({ rows, run, second, href }) {
  const versions = second ? [run, second] : [run];
  return <div className="trial-grid" style={{ '--sides': versions.length }}>
    <div className="trial-grid-head"><span>题目</span>{versions.map((v, i) =>
      <span key={v.id}>{i ? 'B' : 'A'} · {v.id}　{v.repeat} 次</span>)}</div>
    {rows.map((r) => <div key={r.id}>
      <a className="truncate" title={r.title} href={href(r)}>{r.no}. {r.title}</a>
      {versions.map((v, side) => {
        const item = side ? r.b : r.a;
        if (!item) return <span key={v.id}>缺题</span>;
        return <div className="attempts" key={v.id}>
          {Array.from({ length: v.repeat }, (_, i) => {
            const t = item.trials[i];
            const status = !t ? '未运行' : t.error ? '执行出错' : t.pass ? '通过' : '失败';
            const title = v.id + ' · ' + r.title + ' · 第 ' + (i + 1) + ' 次 · ' + status;
            const Icon = !t ? Minus : t.error ? CircleAlert : t.pass ? Check : X;
            return <Hint key={i} text={title}>
              <a className={t?.error ? 'error' : !t ? 'missing' : t.pass ? 'success' : 'miss'} aria-label={title}
                href={href(r, { l: Math.min(i + 1, run.repeat), r: second && Math.min(i + 1, second.repeat) })}>
                <Icon size={14} strokeWidth={2.3}/><span>{i + 1}</span>
              </a>
            </Hint>;
          })}
          <small>{frac(side ? r.right : r.left)}</small>
        </div>;
      })}
    </div>)}
  </div>;
}

function Visuals({ rows, run, second, kinds, kind, setKind, open, changeFilter, href }) {
  const highlights = kind ? rows.filter((r) => r.kind === kind) : rows;
  const categories = groupData(highlights, !!second);
  const counted = new Map();
  const status = (r) => r.change ?? r.left.state;
  for (const row of highlights) counted.set(status(row), (counted.get(status(row)) ?? 0) + 1);
  const repeat = run.repeat > 1 || second?.repeat > 1;
  return <section className="visuals">
    <Card className="min-w-0 gap-2 px-5">
      <div className="section-header"><h2>{isCheck(run) ? '分组验证' : '分组通过率'}</h2>
        {kinds.size > 1 && <Switcher name="图表题型" value={kind || 'all'} onChange={v => setKind(v === 'all' ? '' : v)}
          options={[{ value: 'all', label: '全部' }, ...[...kinds].map(k => ({ label: label(k), value: k }))]}/>}
        {second && <div className="legend"><span className="dot-a"/>A<span className="dot-b"/>B</div>}
      </div>
      {categories.length ? <Suspense fallback={<div style={{ height: 208 }}/>}>
        <Groups categories={categories} dual={!!second} choose={open}/>
      </Suspense> : <Empty description="没有可配对的完整结果"/>}
    </Card>
    <Card className="min-w-0 gap-3 px-5">
      <div className="section-header"><h2>{repeat ? '逐次结果' : second ? '逐题变化' : '逐题结果'}</h2>
        <span className="meta">{highlights.length} 题 · {repeat ? '按运行顺序排列，点击查看该次记录' : '点击编号查看详情'}</span></div>
      {repeat ? <Trials rows={highlights} run={run} second={second} href={href}/> :
        <div className={'cells' + (highlights.length <= 10 ? ' few' : '')}>
          {highlights.map((r) => <Hint key={r.id} text={<>{r.title} · {frac(r.left)}{second && ' → ' + frac(r.right)}</>}>
            <a className={'case-cell ' + status(r)} href={href(r)} aria-label={'第 ' + r.no + ' 题 ' + r.title}>
              {r.no}</a>
          </Hint>)}
        </div>}
      <div className="matrix-legend">{[...counted].map(([key, n]) => <button key={key} onClick={() => changeFilter(key)}>
        <i className={key}/>{second ? changeLabels[key] : label(key)} <b>{n}</b></button>)}</div>
    </Card>
  </section>;
}

function Score({ item }) {
  if (!item) return <span className="meta">缺题</span>;
  return <div className="trial-score"><span>{frac(item)}</span>
    <small>{item.n ? percent(item) : ''}{item.errors > 0 && ' · 出错 ' + item.errors}</small></div>;
}
function role(r) { return r.change ?? r.left?.state; }
function isCritical(r) {
  if (r.a && r.b && !excluded.has(r.change)) return r.a.critical && r.b.critical;
  return r.source?.critical === true || r.a?.critical || r.b?.critical;
}
function columnsFor(run, second, href) {
  const cols = [
    { header: '#', meta: { width: 52 }, accessorKey: 'no', sortDescFirst: false },
    { header: '题目', id: 'name', cell: ({ row: { original: r } }) => <div className="cell-name">
      <a href={href(r)}>{r.title}</a><div className="meta mono">{r.id}</div></div> },
    { header: '分类', id: 'group', meta: { width: 125 }, cell: ({ row: { original: r } }) =>
      <>{label(r.group)}<div className="meta">{label(r.kind)}{run && isCritical(r) && ' · 高风险'}</div></> },
  ];
  if (!run) {
    cols.push({ header: '题目来源', id: 'source', meta: { width: 165 }, cell: ({ row: { original: r } }) =>
      <><Badge color={r.source.type === 'history' ? 'green' : 'muted'}>{label(r.source.type)}</Badge>
        {r.source.seq && <span className="meta"> #{r.source.seq}</span>}
        {r.source.critical === true && <Badge color="amber">高风险</Badge>}</> },
    { header: '输入', id: 'turns', meta: { width: 152 }, cell: ({ row: { original: r } }) =>
      r.turns ? label(r.channel) + ' · ' + r.turns.length + ' 步' : '可见记录 ' + r.input.history.length + ' 条' },
    { header: '分组', id: 'split', meta: { width: 114 }, cell: ({ row }) => label(row.original.split) });
  } else {
    for (const [side, name] of second ? [['left', 'A 通过'], ['right', 'B 通过']] : [['left', '通过次数']]) {
      cols.push({ header: name, id: side, meta: { width: 96 }, cell: ({ row }) => <Score item={row.original[side]}/>,
        accessorFn: (r) => r[side]?.n ? r[side].yes / r[side].n : -1 });
    }
    if (!isCheck(run)) {
      if (run.totals.visible?.n || second?.totals.visible?.n) cols.push({
        header: '用户可见', id: 'effect', meta: { width: 112 }, cell: ({ row: { original: r } }) =>
          r.kind === 'decision' || (!r.left?.visible?.n && !r.right?.visible?.n)
            ? <span className="meta">—</span> : <>{frac(r.left?.visible)}{second && ' → ' + frac(r.right?.visible)}</> });
      cols.push({ header: '模型调用', id: 'calls', meta: { width: 82 }, cell: ({ row: { original: r } }) =>
        second && excluded.has(r.change) ? '—' : <>{r.left?.calls ?? '—'}{second && ' → ' + (r.right?.calls ?? '—')}</> });
      cols.push(costColumn('tokens', 'Token', tokens, second, excluded),
        costColumn('modelMs', '请求耗时', duration, second, excluded));
    }
    cols.push({ header: second ? '变化' : '结果', meta: { width: 100 }, id: 'state',
      cell: ({ row }) => <State value={role(row.original)} change={!!second}/> });
  }
  cols.push({ id: 'open', meta: { width: 46 }, cell: ({ row }) => <a href={href(row.original)} aria-label={'查看 ' + row.id}><ChevronRight size={17}/></a> });
  return cols;
}

export function CaseTable({ rows: source, base, hash, run, second, renderTitle }) {
  const rows = useMemo(() => source.map((row, i) => ({ ...row, no: i + 1 })), [source]);
  const params = new URLSearchParams(hash.split('?')[1]);
  for (const key of ['l', 'r', 'view']) params.delete(key);
  const [filter, group, q, split, kind] = ['filter', 'group', 'q', 'split', 'kind'].map((k) => params.get(k) ?? '');
  useEffect(() => {
    if (filter) document.getElementById('cases')?.scrollIntoView({ block: 'start' });
  }, [filter]);
  const kinds = new Set(rows.map((r) => r.kind));
  const chartKind = kinds.size === 1 ? rows[0]?.kind : kind || params.get('graph') || '';
  function update(values) {
    for (const [k, value] of Object.entries(values)) value ? params.set(k, value) : params.delete(k);
    replaceHash(base + setQuery(params));
  }
  function subset(values) {
    update({ q: '', group: '', filter: '', kind: kinds.size > 1 ? chartKind : '', ...values });
    document.getElementById('cases')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function href(r, keys = {}) {
    const query = new URLSearchParams(params);
    for (const [k, v] of Object.entries(keys)) if (v) query.set(k, v);
    return base + '/' + r.id + setQuery(query);
  }
  const hasPRs = rows.some(r => Array.isArray(r.source?.prs));
  const hasPairs = rows.some(r => r.pair_id || r.a?.pair_id || r.b?.pair_id);
  const search = q.toLowerCase().trim();
  const pr = hasPRs && /^#\d+$/.test(search) ? Number(search.slice(1)) : null;
  const visible = rows.filter((r) => (!filter || role(r) === filter) && (!group || group === r.group)
    && (!split || (r.split ?? r.a?.split ?? r.b?.split) === split) && (!kind || r.kind === kind)
    && (pr === null ? [r.id, r.no, r.title, r.source?.seq, r.source?.focus, r.pair_id, r.a?.pair_id, r.b?.pair_id, isCritical(r) ? '高风险' : ''].join(' ').toLowerCase().includes(search)
      : Array.isArray(r.source?.prs) && r.source.prs.includes(pr)));
  const states = [...new Set(rows.map(role))];
  const options = (field, title) => [{ value: '', label: title }, ...[...new Set(rows.map((r) => r[field]))]
    .filter(Boolean).map((v) => ({ value: v, label: label(v) }))];
  return <>
    {renderTitle?.(visible)}
    {run && <Visuals rows={rows} run={run} second={second} kinds={kinds} kind={chartKind}
      setKind={(v) => update({ graph: v, kind: v, group: '', filter: '', q: '' })} open={(v) => subset({ group: v })}
      changeFilter={(v) => subset({ filter: v })} href={href}/>}
    <Card id="cases" className="scroll-mt-20 gap-0 pb-0">
      <div className="toolbar"><h2>题目明细 <span className="meta">{visible.length} / {rows.length}</span></h2>
        <div className="right">
          {run ? <Choice name="按结果筛选" value={filter} onChange={(v) => update({ filter: v })}
            options={[{ value: '', label: '全部结果' }, ...states.map((v) => ({ value: v, label: second ? changeLabels[v] : label(v) }))]}/>
            : <Choice name="按分组筛选" value={split} onChange={(v) => update({ split: v })} options={options('split', '全部分组')}/>}
          {kinds.size > 1 && <Choice name="按题型筛选" value={kind} onChange={(v) => update({ kind: v, graph: v })} options={options('kind', '全部题型')}/>}
          <Choice name="按分类筛选" value={group} onChange={(v) => update({ group: v })} options={options('group', '全部分类')}/>
          <SearchBox placeholder={hasPRs ? '搜索题名、编号或 #PR' : hasPairs ? '搜索题名、编号或配对 ID' : '搜索题名或编号'} value={q} onChange={(v) => update({ q: v })}/>
          {(filter || group || q || split || kind) && <Button tone="link" onClick={() => update({ filter: '', group: '', split: '', kind: '', graph: '', q: '' })}>清除</Button>}
        </div>
      </div>
      <DataTable name="题目明细" rows={visible} columns={columnsFor(run, second, href)} href={href} empty="没有符合筛选的题目"/>
    </Card>
  </>;
}
