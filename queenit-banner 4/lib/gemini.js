// Gemini REST 클라이언트 (generateContent). SDK 의존 없이 fetch만 사용.
import fs from 'node:fs/promises';
import { config } from './config.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/** 파일/버퍼 → inline_data part */
export async function imagePart(src, mime = 'image/jpeg') {
  const buf = Buffer.isBuffer(src) ? src : await fs.readFile(src);
  if (!Buffer.isBuffer(src)) {
    if (/\.png$/i.test(src)) mime = 'image/png';
    else if (/\.webp$/i.test(src)) mime = 'image/webp';
  }
  return { inline_data: { mime_type: mime, data: buf.toString('base64') } };
}

export const textPart = (text) => ({ text });

async function call(model, body, { retries = 3, timeoutMs = 300_000 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${BASE}/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.apiKey },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json?.error?.message || res.statusText;
        // 429/5xx는 재시도
        if ((res.status === 429 || res.status >= 500) && attempt < retries) {
          lastErr = new Error(`Gemini ${res.status}: ${msg}`);
          await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
          continue;
        }
        throw new Error(`Gemini ${res.status}: ${msg}`);
      }
      return json;
    } catch (e) {
      lastErr = e;
      if (e.name === 'AbortError' && attempt < retries) continue;
      if (attempt >= retries || !/fetch failed|ECONNRESET|ETIMEDOUT/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr;
}

/** 비전 모델로 JSON 응답 받기 */
export async function visionJSON(parts, { system, temperature = 0.4 } = {}) {
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', temperature },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const json = await call(config.visionModel, body, { timeoutMs: 120_000 });
  const text = (json?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error('비전 모델 응답을 JSON으로 읽지 못했습니다: ' + text.slice(0, 200));
  }
}

/** 이미지 생성 → { buffer, mime, text } */
export async function generateImage(parts, { aspectRatio = '1:1', imageSize = config.imageSize } = {}) {
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio, imageSize },
    },
  };
  const json = await call(config.imageModel, body, { retries: 2, timeoutMs: 600_000 });
  const cand = json?.candidates?.[0];
  const out = cand?.content?.parts || [];
  const img = out.find((p) => p.inlineData || p.inline_data);
  if (!img) {
    const reason = cand?.finishReason || json?.promptFeedback?.blockReason || 'unknown';
    const said = out.map((p) => p.text || '').join(' ').slice(0, 300);
    throw new Error(`이미지가 반환되지 않았습니다 (사유: ${reason}) ${said}`);
  }
  const d = img.inlineData || img.inline_data;
  return {
    buffer: Buffer.from(d.data, 'base64'),
    mime: d.mimeType || d.mime_type || 'image/png',
    text: out.map((p) => p.text || '').join(' ').trim(),
  };
}
