'use client';
import React, { useEffect, useMemo, useState } from 'react';
import PlotlyWrapper from './PlotlyWrapper';
import type { CompareFundOption, EtfCompareResult, CmpHolding, CmpFundInfo } from '@/lib/etfCompare';

/* ETF 比較（2～3 檔；參考 etfinfo.tw 的 ETF 比較頁）：
   快速看差異 → 前十大持股 → 股價走勢對照＋風險指標 → 族群分布 → 共同持股權重對比 → 各自獨有 → 基本資訊。
   資料與算法見 lib/etfCompare.ts；期間報酬／波動／夏普／回撤在前端依所選期間計算。 */

const TEXT = '#1C1C1E', SUB = '#6B6460', BORDER = '#E8E3DF', CARD = '#FFFFFF', BG = '#FAF8F6';
const UP = '#C00000', DOWN = '#1A6B45';
const COLORS = ['#2F5D8A', '#D9822B', '#7B4FA0']; // 藍、橘、紫（避開台股紅綠）
const MONO = "'IBM Plex Mono', 'Courier New', monospace";

const col = (v: number | null | undefined) => (v == null || Math.abs(v) < 1e-9 ? SUB : v > 0 ? UP : DOWN);
const pct = (v: number | null | undefined, d = 2, sign = true) => (v == null || !isFinite(v) ? '—' : `${sign && v > 0 ? '+' : ''}${v.toFixed(d)}%`);
const shortName = (s: string) => s.replace(/\s*(CORPORATION|CORP\.?|INC\.?|CO\.?,? ?LTD\.?|LTD\.?|HOLDINGS?|PLC|N\.V\.|S\.A\.|AG|SE)\s*$/i, '').trim() || s;

const card: React.CSSProperties = { background: CARD, border: `1px solid ${BORDER}`, borderRadius: 10, padding: 16, marginBottom: 16 };
const h3: React.CSSProperties = { fontSize: 16, fontWeight: 700, color: TEXT, margin: '0 0 4px' };
const note: React.CSSProperties = { fontSize: 12, color: SUB, margin: '0 0 12px' };
const th: React.CSSProperties = { padding: '6px 8px', fontSize: 12, color: SUB, fontWeight: 600, textAlign: 'right', borderBottom: `1px solid ${BORDER}`, whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '6px 8px', fontSize: 13, textAlign: 'right', borderBottom: `1px solid ${BORDER}`, fontFamily: MONO, whiteSpace: 'nowrap' };
const dateInput: React.CSSProperties = { padding: '3px 6px', fontSize: 12, border: `1px solid ${BORDER}`, borderRadius: 6, fontFamily: MONO, color: TEXT, background: CARD };
const btn = (on: boolean): React.CSSProperties => ({
  padding: '4px 10px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
  border: `1px solid ${on ? TEXT : BORDER}`, background: on ? TEXT : CARD, color: on ? '#fff' : TEXT,
});

