'use strict';
/*
 * WebP / AVIF / HEIC -> JPG/PNG batch converter.
 * Pipeline per file: createImageBitmap(file) -> canvas -> canvas.toBlob().
 * WebP and AVIF decode natively in Chromium/Edge/Firefox.
 * HEIC/HEIF does NOT decode natively in any browser -> decoded by libheif (WASM, heic.js),
 * lazy-loaded only when a HEIC file is added; the result is drawn on a canvas and encoded the same way.
 * Logic lives in core.js. 'free' = no limit, no purchase UI (v1.0).
 * The 'iap' branch is kept for phase 2 (dummy unlock, no payment processed).
 */

const MONETIZATION_MODE = 'free'; // 'free' | 'iap'
const APP_VERSION = '1.1.0';
const MS_STORE_PRODUCT_ID = '9N3V4FVZMXHK';   // reserved in Partner Center 2026-11-23; empty = no review prompt
const FREE_LIMIT = 5;             // iap mode only

const core = WicCore.createCore({
  mode: MONETIZATION_MODE, storage: localStorage, productId: MS_STORE_PRODUCT_ID,
  version: APP_VERSION, freeLimit: FREE_LIMIT,
});
core.recordFirstRun();

const drop = document.getElementById('drop');
const picker = document.getElementById('picker');
const formatSel = document.getElementById('format');
const qualityRange = document.getElementById('quality');
const qualityVal = document.getElementById('qualityVal');
const qualityRow = document.getElementById('qualityRow');
const convertBtn = document.getElementById('convertBtn');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const clearBtn = document.getElementById('clearBtn');
const reviewSlot = document.getElementById('reviewSlot');
let quotaEl = null, paywall = null, unlockBtn = null; // created only in 'iap' mode
const listEl = document.getElementById('list');
const heicStatus = document.getElementById('heicStatus');

/** @type {Array<{id:number,file:File,thumbUrl:string,status:string,error?:string,outBlob?:Blob,outUrl?:string,outName?:string}>} */
const items = [];
let nextId = 1;
let converting = false;
let heicLoaded = false;

// ---------- monetization (iap mode only) ----------

const isPro = core.isPro;
const remainingFree = core.remainingFree;

function setupMonetizationUI() {
  core.applyMode(document); // 'free': nothing to remove from markup; kept as a safety net
  if (MONETIZATION_MODE !== 'iap') return;
  quotaEl = document.createElement('div');
  quotaEl.id = 'quota';
  paywall = document.createElement('div');
  paywall.id = 'paywall';
  paywall.style.display = 'none';
  paywall.innerHTML = '<strong>Free limit reached</strong><p>Pro Unlock removes the limit. One-time purchase.</p>';
  unlockBtn = document.createElement('button');
  unlockBtn.id = 'unlockBtn';
  unlockBtn.textContent = 'Unlock Pro (dummy, prototype only)';
  unlockBtn.addEventListener('click', () => {
    // DUMMY unlock. Real build: Microsoft Store IAP receipt check.
    localStorage.setItem('wic_pro_unlocked', '1');
    refreshQuota();
    refreshButtons();
  });
  paywall.appendChild(unlockBtn);
  listEl.before(quotaEl, paywall);
}

function refreshQuota() {
  if (MONETIZATION_MODE !== 'iap') return;
  if (isPro()) {
    quotaEl.textContent = 'Pro unlocked (dummy).';
    paywall.style.display = 'none';
  } else {
    quotaEl.textContent = 'Free conversions left today: ' + remainingFree() + ' / ' + FREE_LIMIT;
    paywall.style.display = remainingFree() <= 0 && items.some(i => i.status === 'pending' || i.status === 'blocked') ? 'block' : 'none';
  }
}

// ---------- review prompt (one line, not a modal, no reward) ----------

function showReviewLine() {
  if (document.getElementById('review')) return;
  const row = document.createElement('div');
  row.id = 'review';
  const text = document.createElement('span');
  text.textContent = 'Useful? ';
  const a = document.createElement('a');
  a.href = core.reviewUrl();
  a.textContent = 'Rate it in the Microsoft Store';
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';
  close.addEventListener('click', () => row.remove());
  row.append(text, a, close);
  reviewSlot.appendChild(row);
  core.markReviewAsked();
}

setupMonetizationUI();

// ---------- file intake ----------

function isHeic(file) {
  return /\.(heic|heif)$/i.test(file.name) || /heic|heif/i.test(file.type);
}

function setHeicStatus(text, isError) {
  heicStatus.textContent = text;
  heicStatus.hidden = !text;
  heicStatus.className = isError ? 'error' : '';
}

// Lazy-load the HEIC decoder (first time only) and show progress.
function prepareHeic() {
  setHeicStatus('Loading HEIC decoder (first time only)… 0%');
  return WicHeic.load((frac, bytes) => {
    setHeicStatus('Loading HEIC decoder (first time only)… ' + (frac == null ? (bytes / 1048576).toFixed(1) + ' MB' : Math.round(frac * 100) + '%'));
  }).then(() => setHeicStatus(''), err => { setHeicStatus(err.message, true); throw err; });
}

function addFiles(fileList) {
  let needHeic = false;
  for (const file of fileList) {
    const item = {
      id: nextId++,
      file,
      thumbUrl: URL.createObjectURL(file),
      status: 'pending',
    };
    if (isHeic(file)) {
      item.heic = true;
      needHeic = true;
    } else if (!/^(image\/(webp|avif|png|jpeg)|)$/.test(file.type) && !/\.(webp|avif|png|jpe?g)$/i.test(file.name)) {
      item.status = 'error';
      item.error = 'Unsupported file type: ' + (file.type || 'unknown');
    }
    items.push(item);
    renderItem(item);
  }
  refreshButtons();
  refreshQuota();
  if (needHeic) prepareHeic().catch(() => { /* shown in heicStatus; retried at convert time */ });
}

