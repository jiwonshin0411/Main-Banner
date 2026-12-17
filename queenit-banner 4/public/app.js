// ─────────────────────────────────────────────
// 배너 스튜디오 – 채팅 UI
// ─────────────────────────────────────────────
const $ = (s, el = document) => el.querySelector(s);
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const poseNo = (label = '') => label.replace(/^P/, '');

const els = {
  thread: $('#thread'), history: $('#history'), input: $('#input'), form: $('#composer'), send: $('#send'),
  file: $('#file'), attach: $('#attachPreview'), status: $('#status'), sidebar: $('#sidebar'),
  picker: $('#picker'), pickModels: $('#pickModels'), pickPoses: $('#pickPoses'), lightbox: $('#lightbox'),
};

let status = { models: [], poses: [] };
let chats = load();
let currentId = chats[0]?.id || null;
let attachment = null; // { dataUrl, thumb }
let busy = false;

function load() { try { return JSON.parse(localStorage.getItem('bs.chats') || '[]'); } catch { return []; } }
function save() {
  try { localStorage.setItem('bs.chats', JSON.stringify(chats.slice(0, 60))); }
  catch { chats = chats.slice(0, 20); localStorage.setItem('bs.chats', JSON.stringify(chats)); }
}
const current = () => chats.find((c) => c.id === currentId);

// ── 상태 ──
async function loadStatus() {
  try {
    status = await (await fetch('/api/status')).json();
    const lines = [`모델 ${status.models.length}명 · 구도 ${status.poses.length}개 · ${status.imageSize}`];
    if (status.mock) lines.push('<span class="warn">MOCK 모드 — .env에 GEMINI_API_KEY를 넣어주세요</span>');
    if (!status.models.length || !status.poses.length) lines.push('<span class="warn">assets 폴더에 인물/포즈 이미지를 넣어주세요</span>');
    els.status.innerHTML = lines.join('<br/>');
  } catch { els.status.textContent = '서버 연결 실패'; }
}

// ── 사이드바 ──
function renderHistory() {
  els.history.innerHTML = chats.filter((c) => c.messages.length).map((c) => `
    <button class="h-item ${c.id === currentId ? 'active' : ''}" data-id="${c.id}">
      ${c.thumb ? `<img class="h-thumb" src="${esc(c.thumb)}" alt="" loading="lazy"/>` : '<span class="h-thumb"></span>'}
      <span style="min-width:0"><div class="h-title">${esc(c.title || '새 배너')}</div><div class="h-sub">${esc(c.sub || '')}</div></span>
      <span class="h-del" data-del="${c.id}" title="삭제">✕</span>
    </button>`).join('');
}
els.history.addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    chats = chats.filter((c) => c.id !== del.dataset.del);
    if (currentId === del.dataset.del) currentId = chats[0]?.id || null;
    save(); render(); return;
  }
  const item = e.target.closest('.h-item');
  if (item) { currentId = item.dataset.id; els.sidebar.classList.remove('open'); render(); }
});
$('#newChat').onclick = () => {
  const c = current();
  if (!c || c.messages.length) { const n = { id: uid(), title: '', sub: '', thumb: '', messages: [], context: null }; chats.unshift(n); currentId = n.id; }
  els.sidebar.classList.remove('open'); render(); els.input.focus();
};
$('#menuBtn').onclick = () => els.sidebar.classList.toggle('open');

// ── 대화 렌더링 ──
function render() {
  renderHistory();
  const c = current();
  if (!c || !c.messages.length) {
    els.thread.innerHTML = `<div class="empty"><h1>어떤 상품으로 배너를 만들까요?</h1>
      <p>퀸잇 상품 링크나 ID를 보내주시면 옷에 어울리는 모델과 구도를 골라<br/>1:1 고화질 배너를 만들어 드려요.</p></div>`;
    return;
  }
  els.thread.innerHTML = `<div class="col">${c.messages.map(renderMsg).join('')}</div>`;
  els.thread.scrollTop = els.thread.scrollHeight;
}

function renderMsg(m, i) {
  if (m.role === 'user') {
    const img = m.image ? `<img src="${m.image}" alt=""/>` : '';
    return `<div class="msg-user"><div class="bubble ${m.image && !m.text ? 'img-only' : ''}">${img}${esc(m.text || '')}</div></div>`;
  }
  return `<div class="msg-ai" data-i="${i}"><div class="avatar"></div><div class="ai-body">${renderAi(m.s, i)}</div></div>`;
}

