import { NextRequest, NextResponse } from 'next/server';
import { computeLiveContribution, computeLiveQuotes, listLiveFunds } from '@/lib/liveContribution';

export const dynamic = 'force-dynamic';
// 首次查詢要抓持股＋全部持股即時報價；之後持股快取 10 分鐘、報價結果快取 30 秒
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  try {
    if (sp.get('funds') === '1') {
      return NextResponse.json(listLiveFunds(), { headers: { 'Cache-Control': 'no-store' } });
    }
    // ?quotes=00409A,00988A → 只回 ETF 市價＋預估淨值（輕量，前端每 3 秒刷新用）
    const q = sp.get('quotes');
    if (q) {
      return NextResponse.json(await computeLiveQuotes(q.split(',')), { headers: { 'Cache-Control': 'no-store' } });
    }
    const fund = sp.get('fund') || '00409A';
    const res = await computeLiveContribution(fund);
    return NextResponse.json(res, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '未知錯誤' }, { status: 500 });
  }
}
