// カメラエディター（2Dの俯瞰キャンバスでカメラパスを設定する）
import { STORAGE_KEYS, log } from './config.js';

// CameraEditor2D クラス
export class CameraEditor2D {
    constructor(canvas, carConfigurator) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
        this.carConfigurator = carConfigurator;
        
        // エディターの状態
        this.startPoint = null;
        this.endPoint = null;
        this.cameraStartHeight = 1.5;  // 始点高さ
        this.cameraEndHeight = 1.5;    // 終点高さ
        this.animationSpeed = 1.0;
        this.interpolationType = 'linear';
        this.cameraLookMode = 'lookAtCar';
        
        // 角度指定用
        this.cameraPan = 0;  // 水平回転角度
        this.cameraTilt = 0; // 垂直回転角度
        
        // プリセット管理
        this.presets = {
            1: {
                name: 'サイド',
                startPoint: { x: -1.7071651090342679, z: -1.3711805555555556 },
                endPoint: { x: -1.7320872274143302, z: 1.6510416666666667 },
                cameraStartHeight: 0.3,
                cameraEndHeight: 0.3,
                animationSpeed: 0.5,
                interpolationType: 'linear',
                cameraLookMode: 'angle',
                cameraPan: 92,
                cameraTilt: 0,
                fov: 30
            },
            2: {
                name: 'リア',
                startPoint: { x: -0.8348909657320879, z: 2.2954861111111104 },
                endPoint: { x: 0.8598130841121493, z: 2.228819444444444 },
                cameraStartHeight: 0.4,
                cameraEndHeight: 0.4,
                animationSpeed: 0.5,
                interpolationType: 'linear',
                cameraLookMode: 'angle',
                cameraPan: 1,
                cameraTilt: 0,
                fov: 30
            },
            3: {
                name: 'フロント',
                startPoint: { x: 0.9375, z: -2.5 },
                endPoint: { x: -0.6875, z: -2.5 },
                cameraStartHeight: 0.3,
                cameraEndHeight: 0.3,
                animationSpeed: 0.5,
                interpolationType: 'linear',
                cameraLookMode: 'angle',
                cameraPan: 180,
                cameraTilt: 0,
                fov: 30
            }
        };
        
        this.currentPresetSlot = null;
        this.loadStoredPresets();
        
        // キャンバスのスケール設定
        this.scale = 30; // キャンバスサイズに合わせて調整
        this.offsetX = canvas.width / 2;
        this.offsetY = canvas.height / 2;
        
        // イベントリスナー設定
        this.setupEventListeners();
        