function renderAi(s, i) {
  const notes = (s.notes || []).map((n) => `<div class="note">${esc(n)}</div>`).join('');
  if (s.error) return `${notes}<div class="err">${esc(s.error)}</div>${s.canRetry ? `<div class="actions" style="margin-top:12px"><button class="pill" data-act="retry" data-i="${i}">다시 시도</button></div>` : ''}`;
  if (s.final) {
    const f = s.final, sel = s.selection;
    const cap = [sel?.model?.name, sel?.pose ? `구도 ${poseNo(sel.pose.label)}` : '', '1:1', f.width ? `${f.width}px` : ''].filter(Boolean).join(' · ');
    const attempts = (s.attempts || []).length > 1
      ? `<div class="attempts">${s.attempts.map((u) => `<img src="${u}" class="${u === f.url ? 'on' : ''}" data-act="pick" data-i="${i}" data-url="${u}" alt=""/>`).join('')}</div>` : '';
    return `<img class="banner" src="${f.url}" alt="생성된 배너" data-zoom/>
      ${attempts}
      <div class="caption">${esc(cap)}</div>
      <div class="actions">
        <button class="pill" data-act="download" data-i="${i}">다운로드</button>
        <button class="pill" data-act="change_both" data-i="${i}">다른 모델·구도로 다시</button>
        <button class="pill" data-act="pickset" data-i="${i}">모델·구도 직접 선택</button>
      </div>`;
  }
  if (!s.steps?.length && !s.product && notes) return notes; // 안내 메시지만
  const steps = (s.steps || []).map((st) => `<div class="step ${st.status}">
      <span class="ic">${st.status === 'done' ? '✓' : st.status === 'error' ? '!' : '<span class="spin"></span>'}</span>
      <span>${esc(st.label)}${st.detail ? `<span class="d">${esc(st.detail)}</span>` : ''}</span></div>`).join('');
  const picks = s.selection ? `<div class="picks"><img src="${s.selection.model.thumb}" title="${esc(s.selection.model.name)}" alt=""/><img src="${s.selection.pose.thumb}" alt=""/></div>` : '';
  return `${notes}<div class="working">
      ${s.product?.image ? `<img class="garment" src="${s.product.image}" alt=""/>` : ''}${picks}
      <div class="steps">${steps || '<div class="step"><span class="ic"><span class="spin"></span></span><span>준비 중</span></div>'}</div>
    </div>
    ${s.selection?.reason ? `<div class="reason" style="margin-top:14px">${esc(s.selection.reason)}</div>` : ''}`;
}

function updateAi(i) {
  const c = current();
  const node = els.thread.querySelector(`.msg-ai[data-i="${i}"] .ai-body`);
  if (node) node.innerHTML = renderAi(c.messages[i].s, i);
  els.thread.scrollTop = els.thread.scrollHeight;
}

// ── 전송 ──
async function send({ text = '', image = null, imageThumb = null, action = null, contextOverride = null, silent = false }) {
  if (busy) return;
  let c = current();
  if (!c) { c = { id: uid(), title: '', sub: '', thumb: '', messages: [], context: null }; chats.unshift(c); currentId = c.id; }
  const chatId = c.id;
  if (!silent) c.messages.push({ role: 'user', text, image: imageThumb });
  if (!c.sub) c.sub = text || '이미지 업로드';
  const ai = { role: 'ai', s: { steps: [], notes: [], attempts: [] }, req: { text, action, context: contextOverride || c.context } };
  c.messages.push(ai);
  const i = c.messages.length - 1;
  save(); render();
  setBusy(true);

  const body = { text, image, context: contextOverride || c.context, action };
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (line) handle(chatId, i, JSON.parse(line));
      }
    }
  } catch (e) {
    handle(chatId, i, { type: 'error', message: '서버와 연결이 끊겼어요: ' + e.message });
  } finally {
    const cc = chats.find((x) => x.id === chatId);
    if (cc) { const s = cc.messages[i].s; if (!s.final && !s.error && !s.notes.length) s.error = '응답이 비어 있어요. 다시 시도해 주세요.'; }
    save(); setBusy(false);
    if (currentId === chatId) render();
  }
}

function handle(chatId, i, ev) {
  const c = chats.find((x) => x.id === chatId);
  if (!c) return;
  const s = c.messages[i].s;
  switch (ev.type) {
    case 'step': {
      const ex = s.steps.find((x) => x.id === ev.id && x.status === 'run');
      if (ex) Object.assign(ex, ev); else s.steps.push({ ...ev });
      break;
    }
    case 'product':
      s.product = ev;
      if (!c.title) c.title = ev.title;
      if (!c.thumb) c.thumb = ev.image;
      renderHistory();
      break;
    case 'selection': s.selection = ev; break;
    case 'note': s.notes.push(ev.text); break;
    case 'final':
      s.final = ev; s.attempts.push(ev.url);
      c.context = ev.context; c.thumb = ev.url;
      if (!c.title && ev.context.title) c.title = ev.context.title;
      renderHistory();
      break;
    case 'error': s.error = ev.message; s.canRetry = true; break;
    case 'ping': case 'done': return;
  }
  if (currentId === chatId) updateAi(i);
  save();
}

function setBusy(b) {
  busy = b;
  els.send.disabled = b;
  els.input.placeholder = b ? '생성 중이에요… 끝나면 수정 요청을 적을 수 있어요' : (current()?.context ? '수정 요청(예: 배경을 창가로) 또는 새 상품 링크·ID' : '상품 링크 또는 ID를 입력하세요');
}

