/**
 * 「兩檔 ETF 比較」—— 參考 etfinfo.tw 的 ETF 比較頁，用本站既有的資料層組出：
 *   資金重疊度、共同／獨有持股、族群分布、還原股價走勢（含息報酬、波動、夏普、最大回撤）、基本資訊。
 *
 * - 持股：buildOverseasDayMap（台股主動 TW_ACTIVE_FUNDS、海外主動 OVERSEAS_FUNDS 都吃同一套），取最新一筆快照。
 * - 資金重疊度 = 兩檔「共同持股占自身股票部位比重」的平均（與 etfinfo.tw 同口徑）；
 *   另附 overlapMin = Σ min(A 權重, B 權重)（較嚴格：兩邊實際重疊的權重）。
 * - 族群：buildHoldingsSector（跟「持股」分頁下方的族群鋪陳同一套分類）。
 * - 股價：Yahoo 還原收盤（含息）近 3 年日線，期間切換與風險指標在前端算，不用重打。
 * - 基本資訊：證交所 MIS 即時市價、證交所 ETF 即時預估淨值總表（各投信官網申報；含發行單位數 → 規模）、
 *   掛牌日／投信取自 BREAK_ISSUE_FUNDS。受益人數由前端直接打既有的 /api/beneficiary。
 */
import { OverseasFundConfig, OVERSEAS_FUNDS } from './overseasFunds';
import { TW_ACTIVE_FUNDS } from './twActiveFunds';
import { buildOverseasDayMap, isCashLike, canonOf } from './overseasAttribution';
import { buildHoldingsSector } from './holdingsSector';
import { fetchAdjCloseSeries } from './yahooFinance';
import { fetchTwseLive } from './twseLive';
import { loadAllEtfNav } from './liveContribution';
import { BREAK_ISSUE_FUNDS } from './breakIssue';
import { stockidToYfTicker, TW_BARE_CODE } from './exchangeMap';
import { Holding } from './types';

export interface CompareFundOption { ticker: string; name: string; market: 'tw' | 'os' }
export interface CmpHolding { key: string; code: string; name: string; wa: number; wb: number }
export interface CmpSector { name: string; wa: number; wb: number }
export interface CmpFundInfo {
  ticker: string; name: string; market: 'tw' | 'os'; issuer: string | null; listDate: string | null;
  holdingsDate: string; count: number; stockWeight: number;
  price: number | null; prevClose: number | null; priceTime: string | null;
  nav: number | null; dpPct: number | null; units: number | null; aum: number | null; navSource: string | null; navUrl: string | null;
  /** 前十大持股（w＝本檔權重、other＝另一檔權重，0＝另一檔沒持有）與合計占比 */
  top10: { key: string; code: string; name: string; w: number; other: number }[];
  top10Sum: number;
}
export interface EtfCompareResult {
  a: CmpFundInfo; b: CmpFundInfo;
  overlap: number;        // 資金重疊度 %（共同持股占比平均，etfinfo 口徑）
  overlapMin: number;     // Σ min(wa, wb) %
  commonCount: number;
  commonShareA: number;   // A 的股票部位中，有多少 % 在共同持股
  commonShareB: number;
  common: CmpHolding[]; onlyA: CmpHolding[]; onlyB: CmpHolding[];
  sectors: CmpSector[];
  series: { dates: string[]; a: (number | null)[]; b: (number | null)[] };
}

const ALL: (OverseasFundConfig & { market: 'tw' | 'os' })[] = [
  ...TW_ACTIVE_FUNDS.map(f => ({ ...f, market: 'tw' as const })),
  ...OVERSEAS_FUNDS.filter(f => !TW_ACTIVE_FUNDS.some(t => t.ticker === f.ticker)).map(f => ({ ...f, market: 'os' as const })),
];
export function listCompareFunds(): CompareFundOption[] {
  return ALL.map(f => ({ ticker: f.ticker, name: f.name, market: f.market }));
}

const TTL = 10 * 60 * 1000;
const _hold = new Map<string, { ts: number; date: string; rows: Holding[] }>();
const _series = new Map<string, { ts: number; bars: { date: string; close: number }[] }>();