        // 初期描画
        this.draw();
    }
    
    setupEventListeners() {
        this.canvas.addEventListener('click', (e) => {
            const rect = this.canvas.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const y = e.clientY - rect.top;
            
            // キャンバスの表示サイズとレンダリングサイズの比率を計算
            const scaleX = this.canvas.width / rect.width;
            const scaleY = this.canvas.height / rect.height;
            
            // 正しいキャンバス座標を計算
            const canvasX = x * scaleX;
            const canvasY = y * scaleY;
            
            // ピクセル座標を3D空間座標に変換
            const worldX = (canvasX - this.offsetX) / this.scale;
            const worldZ = (canvasY - this.offsetY) / this.scale;
            
            if (!this.startPoint) {
                this.startPoint = { x: worldX, z: worldZ };
                this.updateStatus('終点を選択してください');
            } else if (!this.endPoint) {
                this.endPoint = { x: worldX, z: worldZ };
                this.updateStatus('パスが設定されました');
            } else {
                // 既存のパスがある場合は新しく始める
                this.startPoint = { x: worldX, z: worldZ };
                this.endPoint = null;
                this.updateStatus('終点を選択してください');
            }
            
            this.draw();
        });
        
        // 補間タイプの変更
        const interpolationSelect = document.getElementById('interpolationType');
        if (interpolationSelect) {
            interpolationSelect.addEventListener('change', (e) => {
                this.interpolationType = e.target.value;
            });
        }
        
        // カメラの向きモードの変更
        const lookModeSelect = document.getElementById('cameraLookMode');
        if (lookModeSelect) {
            lookModeSelect.addEventListener('change', (e) => {
                this.cameraLookMode = e.target.value;
                // 角度コントロールの表示切り替え
                const angleControls = document.getElementById('angleControls');
                if (angleControls) {
                    angleControls.style.display = e.target.value === 'angle' ? 'block' : 'none';
                }
                this.draw(); // ビューを更新
            });
        }
        
        // 角度スライダーのイベントリスナー
        const panSlider = document.getElementById('cameraPan');
        const panValue = document.getElementById('panValue');
        const tiltSlider = document.getElementById('cameraTilt');
        const tiltValue = document.getElementById('tiltValue');
        
        if (panSlider && panValue) {
            panSlider.addEventListener('input', (e) => {
                this.cameraPan = parseFloat(e.target.value);
                panValue.textContent = this.cameraPan;
                this.draw(); // ビューを更新
            });
        }
        
        if (tiltSlider && tiltValue) {
            tiltSlider.addEventListener('input', (e) => {
                this.cameraTilt = parseFloat(e.target.value);
                tiltValue.textContent = this.cameraTilt;
                this.draw(); // ビューを更新
            });
        }
    }
    
    draw() {
        // キャンバスをクリア
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        
        // グリッドを描画
        this.drawGrid();
        
        // 車を描画（中心に固定）
        this.drawCar();
        
        // 現在のカメラ位置を描画
        this.drawCurrentCamera();
        
        // パスを描画
        if (this.startPoint) {
            this.drawPoint(this.startPoint, '#00ff00', '始点');
        }
        if (this.endPoint) {
            this.drawPoint(this.endPoint, '#ff0000', '終点');
        }
        if (this.startPoint && this.endPoint) {
            this.drawPath();
        }
    }
    
    drawGrid() {
        this.ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        this.ctx.lineWidth = 1;
        
        // 垂直線
        for (let x = 0; x < this.canvas.width; x += this.scale) {
            this.ctx.beginPath();
            this.ctx.moveTo(x, 0);
            this.ctx.lineTo(x, this.canvas.height);
            this.ctx.stroke();
        }
        
        // 水平線
        for (let y = 0; y < this.canvas.height; y += this.scale) {
            this.ctx.beginPath();
            this.ctx.moveTo(0, y);
            this.ctx.lineTo(this.canvas.width, y);
            this.ctx.stroke();
        }
        
        // 中心軸を強調
        this.ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
        this.ctx.beginPath();
        this.ctx.moveTo(this.offsetX, 0);
        this.ctx.lineTo(this.offsetX, this.canvas.height);
        this.ctx.moveTo(0, this.offsetY);
        this.ctx.lineTo(this.canvas.width, this.offsetY);
        this.ctx.stroke();
    }
    
    drawCar() {
        const carWidth = 1.8 * this.scale;
        const carLength = 4.5 * this.scale;
        
        // 車体
        this.ctx.fillStyle = 'rgba(100, 100, 100, 0.8)';
        this.ctx.fillRect(
            this.offsetX - carWidth / 2,
            this.offsetY - carLength / 2,
            carWidth,
            carLength
        );
        
        // 車の向き（前方）を示す三角形
        this.ctx.fillStyle = 'rgba(255, 40, 0, 0.8)';
        this.ctx.beginPath();
        this.ctx.moveTo(this.offsetX, this.offsetY - carLength / 2 - 10);
        this.ctx.lineTo(this.offsetX - 10, this.offsetY - carLength / 2);
        this.ctx.lineTo(this.offsetX + 10, this.offsetY - carLength / 2);
        this.ctx.closePath();
        this.ctx.fill();
        
        // 車のラベル
        this.ctx.fillStyle = '#ffffff';
        this.ctx.font = '12px sans-serif';
        this.ctx.textAlign = 'center';
        this.ctx.fillText('車', this.offsetX, this.offsetY + 4);
    }
    
    drawCurrentCamera() {
        if (!this.carConfigurator.camera) return;
        
        const camX = this.carConfigurator.camera.position.x;
        const camZ = this.carConfigurator.camera.position.z;
        
        const pixelX = this.offsetX + camX * this.scale;
        const pixelY = this.offsetY + camZ * this.scale;
        
        // カメラアイコン
        this.ctx.fillStyle = 'rgba(255, 255, 0, 0.8)';
        this.ctx.beginPath();
        this.ctx.arc(pixelX, pixelY, 6, 0, Math.PI * 2);
        this.ctx.fill();
        
        // カメラの向きを表示
        this.drawCameraDirection(pixelX, pixelY, camX, camZ);
    }
    
    drawPoint(point, color, label) {
        const pixelX = this.offsetX + point.x * this.scale;
        const pixelY = this.offsetY + point.z * this.scale;
        
        // ポイント
        this.ctx.fillStyle = color;
        this.ctx.beginPath();
        this.ctx.arc(pixelX, pixelY, 8, 0, Math.PI * 2);
        this.ctx.fill();
        
        // ラベル
        this.ctx.fillStyle = '#ffffff';
        this.ctx.font = '12px sans-serif';
        this.ctx.textAlign = 'center';
        this.ctx.fillText(label, pixelX, pixelY - 12);
    }
    
    drawPath() {
        const startPixelX = this.offsetX + this.startPoint.x * this.scale;
        const startPixelY = this.offsetY + this.startPoint.z * this.scale;
        const endPixelX = this.offsetX + this.endPoint.x * this.scale;
        const endPixelY = this.offsetY + this.endPoint.z * this.scale;
        
        // パスライン
        this.ctx.strokeStyle = 'rgba(255, 40, 0, 0.8)';
        this.ctx.lineWidth = 3;
        this.ctx.setLineDash([5, 5]);
        this.ctx.beginPath();
        this.ctx.moveTo(startPixelX, startPixelY);
        this.ctx.lineTo(endPixelX, endPixelY);
        this.ctx.stroke();
        this.ctx.setLineDash([]);
        
        // 中間点のサンプル表示
        const steps = 5;
        for (let i = 1; i < steps; i++) {
            const t = i / steps;
            const x = startPixelX + (endPixelX - startPixelX) * t;
            const y = startPixelY + (endPixelY - startPixelY) * t;
            
            this.ctx.fillStyle = 'rgba(255, 40, 0, 0.5)';
            this.ctx.beginPath();
            this.ctx.arc(x, y, 3, 0, Math.PI * 2);
            this.ctx.fill();
        }
    }
    
    drawCameraDirection(pixelX, pixelY, camX, camZ) {
        let angle;
        
        switch (this.cameraLookMode) {
            case 'lookAtCar':
                // 車の中心を向く
                angle = Math.atan2(-camZ, -camX);
                break;
            case 'lookForward':
                // 進行方向を向く
                if (this.startPoint && this.endPoint) {
                    const dx = this.endPoint.x - this.startPoint.x;
                    const dz = this.endPoint.z - this.startPoint.z;
                    angle = Math.atan2(dz, dx);
                } else {
                    angle = 0;
                }
                break;
            case 'parallel':
                // 平行移動（前方固定）
                angle = -Math.PI / 2; // 北向き（車の前方）
                break;
            case 'custom':
                // 終点方向を向く
                if (this.endPoint) {
                    const dx = this.endPoint.x - camX;
                    const dz = this.endPoint.z - camZ;
                    angle = Math.atan2(dz, dx);
                } else {
                    angle = 0;
                }
                break;
            case 'angle':
                // 角度指定
                angle = (this.cameraPan * Math.PI) / 180;
                break;
            default:
                angle = 0;
        }
        
        // 向きを矢印で表示
        this.ctx.strokeStyle = 'rgba(255, 255, 0, 0.8)';
        this.ctx.lineWidth = 2;
        this.ctx.beginPath();
        this.ctx.moveTo(pixelX, pixelY);
        this.ctx.lineTo(
            pixelX + Math.cos(angle) * 20,
            pixelY + Math.sin(angle) * 20
        );
        this.ctx.stroke();
        
        // 矢印の先端
        this.ctx.beginPath();
        this.ctx.moveTo(
            pixelX + Math.cos(angle) * 20,
            pixelY + Math.sin(angle) * 20
        );
        this.ctx.lineTo(
            pixelX + Math.cos(angle - 0.3) * 15,
            pixelY + Math.sin(angle - 0.3) * 15
        );
        this.ctx.moveTo(
            pixelX + Math.cos(angle) * 20,
            pixelY + Math.sin(angle) * 20
        );
        this.ctx.lineTo(
            pixelX + Math.cos(angle + 0.3) * 15,
            pixelY + Math.sin(angle + 0.3) * 15
        );
        this.ctx.stroke();
    }
    
    updateStatus(text) {
        const statusElement = document.getElementById('editorStatus');
        if (statusElement) {
            statusElement.textContent = text;
        }
    }
    
    clearPath() {
        this.startPoint = null;
        this.endPoint = null;
        this.updateStatus('始点を選択してください');
        this.draw();
    }
    
    previewPath() {
        if (!this.startPoint || !this.endPoint) {
            alert('始点と終点を設定してください');
            return;
        }
        
        // カメラアニメーションのプレビュー実行
        log('\n========== PREVIEW PATH START ==========');
        log('Start height:', this.cameraStartHeight, 'End height:', this.cameraEndHeight);
        log('Start position:', this.startPoint);
        log('End position:', this.endPoint);
        log('Look mode:', this.cameraLookMode);
        log('========================================\n');
        
        const pathConfig = {
            start: { ...this.startPoint, y: this.cameraStartHeight },
            end: { ...this.endPoint, y: this.cameraEndHeight },
            duration: 3000 / this.animationSpeed,
            interpolation: this.interpolationType,
            lookMode: this.cameraLookMode
        };
        
        // 角度モードの場合は角度情報を追加
        if (this.cameraLookMode === 'angle') {
            pathConfig.angles = {
                pan: this.cameraPan,
                tilt: this.cameraTilt
            };
        }
        
        this.carConfigurator.previewCameraPath(pathConfig);
    }
    
    applyPath() {
        if (!this.startPoint || !this.endPoint) {
            alert('始点と終点を設定してください');
            return;
        }
        
        // 設定をJSONとして出力（将来の保存機能用）
        const pathConfig = {
            start: { ...this.startPoint, y: this.cameraStartHeight },
            end: { ...this.endPoint, y: this.cameraEndHeight },
            speed: this.animationSpeed,
            interpolation: this.interpolationType,
            lookMode: this.cameraLookMode
        };
        
        if (this.cameraLookMode === 'angle') {
            pathConfig.angles = {
                pan: this.cameraPan,
                tilt: this.cameraTilt
            };
        }
        
        log('Camera path configuration:', JSON.stringify(pathConfig, null, 2));
        alert('カメラパスが適用されました（コンソールに設定が出力されています）');
    }
    
    loadPreset(slotNumber) {
        const preset = this.presets[slotNumber];
        if (!preset) {
            alert(`プリセット${slotNumber}は保存されていません`);
            return;
        }
        
        // プリセット値を適用
        this.startPoint = { ...preset.startPoint };
        this.endPoint = { ...preset.endPoint };
        this.cameraStartHeight = preset.cameraStartHeight;
        this.cameraEndHeight = preset.cameraEndHeight;
        this.animationSpeed = preset.animationSpeed;
        this.interpolationType = preset.interpolationType;
        this.cameraLookMode = preset.cameraLookMode;
        this.cameraPan = preset.cameraPan;
        this.cameraTilt = preset.cameraTilt;
        
        // FOVも適用
        if (preset.fov !== undefined) {
            this.carConfigurator.cameraSettings.fov = preset.fov;
            this.carConfigurator.camera.fov = preset.fov;
            this.carConfigurator.camera.updateProjectionMatrix();
            
            // UIのFOVスライダーも更新
            const cameraFOVEditorSlider = document.getElementById('cameraFOVEditor');
            const cameraFOVEditorValue = document.getElementById('cameraFOVEditorValue');
            if (cameraFOVEditorSlider) cameraFOVEditorSlider.value = preset.fov;
            if (cameraFOVEditorValue) cameraFOVEditorValue.textContent = preset.fov + '°';
            
            // ガレージ設定モーダルのFOVスライダーも更新
            const cameraFOVSlider = document.getElementById('cameraFOV');
            const cameraFOVValue = document.getElementById('cameraFOVValue');
            if (cameraFOVSlider) cameraFOVSlider.value = preset.fov;
            if (cameraFOVValue) cameraFOVValue.textContent = preset.fov + '°';
        }
        
        // UIを更新
        this.updateUIValues();
        
        // 角度コントロールの表示
        const angleControls = document.getElementById('angleControls');
        if (angleControls) {
            angleControls.style.display = this.cameraLookMode === 'angle' ? 'block' : 'none';
        }
        
        this.updateStatus(`プリセット${slotNumber}を読み込みました`);
        this.draw();
        
        // プリセットボタンのスタイルを更新
        this.updatePresetButtonStyles(slotNumber);
    }
    
    savePreset() {
        if (!this.startPoint || !this.endPoint) {
            alert('始点と終点を設定してください');
            return;
        }
        
        if (!this.currentPresetSlot) {
            alert('保存先のプリセット番号を選択してください');
            return;
        }
        
        // 現在の設定を保存（FOVも含む）
        this.presets[this.currentPresetSlot] = {
            startPoint: { ...this.startPoint },
            endPoint: { ...this.endPoint },
            cameraStartHeight: this.cameraStartHeight,
            cameraEndHeight: this.cameraEndHeight,
            animationSpeed: this.animationSpeed,
            interpolationType: this.interpolationType,
            cameraLookMode: this.cameraLookMode,
            cameraPan: this.cameraPan,
            cameraTilt: this.cameraTilt,
            fov: this.carConfigurator.cameraSettings.fov
        };
        
        this.storePresets();
        alert(`プリセット${this.currentPresetSlot}に保存しました`);
        this.updateStatus(`プリセット${this.currentPresetSlot}に保存しました`);
    }
    
    /** localStorage に保存済みのプリセットがあれば上書き読み込みする */
    loadStoredPresets() {
        try {
            const raw = localStorage.getItem(STORAGE_KEYS.presets);
            if (!raw) return;
            const stored = JSON.parse(raw);
            for (const slot of [1, 2, 3]) {
                if (stored[slot] && stored[slot].startPoint && stored[slot].endPoint) {
                    this.presets[slot] = { ...this.presets[slot], ...stored[slot] };
                }
            }
        } catch (e) {
            console.warn('Failed to load camera presets', e);
        }
    }
    
    storePresets() {
        try {
            localStorage.setItem(STORAGE_KEYS.presets, JSON.stringify(this.presets));
        } catch (e) {
            console.warn('Failed to store camera presets', e);
        }
    }
    
    updatePresetButtonStyles(activeSlot = null) {
        // すべてのプリセットボタンのスタイルをリセット
        for (let i = 1; i <= 3; i++) {
            const btn = document.getElementById(`preset${i}`);
            if (btn) {
                btn.classList.remove('active');
                if (this.presets[i]) {
                    btn.classList.add('saved');
                } else {
                    btn.classList.remove('saved');
                }
            }
        }
        
        // アクティブなスロットをハイライト
        if (activeSlot) {
            const activeBtn = document.getElementById(`preset${activeSlot}`);
            if (activeBtn) {
                activeBtn.classList.add('active');
            }
            this.currentPresetSlot = activeSlot;
        }
    }
    
    testLowHeight() {
        // 低高度テスト設定
        this.startPoint = { x: -2, z: 0 };
        this.endPoint = { x: 2, z: 0 };
        this.cameraStartHeight = 0.1;  // 最低高度
        this.cameraEndHeight = 0.3;    // 低い高度
        this.animationSpeed = 0.5;     // ゆっくり
        this.interpolationType = 'linear';
        this.cameraLookMode = 'lookAtCar';
        
        // UIを更新
        this.updateUIValues();
        
        log('\n=== LOW HEIGHT TEST ===');
        log('Heights: 0.1m -> 0.3m');
        log('====================\n');
        
        this.updateStatus('低高度テスト設定を適用しました');
        this.draw();
        
        // 自動的にプレビューを開始
        setTimeout(() => this.previewPath(), 100);
    }
    
    testHighHeight() {
        // 高高度テスト設定
        this.startPoint = { x: -2, z: 0 };
        this.endPoint = { x: 2, z: 0 };
        this.cameraStartHeight = 1.0;  // 中間高度
        this.cameraEndHeight = 5.0;    // 最高高度
        this.animationSpeed = 0.5;     // ゆっくり
        this.interpolationType = 'linear';
        this.cameraLookMode = 'lookAtCar';
        
        // UIを更新
        this.updateUIValues();
        
        log('\n=== HIGH HEIGHT TEST ===');
        log('Heights: 1.0m -> 5.0m');
        log('====================\n');
        
        this.updateStatus('高高度テスト設定を適用しました');
        this.draw();
        
        // 自動的にプレビューを開始
        setTimeout(() => this.previewPath(), 100);
    }
    
    updateUIValues() {
        // 高さスライダーの更新
        const startHeightSlider = document.getElementById('cameraStartHeight');
        if (startHeightSlider) {
            startHeightSlider.value = this.cameraStartHeight;
            const startHeightValue = document.getElementById('startHeightValue');
            if (startHeightValue) startHeightValue.textContent = this.cameraStartHeight.toFixed(1);
        }
        
        const endHeightSlider = document.getElementById('cameraEndHeight');
        if (endHeightSlider) {
            endHeightSlider.value = this.cameraEndHeight;
            const endHeightValue = document.getElementById('endHeightValue');
            if (endHeightValue) endHeightValue.textContent = this.cameraEndHeight.toFixed(1);
        }
        
        const speedSlider = document.getElementById('cameraSpeed');
        if (speedSlider) {
            speedSlider.value = this.animationSpeed;
            const speedValue = document.getElementById('speedValue');
            if (speedValue) speedValue.textContent = this.animationSpeed.toFixed(1);
        }
        
        const interpolationType = document.getElementById('interpolationType');
        if (interpolationType) interpolationType.value = this.interpolationType;
        
        const cameraLookMode = document.getElementById('cameraLookMode');
        if (cameraLookMode) cameraLookMode.value = this.cameraLookMode;
    }
}
