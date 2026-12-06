/* 精算書兼水揚仕切書（JF沖縄魚市場）の読み取り
   PDF → 文字データをそのまま読む（文字がないPDFは画像にして文字認識）
   画像（スクショ・写真） → Tesseract.js（日本語）で端末の中で文字認識する。外部のAPIやキーは使わない。
   読み取った行は parse() で「魚種・kg・単価・金額」と、セリ日・控除額・消費税に分ける。 */
(function (root) {
'use strict';
// 読み取りの部品（初回だけ読み込み、以後は端末に保存される）
const CFG = {
  tess: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  lang: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/jpn@1.0.0/4.0.0_best_int',
  pdfjs: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  pdfw: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs'
};

/* ── 文字の整え ── */
const norm = s => String(s || '').normalize('NFKC')
  .replace(/[ー−–—―‐-]/g, m => m === '-' ? '-' : 'ー')
  .replace(/[｜|¦]/g, '|');
const int = s => { const v = parseInt(String(s || '').replace(/[^\d]/g, ''), 10); return isFinite(v) ? v : null; };
const kgNum = s => { const v = parseFloat(String(s || '').replace(',', '.').replace(/[^\d.]/g, '')); return isFinite(v) ? v : null; };

/* ── 行の読み取り ──
   例: "1691 ベラ 0 6.9|kg 200 *1,380|県内 ..."
   文字認識では「,」が「.」に、「|」が「1」や「I」になることがあるので、ゆるく読む */
const ROW = /^\D{0,3}?(\d{2,6})?\s*\|?\s*([^\d\s|*][^\d|*]*?)\s*\|?\s+(\d{1,4})\s*\|?\s+(\d{1,4}(?:[.,]\d)?)\s*\|?\s*[Il1|]?\s*[kK][\s.]*[gq9]\s*\|?\s*([\d.,]{1,9})\s*\|?\s*[*＊x×※]?\s*([\d.,]{1,10})/;
const SKIP = /合計|消費税|税抜|控除|手数料|水揚金|魚箱|保管料/;

function parseRow(line) {
  const m = norm(line).match(ROW);
  if (!m) return null;
  const name = m[2].replace(/[|_.,:;'"`]/g, '').replace(/\s+/g, '').trim();
  if (!name || SKIP.test(name) || name.length > 14) return null;
  const kg = kgNum(m[4]), price = int(m[5]), amount = int(m[6]), n = int(m[3]);
  if (kg == null || price == null) return null;
  return { no: m[1] || '', name, n: n || 0, kg, price, amount };
}

// 1つの数字を行から拾う（ラベルの後ろの最初の数字）
const after = (text, re) => { const m = norm(text).match(re); return m ? int(m[1]) : null; };

function parse(lines) {
  const text = lines.map(norm).join('\n');
  const rows = [];
  for (const l of lines) { const r = parseRow(l); if (r) rows.push(r); }
  // 金額の確認: kg×単価 と 金額が合わないものは印を付ける（OCRで金額か単価がずれた可能性）
  rows.forEach(r => {
    const calc = Math.round(r.kg * r.price);
    r.ok = r.amount != null && Math.abs(calc - r.amount) <= 1;
    // 重さの小数点が落ちた（0.4 → 4）
    if (!r.ok && r.amount != null && Number.isInteger(r.kg) && Math.abs(Math.round(r.kg / 10 * r.price) - r.amount) <= 1) { r.kg = r.kg / 10; r.ok = true; r.fixed = 'kg'; }
    if (!r.ok && r.amount != null && r.kg > 0) {
      // 単価が読み違いで金額が正しいなら、金額÷kgがきりのいい単価になるはず
      const p = r.amount / r.kg;
      if (Math.abs(p - Math.round(p)) < 0.02 && Math.round(p) % 10 === 0) { r.price = Math.round(p); r.ok = true; r.fixed = 'price'; }
    }
  });
  const ex0 = after(text, /税抜合計[^\d]{0,40}([\d.,]+)/);
  // 金額と kg×単価 が合わない行: 全行の kg×単価 の合計が税抜合計と一致するなら、金額の読み違いとみなす
  if (ex0 && rows.some(r => !r.ok) && rows.reduce((s, r) => s + Math.round(r.kg * r.price), 0) === ex0)
    rows.forEach(r => { if (!r.ok) { r.amount = Math.round(r.kg * r.price); r.ok = true; r.fixed = 'amount'; } });
  // セリ日と支払予定日（「令和◯年◯月◯日」の1つ目と2つ目）。月の「1」が罫線に紛れて落ちることがあるので、2つの日付で確かめる
  const ds = [...text.matchAll(/(?:令和\s*0?(\d{1,2})|(20\d\d))\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})/g)].map(m => {
    const y = m[1] ? 2018 + +m[1] : +m[2], mo = +m[3], d = +m[4];
    return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? Date.UTC(y, mo - 1, d) : null;
  });
  let seri = ds[0] ?? null; const payD = ds[1] ?? null, DAYMS = 864e5;
  const fine = (a, b) => a != null && b != null && b >= a && b - a <= 10 * DAYMS;
  let dateOk = fine(seri, payD);
  if (!dateOk && payD != null) {
    // 支払予定日の年・月にセリ日の日を合わせて、前の月も試す
    const P = new Date(payD), dd = seri != null ? new Date(seri).getUTCDate() : null;
    for (const back of [0, 1]) {
      if (dd == null) break;
      const c = Date.UTC(P.getUTCFullYear(), P.getUTCMonth() - back, dd);
      if (fine(c, payD)) { seri = c; dateOk = true; break; }
    }
    if (!dateOk && seri == null) { seri = payD - 2 * DAYMS; }
  }
  const date = seri != null ? new Date(seri).toISOString().slice(0, 10) : '';
  const ded = after(text, /控除額合計[^\d]{0,30}([\d.,]+)/);
  const ex = ex0;
  const gross = after(text, /水揚金[^\d\s]?[^\d]{0,20}([\d.,]+)/);
  const pay = after(text, /差引支払額[^\d]{0,30}([\d.,]+)/);
  const sumRows = rows.reduce((s, r) => s + (r.amount ?? Math.round(r.kg * r.price)), 0);
  // 消費税（魚代にかかる軽減税率8%）。差引支払額から逆算 → 水揚金額−税抜合計 → 8% の順で決める
  let tax = null;
  const base = ex || sumRows;
  if (pay != null && ded != null && base && pay + ded > base && pay + ded - base < base * 0.11) tax = pay + ded - base;
  else if (gross && base && gross > base && gross - base < base * 0.11) tax = gross - base;
  else if (base) tax = Math.round(base * 0.08);
  return { rows, date, dateOk, ded, tax, ex, gross, pay, sumRows };
}

/* ── 読み込み（ブラウザ） ── */
const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('読み取りの部品を読み込めませんでした。電波のある場所で試してください')); document.head.appendChild(s); });
let worker = null, prog = null;
async function getWorker() {
  if (!root.Tesseract) await loadScript(CFG.tess);
  if (!worker) worker = await root.Tesseract.createWorker('jpn', 1, {
    langPath: CFG.lang, gzip: true,
    logger: m => { if (prog && m.status === 'recognizing text') prog(m.progress); }
  });
  return worker;
}
async function ocr(src, psm = '3') {
  const w = await getWorker();
  await w.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: psm });
  const r = await w.recognize(src);
  return r.data.text.split('\n');
}
// 読み取り結果の良さ（金額が合う行の数、合計との一致、日付・控除額）
const score = p => p.rows.filter(r => r.ok).length * 2 + (p.date ? 1 : 0) + (p.dateOk ? 2 : 0) + (p.ded != null ? 1 : 0)
  + (p.ex && p.sumRows === p.ex ? 6 : 0) - p.rows.filter(r => !r.ok).length;
