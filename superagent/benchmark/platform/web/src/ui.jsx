// Copyright (c) 2026 Beijing Volcano Engine Technology Co., Ltd.
// SPDX-License-Identifier: AGPL-3.0

import { useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Inbox, Search, X } from 'lucide-react';
import { flexRender, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import { Button as Action, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export function Button({ href, children, tone = 'normal', small = false, icon, ...rest }) {
  const variant = { normal: 'outline', primary: 'default', ghost: 'ghost', link: 'link', danger: 'destructive' }[tone];
  const size = children ? small ? 'sm' : 'default' : small ? 'icon-sm' : 'icon';
  if (href) return <a href={href} className={buttonVariants({ variant, size })} {...rest}>{icon}{children}</a>;
  return <Action variant={variant} size={size} {...rest}>{icon}{children}</Action>;
}
export function Hint({ children, text }) {
  if (!text) return children;
  return <Tooltip>
    <TooltipTrigger render={children} nativeButton={children.type === 'button'}/>
    <TooltipContent className="max-w-80 text-pretty leading-relaxed">{text}</TooltipContent>
  </Tooltip>;
}
export function Choice({ options, value, onChange, name, plain = false, full = false, disabled }) {
  return <Select items={options} value={value} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger className={plain ? 'max-w-full border-transparent px-1.5 hover:bg-muted' : full ? 'w-full min-w-0' : 'max-w-full'} aria-label={name}>
      <SelectValue className="min-w-0 truncate"/>
    </SelectTrigger>
    <SelectContent alignItemWithTrigger={false} className="w-auto min-w-(--anchor-width) max-w-lg">
      {options.map((v) => <SelectItem key={v.value} value={v.value} disabled={v.disabled}><span className="max-w-md truncate">{v.label}</span></SelectItem>)}
    </SelectContent>
  </Select>;
}
export function CasePicker({ cases, ids, onChange }) {
  const titles = new Map(cases.map((c) => [c.id, c.title]));
  const search = new Map(cases.map(c => [c.id, [c.title, c.id, ...Object.values(c.tags ?? {}).flat()].join(' ')]));
  return <Combobox multiple items={cases.map((c) => c.id)} value={ids}
    itemToStringLabel={(id) => search.get(id) ?? id} onValueChange={onChange}>
    <ComboboxInput aria-label="选择题目" placeholder={ids.length ? '添加其他题目' : '默认全部，可搜索并多选'}/>
    {!!ids.length && <div className="flex max-h-32 flex-wrap gap-1 overflow-auto">
      {ids.map((id) => <Action variant="secondary" size="xs" key={id} onClick={() => onChange(ids.filter((x) => x !== id))}>
        {titles.get(id) ?? id} <X/></Action>)}
      <Action size="xs" variant="link" onClick={() => onChange([])}>清空</Action>
    </div>}
    <ComboboxContent>
      <ComboboxEmpty>没有匹配的题目</ComboboxEmpty>
      <ComboboxList>{(id) => <ComboboxItem key={id} value={id}>
        <span>{titles.get(id)} <small className="font-mono text-muted-foreground">{id}</small></span>
      </ComboboxItem>}</ComboboxList>
    </ComboboxContent>
  </Combobox>;
}
export function Switcher({ name, options, value, onChange, line, full }) {
  return <Tabs value={value} onValueChange={onChange}>
    <TabsList aria-label={name} className={full ? 'w-full' : undefined} variant={line ? 'line' : 'default'}>
      {options.map((v) => <TabsTrigger key={v.value} value={v.value}>{v.label}</TabsTrigger>)}
    </TabsList>
  </Tabs>;
}
export function SearchBox({ value, onChange, placeholder }) {
  return <InputGroup className="w-52">
    <InputGroupInput value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)}/>
    <InputGroupAddon><Search/></InputGroupAddon>
    {value && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="清除搜索"
      onClick={() => onChange('')}><X/></InputGroupButton></InputGroupAddon>}
  </InputGroup>;
}
export function Overlay({ title, children, close, actions, variant = 'modal' }) {
  const onOpenChange = (v) => { if (!v) close(); };
  if (variant === 'modal') return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[94vh] overflow-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
      {children}
    </DialogContent>
  </Dialog>;
  return <Sheet open onOpenChange={onOpenChange}>
    <SheetContent className="gap-0 data-[side=right]:w-[var(--sheet-width)]! data-[side=right]:sm:max-w-full!"
      style={{ '--sheet-width': variant === 'pair' ? 'min(1340px,94vw)' : 'min(820px,90vw)' }}>
      <SheetHeader className="flex-row items-center justify-between border-b py-3 pr-14 pl-6">
        <SheetTitle className="truncate">{title}</SheetTitle>{actions}
      </SheetHeader>
      <div className="min-h-0 overflow-auto p-6 pt-4 wrap-anywhere">{children}</div>
    </SheetContent>
  </Sheet>;
}
export function Empty({ description, children }) {
  return <div className="flex flex-col items-center gap-3 p-12 text-sm text-muted-foreground"><Inbox size={26} strokeWidth={1.5}/>{description}{children}</div>;
}
export function Pick({ checked, name, onChange, disabled }) {
  return <Checkbox aria-label={name} checked={checked} onCheckedChange={onChange} disabled={disabled}/>;
}

