// 퀸잇 상품 링크 → { title, imageUrl, imageBuffer }
// 1) 서버에서 HTML을 받아 og:image / JSON-LD / __NEXT_DATA__ / image.queenit.kr URL 순으로 탐색
// 2) 실패하면 (설치돼 있을 경우) Playwright로 렌더링해 가장 큰 상품 이미지를 고름
import * as cheerio from 'cheerio';
import sharp from 'sharp';

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
// 퀸잇 공용 공유 이미지(상품 이미지가 아님)
const GENERIC = /\/share\/share_v\d+|logo|icon|banner_default|placeholder|sprite/i;

export function extractUrl(text) {
  const m = String(text).match(/https?:\/\/[^\s<>"']+/i);
  return m ? m[0].replace(/[),.]+$/, '') : null;
}

export const isQueenitUrl = (u) => /queenit|onelink\.me|app\.link/i.test(u);

function absolutize(u, base) {
  try { return new URL(u.replace(/\\u002F/g, '/'), base).href; } catch { return null; }
}

function pickFromHtml(html, pageUrl) {
  const $ = cheerio.load(html);
  const meta = (p) => $(`meta[property="${p}"]`).attr('content') || $(`meta[name="${p}"]`).attr('content');
  let title = meta('og:title') || $('title').text() || '';
  title = title.replace(/\s*[|\-–]\s*퀸잇.*$/, '').trim();

  const candidates = [];
  const og = meta('og:image') || meta('twitter:image');
  if (og && !GENERIC.test(og)) candidates.push(og);

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).text());
      const arr = Array.isArray(j) ? j : [j];
      for (const o of arr) {
        const img = o?.image;
        if (typeof img === 'string') candidates.push(img);
        else if (Array.isArray(img)) candidates.push(...img.filter((x) => typeof x === 'string'));
        if (!title && o?.name) title = o.name;
      }
    } catch {}
  });

  // Next.js 등 하이드레이션 데이터 안의 상품 이미지
  const next = $('#__NEXT_DATA__').text();
  const blob = next || html;
  const re = /https?:(?:\/\/|\\u002F\\u002F)image\.queenit\.kr[^"'\s\\)]+/g;
  for (const m of blob.match(re) || []) if (!GENERIC.test(m)) candidates.push(m);

  const uniq = [...new Set(candidates.map((u) => absolutize(u, pageUrl)).filter(Boolean))];
  return { title, candidates: uniq };
}

async function download(url, referer) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer || 'https://web.queenit.kr/' } });
  if (!res.ok) throw new Error(`이미지 다운로드 실패 (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const meta = await sharp(buf).metadata();
  return { buf, width: meta.width || 0, height: meta.height || 0 };
}

async function viaBrowser(url) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return null; }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ userAgent: UA, viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45_000 });
    await page.waitForTimeout(1500);
    const data = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll('img')]
        .map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight, top: i.getBoundingClientRect().top }))
        .filter((i) => i.src && i.w >= 300 && i.h >= 300);
      imgs.sort((a, b) => a.top - b.top || b.w * b.h - a.w * a.h); // 화면 맨 위(메인 썸네일) 우선
      const og = document.querySelector('meta[property="og:title"]')?.content;
      return { title: og || document.title, imgs: imgs.map((i) => i.src) };
    });
    return { title: data.title, candidates: data.imgs, finalUrl: page.url() };
  } finally {
    await browser.close();
  }
}

export async function fetchProduct(url) {
  let finalUrl = url, title = '', candidates = [];
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ko-KR,ko;q=0.9' }, redirect: 'follow' });
    finalUrl = res.url || url;
    const html = await res.text();
    ({ title, candidates } = pickFromHtml(html, finalUrl));
  } catch (e) {
    console.warn('HTML fetch 실패:', e.message);
  }

  if (!candidates.length) {
    const r = await viaBrowser(finalUrl);
    if (r) { title = title || r.title; candidates = r.candidates.filter((u) => !GENERIC.test(u)); finalUrl = r.finalUrl || finalUrl; }
  }
  if (!candidates.length) {
    throw new Error('상품 메인 이미지를 찾지 못했습니다. 상품 썸네일 이미지를 채팅창에 직접 올려주시면 그걸로 생성할게요.');
  }

  // 첫 번째로 충분히 큰 이미지를 메인 썸네일로 사용
  for (const c of candidates.slice(0, 6)) {
    try {
      const d = await download(c, finalUrl);
      if (d.width >= 300 && d.height >= 300) {
        const jpeg = await sharp(d.buf).rotate().flatten({ background: '#ffffff' })
          .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 94 }).toBuffer();
        return { title: title || '퀸잇 상품', imageUrl: c, pageUrl: finalUrl, image: jpeg };
      }
    } catch {}
  }
  throw new Error('상품 이미지를 내려받지 못했습니다. 썸네일 이미지를 직접 올려주세요.');
}
