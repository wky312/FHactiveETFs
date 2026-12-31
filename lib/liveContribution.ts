/**
 * 「即時漲跌貢獻」—— 海外主動式ETF（預設 00409A）此刻是哪些持股在推升／拖累。
 *
 *   對基金貢獻（百分點）= 權重% × 台幣計漲跌% / 100，台幣計漲跌 = (1+股價漲跌)(1+幣別兌台幣今日漲跌) − 1
 *   其中匯率部分 = 對基金貢獻 − 權重% × 當地股價漲跌%（台股部位為 0）
 *
 * - 權重：最新一筆持股快照（＝今天開盤前基金手上的部位），持股來源沿用 buildOverseasDayMap。
 * - 報價：台股用證交所 MIS 即時（Yahoo 台股延遲 15–20 分鐘）；其餘市場用 Yahoo quote，
 *   取 regularMarketPrice vs regularMarketPreviousClose。各市場時段不同——美股是「昨晚收盤」，
 *   亞洲盤中則是「此刻」，所以前端會把每個市場的報價時間/狀態都標出來。
 * - 只是估算：沒有計入現金、期貨、盤中換股、費用與 ETF 市價的折溢價。
 *
 * 與 lib/marketImpact.ts（收盤影響）的差別：那支只看「單一市場、已定案的收盤」並寫入持久快取；
 * 本模組是全部市場、跟著即時報價走，只做 5 秒記憶體快取。
 */
import { OVERSEAS_FUNDS } from './overseasFunds';
import { buildOverseasDayMap, isCashLike, canonOf } from './overseasAttribution';
import { resolveYfTicker, stockidToYfTicker, getSuffixCountry, TW_BARE_CODE } from './exchangeMap';
import { currencyForStockid } from './fx';
import { fetchTwseLive, TwseLiveQuote } from './twseLive';
import { yf } from './marketCalendar/sources/yahoo';
import { BUILTIN_GROUPS_OVERSEAS } from './sectorGroupsOverseas';
import { canonicalCode } from './sectorExposure';
import { PEER_GROUPS } from './peerGroups';

export interface LiveStock {
  id: string;          // 統一代號（Yahoo 代號大寫）
  raw: string;         // 持股表原始代號
  name: string;
  country: string;
  sector: string;
  ccy: string;
  weight: number;      // %
  price: number | null;
  prevClose: number | null;
  chg: number | null;  // 當地幣別漲跌 %
  fxChg: number;       // 幣別兌台幣漲跌 %
  retTwd: number | null; // 換成台幣的漲跌 % ＝ (1+股價漲跌)(1+匯率漲跌) − 1
  contrib: number;     // 對基金貢獻（百分點，含匯率）＝ 權重 × 台幣漲跌
  fxContrib: number;   // 其中匯率造成的部分（百分點）＝ contrib − 權重 × 當地股價漲跌
  time: string | null; // 報價時間 ISO
  state: 'open' | 'closed';
  source: 'MIS' | 'Yahoo' | null;
}
export interface LiveMarket {
  country: string; weight: number; contrib: number; fxContrib: number;
  avgChg: number | null; state: 'open' | 'closed' | 'mixed'; time: string | null; count: number;
}
export interface LiveSector { sector: string; weight: number; contrib: number }
export interface LiveNav {
  pnav: number; prePnav: number; preDate: string; navChgPct: number;
  mkt: number | null; preMkt: number | null; dpPct: number | null; time: string; source: string;
  /** 投信官網的即時預估淨值頁（畫面上附連結） */
  refUrl?: string;
}
export interface LiveContributionResult {
  fund: string; fundName: string; holdingsDate: string; asOf: string;
  etf: { price: number; prevClose: number; chg: number; time: string | null; source: string } | null;
  /** 投信公布的即時預估淨值（目前只有復華自家 ETF 有：/api/ETFRTnav） */
  nav: LiveNav | null;
  /** stockTotal＝全部持股貢獻合計（含匯率）；fxTotal＝其中匯率造成的部分 */
  stockTotal: number; fxTotal: number; pricedWeight: number; cashWeight: number;
  markets: LiveMarket[]; sectors: LiveSector[]; stocks: LiveStock[]; unpriced: string[];
}

