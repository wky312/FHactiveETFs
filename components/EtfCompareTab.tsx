'use client';
import React, { useEffect, useMemo, useState } from 'react';
import PlotlyWrapper from './PlotlyWrapper';
import type { CompareFundOption, EtfCompareResult, CmpHolding, CmpFundInfo } from '@/lib/etfCompare';

/* 兩檔 ETF 比較（參考 etfinfo.tw 的 ETF 比較頁）：
   四維度快速看差異 → 股價走勢對照＋風險指標 → 族群分布 → 共同持股權重對比 → 各自獨有 → 基本資訊。
   資料與算法見 lib/etfCompare.ts；期間報酬／波動／夏普／回撤在前端依所選期間計算。 */

const TEXT = '#1C1C1E', SUB = '#6B6460', BORDER = '#E8E3DF', CARD = '#FFFFFF', BG = '#FAF8F6';
const UP = '#C00000', DOWN = '#1A6B45';
const CA = '#2F5D8A', CB = '#D9822B'; // A 藍、B 橘（避開台股紅綠）
const MONO = "'IBM Plex Mono', 'Courier New', monospace";

const col = (v: number | null | undefined) => (v == null || Math.abs(v) < 1e-9 ? SUB : v > 0 ? UP : DOWN);
const pct = (v: number | null | undefined, d = 2, sign = true) => (v == null || !isFinite(v) ? '—' : `${sign && v > 0 ? '+' : ''}${v.toFixed(d)}%`);
const shortName = (s: string) => s.replace(/\s*(CORPORATION|CORP\.?|INC\.?|CO\.?,? ?LTD\.?|LTD\.?|HOLDINGS?|PLC|N\.V\.|S\.A\.|AG|SE)\s*$/i, '').trim() || s;

const card: React.CSSProperties = { background: CARD, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 16, marginBottom: 16 };
const h3: React.CSSProperties = { fontSize: 16, fontWeight: 700, color: TEXT, margin: '0 0 4px' };
const note: React.CSSProperties = { fontSize: 12, color: SUB, margin: '0 0 12px' };
const th: React.CSSProperties = { padding: '6px 8px', fontSize: 12, color: SUB, fontWeight: 600, textAlign: 'right', borderBottom: `1px solid ${BORDER}`, whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '6px 8px', fontSize: 13, textAlign: 'right', borderBottom: `1px solid ${BORDER}`, fontFamily: MONO, whiteSpace: 'nowrap' };
const btn = (on: boolean): React.CSSProperties => ({
  padding: '4px 10px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
  border: `1px solid ${on ? TEXT : BORDER}`, background: on ? TEXT : CARD, color: on ? '#fff' : TEXT,
});

/* ── 期間與風險指標 ───────────────────────────────────── */
type Period = '1M' | '3M' | '6M' | 'YTD' | '1Y' | '3Y';
const PERIODS: { id: Period; label: string }[] = [
  { id: '1M', label: '近1月' }, { id: '3M', label: '近3月' }, { id: '6M', label: '近6月' },
  { id: 'YTD', label: '今年' }, { id: '1Y', label: '近1年' }, { id: '3Y', label: '近3年' },
];
function cutoff(p: Period, last: string) {
  const d = new Date(last + 'T00:00:00');
  if (p === 'YTD') return `${d.getFullYear() - 1}-12-31`; // 以去年最後交易日為基期
  const m = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '3Y': 36 }[p];
  d.setMonth(d.getMonth() - m);
  return d.toISOString().slice(0, 10);
}
interface Metrics { ret: number; vol: number; sharpe: number | null; mdd: number; days: number }
function metrics(px: number[]): Metrics | null {
  if (px.length < 2) return null;
  const r: number[] = [];
  for (let i = 1; i < px.length; i++) r.push(px[i] / px[i - 1] - 1);
  const mean = r.reduce((s, x) => s + x, 0) / r.length;
  const sd = r.length > 1 ? Math.sqrt(r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1)) : 0;
  const ret = px[px.length - 1] / px[0] - 1;
  const vol = sd * Math.sqrt(252);
  const annRet = Math.pow(1 + ret, 252 / r.length) - 1;
  let peak = px[0], mdd = 0;
  for (const p of px) { peak = Math.max(peak, p); mdd = Math.min(mdd, p / peak - 1); }
  return { ret: ret * 100, vol: vol * 100, sharpe: vol > 0 ? annRet / vol : null, mdd: mdd * 100, days: r.length };
}

