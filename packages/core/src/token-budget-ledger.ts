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
interface FittedItem { readonly omit: boolean; readonly content: string; readonly text: string; readonly truncated: boolean; readonly hitToken: boolean; readonly hitByte: boolean; }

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
    const tOver = Math.max(0, countBpeTokens(candidate) - tokenCap);
    const bOver = byteCap === undefined ? 0 : Math.max(0, computeUtf8ByteLength(candidate) - byteCap);
    if (tOver > 0) tLimit = Math.max(0, countBpeTokens(out) - tOver);
    if (bOver > 0 && bLimit !== undefined) bLimit = Math.max(0, bLimit - bOver);
    const next = truncateToTokenBudget(out, tLimit, bLimit);
    if (next === out) break;
    out = next;
  }
  return { content: "", truncated: true };
}

/**
 * Fits a single item within `tokenCap` and optional `byteCap` by measuring the full assembled
 * `${prefix}${content}${suffix}` text and tightening the content budget iteratively whenever
 * cross-boundary BPE re-tokenization (e.g. splitting `\n\n`) causes an overrun.
 */
function fitItemWithinCap<T>(source: BudgetedDocumentItem<T>, tokenCap: number, byteCap: number | undefined, marker: string): FittedItem {
  const prefix = source.prefix ?? "", suffix = source.suffix ?? "", fullText = `${prefix}${source.content}${suffix}`;
  const tokenExceeded = countBpeTokens(fullText) > tokenCap;
  const byteExceeded = byteCap !== undefined && computeUtf8ByteLength(fullText) > byteCap;
  if (!tokenExceeded && !byteExceeded) return { omit: false, content: source.content, text: fullText, truncated: false, hitToken: false, hitByte: false };
  if (!source.content) return { omit: true, content: "", text: "", truncated: false, hitToken: tokenExceeded, hitByte: byteExceeded };
  const wrapper = `${prefix}${suffix}`, wt = countBpeTokens(wrapper), wb = byteCap === undefined ? 0 : computeUtf8ByteLength(wrapper);
  let cCap = Math.max(0, tokenCap - wt), cbCap = byteCap === undefined ? undefined : Math.max(0, byteCap - wb);
  let hitToken = tokenExceeded, hitByte = byteExceeded;
  for (let guard = 0; guard < 64 && cCap > 0 && (cbCap === undefined || cbCap > 0); guard += 1) {
    const fitted = shrinkText(source.content, cCap, cbCap, marker);
    if (fitted.content.length === 0) break;
    const text = `${prefix}${fitted.content}${suffix}`;
    const tOver = countBpeTokens(text) - tokenCap;
    const bOver = byteCap === undefined ? 0 : computeUtf8ByteLength(text) - byteCap;
    if (tOver <= 0 && bOver <= 0) return { omit: false, content: fitted.content, text, truncated: true, hitToken, hitByte };
    if (tOver > 0) { hitToken = true; cCap = Math.max(0, Math.min(cCap, countBpeTokens(fitted.content)) - tOver); }
    if (bOver > 0 && cbCap !== undefined) { hitByte = true; cbCap = Math.max(0, Math.min(cbCap, computeUtf8ByteLength(fitted.content)) - bOver); }
  }
  return { omit: true, content: "", text: "", truncated: true, hitToken, hitByte };
}