async function latest(cfg: OverseasFundConfig) {
  const hit = _hold.get(cfg.ticker);
  if (hit && Date.now() - hit.ts < TTL) return hit;
  const dayMap = await buildOverseasDayMap(cfg);
  const date = [...dayMap.keys()].filter(d => (dayMap.get(d) ?? []).length).sort().pop();
  if (!date) throw new Error(`${cfg.ticker} 查無持股資料`);
  const rows = (dayMap.get(date) ?? []).filter(h => !isCashLike(h.stockid, h.stockname, h.ftype) && Number(h.prate_addaccint) > 0);
  const e = { ts: Date.now(), date: date.replace(/\//g, '-'), rows };
  _hold.set(cfg.ticker, e);
  return e;
}

/** 合併同一檔（不同後綴寫法）→ key: {code, name, weight} */
function byKey(rows: Holding[]) {
  const m = new Map<string, { code: string; name: string; w: number }>();
  for (const h of rows) {
    const key = canonOf(h.stockid);
    const raw = h.stockid.trim();
    const code = TW_BARE_CODE.test(raw.toUpperCase()) ? raw : (stockidToYfTicker(raw).ticker || raw).replace(/\.TWO?$/, '');
    const cur = m.get(key);
    if (cur) cur.w += Number(h.prate_addaccint);
    else m.set(key, { code, name: (h.stockname || '').trim(), w: Number(h.prate_addaccint) });
  }
  return m;
}

function yfOf(t: string) {
  const b = BREAK_ISSUE_FUNDS.find(f => f.ticker === t);
  return b?.yfTicker ?? `${t}.TW`;
}
async function series(t: string) {
  const hit = _series.get(t);
  if (hit && Date.now() - hit.ts < TTL) return hit.bars;
  const to = new Date(), from = new Date(); from.setFullYear(from.getFullYear() - 3);
  const yf = yfOf(t);
  const alt = yf.endsWith('.TWO') ? yf.replace(/\.TWO$/, '.TW') : yf.replace(/\.TW$/, '.TWO');
  const bars = await fetchAdjCloseSeries(yf, from, to, '1d', alt).catch(() => []);
  if (bars.length) _series.set(t, { ts: Date.now(), bars });
  return bars;
}

export async function computeEtfCompare(ta: string, tb: string): Promise<EtfCompareResult> {
  const A = ALL.find(f => f.ticker === ta.toUpperCase()), B = ALL.find(f => f.ticker === tb.toUpperCase());
  if (!A || !B) throw new Error('請從清單選擇兩檔主動式 ETF');
  if (A.ticker === B.ticker) throw new Error('請選兩檔不同的 ETF');

  const [ha, hb, sa, sb, mis, navs] = await Promise.all([
    latest(A), latest(B), series(A.ticker), series(B.ticker),
    fetchTwseLive([A.ticker, B.ticker]), loadAllEtfNav().catch(() => new Map()),
  ]);

  // 持股重疊
  const ma = byKey(ha.rows), mb = byKey(hb.rows);
  const keys = new Set([...ma.keys(), ...mb.keys()]);
  const all: CmpHolding[] = [...keys].map(k => {
    const x = ma.get(k), y = mb.get(k);
    // 名稱：優先用含中文的那一邊（復華多為中文、部分投信海外股是英文）
    const name = [x?.name, y?.name].find(n => n && /[\u4e00-\u9fff]/.test(n)) ?? x?.name ?? y?.name ?? k;
    return { key: k, code: (x ?? y)!.code, name, wa: x?.w ?? 0, wb: y?.w ?? 0 };
  });
  const common = all.filter(h => h.wa > 0 && h.wb > 0).sort((p, q) => Math.abs(q.wa - q.wb) - Math.abs(p.wa - p.wb));
  const onlyA = all.filter(h => h.wa > 0 && !h.wb).sort((p, q) => q.wa - p.wa);
  const onlyB = all.filter(h => h.wb > 0 && !h.wa).sort((p, q) => q.wb - p.wb);
  const totA = [...ma.values()].reduce((s, x) => s + x.w, 0), totB = [...mb.values()].reduce((s, x) => s + x.w, 0);
  const overlapMin = common.reduce((s, h) => s + Math.min(h.wa, h.wb), 0);
  const commonShareA = totA ? (common.reduce((s, h) => s + h.wa, 0) / totA) * 100 : 0;
  const commonShareB = totB ? (common.reduce((s, h) => s + h.wb, 0) / totB) * 100 : 0;

  // 族群
  const secA = buildHoldingsSector(ha.rows, A.ticker), secB = buildHoldingsSector(hb.rows, B.ticker);
  const sm = new Map<string, CmpSector>();
  for (const sl of [...secA.slices, secA.unclassified]) if (sl.weight > 0) sm.set(sl.name, { name: sl.name, wa: sl.weight, wb: 0 });
  for (const sl of [...secB.slices, secB.unclassified]) if (sl.weight > 0) {
    const e = sm.get(sl.name) ?? { name: sl.name, wa: 0, wb: 0 };
    e.wb = sl.weight; sm.set(sl.name, e);
  }
  const sectors = [...sm.values()].sort((p, q) => Math.max(q.wa, q.wb) - Math.max(p.wa, p.wb));

  // 股價序列對齊
  const da = new Map(sa.map(x => [x.date, x.close])), db = new Map(sb.map(x => [x.date, x.close]));
  const dates = [...new Set([...da.keys(), ...db.keys()])].sort();

  const info = (f: typeof A, h: typeof ha, m: Map<string, { w: number }>, side: 'a' | 'b'): CmpFundInfo => {
    const top10 = all.filter(x => (side === 'a' ? x.wa : x.wb) > 0)
      .map(x => ({ key: x.key, code: x.code, name: x.name, w: side === 'a' ? x.wa : x.wb, other: side === 'a' ? x.wb : x.wa }))
      .sort((p, q) => q.w - p.w).slice(0, 10);
    const q = mis.get(f.ticker);
    const n = navs.get(f.ticker);
    const b = BREAK_ISSUE_FUNDS.find(x => x.ticker === f.ticker);
    const units = n?.units ?? null;
    return {
      ticker: f.ticker, name: f.name, market: f.market, issuer: b?.issuer ?? null, listDate: b?.listDate ?? null,
      holdingsDate: h.date, count: m.size, stockWeight: [...m.values()].reduce((s, x) => s + x.w, 0),
      price: q?.price ?? n?.mkt ?? null, prevClose: q?.prevClose ?? null, priceTime: q?.asOf ?? null,
      nav: n?.pnav ?? null, dpPct: n?.dpPct ?? null, units, aum: units && n?.pnav ? units * n.pnav : null,
      navSource: n?.source ?? null, navUrl: n?.refUrl ?? null,
      top10, top10Sum: top10.reduce((t, x) => t + x.w, 0),
    };
  };

  return {
    a: info(A, ha, ma, 'a'), b: info(B, hb, mb, 'b'),
    overlap: (commonShareA + commonShareB) / 2, overlapMin, commonCount: common.length, commonShareA, commonShareB,
    common, onlyA, onlyB, sectors,
    series: { dates: dates.map(d => d.replace(/\//g, '-')), a: dates.map(d => da.get(d) ?? null), b: dates.map(d => db.get(d) ?? null) },
  };
}
