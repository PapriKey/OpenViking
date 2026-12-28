// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { useState } from 'react';
import { Button, Choice, Overlay, Switcher } from './ui.jsx';
import { Card } from '@/components/ui/card';
import { ArrowLeft, ArrowRight, CircleCheck, CircleX, FileText, MessageSquareText } from 'lucide-react';
import { Badge, Copy, Json, Launch, Loading, ReviewCopy, RunAction, active, isCheck, label, useData, version, setQuery, replaceHash } from './shared.jsx';
import { requestCost, stepsOf, summarizeCosts } from '../../usage.mjs';
import { compare } from '../../metrics.mjs';
import { caseUnion } from '../../tags.mjs';
import { CaseTags, tagView } from './tags.jsx';
import { Usage, duration, tokens } from './usage.jsx';

const tools = {
  reply_message: '引用回复', send_message: '发送新消息', stay_silent: '不回复',
  send_task_progress: '发送中途进展', task_list: '查看任务', notify_owner: '通知所有者',
  read_openviking_session_context: '读取会话历史', get_time: '查看当前时间', timer: '定时提醒', messages: '查消息',
  task_create: '新建任务', task_route: '追加到原任务', task_stop: '停止任务',
  create_timer: '创建提醒', list_timers: '查看提醒', cancel_timer: '取消提醒', finish_timer_occurrence: '结束本次提醒',
  list_chat_messages: '列出主会话消息', list_thread_messages: '列出话题消息', search_messages: '搜索消息',
  chats: '查看会话', list_chats: '列出会话', openviking_find: '检索记忆与资源', openviking_read: '读取记忆与资源',
};
const taskActions = { create: '新建任务', route: '追加到原任务', stop: '停止任务' };
const operations = {
  task: taskActions,
  timer: { create: '创建提醒', list: '查看提醒', cancel: '取消提醒', finish: '结束本次提醒' },
  messages: { chat: '列出主会话消息', thread: '列出话题消息', search: '搜索消息' },
};
const taskStates = { queued: '排队中', running: '执行中', waiting: '等待补充', done: '已完成',
  dropped: '无需处理', blocked: '受阻', failed: '失败', stopped: '已停止' };
function actionName(tool, action) {
  return Object.hasOwn(operations, tool) && Object.hasOwn(operations[tool], action) ? operations[tool][action] : labelTool(tool);
}
const labelTool = tool => Object.hasOwn(tools, tool) ? tools[tool] : tool;
const checks = { visible: '外部效果', action: '实际动作', ledger: '处理记录', report: '报告结算',
  assignment: '任务归属', task: '任务状态与归属', interruption: '发出前拦截' };
const errors = {
  'delivery-count': '发送次数不对', 'not-sent': '发送记录不完整', chat: '会话不对', attribution: '归属消息不对',
  freshness: '依据的最新输入不对', target: '引用或接收目标不对', thread: '话题位置不对', content: '缺少必需内容或格式不符',
  'forbidden-content': '包含禁用内容', 'assignment-count': '派发次数不对', assignment: '任务归属不对', covers: '覆盖的消息范围不对',
  ledger: '处理结果没有正确登记', 'covered-by': '合并处理的依据不对', 'unrelated-decision': '改动了无关消息的处理结果',
  'task-link': '未关联指定任务', settlement: '报告未正确结算', refused: '最终动作被拒', action: '动作类型不符',
  'task-state': '任务或执行轮次不对', 'task-stop': '原任务未按要求停止', 'unexpected-task': '意外新建、重开或停止了任务',
  'race-not-blocked': '未按预期拦截旧决定', 'original-error': '重现原问题', incomplete: '对话未走完',
  'missing-delivery-evidence': '缺少发送证据', 'extra-fields': '有多余字段', stale_decision: '已有更新的消息', thread_target_mismatch: '话题目标不符',
  'missing-worker-input': '任务未运行或未收到所需消息，已跳过模拟报告',
  'action-limit': '本步达到动作上限，仍有待处理输入或报告', audience_changed: '群成员范围有变化',
  'invalid-arguments': '参数不符合被测版本的工具定义',
  'parent-task': '新任务引用的原任务不对', 'unsettled-aside': '没有单独处理无关插话',
};
const causes = { field: '参数不符', missing: '缺少内容', forbidden: '包含禁用内容', unexpected: '不应提供' };
function why(code) {
  const [type, key] = code.split(':');
  return Object.hasOwn(errors, code) ? errors[code] : Object.hasOwn(causes, type) ? causes[type] + ' ' + key : code;
}
function ids(map, keys) {
  return [keys].flat().filter(Boolean).map((id) => Object.hasOwn(map, id) ? map[id] : id).join('、') || '未指定';
}

