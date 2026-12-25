# Jaguar Car Configurator

Three.js を使用した 3D ジャガー（X308 世代 XJ）カーコンフィギュレーターです。

## 機能

- 6 車種の 3D モデル（Daimler V8 / XJ8 / XJR / Super V8 / XJ Sovereign / XJ Sport）とスペック表示
- ボディカラー 10 色 + カスタムカラー
- 塗装仕上げ（ソリッド / メタリック / パール / マット）
  - クリアコート、メタリックフレーク、パールの干渉色を物理ベースマテリアルで表現
- ホイール仕上げ（シルバー / ポリッシュ / ガンメタル / グロスブラック / ゴールド）
- ガラスのスモーク（クリア / ライト / ダーク）
- 内装レザー 5 色（チャコール / タン / アイボリー / クランベリー / ネイビー）
- ヘッドライト・テールランプの点灯
- 背景環境の切り替え（スタジオ / SF ガレージ / パーキング）
- 背景ごとに作る映り込み、タイヤまわりの接地影、スタジオの床の反射
- カメラが壁の外に出たら手前の壁や柱だけを消して車を見せるカットアウェイ
- 高画質モード（GTAO アンビエントオクルージョン・ブルーム・SMAA）
- 構成を URL で共有（`?car=...&color=...&finish=...`）とスクリーンショット保存
- 画面の縦横比に合わせて車全体を収めるカメラビュー切り替え、操作がないときの自動回転
- プレゼンテーション用ムービーの再生と動画ファイル保存、カメラエディター（プリセットはブラウザに保存）
- UI を隠して車だけを見る表示
- 動きがないときは描画を止め、重い端末では解像度を自動で下げる
- タッチ端末対応（パネルはタップで開閉）

## セットアップ

```bash
npm install
npm run dev
```

ブラウザで http://localhost:3000 を開きます。

## ビルド

```bash
npm run build
```

`dist/` に出力されます。`Assets/` の 3D モデルは自動で `dist/Assets/` にコピーされます。

## テスト

```bash
npm test
```

ビルドしたアプリを Chromium で開き、車種、カラー、共有リンク、カメラビュー、ムービー、タッチ操作を確認します。別の Chromium を使うときは `CHROMIUM_PATH` を指定します。

## 3D モデルの軽量化

`Assets/` の GLB は meshopt と WebP で圧縮済みです。モデルを追加するときは次のコマンドで同じ形式に変換します。

```bash
npm run optimize-assets -- 入力フォルダ 出力フォルダ
```

## URL パラメータ

| パラメータ | 値 | 説明 |
|---|---|---|
| `car` | `DaimlerV8` など | 車種 |
| `color` | `0b3a2a` など | ボディカラー（16進、`#` なし） |
| `finish` | `solid` `metallic` `pearl` `matte` | 塗装仕上げ |
| `wheels` | `silver` `polished` `gunmetal` `black` `gold` | ホイール仕上げ |
| `glass` | `clear` `light` `dark` | ガラスのスモーク |
| `interior` | `black` `tan` `ivory` `cranberry` `navy` | 内装レザーの色 |
| `env` | `studio` `scifi` `parking` | 背景環境 |
| `quality` | `high` `low` | 画質モードの強制 |
| `debug` | – | コンソールにデバッグログを出力 |

## キーボードショートカット

| キー | 動作 |
|---|---|
| `1` / `2` / `3` / `4` | フロント / サイド / リア / トップビュー |
| `L` | ライトの点灯・消灯 |
| `H` | UI を隠す（任意のキーかタップで戻る） |
| `Shift + E` | カメラエディターを開く |
| `Shift + G` | ガレージ設定を開く |
| `Esc` | モーダルを閉じる |

## 構成

```
index.html        画面構成
main.js           アプリ本体（シーン、車と環境の読み込み、UI）
src/config.js     車種・カラー・仕上げ・環境などの設定データ
src/materials.js  マテリアル分類と PBR 設定（塗装、ホイール、ガラスなど）
src/stage.js      映り込み、接地影、床の反射、ヘッドライト、カットアウェイ
src/cinematics.js カメラ移動とムービーの演出
src/recorder.js   ムービーの録画
src/camera-editor.js  カメラエディター
src/postprocessing.js  高画質モードのポストプロセス
src/share.js      URL 共有・スクリーンショット
scripts/          3D モデルの軽量化
tests/            スモークテスト
Assets/           3D モデル（GLB）
```

## 技術スタック

- Three.js（GLTFLoader / OrbitControls / PMREMGenerator / Reflector / RectAreaLight / GTAOPass）
- Vite
