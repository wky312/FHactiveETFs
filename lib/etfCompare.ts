/**
 * 「ETF 比較」（2～3 檔）—— 參考 etfinfo.tw 的 ETF 比較頁，用本站既有的資料層組出：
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
/** 聯集後的一檔持股；w[i]＝第 i 檔基金的權重（0＝沒持有） */
export interface CmpHolding { key: string; code: string; name: string; w: number[] }
export interface CmpSector { name: string; w: number[] }
export interface CmpFundInfo {
  ticker: string; name: string; market: 'tw' | 'os'; issuer: string | null; listDate: string | null;
  holdingsDate: string; count: number; stockWeight: number;
  price: number | null; prevClose: number | null; priceTime: string | null;
  nav: number | null; dpPct: number | null; units: number | null; aum: number | null; navSource: string | null; navUrl: string | null;
  /** 前十大持股（w＝本檔權重；others[i]＝第 i 檔基金的權重，與 funds 對齊，自己那格＝本檔權重）與合計占比 */
  top10: { key: string; code: string; name: string; w: number; others: number[] }[];
  top10Sum: number;
}
/** 兩兩比較：資金重疊度（etfinfo 口徑＝兩邊共同持股占比平均）、嚴格重疊（Σmin）、共同檔數 */
export interface CmpPair { i: number; j: number; overlap: number; overlapMin: number; commonCount: number; shareI: number; shareJ: number }
export interface EtfCompareResult {
  funds: CmpFundInfo[];
  pairs: CmpPair[];
  holdings: CmpHolding[];   // 全部基金持股聯集（依最大權重排序）
  allCommonCount: number;   // 所有基金都持有的檔數
  sectors: CmpSector[];
  series: { dates: string[]; px: (number | null)[][] };
}

/* 只給比較分頁用的海外檔：沒有每日存檔，持股由投信官網即時抓「最新一天」（lib/issuerHoldingsOverseas.ts）。
   刻意不加進共用的 OVERSEAS_FUNDS——那份還驅動族群曝險、歸因、收盤影響等需要逐日歷史的分頁。
   source 設 'cmoney' 是為了讓 buildOverseasDayMap 走「CMoney → 投信官網補」那條路（CMoney 已停，會直接落到官網）。 */
const COMPARE_EXTRA_FUNDS: OverseasFundConfig[] = [
  { ticker: '00412A', name: '主動安聯亞洲半導體', source: 'cmoney', fundId: '00412A', issuer: 'allianz' },
  { ticker: '00420A', name: '主動野村亞洲科技',   source: 'cmoney', fundId: '00420A' },
  { ticker: '00421A', name: '主動摩根日本鑫收',   source: 'cmoney', fundId: '00421A', issuer: 'jpmorgan' },
  { ticker: '00422A', name: '主動摩根歐洲鑫收',   source: 'cmoney', fundId: '00422A', issuer: 'jpmorgan' },
  { ticker: '00423A', name: '主動聯博全球高息',   source: 'cmoney', fundId: '00423A' },
  { ticker: '00425A', name: '主動聯博未來龍頭',   source: 'cmoney', fundId: '00425A' },
];

const ALL: (OverseasFundConfig & { market: 'tw' | 'os' })[] = [
  ...TW_ACTIVE_FUNDS.map(f => ({ ...f, market: 'tw' as const })),
  ...[...OVERSEAS_FUNDS, ...COMPARE_EXTRA_FUNDS.filter(e => !OVERSEAS_FUNDS.some(o => o.ticker === e.ticker))]
    .filter(f => !TW_ACTIVE_FUNDS.some(t => t.ticker === f.ticker)).map(f => ({ ...f, market: 'os' as const })),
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
  let bars = await fetchAdjCloseSeries(yf, from, to, '1d', alt).catch(() => []);
  // Yahoo 偶爾對新掛牌的 ETF 只有零星幾天（例：00420A 只有 1 筆）→ 用證交所日收盤補近 4 個月
  if (bars.length < 15) bars = mergeBars(bars, await twseCloses(t, 4));
  if (bars.length) _series.set(t, { ts: Date.now(), bars });
  return bars;
}

/** 證交所 STOCK_DAY（上市）逐月日收盤 → {date:'YYYY/MM/DD', close}[]。未還原除息，只用來補 Yahoo 缺的新檔。 */
export async function twseCloses(code: string, months: number): Promise<{ date: string; close: number }[]> {
  const out: { date: string; close: number }[] = [];
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  for (let k = months - 1; k >= 0; k--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1));
    const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}01`;
    try {
      const r = await fetch(`https://www.twse.com.tw/exchangeReport/STOCK_DAY?response=json&date=${ym}&stockNo=${code}`,
        { headers: { 'User-Agent': 'Mozilla/5.0' }, cache: 'no-store' });
      const j = r.ok ? await r.json() : null;
      // 欄位：[日期(民國), 成交股數, 成交金額, 開, 高, 低, 收, 漲跌, 筆數]
      for (const row of (j?.stat === 'OK' && Array.isArray(j.data) ? j.data : [])) {
        const m = String(row[0]).match(/(\d{2,3})\/(\d{1,2})\/(\d{1,2})/);
        const c = parseFloat(String(row[6]).replace(/,/g, ''));
        if (m && c > 0) out.push({ date: `${+m[1] + 1911}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`, close: c });
      }
    } catch { /* 該月失敗就略過 */ }
  }
  return out;
}
function mergeBars(a: { date: string; close: number }[], b: { date: string; close: number }[]) {
  const m = new Map(b.map(x => [x.date, x.close]));
  for (const x of a) m.set(x.date, x.close); // 同日以 Yahoo 為準
  return [...m.entries()].sort(([p], [q]) => p.localeCompare(q)).map(([date, close]) => ({ date, close }));
}