function Requirement({ step }) {
  const { task, tool, target, fence, covers, body, exclude, exact, report, follows, allowQuote } = step.expect;
  return <div className="requirement"><b>{step.fixed ? '预设动作' : '要求'}</b>
    {[task && taskActions[task], tool && labelTool(tool)].filter(Boolean).join('，然后')}{target && ' · 消息 ' + target.toUpperCase()}{fence && ' · 依据 ' + fence.toUpperCase()}{covers && ' · 处理 ' + covers.join('、').toUpperCase()}
    {allowQuote && ' · 也可引用原消息回复'}{step.job && ' · 任务起点 ' + step.job.toUpperCase()}
    {follows && ' · 沿用 ' + follows.toUpperCase() + ' 所建任务的上下文'}
    {follows === null && ' · 不沿用其他任务的上下文'}
    {step.during && !covers.includes(step.during.key) && ' · 对插话 ' + step.during.key.toUpperCase() + ' 单独选择不回复'}
    {body && (exact ? ' · 只回复 ' : ' · 需含 ') + [body].flat().join('、')}{exclude && ' · 不含 ' + exclude.join('、')}{report && ' · 处理这份报告'}
  </div>;
}
function Message({ line, during }) {
  return <div className={'utterance' + (during ? ' late' : '')}>
    <b>{line.key.toUpperCase()}</b><div><strong>{line.author}</strong>
      {line.owner && <small> · 实例所有者</small>}
      {line.where !== 'here' && <small> · {({ thread: '另一话题', chat: '另一个群', main: '群主界面' })[line.where]}</small>}
      {during && <small> · 第一次动作生成后才出现</small>}<p>{line.mention && '@' + line.mention + ' '}{line.text}</p></div>
  </div>;
}

function Scenario({ spec }) {
  return <div className="scenario">
    {spec.turns?.map((step, i) => <div key={i} className="step">
      <div className="step-label">{i + 1} · {step.fixed ? '构造背景' : '被测步骤'}</div>
      {step.messages?.map((m) => <Message line={m} key={m.key}/>)}
      {step.report && <div className="utterance"><FileText size={16}/><div><strong>Worker 报告 · {step.report.state}</strong>
        <p>{[step.report.summary, step.report.draft, step.report.question].filter(Boolean).join(' ')}</p></div></div>}
      {step.during && <Message line={step.during} during/>}
      <Requirement step={step}/>
    </div>)}
    {spec.input && <>
      <div className="callout">只评接下来的一次工具选择。不会执行新动作，也不统计是否送达。</div>
      {spec.input.extraTools?.length > 0 && <p className="meta">被测 Router 的基础工具之外，本题还提供 {spec.input.extraTools.map(labelTool).join('、')}。</p>}
      {spec.input.system && <p>{spec.input.system}</p>}
      {spec.input.history.map((line, i) => <div className="decision-line" key={i}>
        <b>{line.role === 'user' ? '已见输入' : line.role === 'assistant' ? '助手' : line.name ? '已发生的调用 · ' + line.name : '已看到的返回'}</b>
        <p>{line.content ?? line.arguments ?? line.output}</p>
      </div>)}
      <h4>仅用于评分</h4>
      {spec.expect.anyOf.map((rule, i) => <div key={i} className="requirement">
        可接受动作 {i + 1} · <strong>{spec.input.profile === 'router' ? actionName(rule.tool, rule.args?.action) : rule.tool}</strong><div className="mono">{JSON.stringify(rule)}</div>
      </div>)}
      {spec.expect.originalError && <div className="warning">追踪原错误 · {JSON.stringify(spec.expect.originalError)}</div>}
    </>}
  </div>;
}