/* ── 期間與風險指標 ───────────────────────────────────── */
type Period = '1M' | '3M' | '6M' | 'YTD' | '1Y' | '3Y' | 'CUSTOM'; // CUSTOM＝自訂起訖日
const PERIODS: { id: Exclude<Period, 'CUSTOM'>; label: string }[] = [
  { id: '1M', label: '近1月' }, { id: '3M', label: '近3月' }, { id: '6M', label: '近6月' },
  { id: 'YTD', label: '今年' }, { id: '1Y', label: '近1年' }, { id: '3Y', label: '近3年' },
];
function cutoff(p: Exclude<Period, 'CUSTOM'>, last: string) {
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
function Badge({ text }: { text: string }) {
  return <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 4, marginLeft: 6, background: '#FDECEC', color: UP }}>{text}</span>;
}
/** 一列指標：最佳者加標記（better＝high 取最大、low 取最小） */
function Stat({ label, vals, fmt, better, tag }: { label: string; vals: (number | null)[]; fmt: (v: number | null) => string; better: 'high' | 'low'; tag?: string }) {
  const ok = vals.filter((v): v is number => v != null);
  const best = ok.length === vals.length && new Set(ok).size > 1 ? (better === 'high' ? Math.max(...ok) : Math.min(...ok)) : null;
  const t = tag ?? (better === 'high' ? '較高' : '較低');
  return (
    <tr>
      <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', color: SUB }}>{label}</td>
      {vals.map((v, i) => <td key={i} style={{ ...td, color: TEXT }}>{fmt(v)}{best != null && v === best && <Badge text={vals.length > 2 ? t.replace('較', '最') : t} />}</td>)}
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
function Dots({ w, max }: { w: number[]; max: number }) {
  const x = (v: number) => `${(v / max) * 100}%`;
  const held = w.filter(v => v > 0);
  const lo = Math.min(...held), hi = Math.max(...held);
  return (
    <div style={{ position: 'relative', width: 180, height: 14 }}>
      <div style={{ position: 'absolute', top: 6, left: 0, right: 0, height: 2, background: '#F1ECE8' }} />
      <div style={{ position: 'absolute', top: 6, left: x(lo), width: `calc(${x(hi)} - ${x(lo)})`, height: 2, background: '#BDB5AF' }} />
      {w.map((v, i) => v > 0 && (
        <div key={i} style={{ position: 'absolute', top: 2, left: `calc(${x(v)} - 5px)`, width: 10, height: 10, borderRadius: 5, background: COLORS[i], opacity: 0.9 }} />
      ))}
    </div>
  );
}
type CSort = 'diff' | 'name' | number;
function CommonTable({ rows, tickers }: { rows: CmpHolding[]; tickers: string[] }) {
  const [sort, setSort] = useState<{ k: CSort; asc: boolean }>({ k: 'diff', asc: false });
  const [all, setAll] = useState(false);
  const max = Math.max(1, ...rows.flatMap(r => r.w));
  const spread = (r: CmpHolding) => { const h = r.w.filter(v => v > 0); return Math.max(...h) - Math.min(...h); };
  const sorted = useMemo(() => {
    const v = (r: CmpHolding) => (sort.k === 'diff' ? spread(r) : typeof sort.k === 'number' ? r.w[sort.k] : 0);
    const s = [...rows].sort((p, q) => (sort.k === 'name' ? p.name.localeCompare(q.name) : v(p) - v(q)));
    return sort.asc ? s : s.reverse();
  }, [rows, sort]);
  const shown = all ? sorted : sorted.slice(0, 15);
  const head = (k: CSort, label: string, align: 'left' | 'right' = 'right', color = SUB) => (
    <th key={String(k)} style={{ ...th, textAlign: align, cursor: 'pointer', color }} onClick={() => setSort(s => ({ k, asc: s.k === k ? !s.asc : k === 'name' }))}>
      {label}{sort.k === k ? (sort.asc ? ' ▲' : ' ▼') : ''}
    </th>
  );
  return (
    <>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead><tr>
            {head('name', '持股', 'left')}
            {tickers.map((t, i) => head(i, t, 'right', COLORS[i]))}
            {head('diff', tickers.length > 2 ? '最大差' : '權重差')}
            <th style={{ ...th, textAlign: 'left' }}>
              {tickers.map((t, i) => <span key={t} style={{ marginRight: 8 }}><span style={{ color: COLORS[i] }}>●</span> {t}</span>)}
            </th>
          </tr></thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.key}>
                <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit' }}>
                  <span style={{ color: TEXT }}>{shortName(r.name)}</span> <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{r.code}</span>
                </td>
                {r.w.map((v, i) => <td key={i} style={{ ...td, color: v > 0 ? COLORS[i] : SUB }}>{v > 0 ? `${v.toFixed(2)}%` : '—'}</td>)}
                <td style={{ ...td, color: TEXT }}>
                  {tickers.length === 2 ? `${r.w[0] - r.w[1] > 0 ? '+' : ''}${(r.w[0] - r.w[1]).toFixed(2)}` : spread(r).toFixed(2)}
                </td>
                <td style={{ ...td, textAlign: 'left' }}><Dots w={r.w} max={max} /></td>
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
function OnlyList({ title, rows, color, i }: { title: string; rows: CmpHolding[]; color: string; i: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 10);
  const tot = rows.reduce((s, r) => s + r.w[i], 0);
  return (
    <div style={{ flex: '1 1 260px', minWidth: 0 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>{rows.length} 檔，合計 {tot.toFixed(1)}%</div>
      {shown.map(r => (
        <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: `1px solid ${BORDER}`, fontSize: 13 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginRight: 8 }}>
            {shortName(r.name)} <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{r.code}</span>
          </span>
          <span style={{ fontFamily: MONO, color }}>{r.w[i].toFixed(2)}%</span>
        </div>
      ))}
      {rows.length > 10 && <button style={{ ...btn(false), marginTop: 8 }} onClick={() => setAll(v => !v)}>{all ? '收合' : `展開全部 ${rows.length} 檔`}</button>}
      {!rows.length && <div style={{ fontSize: 13, color: SUB }}>無（持股都被其他檔涵蓋）</div>}
    </div>
  );
}
/* 滑過（手機點一下）某檔持股 → 三個清單裡同一檔一起灰底，方便對照。hover 狀態放在父層共用。 */
const HOVER_BG = '#ECE8E4';
function Top10List({ f, i, tickers, hover, onHover }: { f: CmpFundInfo; i: number; tickers: string[]; hover: string | null; onHover: (k: string | null) => void }) {
  const color = COLORS[i];
  const max = Math.max(1, ...f.top10.map(x => x.w));
  return (
    <div style={{ flex: '1 1 260px', minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
        <span style={{ fontSize: 14, fontWeight: 700, color }}>{f.ticker} 前十大</span>
        <span style={{ fontSize: 13, color: SUB }}>合計 <b style={{ fontFamily: MONO, color }}>{f.top10Sum.toFixed(1)}%</b></span>
      </div>
      {f.top10.map((x, k) => {
        const others = tickers.map((t, j) => ({ t, v: x.others[j] })).filter((_, j) => j !== i);
        return (
          <div key={x.key}
               onMouseEnter={() => onHover(x.key)} onMouseLeave={() => onHover(null)}
               onClick={() => onHover(hover === x.key ? null : x.key)}
               style={{ display: 'grid', gridTemplateColumns: '18px 1fr 60px 56px', gap: 6, alignItems: 'center', padding: '4px 4px', borderBottom: `1px solid ${BORDER}`, fontSize: 13,
                        background: hover === x.key ? HOVER_BG : 'transparent', borderRadius: 4, cursor: 'default', transition: 'background 0.12s' }}>
            <span style={{ color: SUB, fontFamily: MONO, fontSize: 11 }}>{k + 1}</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {shortName(x.name)} <span style={{ color: SUB, fontSize: 11, fontFamily: MONO }}>{x.code}</span>
            </span>
            <div style={{ height: 8, background: '#F1ECE8', borderRadius: 2 }}>
              <div style={{ width: `${(x.w / max) * 100}%`, height: '100%', background: color, borderRadius: 2 }} />
            </div>
            <span style={{ fontFamily: MONO, textAlign: 'right', color }}>{x.w.toFixed(2)}%</span>
            <span />
            <span style={{ gridColumn: '2 / 5', fontSize: 11, color: SUB, marginTop: -2 }}>
              {others.map(o => (o.v > 0 ? `${o.t} 也持有 ${o.v.toFixed(2)}%` : `${o.t} 沒有`)).join('・')}
            </span>
          </div>
        );
      })}
    </div>
  );
}
function FundPicker({ value, onChange, funds, color, allowNone }: { value: string; onChange: (v: string) => void; funds: CompareFundOption[]; color: string; allowNone?: boolean }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
            style={{ padding: '6px 8px', fontSize: 14, borderRadius: 6, border: `2px ${value ? 'solid' : 'dashed'} ${color}`, background: CARD, color: value ? TEXT : SUB, maxWidth: 260 }}>
      {allowNone && <option value="">＋ 加入第三檔（選填）</option>}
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
    <div style={{ flex: '1 1 220px', borderLeft: `4px solid ${color}`, paddingLeft: 12 }}>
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
  const [sel, setSel] = useState<string[]>(['00418A', '00991A', '']); // 第三格空白＝只比兩檔
  const [data, setData] = useState<EtfCompareResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [period, setPeriod] = useState<Period>('1Y');
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' }); // 自訂區間（YYYY-MM-DD）
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [mode, setMode] = useState<'ret' | 'px'>('ret');
  const [people, setPeople] = useState<Record<string, number | null>>({});

  const picked = sel.filter(Boolean);
  const dup = new Set(picked).size !== picked.length;
  const key = picked.join(',');

  useEffect(() => {
    fetch('/api/etf-compare?funds=1').then(r => r.json()).then(j => Array.isArray(j) && setFunds(j)).catch(() => {});
  }, []);

  useEffect(() => {
    const list = key.split(',');
    if (list.length < 2 || new Set(list).size !== list.length) return;
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setErr(null);
    fetch(`/api/etf-compare?t=${key}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(j => { if (!alive) return; if (j.error) { setErr(j.error); setData(null); } else setData(j); })
      .catch(e => alive && setErr(String(e)))
      .finally(() => alive && setLoading(false));
    // 受益人數（既有 API；沒追蹤的檔次會回錯，顯示 —）
    for (const t of list) {
      fetch(`/api/beneficiary?ticker=${t}`).then(r => r.json())
        .then(j => alive && setPeople(p => ({ ...p, [t]: j.weeks?.length ? j.weeks[j.weeks.length - 1].people : null })))
        .catch(() => alive && setPeople(p => ({ ...p, [t]: null })));
    }
    return () => { alive = false; };
  }, [key]);

  // 依期間切出「所有基金都有價格」的交易日
  const win = useMemo(() => {
    if (!data) return null;
    const { dates, px } = data.series;
    const idx = dates.map((_, i) => i).filter(i => px.every(s => s[i] != null));
    if (!idx.length) return null;
    const first = dates[idx[0]], last = dates[idx[idx.length - 1]];
    let use: number[], short: boolean;
    if (period === 'CUSTOM' && range.from && range.to) {
      // 自訂：起日當天（或之前最近一個交易日）收盤為基期，到迄日為止
      const from = range.from <= range.to ? range.from : range.to, to = range.from <= range.to ? range.to : range.from;
      const before = idx.filter(i => dates[i] <= from).pop();
      use = idx.filter(i => dates[i] > from && dates[i] <= to);
      if (before != null) use = [before, ...use];
      short = before == null && from < first;
    } else {
      const c = cutoff(period === 'CUSTOM' ? '1Y' : period, last);
      use = idx.filter(i => dates[i] > c);
      const before = idx.filter(i => dates[i] <= c).pop(); // 基期：期間起點前最後一個交易日
      if (before != null) use = [before, ...use];
      short = before == null;
    }
    const d = use.map(i => dates[i]);
    const xs = px.map(s => use.map(i => s[i]!));
    return { d, xs, ms: xs.map(metrics), short, first, last };
  }, [data, period, range]);

  const setAt = (i: number) => (v: string) => setSel(s => s.map((x, j) => (j === i ? v : x)));
  const swap = () => setSel(s => [s[1], s[0], s[2]]);
  const plabel = period === 'CUSTOM'
    ? (win?.d.length ? `${win.d[0]}～${win.d[win.d.length - 1]}` : '自訂區間')
    : PERIODS.find(p => p.id === period)!.label;
  // 改日期 → 切到自訂；另一端沒填就用目前顯示區間補上
  const setDate = (k: 'from' | 'to', v: string) => {
    setRange(r => ({ from: r.from || win?.d[0] || '', to: r.to || win?.d[win.d.length - 1] || '', [k]: v }));
    if (v) setPeriod('CUSTOM');
  };
  const F = data?.funds ?? [];
  const tickers = F.map(f => f.ticker);
  const n = F.length;

  return (
    <div style={{ color: TEXT }}>
      <div style={{ ...card, background: BG }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <FundPicker value={sel[0]} onChange={setAt(0)} funds={funds} color={COLORS[0]} />
          <button style={btn(false)} onClick={swap} title="對調前兩檔">⇄</button>
          <FundPicker value={sel[1]} onChange={setAt(1)} funds={funds} color={COLORS[1]} />
          <FundPicker value={sel[2]} onChange={setAt(2)} funds={funds} color={COLORS[2]} allowNone />
          {sel[2] && <button style={btn(false)} onClick={() => setAt(2)('')}>移除第三檔</button>}
          {loading && <span style={{ fontSize: 12, color: SUB }}>計算中…（第一次查詢要抓持股與 3 年股價，約 10–30 秒）</span>}
        </div>
        {dup && <div style={{ marginTop: 8, color: UP, fontSize: 13 }}>請選不同的 ETF</div>}
        {err && <div style={{ marginTop: 8, color: UP, fontSize: 13 }}>{err}</div>}
      </div>

      {data && (
        <>
          <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 16 }}>
            {F.map((f, i) => <PriceHead key={f.ticker} f={f} color={COLORS[i]} />)}
          </div>

          {/* 快速看差異 */}
          <div style={card}>
            <h3 style={h3}>快速看差異</h3>
            <p style={note}>持股日：{F.map(f => `${f.ticker} ${f.holdingsDate}`).join('／')}（權重已扣除現金類）</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {data.pairs.map(p => (
                <div key={`${p.i}-${p.j}`} style={{ flex: n > 2 ? '1 1 260px' : '2 1 320px', border: `1px solid ${BORDER}`, borderRadius: 8, padding: 12 }}>
                  <div style={{ fontSize: 12, color: SUB }}>
                    資金重疊度{n > 2 && <>：<b style={{ color: COLORS[p.i] }}>{tickers[p.i]}</b> × <b style={{ color: COLORS[p.j] }}>{tickers[p.j]}</b></>}
                  </div>
                  <div style={{ fontSize: 30, fontWeight: 700, fontFamily: MONO }}>{p.overlap.toFixed(1)}%</div>
                  <div style={{ fontSize: 12, color: SUB }}>共同持有 {p.commonCount} 檔；實際重疊權重（逐檔取較小權重加總）{p.overlapMin.toFixed(1)}%</div>
                  <SplitBar common={p.shareI} label={tickers[p.i]} color={COLORS[p.i]} />
                  <SplitBar common={p.shareJ} label={tickers[p.j]} color={COLORS[p.j]} />
                </div>
              ))}
            </div>
            <p style={{ ...note, margin: '8px 0 12px' }}>
              資金重疊度＝兩檔「共同持股占自身股票部位」的平均（與 etfinfo 同口徑）
              {n > 2 && `；三檔都持有的有 ${data.allCommonCount} 檔`}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {[
                { label: `${plabel}含息報酬`, vs: win?.ms.map(m => m?.ret) ?? [], f: (v?: number | null) => pct(v) },
                { label: '成分股數', vs: F.map(f => f.count), f: (v?: number | null) => (v == null ? '—' : `${v} 檔`) },
                { label: '前十大合計占比', vs: F.map(f => f.top10Sum), f: (v?: number | null) => pct(v, 1, false) },
                { label: '折溢價', vs: F.map(f => f.dpPct), f: (v?: number | null) => pct(v) },
              ].map(x => (
                <div key={x.label} style={{ flex: '1 1 160px', border: `1px solid ${BORDER}`, borderRadius: 8, padding: 12 }}>
                  <div style={{ fontSize: 12, color: SUB, marginBottom: 6 }}>{x.label}</div>
                  {F.map((f, i) => (
                    <div key={f.ticker} style={{ fontSize: 17, fontFamily: MONO, color: COLORS[i] }}>{x.f(x.vs[i])}</div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* 前十大持股 */}
          <div style={card}>
            <h3 style={h3}>前十大持股比例</h3>
            <p style={note}>前十大合計占比越高＝持股越集中；每檔下方標示其他檔是否也持有</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}>
              {F.map((f, i) => <Top10List key={f.ticker} f={f} i={i} tickers={tickers} hover={hoverKey} onHover={setHoverKey} />)}
            </div>
          </div>

          {/* 股價走勢對照 + 風險指標 */}
          <div style={card}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
              <h3 style={h3}>股價走勢對照（還原含息）</h3>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {PERIODS.map(p => <button key={p.id} style={btn(period === p.id)} onClick={() => { setPeriod(p.id); setRange({ from: '', to: '' }); }}>{p.label}</button>)}
                <span style={{ width: 8 }} />
                <button style={btn(mode === 'ret')} onClick={() => setMode('ret')}>報酬率</button>
                <button style={btn(mode === 'px')} onClick={() => setMode('px')}>股價</button>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, margin: '10px 0 4px', fontSize: 12, color: SUB }}>
              <span style={{ fontWeight: period === 'CUSTOM' ? 700 : 400, color: period === 'CUSTOM' ? TEXT : SUB }}>自訂區間</span>
              <input type="date" value={period === 'CUSTOM' ? range.from : (win?.d[0] ?? '')} min={win?.first} max={win?.last}
                     onChange={e => setDate('from', e.target.value)} style={dateInput} />
              <span>～</span>
              <input type="date" value={period === 'CUSTOM' ? range.to : (win?.d[win.d.length - 1] ?? '')} min={win?.first} max={win?.last}
                     onChange={e => setDate('to', e.target.value)} style={dateInput} />
              <span>（改日期即套用；報酬以起日收盤為基準）</span>
            </div>
            {win?.short && <p style={{ ...note, color: UP }}>共同交易期間不足所選區間，從 {win.d[0]} 起算</p>}
            {win && win.d.length > 1 ? (
              <PlotlyWrapper
                traces={win.xs.map((xs, i) => ({
                  x: win.d, y: mode === 'ret' ? xs.map(v => (v / xs[0] - 1) * 100) : xs, name: tickers[i],
                  type: 'scatter', mode: 'lines', line: { color: COLORS[i], width: 2 },
                  hovertemplate: (mode === 'ret' ? '%{y:.2f}%' : '%{y:.2f}') + `<extra>${tickers[i]}</extra>`,
                }))}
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
                <h3 style={{ ...h3, marginTop: 16 }}>風險指標比較（{plabel}）</h3>
                <p style={note}>年化波動＝日報酬標準差×√252；夏普值＝年化報酬÷年化波動（無風險利率以 0 計）；最大回撤＝期間內從高點最大跌幅。</p>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ borderCollapse: 'collapse', width: '100%', maxWidth: 760 }}>
                    <thead><tr>
                      <th style={{ ...th, textAlign: 'left' }}>指標</th>
                      {tickers.map((t, i) => <th key={t} style={{ ...th, color: COLORS[i] }}>{t}</th>)}
                    </tr></thead>
                    <tbody>
                      <Stat label="區間含息報酬" vals={win.ms.map(m => m?.ret ?? null)} fmt={v => pct(v)} better="high" />
                      <Stat label="年化波動率" vals={win.ms.map(m => m?.vol ?? null)} fmt={v => pct(v, 2, false)} better="low" />
                      <Stat label="夏普值" vals={win.ms.map(m => m?.sharpe ?? null)} fmt={v => (v == null ? '—' : v.toFixed(2))} better="high" />
                      <Stat label="最大回撤" vals={win.ms.map(m => m?.mdd ?? null)} fmt={v => pct(v)} better="high" tag="回撤較小" />
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          {/* 族群分布 */}
          <div style={card}>
            <h3 style={h3}>族群分布對照</h3>
            <p style={note}>分類同「持股」分頁的族群鋪陳；權重為占基金比重</p>
            {(() => {
              const max = Math.max(1, ...data.sectors.flatMap(s => s.w));
              return data.sectors.filter(s => Math.max(...s.w) >= 0.05).map(s => (
                <div key={s.name} style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 160px) 1fr', gap: 8, alignItems: 'center', padding: '4px 0', borderBottom: `1px solid ${BORDER}` }}>
                  <div style={{ fontSize: 13 }}>{s.name}</div>
                  <div>
                    {s.w.map((v, i) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 14 }}>
                        <div style={{ width: `${(v / max) * 75}%`, height: 9, background: COLORS[i], borderRadius: 2, minWidth: v > 0 ? 2 : 0 }} />
                        <span style={{ fontSize: 11, fontFamily: MONO, color: COLORS[i] }}>{v > 0 ? `${v.toFixed(1)}%` : '—'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ));
            })()}
          </div>

          {/* 共同持有 */}
          <div style={card}>
            {(() => {
              const common = data.holdings.filter(h => h.w.filter(v => v > 0).length >= 2);
              return (
                <>
                  <h3 style={h3}>共同持有 — 權重對比（{common.length} 檔）</h3>
                  <p style={note}>{n > 2 ? '至少兩檔都持有的股票；「—」表示該檔沒持有。' : ''}預設依權重差排序；點欄位標題可改排序</p>
                  <CommonTable rows={common} tickers={tickers} />
                </>
              );
            })()}
          </div>

          {/* 各自獨有 */}
          <div style={{ ...card, display: 'flex', flexWrap: 'wrap', gap: 24 }}>
            {F.map((f, i) => (
              <OnlyList key={f.ticker} title={`只有 ${f.ticker} 持有`} color={COLORS[i]} i={i}
                        rows={data.holdings.filter(h => h.w[i] > 0 && h.w.every((v, j) => j === i || v === 0)).sort((p, q) => q.w[i] - p.w[i])} />
            ))}
          </div>

          {/* 基本資訊 */}
          <div style={card}>
            <h3 style={h3}>基本資訊對照</h3>
            <p style={note}>市價取證交所即時報價；預估淨值、折溢價、發行單位數取證交所 ETF 即時預估淨值總表（各投信申報）；規模＝發行單位數×預估淨值</p>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', width: '100%', maxWidth: 760 }}>
                <thead><tr>
                  <th style={{ ...th, textAlign: 'left' }}>項目</th>
                  {tickers.map((t, i) => <th key={t} style={{ ...th, color: COLORS[i] }}>{t}</th>)}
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
                      {F.map(f => <td key={f.ticker} style={td}>{fn(f)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
