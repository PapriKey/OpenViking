// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { useState } from 'react';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { SquareTerminal } from 'lucide-react';
import { CasePicker, Choice, Overlay, Pick, Switcher } from './ui.jsx';
import { benchCli, Copy, useData } from './shared.jsx';

export default function Command({ initial, sets, close }) {
  const [id, setId] = useState(initial.set ?? sets[0]?.id);
  const [model, setModel] = useState(false);
  const set = sets.find((s) => s.id === id);
  const original = initial.run;
  const [layout, setLayout] = useState(original?.target.router?.layout ?? 'auto');
  const subset = original && original.set.key !== set?.key;
  const [cases, select] = useState(() => {
    if (initial.ids) return initial.ids;
    if (initial.id) return [initial.id];
    return subset ? original.cases.map(c => c.id) : [];
  });
  const [repeat, repeatTo] = useState(original?.repeat ?? 1);
  const [approvedRevision, approve] = useState(null);
  const confirmed = approvedRevision === set?.revision;
  const { data, error } = useData(set && 'sets/' + id + '?revision=' + set.revision);
  const chosen = data?.cases.filter((c) => !cases.length || cases.includes(c.id)) ?? [];
  const hasRouter = chosen.some(c => c.kind === 'conversation' || c.input?.profile === 'router');
  const hasHistory = chosen.some((c) => c.source.type === 'history');
  const n = Number(repeat);
  const validCount = n > 0 && Number.isSafeInteger(n);
  const missing = data && cases.length > chosen.length;
  const ready = data && !missing && validCount && (!model || !hasHistory || confirmed);
  const compare = model && original?.mode !== 'check' && original?.id && original.set.id === id;
  const command = [benchCli, model ? 'run' : 'check', id, '--target .', cases.length && '--case ' + cases.join(','),
    '--repeat ' + n, hasRouter && layout !== 'auto' && '--tools ' + layout,
    model && '--ark', model && hasHistory && '--allow-history', compare && '--compare ' + original.id,
    location.port && location.port !== '3950' && '--port ' + location.port, '--json'].filter(Boolean).join(' ');
  function changeCases(next) { select(next); approve(null); }
  return <Overlay close={close} title="生成运行命令">
    <div className="command">
      <p>在被测代码目录运行命令。实验在后台执行，浏览器可随时关闭。</p>
      <Switcher full name="运行方式" options={[{ value: 'check', label: '验证用例 · 无模型请求' }, { value: 'run', label: '使用方舟实测' }]}
        value={model ? 'run' : 'check'} onChange={(v) => setModel(v === 'run')}/>
      <div className="cmdgrid">
        <div className="field"><b>评测集</b><Choice full name="评测集" value={id} onChange={(v) => { setId(v); changeCases([]); }}
          options={sets.map((s) => ({ value: s.id, label: s.title }))}/></div>
        <label className="field"><b>每题运行次数</b><Input type="number" min={1} step={1} value={repeat}
          onChange={(e) => repeatTo(e.target.value)}/></label>
      </div>
      {hasRouter && <div className="field"><b>Router 工具</b>
        <Switcher full name="Router 工具" options={[{ value: 'auto', label: '沿用被测版本' },
          { value: 'split', label: '分立工具' }, { value: 'compact', label: '合并工具' }]}
          value={layout} onChange={setLayout}/>
      </div>}
      {data && <div className="field"><b>题目</b><CasePicker cases={data.cases} ids={cases} onChange={changeCases}/></div>}
      {!set || error || missing ? <Alert variant="destructive"><AlertTitle>{error || '原题已变更或删除，请重新选择。'}</AlertTitle></Alert>
        : !validCount ? <Alert variant="destructive"><AlertTitle>请输入大于零的整数。</AlertTitle></Alert>
        : data && <div className="callout"><b>{chosen.length} 题 × {n} 次，共执行 {chosen.length * n} 次</b>。
          {model ? '每次可能有多轮付费调用。请在终端设置 ARK_EP 和 ARK_API_KEY。' : '按参考动作验证题目，不计入模型表现。'}
          {subset && original.set.id === id && <p>按当前题集运行所选题目。与原实验版本不同的题目会从对照统计中排除。</p>}
          {model && hasHistory && <label className="consent"><Pick name="允许历史改写题" checked={confirmed} onChange={on => approve(on ? set.revision : null)}/>
            已核对历史改写题，允许将改写后的输入发给模型</label>}
        </div>}
      {ready && <div className="commandline"><SquareTerminal size={18}/><code>{command.split(' ').map((word, i) =>
        <span key={i}>{i > 0 && ' '}<span className="inline-block max-w-full">{word}</span></span>)}</code><Copy value={command}/></div>}
      <p>命令会返回实验编号和报告链接。进度查询示例 <code>{benchCli} status R001 --json</code></p>
    </div>
  </Overlay>;
}
