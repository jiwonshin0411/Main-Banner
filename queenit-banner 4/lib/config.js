import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

export const config = {
  root: ROOT,
  port: int(process.env.PORT, 3000),
  apiKey: process.env.GEMINI_API_KEY || '',
  imageModel: process.env.IMAGE_MODEL || 'gemini-3-pro-image',
  visionModel: process.env.VISION_MODEL || 'gemini-3.6-flash',
  productUrlTemplate: process.env.PRODUCT_URL_TEMPLATE || 'https://web.queenit.kr/products/{id}',
  imageSize:(process.env.IMAGE_SIZE || '2K').toUpperCase(),
  qaRetries: int(process.env.QA_RETRIES, 1),
  styleRefs: Math.min(3, Math.max(0, int(process.env.STYLE_REFS, 2))),
  maxIdentityRefs: Math.min(4, Math.max(1, int(process.env.MAX_IDENTITY_REFS, 3))),
  dirs: {
    models: path.join(ROOT, 'assets', 'models'),
    poses: path.join(ROOT, 'assets', 'poses'),
    style: path.join(ROOT, 'assets', 'style'),
    cache: path.join(ROOT, 'assets', '.cache'),
    outputs: path.join(ROOT, 'outputs'),
  },
};

export const MOCK = !config.apiKey;
