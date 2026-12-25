// スモークテスト。ビルド済みの成果物を実ブラウザで開き、主要機能が動くかを確認する。
// 実行: npm test （Chromium の場所は環境変数 CHROMIUM_PATH で指定可能）
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VITE = join(ROOT, 'node_modules/vite/bin/vite.js');
const BASE_QUERY = 'quality=low&env=studio';
const CARS = ['JaguarXJ8', 'JaguarXJR', 'JaguarSuperV8', 'JaguarXJSovereign', 'JaguarXJSports', 'DaimlerV8']; // 初期選択の DaimlerV8 は最後に選び直す
const OPTIONS = ['.model-card', '.color-option', '.finish-option', '.wheel-option', '.glass-option', '.interior-option', '.env-option'];
const VIEWS = ['front', 'side', 'rear', 'top'];
const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 390, height: 844 };
const LOAD_TIMEOUT = 90000;
const STEP_TIMEOUT = 60000; // ソフトウェア描画では 1 フレームに数百 ms かかる

const results = [];

/** 1 項目を実行して結果を表示する。失敗しても残りの項目は続ける */
async function check(name, fn) {
    const start = Date.now();
    let error = null;
    try { await fn(); } catch (e) { error = e; }
    results.push({ name, ok: !error });
    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    console.log(error ? `FAIL ${name} (${seconds}s)\n     ${String(error.message).split('\n').filter((line) => !/^\s+at /.test(line)).slice(0, 6).join('\n     ')}` : `PASS ${name} (${seconds}s)`);
}

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

// ---------------------------------------------------------------- サーバー

async function build() {
    const child = spawn(process.execPath, [VITE, 'build', '--logLevel', 'warn'], { cwd: ROOT, stdio: 'inherit' });
    const [code] = await once(child, 'exit');
    assert(code === 0, `vite build が失敗しました (終了コード ${code})`);
}

async function freePort() {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    server.close();
    await once(server, 'close');
    return port;
}

