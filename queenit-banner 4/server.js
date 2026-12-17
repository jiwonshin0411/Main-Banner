import express from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { config, MOCK } from './lib/config.js';
import { loadAssets, assets, findModel, findPose } from './lib/assets.js';
import { runNew, runFollowup, inferMode } from './lib/pipeline.js';
import { extractUrl } from './lib/queenit.js';

const app = express();
app.get('/healthz', (req, res) => res.send('ok'));

// 인터넷에 올렸을 때 아무나 API 비용을 쓰지 못하게 비밀번호 보호 (APP_PASSWORD 설정 시)
if (process.env.APP_PASSWORD) {
  app.use((req, res, next) => {
    const [, b64 = ''] = (req.headers.authorization || '').split(' ');
    const pass = Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':');
    if (pass === process.env.APP_PASSWORD) return next();
    res.set('WWW-Authenticate', 'Basic realm="Banner Studio"').status(401).send('비밀번호가 필요해요');
  });
}
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(config.root, 'public')));
app.use('/outputs', express.static(config.dirs.outputs, { maxAge: '7d' }));

await fs.mkdir(config.dirs.outputs, { recursive: true });
await loadAssets();

// 동시에 너무 많이 돌지 않게 간단한 큐 (이미지 모델 레이트리밋 보호)
let running = 0;
const MAX_CONCURRENT = 2;
const waiters = [];
const acquire = () => (running < MAX_CONCURRENT ? (running++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
const release = () => { const n = waiters.shift(); n ? n() : running--; };

// ── 에셋 썸네일 ──
const thumbCache = new Map();
async function sendThumb(res, file) {
  if (!file) return res.sendStatus(404);
  if (!thumbCache.has(file)) thumbCache.set(file, await sharp(file).rotate().resize(360, 360, { fit: 'cover', position: 'top' }).jpeg({ quality: 80 }).toBuffer());
  res.type('jpeg').set('Cache-Control', 'public, max-age=86400').send(thumbCache.get(file));
}
app.get('/asset/model/:id', (req, res) => sendThumb(res, findModel(req.params.id)?.images[0]));
app.get('/asset/pose/:id', (req, res) => sendThumb(res, findPose(req.params.id)?.file));

app.get('/api/status', (req, res) => {
  res.json({
    mock: MOCK,
    imageModel: config.imageModel,
    imageSize: config.imageSize,
    ready: assets.ready,
    models: assets.models.map((m) => ({ id: m.id, label: m.label, name: m.name, thumb: `/asset/model/${encodeURIComponent(m.id)}` })),
    poses: assets.poses.map((p) => ({ id: p.id, label: p.label, thumb: `/asset/pose/${encodeURIComponent(p.id)}` })),
  });
});

app.post('/api/assets/reload', async (req, res) => { await loadAssets(); res.json({ ok: true }); });

/**
 * POST /api/chat  (응답: NDJSON 스트림)
 * body: { text?, image? (dataURL), context?: {key, modelId, poseId, lastImage}, action?: {mode, setModel, setPose} }
 */
app.post('/api/chat', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  const emit = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch {} };
  const ping = setInterval(() => emit({ type: 'ping' }), 15000);

  const { text = '', image, context, action } = req.body || {};
  // 링크 또는 상품 ID(예: b3ce15e36b323810d558eb61c12c6a4a)
  let url = extractUrl(text);
  let note = url ? text.replace(url, '').trim() : '';
  const idMatch = !url && text.trim().match(/^([0-9a-f]{24,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{5,})(\s+[\s\S]*)?$/i);
  if (idMatch) {
    url = config.productUrlTemplate.replace('{id}', idMatch[1]);
    note = (idMatch[2] || '').trim();
  }

  if (running >= MAX_CONCURRENT) emit({ type: 'note', text: '다른 생성 작업이 진행 중이라 잠시 대기할게요…' });
  await acquire();
  try {
    if (url || image) {
      const upload = image ? Buffer.from(image.split(',')[1] || '', 'base64') : null;
      await runNew({ url: image ? null : url, upload, note: image ? text.trim() : note }, emit);
    } else if (context?.key) {
      const mode = action?.mode || inferMode(text);
      await runFollowup({ ...context, mode, instruction: text.trim(), setModel: action?.setModel, setPose: action?.setPose }, emit);
    } else {
      emit({ type: 'note', text: '퀸잇 상품 링크를 보내주세요. (예: https://web.queenit.kr/products/...)\n링크에서 이미지를 못 찾으면 상품 썸네일 이미지를 직접 올려도 돼요.' });
    }
  } catch (e) {
    console.error(e);
    emit({ type: 'error', message: e.message || String(e) });
  } finally {
    release();
    clearInterval(ping);
    emit({ type: 'done' });
    res.end();
  }
});

app.listen(config.port, () => {
  console.log(`\n  Queenit Banner Studio → http://localhost:${config.port}`);
  console.log(`  이미지 모델: ${config.imageModel} (${config.imageSize})${MOCK ? '  ⚠ MOCK 모드 (GEMINI_API_KEY 없음)' : ''}\n`);
});
