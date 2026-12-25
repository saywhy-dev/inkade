import { computeUtf8ByteLength, countBpeTokens, truncateToTokenBudget } from "./token-counting.ts";

export type BudgetedItemStatus = "included" | "truncated" | "omitted";
export type BudgetTruncationReason = "none" | "token_budget" | "utf8_byte_budget" | "token_and_utf8_byte_budget";

export interface BudgetedDocumentItem<T = unknown> { readonly prefix?: string | undefined; readonly content: string; readonly suffix?: string | undefined; readonly estimatedTokens?: number | undefined; readonly meta?: T | undefined; }
export interface SettleBudgetedDocumentOptions<T = unknown> { readonly tokenBudget: number; readonly maxUtf8Bytes?: number | undefined; readonly header?: string | undefined; readonly footer?: string | undefined; readonly emptyText?: string | undefined; readonly separator?: string | undefined; readonly items: readonly BudgetedDocumentItem<T>[]; readonly maxItemTokens?: number | undefined; readonly truncationSuffix?: string | undefined; readonly selection?: "sequential" | "drop_from_start" | undefined; readonly stopOnOmission?: boolean | undefined; }
export interface SettledBudgetedItem<T = unknown> { readonly index: number; readonly status: BudgetedItemStatus; readonly tokens: number; readonly text: string; readonly content: string; readonly meta?: T | undefined; }
export interface SettledBudgetedDocument<T = unknown> { readonly renderedText: string; readonly totalTokens: number; readonly totalUtf8Bytes: number; readonly tokenBudget: number; readonly maxUtf8Bytes: number | undefined; readonly items: readonly SettledBudgetedItem<T>[]; readonly truncationReason: BudgetTruncationReason; }

interface WorkingItem<T> { readonly source: BudgetedDocumentItem<T>; readonly index: number; status: BudgetedItemStatus; content: string; text: string; }
interface Cfg { tokenBudget: number; byteLimit: number | undefined; header: string; footer: string; emptyText: string; separator: string; marker: string; maxItemTokens: number | undefined; selection: "sequential" | "drop_from_start"; stopOnOmission: boolean; }
interface State { hitToken: boolean; hitByte: boolean; }
interface Doc { renderedText: string; totalTokens: number; totalUtf8Bytes: number; }

function shrinkText(raw: string, tokenCap: number, byteCap: number | undefined, marker: string): { content: string; truncated: boolean } {
  const fits = (v: string): boolean => countBpeTokens(v) <= tokenCap && (byteCap === undefined || computeUtf8ByteLength(v) <= byteCap);
  if (fits(raw)) return { content: raw, truncated: false };
  if (!raw || tokenCap <= 0 || (byteCap !== undefined && byteCap <= 0)) return { content: "", truncated: raw.length > 0 };
  const mt = countBpeTokens(marker), mb = computeUtf8ByteLength(marker);
  if (mt > tokenCap || (byteCap !== undefined && mb > byteCap)) return { content: "", truncated: true };
  let tLimit = Math.max(0, tokenCap - mt), bLimit = byteCap === undefined ? undefined : Math.max(0, byteCap - mb);
  let out = truncateToTokenBudget(raw, tLimit, bLimit);
  for (let guard = 0; out && guard < 64; guard += 1) {
    const candidate = `${out}${marker}`;
    if (fits(candidate)) return { content: candidate, truncated: true };
    const tOver = Math.max(1, countBpeTokens(candidate) - tokenCap);
    const bOver = byteCap === undefined ? 0 : Math.max(0, computeUtf8ByteLength(candidate) - byteCap);
    tLimit = Math.max(0, countBpeTokens(out) - tOver);
    if (bLimit !== undefined) bLimit = Math.max(0, bLimit - Math.max(1, bOver));
    const next = truncateToTokenBudget(out, tLimit, bLimit);
    if (next === out) break;
    out = next;
  }
  return { content: "", truncated: true };
}

function buildConfig<T>(o: SettleBudgetedDocumentOptions<T>): Cfg {
  const footer = o.footer ?? "";
  return { tokenBudget: Math.max(0, Math.floor(o.tokenBudget)), byteLimit: o.maxUtf8Bytes === undefined ? undefined : Math.max(0, Math.floor(o.maxUtf8Bytes)), header: o.header ?? "", footer, emptyText: o.emptyText ?? footer, separator: o.separator ?? "", marker: o.truncationSuffix ?? "", maxItemTokens: o.maxItemTokens === undefined ? undefined : Math.max(0, Math.floor(o.maxItemTokens)), selection: o.selection ?? "sequential", stopOnOmission: o.stopOnOmission === true };
}
function renderDocument<T>(cfg: Cfg, list: readonly WorkingItem<T>[]): string {
  return list.length === 0 ? `${cfg.header}${cfg.emptyText}` : `${cfg.header}${list.map((item) => item.text).join(cfg.separator)}${cfg.footer}`;
}
function measureDocument<T>(cfg: Cfg, list: readonly WorkingItem<T>[]): Doc {
  const renderedText = renderDocument(cfg, list);
  return { renderedText, totalTokens: countBpeTokens(renderedText), totalUtf8Bytes: computeUtf8ByteLength(renderedText) };
}
function overBudget(doc: Doc, cfg: Cfg): boolean {
  return doc.totalTokens > cfg.tokenBudget || (cfg.byteLimit !== undefined && doc.totalUtf8Bytes > cfg.byteLimit);
}
function noteTruncation(state: State, raw: string, tc: number, bc: number | undefined): void {
  if (countBpeTokens(raw) > tc) state.hitToken = true;
  if (bc !== undefined && computeUtf8ByteLength(raw) > bc) state.hitByte = true;
  if (!state.hitToken && !state.hitByte) state.hitToken = true;
}

