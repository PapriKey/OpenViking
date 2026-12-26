// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { Button, Hint, Overlay } from './ui.jsx';
import { active, label, stamp } from './shared.jsx';

export function DeleteButton({ items, askDelete, compact = false, batch = false, resource = 'runs' }) {
  const sets = resource === 'sets';
  const busy = !sets && items.some(active);
  const title = sets ? '删除评测集' : '删除记录';
  const name = compact ? (sets ? '删除评测集 ' : '删除 ') + items[0].id
    : batch || items.length > 1 ? '删除所选 (' + items.length + ')' : title;
  const hint = busy ? '准备中或运行中的实验不能删除' : compact ? title : '';
  return <Hint text={hint}>
    <span className="inline-flex" onClick={e => e.stopPropagation()}>
      <Button tone={compact ? 'ghost' : batch ? 'danger' : 'normal'} small={compact} disabled={busy || !items.length} aria-label={name}
        className={batch ? undefined : 'text-muted-foreground hover:bg-rose-50 hover:text-rose-700'} icon={<Trash2 size={15}/>}
        onClick={() => askDelete({ resource, items })}>{!compact && name}</Button>
    </span>
  </Hint>;
}

function SetSelection({ items, runs }) {
  const ids = new Set(items.map(s => s.id));
  const related = runs.filter(r => ids.has(r.set.id));
  return <>
    <div className="max-h-56 divide-y overflow-auto rounded-lg border">
      {items.map(s => <div key={s.id} className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 wrap-anywhere">
          <b>{s.title}</b>
          <div className="meta"><span className="mono">{s.id}</span> · {s.count} 题</div>
        </div>
        <Button small href={'/api/sets/' + s.id} download={s.id + '.json'} icon={<Download/>}>下载 JSON</Button>
      </div>)}
    </div>
    <div className="space-y-2 text-sm leading-relaxed">
      <p>仅删除本机安装的副本。需要完整题集时，请先下载 JSON，之后可重新添加。</p>
      <p className="text-muted-foreground">
        {related.length > 0 && <>保留 <b className="text-foreground">{related.length} 条实验记录</b>及其题目和结果。</>}
        {related.some(active) && <>已启动的实验会继续。</>}原始文件和已导出的复审包不受影响。
      </p>
    </div>
  </>;
}

function RunSelection({ items, runs }) {
  const ids = new Set(items.map(r => r.id));
  const affected = runs.filter(r => ids.has(r.baseline) && !ids.has(r.id));
  return <>
    <div className="max-h-56 divide-y overflow-auto rounded-lg border">
      {items.map(r => <div key={r.id} className="flex items-center gap-3 px-3 py-2">
        <span className="mono">{r.id}</span><span className="min-w-0 flex-1 wrap-anywhere">{r.name}</span>
        <span className="meta shrink-0">{label(r.mode)} · {stamp(r.createdAt)}</span>
      </div>)}
    </div>
    <p className="leading-relaxed">将永久删除所选记录的题目快照、模型请求、运行明细和评分，相关链接会失效。保留评测集和已导出的复审包。</p>
    {affected.length > 0 && <p className="warning">{affected.map(r => r.id).join('、')} 使用了所选基线。删除后仍可查看这些实验，但无法再与原基线对照。</p>}
  </>;
}

export function DeleteDialog({ resource, items, runs, close, done, refresh }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sets = resource === 'sets';
  const title = sets ? (items.length === 1 ? '删除评测集？' : '删除 ' + items.length + ' 个评测集？')
    : items.length === 1 ? '删除实验记录 ' + items[0].id + '？' : '删除 ' + items.length + ' 条实验记录？';
  async function remove() {
    setBusy(true);
    try {
      const response = await fetch('/api/' + resource + '/delete', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(items.map(({ id, createdAt, revision }) => sets ? { id, revision } : { id, createdAt })),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error);
        refresh();
        return;
      }
      done(result.deleted);
    } catch {
      setError('未能确认删除结果，请刷新页面后核对。');
      refresh();
    } finally { setBusy(false); }
  }
  return <Overlay title={title} close={() => { if (!busy) close(); }}>
    {sets ? <SetSelection items={items} runs={runs}/> : <RunSelection items={items} runs={runs}/>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button disabled={busy} onClick={close}>{error ? '关闭' : '取消'}</Button>
      {!error && <Button tone="danger" disabled={busy} icon={<Trash2/>} onClick={remove}>{busy ? '正在删除…' : '永久删除'}</Button>}
    </div>
  </Overlay>;
}