async function startPreview() {
    const port = await freePort();
    const child = spawn(process.execPath, [VITE, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
    const url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 100; i++) {
        if (child.exitCode !== null) break;
        try {
            if ((await fetch(url)).ok) return { child, url };
        } catch { /* 起動待ち */ }
        await new Promise((r) => setTimeout(r, 100));
    }
    child.kill();
    throw new Error('vite preview が起動しませんでした');
}

// ---------------------------------------------------------------- ページ操作

/** 新しいコンテキストで開く。problems には外部フォント以外のエラーがすべて溜まる */
async function openPage(browser, url, options) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT);
    const problems = [];
    const isFont = (u) => /fonts\.g/.test(u);
    await page.route(/fonts\.g/, (route) => route.abort());
    page.on('pageerror', (e) => problems.push(`ページエラー: ${e.message}`));
    page.on('console', (m) => {
        if (m.type() === 'error' && !isFont(m.location().url)) problems.push(`コンソールエラー: ${m.text()}`);
    });
    page.on('response', (r) => {
        if (isFont(r.url())) return;
        if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`);
        // vite preview は存在しないファイルにも index.html を 200 で返すため、欠落として扱う
        else if (r.request().resourceType() !== 'document' && /text\/html/.test(r.headers()['content-type'] ?? '')) problems.push(`ファイルがありません: ${r.url()}`);
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    return { context, page, problems };
}

const waitForCar = (page) => page.waitForFunction(
    () => window.configurator?.carModel && document.getElementById('loading').classList.contains('hidden'),
    null, { timeout: LOAD_TIMEOUT });

function assertNoProblems(problems) {
    assert(problems.length === 0, [...new Set(problems)].join('\n'));
}

/** 視点を切り替え、移動が終わった時点の carBox 8 頂点の画面座標を返す */
async function projectCar(page, view) {
    await page.evaluate((name) => {
        const c = window.configurator;
        if (!c.carBox) throw new Error('configurator.carBox がありません');
        if (!c.tween) throw new Error('configurator.tween がありません');
        c.setCameraView(name);
    }, view);
    // 自動回転などで動く前に、終了を検知したその場で投影する
    const handle = await page.waitForFunction(() => {
        const { tween, carBox, camera } = window.configurator;
        if (tween.active) return null;
        camera.updateMatrixWorld();
        const corners = [];
        for (const x of ['min', 'max']) for (const y of ['min', 'max']) for (const z of ['min', 'max']) {
            const p = carBox.min.clone().set(carBox[x].x, carBox[y].y, carBox[z].z).project(camera);
            corners.push([p.x, p.y, p.z]);
        }
        return corners;
    });
    return handle.jsonValue();
}

// ---------------------------------------------------------------- テスト本体

async function testMain(browser, base) {
    const { context, page, problems } = await openPage(browser, `${base}?${BASE_QUERY}`, { viewport: DESKTOP });
    await check('読み込み: エラーなしで車が表示される', async () => {
        await waitForCar(page);
        assertNoProblems(problems);
    });

    await check('初期状態: 各項目で 1 つだけ選択されている', async () => {
        const counts = await page.evaluate((selectors) => selectors.map((s) => [s, document.querySelectorAll(`${s}.active`).length]), OPTIONS);
        const bad = counts.filter(([, n]) => n !== 1);
        assert(!bad.length, bad.map(([s, n]) => `${s}.active が ${n} 個`).join(', '));
    });

    await check('カラー: クリックで塗装色が変わる', async () => {
        const before = await page.evaluate(() => window.configurator.paintMaterial.color.getHexString());
        const hex = await page.evaluate(() => {
            const option = document.querySelector('.color-option:not(.active)');
            option.click();
            return option.dataset.color;
        });
        await page.waitForFunction((old) => window.configurator.paintMaterial.color.getHexString() !== old, before);
        const selected = await page.evaluate(() => window.configurator.currentConfig.bodyColor);
        assert(selected === hex, `currentConfig.bodyColor が ${selected}（期待値 ${hex}）`);
    });

    for (const car of CARS) {
        await check(`車種: ${car} を選択できる`, async () => {
            const previous = await page.evaluateHandle(() => window.configurator.carModel);
            await page.evaluate((id) => document.querySelector(`.model-card[data-car="${id}"]`).click(), car);
            await page.waitForFunction(({ id, old }) => {
                const c = window.configurator;
                return c.currentConfig.carModel === id && c.carModel && c.carModel !== old;
            }, { id: car, old: previous }, { timeout: LOAD_TIMEOUT });
            const size = await page.evaluate(() => {
                const box = window.configurator.carBox;
                if (!box) throw new Error('configurator.carBox がありません');
                return ['x', 'y', 'z'].map((k) => box.max[k] - box.min[k]);
            });
            assert(size.every((v) => Number.isFinite(v) && v > 0), `寸法が不正: ${size}`);
            assert(size[2] >= 2.3 && size[2] <= 2.8, `全長 z が範囲外: ${size[2].toFixed(3)}（期待値 2.3〜2.8）`);
        });
    }

    await check('ムービー: 再生と停止ができる', async () => {
        const state = () => page.evaluate(() => ({ playing: window.configurator.moviePlaying, controls: window.configurator.controls.enabled }));
        await page.locator('#playMovieTop').click();
        await page.waitForFunction(() => window.configurator.moviePlaying === true);
        assert((await state()).controls === false, '再生中に controls.enabled が false になっていません');
        await page.locator('#playMovieTop').click();
        await page.waitForFunction(() => window.configurator.moviePlaying === false && window.configurator.controls.enabled === true);
    });

    await check('操作後: ここまでにエラーが出ていない', async () => assertNoProblems(problems));
    await context.close();
}

async function testSharedAndViews(browser, base) {
    const query = 'car=JaguarXJR&color=14284a&finish=pearl&wheels=gold&glass=dark&env=studio&quality=low';
    const { context, page, problems } = await openPage(browser, `${base}?${query}`, { viewport: DESKTOP });
    await check('共有リンク: URL の構成が復元される', async () => {
        await waitForCar(page);
        const actual = await page.evaluate(() => {
            const active = (selector, key) => [...document.querySelectorAll(`${selector}.active`)].map((el) => el.dataset[key]).join('|');
            return {
                config: { ...window.configurator.currentConfig },
                active: {
                    carModel: active('.model-card', 'car'), bodyColor: active('.color-option', 'color'),
                    finish: active('.finish-option', 'id'), wheels: active('.wheel-option', 'id'), glass: active('.glass-option', 'id'),
                    interior: active('.interior-option', 'id'), environment: active('.env-option', 'id')
                }
            };
        });
        // interior は URL で指定していないので既定値のまま
        const expected = { carModel: 'JaguarXJR', bodyColor: '#14284a', finish: 'pearl', wheels: 'gold', glass: 'dark', interior: 'black', environment: 'studio' };
        const bad = [];
        for (const [key, value] of Object.entries(expected)) {
            if (actual.config[key] !== value) bad.push(`currentConfig.${key} が ${actual.config[key]}（期待値 ${value}）`);
            if (actual.active[key] !== value) bad.push(`選択中の ${key} が「${actual.active[key]}」（期待値 ${value}）`);
        }
        assert(!bad.length, bad.join(', '));
    });

    for (const size of [DESKTOP, MOBILE]) {
        await page.setViewportSize(size);
        for (const view of VIEWS) {
            await check(`視点: ${view} で車全体が収まる (${size.width}x${size.height})`, async () => {
                await page.waitForFunction(({ width, height }) => {
                    const canvas = window.configurator.renderer.domElement;
                    return innerWidth === width && innerHeight === height &&
                        Math.abs(window.configurator.camera.aspect - canvas.clientWidth / canvas.clientHeight) < 0.01;
                }, size);
                const corners = await projectCar(page, view);
                // z も見る: カメラの背後の点は x, y だけでは画面内に見えることがある
                const outside = corners.filter((p) => !p.every((v) => Math.abs(v) <= 1));
                assert(!outside.length, `画面外の頂点 ${outside.length}/8: ${outside.map((p) => `(${p.map((v) => v.toFixed(2)).join(', ')})`).join(' ')}`);
            });
        }
    }
    await check('共有リンクと視点: エラーが出ていない', async () => assertNoProblems(problems));
    await context.close();
}

async function testTouch(browser, base) {
    const { context, page, problems } = await openPage(browser, `${base}?${BASE_QUERY}`, { viewport: MOBILE, hasTouch: true, isMobile: true });
    await check('タッチ: タブのタップでパネルが開閉する', async () => {
        await waitForCar(page);
        const tab = page.locator('.tab-btn[data-tab="exterior"]');
        const isOpen = (want) => page.waitForFunction((w) => document.querySelector('.configurator-container').classList.contains('open') === w, want);
        await isOpen(false);
        await tab.tap();
        await isOpen(true);
        await tab.tap();
        await isOpen(false);
    });
    await check('タッチ: エラーが出ていない', async () => assertNoProblems(problems));
    await context.close();
}

// ---------------------------------------------------------------- 実行

const started = Date.now();
let preview;
let browser;
try {
    await build();
    preview = await startPreview();
    const local = '/opt/pw-browsers/chromium';
    browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || (existsSync(local) ? local : undefined),
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
    });
    // 同時に開くのは最大 2 ページ（ソフトウェア描画は CPU を占有するため）
    const outcomes = await Promise.allSettled([
        testMain(browser, preview.url),
        testSharedAndViews(browser, preview.url).then(() => testTouch(browser, preview.url))
    ]);
    // check の外（ページを開く処理など）での失敗も見逃さない
    for (const o of outcomes) if (o.status === 'rejected') await check('テストの実行', () => { throw o.reason; });
} catch (error) {
    await check('ビルドと起動', () => { throw error; });
} finally {
    await browser?.close();
    preview?.child.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 件成功（${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
process.exitCode = failed.length ? 1 : 0;
