// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { useEffect, useState, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BookOpen, GitCompareArrows, Layers3, Activity, ArrowUpRight } from 'lucide-react';
import { useData, defaultPair, isCheck, linkFor, Loading, replaceHash, setQuery } from './shared.jsx';
import { DeleteDialog } from './delete.jsx';
import { Button, Empty } from './ui.jsx';
import { Home, Sets, Dataset } from './home.jsx';
import { Comparison, Report } from './results.jsx';
import Command from './command.jsx';
import './style.css';

const Evidence = lazy(() => import('./evidence.jsx'));

function Screen() {
  const [hash, setHash] = useState(location.hash);
  const [command, launch] = useState(null);
  const [deleting, askDelete] = useState(null);
  const [notice, setNotice] = useState('');
  const { data, error, refresh } = useData('index', true);
  const [route, a, b, c] = hash.split('?')[0].replace(/^#\/?/, '').split('/');
  const current = route || 'runs';
  const focus = current === 'compare' ? c : b;
  const query = new URLSearchParams(hash.split('?')[1]);
  for (const key of ['l', 'r', 'view']) query.delete(key);
  const pair = defaultPair(data?.runs ?? [], query.get('pair'));
  const referenced = current === 'compare' ? [a, b] : current === 'runs' ? [a] : [];
  const missing = data && referenced.find(id => id && !data.runs.some(r => r.id === id));
  const dataset = current === 'sets' && a && data?.sets.find(s => s.id === a);
  const missingSet = current === 'sets' && a && data && !dataset;
  function deleted(ids) {
    const sets = deleting.resource === 'sets';
    if (sets) {
      if (a) replaceHash('#/sets');
    } else if (a) replaceHash(isCheck(deleting.items[0]) ? '#/?tab=check' : '#/');
    else if (query.has('pair')) {
      const paired = data.runs.find(r => r.id === query.get('pair'));
      if (ids.includes(paired?.id) || ids.includes(paired?.baseline)) {
        query.delete('pair');
        replaceHash('#/' + setQuery(query));
      }
    }
    askDelete(null);
    setNotice(ids.length === 1 ? '已删除' + (sets ? '评测集 ' : ' ') + ids[0]
      : '已删除 ' + ids.length + (sets ? ' 个评测集' : ' 条实验记录'));
    refresh();
  }
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(timer);
  }, [notice]);
  const nav = [
    ['runs', '实验记录', '#/', Activity],
    ['compare', '实验对照', pair[0] ? linkFor(...pair) : '#/compare', GitCompareArrows],
    ['sets', '评测集', '#/sets', Layers3],
  ];
  useEffect(() => {
    const onHash = () => { setHash(location.hash); launch(null); askDelete(null); };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    document.title = (focus || nav.find((n) => n[0] === current)?.[1] || '实验') + ' · OVSA Bench';
  }, [hash]);
  useEffect(() => { window.scrollTo(0, 0); }, [current, a, current === 'compare' ? b : null]);
  function content() {
    if (!data) return <Loading error={error}/>;
    if (missing) return <Loading error={'实验记录 ' + missing + ' 已删除或不存在。'}/>;
    if (missingSet) return <Empty description={'评测集 ' + a + ' 已删除或不存在。'}>
      <Button href="#/sets">返回评测集</Button>
    </Empty>;
    const props = { ...data, launch, hash, pair, askDelete };
    if (current === 'runs') return a ? <Report {...props} id={a}/> : <Home {...props}/>;
    if (current === 'sets') return a ? <Dataset key={dataset.revision} {...props} set={dataset}/>
      : <Sets key={data.sets.map(s => s.revision).join()} {...props}/>;
    if (current === 'compare') return <Comparison {...props} left={a || pair[0]} right={b || pair[1]}/>;
    return <Loading error="链接无效"/>;
  }
  const base = hash.split('?')[0].split('/').slice(0, -1).join('/');
  return <>
    <header className="top"><div className="wrap topbar">
      <a className="brand" href="#/"><img width="28" height="28" src="/mark.svg" alt=""/><span>OVSA <em>Bench</em></span></a>
      <nav>{nav.map(([key, name, href, Icon]) => <a key={key} className={current === key ? 'selected' : ''} href={href}
        aria-current={current === key ? 'page' : undefined}><Icon size={16}/>{name}</a>)}</nav>
      <div className="tools"><span className="local"><i/> 本机运行</span>
        <a href="/guide.html#agent" target="_blank" rel="noreferrer">AI 操作指南<ArrowUpRight size={14}/></a>
        <a href="/guide.html" target="_blank" rel="noreferrer"><BookOpen size={16}/>使用手册<ArrowUpRight size={14}/></a></div>
    </div></header>
    <main className="wrap">{content()}</main>
    {focus && data && !missing && !missingSet && <Suspense fallback={<div className="loadingbar"/>}><Evidence key={base + focus + (dataset?.revision ?? '')} route={current} a={a} b={b}
      id={focus} sets={data.sets} closeLink={base + setQuery(query)} launch={launch} hash={hash}/></Suspense>}
    {command && data && !missing && !missingSet && <Command initial={command} sets={data.sets} close={() => launch(null)}/>}
    {deleting && data && <DeleteDialog {...deleting} runs={data.runs} close={() => askDelete(null)} done={deleted} refresh={refresh}/>}
    {notice && <div role="status" className="fixed bottom-6 left-1/2 z-40 -translate-x-1/2 rounded-lg bg-foreground px-4 py-2 text-sm text-background shadow-lg">{notice}</div>}
  </>;
}
createRoot(document.getElementById('root')).render(<TooltipProvider delay={260}><Screen/></TooltipProvider>);