// ── 액션 버튼 ──
els.thread.addEventListener('click', (e) => {
  if (e.target.matches('[data-zoom]')) { $('img', els.lightbox).src = e.target.src; els.lightbox.hidden = false; return; }
  const b = e.target.closest('[data-act]');
  if (!b || busy && b.dataset.act !== 'download' && b.dataset.act !== 'pick') return;
  const c = current();
  const m = c.messages[+b.dataset.i];
  const act = b.dataset.act;
  if (act === 'download') {
    const s = m.s, a = document.createElement('a');
    const name = [c.title || 'banner', s.selection?.model?.name, s.selection ? `구도${poseNo(s.selection.pose.label)}` : ''].filter(Boolean).join('_');
    a.href = s.final.url; a.download = `${name.replace(/[\\/:*?"<>|]/g, '')}.png`; a.click();
  } else if (act === 'pick') {
    m.s.final = { ...m.s.final, url: b.dataset.url }; save(); updateAi(+b.dataset.i);
  } else if (act === 'change_both') {
    send({ action: { mode: 'change_both' }, contextOverride: m.s.final.context, silent: true });
  } else if (act === 'pickset') {
    openPicker(m.s.final.context);
  } else if (act === 'retry') {
    c.messages.splice(+b.dataset.i, 1);
    const u = c.messages[c.messages.length - 1];
    if (u?.role === 'user') c.messages.pop();
    send({ text: m.req.text, action: m.req.action, contextOverride: m.req.context, imageThumb: u?.image });
  }
});
els.lightbox.onclick = () => (els.lightbox.hidden = true);

// ── 모델·구도 직접 선택 ──
let pickCtx = null, pick = { model: null, pose: null };
function openPicker(ctx) {
  pickCtx = ctx; pick = { model: null, pose: null };
  els.pickModels.innerHTML = status.models.map((m) => `<button type="button" class="tile ${m.id === ctx.modelId ? 'cur' : ''}" data-k="model" data-id="${esc(m.id)}"><img src="${m.thumb}" alt="" loading="lazy"/><span>${esc(m.name)}</span></button>`).join('');
  els.pickPoses.innerHTML = status.poses.map((p) => `<button type="button" class="tile ${p.id === ctx.poseId ? 'cur' : ''}" data-k="pose" data-id="${esc(p.id)}"><img src="${p.thumb}" alt="" loading="lazy"/><span>구도 ${poseNo(p.label)}</span></button>`).join('');
  els.picker.showModal();
}
els.picker.addEventListener('click', (e) => {
  const t = e.target.closest('.tile');
  if (!t) return;
  const k = t.dataset.k;
  pick[k] = pick[k] === t.dataset.id ? null : t.dataset.id;
  els.picker.querySelectorAll(`.tile[data-k="${k}"]`).forEach((x) => x.classList.toggle('sel', x.dataset.id === pick[k]));
});
els.picker.addEventListener('close', () => {
  if (els.picker.returnValue !== 'apply' || (!pick.model && !pick.pose)) return;
  send({ action: { mode: 'set', setModel: pick.model, setPose: pick.pose }, contextOverride: pickCtx, silent: true });
});

// ── 입력창 ──
function autosize() { els.input.style.height = 'auto'; els.input.style.height = Math.min(els.input.scrollHeight, 160) + 'px'; }
els.input.addEventListener('input', autosize);
els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); els.form.requestSubmit(); }
});
els.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = els.input.value.trim();
  if (busy || (!text && !attachment)) return;
  const a = attachment;
  els.input.value = ''; autosize(); clearAttach();
  send({ text, image: a?.dataUrl, imageThumb: a?.thumb });
});

async function readImage(file) {
  const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
  const img = new Image(); img.src = dataUrl; await img.decode();
  const sc = Math.min(1, 360 / Math.max(img.width, img.height));
  const cv = Object.assign(document.createElement('canvas'), { width: img.width * sc, height: img.height * sc });
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return { dataUrl, thumb: cv.toDataURL('image/jpeg', 0.8) };
}
function clearAttach() { attachment = null; els.attach.hidden = true; els.attach.innerHTML = ''; els.file.value = ''; }
async function setAttach(file) {
  if (!file?.type.startsWith('image/')) return;
  attachment = await readImage(file);
  els.attach.innerHTML = `<div class="chip"><img src="${attachment.thumb}" alt=""/><button type="button" aria-label="삭제">✕</button></div>`;
  els.attach.hidden = false;
  $('button', els.attach).onclick = clearAttach;
  els.input.focus();
}
els.file.onchange = () => setAttach(els.file.files[0]);
els.input.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])][0]; if (f) { e.preventDefault(); setAttach(f); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); setAttach(e.dataTransfer.files[0]); });

// 새로고침 중 끊긴 작업 정리
chats.forEach((c) => c.messages.forEach((m) => { if (m.role === 'ai' && !m.s.final && !m.s.error && m.s.steps?.length) { m.s.error = '페이지를 새로고침해서 작업이 중단됐어요.'; m.s.canRetry = true; } }));
save();
loadStatus(); render(); setBusy(false);