// Pagination stays put when fresh progress arrives or a detail panel opens.
export function DataTable({ rows, columns, href, empty, pageSize = 60, name }) {
  const [pagination, setPage] = useState({ pageIndex: 0, pageSize });
  const index = Math.min(pagination.pageIndex, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const grid = useReactTable({ columns, data: rows, getRowId: (r) => r.id,
    state: { pagination: { pageSize, pageIndex: index } }, onPaginationChange: setPage,
    autoResetPageIndex: false, getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(), getPaginationRowModel: getPaginationRowModel() });
  return <>
    <Table className="bench-table table-fixed" aria-label={name}>
      <TableHeader>{grid.getHeaderGroups().map((g) => <TableRow key={g.id}>{g.headers.map(({ column, id, getContext }) => {
        const state = column.getIsSorted();
        const title = flexRender(column.columnDef.header, getContext());
        const Arrow = state === 'desc' ? ArrowDown : state === 'asc' ? ArrowUp : ArrowUpDown;
        return <TableHead key={id} className="first:pl-5" style={{ width: column.columnDef.meta?.width }}
          aria-sort={state ? (state === 'asc' ? 'ascending' : 'descending') : undefined}>{column.getCanSort()
          ? <button onClick={column.getToggleSortingHandler()}>{title}<Arrow size={13}/></button> : title}</TableHead>;
      })}</TableRow>)}</TableHeader>
      <TableBody>{grid.getRowModel().rows.map((r) => <TableRow className="cursor-pointer" key={r.id} onClick={(e) => {
        if (!e.target.closest('a,button,label,input,[role="checkbox"]') && !getSelection().toString()) location.hash = href(r.original);
      }}>{r.getVisibleCells().map((c) => <TableCell key={c.id} className="first:pl-5 py-2.5 whitespace-normal wrap-anywhere">{flexRender(c.column.columnDef.cell, c.getContext())}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
    {!rows.length && <Empty description={empty}/>}
    {rows.length > pageSize && <div className="flex items-center justify-end gap-2 border-t px-5 py-3 text-sm text-muted-foreground">
      <span>第 {index + 1} / {grid.getPageCount()} 页</span>
      <Button small icon={<ChevronLeft size={15}/>} aria-label="上一页" disabled={!grid.getCanPreviousPage()} onClick={() => grid.previousPage()}/>
      <Button small icon={<ChevronRight size={15}/>} aria-label="下一页" disabled={!grid.getCanNextPage()} onClick={() => grid.nextPage()}/>
    </div>}
  </>;
}
