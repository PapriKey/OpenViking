// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { dataset } from '../platform/dataset.mjs';

// Small synthetic inputs for the harness, independent of installed datasets.
export function scenario(...turns) {
  return dataset({ version: 1, id: 'test-suite', title: 'Test',
    cases: [{ id: 'fixture-case', channel: 'thread', turns }] }).cases[0];
}

export const create = {
  messages: [{ key: 'a', text: '机器人，后台核对测试数据' }],
  expect: { task: 'create', target: 'a' },
};
export const aside = {
  messages: [{ key: 'b', text: '补充说明，不用答复' }],
  expect: { tool: 'stay_silent', covers: ['b'] },
};
export const reply = (target, fence = target) => ({
  report: { state: 'done', summary: '核对完毕', draft: '共 3 行' },
  expect: { tool: 'reply_message', target, fence, body: '3' },
});

export const quietStop = scenario(create, {
  messages: [{ key: 'b', text: '机器人，终止核对，无需回复' }],
  expect: { task: 'stop', tool: 'stay_silent', covers: ['b'] },
});
export const lateCancel = scenario({ ...create, fixed: true }, { ...aside, fixed: true }, {
  report: { state: 'done', summary: '核对完毕', draft: '结果已备好' },
  during: { key: 'c', text: '机器人，取消发送' },
  expect: { tool: 'stay_silent', covers: ['a', 'c'] },
});
