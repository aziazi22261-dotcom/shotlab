// Shot Lab のスモークテスト（ヘッドレス Chromium、偽のカメラとマイクを使用）
//   npm i -D playwright && npx playwright install chromium   # 初回のみ
//   python3 -m http.server 8765 &                              # リポジトリ直下で
//   node tests/smoke.mjs
// 確認すること：
//   1. 真横の計測：50 m/s・15° で動く合成ボールを実際にタップし、初速と角度がその値になる
//   2. 弾道計算：PGAツアー平均（TrackMan）のキャリーと ±3% 以内
//   3. 撮影タブ：撮影ガイド → カメラ開始 → マイク稼働 → 自動記録オン → 記録 → 自動測定の結果表示 → 計測画面
import { chromium } from 'playwright';

const URL = process.env.SHOTLAB_URL || 'http://localhost:8765/index.html';
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['camera', 'microphone'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${detail}`); if (!ok) failed++; };

await page.goto(URL);
await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
await page.reload();

// --- 0. 撮影ガイド（真横 / 後方で案内が切り替わる） ---
check('撮影ガイド 真横の置き方', (await page.locator('#setupHint').textContent()).includes('真横1.5〜2m'));
await page.selectOption('#view-live .view-select', 'rear');
check('撮影ガイド 後方の置き方', await page.evaluate(() =>
  document.getElementById('cameraGuide').dataset.view === 'rear' &&
  document.getElementById('setupHint').textContent.includes('真後ろ1〜2m')));
await page.selectOption('#view-live .view-select', 'side');
const rearDefault = await page.evaluate(() => {
  localStorage.removeItem('rearTarget');
  const shot = newShot({ club: '7I', source: 'live', peakDB: null, w: 640, h: 360, fps: 60, impactIndex: 10, thumb: null, view: 'rear' });
  return shot.marks.rtarget;
});
check('後方 目標は画面中央を自動設定', rearDefault.auto && rearDefault.x === 320 && Math.abs(rearDefault.y - 126) < 1, JSON.stringify(rearDefault));
const confidence = await page.evaluate(() => ({
  low: measurementConfidence({ view: 'side', fps: 60, marks: {}, autoPxPerM: 200, result: { view: 'side' } }, { warn: ['fps'], scaleSource: 'ball' }),
  high: measurementConfidence({ view: 'side', fps: 240, marks: { scale1: {}, scale2: {} }, result: { view: 'side' } }, { warn: [], scaleSource: 'stick' }),
}));
check('目安の確からしさ表示', confidence.low.includes('低め') && confidence.high.includes('高め'), JSON.stringify(confidence));

// --- 2. 弾道計算 ---
const flight = await page.evaluate(() => {
  const mph = 0.44704, yd = 0.9144;
  const tour = [['Dr', 167, 10.9, 2686, 275], ['3W', 158, 9.2, 3655, 243], ['5I', 132, 12.1, 5361, 194], ['7I', 120, 16.3, 7097, 172], ['PW', 102, 24.2, 9304, 136]];
  return tour.map(([n, b, a, s, c]) => [n, c, simulateFlight(b * mph, a, s).carry / yd]);
});
for (const [n, want, got] of flight) check(`弾道 ${n}`, Math.abs(got - want) / want < 0.03, `${got.toFixed(1)} yd（ツアー平均 ${want} yd）`);

// --- 1. 真横の計測（合成映像、240fps、基準 200px = 100cm） ---
await page.evaluate(async () => {
  const W = 640, H = 360, pxPerM = 200, v = 50, ang = 15 * Math.PI / 180, fps = 240;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const blobs = [], times = [];
  for (let i = 0; i < 30; i++) {
    g.fillStyle = '#365c45'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#ffd400'; g.fillRect(100, 330, 200, 4);
    const t = Math.max(0, (i - 10) / fps);
    g.fillStyle = '#fff'; g.beginPath();
    g.arc(120 + v * Math.cos(ang) * t * pxPerM, 300 - v * Math.sin(ang) * t * pxPerM, 5, 0, 7); g.fill();
    blobs.push(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))); times.push(i / fps);
  }
  localStorage.setItem('view', JSON.stringify('side'));
  const shot = newShot({ club: 'Dr', source: 'video', peakDB: null, w: W, h: H, fps, impactIndex: 10, thumb: blobs[10] });
  shot.view = 'side';
  await DB.saveShot(shot, { blobs, times });
  await Ana.open(shot);
});
const box = await page.locator('#frameCanvas').boundingBox();
const tap = async (cx, cy) => {
  const x = box.x + cx / 640 * box.width, y = box.y + cy / 360 * box.height;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + 0.1); await page.mouse.up();
};
const ballAt = k => ({ x: 120 + 50 * Math.cos(Math.PI / 12) * (k / 240) * 200, y: 300 - 50 * Math.sin(Math.PI / 12) * (k / 240) * 200 });
await page.click('[data-mark="scale1"]');
await tap(100, 332); await tap(300, 332);
await page.evaluate(() => Ana.go(11)); await page.waitForTimeout(100);
await tap(ballAt(1).x, ballAt(1).y);
await page.evaluate(() => Ana.go(16)); await page.waitForTimeout(100);
await tap(ballAt(6).x, ballAt(6).y);
await page.waitForTimeout(200);
const r = await page.evaluate(() => Ana.shot.result);
check('真横 初速', r && Math.abs(r.ballSpeed - 50) < 0.5, r ? `${r.ballSpeed.toFixed(2)} m/s` : '結果なし');
check('真横 打ち出し角', r && Math.abs(r.launch - 15) < 0.5, r ? `${r.launch.toFixed(2)}°` : '');

// --- 1b. ボールの自動検出（合成映像、基準なし。ボールの直径から基準も自動で入れる） ---
// ボールの半径は 200px/m での実物大（42.7mm → 直径 8.5px）に合わせる
await page.evaluate(async () => {
  const W = 640, H = 360, pxPerM = 200, v = 50, ang = 15 * Math.PI / 180, fps = 240;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const blobs = [], times = [];
  for (let i = 0; i < 30; i++) {
    g.fillStyle = '#365c45'; g.fillRect(0, 0, W, H);
    const t = Math.max(0, (i - 10) / fps);
    g.fillStyle = '#fff'; g.beginPath();
    g.arc(120 + v * Math.cos(ang) * t * pxPerM, 300 - v * Math.sin(ang) * t * pxPerM, 4.3, 0, 7); g.fill();
    blobs.push(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))); times.push(i / fps);
  }
  localStorage.removeItem('scale');
  const shot = newShot({ club: 'Dr', source: 'video', peakDB: null, w: W, h: H, fps, impactIndex: 10, thumb: blobs[10] });
  shot.view = 'side'; shot.marks.scale1 = null; shot.marks.scale2 = null;
  await DB.saveShot(shot, { blobs, times });
  await Ana.open(shot);   // 開くと自動検出が走る
});
let autoOk = true;
try { await page.waitForFunction(() => !Ana._detecting && Ana.shot.result, null, { timeout: 20000 }); } catch (e) { autoOk = false; }
const ar = await page.evaluate(() => ({ result: Ana.shot.result, marks: Ana.shot.marks, autoPxPerM: Ana.shot.autoPxPerM }));
check('自動検出 ボール1・2を配置', autoOk && !!ar.marks.ballA && !!ar.marks.ballB, ar.marks.ballA ? `frame ${ar.marks.ballA.frame}→${ar.marks.ballB.frame}` : '未配置');
check('自動検出 初速', autoOk && ar.result && Math.abs(ar.result.ballSpeed - 50) < 3, ar.result ? `${ar.result.ballSpeed.toFixed(2)} m/s` : '結果なし');
check('自動検出 打ち出し角', autoOk && ar.result && Math.abs(ar.result.launch - 15) < 2, ar.result ? `${ar.result.launch.toFixed(2)}°` : '');
check('自動検出 基準はボールの直径', autoOk && ar.autoPxPerM > 170 && ar.autoPxPerM < 230, `${ar.autoPxPerM ? ar.autoPxPerM.toFixed(0) : '?'} px/m（正解 200）`);

// --- 1c. 解析画面を開かずに自動測定（ライブ撮影で打球直後に使う経路） ---
const bg = await page.evaluate(async () => {
  const shot = Ana.shot, frames = Ana.frames;
  shot.marks.ballA = null; shot.marks.ballB = null; shot.autoPxPerM = null; shot.result = null;
  const out = await autoMeasureShot(shot, frames);
  return { out, result: shot.result };
});
check('自動測定 画面を開かずに結果まで', bg.out.ok && bg.result && Math.abs(bg.result.ballSpeed - 50) < 3,
  bg.result ? `${bg.result.ballSpeed.toFixed(2)} m/s / ${(bg.result.carry / 0.9144).toFixed(0)} yd` : '結果なし');
const summary = await page.evaluate(async () => {
  Live.sessionStartedAt = Ana.shot.date - 1;
  await DB.saveShot({ id: uid(), date: Ana.shot.date + 1, club: Ana.shot.club, view: 'side',
    result: { view: 'side', ballSpeed: 48, launch: 15, headSpeed: 32, carry: 140 } });
  return Live.sessionSummary(Ana.shot);
});
check('今回平均を表示', summary.includes('今回平均（2球）'), summary);

// --- 3. 撮影タブ（偽カメラ・偽マイク。Chromium の偽マイクは定期的にビープ音を出すので自動記録される） ---
await page.click('nav.tabs button[data-view="live"]');
await page.click('#btnCamera');
await page.waitForTimeout(2000);
const live = await page.evaluate(() => ({
  state: Live.audioCtx?.state, frames: Live.audioFrames, armed: Live.armed,
  guide: !document.getElementById('cameraGuide').hidden,
}));
check('撮影 マイク稼働', live.state === 'running' && live.frames > 0, JSON.stringify(live));
check('撮影 自動記録オン', live.armed);
check('撮影 ガイド表示', live.guide);
let recorded = true;
try { await page.waitForSelector('#btnMeasureLast:not([hidden])', { timeout: 15000 }); } catch (e) { recorded = false; }
check('撮影 打球を記録', recorded);
let autoResultShown = false;
if (recorded) {
  try {
    await page.waitForFunction(() => {
      const box = document.getElementById('liveResult');
      const title = document.getElementById('liveResultTitle').textContent;
      return !box.hidden && title && !title.includes('自動測定中');
    }, null, { timeout: 20000 });
    autoResultShown = true;
  } catch (e) {}
}
check('撮影 打球後に自動測定の結果表示', autoResultShown,
  autoResultShown ? await page.locator('#liveResultTitle').textContent() : '表示なし');
if (recorded) {
  await page.click('#btnMeasureLast'); await page.waitForTimeout(800);
  check('撮影 → 計測画面', await page.evaluate(() => !document.getElementById('view-analysis').hidden && Ana.frames.blobs.length > 3));
}

check('横スクロールなし', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)));
check('JSエラーなし', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