function omitItem<T>(item: WorkingItem<T>): void { item.status = "omitted"; item.content = ""; item.text = ""; }
function applyFittedItem<T>(item: WorkingItem<T>, fitted: FittedItem, state: State): boolean {
  if (fitted.hitToken) state.hitToken = true;
  if (fitted.hitByte) state.hitByte = true;
  if (fitted.omit) { omitItem(item); return false; }
  item.content = fitted.content;
  item.status = fitted.truncated ? "truncated" : "included";
  item.text = fitted.text;
  return true;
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

function fitSequential<T>(working: readonly WorkingItem<T>[], cfg: Cfg, state: State): WorkingItem<T>[] {
  const active: WorkingItem<T>[] = [];
  const headerTokens = countBpeTokens(cfg.header), headerBytes = computeUtf8ByteLength(cfg.header);
  if (headerTokens > cfg.tokenBudget) state.hitToken = true;
  if (cfg.byteLimit !== undefined && headerBytes > cfg.byteLimit) state.hitByte = true;
  let usedTokens = headerTokens, usedBytes = headerBytes;
  const footerTokens = countBpeTokens(cfg.footer), footerBytes = computeUtf8ByteLength(cfg.footer);
  for (const item of working) {
    const hasSep = active.length > 0, sep = hasSep ? cfg.separator : "";
    const sepTokens = hasSep ? countBpeTokens(sep) : 0, sepBytes = hasSep ? computeUtf8ByteLength(sep) : 0;
    let tokenCap = cfg.tokenBudget - usedTokens - sepTokens - footerTokens;
    const byteCap = cfg.byteLimit === undefined ? undefined : cfg.byteLimit - usedBytes - sepBytes - footerBytes;
    if (cfg.maxItemTokens !== undefined) tokenCap = Math.min(tokenCap, cfg.maxItemTokens);
    const fitted = fitItemWithinCap(item.source, tokenCap, byteCap, cfg.marker);
    if (applyFittedItem(item, fitted, state)) {
      active.push(item);
      usedTokens += sepTokens + countBpeTokens(item.text);
      usedBytes += sepBytes + computeUtf8ByteLength(item.text);
    } else if (cfg.stopOnOmission) break;
  }
  return active;
}

function fitDropFromStart<T>(working: readonly WorkingItem<T>[], cfg: Cfg, state: State): WorkingItem<T>[] {
  const itemLimit = cfg.maxItemTokens === undefined ? cfg.tokenBudget : Math.min(cfg.tokenBudget, cfg.maxItemTokens);
  const headerTokens = countBpeTokens(cfg.header), headerBytes = computeUtf8ByteLength(cfg.header);
  const footerTokens = countBpeTokens(cfg.footer), footerBytes = computeUtf8ByteLength(cfg.footer);
  const sepTokens = countBpeTokens(cfg.separator), sepBytes = computeUtf8ByteLength(cfg.separator);
  const selectedDesc: WorkingItem<T>[] = [];
  let estTokens = headerTokens + footerTokens, estBytes = headerBytes + footerBytes;
  const slack = 4;
  for (let idx = working.length - 1; idx >= 0; idx -= 1) {
    const item = working[idx];
    if (!item || !applyFittedItem(item, fitItemWithinCap(item.source, itemLimit, cfg.byteLimit, cfg.marker), state)) continue;
    const addSep = selectedDesc.length > 0;
    const nextEstTokens = estTokens + (addSep ? sepTokens : 0) + countBpeTokens(item.text);
    const nextEstBytes = estBytes + (addSep ? sepBytes : 0) + computeUtf8ByteLength(item.text);
    if (selectedDesc.length === 0) {
      const single = measureDocument(cfg, [item]);
      if (overBudget(single, cfg)) {
        if (tightenActive([item], cfg, state).length === 0) continue;
        selectedDesc.push(item);
        break;
      }
      selectedDesc.push(item); estTokens = single.totalTokens; estBytes = single.totalUtf8Bytes;
      continue;
    }
    if (cfg.byteLimit !== undefined && nextEstBytes > cfg.byteLimit) {
      state.hitByte = true;
      if (nextEstTokens > cfg.tokenBudget && measureDocument(cfg, [...selectedDesc, item].reverse()).totalTokens > cfg.tokenBudget) state.hitToken = true;
      omitItem(item); break;
    }
    if (nextEstTokens > cfg.tokenBudget + slack) {
      const withItem = measureDocument(cfg, [...selectedDesc, item].reverse());
      if (withItem.totalTokens > cfg.tokenBudget + slack) { state.hitToken = true; omitItem(item); break; }
      selectedDesc.push(item); estTokens = withItem.totalTokens; estBytes = withItem.totalUtf8Bytes;
      continue;
    }
    selectedDesc.push(item); estTokens = nextEstTokens; estBytes = nextEstBytes;
  }
  return selectedDesc.reverse();
}

function shrinkActiveTarget<T>(active: WorkingItem<T>[], target: WorkingItem<T>, cfg: Cfg, current: Doc): WorkingItem<T>[] {
  const oldTokens = countBpeTokens(target.text), oldBytes = computeUtf8ByteLength(target.text);
  const tokenOver = Math.max(0, current.totalTokens - cfg.tokenBudget);
  const byteOver = cfg.byteLimit === undefined ? 0 : Math.max(0, current.totalUtf8Bytes - cfg.byteLimit);
  let targetTokenCap = tokenOver > 0 ? Math.max(0, oldTokens - tokenOver) : oldTokens;
  if (cfg.maxItemTokens !== undefined) targetTokenCap = Math.min(targetTokenCap, cfg.maxItemTokens);
  let targetByteCap = cfg.byteLimit;
  if (targetByteCap !== undefined) {
    targetByteCap = byteOver > 0 ? Math.max(0, oldBytes - byteOver) : oldBytes;
  }
  const fitted = fitItemWithinCap(target.source, targetTokenCap, targetByteCap, cfg.marker);
  if (!fitted.omit && (fitted.text !== target.text || fitted.content !== target.content)) {
    target.content = fitted.content;
    target.status = fitted.truncated ? "truncated" : "included";
    target.text = fitted.text;
    return active;
  }
  omitItem(target);
  return active.filter((item) => item !== target);
}

function tightenActive<T>(initial: WorkingItem<T>[], cfg: Cfg, state: State): WorkingItem<T>[] {
  let active = initial, current = measureDocument(cfg, active);
  const maxSteps = Math.max(1024, active.length + 64);
  for (let guard = 0; overBudget(current, cfg) && guard < maxSteps; guard += 1) {
    if (current.totalTokens > cfg.tokenBudget) state.hitToken = true;
    if (cfg.byteLimit !== undefined && current.totalUtf8Bytes > cfg.byteLimit) state.hitByte = true;
    const target = cfg.selection === "drop_from_start" ? active[0] : active[active.length - 1];
    if (!target) break;
    if (cfg.selection === "drop_from_start" && active.length > 1) { omitItem(target); active.shift(); }
    else active = shrinkActiveTarget(active, target, cfg, current);
    current = measureDocument(cfg, active);
  }
  return active;
}

function assignItemTokens<T>(active: readonly WorkingItem<T>[], cfg: Cfg, totalTokens: number): Map<number, number> {
  const tokensByIndex = new Map<number, number>();
  let cursor = cfg.header, first = true, assignedSum = 0;
  for (const item of active) {
    if (!first) cursor += cfg.separator;
    const startTokens = countBpeTokens(cursor);
    cursor += item.text;
    const delta = Math.max(0, countBpeTokens(cursor) - startTokens);
    tokensByIndex.set(item.index, delta); assignedSum += delta; first = false;
  }
  let excess = assignedSum - totalTokens;
  for (let i = active.length - 1; i >= 0 && excess > 0; i -= 1) {
    const entry = active[i];
    if (!entry) continue;
    const index = entry.index, current = tokensByIndex.get(index) ?? 0, cut = Math.min(current, excess);
    tokensByIndex.set(index, current - cut); excess -= cut; assignedSum -= cut;
  }
  for (const item of active) {
    if (item.text.length === 0 || (tokensByIndex.get(item.index) ?? 0) > 0) continue;
    if (assignedSum < totalTokens) { tokensByIndex.set(item.index, 1); assignedSum += 1; continue; }
    let donorIndex: number | undefined, donorTokens = 1;
    for (const candidate of active) {
      const t = tokensByIndex.get(candidate.index) ?? 0;
      if (t > donorTokens) { donorTokens = t; donorIndex = candidate.index; }
    }
    if (donorIndex === undefined) break;
    tokensByIndex.set(donorIndex, donorTokens - 1);
    tokensByIndex.set(item.index, 1);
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
    if (current.totalTokens > cfg.tokenBudget) state.hitToken = true;
    if (cfg.byteLimit !== undefined && current.totalUtf8Bytes > cfg.byteLimit) state.hitByte = true;
    for (const item of active) omitItem(item);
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