export async function computeEtfCompare(tickers: string[]): Promise<EtfCompareResult> {
  const cfgs = tickers.map(t => ALL.find(f => f.ticker === t.trim().toUpperCase()));
  if (cfgs.some(c => !c)) throw new Error('請從清單選擇主動式 ETF');
  const F = cfgs as (typeof ALL)[number][];
  if (F.length < 2 || F.length > 3) throw new Error('請選 2～3 檔 ETF');
  if (new Set(F.map(f => f.ticker)).size !== F.length) throw new Error('請選不同的 ETF');
  const n = F.length;

  const [holds, sers, mis, navs] = await Promise.all([
    Promise.all(F.map(latest)), Promise.all(F.map(f => series(f.ticker))),
    fetchTwseLive(F.map(f => f.ticker)), loadAllEtfNav().catch(() => new Map()),
  ]);

  // 持股聯集
  const maps = holds.map(h => byKey(h.rows));
  const keys = new Set(maps.flatMap(m => [...m.keys()]));
  const holdings: CmpHolding[] = [...keys].map(k => {
    const xs = maps.map(m => m.get(k));
    const names = xs.map(x => x?.name).filter(Boolean) as string[];
    // 名稱：優先用含中文的那一邊（復華多為中文、部分投信海外股是英文）
    const name = names.find(nm => /[\u4e00-\u9fff]/.test(nm)) ?? names[0] ?? k;
    return { key: k, code: xs.find(Boolean)!.code, name, w: xs.map(x => x?.w ?? 0) };
  }).sort((p, q) => Math.max(...q.w) - Math.max(...p.w));
  const tot = maps.map(m => [...m.values()].reduce((s, x) => s + x.w, 0));

  const pairs: CmpPair[] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const com = holdings.filter(h => h.w[i] > 0 && h.w[j] > 0);
    const shareI = tot[i] ? (com.reduce((s, h) => s + h.w[i], 0) / tot[i]) * 100 : 0;
    const shareJ = tot[j] ? (com.reduce((s, h) => s + h.w[j], 0) / tot[j]) * 100 : 0;
    pairs.push({ i, j, overlap: (shareI + shareJ) / 2, overlapMin: com.reduce((s, h) => s + Math.min(h.w[i], h.w[j]), 0), commonCount: com.length, shareI, shareJ });
  }

  // 族群
  const sm = new Map<string, CmpSector>();
  F.forEach((f, i) => {
    const sec = buildHoldingsSector(holds[i].rows, f.ticker);
    for (const sl of [...sec.slices, sec.unclassified]) if (sl.weight > 0) {
      const e = sm.get(sl.name) ?? { name: sl.name, w: Array(n).fill(0) };
      e.w[i] = sl.weight; sm.set(sl.name, e);
    }
  });
  const sectors = [...sm.values()].sort((p, q) => Math.max(...q.w) - Math.max(...p.w));

  // 股價序列對齊
  const dm = sers.map(sr => new Map(sr.map(x => [x.date, x.close])));
  const dates = [...new Set(dm.flatMap(m => [...m.keys()]))].sort();

  const funds: CmpFundInfo[] = F.map((f, i) => {
    const m = maps[i];
    const top10 = holdings.filter(x => x.w[i] > 0).sort((p, q) => q.w[i] - p.w[i]).slice(0, 10)
      .map(x => ({ key: x.key, code: x.code, name: x.name, w: x.w[i], others: x.w }));
    const q = mis.get(f.ticker);
    const nv = navs.get(f.ticker);
    const b = BREAK_ISSUE_FUNDS.find(x => x.ticker === f.ticker);
    const units = nv?.units ?? null;
    return {
      ticker: f.ticker, name: f.name, market: f.market, issuer: b?.issuer ?? null, listDate: b?.listDate ?? null,
      holdingsDate: holds[i].date, count: m.size, stockWeight: tot[i],
      price: q?.price ?? nv?.mkt ?? null, prevClose: q?.prevClose ?? null, priceTime: q?.asOf ?? null,
      nav: nv?.pnav ?? null, dpPct: nv?.dpPct ?? null, units, aum: units && nv?.pnav ? units * nv.pnav : null,
      navSource: nv?.source ?? null, navUrl: nv?.refUrl ?? null,
      top10, top10Sum: top10.reduce((t, x) => t + x.w, 0),
    };
  });

  return {
    funds, pairs, holdings,
    allCommonCount: holdings.filter(h => h.w.every(v => v > 0)).length,
    sectors,
    series: { dates: dates.map(d => d.replace(/\//g, '-')), px: dm.map(m => dates.map(d => m.get(d) ?? null)) },
  };
}