/* ── 小元件（一律宣告在 render 之外） ──────────────────── */
function Badge({ good, text }: { good: boolean; text: string }) {
  return <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 4, marginLeft: 6, background: good ? '#FDECEC' : '#EEF2F5', color: good ? UP : SUB }}>{text}</span>;
}
function Stat({ label, a, b, fmt, better, tag }: { label: string; a: number | null; b: number | null; fmt: (v: number | null) => string; better?: 'high' | 'low'; tag?: string }) {
  const t = tag ?? (better === 'high' ? '較高' : '較低');
  const win = a == null || b == null || a === b || !better ? 0 : (better === 'high' ? (a > b ? 1 : 2) : (a < b ? 1 : 2));
  return (
    <tr>
      <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', color: SUB }}>{label}</td>
      <td style={{ ...td, color: TEXT }}>{fmt(a)}{win === 1 && <Badge good text={t} />}</td>
      <td style={{ ...td, color: TEXT }}>{fmt(b)}{win === 2 && <Badge good text={t} />}</td>
    </tr>
  );
}
function SplitBar({ common, label, color }: { common: number; label: string; color: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 12, color: SUB, marginBottom: 3 }}>{label}　共同 {common.toFixed(1)}%／獨有 {(100 - common).toFixed(1)}%</div>
      <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: '#EFEAE6' }}>
        <div style={{ width: `${common}%`, background: color }} />
      </div>
    </div>
  );
}
function Dumbbell({ wa, wb, max }: { wa: number; wb: number; max: number }) {
  const x = (v: number) => `${(v / max) * 100}%`;
  const lo = Math.min(wa, wb), hi = Math.max(wa, wb);
  return (
    <div style={{ position: 'relative', width: 180, height: 14 }}>
      <div style={{ position: 'absolute', top: 6, left: 0, right: 0, height: 2, background: '#F1ECE8' }} />
      <div style={{ position: 'absolute', top: 6, left: x(lo), width: `calc(${x(hi)} - ${x(lo)})`, height: 2, background: '#BDB5AF' }} />
      <div title={`A ${wa.toFixed(2)}%`} style={{ position: 'absolute', top: 2, left: `calc(${x(wa)} - 5px)`, width: 10, height: 10, borderRadius: 5, background: CA }} />
      <div title={`B ${wb.toFixed(2)}%`} style={{ position: 'absolute', top: 2, left: `calc(${x(wb)} - 5px)`, width: 10, height: 10, borderRadius: 5, background: CB, opacity: 0.9 }} />
    </div>
  );
}
type CSort = 'diff' | 'wa' | 'wb' | 'name';
function CommonTable({ rows, a, b }: { rows: CmpHolding[]; a: string; b: string }) {
  const [sort, setSort] = useState<{ k: CSort; asc: boolean }>({ k: 'diff', asc: false });
  const [all, setAll] = useState(false);
  const max = Math.max(1, ...rows.map(r => Math.max(r.wa, r.wb)));
  const sorted = useMemo(() => {
    const v = (r: CmpHolding) => (sort.k === 'diff' ? Math.abs(r.wa - r.wb) : sort.k === 'wa' ? r.wa : sort.k === 'wb' ? r.wb : 0);
    const s = [...rows].sort((p, q) => (sort.k === 'name' ? p.name.localeCompare(q.name) : v(p) - v(q)));
    return sort.asc ? s : s.reverse();
  }, [rows, sort]);
  const shown = all ? sorted : sorted.slice(0, 15);
  const head = (k: CSort, label: string, align: 'left' | 'right' = 'right') => (
    <th style={{ ...th, textAlign: align, cursor: 'pointer' }} onClick={() => setSort(s => ({ k, asc: s.k === k ? !s.asc : k === 'name' }))}>
      {label}{sort.k === k ? (sort.asc ? ' ▲' : ' ▼') : ''}
    </th>
  );
  return (
    <>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead><tr>
            {head('name', '持股', 'left')}
            {head('wa', a)}{head('wb', b)}{head('diff', '權重差')}
            <th style={{ ...th, textAlign: 'left' }}>
              <span style={{ color: CA }}>●</span> {a}　<span style={{ color: CB }}>●</span> {b}
            </th>
          </tr></thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.key}>
                <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>
                  <span style={{ color: TEXT }}>{shortName(r.name)}</span> <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{r.code}</span>
                </td>
                <td style={{ ...td, color: CA }}>{r.wa.toFixed(2)}%</td>
                <td style={{ ...td, color: CB }}>{r.wb.toFixed(2)}%</td>
                <td style={{ ...td, color: TEXT }}>{(r.wa - r.wb > 0 ? '+' : '') + (r.wa - r.wb).toFixed(2)}</td>
                <td style={{ ...td, textAlign: 'left' }}><Dumbbell wa={r.wa} wb={r.wb} max={max} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 15 && (
        <button style={{ ...btn(false), marginTop: 8 }} onClick={() => setAll(v => !v)}>{all ? '收合' : `展開全部 ${rows.length} 檔`}</button>
      )}
    </>
  );
}
function OnlyList({ title, rows, color, w }: { title: string; rows: CmpHolding[]; color: string; w: 'wa' | 'wb' }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 10);
  const tot = rows.reduce((s, r) => s + r[w], 0);
  return (
    <div style={{ flex: '1 1 300px', minWidth: 0 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>{rows.length} 檔，合計 {tot.toFixed(1)}%</div>
      {shown.map(r => (
        <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: `1px solid ${BORDER}`, fontSize: 13 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginRight: 8 }}>
            {shortName(r.name)} <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{r.code}</span>
          </span>
          <span style={{ fontFamily: MONO, color }}>{r[w].toFixed(2)}%</span>
        </div>
      ))}
      {rows.length > 10 && <button style={{ ...btn(false), marginTop: 8 }} onClick={() => setAll(v => !v)}>{all ? '收合' : `展開全部 ${rows.length} 檔`}</button>}
      {!rows.length && <div style={{ fontSize: 13, color: SUB }}>無（持股完全被另一檔涵蓋）</div>}
    </div>
  );
}
function Top10List({ f, other, color }: { f: CmpFundInfo; other: string; color: string }) {
  const max = Math.max(1, ...f.top10.map(x => x.w));
  return (
    <div style={{ flex: '1 1 300px', minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
        <span style={{ fontSize: 14, fontWeight: 700, color }}>{f.ticker} 前十大</span>
        <span style={{ fontSize: 13, color: SUB }}>合計 <b style={{ fontFamily: MONO, color }}>{f.top10Sum.toFixed(1)}%</b></span>
      </div>
      {f.top10.map((x, i) => (
        <div key={x.key} style={{ display: 'grid', gridTemplateColumns: '18px 1fr 70px 56px', gap: 6, alignItems: 'center', padding: '4px 0', borderBottom: `1px solid ${BORDER}`, fontSize: 13 }}>
          <span style={{ color: SUB, fontFamily: MONO, fontSize: 11 }}>{i + 1}</span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {shortName(x.name)} <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{x.code}</span>
          </span>
          <div style={{ height: 8, background: '#F1ECE8', borderRadius: 2 }}>
            <div style={{ width: `${(x.w / max) * 100}%`, height: '100%', background: color, borderRadius: 2 }} />
          </div>
          <span style={{ fontFamily: MONO, textAlign: 'right', color }}>{x.w.toFixed(2)}%</span>
          <span />
          <span style={{ gridColumn: '2 / 5', fontSize: 11, color: SUB, marginTop: -2 }}>
            {x.other > 0 ? `${other} 也持有 ${x.other.toFixed(2)}%` : `${other} 沒有持有`}
          </span>
        </div>
      ))}
    </div>
  );
}

function FundPicker({ value, onChange, funds, color }: { value: string; onChange: (v: string) => void; funds: CompareFundOption[]; color: string }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
            style={{ padding: '6px 8px', fontSize: 14, borderRadius: 6, border: `2px solid ${color}`, background: CARD, color: TEXT, maxWidth: 280 }}>
      <optgroup label="台股主動式">
        {funds.filter(f => f.market === 'tw').map(f => <option key={f.ticker} value={f.ticker}>{f.ticker} {f.name}</option>)}
      </optgroup>
      <optgroup label="海外主動式">
        {funds.filter(f => f.market === 'os').map(f => <option key={f.ticker} value={f.ticker}>{f.ticker} {f.name}</option>)}
      </optgroup>
    </select>
  );
}
function PriceHead({ f, color }: { f: CmpFundInfo; color: string }) {
  const chg = f.price != null && f.prevClose ? (f.price / f.prevClose - 1) * 100 : null;
  return (
    <div style={{ flex: '1 1 260px', borderLeft: `4px solid ${color}`, paddingLeft: 12 }}>
      <div style={{ fontSize: 13, color: SUB }}>{f.ticker}</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: TEXT }}>{f.name}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 4 }}>
        <span style={{ fontSize: 26, fontWeight: 700, fontFamily: MONO, color: col(chg) }}>{f.price?.toFixed(2) ?? '—'}</span>
        <span style={{ fontSize: 14, fontFamily: MONO, color: col(chg) }}>{pct(chg)}</span>
      </div>
    </div>
  );
}