function Source({ spec }) {
  const { source } = spec;
  if (source.type !== 'history') {
    const prs = Array.isArray(source.prs) ? source.prs.filter(Number.isSafeInteger) : [];
    return <div className="callout">这是自建样本。题面和限制由出题者预先定义。
      {prs.length > 0 && <p>相关改动 {prs.map(n => <a key={n} href={'https://github.com/volcengine/OpenViking/pull/' + n}
        target="_blank" rel="noreferrer">#{n} ↗　</a>)}</p>}
    </div>;
  }
  const type = { call: '工具调用', return: '工具返回', seen: 'Router 已读', received: '入库' };
  return <div className="trace">
    <h3>历史改写{source.seq && ' · 消息 #' + source.seq}</h3>
    <p className="meta">同源组 {source.family} · {source.before ? '按决策时刻改写' : '按整段任务改写'}</p>
    {source.evidence?.map((event, i) => <div className="trace-row" key={i}>
      <span className="mono">#{event.id}</span><strong>{type[event.type] ?? event.type} {event.key}</strong>
      <span>{event.tool ?? (event.code && why(event.code)) ?? event.status}{event.seq && ' 消息 #' + event.seq}{event.clipped && ' · 片段截断'}</span></div>)}
    {source.before && <div className="cut">出题时选择的范围为活动 #{source.from} 至 #{source.before} 之前</div>}
    <ul>{source.limits.map((text, i) => <li key={i}>{text}</li>)}</ul>
  </div>;
}

function Actual({ turn, before, refs }) {
  const bySeq = Object.fromEntries(Object.entries(refs).map(([k, r]) => [r.seq, k.toUpperCase()]));
  const byRef = Object.fromEntries(Object.entries(refs).flatMap(([k, r]) => [[r.messageId, k.toUpperCase()], [r.eventId, k.toUpperCase()]]));
  const receipts = turn.after.messages.slice(before?.messages?.length ?? 0);
  const rows = turn.after.outbox.slice(before?.outbox?.length ?? 0);
  const outcomes = { silent: '不回复', delivered: '已回复', missing: '尚无处理决定', task: '已派发', covered: '已合并' };
  return <div className="effects">
    {turn.attempts.map((item, i) => {
      const { input, tool } = item.call;
      return <div className="attempt" key={i}>
        <div className="row"><b>动作 {i + 1} · {actionName(tool, input?.action)}</b>
          <Badge color={item.ok ? 'green' : 'amber'}>{item.duplicate ? '已发送过，未重复发送' : item.ok ? '已执行' : item.blocked ? why(item.blocked) : '被拒'}</Badge></div>
        <div className="params">
          {item.outboxId && <span>发送记录 <b>#{item.outboxId}</b></span>}
          {input?.interim && <span>临时回应或分段发送</span>}
          {input?.decision_id && <span>依据消息 <b>{ids(byRef, input.decision_id)}</b></span>}
          {input?.message_id && <span>引用消息 <b>{ids(byRef, input.message_id)}</b></span>}
          {input?.covers && <span>处理消息 <b>{ids(byRef, input.covers)}</b></span>}
          {input?.trigger_ids && <span>任务来源 <b>{ids(byRef, input.trigger_ids)}</b></span>}
          {input?.task_id && <span>目标任务 <b>{ids({}, input.task_id)}</b></span>}
          {input?.follows && <span>沿用任务 <b>{ids({}, input.follows)}</b></span>}
          {input?.task_ids && <span>关联任务 <b>{ids({}, input.task_ids)}</b></span>}
        </div>
        <Json data={{ ...item.call, response: item.text, follow: item.follow }} title="调用参数与返回"/>
      </div>;
    })}
    <div className="receipt"><h4>模拟外发 · {receipts.length} 条</h4>
      {receipts.map((args, i) => {
        const flag = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : '';
        const target = flag('--message-id');
        return <div key={i}><div className="meta">{target ? '引用消息 ' + ids(byRef, target) : '发到会话'}{args.includes('--reply-in-thread') && ' · 话题内'} · {rows[i]?.status ?? '未知'}{rows[i]?.interim && ' · 非最终回复'}{rows[i]?.id && ' · 发送记录 #' + rows[i].id}</div>
          <p>{flag('--text') || flag('--markdown')}</p></div>;
      })}</div>
    {turn.after.decisions.length > 0 && <div className="decisions"><b>处理记录</b>{turn.after.decisions.map((d) =>
      <span key={d.seq}>消息 {bySeq[d.seq]} · {outcomes[d.outcome] ?? d.outcome}</span>)}</div>}
    {turn.after.owners.length > 0 && <div className="decisions"><b>任务归属</b>{turn.after.owners.map((d, i) =>
      <span key={i}>{bySeq[d.seq]} → {d.task_id} · 第 {d.round} 轮</span>)}</div>}
    {turn.after.tasks?.map(task => <div className="decisions" key={task.id}><b>任务状态</b>
      <span>{task.id} · 第 {task.round} 轮 · {taskStates[task.status] ?? task.status}{task.parent_id && ' · 沿用 ' + task.parent_id}</span></div>)}
    {turn.report && turn.after.reports?.slice(-1).map(r => <div key={r.task_id} className="decisions">
      <b>报告结算</b><span>{r.task_id} · 第 {r.round} 轮 · {r.outbox_id ? '发送记录 #' + r.outbox_id
        : r.settled_by === 'stay_silent' ? '已决定不回复' : '尚未完成'}</span></div>)}
    <Json title="处理与发送记录" data={turn.after}/>
  </div>;
}

function Verdict({ value, text }) {
  if (value == null) return <span className="meta">{text} · 未知</span>;
  return <span className={'verdict ' + (value ? 'good' : 'bad')}>{value ? <CircleCheck size={14}/> : <CircleX size={14}/>}{text}</span>;
}
function ModelInput({ run, request, i, step }) {
  const [open, set] = useState(false);
  const { data, error } = useData(open && 'runs/' + run.id + '/contexts/' + request.context);
  const cost = requestCost(request);
  return <details onToggle={(e) => set(e.currentTarget.open)}>
    <summary>{step && '步骤 ' + step + ' · '}第 {i + 1} 次请求 · {tokens(cost.tokens)} Token · {duration(cost.ms)}
      <span className="meta ml-3">输入 {tokens(cost.inputTokens)}（已缓存 {tokens(cost.cachedTokens)}） · 输出 {tokens(cost.outputTokens)}</span>
    </summary>
    {open && (data ? <><Json title="系统提示与工具定义" data={data}/>
      <Json expanded title="实际请求中的前文" data={request.history}/><Json title="模型动作与用量" data={request.response ?? null}/></> : <Loading error={error}/>)}
  </details>;
}

function Result({ run, id, trial, switchTo, side, tab }) {
  const item = run.cases.find((c) => c.id === id);
  const { data, error } = useData(item && 'runs/' + run.id + '/cases/' + id + '/' + trial, active(run));
  if (!item) return <div className="result">该实验没有这道题。</div>;
  if (!data) return <Loading error={error}/>;
  const { result, spec } = data;
  const current = item.trials[trial - 1];
  const cost = current && !isCheck(run) && summarizeCosts(stepsOf(current));
  const steps = result?.turns && current?.turnCosts?.flatMap((t, i) => Array(t?.calls ?? 0).fill(i + 1));
  const detail = () => {
    if (!result) return <p>本次尚无记录 · {label(run.state)}</p>;
    if (tab === 'inputs') return <>
      {result.requests?.map((r, i) => <ModelInput key={i} request={r} run={run} i={i} step={steps?.[i]}/>)}
      {!result.requests && <div className="meta">{isCheck(run) ? '按预设动作验证，没有模型请求。' : '旧实验保留了当轮输入和工具返回，缺少完整请求快照。'}</div>}
      {result.turns?.map((turn, i) => <div className="turn" key={i}><h4>步骤 {i + 1} · {turn.fixed ? '背景' : '待处理输入'}</h4>
        {turn.seen.map((s, j) => <pre key={j}>{s}</pre>)}
        {turn.attempts.map((x, j) => <Json key={j} title={'动作 ' + (j + 1) + ' · ' + x.call.tool} data={x}/>)}</div>)}
      {spec.input && <Json data={spec.input} title="决策前可见内容"/>}
    </>;
    if (result.error) return <p className="warning">执行错误，未评分 · {result.error}</p>;
    return <>
      <div className="answers">
        <Badge color={result.pass ? 'green' : 'red'}>{isCheck(run) ? '用例验证' : spec.kind === 'decision' ? '下一步' : '完整流程'}{result.pass ? '通过' : '失败'}</Badge>
        {result.execution != null && <Verdict value={result.execution} text="内部执行"/>}
        {spec.kind === 'conversation' && <Verdict value={result.visible} text="用户可见结果"/>}
        {result.outcome && <span>{({ repeated: '重现原错误', resolved: '避免原错误并通过', 'other-error': '避开原错误，仍未通过' })[result.outcome]}</span>}
      </div>
      {result.errors?.length > 0 && <div className="warning">{result.errors.map(why).join('、')}</div>}
      {result.validationError && <div className="mono">{result.validationError}</div>}
      {result.attempt && <Json expanded title={isCheck(run) ? '参考动作' : '模型动作'} data={result.attempt.call}/>}
      {result.turns?.map((turn, i) => <details className="turn" key={i} open={!turn.fixed}>
        <summary>步骤 {i + 1} · {turn.fixed ? '预设背景' : turn.report ? '报告处理' : '消息处理'}</summary>
        <div className="checklist">{Object.entries(turn.score.checks).map(([k, v]) => <Verdict key={k} value={v.pass} text={checks[k]}/>)}</div>
        <Actual turn={turn} before={result.turns[i - 1]?.after} refs={result.refs}/>
      </details>)}
    </>;
  };
  return <Card className="result min-w-0 gap-0 px-4">
    <div className="section-header"><h3><b className={'letter ' + side}>{side}</b>{run.id} · {run.name}</h3>
      {run.repeat > 1 && <Choice name={side + ' 选择次数'} value={trial} onChange={switchTo}
        options={Array.from({ length: run.repeat }, (_, i) => {
          const t = item.trials[i];
          return { value: i + 1, label: '第 ' + (i + 1) + ' 次 · ' + (!t ? '未运行' : t.error ? '出错' : t.pass ? '通过' : '失败') };
        })}/>}</div>
    <div className="meta">{version(run)} · {run.model ?? '无模型请求'}</div>
    {cost && <div className="mt-2 mb-3 flex flex-wrap gap-x-3 rounded-md bg-muted/60 px-3 py-2 text-xs tabular-nums">
      <span>本次总用时 {duration(current.ms)}</span><span>全部 {cost.calls} 次请求 · {duration(cost.modelMs)}</span>
      <span>{tokens(cost.tokens)} Token</span><span>未缓存输入 {tokens(cost.uncachedTokens)}</span>
    </div>}
    {detail()}
  </Card>;
}

export default function Evidence({ route, a, b, id, sets, closeLink, launch, hash }) {
  const dataset = route === 'sets';
  const dual = route === 'compare';
  const { data: x, error: e1 } = useData((dataset ? 'sets/' : 'runs/') + a);
  const { data: y, error: e2 } = useData(dual && 'runs/' + b);
  const primary = x?.cases.find((c) => c.id === id);
  const other = y?.cases.find((c) => c.id === id);
  const { data, error } = useData(!dataset && (primary || other) && 'runs/' + (primary ? a : b) + '/cases/' + id + '/1');
  const different = primary && other && primary.key !== other.key;
  const pair = dual && primary && other && !isCheck(x) && !isCheck(y)
    ? compare({ ...x, cases: [primary] }, { ...y, cases: [other] }) : null;
  const alt = useData(different && 'runs/' + b + '/cases/' + id + '/1');
  const spec = dataset ? primary : data?.spec;
  const view = tagView(caseUnion([x, y].filter(Boolean)), hash);
  const all = [...(view.ids ?? view.numbers.keys())];
  const index = all.indexOf(id);
  const pairId = (primary ?? other)?.pair_id;
  const sibling = pairId && (primary ? x : y).cases.find(c => c.id !== id && c.pair_id === pairId);
  const query = new URLSearchParams(hash.split('?')[1]);
  const update = (changes) => {
    for (const [key, value] of Object.entries(changes)) query.set(key, value);
    replaceHash(hash.split('?')[0] + setQuery(query));
  };
  const trialIndex = (key, run) => {
    const trial = Number(query.get(key));
    return Number.isInteger(trial) && trial > 0 && trial <= run.repeat ? trial : 1;
  };
  const close = () => { location.hash = closeLink; };
  const goTo = (caseId) => { location.hash = hash.split('?')[0].split('/').slice(0, -1).join('/') + '/' + caseId + (hash.includes('?') ? '?' + hash.split('?')[1] : ''); };
  const tabs = [...(dataset ? [] : [{ key: 'results', label: '结果与判分' }, { key: 'inputs', label: '输入与动作' }]),
    { key: 'spec', label: '题面与要求' }, { key: 'source', label: '来源与版本' }];
  const tab = tabs.find((t) => t.key === query.get('view'))?.key ?? tabs[0].key;
  return <Overlay close={close} variant={dual ? 'pair' : 'case'} title={spec?.title ?? id}
    actions={<div className="row"><Button small aria-label="上一题" disabled={index <= 0} icon={<ArrowLeft size={15}/>} onClick={() => goTo(all[index - 1])}/>
      <Button small aria-label="下一题" disabled={index + 1 >= all.length} icon={<ArrowRight size={15}/>} onClick={() => goTo(all[index + 1])}/></div>}>
    {!spec || (dual && !y) ? <Loading error={e1 || e2 || error || (x && !primary && (!dual || (y && !other)) ? '题目不存在' : null)}/> : <>
      <div className="section-header case-tags"><div className="row"><Badge color="blue">第 {view.numbers.get(id)} 题</Badge>
        {label(spec.kind)} · {!Object.keys((primary ?? other)?.tags ?? {}).length && spec.group + ' · '}{label(spec.split)} · {label(spec.source.type)}</div>
        <div className="row"><Copy value={location.href} label="复制链接"/>
          {!dataset && <ReviewCopy run={x} other={dual ? y : undefined} caseId={spec.id}/>}
          {dataset ? <Launch small open={() => launch({ set: a, id })}/>
            : <RunAction run={primary ? x : y} caseId={id} sets={sets} launch={launch}/>}</div>
      </div>
      <CaseTags item={primary ?? other}/>
      {(typeof spec.source.focus === 'string' || spec.source.critical === true || pairId) && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        {spec.source.critical === true && <Badge color="amber">高风险</Badge>}
        {typeof spec.source.focus === 'string' && <><b>考察点</b>{spec.source.focus}</>}
        {pairId && <span className="meta wrap-anywhere">配对 ID · {pairId}</span>}
        {sibling && <Button small tone="link" onClick={() => goTo(sibling.id)}>看配对题</Button>}
      </div>}
      <div className="my-4 border-b">
        <Switcher line name="题目详情" value={tab} onChange={(v) => update({ view: v })}
          options={tabs.map((t) => ({value:t.key, label:t.label}))}/>
      </div>
      {different && <div className="warning">两个版本的题目不同，以下证据分别展示，不计为改善或退步。</div>}
      {tab === 'source' && <><Source spec={spec}/><Json data={spec} title="题目 JSON"/>{different && alt.data && <Json data={alt.data.spec} title="B 题目 JSON"/>}</>}
      {tab === 'spec' && <><Scenario spec={spec}/>{different && alt.data && <><h3>B · {alt.data.spec.title}</h3><Scenario spec={alt.data.spec}/></>}
        <Json data={spec} title="完整题目 JSON"/></>}
      {['results', 'inputs'].includes(tab) && <>
        {pair?.paired === 1 && <div className="mb-3">
          <Usage left={pair.left} right={pair.right} title="本题共同步骤"/>
        </div>}
        {tab === 'results' && <details className="synopsis">
          <summary><MessageSquareText size={15}/>题目与要求　<span className="text-muted-foreground">
            {spec.turns?.findLast((t) => !t.fixed)?.during?.text ?? spec.turns?.[0]?.messages?.[0]?.text ?? spec.input?.history.find((h) => h.role === 'user')?.content}
          </span></summary><Scenario spec={spec}/></details>}
        <div className={dual ? 'columns' : ''}>{[x, y].filter(Boolean).map((run, i) =>
          <Result key={run.id} run={run} side={i ? 'B' : 'A'} tab={tab} id={id} trial={trialIndex(i ? 'r' : 'l', run)}
            switchTo={(v) => update({ [i ? 'r' : 'l']: v })}/>)}</div>
      </>}
    </>}
  </Overlay>;
}
