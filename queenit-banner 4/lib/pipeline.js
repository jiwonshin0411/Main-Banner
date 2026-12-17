// 상품 → 분석 → 인물·포즈 선택 → 생성 → 검수(재생성) 파이프라인
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { config, MOCK } from './config.js';
import { assets, findModel, findPose, thumb } from './assets.js';
import { visionJSON, generateImage, imagePart, textPart } from './gemini.js';
import { fetchProduct } from './queenit.js';
import {
  ANALYZE_GARMENT_PROMPT, SELECT_PROMPT, QA_PROMPT, EDIT_PROMPT, buildGenerationPrompt,
} from './prompts.js';

const recent = []; // 최근 조합 (다양성 확보용)
const id8 = () => crypto.randomBytes(4).toString('hex');
const jobDir = (key) => path.join(config.dirs.outputs, key);
const pubUrl = (key, file) => `/outputs/${key}/${file}`;

function step(emit, id, label, status = 'run', detail) {
  emit({ type: 'step', id, label, status, detail });
}

// ───────────────────────── 1. 상품 ─────────────────────────
async function prepareProduct({ url, upload }, emit) {
  const key = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${id8()}`;
  let product;
  if (upload) {
    const img = await sharp(upload).rotate().flatten({ background: '#ffffff' })
      .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 94 }).toBuffer();
    product = { title: '업로드한 상품', image: img, pageUrl: null };
  } else {
    step(emit, 'fetch', '퀸잇 상품 페이지에서 메인 썸네일 가져오는 중');
    product = await fetchProduct(url);
    step(emit, 'fetch', '메인 썸네일을 가져왔어요', 'done');
  }
  await fs.mkdir(jobDir(key), { recursive: true });
  await fs.writeFile(path.join(jobDir(key), 'garment.jpg'), product.image);
  emit({ type: 'product', title: product.title, pageUrl: product.pageUrl, image: pubUrl(key, 'garment.jpg') });
  return { key, title: product.title, pageUrl: product.pageUrl, garmentPath: path.join(jobDir(key), 'garment.jpg') };
}

// ───────────────────────── 2. 옷 분석 ─────────────────────────
async function analyze(ctx, emit) {
  step(emit, 'analyze', '옷 분석 중 (색·소재·디테일)');
  let analysis;
  if (MOCK) {
    analysis = {
      category: 'knit', main_item: 'mock product', colors: ['as shown'], material_texture: 'as shown',
      construction_details: [], fit_silhouette: 'regular', vibe: ['minimal'], styling_pieces: 'wide denim', ignore: '',
    };
  } else {
    analysis = await visionJSON([
      textPart(ANALYZE_GARMENT_PROMPT.replace('{{NAME}}', ctx.title || '')),
      await imagePart(await thumb(ctx.garmentPath, 1024), 'image/jpeg'),
    ], { temperature: 0.2 });
  }
  ctx.analysis = analysis;
  const ko = [analysis.category, (analysis.colors || []).join(', '), analysis.fit_silhouette].filter(Boolean).join(' · ');
  step(emit, 'analyze', '옷 분석 완료', 'done', ko);
  return analysis;
}

// ───────────────────────── 3. 인물·포즈 선택 ─────────────────────────
async function select(ctx, emit, { keepModel, keepPose, excludeModels = [], excludePoses = [], extra = '' } = {}) {
  if (!assets.models.length || !assets.poses.length) {
    throw new Error('인물/포즈 에셋이 없습니다. assets/models, assets/poses 폴더를 채우거나 npm run sync-drive 를 실행하세요.');
  }
  step(emit, 'select', '어울리는 인물과 포즈 고르는 중');

  let model = keepModel ? findModel(keepModel) : null;
  let pose = keepPose ? findPose(keepPose) : null;
  let reason = '';
  let sel = { scene: 'studio_wall', styling: ctx.analysis?.styling_pieces };

  if (!model || !pose) {
    if (MOCK) {
      const ms = assets.models.filter((m) => !excludeModels.includes(m.id));
      const ps = assets.poses.filter((p) => !excludePoses.includes(p.id));
      model ||= ms[Math.floor(Math.random() * ms.length)] || assets.models[0];
      pose ||= ps[Math.floor(Math.random() * ps.length)] || assets.poses[0];
      reason = '(MOCK 모드) 무작위로 선택했어요.';
    } else {
      const avoid = [];
      if (recent.length) avoid.push(`Recently used combos (prefer variety, avoid repeating the exact same pose): ${recent.slice(-6).map((r) => `${r.model}+${r.pose}`).join(', ')}`);
      if (excludeModels.length) avoid.push(`Do NOT choose these models: ${excludeModels.map((id) => findModel(id)?.label).join(', ')}`);
      if (excludePoses.length) avoid.push(`Do NOT choose these poses: ${excludePoses.map((id) => findPose(id)?.label).join(', ')}`);
      if (model) avoid.push(`The model is fixed to ${model.label}; choose only the pose.`);
      if (pose) avoid.push(`The pose is fixed to ${pose.label}; choose only the model.`);

      const prompt = SELECT_PROMPT
        .replace('{{ANALYSIS}}', JSON.stringify(ctx.analysis, null, 1))
        .replace('{{NM}}', assets.models.length).replace('{{NP}}', assets.poses.length)
        .replace('{{MODELS}}', assets.models.map((m) => `${m.label}: ${m.description || '(see roster image)'}`).join('\n'))
        .replace('{{POSES}}', assets.poses.map((p) => `${p.label}: ${p.posture || ''} ${p.framing || ''} — ${p.description || ''} ${p.best_for ? '| ' + p.best_for : ''}`).join('\n'))
        .replace('{{AVOID}}', avoid.join('\n'))
        .replace('{{EXTRA}}', extra ? `Art director note: ${extra}` : '');
      const parts = [textPart(prompt), await imagePart(await thumb(ctx.garmentPath, 768), 'image/jpeg'),
        await imagePart(assets.sheets.models, 'image/jpeg')];
      for (const s of assets.sheets.poses) parts.push(await imagePart(s, 'image/jpeg'));
      const r = await visionJSON(parts, { temperature: 0.7 });
      model ||= findModel(r.model);
      pose ||= findPose(r.pose);
      if (excludeModels.includes(model?.id)) model = null;
      if (excludePoses.includes(pose?.id)) pose = null;
      model ||= assets.models.find((m) => !excludeModels.includes(m.id)) || assets.models[0];
      pose ||= assets.poses.find((p) => !excludePoses.includes(p.id)) || assets.poses[0];
      reason = r.reason_ko || '';
      sel = { scene: r.scene || 'studio_wall', styling: r.styling || ctx.analysis.styling_pieces };
    }
  }
  recent.push({ model: model.label, pose: pose.label });
  if (recent.length > 20) recent.shift();

  ctx.model = model; ctx.pose = pose; ctx.selection = sel;
  emit({
    type: 'selection',
    model: { id: model.id, label: model.label, name: model.name, thumb: `/asset/model/${encodeURIComponent(model.id)}` },
    pose: { id: pose.id, label: pose.label, thumb: `/asset/pose/${encodeURIComponent(pose.id)}` },
    reason,
  });
  step(emit, 'select', `${model.name} · 구도 ${pose.label.replace(/^P/, "")} 선택`, 'done');
}

// ───────────────────────── 4. 생성 + 검수 ─────────────────────────
function pickStyleRefs(n) {
  const pool = [...assets.style];
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  return out;
}

async function mockImage(ctx, note) {
  const S = 1024;
  const g = await sharp(ctx.garmentPath).resize(620, 620, { fit: 'inside' }).toBuffer();
  const m = await sharp(ctx.model.images[0]).resize(240, 240, { fit: 'cover' }).toBuffer();
  const p = await sharp(ctx.pose.file).resize(240, 240, { fit: 'cover' }).toBuffer();
  const svg = `<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg"><text x="40" y="70" font-family="sans-serif" font-size="34" fill="#8a8478">MOCK PREVIEW — API 키를 넣으면 실제 생성됩니다</text><text x="40" y="980" font-family="sans-serif" font-size="26" fill="#8a8478">${(note || '').replace(/[<&>]/g, '').slice(0, 60)}</text></svg>`;
  return sharp({ create: { width: S, height: S, channels: 3, background: '#efece6' } })
    .composite([{ input: g, left: 40, top: 120 }, { input: m, left: 740, top: 140 }, { input: p, left: 740, top: 420 }, { input: Buffer.from(svg), left: 0, top: 0 }])
    .png().toBuffer();
}