drop.addEventListener('click', () => picker.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } });
picker.addEventListener('change', () => { addFiles(picker.files); picker.value = ''; });

for (const ev of ['dragenter', 'dragover']) {
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('dragover'); });
}
for (const ev of ['dragleave', 'drop']) {
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('dragover'); });
}
drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));
// Also accept drops anywhere on the page (users miss the box).
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());

// ---------- rendering ----------

function fmtSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function renderItem(item) {
  const li = document.createElement('li');
  li.id = 'item-' + item.id;

  const img = document.createElement('img');
  img.src = item.thumbUrl;
  img.alt = '';
  // HEIC thumbnails won't render in browsers; hide the broken-image icon.
  img.onerror = () => { img.style.visibility = 'hidden'; };
  li.appendChild(img);

  const meta = document.createElement('div');
  meta.className = 'meta';
  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = item.file.name;
  const detail = document.createElement('div');
  detail.className = 'detail';
  detail.textContent = fmtSize(item.file.size);
  meta.appendChild(name);
  meta.appendChild(detail);
  li.appendChild(meta);

  const status = document.createElement('div');
  status.className = 'status';
  li.appendChild(status);

  const action = document.createElement('div');
  li.appendChild(action);
  item._els = { li, detail, status, action };
  updateItemUI(item);
  listEl.appendChild(li);
}

function updateItemUI(item) {
  if (!item._els) return;
  const { detail, status, action } = item._els;
  status.className = 'status' + (item.status === 'error' ? ' error' : item.status === 'done' ? ' done' : '');
  action.innerHTML = '';
  if (item.status === 'pending') {
    status.textContent = 'Pending';
    detail.textContent = fmtSize(item.file.size);
  } else if (item.status === 'converting') {
    status.textContent = 'Converting…';
  } else if (item.status === 'done') {
    status.textContent = 'Done';
    detail.textContent = fmtSize(item.file.size) + ' → ' + fmtSize(item.outBlob.size);
    const a = document.createElement('a');
    a.href = item.outUrl;
    a.download = item.outName;
    a.textContent = 'Download';
    action.appendChild(a);
  } else if (item.status === 'blocked') {
    status.textContent = 'Free limit';
    detail.textContent = fmtSize(item.file.size) + ' — daily limit reached';
  } else if (item.status === 'error') {
    status.textContent = 'Error';
    detail.textContent = item.error || 'Conversion failed';
  }
}

function refreshButtons() {
  const hasPending = items.some(i => i.status === 'pending' || i.status === 'blocked');
  convertBtn.disabled = converting || !hasPending;
  downloadAllBtn.disabled = !items.some(i => i.status === 'done');
  clearBtn.disabled = converting || items.length === 0;
}

// ---------- conversion ----------

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Encoding failed (canvas.toBlob returned null)'))), type, quality);
  });
}

async function convertOne(item, outType, quality) {
  let bitmap = null, heicCanvas = null;
  if (item.heic) {
    if (!heicLoaded) { await prepareHeic(); heicLoaded = true; }
    heicCanvas = await WicHeic.decodeToCanvas(item.file);
  } else {
    bitmap = await createImageBitmap(item.file);
  }
  const src = heicCanvas || bitmap;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = src.width;
    canvas.height = src.height;
    const ctx = canvas.getContext('2d');
    if (outType === 'image/jpeg') {
      // JPEG has no alpha: composite onto white instead of black.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(src, 0, 0);
    const blob = await canvasToBlob(canvas, outType, quality);
    canvas.width = 0; canvas.height = 0; // release backing store promptly
    return blob;
  } finally {
    if (bitmap) bitmap.close();
    if (heicCanvas) { heicCanvas.width = 0; heicCanvas.height = 0; }
  }
}

convertBtn.addEventListener('click', async () => {
  if (converting) return;
  converting = true;
  refreshButtons();
  const outType = formatSel.value;
  const quality = Number(qualityRange.value) / 100;
  const ext = outType === 'image/png' ? '.png' : '.jpg';

  const result = await core.runBatch(items, async item => {
    const blob = await convertOne(item, outType, quality);
    item.outBlob = blob;
    item.outUrl = URL.createObjectURL(blob);
    item.outName = item.file.name.replace(/\.[^.]+$/, '') + ext;
  }, { update: item => { updateItemUI(item); refreshQuota(); } });
  converting = false;
  refreshButtons();
  refreshQuota();
  if (result.askReview) showReviewLine();
});

downloadAllBtn.addEventListener('click', () => {
  // Sequential anchor clicks; browsers may throttle very rapid multi-downloads,
  // so space them slightly.
  const done = items.filter(i => i.status === 'done');
  done.forEach((item, idx) => {
    setTimeout(() => {
      const a = document.createElement('a');
      a.href = item.outUrl;
      a.download = item.outName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, idx * 350);
  });
});

clearBtn.addEventListener('click', () => {
  for (const item of items) {
    URL.revokeObjectURL(item.thumbUrl);
    if (item.outUrl) URL.revokeObjectURL(item.outUrl);
  }
  items.length = 0;
  listEl.innerHTML = '';
  refreshButtons();
  refreshQuota();
});

// ---------- settings UI ----------

qualityRange.addEventListener('input', () => { qualityVal.textContent = qualityRange.value; });
formatSel.addEventListener('change', () => {
  qualityRow.style.display = formatSel.value === 'image/png' ? 'none' : '';
});

refreshQuota();
refreshButtons();