/* ── 國家（依掛牌市場）── */
const COUNTRY_ZH: Record<string, string> = {
  'United States': '美國', 'Taiwan': '台灣', 'Japan': '日本', 'South Korea': '韓國', 'Hong Kong': '香港',
  'China': '中國', 'Germany': '德國', 'France': '法國', 'United Kingdom': '英國', 'Netherlands': '荷蘭',
  'Switzerland': '瑞士', 'Canada': '加拿大', 'Australia': '澳洲', 'Spain': '西班牙', 'Italy': '義大利',
  'Denmark': '丹麥', 'Norway': '挪威', 'Sweden': '瑞典', 'Singapore': '新加坡', 'India': '印度',
  'Brazil': '巴西', 'Belgium': '比利時', 'Finland': '芬蘭', 'Austria': '奧地利',
};
function countryOf(raw: string): string {
  const { suffix } = stockidToYfTicker(raw);
  if (suffix) { const c = getSuffixCountry(suffix); return COUNTRY_ZH[c] ?? c; }
  if (TW_BARE_CODE.test(raw.toUpperCase())) return '台灣';
  if (/^[A-Za-z][A-Za-z.\-]{0,5}$/.test(raw)) return '美國';
  return '其他';
}

/* ── 產業：內建海外族群優先，查不到再問 Yahoo assetProfile（永久記憶體快取）── */
const groupOfCode = new Map<string, string>();
for (const g of BUILTIN_GROUPS_OVERSEAS) for (const c of g.codes) {
  const k = canonicalCode(c).toUpperCase();
  if (!groupOfCode.has(k)) groupOfCode.set(k, g.name.replace(/\s*[(（].*$/, '').trim());
}
const YAHOO_SECTOR_ZH: Record<string, string> = {
  'Technology': '其他科技', 'Communication Services': '通訊與媒體', 'Consumer Cyclical': '非必需消費',
  'Consumer Defensive': '必需消費', 'Healthcare': '醫療保健', 'Financial Services': '金融',
  'Industrials': '工業', 'Energy': '能源', 'Basic Materials': '原物料', 'Real Estate': '不動產',
  'Utilities': '公用事業',
};
/* Yahoo 的 Technology 太粗（軟體、半導體、硬體全混在一起 → 以前一律叫「其他科技」）。
   改看 assetProfile.industry 細分；能對到內建海外族群的就用族群名（才會跟內建分類合併在同一列）。
   對不到的 Technology 產業才留「其他科技」。 */
const TECH_INDUSTRY_ZH: Record<string, string> = {
  // 前三個名稱刻意與內建族群（去掉括號英文）一致，才會併成同一列
  'Software - Infrastructure': '軟體、資安與 AI 雲端服務',
  'Software - Application': '軟體、資安與 AI 雲端服務',
  'Information Technology Services': 'IT 服務與顧問',
  'Semiconductors': '其他半導體',
  'Semiconductor Equipment & Materials': '半導體設備、測試與探針卡',
  'Electronic Components': '被動元件與電子零組件',
  'Communication Equipment': '高速傳輸與網通介面',
  'Computer Hardware': '電腦硬體與儲存',
  'Consumer Electronics': '消費性電子',
  'Scientific & Technical Instruments': '科學與量測儀器',
  'Electronics & Computer Distribution': '電子通路',
  'Solar': '太陽能',
};
/* 內建族群沒收、Yahoo 又只給 Technology（或 industry 不完整，如剛掛牌的 Anthropic）的個股，逐檔指定。
   2026-12-31 依線上「其他科技」清單整理；鍵＝canonicalCode（美股裸代號、日股 xxxx.T）。 */
const SW = '軟體、資安與 AI 雲端服務', IT = 'IT 服務與顧問', IC = '算力與 IC 設計', NET = '高速傳輸與網通介面';
const TECH_CODE_ZH: Record<string, string> = {
  ANT: SW,            // Anthropic：AI 模型（Claude）與 API 服務
  FROG: SW, GTLB: SW, // JFrog、GitLab：軟體開發／DevOps 平台
  ESTC: SW, GWRE: SW, HUBS: SW, ZM: SW, U: SW, // Elastic、Guidewire、HubSpot、Zoom、Unity
  FTNT: SW, TENB: SW, SAIL: SW, ATEN: SW, FFIV: SW, // Fortinet、Tenable、SailPoint、A10、F5：資安
  IBM: IT, ACN: IT, '6701.T': IT, // IBM、埃森哲、日本電氣 NEC
  LSCC: IC, SNPS: IC, // Lattice（FPGA）、Synopsys（EDA／IP）
  MTSI: NET, SWKS: NET, APH: NET, // MACOM、Skyworks（射頻／光通訊晶片）、安費諾（高速連接器）
  TTMI: '載板與高階 PCB / 材料', // TTM Technologies
  JBL: 'AI 伺服器整機與機構件',  // Jabil（電子代工 EMS）
  ENTG: '半導體材料',            // Entegris
  TDY: '科學與量測儀器',          // Teledyne
};
const _sectorCache = new Map<string, string>();
async function sectorOf(raw: string): Promise<string> {
  const code = canonicalCode(stockidToYfTicker(raw).ticker || raw).toUpperCase();
  const builtin = groupOfCode.get(code) ?? groupOfCode.get(raw.split(/\s+/)[0].toUpperCase());
  if (builtin) return builtin;
  const fixed = TECH_CODE_ZH[code];
  if (fixed) return fixed;
  const hit = _sectorCache.get(raw);
  if (hit) return hit;
  let out = '其他／未分類';
  const { yfTicker, fallback } = resolveYfTicker(raw, false);
  for (const sym of [yfTicker, fallback].filter(Boolean) as string[]) {
    try {
      const q = await yf.quoteSummary(sym, { modules: ['assetProfile'] }, { validateResult: false });
      const sec: string | undefined = q?.assetProfile?.sector;
      const ind: string | undefined = q?.assetProfile?.industry;
      if (sec) {
        out = (sec === 'Technology' && ind && TECH_INDUSTRY_ZH[ind]) || YAHOO_SECTOR_ZH[sec] || sec;
        break;
      }
    } catch { /* 換下一個代號 */ }
  }
  _sectorCache.set(raw, out);
  return out;
}

/* ── Yahoo 批次報價 ── */
interface Q { price: number; prevClose: number; time: string | null; state: 'open' | 'closed'; name?: string }
function toIso(t: unknown): string | null {
  if (t instanceof Date) return t.toISOString();
  if (typeof t === 'number') return new Date(t < 1e12 ? t * 1000 : t).toISOString();
  if (typeof t === 'string') { const d = new Date(t); return Number.isNaN(d.getTime()) ? null : d.toISOString(); }
  return null;
}
async function yahooQuotes(symbols: string[]): Promise<Map<string, Q>> {
  const out = new Map<string, Q>();
  const uniq = [...new Set(symbols)];
  for (let i = 0; i < uniq.length; i += 40) {
    const chunk = uniq.slice(i, i + 40);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res: any = await yf.quote(chunk, {}, { validateResult: false }).catch(() => null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const arr: any[] = Array.isArray(res) ? res : res ? [res] : [];
    for (const q of arr) {
      const p = Number(q?.regularMarketPrice), pc = Number(q?.regularMarketPreviousClose);
      if (!q?.symbol || !(p > 0) || !(pc > 0)) continue;
      out.set(String(q.symbol).toUpperCase(), {
        price: p, prevClose: pc, time: toIso(q.regularMarketTime),
        state: q.marketState === 'REGULAR' ? 'open' : 'closed',
        name: q.shortName || q.longName,
      });
    }
  }
  return out;
}

/** 台股 MIS 報價時間在 13:30 前且是今天 → 盤中 */
function twState(dateIso: string | null): 'open' | 'closed' {
  const now = new Date();
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit' });
  return dateIso === today && hhmm >= '09:00' && hhmm < '13:35' ? 'open' : 'closed';
}

/* ── 復華即時預估淨值（官網「ETF 淨值／折溢價」頁背後的 API；約 15 秒更新一次）──
   欄位：pnav 預估淨值、prePnav 前一日淨值、mVal 市價、dpPct 折溢價%、modifiedTime 更新時間。
   只有復華自家 ETF；其他投信回 null（前端就不顯示）。 */
const num = (v: unknown) => { const n = parseFloat(String(v ?? '').replace(/[,%]/g, '')); return Number.isFinite(n) ? n : null; };
async function fetchFhtrustNav(ticker: string): Promise<LiveNav | null> {
  try {
    const r = await fetch('https://www.fhtrust.com.tw/api/ETFRTnav', {
      cache: 'no-store', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const x = (j?.result ?? []).find((e: any) => String(e?.etfCode).toUpperCase() === ticker);
    const pnav = num(x?.pnav), pre = num(x?.prePnav);
    if (!x || pnav == null || pre == null || pre <= 0) return null;
    return {
      pnav, prePnav: pre, preDate: String(x.preDate ?? ''),
      navChgPct: num(x.pnav1dChgPct) ?? (pnav / pre - 1) * 100,
      mkt: num(x.mVal), preMkt: num(x.preMVal), dpPct: num(x.dpPct),
      time: String(x.modifiedTime ?? ''), source: '復華官網', refUrl: 'https://www.fhtrust.com.tw/ETF/etf_data_value',
    };
  } catch { return null; }
}

/* ── 其他投信的即時預估淨值：證交所「ETF 即時預估淨值」總表（mis.twse.com.tw/stock/data/all_etf.txt）──
   這份總表是各投信依規定申報、各自官網同步公布的 iNAV，每家一個區塊並附官網連結（refURL）：
   統一 ezmoney、元大 yuantaetfs、中信、台新、摩根、群益、安聯、復華（＝使用者給的 etf_data_value 頁）。
   一次抓回全部 ETF，比逐家爬官網穩定；約 15 秒更新一次，這裡快取 5 秒、所有基金共用。
   欄位：a 代號、e 市價、f 預估淨值、g 預估折溢價%、h 前一營業日淨值、i 日期、j 時間。 */
const ISSUER_OF_HOST: [RegExp, string][] = [
  [/fhtrust/, '復華'], [/ezmoney/, '統一'], [/yuanta/, '元大'], [/ctbc/, '中信'], [/tsit/, '台新'],
  [/jpmorgan/, '摩根'], [/capitalfund/, '群益'], [/allianz/, '安聯'],
];
let _allEtf: { ts: number; m: Map<string, LiveNav> } | null = null;
async function loadAllEtfNav(): Promise<Map<string, LiveNav>> {
  if (_allEtf && Date.now() - _allEtf.ts < 5000) return _allEtf.m;
  const m = new Map<string, LiveNav>();
  try {
    const r = await fetch('https://mis.twse.com.tw/stock/data/all_etf.txt', {
      cache: 'no-store', signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://mis.twse.com.tw/stock/etf_nav.jsp' },
    });
    const j = await r.json();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const blk of (j?.a1 ?? []) as any[]) {
      const ref = String(blk?.refURL ?? '');
      const issuer = ISSUER_OF_HOST.find(([re]) => re.test(ref))?.[1] ?? '投信';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const x of (blk?.msgArray ?? []) as any[]) {
        const pnav = num(x?.f), pre = num(x?.h);
        if (!x?.a || pnav == null || pnav <= 0 || pre == null || pre <= 0) continue;
        const d = String(x.i ?? '');
        m.set(String(x.a).toUpperCase(), {
          pnav, prePnav: pre, preDate: '', navChgPct: (pnav / pre - 1) * 100,
          mkt: num(x.e), preMkt: null, dpPct: num(x.g),
          time: /^\d{8}$/.test(d) ? `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6, 8)} ${x.j ?? ''}` : String(x.j ?? ''),
          source: `${issuer}投信官網`, refUrl: ref || undefined,
        });
      }
    }
  } catch { /* 抓不到就沿用舊的 */ }
  if (m.size) _allEtf = { ts: Date.now(), m };
  return m.size ? m : _allEtf?.m ?? m;
}
/** 復華：直接打復華官網 API（多了昨收市價）；抓不到或其他投信 → 證交所總表 */
async function fetchNav(ticker: string): Promise<LiveNav | null> {
  const cfg = OVERSEAS_FUNDS.find(f => f.ticker === ticker);
  if (cfg?.source === 'fhtrust') {
    const fh = await fetchFhtrustNav(ticker);
    if (fh) return fh;
  }
  return (await loadAllEtfNav()).get(ticker) ?? null;
}

/* ── 台股現價：MIS 的 z 只有「這一刻有成交」才有值，常常是 '-' ──
   依序取：這次的成交價 → 同一交易日上一次看到的成交價 → 最佳買賣中價 → 昨收（＝還沒開出）。
   不能直接退昨收，否則每隔幾秒就有幾檔股票的漲跌掉回 0%，貢獻跟著亂跳。 */
const _lastTrade = new Map<string, { date: string; px: number }>();
const _lastMis = new Map<string, { ts: number; m: Map<string, TwseLiveQuote> }>();
function misPrice(code: string, t: TwseLiveQuote): number | null {
  // MIS 的 trade.z 可能是好幾分鐘前的成交（實測 2330 在 09:07 還掛著 09:03 的成交價）；
  // 若它已經跑出目前最佳買賣價之外，代表過時了，改用買賣中價。
  if (t.price != null && t.price > 0 && t.bid && t.ask && (t.price < t.bid || t.price > t.ask)) {
    return (t.bid + t.ask) / 2;
  }
  if (t.price != null && t.price > 0) {
    if (t.date) _lastTrade.set(code, { date: t.date, px: t.price });
    return t.price;
  }
  const last = _lastTrade.get(code);
  if (last && last.date === t.date) return last.px;
  if (t.bid && t.ask) return (t.bid + t.ask) / 2;
  return t.prevClose ?? null;
}

/* ── 快取：持股 10 分鐘、整份結果 5 秒 ── */
const HOLD_TTL = 10 * 60 * 1000, RES_TTL = 5 * 1000; // 前端最快每 10 秒刷新；5 秒共用快取避免多人同時開時重複打報價源
const _hold = new Map<string, { ts: number; date: string; rows: { id: string; raw: string; name: string; weight: number }[]; cash: number }>();
const _res = new Map<string, { ts: number; data: LiveContributionResult }>();

export function listLiveFunds() {
  return OVERSEAS_FUNDS.map(f => ({ ticker: f.ticker, name: f.name }));
}

async function latestHoldings(ticker: string) {
  const hit = _hold.get(ticker);
  if (hit && Date.now() - hit.ts < HOLD_TTL) return hit;
  const cfg = OVERSEAS_FUNDS.find(f => f.ticker === ticker)!;
  const dayMap = await buildOverseasDayMap(cfg);
  const dates = [...dayMap.keys()].filter(d => (dayMap.get(d) ?? []).length > 0).sort();
  const date = dates[dates.length - 1];
  if (!date) throw new Error('查無持股資料');
  const agg = new Map<string, { id: string; raw: string; name: string; weight: number }>();
  let cash = 0;
  for (const h of dayMap.get(date)!) {
    const w = Number(h.prate_addaccint) || 0;
    if (isCashLike(h.stockid, h.stockname, h.ftype)) { cash += w; continue; }
    const id = canonOf(h.stockid);
    const cur = agg.get(id);
    if (cur) cur.weight += w;
    else agg.set(id, { id, raw: h.stockid.trim(), name: h.stockname?.trim() ?? '', weight: w });
  }
  const entry = { ts: Date.now(), date, rows: [...agg.values()].filter(r => r.weight > 0), cash };
  _hold.set(ticker, entry);
  return entry;
}

// ETF 自己的市價：證交所 MIS → 投信官網市價（復華有昨收）→ Yahoo（只收今天的報價）。
// ⚠ 2026-12-15 開盤實測：MIS 這一刻沒成交（z='-'）時舊版直接退 Yahoo，而 Yahoo 台股盤初還是
//   「昨天收盤 vs 前天收盤」，畫面就在今天價和昨天價之間來回跳、看起來像沒在動。
function etfQuote(ticker: string, em: TwseLiveQuote | undefined, nav: LiveNav | null, q?: Q): LiveContributionResult['etf'] {
  const emPx = em ? misPrice(ticker, em) : null;
  if (em && em.prevClose && emPx != null) {
    return { price: emPx, prevClose: em.prevClose, chg: (emPx / em.prevClose - 1) * 100, time: em.asOf, source: 'MIS' };
  }
  if (nav?.mkt && nav.preMkt) {
    return { price: nav.mkt, prevClose: nav.preMkt, chg: (nav.mkt / nav.preMkt - 1) * 100, time: null, source: nav.source };
  }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const qDay = q?.time ? new Date(q.time).toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' }) : '';
  if (q && qDay === today) return { price: q.price, prevClose: q.prevClose, chg: (q.price / q.prevClose - 1) * 100, time: q.time, source: 'Yahoo' };
  return null;
}

/* ── 快速報價：只抓 ETF 本身的市價＋預估淨值（不碰持股、不打 Yahoo），給前端每 3 秒刷新上方數字用。
   多檔一次查：證交所 MIS 一個請求、預估淨值總表共用快取。結果快取 2 秒。 */
export interface LiveQuote { etf: LiveContributionResult['etf']; nav: LiveNav | null }
let _quotes: { ts: number; key: string; data: { asOf: string; quotes: Record<string, LiveQuote> } } | null = null;
export async function computeLiveQuotes(funds: string[]) {
  const tickers = [...new Set(funds.map(f => f.toUpperCase()))].filter(t => OVERSEAS_FUNDS.some(f => f.ticker === t));
  const key = tickers.join(',');
  if (_quotes && _quotes.key === key && Date.now() - _quotes.ts < 2000) return _quotes.data;
  const [mis, navs] = await Promise.all([
    fetchTwseLive(tickers).then(m => {
      if (m.size) { _lastMis.set('quotes', { ts: Date.now(), m }); return m; }
      const prev = _lastMis.get('quotes');
      return prev && Date.now() - prev.ts < 120_000 ? prev.m : m;
    }),
    Promise.all(tickers.map(t => fetchNav(t))),
  ]);
  const quotes: Record<string, LiveQuote> = {};
  tickers.forEach((t, i) => { quotes[t] = { etf: etfQuote(t, mis.get(t), navs[i]), nav: navs[i] }; });
  const data = { asOf: new Date().toISOString(), quotes };
  _quotes = { ts: Date.now(), key, data };
  return data;
}

export async function computeLiveContribution(fund: string, refresh = false): Promise<LiveContributionResult> {
  const ticker = fund.toUpperCase();
  const cfg = OVERSEAS_FUNDS.find(f => f.ticker === ticker);
  if (!cfg) throw new Error('請選擇清單內的海外主動式 ETF。');
  const cached = _res.get(ticker);
  if (!refresh && cached && Date.now() - cached.ts < RES_TTL) return cached.data;

  const hold = await latestHoldings(ticker);

  // 代號分流：台股 → MIS（失敗再退 Yahoo .TW/.TWO），其他 → Yahoo
  const meta = hold.rows.map(r => {
    const { yfTicker, fallback } = resolveYfTicker(r.raw, false);
    const isTw = /\.TWO?$/.test(yfTicker);
    return { ...r, yfTicker, fallback, isTw, twCode: isTw ? yfTicker.replace(/\.TWO?$/, '') : '',
      ccy: currencyForStockid(r.raw) ?? 'USD', country: countryOf(r.raw) };
  });
  const ccys = [...new Set(meta.map(m => m.ccy).filter(c => c !== 'TWD'))];
  const fxSym = (c: string) => (c === 'USD' ? 'TWD=X' : `${c}TWD=X`);
  const fundYf = PEER_GROUPS.overseas.items.find(i => i.ticker === ticker)?.yfTicker ?? `${ticker}.TW`;

  const [mis, yq, sectors, nav] = await Promise.all([
    fetchTwseLive([...meta.filter(m => m.isTw).map(m => m.twCode), ticker])
      .then(m => (m.size ? m : fetchTwseLive([...meta.filter(x => x.isTw).map(x => x.twCode), ticker])))
      .then(m => {
        // MIS 偶爾整批被擋（回安全性頁面）：2 分鐘內沿用上一次成功的報價，不要讓台股整批消失或掉回 Yahoo 延遲價
        if (m.size) { _lastMis.set(ticker, { ts: Date.now(), m }); return m; }
        const prev = _lastMis.get(ticker);
        return prev && Date.now() - prev.ts < 120_000 ? prev.m : m;
      }),
    yahooQuotes([
      ...meta.flatMap(m => (m.isTw ? [m.yfTicker, m.fallback ?? ''] : [m.yfTicker])).filter(Boolean),
      ...ccys.map(fxSym), fundYf,
    ]),
    Promise.all(meta.map(m => sectorOf(m.raw).catch(() => '其他／未分類'))),
    fetchNav(ticker),
  ]);

  const fxChg = new Map<string, number>([['TWD', 0]]);
  for (const c of ccys) {
    const q = yq.get(fxSym(c).toUpperCase());
    fxChg.set(c, q ? (q.price / q.prevClose - 1) * 100 : 0);
  }

  const unpriced: string[] = [];
  const stocks: LiveStock[] = meta.map((m, i) => {
    let price: number | null = null, prevClose: number | null = null, time: string | null = null;
    let state: 'open' | 'closed' = 'closed', source: LiveStock['source'] = null;
    if (m.isTw) {
      const t = mis.get(m.twCode);
      const px = t ? misPrice(m.twCode, t) : null;
      if (t && px != null && t.prevClose && t.prevClose > 0) {
        price = px; prevClose = t.prevClose; time = t.asOf; state = twState(t.date); source = 'MIS';
      }
    }
    if (price == null) {
      const q = yq.get(m.yfTicker.toUpperCase()) ?? (m.fallback ? yq.get(m.fallback.toUpperCase()) : undefined);
      if (q) { price = q.price; prevClose = q.prevClose; time = q.time; state = q.state; source = 'Yahoo'; }
    }
    const chg = price != null && prevClose ? (price / prevClose - 1) * 100 : null;
    if (chg == null) unpriced.push(m.raw);
    const fx = fxChg.get(m.ccy) ?? 0;
    const retTwd = chg == null ? null : ((1 + chg / 100) * (1 + fx / 100) - 1) * 100;
    return {
      id: m.id, raw: m.raw, name: m.name, country: m.country, sector: sectors[i], ccy: m.ccy, weight: m.weight,
      price, prevClose, chg, fxChg: fx,
      retTwd,
      contrib: retTwd == null ? 0 : (m.weight * retTwd) / 100,
      fxContrib: retTwd == null || chg == null ? 0 : (m.weight * (retTwd - chg)) / 100,
      time, state, source,
    };
  });

  // 市場彙總
  const mk = new Map<string, LiveStock[]>();
  for (const s of stocks) { if (!mk.has(s.country)) mk.set(s.country, []); mk.get(s.country)!.push(s); }
  const markets: LiveMarket[] = [...mk.entries()].map(([country, arr]) => {
    const priced = arr.filter(s => s.chg != null);
    const pw = priced.reduce((a, s) => a + s.weight, 0);
    const states = new Set(priced.map(s => s.state));
    const times = priced.map(s => s.time).filter(Boolean).sort() as string[];
    return {
      country, count: arr.length,
      weight: arr.reduce((a, s) => a + s.weight, 0),
      contrib: arr.reduce((a, s) => a + s.contrib, 0),
      fxContrib: arr.reduce((a, s) => a + s.fxContrib, 0),
      avgChg: pw > 0 ? priced.reduce((a, s) => a + s.weight * (s.chg as number), 0) / pw : null,
      state: (states.size > 1 ? 'mixed' : states.has('open') ? 'open' : 'closed') as LiveMarket['state'],
      time: times[times.length - 1] ?? null,
    };
  }).sort((a, b) => b.weight - a.weight);

  const sc = new Map<string, LiveSector>();
  for (const s of stocks) {
    const e = sc.get(s.sector) ?? { sector: s.sector, weight: 0, contrib: 0 };
    e.weight += s.weight; e.contrib += s.contrib; sc.set(s.sector, e);
  }

  const etf = etfQuote(ticker, mis.get(ticker), nav, yq.get(fundYf.toUpperCase()));

  const data: LiveContributionResult = {
    fund: ticker, fundName: cfg.name, holdingsDate: hold.date.replace(/\//g, '-'), asOf: new Date().toISOString(),
    etf, nav,
    stockTotal: stocks.reduce((a, s) => a + s.contrib, 0),
    fxTotal: stocks.reduce((a, s) => a + s.fxContrib, 0),
    pricedWeight: stocks.filter(s => s.chg != null).reduce((a, s) => a + s.weight, 0),
    cashWeight: hold.cash,
    markets, sectors: [...sc.values()].filter(s => s.weight >= 0.05).sort((a, b) => b.contrib - a.contrib),
    stocks: stocks.sort((a, b) => b.contrib - a.contrib), unpriced,
  };
  _res.set(ticker, { ts: Date.now(), data });
  return data;
}