async function qa(ctx, buffer) {
  if (MOCK || config.qaRetries <= 0) return null;
  try {
    return await visionJSON([
      textPart(QA_PROMPT.replace('{{MAIN}}', ctx.analysis.main_item || '')),
      await imagePart(await thumb(ctx.garmentPath, 1024), 'image/jpeg'),
      await imagePart(await thumb(ctx.model.images[0], 1024), 'image/jpeg'),
      await imagePart(await sharp(buffer).resize(1024).jpeg().toBuffer(), 'image/jpeg'),
    ], { temperature: 0.1 });
  } catch (e) {
    return null;
  }
}
const qaPass = (q) => !q || (q.garment_fidelity >= 7 && q.identity >= 7 && q.artifacts >= 7);
const qaScore = (q) => (q ? q.garment_fidelity * 2 + q.identity * 2 + q.artifacts + q.mood : 0);

async function saveOutput(ctx, buffer, tag) {
  const file = `banner-${tag}-${id8()}.png`;
  // 정확히 1:1 정사각형 보장
  const meta = await sharp(buffer).metadata();
  const side = Math.min(meta.width, meta.height);
  const out = await sharp(buffer).resize(side, side, { fit: 'cover', position: 'attention' }).png().toBuffer();
  await fs.writeFile(path.join(jobDir(ctx.key), file), out);
  return { file, url: pubUrl(ctx.key, file), width: side };
}