const good = p => p.rows.length > 0 && p.rows.every(r => r.ok) && p.dateOk && p.ded != null && (!p.ex || p.sumRows === p.ex);

// 画像を何通りかの前処理と読み方で読み、いちばん良い結果を使う（よく読めたらそこで終わり）
async function ocrBest(canvases, onProgress) {
  const plans = [[canvases.plain, '3'], [canvases.nolines, '3'], [canvases.nolines, '6'], [canvases.plain, '6']];
  let best = null;
  for (let i = 0; i < plans.length; i++) {
    prog = p => onProgress && onProgress((i + p) / plans.length, i);
    const lines = await ocr(plans[i][0], plans[i][1]), p = parse(lines);
    p.lines = lines; p.pass = i;
    if (!best || score(p) > score(best)) best = p;
    if (good(best)) break;
  }
  prog = null;
  return best;
}
// PDFの文字を行ごとにまとめる（同じ高さの文字を左から並べる）
function pdfLines(items) {
  const rows = [];
  items.filter(i => i.str && i.str.trim()).forEach(i => {
    const x = i.transform[4], y = i.transform[5], h = Math.abs(i.transform[3]) || i.height || 8;
    let r = rows.find(r => Math.abs(r.y - y) < h * 0.45);
    if (!r) rows.push(r = { y, h, items: [] });
    r.items.push({ x, s: i.str });
  });
  return rows.sort((a, b) => b.y - a.y).map(r => r.items.sort((a, b) => a.x - b.x).map(i => i.s).join(' '));
}

