'use client';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { OVERSEAS_FUNDS } from '@/lib/overseasFunds';
import type { LiveContributionResult, LiveStock } from '@/lib/liveContribution';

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

export default function LiveContributionTab() {
  const [fund, setFund] = useState('00409A');
  const [res, setRes] = useState<LiveContributionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [auto, setAuto] = useState(10); // 自動更新秒數，0＝關閉
  const busy = useRef(false);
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
      <style>{FLASH_CSS}</style>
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
      {!res && loading && <div style={{ color: SUB, fontSize: 13 }}>抓取持股與即時報價中，第一次約需 10–30 秒…</div>}

      {res && (<>
        {/* 總覽 */}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Box title={`${res.fund} 最新市價`}
               sub={res.etf ? `昨收 ${res.etf.prevClose} · 報價時間 ${tw(res.etf.time)}` : '查無市價'}>
            {res.etf ? (
              <span style={{ color: col(res.etf.chg), display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                <Flash v={res.etf.price}><span style={{ fontSize: 34 }}>{res.etf.price.toFixed(2)}</span></Flash>
                <Flash v={res.etf.chg}><span style={{ fontSize: 20 }}>
                  {res.etf.chg > 0 ? '▲' : res.etf.chg < 0 ? '▼' : ''}{Math.abs(res.etf.price - res.etf.prevClose).toFixed(2)}
                  {' '}({pct(res.etf.chg)})
                </span></Flash>
              </span>
            ) : '—'}
          </Box>
          {res.nav && (
            <Box title="即時預估淨值"
                 sub={`昨日淨值 ${res.nav.prePnav}（${res.nav.preDate}）· 更新 ${res.nav.time.slice(11, 19) || '—'}`}>
              <span style={{ color: col(res.nav.navChgPct), display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                <Flash v={res.nav.pnav}><span style={{ fontSize: 34 }}>{res.nav.pnav.toFixed(2)}</span></Flash>
                <Flash v={res.nav.navChgPct}><span style={{ fontSize: 20 }}>
                  {res.nav.navChgPct > 0 ? '▲' : res.nav.navChgPct < 0 ? '▼' : ''}{Math.abs(res.nav.pnav - res.nav.prePnav).toFixed(2)}
                  {' '}({pct(res.nav.navChgPct)})
                </span></Flash>
              </span>
            </Box>
          )}
          {res.nav && res.etf && (() => {
            const dp = (res.etf.price / res.nav.pnav - 1) * 100;
            return (
              <Box title="折溢價（市價 vs 預估淨值）"
                   sub={<>{dp > 0.005 ? '市價比淨值貴（溢價）' : dp < -0.005 ? '市價比淨值便宜（折價）' : '市價≈淨值'}
                     {res.nav.dpPct != null && <> · 官網公布 {pct(res.nav.dpPct)}</>}</>}>
                <Flash v={dp}><span style={{ fontSize: 34, color: dp > 0.005 ? UP : dp < -0.005 ? DOWN : SUB }}>
                  {dp > 0.005 ? '溢價 ' : dp < -0.005 ? '折價 ' : ''}{pct(dp)}
                </span></Flash>
              </Box>
            );
          })()}
          <Box title="持股估算漲跌（含匯率）"
               sub={<>股價 <b style={{ color: col(res.stockTotal - res.fxTotal) }}>{pct(res.stockTotal - res.fxTotal)}</b>、匯率 <b style={{ color: col(res.fxTotal) }}>{pct(res.fxTotal)}</b>
                 {res.nav && <> · 對照淨值 <b style={{ color: col(res.nav.navChgPct) }}>{pct(res.nav.navChgPct)}</b></>}</>}>
            <Flash v={total}><span style={{ color: col(total) }}>{pct(total)}</span></Flash>
          </Box>
        </div>
        <div style={{ fontSize: 12, color: SUB, marginTop: -8 }}>
          採用 {res.holdingsDate} 公布的持股：股票 {res.stocks.length} 檔，佔 {res.pricedWeight.toFixed(1)}%；現金／其他 {res.cashWeight.toFixed(1)}%。
          {res.nav ? ' 預估淨值與官網折溢價來自復華官網（約 15 秒更新）；上面的折溢價用最新市價即時重算。' : ' 這檔不是復華的 ETF，官網沒有即時預估淨值，所以不顯示淨值與折溢價。'}
        </div>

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