async function generate(ctx, emit, { extra = '' } = {}) {
  const identity = ctx.model.images.slice(0, config.maxIdentityRefs);
  const style = pickStyleRefs(config.styleRefs);
  const attempts = 1 + Math.max(0, config.qaRetries);
  let best = null;
  let fix = '';

  for (let a = 1; a <= attempts; a++) {
    step(emit, 'gen', a === 1 ? `고화질 이미지 생성 중 (${config.imageSize}) — 1~2분 정도 걸려요` : `검수 결과를 반영해 다시 생성 중 (${a}/${attempts})`);
    let buffer;
    if (MOCK) {
      await new Promise((r) => setTimeout(r, 1200));
      buffer = await mockImage(ctx, extra);
    } else {
      const prompt = buildGenerationPrompt({
        analysis: ctx.analysis, model: ctx.model, pose: ctx.pose, selection: ctx.selection,
        styleCount: style.length, identityCount: identity.length,
        extra: [extra, fix].filter(Boolean).join('\n'),
      });
      const parts = [textPart(prompt), await imagePart(await thumb(ctx.garmentPath, 1536), 'image/jpeg')];
      for (const f of identity) parts.push(await imagePart(await thumb(f, 1024), 'image/jpeg'));
      parts.push(await imagePart(await thumb(ctx.pose.file, 1024), 'image/jpeg'));
      for (const f of style) parts.push(await imagePart(await thumb(f, 768), 'image/jpeg'));
      ({ buffer } = await generateImage(parts, { aspectRatio: '1:1' }));
    }
    step(emit, 'gen', '이미지 생성 완료', 'done');

    let q = null;
    if (!MOCK && config.qaRetries > 0) {
      step(emit, 'qa', '결과 검수 중 (옷 재현도·인물 일관성·손/디테일)');
      q = await qa(ctx, buffer);
      step(emit, 'qa', q ? `검수: 옷 ${q.garment_fidelity}/10 · 인물 ${q.identity}/10 · 디테일 ${q.artifacts}/10` : '검수 생략', 'done', q?.summary_ko);
    }
    const saved = await saveOutput(ctx, buffer, `a${a}`);
    const cand = { ...saved, qa: q, score: qaScore(q) };
    if (!best || cand.score > best.score) best = cand;
    if (qaPass(q) || a === attempts) break;
    fix = `Fix these problems from the previous attempt: ${(q.issues || []).join('; ')}`;
    emit({ type: 'note', text: `검수 기준 미달이라 한 번 더 생성할게요. (${q.summary_ko || ''})` });
  }
  return best;
}

