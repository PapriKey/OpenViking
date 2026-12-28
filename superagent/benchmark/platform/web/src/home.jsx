// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { Card } from '@/components/ui/card';
import { useState } from 'react';
import { ArrowRight, ArrowUpRight, BookOpen, Boxes, ClipboardList, GitCompareArrows, Info, Layers, Download } from 'lucide-react';
import { compare } from '../../metrics.mjs';
import { Button, Choice, DataTable, Hint, Pick, SearchBox, Switcher } from './ui.jsx';
import { Back, Badge, Launch, Open, State, Title, benchCli, count, comparisons, frac, label, linkFor, pairable,
  percent, stamp, useData, version, Loading, replaceHash, setQuery } from './shared.jsx';
import { CaseTable } from './results.jsx';
import { tagView } from './tags.jsx';
import { Summary } from './summary.jsx';
import { duration, tokens } from './usage.jsx';
import { DeleteButton } from './delete.jsx';

function Spotlight({ a, b, options, choose }) {
  const left = useData('runs/' + a.id);
  const right = useData(b && 'runs/' + b.id);
  const path = linkFor(a.id, b?.id);
  const pair = left.data && right.data && compare(left.data, right.data);
  return <Card className="spotlight gap-4 px-5">
    <div className="spot-head">
      <h2>{b && <GitCompareArrows size={17}/>}{b ? '同题对照' : '实验概览'}</h2>
      <div className="pairnames"><RunName run={a} letter={b && 'A'}/>{b && <>
        <ArrowRight size={14}/><RunName run={b} letter="B"/></>}</div>
      <div className="aside">
        {options.length > 1 && <Choice name="切换对照组" plain value={b.id} onChange={choose} options={options}/>}
        <Open href={path}>逐题查看</Open>
      </div>
    </div>
    {!left.data || (b && !right.data) ? <Loading error={left.error || right.error}/>
      : b && !pair.paired ? <p className="meta">两次实验没有可比较的完整结果。</p>
      : <Summary key={path} left={pair?.left ?? left.data.totals} right={pair?.right} changes={pair?.changes} base={path}/>}
    {pair && (pair.paired !== pair.rows.length || a.repeat !== b.repeat || a.model !== b.model) &&
      <div className="meta">仅比较双方都完成的 {count(pair.paired)} 题。
        {a.repeat !== b.repeat && '每题重复次数不同。'}{a.model !== b.model && '模型接入点不同。'}</div>}
  </Card>;
}
function RunName({ run, letter }) {
  return <a href={linkFor(run.id)} title={run.id + ' · ' + run.name}>
    {letter && <b className={'letter ' + letter}>{letter}</b>}
    <span className="truncate">{run.name}</span><span className="mono">{run.id}</span>
  </a>;
}
function Completion({ run }) {
  const { totals: t } = run;
  return <div className="completion"><State value={run.state} error={run.state === 'failed'}/>
    <span className="numeric">{t.finished}/{t.planned}</span>
    {run.state === 'running' && <progress value={t.finished} max={t.planned}/>}
    {!!t.errors && <span className="issue">{t.errors} 次出错</span>}</div>;
}
function Rates({ run: { totals: t, mode } }) {
  if (mode === 'check') return <span>{t.counts.passed}/{t.cases} 题验证通过</span>;
  const all = t.overall;
  if (!all.n) return '—';
  const detail = [t.complete?.n && '完整通过 ' + frac(t.complete), t.decisions?.n && '下一步正确 ' + frac(t.decisions)].filter(Boolean);
  return <Hint text={detail.join(' · ')}><div className="run-rate" tabIndex={0}>
    <strong>{percent(all)}</strong><span className="meta">{frac(all)}</span>
    <span className="metric-track"><i style={{width: percent(all)}}/></span>
  </div></Hint>;
}
export function Home({ runs, sets, launch, hash, pair, askDelete }) {
  const params = new URLSearchParams(hash.split('?')[1]);
  const [view, set, q] = [params.get('tab') === 'check' ? 'check' : 'model', params.get('set') ?? '', params.get('q') ?? ''];
  const [picked, setSelect] = useState([]);
  function update(changes) {
    for (const [k, v] of Object.entries(changes)) v ? params.set(k, v) : params.delete(k);
    setSelect([]);
    replaceHash('#/' + setQuery(params));
  }
  const models = runs.filter(pairable);
  const checks = runs.length - models.length;
  const filters = new Map(sets.map(s => [s.id, s.title]));
  for (const r of runs) if (!filters.has(r.set.id)) filters.set(r.set.id, r.set.title + '（已删除）');
  const data = runs.filter((r) => (view === 'model') === pairable(r) && (!set || set === r.set.id)
    && [r.name, r.id, r.target.commit, r.model, r.set.title].join(' ').toLowerCase().includes(q.toLowerCase()));
  const rowsById = new Map(data.map(r => [r.id, r]));
  const selected = picked.filter(id => rowsById.has(id));
  const pairs = comparisons(data);
  const single = data.find(r => r.state === 'completed');
  const highlighted = pairs.find(({ b }) => b.id === (params.get('pair') ?? pair[1])) ?? pairs[0];
  const options = pairs.map(({ a, b }) => ({ label: a.id + ' / ' + b.id + ' · ' + a.set.count + ' 题', value: b.id }));
  const select = (r, on) => setSelect(on ? [...selected, r.id] : selected.filter((s) => s !== r.id));
  const cols = [
    { id: 'pick', meta: { width: 48 }, cell: ({ row: { original: r } }) => <Pick name={'选择 ' + r.id}
      checked={selected.includes(r.id)} onChange={(v) => select(r, v)}/> },
    { header: '实验名称', id: 'name', accessorKey: 'name', cell: ({ row: { original: r } }) => <div className="cell-name">
      <a className="line-clamp-2" title={r.name} href={linkFor(r.id)}>{r.name}</a><div className="meta"><span className="mono">{r.id}</span> · {label(r.mode)} · {stamp(r.createdAt)}</div></div> },
    { header: '评测集', id: 'set', meta: { width: '14%' }, cell: ({ row: { original: r } }) => <>{r.set.title}<div className="meta">{r.set.count} 题 × {r.repeat} 次</div></> },
    { header: '被测版本', id: 'target', meta: { width: '12%' }, cell: ({ row: { original: r } }) => <div><span className="mono">{version(r)}</span>
      <div className="meta truncate" title={r.target.branch}>{r.target.branch || (r.target.patch || r.target.changes?.length ? '实验改动' : '原始版本')}</div></div> },
    { header: '运行进度', id: 'status', meta: { width: '13%' }, cell: ({ row }) => <Completion run={row.original}/> },
    { header: view === 'model' ? '通过率' : '用例验证', id: 'scores', meta: { width: 138 },
      accessorFn: r => {
        if (view === 'check') return r.totals.counts.passed / r.totals.cases;
        const { yes, n } = r.totals.overall;
        return n ? yes / n : undefined;
      }, sortUndefined: 'last', sortDescFirst: true, cell: ({ row }) => <Rates run={row.original}/> },
    ...(view === 'model' ? [{ header: '总 Token', id: 'cost', meta: { width: 106 },
      accessorFn: r => r.totals.tokens ?? undefined, sortUndefined: 'last', sortDescFirst: true,
      cell: ({ row }) => tokens(row.original.totals.tokens) },
    { header: '总用时', id: 'elapsed', meta: { width: 106 },
      accessorFn: r => r.elapsedMs ?? undefined, sortUndefined: 'last', sortDescFirst: true,
      cell: ({ row }) => duration(row.original.elapsedMs) }] : []),
    { id: 'open', meta: { width: 80 }, cell: ({ row }) => <div className="row">
      <a aria-label={'打开 ' + row.id} href={linkFor(row.id)}><ArrowUpRight size={16}/></a>
      <DeleteButton compact items={[row.original]} askDelete={askDelete}/>
    </div> },
  ];
  return <>
    <Title title="实验记录" info={models.length + ' 次模型实验 · ' + checks + ' 次用例验证 · ' + sets.length + ' 个评测集'}
      action={sets.length ? <Launch open={() => launch({})}/> : <Button href="#/sets" icon={<Boxes size={15}/>}>添加评测集</Button>}/>
    {view === 'model' && single && <Spotlight {...(highlighted ?? { a: single })} options={options} choose={(v) => update({ pair: v })}/>}
    <Card className="gap-0 pb-0">
      <div className="toolbar"><Switcher name="记录类型" value={view} onChange={(v) => update({ tab: v === 'check' ? v : '', set: '', q: '' })} options={[
        { value: 'model', label: '模型实验 ' + models.length }, { value: 'check', label: '用例验证 ' + checks }]}/>
        <div className="right">
          <Choice name="筛选评测集" value={set} onChange={(v) => update({ set: v })}
            options={[{label: '全部评测集', value: ''}, ...Array.from(filters, ([value, label]) => ({ value, label }))]}/>
          <SearchBox value={q} placeholder="搜实验、版本或模型" onChange={(v) => update({ q: v })}/>
          <Hint text={selected.length !== 2 ? '勾选两次实验，先选的作为基线' : ''}>
            <span><Button disabled={selected.length !== 2} icon={<GitCompareArrows size={15}/>} onClick={() => { location.hash = linkFor(...selected); }}>
              对照{selected.length === 1 ? ' 1/2' : ''}</Button></span>
          </Hint>
          {selected.length > 0 && <DeleteButton items={selected.map(id => rowsById.get(id))} askDelete={askDelete}/>}
        </div>
      </div>
      {view === 'check' && <div className="hint"><Info size={15}/>按参考动作验证评分规则与环境，不计入模型结果。</div>}
      <DataTable name="实验记录" rows={data} columns={cols} pageSize={20} href={(r) => linkFor(r.id)}
        empty={q || set ? '没有符合筛选的记录' : sets.length ? '这里还没有实验，先生成一条运行命令' : '先添加评测集，再运行第一次实验'}/>
    </Card>
  </>;
}
export function Sets({ sets, launch, askDelete }) {
  const [picked, pick] = useState(null);
  const removable = sets.filter(s => !s.builtin);
  const selected = removable.filter(s => picked?.includes(s.id));
  const all = selected.length === removable.length;
  return <>
    <Title title="评测集" info="查看输入、预期行为和评分依据。历史改写题另附截取位置与缺失证据。"
      action={<div className="row">{picked ? <>
        <Button tone="ghost" onClick={() => pick(all ? [] : removable.map(s => s.id))}>{all ? '清空选择' : '全选可删除项'}</Button>
        <Button onClick={() => pick(null)}>取消</Button>
        <DeleteButton batch resource="sets" items={selected} askDelete={askDelete}/>
      </> : <>
        {removable.length > 1 && <Button onClick={() => pick([])}>批量管理</Button>}
        {sets.length > 0 && <Launch open={() => launch({})}/>}
      </>}</div>}/>
    <div className="grid grid-cols-3 gap-5">
      {sets.map((s) => <Card className={'min-w-0 px-5' + (picked?.includes(s.id) ? ' ring-2 ring-primary' : '')} key={s.id}>
        <div className="section-header"><span className={'set-icon' + (s.histories ? ' green' : '')}>{s.histories ? <ClipboardList size={21}/> : <Layers size={21}/>}</span>
          <div className="row">
            <Badge color={s.histories ? 'green' : 'blue'}>{s.builtin ? '内置' : s.histories ? '含历史改写' : '自建'}</Badge>
            {!s.builtin && (picked ? <Pick name={'选择评测集 ' + s.id} checked={picked.includes(s.id)}
              onChange={on => pick(on ? [...picked, s.id] : picked.filter(id => id !== s.id))}/>
              : <DeleteButton compact resource="sets" items={[s]} askDelete={askDelete}/>)}
          </div></div>
        <h2 className="wrap-anywhere"><a href={'#/sets/' + s.id}>{s.title}</a></h2>
        <div className="meta mono wrap-anywhere">{s.id} · {s.key.slice(0, 8)}</div>
        <div className="set-counts mt-auto">
          {s.decisions > 0 && s.decisions < s.count && <div><strong>{s.count}</strong>题目</div>}
          {s.decisions < s.count && <div><strong>{s.count - s.decisions}</strong>完整对话</div>}
          {s.decisions > 0 && <div><strong>{s.decisions}</strong>下一步</div>}
          {s.pairs > 0 && <div><strong>{s.pairs}</strong>配对数</div>}</div>
        <div className="section-header"><Open href={'#/sets/' + s.id}>查看题目</Open><Launch small open={() => launch({ set: s.id })}/></div>
      </Card>)}
    </div>
    <Card className="flex-row items-center justify-between px-5"><div><h2><Boxes size={18}/>添加评测集</h2>
      <p>支持 JSON、JSONL 或题集目录。下载示例后，在文件所在目录执行 <code>{benchCli} add starter.json</code>。</p></div>
      <div className="row"><Button href="/starter.json" download="starter.json" icon={<Download size={15}/>}>下载示例</Button>
      <Button href="/guide.html#author" target="_blank" icon={<BookOpen size={15}/>}>出题手册</Button></div></Card>
  </>;
}
export function Dataset({ set, launch, hash, askDelete }) {
  const { id } = set;
  const { data, error } = useData('sets/' + id);
  if (!data) return <Loading error={error}/>;
  const view = tagView(data.cases, hash);
  function header(visible) {
    const ids = visible.length === data.cases.length ? undefined : visible.map(c => c.id);
    return <Title title={data.title} info={<>{count(data.cases.length)} 题 · <span className="mono">{data.id}</span>
      {set.pairs > 0 && <> · {count(set.pairs)} 对题</>}
      {set.pairs > 0 && <> · <a href="/guide.html#pairs" target="_blank" rel="noreferrer">配对与评分 ↗</a></>}</>}
      action={<div className="row">{!set.builtin && <DeleteButton resource="sets" items={[set]} askDelete={askDelete}/>}
        <Hint text="完整备份，保留题集编号、名称和所有题目"><Button href={'/api/sets/' + id} download={id + '.json'}>下载{ids && '全部'} JSON</Button></Hint>
        <Hint text="包含全部题目，每行一题，不含题集编号和名称。要导出部分题目，可用 show --tag 和 --jsonl。">
          <Button href={'/api/sets/' + id + '/cases.jsonl'} download={id + '.jsonl'}>下载{ids && '全部'} JSONL</Button>
        </Hint>
        <Launch count={ids?.length} open={() => launch({ set: id, ids })}/></div>}/>;
  }
  return <>
    <Back href="#/sets">评测集</Back>
    <CaseTable hash={hash} rows={view.ids ? data.cases.filter(c => view.ids.has(c.id)) : data.cases}
      base={'#/sets/' + id} renderTitle={header} view={view}/>
  </>;
}