/* ── 主元件 ──────────────────────────────────────────── */
export default function EtfCompareTab() {
  const [funds, setFunds] = useState<CompareFundOption[]>([]);
  const [a, setA] = useState('00418A');
  const [b, setB] = useState('00991A');
  const [data, setData] = useState<EtfCompareResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [period, setPeriod] = useState<Period>('1Y');
  const [mode, setMode] = useState<'ret' | 'px'>('ret');
  const [people, setPeople] = useState<Record<string, number | null>>({});

  useEffect(() => {
    fetch('/api/etf-compare?funds=1').then(r => r.json()).then(j => Array.isArray(j) && setFunds(j)).catch(() => {});
  }, []);

  useEffect(() => {
    if (a === b) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setErr(null);
    fetch(`/api/etf-compare?a=${a}&b=${b}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.error) { setErr(j.error); setData(null); } else setData(j); })
      .catch(e => alive && setErr(String(e)))
      .finally(() => alive && setLoading(false));
    // 受益人數（既有 API；沒追蹤的檔次會回錯，顯示 —）
    for (const t of [a, b]) {
      fetch(`/api/beneficiary?ticker=${t}`).then(r => r.json())
        .then(j => alive && setPeople(p => ({ ...p, [t]: j.weeks?.length ? j.weeks[j.weeks.length - 1].people : null })))
        .catch(() => alive && setPeople(p => ({ ...p, [t]: null })));
    }
    return () => { alive = false; };
  }, [a, b]);

  // 依期間切出兩檔都有價格的交易日
  const win = useMemo(() => {
    if (!data) return null;
    const { dates, a: pa, b: pb } = data.series;
    const idx = dates.map((_, i) => i).filter(i => pa[i] != null && pb[i] != null);
    if (!idx.length) return null;
    const last = dates[idx[idx.length - 1]];
    const c = cutoff(period, last);
    let use = idx.filter(i => dates[i] > c);
    const before = idx.filter(i => dates[i] <= c).pop(); // 基期：期間起點前最後一個交易日
    if (before != null) use = [before, ...use];
    const d = use.map(i => dates[i]), xa = use.map(i => pa[i]!), xb = use.map(i => pb[i]!);
    const short = before == null; // 共同掛牌期間不足所選區間
    return { d, xa, xb, ma: metrics(xa), mb: metrics(xb), short };
  }, [data, period]);

  const swap = () => { setA(b); setB(a); };

  return (
    <div style={{ color: TEXT }}>
      <div style={{ ...card, background: BG }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <FundPicker value={a} onChange={setA} funds={funds} color={CA} />
          <button style={btn(false)} onClick={swap} title="對調">⇄</button>
          <FundPicker value={b} onChange={setB} funds={funds} color={CB} />
          {loading && <span style={{ fontSize: 12, color: SUB }}>計算中…（第一次查詢要抓持股與 3 年股價，約 10–30 秒）</span>}
        </div>
        {a === b && <div style={{ marginTop: 8, color: UP, fontSize: 13 }}>請選兩檔不同的 ETF</div>}
        {err && <div style={{ marginTop: 8, color: UP, fontSize: 13 }}>{err}</div>}
      </div>

      {data && (
        <>
          <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            <PriceHead f={data.a} color={CA} />
            <PriceHead f={data.b} color={CB} />
          </div>

          {/* 四維度快速看差異 */}
          <div style={card}>
            <h3 style={h3}>快速看差異</h3>
            <p style={note}>持股日：{data.a.ticker} {data.a.holdingsDate}／{data.b.ticker} {data.b.holdingsDate}（權重已扣除現金類）</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ flex: '2 1 320px', border: `1px solid ${BORDER}`, borderRadius: 8, padding: 12 }}>
                <div style={{ fontSize: 12, color: SUB }}>資金重疊度</div>
                <div style={{ fontSize: 30, fontWeight: 700, fontFamily: MONO }}>{data.overlap.toFixed(1)}%</div>
                <div style={{ fontSize: 12, color: SUB }}>共同持有 {data.commonCount} 檔；重疊度＝兩檔「共同持股占自身股票部位」的平均。兩邊實際重疊權重（逐檔取較小權重加總）為 {data.overlapMin.toFixed(1)}%</div>
                <SplitBar common={data.commonShareA} label={data.a.ticker} color={CA} />
                <SplitBar common={data.commonShareB} label={data.b.ticker} color={CB} />
              </div>
              {[
                { label: `${PERIODS.find(p => p.id === period)!.label}含息報酬`, va: win?.ma?.ret, vb: win?.mb?.ret, f: (v?: number) => pct(v) },
                { label: '成分股數', va: data.a.count, vb: data.b.count, f: (v?: number) => (v == null ? '—' : `${v} 檔`) },
                { label: '前十大合計占比', va: data.a.top10Sum, vb: data.b.top10Sum, f: (v?: number) => pct(v, 1, false) },
                { label: '折溢價', va: data.a.dpPct ?? undefined, vb: data.b.dpPct ?? undefined, f: (v?: number) => pct(v) },
              ].map(x => (
                <div key={x.label} style={{ flex: '1 1 160px', border: `1px solid ${BORDER}`, borderRadius: 8, padding: 12 }}>
                  <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>{x.label}</div>
                  <div style={{ fontSize: 18, fontFamily: MONO, color: CA }}>{x.f(x.va)}</div>
                  <div style={{ fontSize: 18, fontFamily: MONO, color: CB }}>{x.f(x.vb)}</div>
                </div>
              ))}
            </div>
          </div>

          {/* 前十大持股 */}
          <div style={card}>
            <h3 style={h3}>前十大持股比例</h3>
            <p style={note}>前十大合計占比越高＝持股越集中；每檔下方標示另一檔是否也持有</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}>
              <Top10List f={data.a} other={data.b.ticker} color={CA} />
              <Top10List f={data.b} other={data.a.ticker} color={CB} />
            </div>
          </div>

          {/* 股價走勢對照 + 風險指標 */}
          <div style={card}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
              <h3 style={h3}>股價走勢對照（還原含息）</h3>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {PERIODS.map(p => <button key={p.id} style={btn(period === p.id)} onClick={() => setPeriod(p.id)}>{p.label}</button>)}
                <span style={{ width: 8 }} />
                <button style={btn(mode === 'ret')} onClick={() => setMode('ret')}>報酬率</button>
                <button style={btn(mode === 'px')} onClick={() => setMode('px')}>股價</button>
              </div>
            </div>
            {win?.short && <p style={{ ...note, color: UP }}>兩檔共同交易期間不足所選區間，從 {win.d[0]} 起算</p>}
            {win && win.d.length > 1 ? (
              <PlotlyWrapper
                traces={[
                  { x: win.d, y: mode === 'ret' ? win.xa.map(v => (v / win.xa[0] - 1) * 100) : win.xa, name: data.a.ticker, type: 'scatter', mode: 'lines', line: { color: CA, width: 2 },
                    hovertemplate: mode === 'ret' ? '%{y:.2f}%<extra>' + data.a.ticker + '</extra>' : '%{y:.2f}<extra>' + data.a.ticker + '</extra>' },
                  { x: win.d, y: mode === 'ret' ? win.xb.map(v => (v / win.xb[0] - 1) * 100) : win.xb, name: data.b.ticker, type: 'scatter', mode: 'lines', line: { color: CB, width: 2 },
                    hovertemplate: mode === 'ret' ? '%{y:.2f}%<extra>' + data.b.ticker + '</extra>' : '%{y:.2f}<extra>' + data.b.ticker + '</extra>' },
                ]}
                layout={{
                  height: 340, margin: { l: 50, r: 16, t: 10, b: 40 }, hovermode: 'x unified',
                  legend: { orientation: 'h', y: 1.08 }, paper_bgcolor: CARD, plot_bgcolor: CARD,
                  yaxis: { ticksuffix: mode === 'ret' ? '%' : '', gridcolor: '#F1ECE8', zeroline: mode === 'ret', zerolinecolor: '#BDB5AF' },
                  xaxis: { gridcolor: '#F1ECE8' },
                }}
                style={{ width: '100%' }}
              />
            ) : <p style={note}>{loading ? '' : '查無股價資料'}</p>}

            {win && (
              <>
                <h3 style={{ ...h3, marginTop: 16 }}>風險指標比較（{PERIODS.find(p => p.id === period)!.label}）</h3>
                <p style={note}>年化波動＝日報酬標準差×√252；夏普值＝年化報酬÷年化波動（無風險利率以 0 計）；最大回撤＝期間內從高點最大跌幅。</p>
                <table style={{ borderCollapse: 'collapse', width: '100%', maxWidth: 640 }}>
                  <thead><tr>
                    <th style={{ ...th, textAlign: 'left' }}>指標</th>
                    <th style={{ ...th, color: CA }}>{data.a.ticker}</th>
                    <th style={{ ...th, color: CB }}>{data.b.ticker}</th>
                  </tr></thead>
                  <tbody>
                    <Stat label="區間含息報酬" a={win.ma?.ret ?? null} b={win.mb?.ret ?? null} fmt={v => pct(v)} better="high" />
                    <Stat label="年化波動率" a={win.ma?.vol ?? null} b={win.mb?.vol ?? null} fmt={v => pct(v, 2, false)} better="low" />
                    <Stat label="夏普值" a={win.ma?.sharpe ?? null} b={win.mb?.sharpe ?? null} fmt={v => (v == null ? '—' : v.toFixed(2))} better="high" />
                    <Stat label="最大回撤" a={win.ma?.mdd ?? null} b={win.mb?.mdd ?? null} fmt={v => pct(v)} better="high" tag="回撤較小" />
                  </tbody>
                </table>
              </>
            )}
          </div>

          {/* 族群分布 */}
          <div style={card}>
            <h3 style={h3}>族群分布對照</h3>
            <p style={note}>分類同「持股」分頁的族群鋪陳；權重為占基金比重</p>
            {(() => {
              const max = Math.max(1, ...data.sectors.map(s => Math.max(s.wa, s.wb)));
              return data.sectors.filter(s => Math.max(s.wa, s.wb) >= 0.05).map(s => (
                <div key={s.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 160px) 1fr', gap: 8, alignItems: 'center', padding: '4px 0', borderBottom: `1px solid ${BORDER}` }}>
                  <div style={{ fontSize: 13 }}>{s.name}</div>
                  <div>
                    {([[s.wa, CA], [s.wb, CB]] as const).map(([v, c], i) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 14 }}>
                        <div style={{ width: `${(v / max) * 75}%`, height: 9, background: c, borderRadius: 2, minWidth: v > 0 ? 2 : 0 }} />
                        <span style={{ fontSize: 11, fontFamily: MONO, color: c }}>{v > 0 ? `${v.toFixed(1)}%` : '—'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ));
            })()}
          </div>

          {/* 共同持有 */}
          <div style={card}>
            <h3 style={h3}>共同持有 — 兩檔權重對比（{data.commonCount} 檔）</h3>
            <p style={note}>預設依權重差排序；點欄位標題可改排序</p>
            <CommonTable rows={data.common} a={data.a.ticker} b={data.b.ticker} />
          </div>

          {/* 各自獨有 */}
          <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 24 }}>
            <OnlyList title={`只有 ${data.a.ticker} 持有`} rows={data.onlyA} color={CA} w="wa" />
            <OnlyList title={`只有 ${data.b.ticker} 持有`} rows={data.onlyB} color={CB} w="wb" />
          </div>

          {/* 基本資訊 */}
          <div style={card}>
            <h3 style={h3}>基本資訊對照</h3>
            <p style={note}>市價取證交所即時報價；預估淨值、折溢價、發行單位數取證交所 ETF 即時預估淨值總表（各投信申報）；規模＝發行單位數×預估淨值</p>
            <table style={{ borderCollapse: 'collapse', width: '100%', maxWidth: 640 }}>
              <thead><tr>
                <th style={{ ...th, textAlign: 'left' }}>項目</th>
                <th style={{ ...th, color: CA }}>{data.a.ticker}</th>
                <th style={{ ...th, color: CB }}>{data.b.ticker}</th>
              </tr></thead>
              <tbody>
                {([
                  ['市價', (f: CmpFundInfo) => f.price?.toFixed(2) ?? '—'],
                  ['預估淨值', (f: CmpFundInfo) => f.nav?.toFixed(2) ?? '—'],
                  ['折溢價', (f: CmpFundInfo) => pct(f.dpPct)],
                  ['基金規模', (f: CmpFundInfo) => (f.aum ? `${(f.aum / 1e8).toFixed(1)} 億` : '—')],
                  ['受益人數', (f: CmpFundInfo) => (people[f.ticker] != null ? `${people[f.ticker]!.toLocaleString()} 人` : '—')],
                  ['成分股數', (f: CmpFundInfo) => `${f.count} 檔`],
                  ['前十大合計占比', (f: CmpFundInfo) => `${f.top10Sum.toFixed(1)}%`],
                  ['股票部位', (f: CmpFundInfo) => `${f.stockWeight.toFixed(1)}%`],
                  ['投信', (f: CmpFundInfo) => f.issuer ?? '—'],
                  ['上市日期', (f: CmpFundInfo) => f.listDate ?? '—'],
                  ['持股資料日', (f: CmpFundInfo) => f.holdingsDate],
                ] as const).map(([label, fn]) => (
                  <tr key={label}>
                    <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', color: SUB }}>{label}</td>
                    <td style={td}>{fn(data.a)}</td>
                    <td style={td}>{fn(data.b)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
