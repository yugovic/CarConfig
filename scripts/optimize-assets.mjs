// GLB の軽量化。テクスチャを WebP 化し、meshopt で量子化・圧縮する。
// 使い方: npm run optimize-assets -- <入力ディレクトリ> [出力ディレクトリ]
// 入力は上書きしない。出力先の省略時は「<入力>-optimized」を新規作成する。
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const CLI = '@gltf-transform/cli@4.5.1';
const DONE_EXTENSION = 'EXT_meshopt_compression';

function fail(message) {
    console.error(`エラー: ${message}`);
    process.exit(1);
}

/** GLB 先頭の JSON チャンクだけを読む */
function readGlbJson(file) {
    const fd = openSync(file, 'r');
    try {
        const head = Buffer.alloc(20);
        if (readSync(fd, head, 0, 20, 0) < 20 || head.toString('latin1', 0, 4) !== 'glTF' || head.toString('latin1', 16, 20) !== 'JSON') {
            throw new Error('GLB (glTF 2.0) ではありません');
        }
        const json = Buffer.alloc(head.readUInt32LE(12));
        if (readSync(fd, json, 0, json.length, 20) < json.length) throw new Error('JSON チャンクが途中で切れています');
        return JSON.parse(json.toString('utf8'));
    } finally {
        closeSync(fd);
    }
}

/** シェルを通さず引数配列で渡すので、空白を含むファイル名もそのまま扱える */
function gltfTransform(...args) {
    const windows = process.platform === 'win32';
    const result = spawnSync(windows ? 'npx.cmd' : 'npx', ['--yes', CLI, ...(windows ? args.map((a) => `"${a}"`) : args)], { encoding: 'utf8', shell: windows });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(`gltf-transform ${args[0]} が失敗 (終了コード ${result.status})\n${result.stdout}${result.stderr}`);
    }
}

const [inputArg, outputArg] = process.argv.slice(2);
if (!inputArg) fail('使い方: npm run optimize-assets -- <入力ディレクトリ> [出力ディレクトリ]');
const input = resolve(inputArg);
if (!existsSync(input) || !statSync(input).isDirectory()) fail(`入力ディレクトリがありません: ${input}`);
const output = outputArg ? resolve(outputArg) : `${input}-optimized`;
if (!outputArg && existsSync(output)) fail(`既定の出力先が既に存在します。出力先を指定してください: ${output}`);

const files = readdirSync(input).filter((f) => /\.glb$/i.test(f)).sort();
if (!files.length) fail(`.glb がありません: ${input}`);

mkdirSync(output, { recursive: true });
if (realpathSync(output) === realpathSync(input)) fail('出力先に入力と同じディレクトリは指定できません');

// 途中で失敗しても壊れたファイルを残さないよう、作業用ディレクトリで完成させてから移す
const work = mkdtempSync(join(output, '.work-'));
const rows = [];
let failures = 0;

try {
    for (const file of files) {
        const source = join(input, file);
        try {
            if (readGlbJson(source).extensionsUsed?.includes(DONE_EXTENSION)) {
                console.log(`スキップ: ${file}（${DONE_EXTENSION} で圧縮済み）`);
                continue;
            }
            const quality = /garage/i.test(basename(file)) ? 85 : 90;
            console.log(`処理中: ${file}（WebP 品質 ${quality}）`);
            const webp = join(work, 'webp.glb');
            const packed = join(work, 'packed.glb');
            gltfTransform('webp', source, webp, '--quality', String(quality));
            gltfTransform('meshopt', webp, packed, '--level', 'medium',
                '--quantize-position', '16', '--quantize-normal', '12', '--quantize-texcoord', '14');
            const before = statSync(source).size;
            const after = statSync(packed).size;
            renameSync(packed, join(output, file));
            rows.push({ ファイル: file, '前 (KB)': Math.round(before / 1024), '後 (KB)': Math.round(after / 1024), 削減率: `${((1 - after / before) * 100).toFixed(1)}%` });
        } catch (error) {
            failures++;
            console.error(`失敗: ${file}: ${error.message}`);
        }
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}

if (rows.length) {
    console.table(rows);
    console.log(`出力先: ${output}`);
}
if (failures) fail(`${failures} 件の処理に失敗しました`);
