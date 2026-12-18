'use client';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { OVERSEAS_FUNDS } from '@/lib/overseasFunds';
import type { LiveContributionResult, LiveStock, LiveQuote } from '@/lib/liveContribution';

/* 即時漲跌貢獻（海外主動式 ETF）：此刻哪些持股在推升／拖累基金。
   貢獻（百分點）＝ 權重 × 該股最新漲跌。算法見 lib/liveContribution.ts。
   台股配色：紅＝漲／正貢獻，綠＝跌／負貢獻。 */

const TEXT = '#1C1C1E', SUB = '#6B6460', BORDER = '#E8E3DF', CARD = '#FFFFFF';
const UP = '#C00000', DOWN = '#1A6B45';
const MONO = "'IBM Plex Mono', 'Courier New', monospace";

const col = (v: number | null | undefined) => (v == null || Math.abs(v) < 1e-9 ? SUB : v > 0 ? UP : DOWN);
const pct = (v: number | null | undefined, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(d)}%`);
const pt = (v: number, d = 2) => `${v > 0 ? '+' : ''}${v.toFixed(d)}`;
const shortName = (s: string) => s.replace(/\s*(CORPORATION|CORP\.?|INC\.?|CO\.?,? ?LTD\.?|LTD\.?|HOLDINGS?|PLC|N\.V\.|S\.A\.|AG|SE)\s*$/i, '').trim() || s;
function tw(iso: string | null, withDate = true) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit',
    ...(withDate ? { month: '2-digit', day: '2-digit' } : {}),
  });
}
const stateLabel = (s: 'open' | 'closed' | 'mixed') => (s === 'open' ? '盤中' : s === 'mixed' ? '部分盤中' : '已收盤');

const th: React.CSSProperties = { padding: '6px 8px', fontSize: 12, color: SUB, fontWeight: 600, textAlign: 'right', borderBottom: `1px solid ${BORDER}`, whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '6px 8px', fontSize: 13, textAlign: 'right', borderBottom: `1px solid ${BORDER}`, fontFamily: MONO, whiteSpace: 'nowrap' };

function Bar({ v, max }: { v: number; max: number }) {
  const w = max > 0 ? Math.min(100, (Math.abs(v) / max) * 100) : 0;
  return (
    <div style={{ display: 'flex', width: 120, height: 10 }}>
      <div style={{ width: 60, display: 'flex', justifyContent: 'flex-end' }}>
        {v < 0 && <div style={{ width: `${w}%`, background: DOWN, opacity: 0.75 }} />}
      </div>
      <div style={{ width: 1, background: BORDER }} />
      <div style={{ width: 60 }}>{v > 0 && <div style={{ width: `${w}%`, height: '100%', background: UP, opacity: 0.75 }} />}</div>
    </div>
  );
}

function Box({ title, children, sub }: { title: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div style={{ border: `1px solid ${BORDER}`, borderRadius: 8, background: CARD, padding: '10px 14px', minWidth: 180, flex: '1 1 180px' }}>
      <div style={{ fontSize: 12, color: SUB }}>{title}</div>
      <div style={{ fontSize: 24, fontWeight: 700, fontFamily: MONO }}>{children}</div>
      {sub && <div style={{ fontSize: 12, color: SUB, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

/* 數字變動時閃一下：比上次大閃紅、比上次小閃綠（台股配色）。只比對畫面上顯示的位數，
   肉眼看不出的微小變動不閃。用「渲染期間依 prop 調整 state」的寫法，不需要 effect。 */
const FLASH_CSS = `
@keyframes lcUp { 0% { background: #FFB3B3; } 100% { background: transparent; } }
@keyframes lcDn { 0% { background: #A8E6C1; } 100% { background: transparent; } }
.lc-up { animation: lcUp 1.6s ease-out; }
.lc-dn { animation: lcDn 1.6s ease-out; }`;
function Flash({ v, d = 2, children }: { v: number | null | undefined; d?: number; children: React.ReactNode }) {
  const r = v == null ? null : Number(v.toFixed(d));
  const [prev, setPrev] = useState(r);
  const [tick, setTick] = useState({ n: 0, dir: 0 });
  if (r !== prev) {
    setPrev(r);
    if (r != null && prev != null) setTick(t => ({ n: t.n + 1, dir: r > prev ? 1 : -1 }));
  }
  return (
    <span key={tick.n} className={tick.n ? (tick.dir > 0 ? 'lc-up' : 'lc-dn') : undefined}
          style={{ borderRadius: 3, padding: '0 2px' }}>{children}</span>
  );
}

type SortKey = 'contrib' | 'chg' | 'weight';

/* 快速報價：每 3 秒只抓 ETF 市價＋預估淨值（輕量 API），讓上方數字比整份重算（含持股與海外報價）更即時。
   整份重算仍照「自動更新」的頻率；這裡的值會蓋過整份結果裡的 etf／nav。 */
const QUOTE_MS = 3000;
function useQuotes(funds: string[], enabled: boolean): Record<string, LiveQuote> {
  const [q, setQ] = useState<Record<string, LiveQuote>>({});
  const key = funds.join(',');
  useEffect(() => {
    if (!enabled || !key) return;
    let alive = true, busy = false;
    const tick = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const r = await fetch(`/api/live-contribution?quotes=${encodeURIComponent(key)}`, { cache: 'no-store' });
        const j = await r.json();
        if (alive && r.ok && j.quotes) setQ(prev => ({ ...prev, ...j.quotes }));
      } catch { /* 下一輪再試 */ } finally { busy = false; }
    };
    tick();
    const id = setInterval(tick, QUOTE_MS);
    return () => { alive = false; clearInterval(id); };
  }, [key, enabled]);
  return q;
}
function withQuote(r: LiveContributionResult, q?: LiveQuote): LiveContributionResult {
  return q ? { ...r, etf: q.etf ?? r.etf, nav: q.nav ?? r.nav } : r;
}

function SingleView() {
  const [fund, setFund] = useState('00409A');
  const [rawRes, setRes] = useState<LiveContributionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [auto, setAuto] = useState(10); // 自動更新秒數，0＝關閉
  const busy = useRef(false);
  const quotes = useQuotes([fund], auto > 0);
  const res = useMemo(() => (rawRes ? withQuote(rawRes, quotes[fund]) : null), [rawRes, quotes, fund]);
  const etf = quotes[fund]?.etf ?? rawRes?.etf ?? null;
  const nav = quotes[fund]?.nav ?? rawRes?.nav ?? null;
  const [market, setMarket] = useState('全部');
  const [openSec, setOpenSec] = useState<Set<string>>(new Set());
  const toggleSec = (k: string) => setOpenSec(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const [sort, setSort] = useState<{ k: SortKey; asc: boolean }>({ k: 'contrib', asc: false });

  const load = useCallback(async (f: string) => {
    if (busy.current) return; // 上一次還沒回來就不重複打
    busy.current = true;
    setLoading(true); setErr('');
    try {
      const r = await fetch(`/api/live-contribution?fund=${encodeURIComponent(f)}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
      setRes(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '讀取失敗');
    } finally { busy.current = false; setLoading(false); }
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- 換基金時抓一次資料（外部 API 同步）
  useEffect(() => { load(fund); }, [fund, load]);
  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(fund); }, auto * 1000);
    return () => clearInterval(id);
  }, [auto, fund, load]);

  const rows = useMemo(() => {
    if (!res) return [];
    const arr = res.stocks.filter(s => market === '全部' || s.country === market);
    const val = (s: LiveStock) => (sort.k === 'chg' ? s.chg ?? -1e9 : s[sort.k]);
    return [...arr].sort((a, b) => (sort.asc ? val(a) - val(b) : val(b) - val(a)));
  }, [res, market, sort]);

  const total = res ? res.stockTotal : 0; // 已含匯率
  const maxC = Math.max(0.0001, ...rows.map(s => Math.abs(s.contrib)));
  const maxM = res ? Math.max(0.0001, ...res.markets.map(m => Math.abs(m.contrib))) : 1;
  const maxS = res ? Math.max(0.0001, ...res.sectors.map(m => Math.abs(m.contrib))) : 1;
  const ups = res ? res.stocks.filter(s => s.contrib > 0).slice(0, 5) : [];
  const downs = res ? [...res.stocks].filter(s => s.contrib < 0).sort((a, b) => a.contrib - b.contrib).slice(0, 5) : [];
  const nm = (s: LiveStock) => shortName(s.name) || s.raw;

  const sortTh = (k: SortKey, label: React.ReactNode) => (
    <th style={{ ...th, cursor: 'pointer', color: sort.k === k ? TEXT : SUB }}
        onClick={() => setSort(s => ({ k, asc: s.k === k ? !s.asc : false }))}>
      {label} {sort.k === k ? (sort.asc ? '▲' : '▼') : '↕'}
    </th>
  );

  return (
    <div style={{ color: TEXT, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 控制列 */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
        <label>基金{' '}
          <select value={fund} onChange={e => { setRes(null); setMarket('全部'); setFund(e.target.value); }} style={{ padding: '4px 6px' }}>
            {OVERSEAS_FUNDS.map(f => <option key={f.ticker} value={f.ticker}>{f.ticker} {f.name}</option>)}
          </select>
        </label>
        <button onClick={() => load(fund)} disabled={loading}
          style={{ padding: '4px 12px', border: `1px solid ${BORDER}`, borderRadius: 6, background: '#F5F3F0', cursor: 'pointer' }}>
          {loading ? '更新中…' : '立即更新'}
        </button>
        <label style={{ fontSize: 13 }}>自動更新{' '}
          <select value={auto} onChange={e => setAuto(Number(e.target.value))} style={{ padding: '3px 4px' }}>
            <option value={10}>每 10 秒</option>
            <option value={30}>每 30 秒</option>
            <option value={60}>每 1 分鐘</option>
            <option value={0}>關閉</option>
          </select>
        </label>
        {res && <span style={{ fontSize: 12, color: SUB }}>最後更新 {new Date(res.asOf).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })}</span>}
      </div>

      {err && <div style={{ color: UP, fontSize: 13 }}>讀取失敗：{err}</div>}
      {!res && loading && <div style={{ color: SUB, fontSize: 13 }}>抓取持股與即時報價中，第一次約需 10–30 秒（市價與淨值會先出來）…</div>}

      {/* 總覽：市價／淨值／折溢價走快速報價，持股還在算時就先顯示 */}
      {(etf || nav || res) && (<>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Box title={`${fund} 最新市價`}
               sub={etf ? `昨收 ${etf.prevClose} · 報價時間 ${tw(etf.time)}` : '查無市價'}>
            {etf ? (
              <span style={{ color: col(etf.chg), display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                <Flash v={etf.price}><span style={{ fontSize: 34 }}>{etf.price.toFixed(2)}</span></Flash>
                <Flash v={etf.chg}><span style={{ fontSize: 20 }}>
                  {etf.chg > 0 ? '▲' : etf.chg < 0 ? '▼' : ''}{Math.abs(etf.price - etf.prevClose).toFixed(2)}
                  {' '}({pct(etf.chg)})
                </span></Flash>
              </span>
            ) : '—'}
          </Box>
          {nav && (
            <Box title="即時預估淨值"
                 sub={<>昨日淨值 {nav.prePnav}{nav.preDate && `（${nav.preDate}）`} · 更新 {nav.time.slice(11, 19) || '—'} · {nav.refUrl ? <a href={nav.refUrl} target="_blank" rel="noreferrer" style={{ color: SUB }}>{nav.source}</a> : nav.source}</>}>
              <span style={{ color: col(nav.navChgPct), display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                <Flash v={nav.pnav}><span style={{ fontSize: 34 }}>{nav.pnav.toFixed(2)}</span></Flash>
                <Flash v={nav.navChgPct}><span style={{ fontSize: 20 }}>
                  {nav.navChgPct > 0 ? '▲' : nav.navChgPct < 0 ? '▼' : ''}{Math.abs(nav.pnav - nav.prePnav).toFixed(2)}
                  {' '}({pct(nav.navChgPct)})
                </span></Flash>
              </span>
            </Box>
          )}
          {nav && etf && (() => {
            const dp = (etf.price / nav.pnav - 1) * 100;
            return (
              <Box title="折溢價（市價 vs 預估淨值）"
                   sub={<>{dp > 0.005 ? '市價比淨值貴（溢價）' : dp < -0.005 ? '市價比淨值便宜（折價）' : '市價≈淨值'}
                     {nav.dpPct != null && <> · 官網公布 {pct(nav.dpPct)}</>}</>}>
                <Flash v={dp}><span style={{ fontSize: 34, color: dp > 0.005 ? UP : dp < -0.005 ? DOWN : SUB }}>
                  {dp > 0.005 ? '溢價 ' : dp < -0.005 ? '折價 ' : ''}{pct(dp)}
                </span></Flash>
              </Box>
            );
          })()}
          {res && <Box title="持股估算漲跌（含匯率）"
               sub={<>股價 <b style={{ color: col(res.stockTotal - res.fxTotal) }}>{pct(res.stockTotal - res.fxTotal)}</b>、匯率 <b style={{ color: col(res.fxTotal) }}>{pct(res.fxTotal)}</b>
                 {nav && <> · 對照淨值 <b style={{ color: col(nav.navChgPct) }}>{pct(nav.navChgPct)}</b></>}</>}>
            <Flash v={total}><span style={{ color: col(total) }}>{pct(total)}</span></Flash>
          </Box>}
        </div>
        <div style={{ fontSize: 12, color: SUB, marginTop: -8 }}>
          {res && <>採用 {res.holdingsDate} 公布的持股：股票 {res.stocks.length} 檔，佔 {res.pricedWeight.toFixed(1)}%；現金／其他 {res.cashWeight.toFixed(1)}%。</>}
          {nav ? ` 預估淨值與官網折溢價來自${nav.source}（投信約 15 秒更新一次）；市價與淨值每 3 秒抓一次，折溢價用最新市價即時重算。` : ' 這檔查不到投信公布的即時預估淨值，所以不顯示淨值與折溢價。'}
        </div>

      </>)}

      {res && (<>
        <div style={{ fontSize: 14, lineHeight: 1.8, background: '#FAF8F6', border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 12px' }}>
          <div><b style={{ color: UP }}>主要推升：</b>
            {ups.length ? ups.map((s, i) => <span key={s.id}>{i > 0 && '、'}{nm(s)} <Flash v={s.contrib}><span style={{ color: UP, fontFamily: MONO }}>{pt(s.contrib)}</span></Flash></span>) : '無'}
          </div>
          <div><b style={{ color: DOWN }}>主要拖累：</b>
            {downs.length ? downs.map((s, i) => <span key={s.id}>{i > 0 && '、'}{nm(s)} <Flash v={s.contrib}><span style={{ color: DOWN, fontFamily: MONO }}>{pt(s.contrib)}</span></Flash></span>) : '無'}
          </div>
          <div style={{ fontSize: 12, color: SUB }}>數字是「對基金的貢獻」，單位是百分點，已含匯率；例如 +0.50 表示這檔讓基金漲了約 0.5%。</div>
        </div>

        {/* 各市場 */}
        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>各市場貢獻</div>
          <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>各國交易時間不同：「已收盤」代表用的是最近一次收盤（例如美股白天看到的是昨晚的收盤），「盤中」代表此刻的即時價。點市場可篩選下方個股。</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 640 }}>
              <thead><tr>
                <th style={{ ...th, textAlign: 'left' }}>市場</th><th style={th}>權重</th><th style={th}>平均漲跌</th>
                <th style={th}>對基金貢獻<div style={{ fontSize: 10, fontWeight: 400 }}>含匯率</div></th><th style={th}></th><th style={th}>其中匯率</th><th style={th}>報價狀態</th>
              </tr></thead>
              <tbody>
                {res.markets.map(m => (
                  <tr key={m.country} onClick={() => setMarket(x => (x === m.country ? '全部' : m.country))}
                      style={{ cursor: 'pointer', background: market === m.country ? '#FFF6E5' : undefined }}>
                    <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>{m.country} <span style={{ color: SUB, fontSize: 12 }}>{m.count} 檔</span></td>
                    <td style={td}>{m.weight.toFixed(1)}%</td>
                    <td style={{ ...td, color: col(m.avgChg) }}><Flash v={m.avgChg}>{pct(m.avgChg)}</Flash></td>
                    <td style={{ ...td, color: col(m.contrib), fontWeight: 700 }}><Flash v={m.contrib}>{pt(m.contrib)}</Flash></td>
                    <td style={td}><Bar v={m.contrib} max={maxM} /></td>
                    <td style={{ ...td, color: col(m.fxContrib) }}>{m.country === '台灣' ? '—' : pt(m.fxContrib)}</td>
                    <td style={{ ...td, fontFamily: 'inherit', fontSize: 12 }}>
                      <span style={{ color: m.state === 'closed' ? SUB : UP, fontWeight: 600 }}>{stateLabel(m.state)}</span> {tw(m.time)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* 產業 */}
        <div>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>各產業貢獻</div>
          <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>點產業可展開，看是哪幾檔在漲、哪幾檔在跌（可同時展開多個）。</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 640 }}>
              <thead><tr>
                <th style={{ ...th, textAlign: 'left' }}>產業</th><th style={th}>權重</th><th style={th}>漲／跌檔數<div style={{ fontSize: 10, fontWeight: 400 }}>展開後：最新股價、漲跌</div></th>
                <th style={th}>對基金貢獻<div style={{ fontSize: 10, fontWeight: 400 }}>含匯率</div></th><th style={th}></th>
              </tr></thead>
              <tbody>
                {res.sectors.map(sec => {
                  const list = res.stocks.filter(x => x.sector === sec.sector).sort((a, b) => b.contrib - a.contrib);
                  const nUp = list.filter(x => (x.chg ?? 0) > 0).length, nDn = list.filter(x => (x.chg ?? 0) < 0).length;
                  const open = openSec.has(sec.sector);
                  return (
                    <React.Fragment key={sec.sector}>
                      <tr onClick={() => toggleSec(sec.sector)} style={{ cursor: 'pointer', background: open ? '#FFF6E5' : undefined }}>
                        <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>
                          <span style={{ display: 'inline-block', width: 14, color: SUB }}>{open ? '▾' : '▸'}</span>{sec.sector}
                        </td>
                        <td style={td}>{sec.weight.toFixed(1)}%</td>
                        <td style={td}><span style={{ color: UP }}>{nUp}</span> / <span style={{ color: DOWN }}>{nDn}</span></td>
                        <td style={{ ...td, color: col(sec.contrib), fontWeight: 700 }}><Flash v={sec.contrib}>{pt(sec.contrib)}</Flash></td>
                        <td style={td}><Bar v={sec.contrib} max={maxS} /></td>
                      </tr>
                      {open && list.map(x => (
                        <tr key={sec.sector + x.id} style={{ background: '#FFFBF3' }}>
                          <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', paddingLeft: 30, fontSize: 12 }}>
                            {nm(x)} <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{x.raw}</span>
                            <span style={{ color: SUB, fontSize: 11 }}> · {x.country}</span>
                          </td>
                          <td style={{ ...td, fontSize: 12 }}>{x.weight.toFixed(2)}%</td>
                          <td style={{ ...td, fontSize: 12 }}>
                            <Flash v={x.price}><b style={{ color: col(x.chg) }}>{x.price == null ? '—' : x.price.toLocaleString('en-US', { maximumFractionDigits: 2 })}</b></Flash>
                            <span style={{ color: SUB, fontSize: 10 }}> {x.ccy} </span>
                            <span style={{ color: col(x.chg) }}>{pct(x.chg)}</span>
                          </td>
                          <td style={{ ...td, fontSize: 12, color: col(x.contrib), fontWeight: 600 }}><Flash v={x.contrib}>{x.chg == null ? '—' : pt(x.contrib)}</Flash></td>
                          <td style={td}><Bar v={x.contrib} max={maxS} /></td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* 個股 */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
            <span style={{ fontWeight: 700 }}>每檔持股</span>
            {['全部', ...res.markets.map(m => m.country)].map(c => (
              <button key={c} onClick={() => setMarket(c)}
                style={{ padding: '2px 10px', fontSize: 12, borderRadius: 12, cursor: 'pointer',
                  border: `1px solid ${market === c ? TEXT : BORDER}`, background: market === c ? TEXT : CARD, color: market === c ? '#fff' : TEXT }}>
                {c}
              </button>
            ))}
            <span style={{ fontSize: 12, color: SUB }}>點欄位標題可排序</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 720 }}>
              <thead><tr>
                <th style={{ ...th, textAlign: 'left' }}>股票</th><th style={th}>市場</th>
                <th style={th}>最新股價</th>
                {sortTh('weight', '權重')}
                {sortTh('chg', <>漲跌<div style={{ fontSize: 10, fontWeight: 400 }}>當地股價</div></>)}
                {sortTh('contrib', <>對基金貢獻<div style={{ fontSize: 10, fontWeight: 400 }}>百分點・含匯率</div></>)}
                <th style={th}></th><th style={th}>報價時間</th>
              </tr></thead>
              <tbody>
                {rows.map(s => (
                  <tr key={s.id}>
                    <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>
                      {nm(s)} <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{s.raw}</span>
                      <div style={{ color: SUB, fontSize: 11 }}>{s.sector}</div>
                    </td>
                    <td style={{ ...td, fontFamily: 'inherit' }}>{s.country}</td>
                    <td style={{ ...td, fontSize: 15, fontWeight: 600, color: col(s.chg) }}>
                      <Flash v={s.price}>{s.price == null ? '—' : s.price.toLocaleString('en-US', { maximumFractionDigits: 2 })}</Flash>
                      <div style={{ fontSize: 10, color: SUB, fontWeight: 400 }}>{s.ccy}</div>
                    </td>
                    <td style={td}>{s.weight.toFixed(2)}%</td>
                    <td style={{ ...td, color: col(s.chg) }}><Flash v={s.chg}>{pct(s.chg)}</Flash>
                      {s.ccy !== 'TWD' && s.retTwd != null && <div style={{ fontSize: 10, color: SUB }}>換台幣 {pct(s.retTwd)}</div>}
                    </td>
                    <td style={{ ...td, color: col(s.contrib), fontWeight: 700 }}><Flash v={s.contrib}>{s.chg == null ? '—' : pt(s.contrib)}</Flash></td>
                    <td style={td}><Bar v={s.contrib} max={maxC} /></td>
                    <td style={{ ...td, fontSize: 12, color: SUB }}>
                      {s.state === 'open' && <span style={{ color: UP, fontFamily: 'inherit' }}>盤中 </span>}{tw(s.time)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {res.unpriced.length > 0 && (
            <div style={{ fontSize: 12, color: SUB, marginTop: 6 }}>查不到報價（未計入）：{res.unpriced.join('、')}</div>
          )}
        </div>

        <details style={{ fontSize: 12, color: SUB, lineHeight: 1.8 }}>
          <summary style={{ cursor: 'pointer' }}>怎麼算的？為什麼跟市價漲跌不完全一樣？</summary>
          <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
            <li>對基金貢獻（百分點）＝ 權重 × 換成台幣後的漲跌，已含匯率。例：權重 5%、股價漲 10%、美元兌台幣漲 1% → 台幣計漲 11.1% → 貢獻 +0.56，其中匯率約 +0.06。</li>
            <li>權重用最新一筆公布的持股（{res.holdingsDate}），也就是今天開盤前基金手上的部位。</li>
            <li>台股用證交所即時報價（約 5 秒一筆）；美股用 Yahoo 即時報價；日、韓等其他市場 Yahoo 免費報價約延遲 15–20 分鐘。每個市場用的是「最近一個交易時段」：美股在台灣白天顯示的是昨晚收盤。</li>
            <li>匯率用今天外幣兌台幣的即時漲跌（對應今天的淨值）。台幣貶值時，海外持股換回台幣會變多，是正貢獻。「美股收盤影響」分頁用的是前一個美股交易日到當天的匯率，所以兩頁的數字仍可能差一點。</li>
            <li>折溢價 ＝ 市價 ÷ 預估淨值 − 1。正的是溢價（買貴了），負的是折價（買便宜了）。預估淨值由投信依持股即時報價估算，日、韓股的報價可能有延遲。</li>
            <li>估算漲跌 ≠ 市價漲跌，差距來自：ETF 市價的折溢價、經理人今天的換股、現金與期貨部位、各市場時間差、費用。</li>
          </ul>
        </details>
      </>)}
    </div>
  );
}

/* ───────────── 外層：單檔分析／競品比較 切換 ───────────── */
export default function LiveContributionTab() {
  const [mode, setMode] = useState<'single' | 'compare'>('single');
  const btn = (k: 'single' | 'compare', label: string) => (
    <button onClick={() => setMode(k)}
      style={{ padding: '6px 16px', fontSize: 14, cursor: 'pointer', border: `1px solid ${mode === k ? TEXT : BORDER}`,
        background: mode === k ? TEXT : CARD, color: mode === k ? '#fff' : TEXT, fontWeight: 600,
        borderRadius: k === 'single' ? '6px 0 0 6px' : '0 6px 6px 0' }}>{label}</button>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <style>{FLASH_CSS}</style>
      <div style={{ display: 'flex' }}>{btn('single', '單檔分析')}{btn('compare', '競品比較')}</div>
      {mode === 'single' ? <SingleView /> : <PeerCompare />}
    </div>
  );
}

/* ───────────── 競品比較 ─────────────
   每檔各打一次 /api/live-contribution（伺服器 5 秒快取），同一檔股票在各基金用同一個報價，
   所以「差異」只來自持股與權重不同：基準貢獻 − 對手貢獻 ＝ 權重差 × 該股台幣漲跌。 */
const DEFAULT_PEERS = ['00409A', '00988A', '00411A', '00990A'];
type Diff = { key: string; label: string; sub?: string; bw: number; rw: number; bc: number; rc: number; d: number;
  ret?: number | null; tag?: string; price?: number | null; ccy?: string; chg?: number | null };

/* 可排序表頭：點一次由大到小，再點一次由小到大 */
type SortState = { k: string; asc: boolean } | null;
function SortTh({ k, sort, setSort, children, left }: {
  k: string; sort: SortState; setSort: (s: SortState) => void; children: React.ReactNode; left?: boolean;
}) {
  const on = sort?.k === k;
  return (
    <th style={{ ...th, cursor: 'pointer', color: on ? TEXT : SUB, textAlign: left ? 'left' : 'right' }}
        onClick={() => setSort({ k, asc: on ? !sort!.asc : false })}>
      {children} <span style={{ fontSize: 10 }}>{on ? (sort!.asc ? '▲' : '▼') : '↕'}</span>
    </th>
  );
}
function sortBy<T>(list: T[], sort: SortState, val: (x: T, k: string) => number | string | null | undefined): T[] {
  if (!sort) return list;
  const dir = sort.asc ? 1 : -1;
  return [...list].sort((a, b) => {
    const va = val(a, sort.k), vb = val(b, sort.k);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; if (vb == null) return -1; // 空值永遠排最後
    if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb), 'zh-Hant') * dir;
    return (va - vb) * dir;
  });
}

function DiffTable({ title, list, isStock, base, rival }: { title: string; list: Diff[]; isStock?: boolean; base: string; rival: string }) {
  const [sort, setSort] = useState<SortState>(null); // null＝維持預設順序（差距由大到小）
  const mx = Math.max(0.0001, ...list.map(x => Math.abs(x.d)));
  const val = (x: Diff, k: string) => k === 'name' ? x.label : (x as unknown as Record<string, number | null | undefined>)[k];
  const rows = sortBy(list, sort, val);
  const S = (k: string, c: React.ReactNode, left?: boolean) => <SortTh k={k} sort={sort} setSort={setSort} left={left}>{c}</SortTh>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: isStock ? 900 : 680 }}>
        <thead><tr>
          {S('name', title, true)}
          {isStock && S('price', '最新股價')}
          {isStock && S('chg', <>漲跌<div style={{ fontSize: 10, fontWeight: 400 }}>當地股價</div></>)}
          {isStock && S('ret', <>漲跌<div style={{ fontSize: 10, fontWeight: 400 }}>換台幣</div></>)}
          {S('bw', `${base} 權重`)}{S('rw', `${rival} 權重`)}
          {S('bc', `${base} 貢獻`)}{S('rc', `${rival} 貢獻`)}
          {S('d', <>差距<div style={{ fontSize: 10, fontWeight: 400 }}>{base} − {rival}</div></>)}<th style={th}></th>
        </tr></thead>
        <tbody>
          {rows.map(x => (
            <tr key={x.key}>
              <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>
                {x.label}{x.sub && <span style={{ color: SUB, fontSize: 11 }}> {x.sub}</span>}
                {x.tag && <div style={{ color: SUB, fontSize: 11 }}>{x.tag}</div>}
              </td>
              {isStock && <td style={{ ...td, fontSize: 15, fontWeight: 600, color: col(x.chg) }}>
                <Flash v={x.price}>{x.price == null ? '—' : x.price.toLocaleString('en-US', { maximumFractionDigits: 2 })}</Flash>
                <div style={{ fontSize: 10, color: SUB, fontWeight: 400 }}>{x.ccy}</div>
              </td>}
              {isStock && <td style={{ ...td, color: col(x.chg) }}><Flash v={x.chg}>{pct(x.chg)}</Flash></td>}
              {isStock && <td style={{ ...td, color: col(x.ret) }}><Flash v={x.ret}>{pct(x.ret)}</Flash></td>}
              <td style={td}>{x.bw ? `${x.bw.toFixed(2)}%` : '—'}</td>
              <td style={td}>{x.rw ? `${x.rw.toFixed(2)}%` : '—'}</td>
              <td style={{ ...td, color: col(x.bc) }}><Flash v={x.bc}>{x.bw ? pt(x.bc) : '—'}</Flash></td>
              <td style={{ ...td, color: col(x.rc) }}><Flash v={x.rc}>{x.rw ? pt(x.rc) : '—'}</Flash></td>
              <td style={{ ...td, color: col(x.d), fontWeight: 700 }}><Flash v={x.d}>{pt(x.d)}</Flash></td>
              <td style={td}><Bar v={x.d} max={mx} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* 各投信持股表的公司名寫法不一（例：'ADVANCED MICRO DEVICES.amd us(超微半導體公司)'、
   'CLOUDFLARE INC - CLASS A'）：括號內有中文就用括號內的；跨基金挑一個含中文的名字優先。 */
const CJK = /[\u4e00-\u9fff]/;
function cleanName(n: string): string {
  const paren = n.match(/[(（]([^()（）]*[\u4e00-\u9fff][^()（）]*)[)）]/);
  if (paren) return paren[1].replace(/公司$/, '').trim();
  return shortName(n.replace(/\s*[(（][^()（）]*[)）]\s*$/, '').replace(/\s*-?\s*(CLASS|CL)\s*[A-Z]\b.*$/i, '').replace(/\.[a-z]+\s+[a-z]{2}\b.*$/, '').trim());
}

function PeerCompare() {
  const [sel, setSel] = useState<string[]>(DEFAULT_PEERS);
  const [data, setData] = useState<Record<string, LiveContributionResult | { error: string }>>({});
  const [loading, setLoading] = useState(false);
  const [auto, setAuto] = useState(10);
  const [base, setBase] = useState('00409A');
  const [rival, setRival] = useState('00988A');
  const [asOf, setAsOf] = useState('');
  const [stockView, setStockView] = useState<'all' | 'win' | 'lose'>('all');
  const [fsort, setFsort] = useState<SortState>({ k: 'est', asc: false });
  const busy = useRef(false);

  const load = useCallback(async (funds: string[]) => {
    if (busy.current || !funds.length) return;
    busy.current = true; setLoading(true);
    try {
      const out = await Promise.all(funds.map(async f => {
        try {
          const r = await fetch(`/api/live-contribution?fund=${encodeURIComponent(f)}`, { cache: 'no-store' });
          const j = await r.json();
          return [f, !r.ok || j.error ? { error: j.error || `HTTP ${r.status}` } : j] as const;
        } catch (e) { return [f, { error: e instanceof Error ? e.message : '讀取失敗' }] as const; }
      }));
      setData(prev => ({ ...prev, ...Object.fromEntries(out) }));
      setAsOf(new Date().toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }));
    } finally { busy.current = false; setLoading(false); }
  }, []);

  useEffect(() => { load(sel); }, [sel, load]);
  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => { if (document.visibilityState === 'visible') load(sel); }, auto * 1000);
    return () => clearInterval(id);
  }, [auto, sel, load]);

  const quotes = useQuotes(sel, auto > 0);
  const ok = (f: string) => { const d = data[f]; return d && !('error' in d) ? withQuote(d, quotes[f]) : null; };
  // 市價／淨值：持股還沒算完時也先用快速報價顯示
  const qe = (f: string, r: LiveContributionResult | null) => r?.etf ?? quotes[f]?.etf ?? null;
  const qn = (f: string, r: LiveContributionResult | null) => r?.nav ?? quotes[f]?.nav ?? null;
  const rows = sel.map(f => ({ f, r: ok(f), err: data[f] && 'error' in data[f] ? (data[f] as { error: string }).error : '' }));
  const sorted = sortBy(rows, fsort, (x, k) => {
    const r = x.r;
    if (k === 'name') return x.f;
    const e = qe(x.f, r), n = qn(x.f, r);
    if (k === 'price') return e?.price; if (k === 'mkt') return e?.chg;
    if (k === 'navv') return n?.pnav; if (k === 'nav') return n?.navChgPct;
    if (k === 'dp') return n && e ? (e.price / n.pnav - 1) * 100 : null;
    if (!r) return null;
    if (k === 'est') return r.stockTotal; if (k === 'fx') return r.fxTotal;
    if (k.startsWith('c:')) return r.markets.find(m => m.country === k.slice(2))?.contrib;
    return null;
  });
  const FS = (k: string, c: React.ReactNode, left?: boolean) => <SortTh k={k} sort={fsort} setSort={setFsort} left={left}>{c}</SortTh>;
  const countries = useMemo(() => {
    const w = new Map<string, number>();
    for (const { r } of rows) for (const m of r?.markets ?? []) w.set(m.country, (w.get(m.country) ?? 0) + m.weight);
    return [...w.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, sel]);
  const nameOf = (f: string) => OVERSEAS_FUNDS.find(x => x.ticker === f)?.name ?? '';
  const toggle = (f: string) => setSel(p => (p.includes(f) ? p.filter(x => x !== f) : [...p, f]));
  const B = ok(base), R = ok(rival);
  const nameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of sel) {
      const d = data[f];
      if (!d || 'error' in d) continue;
      for (const st of d.stocks) {
        const n = cleanName(st.name || st.raw);
        const cur = m.get(st.id);
        if (!cur || (!CJK.test(cur) && CJK.test(n))) m.set(st.id, n);
      }
    }
    return m;
  }, [data, sel]);
  const nmOf = (st: LiveStock) => nameMap.get(st.id) || st.raw;

  // 差異拆解
  const diff = useMemo(() => {
    if (!B || !R) return null;
    const mk = (getKey: (s: LiveStock) => string) => {
      const m = new Map<string, Diff>();
      const add = (s: LiveStock, side: 'b' | 'r') => {
        const k = getKey(s);
        const e = m.get(k) ?? { key: k, label: k, bw: 0, rw: 0, bc: 0, rc: 0, d: 0 };
        if (side === 'b') { e.bw += s.weight; e.bc += s.contrib; } else { e.rw += s.weight; e.rc += s.contrib; }
        m.set(k, e);
      };
      B.stocks.forEach(s => add(s, 'b')); R.stocks.forEach(s => add(s, 'r'));
      return [...m.values()].map(e => ({ ...e, d: e.bc - e.rc }));
    };
    const byMarket = mk(s => s.country).sort((a, b) => b.d - a.d);
    const bySector = mk(s => s.sector).filter(e => Math.abs(e.d) >= 0.005).sort((a, b) => b.d - a.d);
    const info = new Map<string, LiveStock>();
    [...R.stocks, ...B.stocks].forEach(s => info.set(s.id, s));
    const byStock = mk(s => s.id).map(e => {
      const s = info.get(e.key)!;
      const tag = e.rw === 0 ? `只有 ${base} 有` : e.bw === 0 ? `只有 ${rival} 有` : e.bw > e.rw ? `${base} 權重較高` : `${rival} 權重較高`;
      return { ...e, label: nmOf(s), sub: `${s.raw} · ${s.country}`, ret: s.retTwd, chg: s.chg, price: s.price, ccy: s.ccy, tag };
    });
    return {
      total: B.stockTotal - R.stockTotal, byMarket, bySector,
      all: [...byStock].sort((a, b) => b.d - a.d),
      win: byStock.filter(x => x.d > 0.0005).sort((a, b) => b.d - a.d).slice(0, 10),
      lose: byStock.filter(x => x.d < -0.0005).sort((a, b) => a.d - b.d).slice(0, 10),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [B, R, base, rival, nameMap]);

  const top3 = (r: LiveContributionResult, up: boolean) =>
    (up ? r.stocks.filter(s => s.contrib > 0) : [...r.stocks].filter(s => s.contrib < 0).sort((a, b) => a.contrib - b.contrib))
      .slice(0, 3).map(s => `${nmOf(s)} ${pt(s.contrib)}`).join('、') || '—';

  return (
    <div style={{ color: TEXT, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 控制列 */}
      <div style={{ display: 'flex', gap: '6px 14px', alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <span style={{ fontWeight: 600 }}>比較哪些：</span>
        {OVERSEAS_FUNDS.map(f => (
          <label key={f.ticker} style={{ whiteSpace: 'nowrap', cursor: 'pointer' }}>
            <input type="checkbox" checked={sel.includes(f.ticker)} onChange={() => toggle(f.ticker)} /> {f.ticker} {f.name.replace(/^主動/, '')}
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
        <button onClick={() => load(sel)} disabled={loading}
          style={{ padding: '4px 12px', border: `1px solid ${BORDER}`, borderRadius: 6, background: '#F5F3F0', cursor: 'pointer' }}>
          {loading ? '更新中…' : '立即更新'}
        </button>
        <label style={{ fontSize: 13 }}>自動更新{' '}
          <select value={auto} onChange={e => setAuto(Number(e.target.value))} style={{ padding: '3px 4px' }}>
            <option value={10}>每 10 秒</option><option value={30}>每 30 秒</option>
            <option value={60}>每 1 分鐘</option><option value={0}>關閉</option>
          </select>
        </label>
        {asOf && <span style={{ fontSize: 12, color: SUB }}>最後更新 {asOf}</span>}
        {loading && !asOf && <span style={{ fontSize: 12, color: SUB }}>第一次抓多檔基金的持股與報價，約需 20–60 秒…</span>}
      </div>

      {/* ① 總表 */}
      <div>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>① 今天誰漲得多？</div>
        <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>預設依「持股估算漲跌（含匯率）」由高到低排，點欄位標題可改排序。各市場欄位是該市場對基金的貢獻（百分點）。市價與預估淨值每 3 秒更新；預估淨值是各投信官網公布的數字（滑鼠指到淨值可看來源）。</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 900 }}>
            <thead><tr>
              {FS('name', '基金', true)}{FS('price', '最新市價')}{FS('mkt', '市價漲跌')}
              {FS('navv', '預估淨值')}{FS('nav', '淨值漲跌')}{FS('dp', '折溢價')}
              {FS('est', <>持股估算<div style={{ fontSize: 10, fontWeight: 400 }}>含匯率</div></>)}{FS('fx', '其中匯率')}
              {countries.map(c => <React.Fragment key={c}>{FS(`c:${c}`, c)}</React.Fragment>)}
              <th style={{ ...th, textAlign: 'left' }}>主要推升</th><th style={{ ...th, textAlign: 'left' }}>主要拖累</th>
            </tr></thead>
            <tbody>
              {sorted.map(({ f, r, err }) => (
                <tr key={f} style={{ background: f === base ? '#FFF6E5' : undefined }}>
                  <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>
                    <b>{f}</b> <span style={{ color: SUB, fontSize: 12 }}>{nameOf(f).replace(/^主動/, '')}</span>
                    {r && <div style={{ color: SUB, fontSize: 11 }}>持股 {r.holdingsDate}</div>}
                    {err && <div style={{ color: UP, fontSize: 11, whiteSpace: 'normal' }}>讀取失敗：{err}</div>}
                    {!r && !err && <div style={{ color: SUB, fontSize: 11 }}>讀取中…</div>}
                  </td>
                  <td style={{ ...td, fontSize: 16, fontWeight: 700, color: col(qe(f, r)?.chg) }}>{qe(f, r) ? <Flash v={qe(f, r)!.price}>{qe(f, r)!.price.toFixed(2)}</Flash> : '—'}
                    {qe(f, r) && <div style={{ fontSize: 10, color: SUB, fontWeight: 400 }}>昨收 {qe(f, r)!.prevClose}</div>}</td>
                  <td style={{ ...td, color: col(qe(f, r)?.chg) }}><Flash v={qe(f, r)?.chg}>{pct(qe(f, r)?.chg)}</Flash></td>
                  <td title={qn(f, r) ? `${qn(f, r)!.source} ${qn(f, r)!.time}` : undefined} style={{ ...td, fontSize: 16, fontWeight: 700, color: col(qn(f, r)?.navChgPct) }}>{qn(f, r) ? <Flash v={qn(f, r)!.pnav}>{qn(f, r)!.pnav.toFixed(2)}</Flash> : '—'}
                    {qn(f, r) && <div style={{ fontSize: 10, color: SUB, fontWeight: 400 }}>{qn(f, r)!.source.replace('投信官網', '')}</div>}</td>
                  <td style={{ ...td, color: col(qn(f, r)?.navChgPct) }}>{qn(f, r) ? <Flash v={qn(f, r)!.navChgPct}>{pct(qn(f, r)!.navChgPct)}</Flash> : '—'}</td>
                  <td style={td}>{qn(f, r) && qe(f, r)! ? (() => { const dp = (qe(f, r)!.price / qn(f, r)!.pnav - 1) * 100; return <span style={{ color: dp > 0.005 ? UP : dp < -0.005 ? DOWN : SUB }}><Flash v={dp}>{pct(dp)}</Flash></span>; })() : '—'}</td>
                  <td style={{ ...td, color: col(r?.stockTotal), fontWeight: 700, fontSize: 15 }}>{r ? <Flash v={r.stockTotal}>{pct(r.stockTotal)}</Flash> : '—'}</td>
                  <td style={{ ...td, color: col(r?.fxTotal) }}>{r ? pt(r.fxTotal) : '—'}</td>
                  {countries.map(c => {
                    const m = r?.markets.find(x => x.country === c);
                    return <td key={c} style={{ ...td, color: col(m?.contrib) }}>
                      {m ? <><Flash v={m.contrib}>{pt(m.contrib)}</Flash><div style={{ color: SUB, fontSize: 10 }}>權重 {m.weight.toFixed(0)}%</div></> : '—'}
                    </td>;
                  })}
                  <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', fontSize: 12, whiteSpace: 'normal', minWidth: 160, color: UP }}>{r ? top3(r, true) : ''}</td>
                  <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', fontSize: 12, whiteSpace: 'normal', minWidth: 160, color: DOWN }}>{r ? top3(r, false) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ② 差異拆解 */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
          <span style={{ fontWeight: 700 }}>② 兩檔差在哪裡？</span>
          <select value={base} onChange={e => setBase(e.target.value)} style={{ padding: '3px 4px' }}>
            {sel.map(f => <option key={f} value={f}>{f} {nameOf(f)}</option>)}
          </select>
          <span>vs</span>
          <select value={rival} onChange={e => setRival(e.target.value)} style={{ padding: '3px 4px' }}>
            {sel.map(f => <option key={f} value={f}>{f} {nameOf(f)}</option>)}
          </select>
        </div>
        {B && R && B.holdingsDate !== R.holdingsDate && (
          <div style={{ fontSize: 12, color: '#9A6700', marginBottom: 4 }}>注意：{base} 用 {B.holdingsDate} 的持股、{rival} 用 {R.holdingsDate} 的持股（各家公布時間不同），差距有一部分可能來自持股日期不同。</div>
        )}
        <div style={{ fontSize: 12, color: SUB, marginBottom: 8 }}>同一檔股票兩邊用同一個價格，所以差距只來自「有沒有買、買多少」：差距 ＝ 兩邊貢獻相減。正的（紅）代表 {base} 因此贏，負的（綠）代表因此輸。</div>
        {base === rival ? <div style={{ fontSize: 13, color: SUB }}>請選兩檔不同的基金。</div>
          : !diff ? <div style={{ fontSize: 13, color: SUB }}>{!sel.includes(base) || !sel.includes(rival) ? '請在上方勾選這兩檔。' : '讀取中…'}</div>
          : (<div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 15, background: '#FAF8F6', border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 12px', lineHeight: 1.8 }}>
              持股估算：{base} <b style={{ color: col(B!.stockTotal) }}><Flash v={B!.stockTotal}>{pct(B!.stockTotal)}</Flash></b>
              {'　'}{rival} <b style={{ color: col(R!.stockTotal) }}><Flash v={R!.stockTotal}>{pct(R!.stockTotal)}</Flash></b>
              {'　→　'}{base} {diff.total >= 0 ? '領先' : '落後'} <b style={{ color: col(diff.total), fontSize: 18 }}><Flash v={diff.total}>{pt(Math.abs(diff.total))}</Flash></b> 個百分點
              <div style={{ fontSize: 13 }}>
                <b style={{ color: UP }}>贏最多在：</b>{diff.win.slice(0, 3).map(x => `${x.label} ${pt(x.d)}`).join('、') || '—'}
                {'　'}<b style={{ color: DOWN }}>輸最多在：</b>{diff.lose.slice(0, 3).map(x => `${x.label} ${pt(x.d)}`).join('、') || '—'}
              </div>
            </div>
            <DiffTable title="市場" list={diff.byMarket} base={base} rival={rival} />
            <DiffTable title="產業（只列差距 ≥ 0.01）" list={diff.bySector} base={base} rival={rival} />
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '4px 0' }}>
                <span style={{ fontWeight: 600 }}>個股</span>
                {([['all', `全部（${diff.all.length} 檔）`], ['win', `${base} 贏最多的 10 檔`], ['lose', `${base} 輸最多的 10 檔`]] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setStockView(k)}
                    style={{ padding: '2px 10px', fontSize: 12, borderRadius: 12, cursor: 'pointer',
                      border: `1px solid ${stockView === k ? TEXT : BORDER}`, background: stockView === k ? TEXT : CARD, color: stockView === k ? '#fff' : TEXT }}>{l}</button>
                ))}
                <span style={{ fontSize: 12, color: SUB }}>點欄位標題可排序</span>
              </div>
              <DiffTable key={stockView} title="股票" isStock base={base} rival={rival}
                list={stockView === 'win' ? diff.win : stockView === 'lose' ? diff.lose : diff.all} />
            </div>
          </div>)}
      </div>
    </div>
  );
}