function fitSequential<T>(working: readonly WorkingItem<T>[], cfg: Cfg, state: State): WorkingItem<T>[] {
  const active: WorkingItem<T>[] = [];
  const headerTokens = countBpeTokens(cfg.header), headerBytes = computeUtf8ByteLength(cfg.header);
  if (headerTokens > cfg.tokenBudget) state.hitToken = true;
  if (cfg.byteLimit !== undefined && headerBytes > cfg.byteLimit) state.hitByte = true;
  let usedTokens = headerTokens, usedBytes = headerBytes;
  const footerTokens = countBpeTokens(cfg.footer), footerBytes = computeUtf8ByteLength(cfg.footer);
  for (let idx = 0; idx < working.length; idx += 1) {
    const item = working[idx]!, prefix = item.source.prefix ?? "", suffix = item.source.suffix ?? "";
    const wrapper = `${prefix}${suffix}`, hasSep = active.length > 0, sep = hasSep ? cfg.separator : "";
    const sepTokens = hasSep ? countBpeTokens(sep) : 0, sepBytes = hasSep ? computeUtf8ByteLength(sep) : 0;
    const wt = countBpeTokens(wrapper), wb = computeUtf8ByteLength(wrapper);
    let tokenCap = cfg.tokenBudget - usedTokens - sepTokens - footerTokens;
    const byteCap = cfg.byteLimit === undefined ? undefined : cfg.byteLimit - usedBytes - sepBytes - footerBytes;
    if (cfg.maxItemTokens !== undefined) tokenCap = Math.min(tokenCap, cfg.maxItemTokens);
    let omit = tokenCap < wt || (byteCap !== undefined && byteCap < wb);
    if (omit) {
      if (tokenCap < wt) state.hitToken = true;
      if (byteCap !== undefined && byteCap < wb) state.hitByte = true;
    } else {
      const cCap = tokenCap - wt, cbCap = byteCap === undefined ? undefined : byteCap - wb;
      const fitted = shrinkText(item.source.content, cCap, cbCap, cfg.marker);
      if (fitted.truncated) noteTruncation(state, item.source.content, cCap, cbCap);
      if (fitted.content.length === 0 && item.source.content.length > 0) { omit = true; state.hitToken = true; }
      else {
        item.content = fitted.content; item.status = fitted.truncated ? "truncated" : "included";
        item.text = `${prefix}${fitted.content}${suffix}`; active.push(item);
        usedTokens += sepTokens + countBpeTokens(item.text); usedBytes += sepBytes + computeUtf8ByteLength(item.text);
      }
    }
    if (omit) {
      item.status = "omitted";
      if (cfg.stopOnOmission) {
        for (let rest = idx + 1; rest < working.length; rest += 1) working[rest]!.status = "omitted";
        break;
      }
    }
  }
  return active;
}

function fitDropFromStart<T>(working: readonly WorkingItem<T>[], cfg: Cfg, state: State): WorkingItem<T>[] {
  const itemLimit = cfg.maxItemTokens === undefined ? cfg.tokenBudget : Math.min(cfg.tokenBudget, cfg.maxItemTokens);
  for (const item of working) {
    const prefix = item.source.prefix ?? "", suffix = item.source.suffix ?? "", wrapper = `${prefix}${suffix}`;
    const wt = countBpeTokens(wrapper), wb = computeUtf8ByteLength(wrapper);
    if (wt > itemLimit || (cfg.byteLimit !== undefined && wb > cfg.byteLimit)) {
      if (wt > itemLimit) state.hitToken = true;
      if (cfg.byteLimit !== undefined && wb > cfg.byteLimit) state.hitByte = true;
      continue;
    }
    const cCap = itemLimit - wt, cbCap = cfg.byteLimit === undefined ? undefined : cfg.byteLimit - wb;
    const fitted = shrinkText(item.source.content, cCap, cbCap, cfg.marker);
    if (fitted.truncated) noteTruncation(state, item.source.content, cCap, cbCap);
    item.content = fitted.content; item.status = fitted.truncated ? "truncated" : "included";
    item.text = `${prefix}${fitted.content}${suffix}`;
  }
  return working.filter((item) => item.status !== "omitted");
}

