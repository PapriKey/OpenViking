// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { BarChart, Bar, CartesianGrid, LabelList, Rectangle, XAxis, YAxis } from 'recharts';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { frac, percent } from './shared.jsx';

const rate = (v) => v.n ? 100 * v.yes / v.n : null;

function Popup({ active, payload, dual }) {
  const group = payload?.[0]?.payload;
  if (!active || !group) return null;
  return <div className="chart-tip">
    <b>{group.name}</b>
    {(dual ? ['left', 'right'] : ['left']).map((key, i) => <div key={key}>
      <i className={dual && i === 0 ? 'dot-a' : 'dot-b'}/>{dual ? (i ? 'B' : 'A') : '通过'}
      <span>{frac(group[key])}</span><strong>{percent(group[key])}</strong>
    </div>)}
  </div>;
}

export default function Groups({ categories, choose, dual }) {
  const data = categories.map((c) => ({ ...c, name: c.group, a: rate(c.left), b: rate(c.right),
    aLabel: frac(c.left), bLabel: frac(c.right) }));
  const name = data.map((d) => d.name + ' ' + d.aLabel + (dual ? ' → ' + d.bLabel : '')).join('，');
  const click = ({ activeTooltipIndex }) => {
    const entry = data[activeTooltipIndex];
    if (entry) choose(entry.group);
  };
  return <div className="chart-body">
    <ChartContainer className="w-full" style={{height: Math.max(208, categories.length * 32 + 26)}}
      config={{ a: { color: dual ? 'var(--chart-1)' : 'var(--chart-2)' }, b: { color: 'var(--chart-2)' } }}>
      <BarChart data={data} layout="vertical" aria-label={name} barGap={3} margin={{ top: 0, bottom: 0, left: 0, right: 44 }}
        onClick={click} onKeyDown={(e) => { if (e.key === 'Enter') click(e); }}>
        <CartesianGrid horizontal={false} strokeDasharray="3 4" stroke="#e4e4e9"/>
        <XAxis type="number" axisLine={false} tickLine={false} tick={{ fill: '#777784', fontSize: 11 }}
          domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => v + '%'} height={23}/>
        <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tickMargin={12}
          tick={{ fill: '#4c4d5c', fontSize: 12 }} tickFormatter={(v) => v.length > 10 ? v.slice(0, 9) + '…' : v}
          width={Math.min(136, Math.max(80, ...data.map(d => 14 + d.name.length * 12)))} interval={0}/>
        <ChartTooltip cursor={{ fill: '#f6f6fb' }} isAnimationActive={false} content={<Popup dual={dual}/>}/>
        {/* An explicit shape keeps zero-width bars in LabelList, so 0/N stays visible. */}
        {(dual ? ['a', 'b'] : ['a']).map((key) => <Bar key={key} dataKey={key} isAnimationActive={false}
          shape={<Rectangle radius={[0, 3, 3, 0]}/>} maxBarSize={dual ? 9 : 15} fill={'var(--color-' + key + ')'}>
          <LabelList dataKey={key + 'Label'} position="right" offset={6} fill="#525264" fontSize={11}/>
        </Bar>)}
      </BarChart>
    </ChartContainer>
  </div>;
}