function finalEvent(ctx, best, emit) {
  emit({
    type: 'final',
    url: best.url,
    width: best.width,
    qa: best.qa,
    context: { key: ctx.key, modelId: ctx.model.id, poseId: ctx.pose.id, lastImage: best.file, title: ctx.title },
  });
}

async function saveCtx(ctx) {
  const { key, title, pageUrl, analysis, selection } = ctx;
  await fs.writeFile(path.join(jobDir(key), 'context.json'), JSON.stringify({ key, title, pageUrl, analysis, selection }, null, 2));
}
async function loadCtx(key) {
  if (!/^[\w-]+$/.test(key)) throw new Error('잘못된 작업 키');
  const c = JSON.parse(await fs.readFile(path.join(jobDir(key), 'context.json'), 'utf8'));
  c.garmentPath = path.join(jobDir(key), 'garment.jpg');
  return c;
}

// ───────────────────────── 공개 API ─────────────────────────
export async function runNew({ url, upload, note }, emit) {
  const ctx = await prepareProduct({ url, upload }, emit);
  await analyze(ctx, emit);
  await saveCtx(ctx);
  await select(ctx, emit, { extra: note });
  await saveCtx(ctx);
  const best = await generate(ctx, emit, { extra: note });
  finalEvent(ctx, best, emit);
}

/**
 * 후속 요청
 * mode: 'regen' | 'change_model' | 'change_pose' | 'change_both' | 'edit' | 'set'
 */
export async function runFollowup({ key, mode, instruction, modelId, poseId, lastImage, setModel, setPose }, emit) {
  const ctx = await loadCtx(key);

  if (mode === 'edit' && lastImage && !MOCK) {
    if (!/^[\w.-]+$/.test(lastImage)) throw new Error('잘못된 이미지');
    ctx.model = findModel(modelId); ctx.pose = findPose(poseId);
    step(emit, 'gen', '요청하신 대로 수정 중');
    const { buffer } = await generateImage([
      textPart(EDIT_PROMPT(instruction)),
      await imagePart(await fs.readFile(path.join(jobDir(key), lastImage)), 'image/png'),
      await imagePart(await thumb(ctx.garmentPath, 1024), 'image/jpeg'),
    ], { aspectRatio: '1:1' });
    step(emit, 'gen', '수정 완료', 'done');
    const saved = await saveOutput(ctx, buffer, 'edit');
    return finalEvent(ctx, { ...saved, qa: null }, emit);
  }

  const opts = { extra: instruction };
  if (mode === 'regen' || mode === 'edit') { opts.keepModel = modelId; opts.keepPose = poseId; }
  if (mode === 'change_model') { opts.keepPose = poseId; opts.excludeModels = [modelId]; }
  if (mode === 'change_pose') { opts.keepModel = modelId; opts.excludePoses = [poseId]; }
  if (mode === 'change_both') { opts.excludeModels = [modelId]; opts.excludePoses = [poseId]; }
  if (mode === 'set') { opts.keepModel = setModel || modelId; opts.keepPose = setPose || poseId; }

  await select(ctx, emit, opts);
  const best = await generate(ctx, emit, { extra: instruction });
  finalEvent(ctx, best, emit);
}

/** 자유 텍스트 → 후속 모드 추정 (간단 규칙) */
export function inferMode(text) {
  const t = text.replace(/\s+/g, '');
  const m = /(다른|바꿔|변경|교체).{0,4}(인물|모델|사람|얼굴)|(인물|모델|사람)(을|를)?(다른|바꿔|변경|교체)/.test(t);
  const p = /(다른|바꿔|변경|교체).{0,4}포즈|포즈(를|을)?(다른|바꿔|변경|교체)/.test(t);
  if (m && p) return 'change_both';
  if (m) return 'change_model';
  if (p) return 'change_pose';
  if (/^(다시|재생성|한번더|한번만더|다시해줘|다시만들어줘|again|retry)/i.test(t)) return 'regen';
  return 'edit';
}
