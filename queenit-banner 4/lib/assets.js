// 고정 에셋(인물 7명, 포즈 수십 개, 스타일 레퍼런스) 로딩 + 콘택트시트 + 자동 설명 캐시
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config, MOCK } from './config.js';
import { visionJSON, imagePart, textPart } from './gemini.js';
import { DESCRIBE_MODEL_PROMPT, DESCRIBE_POSE_PROMPT } from './prompts.js';

const IMG_RE = /\.(jpe?g|png|webp)$/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true });

async function listImages(dir) {
  if (!fss.existsSync(dir)) return [];
  return (await fs.readdir(dir)).filter((f) => IMG_RE.test(f) && !f.startsWith('.')).sort(natural);
}

/**
 * 인물 폴더 구조 2가지 모두 지원
 *  A) assets/models/지수.jpg            → 파일 1개 = 인물 1명
 *  B) assets/models/지수/01.jpg, 02.jpg → 폴더 1개 = 인물 1명 (여러 각도)
 */
async function loadModels() {
  const dir = config.dirs.models;
  if (!fss.existsSync(dir)) return [];
  const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => natural(a.name, b.name));
  const models = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) {
      const imgs = await listImages(path.join(dir, e.name));
      if (imgs.length) models.push({ id: e.name, name: e.name, images: imgs.map((f) => path.join(dir, e.name, f)) });
    } else if (IMG_RE.test(e.name)) {
      const id = e.name.replace(IMG_RE, '');
      models.push({ id, name: id, images: [path.join(dir, e.name)] });
    }
  }
  return models;
}

async function loadPoses() {
  const dir = config.dirs.poses;
  return (await listImages(dir)).map((f) => ({ id: f.replace(IMG_RE, ''), file: path.join(dir, f) }));
}

async function loadStyle() {
  return (await listImages(config.dirs.style)).map((f) => path.join(config.dirs.style, f));
}

/** 라벨이 붙은 콘택트시트 (선택 단계에서 비전 모델에 한 번에 보여주기 위함) */
async function contactSheet(items, { cols = 8, tile = 256, labelOf, fileOf }) {
  const rows = Math.ceil(items.length / cols);
  const W = cols * tile, H = rows * (tile + 36);
  const composites = [];
  for (let i = 0; i < items.length; i++) {
    const x = (i % cols) * tile, y = Math.floor(i / cols) * (tile + 36);
    const img = await sharp(fileOf(items[i])).rotate().resize(tile, tile, { fit: 'contain', background: '#ffffff' }).jpeg().toBuffer();
    composites.push({ input: img, left: x, top: y + 36 });
    const svg = `<svg width="${tile}" height="36" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#111"/><text x="10" y="25" font-family="sans-serif" font-size="22" font-weight="700" fill="#fff">${labelOf(items[i], i)}</text></svg>`;
    composites.push({ input: Buffer.from(svg), left: x, top: y });
  }
  return sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } })
    .composite(composites).jpeg({ quality: 82 }).toBuffer();
}

async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

/** 인물·포즈 텍스트 설명을 비전 모델로 한 번만 만들어 캐시 (선택 정확도 ↑) */
async function describeAll(state, log = () => {}) {
  if (MOCK) return;
  await fs.mkdir(config.dirs.cache, { recursive: true });
  const file = path.join(config.dirs.cache, 'descriptions.json');
  const cache = await readJSON(file, { models: {}, poses: {} });
  const meta = await readJSON(path.join(config.dirs.models, 'meta.json'), {});

  const jobs = [];
  for (const m of state.models) {
    const key = `${m.id}:${m.images.length}`;
    if (meta[m.id]?.description) { m.description = meta[m.id].description; continue; }
    if (cache.models[key]) { m.description = cache.models[key]; continue; }
    jobs.push(async () => {
      const parts = [textPart(DESCRIBE_MODEL_PROMPT)];
      for (const f of m.images.slice(0, 3)) parts.push(await imagePart(await thumb(f, 768), 'image/jpeg'));
      const r = await visionJSON(parts);
      m.description = r.description || JSON.stringify(r);
      cache.models[key] = m.description;
      log(`인물 설명 생성: ${m.id}`);
    });
  }
  for (const p of state.poses) {
    if (cache.poses[p.id]) { Object.assign(p, cache.poses[p.id]); continue; }
    jobs.push(async () => {
      const r = await visionJSON([textPart(DESCRIBE_POSE_PROMPT), await imagePart(await thumb(p.file, 768), 'image/jpeg')]);
      cache.poses[p.id] = { description: r.description, posture: r.posture, framing: r.framing, best_for: r.best_for };
      Object.assign(p, cache.poses[p.id]);
      log(`포즈 설명 생성: ${p.id}`);
    });
  }
  // 동시 3개씩
  for (let i = 0; i < jobs.length; i += 3) {
    await Promise.all(jobs.slice(i, i + 3).map((j) => j().catch((e) => log('설명 실패: ' + e.message))));
    await fs.writeFile(file, JSON.stringify(cache, null, 2));
  }
}

export async function thumb(file, size = 1024) {
  return sharp(file).rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
}

export const assets = { models: [], poses: [], style: [], sheets: { models: null, poses: [] }, ready: false };

export async function loadAssets(log = console.log) {
  assets.models = await loadModels();
  assets.poses = await loadPoses();
  assets.style = await loadStyle();
  assets.models.forEach((m, i) => (m.label = `M${i + 1}`));
  // 파일명에 번호가 있으면(예: 구도15.jpg, pose_15.png) 그 번호를 구도 번호로 사용
  const nums = assets.poses.map((p) => p.id.match(/(\d+)(?!.*\d)/)?.[1]);
  const unique = nums.every((n) => n) && new Set(nums.map(Number)).size === nums.length;
  assets.poses.forEach((p, i) => (p.label = `P${unique ? Number(nums[i]) : i + 1}`));

  if (assets.models.length) {
    assets.sheets.models = await contactSheet(assets.models, {
      cols: Math.min(assets.models.length, 7), tile: 320, labelOf: (m) => m.label, fileOf: (m) => m.images[0],
    });
  }
  assets.sheets.poses = [];
  for (let i = 0; i < assets.poses.length; i += 40) {
    const chunk = assets.poses.slice(i, i + 40);
    assets.sheets.poses.push(await contactSheet(chunk, { cols: 8, tile: 220, labelOf: (p) => p.label, fileOf: (p) => p.file }));
  }
  log(`에셋 로드: 인물 ${assets.models.length}명, 포즈 ${assets.poses.length}개, 스타일 레퍼런스 ${assets.style.length}장`);
  describeAll(assets, log).then(() => { assets.ready = true; log('에셋 설명 캐시 준비 완료'); })
    .catch((e) => log('에셋 설명 캐시 실패: ' + e.message));
  if (MOCK) assets.ready = true;
  return assets;
}

export const findModel = (id) => assets.models.find((m) => m.id === id || m.label === id);
export const findPose = (id) => assets.poses.find((p) => p.id === id || p.label === id);