async function readPdf(file, onProgress) {
  const pdfjs = await import(CFG.pdfjs);
  pdfjs.GlobalWorkerOptions.workerSrc = CFG.pdfw;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  let lines = [], scanned = null;
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const ls = pdfLines(tc.items);
    if (ls.join('').replace(/\s/g, '').length >= 20) { lines = lines.concat(ls); continue; }
    // 文字のないPDF（スキャン）は1ページ目を画像にして読む
    if (scanned) continue;
    const vp0 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: 1200 / vp0.width }), c = document.createElement('canvas');
    c.width = vp.width; c.height = vp.height;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: x, viewport: vp }).promise;
    scanned = await ocrBest({ plain: c, nolines: noLines(c) }, onProgress);
  }
  if (!lines.length && scanned) return Object.assign(scanned, { source: 'pdf-image' });
  const r = parse(lines); r.lines = lines; r.source = 'pdf';
  return r;
}

// 画像の横幅を 1200px にそろえる（この大きさで文字の認識がいちばん安定した）
async function toCanvas(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('画像を開けませんでした')); i.src = url; });
    const s = 1200 / img.naturalWidth, c = document.createElement('canvas');
    c.width = 1200; c.height = Math.round(img.naturalHeight * s);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
// 表の罫線（長い横線・縦線）を消した画像を作る。罫線が「|」や「1」と読まれるのを防ぐ
function noLines(src) {
  const W = src.width, Hh = src.height, c = document.createElement('canvas'); c.width = W; c.height = Hh;
  const x = c.getContext('2d'); x.drawImage(src, 0, 0);
  const im = x.getImageData(0, 0, W, Hh), d = im.data, dark = new Uint8Array(W * Hh), kill = new Uint8Array(W * Hh);
  for (let i = 0; i < W * Hh; i++) { const g = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10; dark[i] = g < 140 ? 1 : 0; }
  const HL = Math.round(W * 0.05), VL = Math.round(W * 0.0375);
  for (let y = 0; y < Hh; y++) for (let x0 = 0; x0 < W;) {
    if (!dark[y * W + x0]) { x0++; continue; }
    let x1 = x0; while (x1 < W && dark[y * W + x1]) x1++;
    if (x1 - x0 >= HL) for (let k = x0; k < x1; k++) kill[y * W + k] = 1;
    x0 = x1;
  }
  for (let xx = 0; xx < W; xx++) for (let y0 = 0; y0 < Hh;) {
    if (!dark[y0 * W + xx]) { y0++; continue; }
    let y1 = y0; while (y1 < Hh && dark[y1 * W + xx]) y1++;
    if (y1 - y0 >= VL) for (let k = y0; k < y1; k++) kill[k * W + xx] = 1;
    y0 = y1;
  }
  for (let y = 0; y < Hh; y++) for (let xx = 0; xx < W; xx++) {
    const i = y * W + xx;
    if (kill[i] || (xx > 0 && kill[i - 1]) || (xx < W - 1 && kill[i + 1]) || (y > 0 && kill[i - W]) || (y < Hh - 1 && kill[i + W])) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255; }
  }
  x.putImageData(im, 0, 0);
  return c;
}

async function read(file, onProgress) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if (isPdf) return readPdf(file, onProgress);
  const c = await toCanvas(file);
  const r = await ocrBest({ plain: c, nolines: noLines(c) }, onProgress);
  r.source = 'image';
  return r;
}

root.Slip = { parse, parseRow, read, pdfLines, config: CFG };
if (typeof module !== 'undefined') module.exports = root.Slip;
})(typeof window !== 'undefined' ? window : globalThis);