function shrinkActiveTarget<T>(active: WorkingItem<T>[], target: WorkingItem<T>, cfg: Cfg, current: Doc): WorkingItem<T>[] {
  const content = target.content;
  const base = cfg.marker && content.endsWith(cfg.marker) ? content.slice(0, -cfg.marker.length) : content;
  if (!base) { target.status = "omitted"; target.text = ""; return active.filter((item) => item !== target); }
  const tokenOver = Math.max(1, current.totalTokens - cfg.tokenBudget);
  const byteOver = cfg.byteLimit === undefined ? 0 : Math.max(0, current.totalUtf8Bytes - cfg.byteLimit);
  const bCap = cfg.byteLimit === undefined ? undefined : Math.max(0, computeUtf8ByteLength(base) - Math.max(1, byteOver));
  const fitted = shrinkText(base, Math.max(0, countBpeTokens(base) - tokenOver), bCap, cfg.marker);
  if (fitted.content.length > 0 && fitted.content !== content) {
    target.content = fitted.content; target.status = "truncated";
    target.text = `${target.source.prefix ?? ""}${fitted.content}${target.source.suffix ?? ""}`;
    return active;
  }
  target.status = "omitted"; target.content = ""; target.text = "";
  return active.filter((item) => item !== target);
}

function tightenActive<T>(initial: WorkingItem<T>[], cfg: Cfg, state: State): WorkingItem<T>[] {
  let active = initial;
  let current = measureDocument(cfg, active);
  for (let guard = 0; overBudget(current, cfg) && guard < 1024; guard += 1) {
    if (current.totalTokens > cfg.tokenBudget) state.hitToken = true;
    if (cfg.byteLimit !== undefined && current.totalUtf8Bytes > cfg.byteLimit) state.hitByte = true;
    const target = cfg.selection === "drop_from_start" ? active[0] : active[active.length - 1];
    if (!target) break;
    if (cfg.selection === "drop_from_start" && active.length > 1) {
      target.status = "omitted"; target.text = ""; active.shift();
    } else {
      active = shrinkActiveTarget(active, target, cfg, current);
    }
    current = measureDocument(cfg, active);
  }
  return active;
}

function assignItemTokens<T>(active: readonly WorkingItem<T>[], cfg: Cfg, totalTokens: number): Map<number, number> {
  const tokensByIndex = new Map<number, number>();
  let cursor = cfg.header, first = true;
  for (const item of active) {
    if (!first) cursor += cfg.separator;
    const startTokens = countBpeTokens(cursor);
    cursor += item.text;
    tokensByIndex.set(item.index, Math.max(0, countBpeTokens(cursor) - startTokens));
    first = false;
  }
  let excess = [...tokensByIndex.values()].reduce((sum, value) => sum + value, 0) - totalTokens;
  for (let i = active.length - 1; i >= 0 && excess > 0; i -= 1) {
    const index = active[i]!.index, current = tokensByIndex.get(index) ?? 0, cut = Math.min(current, excess);
    tokensByIndex.set(index, current - cut); excess -= cut;
  }
  return tokensByIndex;
}

function resolveTruncationReason(state: State): BudgetTruncationReason {
  if (state.hitToken && state.hitByte) return "token_and_utf8_byte_budget";
  if (state.hitToken) return "token_budget";
  if (state.hitByte) return "utf8_byte_budget";
  return "none";
}

export function settleBudgetedDocument<T = unknown>(options: SettleBudgetedDocumentOptions<T>): SettledBudgetedDocument<T> {
  const cfg = buildConfig(options);
  const state: State = { hitToken: false, hitByte: false };
  const working: WorkingItem<T>[] = options.items.map((item, index) => ({ source: item, index, status: "omitted", content: "", text: "" }));
  let active = cfg.selection === "sequential" ? fitSequential(working, cfg, state) : fitDropFromStart(working, cfg, state);
  active = tightenActive(active, cfg, state);
  let current = measureDocument(cfg, active);
  if (overBudget(current, cfg)) {
    for (const item of active) { item.status = "omitted"; item.text = ""; }
    active = [];
    const hardText = shrinkText(renderDocument(cfg, active), cfg.tokenBudget, cfg.byteLimit, "").content;
    current = { renderedText: hardText, totalTokens: countBpeTokens(hardText), totalUtf8Bytes: computeUtf8ByteLength(hardText) };
  }
  const tokensByIndex = assignItemTokens(active, cfg, current.totalTokens);
  const items: SettledBudgetedItem<T>[] = working.map((item) => {
    const included = item.status !== "omitted";
    return { index: item.index, status: item.status, tokens: included ? (tokensByIndex.get(item.index) ?? 0) : 0, text: included ? item.text : "", content: included ? item.content : "", ...(item.source.meta !== undefined ? { meta: item.source.meta } : {}) };
  });
  return { renderedText: current.renderedText, totalTokens: current.totalTokens, totalUtf8Bytes: current.totalUtf8Bytes, tokenBudget: cfg.tokenBudget, maxUtf8Bytes: cfg.byteLimit, items, truncationReason: resolveTruncationReason(state) };
}

export class TokenBudgetLedger<T = unknown> {
  private readonly options: SettleBudgetedDocumentOptions<T>;
  constructor(options: SettleBudgetedDocumentOptions<T>) { this.options = options; }
  settle(): SettledBudgetedDocument<T> { return settleBudgetedDocument(this.options); }
}
