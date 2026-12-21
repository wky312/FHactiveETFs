import { NextRequest, NextResponse } from 'next/server';
import { computeEtfCompare, listCompareFunds } from '@/lib/etfCompare';

export const dynamic = 'force-dynamic';
// 首次查詢要抓兩檔持股＋3 年股價；之後 10 分鐘內快取
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  try {
    if (sp.get('funds') === '1') {
      return NextResponse.json(listCompareFunds(), { headers: { 'Cache-Control': 'no-store' } });
    }
    const a = sp.get('a'), b = sp.get('b');
    if (!a || !b) return NextResponse.json({ error: '缺少參數（需 a, b）' }, { status: 400 });
    return NextResponse.json(await computeEtfCompare(a, b), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : '未知錯誤' }, { status: 500 });
  }
}
