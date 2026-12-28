// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { useState } from 'react';
import { Check, ChevronDown, Tags } from 'lucide-react';
import { matchesTags, tagCounts, tagSelection } from '../../tags.mjs';
import { Button, Choice } from './ui.jsx';
import { InfoTip, replaceHash, setQuery } from './shared.jsx';

// The URL is the only selection state. Keep each case's original number even
// when the report, chart and list are calculated from a subset.
export function tagView(cases, hash) {
  const params = new URLSearchParams(hash.split('?')[1]);
  const selectors = params.getAll('tag');
  let selected;
  try { selected = tagSelection(selectors); }
  catch { selected = null; }
  const all = params.get('all-tags') === '1';
  const ids = selectors.length ? new Set(cases.filter(c => selected && matchesTags(c.tags, selected, all)).map(c => c.id)) : null;
  const groups = tagCounts(cases);
  const available = selected?.size ? tagCounts(cases, selected, all) : groups;
  const by = groups.has(params.get('by')) ? params.get('by') : groups.keys().next().value;
  const numbers = new Map(cases.map((c, i) => [c.id, i + 1]));
  const query = new URLSearchParams();
  for (const key of ['tag', 'all-tags', 'by']) for (const value of params.getAll(key)) query.append(key, value);
  function update({ tags = selectors, every = all, dimension = by } = {}) {
    const next = new URLSearchParams(params);
    next.delete('bucket');
    for (const key of ['tag', 'all-tags', 'by']) next.delete(key);
    for (const tag of tags) next.append('tag', tag);
    if (every && tags.length) next.set('all-tags', '1');
    if (dimension && dimension !== groups.keys().next().value) next.set('by', dimension);
    replaceHash(hash.split('?')[0] + setQuery(next));
  }
  function toggle(name, value) {
    const entry = name + '=' + value;
    const tags = selectors.includes(entry) ? selectors.filter(s => s !== entry) : [...selectors, entry];
    update({ tags });
  }
  return { cases, selected, ids, numbers, all, by, groups, available, suffix: setQuery(query), update, toggle };
}

function TagRow({ name, counts, view }) {
  const [expanded, expand] = useState(false);
  const active = view.selected?.get(name);
  const values = [...counts].sort((a, b) => b[1] - a[1]);
  const limit = 8;
  const shown = values.filter(([v], i) => expanded || i < limit || active?.has(v));
  return <div className="tag-row" role="group" aria-label={name}>
    <strong title={name}>{name}</strong>
    <div className="tag-options">
      {shown.map(([value]) => {
        const count = view.available.get(name).get(value);
        const on = active?.has(value) ?? false;
        return <button key={value} className="tag-option" title={value} aria-label={value + ' · ' + count + ' 题'}
          aria-pressed={on} disabled={!count && !on} onClick={() => view.toggle(name, value)}>
          {on && <Check size={12}/>}<span>{value}</span><small>{count}</small>
        </button>;
      })}
      {(expanded || shown.length < values.length) && <button className="tag-more" aria-expanded={expanded}
        onClick={() => expand(!expanded)}>{expanded ? '收起' : '另有 ' + (values.length - shown.length) + ' 项'}<ChevronDown size={13}/></button>}
    </div>
  </div>;
}

export function TagFilters({ view, dual = false }) {
  const { groups, cases, ids, all, selected } = view;
  if (!groups.size && !ids) return null;
  const filled = cases.filter(c => c.tagsFromSet).length;
  const missing = cases.filter(c => !Object.keys(c.tags ?? {}).length).length;
  const multiple = selected && [...selected.values()].some(values => values.size > 1);
  return <section className="tag-panel" aria-label="标签筛选">
    <div className="tag-header">
      <h2><Tags size={15}/>标签筛选 <span className="tag-total">{ids?.size ?? cases.length} / {cases.length} 题</span></h2>
      <InfoTip name="标签筛选说明">同一组默认选中任一项即可，不同组需同时满足。数字表示符合其他组条件的题数。同一题可能有多个标签，总分只计一次。
        {dual && '两次实验按同一组题号筛选。相同题号的标签以 A 为准，只有 B 包含的题取 B。'}</InfoTip>
      {dual && <span className="meta">同题按 A 的标签</span>}
      {filled > 0 && <span className="meta">按当前题集补标 {filled} 题</span>}
      {missing > 0 && <span className="meta">{missing} 题无标签</span>}
      <div className="row ml-auto">
        {(multiple || all) && <Choice name="同组标签匹配方式" value={all ? 'all' : 'any'}
          onChange={v => view.update({ every: v === 'all' })}
          options={[{ value: 'any', label: '同组满足任一项' }, { value: 'all', label: '同组全部满足' }]}/>}
        {ids && <Button tone="link" small onClick={() => view.update({ tags: [] })}>清除标签</Button>}
      </div>
    </div>
    {[...groups].map(([name, counts]) => <TagRow key={name} name={name} counts={counts} view={view}/>)}
    {ids?.size === 0 && <p className="warning">{selected ? '没有符合所选标签的题目。' : '链接里的标签格式无效。'}请清除标签后重新选择。</p>}
  </section>;
}

export function Dimension({ view }) {
  if (view.groups.size < 2) return view.by ?? '分类';
  return <Choice plain name="按标签分组" value={view.by} onChange={dimension => view.update({ dimension })}
    options={[...view.groups.keys()].map(name => ({ value: name, label: name }))}/>;
}

export function CaseTags({ item }) {
  const groups = Object.entries(item.tags ?? {});
  if (!groups.length) return null;
  return <div className="case-labels">
    {groups.map(([name, values]) => <div key={name}><b>{name}</b>{values.map(value => <span key={value}>{value}</span>)}</div>)}
    {item.tagsFromSet && <span className="meta">标签取自当前题集，题目内容与本次实验一致。</span>}
  </div>;
}
