// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

// Match a number as a complete value, including decimals and dotted
// versions. Keep decimal separators until after checking the boundaries.
export function hasFact(text, fact) {
  const clean = s => s.normalize('NFKC').replace(/[*`]/g, '').trim();
  const value = clean(fact).replace(/[。.!！]+$/u, '');
  const body = clean(text);
  if (!value) return body.includes(clean(fact));
  if (/^[+-]?\d+(?:\.\d+)*%?$/.test(value)) {
    const number = value.replace(/[.+]/g, '\\$&');
    return new RegExp('(?<![\\d+−-]|\\d[.,])' + number + '(?![\\d%]|\\.\\d|,\\d{3}\\b)').test(body);
  }
  const compact = s => s.replace(/\s+/gu, '').toLowerCase();
  return compact(body).includes(compact(value));
}
