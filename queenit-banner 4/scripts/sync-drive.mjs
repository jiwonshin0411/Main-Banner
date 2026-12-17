// 구글 드라이브 공유 폴더 → assets/models, assets/poses 로 내려받기
// 사용: .env 에 GOOGLE_API_KEY 설정 후  npm run sync-drive
// 폴더는 "링크가 있는 모든 사용자 - 뷰어"로 공유돼 있어야 합니다.
import 'dotenv/config';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = process.env.GOOGLE_API_KEY;
const TARGETS = [
  { id: process.env.DRIVE_MODELS_FOLDER_ID || '1gDrEb_FIhuizKB9Rjyq4_ori5CCbT0rK', dir: path.join(ROOT, 'assets', 'models') },
  { id: process.env.DRIVE_POSES_FOLDER_ID || '1Iu26fipo4bfrl3DmM0w6ChzM3B6Grxr-', dir: path.join(ROOT, 'assets', 'poses') },
];
if (!KEY) {
  console.error('GOOGLE_API_KEY가 없습니다. Google Cloud 콘솔에서 Drive API를 켜고 API 키를 만든 뒤 .env에 넣어주세요.\n(또는 드라이브에서 폴더를 직접 다운로드해 assets/models, assets/poses에 풀어도 됩니다.)');
  process.exit(1);
}

async function list(folderId) {
  const files = [];
  let pageToken = '';
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,md5Checksum)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${KEY}${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const r = await fetch(url);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || r.statusText);
    files.push(...j.files);
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return files;
}

const safe = (n) => n.replace(/[\\/:*?"<>|]/g, '_');

async function sync(folderId, dir) {
  await fs.mkdir(dir, { recursive: true });
  let n = 0;
  for (const f of await list(folderId)) {
    if (f.mimeType === 'application/vnd.google-apps.folder') {
      n += await sync(f.id, path.join(dir, safe(f.name))); // 인물별 하위 폴더 지원
      continue;
    }
    if (!/^image\//.test(f.mimeType)) continue;
    const out = path.join(dir, safe(f.name));
    if (fss.existsSync(out)) continue;
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media&supportsAllDrives=true&key=${KEY}`);
    if (!r.ok) { console.warn('  실패:', f.name, r.status); continue; }
    await fs.writeFile(out, Buffer.from(await r.arrayBuffer()));
    console.log('  ↓', path.relative(ROOT, out));
    n++;
  }
  return n;
}

for (const t of TARGETS) {
  console.log(`동기화: ${t.id} → ${path.relative(ROOT, t.dir)}`);
  const n = await sync(t.id, t.dir);
  console.log(`  새 파일 ${n}개\n`);
}
console.log('완료. 서버가 켜져 있다면 재시작하거나 POST /api/assets/reload 를 호출하세요.');
