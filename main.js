import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import {
    CARS, COLORS, FINISHES, WHEEL_FINISHES, GLASS_TINTS, INTERIORS, ENVIRONMENTS, CAMERA_VIEWS,
    DEFAULT_CONFIG, STORAGE_KEYS, log, detectDefaultQuality
} from './src/config.js';
import {
    prepareCarModel, disposeMaterials, applyFinish, applyWheelFinish, applyGlassTint, applyInterior, applyLights
} from './src/materials.js';
import { CameraEditor2D } from './src/camera-editor.js';
import { ReflectionEnvironment, ContactShadow, Headlights, createFloorReflection, Cutaway } from './src/stage.js';
import { CameraTween, MovieDirector } from './src/cinematics.js';
import { CanvasRecorder, isRecordingSupported } from './src/recorder.js';
import { createComposer } from './src/postprocessing.js';
import { readStateFromURL, writeStateToURL, copyShareLink, downloadScreenshot } from './src/share.js';

/** 車体のおおよその中心。車種ごとの差は表示時に carBox から求め直す */
const CAR_CENTER = new THREE.Vector3(0, 0.4, 0.53);

const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

class CarConfigurator {
    constructor() {
        this.container = document.getElementById('canvas-container');
        this.loadingScreen = document.getElementById('loading');

        this.scene = null;
        this.camera = null;
        this.renderer = null;
        this.controls = null;
        this.post = null;               // ポストプロセス（高画質時のみ）
        this.carBox = new THREE.Box3(new THREE.Vector3(-0.54, 0, -0.75), new THREE.Vector3(0.54, 0.8, 1.81));
        this.lightsOn = false;
        this.awakeUntil = 0;            // この時刻までは毎フレーム描画する
        this.frameTimes = [];

        // 車両
        this.carModel = null;
        this.carParts = null;           // 分類済みパーツ
        this.carMaterials = [];         // 表示中の車で生成したマテリアル（解放用）
        this.paintMaterial = null;
        this.loadedModels = {};         // 読み込み済み GLTF シーン
        this.loadingModels = {};        // 読み込み中の Promise
        this.availableCars = Object.fromEntries(Object.entries(CARS).map(([k, v]) => [k, v.file]));

        // 設定（URL パラメータで上書き可能）
        this.currentConfig = { ...DEFAULT_CONFIG, ...readStateFromURL() };
        this.quality = detectDefaultQuality();
        this.qualityLocked = new URLSearchParams(location.search).has('quality');

        // 環境
        this.environmentModels = {};    // 読み込み済みガレージモデル
        this.garageModel = null;
        this.garageSettings = { ...ENVIRONMENTS[this.currentConfig.environment].transform };
        this.shadowFloor = null;
        this.studioFloor = null;

        // カメラ
        this.cameraSettings = { fov: 30 };
        this.cameraPositions = CAMERA_VIEWS;
        this.autoRotateEnabled = true;
        this.idleDelay = 6000;
        this.lastInteraction = performance.now();
        this.firstDisplay = true;

        // ムービー
        this.moviePlaying = false;

        // カメラエディター
        this.cameraEditor = null;
        this.cameraPreviewActive = false;

        this.init();
    }

    init() {
        this.setupScene();
        this.setupCamera();
        this.setupRenderer();
        this.setupLighting();
        this.setupControls();
        this.cutaway = new Cutaway();
        this.setupFloor();
        this.setupStage();
        this.setupMovie();
        this.setQuality(this.quality, false);

        this.buildUI();
        this.setupEventListeners();
        this.setupCameraEditor();
        this.initializeUI();

        this.setEnvironment(this.currentConfig.environment);
        this.loadCars();
        this.animate();
    }

    // ------------------------------------------------------------------
    // シーン構築
    // ------------------------------------------------------------------

    setupScene() {
        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x000000);
        this.scene.fog = new THREE.Fog(0x000000, 12, 45);
    }

    setupCamera() {
        const aspect = this.container.clientWidth / this.container.clientHeight;
        this.camera = new THREE.PerspectiveCamera(this.cameraSettings.fov, aspect, 0.04, 100);
        this.camera.position.set(-3, 1.2, -3);
        this.camera.lookAt(0, 0.5, 0);
    }

    setupRenderer() {
        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: 'high-performance'
        });
        this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
        // 高DPI端末での負荷を抑える
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
        // 光源も車も動かないので、影は車や環境が変わったときだけ描き直す
        this.renderer.shadowMap.autoUpdate = false;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.2;
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.container.appendChild(this.renderer.domElement);
    }

    setupLighting() {
        RectAreaLightUniformsLib.init();

        // 全体の環境光（上下で色味を変える）
        const hemi = new THREE.HemisphereLight(0xffffff, 0x1a1a1a, 0.35);
        this.scene.add(hemi);
        this.hemiLight = hemi;

        // 主光源。影はこのライトのみが落とす（影付きライトを減らして負荷を抑える）
        const key = new THREE.DirectionalLight(0xffffff, 1.6);
        key.position.set(3, 8, 2);
        key.castShadow = true;
        key.shadow.camera.near = 0.5;
        key.shadow.camera.far = 30;
        key.shadow.camera.left = -2.6;
        key.shadow.camera.right = 2.6;
        key.shadow.camera.top = 2.6;
        key.shadow.camera.bottom = -2.6;
        key.shadow.mapSize.set(2048, 2048);
        key.target.position.copy(CAR_CENTER);
        this.scene.add(key.target);
        key.shadow.radius = 5;
        key.shadow.bias = -0.0003;
        key.shadow.normalBias = 0.008;
        this.scene.add(key);
        this.keyLight = key;

        // スタジオのソフトボックスを模した面光源。ボディに長いハイライトを作る
        const overhead = new THREE.RectAreaLight(0xffffff, 5, 5, 1.4);
        overhead.position.set(0, 3.2, CAR_CENTER.z);
        overhead.lookAt(0, 0, CAR_CENTER.z);
        this.scene.add(overhead);

        // 側面の面光源。下端が床より上に来る高さに置く（床と交差すると硬い境界が出る）
        const sideL = new THREE.RectAreaLight(0xffffff, 2.5, 1.4, 2.4);
        sideL.position.set(-3.8, 1.8, CAR_CENTER.z);
        sideL.lookAt(0, 0.6, CAR_CENTER.z);
        this.scene.add(sideL);

        const sideR = new THREE.RectAreaLight(0xfff4e6, 2.0, 1.4, 2.4);
        sideR.position.set(3.8, 1.8, CAR_CENTER.z);
        sideR.lookAt(0, 0.6, CAR_CENTER.z);
        this.scene.add(sideR);

        // リムライト（車の輪郭を背景から分離する）
        const rim = new THREE.SpotLight(0xffffff, 6, 15, Math.PI / 5, 0.6, 1);
        rim.position.set(-2, 4, 5);
        rim.target.position.set(0, 0.5, 0);
        this.scene.add(rim);
        this.scene.add(rim.target);
        this.rimLight = rim;
        this.areaLights = [overhead, sideL, sideR];
        for (const light of [hemi, key, rim, ...this.areaLights]) light.userData.base = light.intensity;

        log('Lighting setup complete');
    }

    setupControls() {
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.05;
        this.controls.enablePan = false;
        this.controls.minDistance = 1.5;
        this.controls.maxDistance = 8;
        this.controls.maxPolarAngle = Math.PI / 2 - 0.02;
        this.controls.autoRotateSpeed = 0.6;
        this.controls.target.copy(CAR_CENTER);
        this.controls.update();
        this.tween = new CameraTween(this.camera, this.controls, { getCarBox: () => this.carBox });
        this.controls.addEventListener('change', () => this.wake());

        // 操作があったら自動回転を止める
        this.controls.addEventListener('start', () => this.noteInteraction());
    }

    /** 映り込み・接地影・床の反射・ヘッドライトを用意する */
    setupStage() {
        this.reflections = new ReflectionEnvironment(this.renderer, this.scene);
        this.contactShadow = new ContactShadow(this.renderer);
        this.contactShadow.group.position.set(CAR_CENTER.x, 0, CAR_CENTER.z);
        this.scene.add(this.contactShadow.group);

        this.floorReflection = createFloorReflection(CAR_CENTER, this.quality === 'high' ? 1024 : 512);
        this.floorReflection.hideWhileCapturing = [this.contactShadow.group, this.shadowFloor, this.studioFloor];
        this.floorReflection.visible = false;
        this.scene.add(this.floorReflection);

        this.headlights = new Headlights(this.scene);
        this.headlights.fit(this.carBox);
        this.refreshReflections('studio');
    }

    /** いまの背景に合わせて映り込みを作り直す（環境ごとに1回だけ生成して使い回す） */
    refreshReflections(envId) {
        const env = ENVIRONMENTS[envId];
        this.scene.environment = this.reflections.get(envId, {
            ...env.reflection,
            center: new THREE.Vector3(CAR_CENTER.x, 0.55, CAR_CENTER.z),
            hidden: [this.carModel, this.contactShadow.group, this.shadowFloor, this.floorReflection]
        });
        this.applyLighting();
        this.renderer.shadowMap.needsUpdate = true;
        this.wake();
    }

    /** 環境ごとの照明バランス。ヘッドライト点灯中は周囲を落として光を見せる */
    applyLighting() {
        const env = ENVIRONMENTS[this.currentConfig.environment];
        const l = env.lights;
        const dim = this.lightsOn ? 0.5 : 1;
        this.hemiLight.intensity = this.hemiLight.userData.base * l.hemi * dim;
        this.keyLight.intensity = this.keyLight.userData.base * l.key * dim;
        this.rimLight.intensity = this.rimLight.userData.base * l.rim * dim;
        this.areaLights.forEach(a => { a.intensity = a.userData.base * l.area * dim; });
        this.exposure = env.exposure * (this.lightsOn ? 0.72 : 1);
    }

    setLights(on) {
        this.lightsOn = on;
        this.headlights.set(on);
        if (this.carParts) applyLights(this.carParts.lights.map(p => p.material), on);
        this.applyLighting();
        const toggle = document.getElementById('lightsToggle');
        if (toggle) toggle.checked = on;
        this.wake();
    }

    setupMovie() {
        // 暗転は描画の露出で行う。画面に黒い板を重ねる方法だと録画に残らない
        this.movieFade = 0;
        this.movie = new MovieDirector({
            camera: this.camera,
            getPresets: () => this.cameraEditor?.presets ?? {},
            getCarBox: () => this.carBox,
            onProgress: (p) => {
                document.querySelectorAll('#movieProgress, #movieProgressTop .progress-bar').forEach(bar => { bar.style.width = `${p * 100}%`; });
            },
            onFade: (v) => { this.movieFade = v; },
            onEnd: () => this.stopMovie()
        });
    }

    setupFloor() {
        // スタジオ用の光沢床（ガレージ非表示時のみ表示）
        const floorGeo = new THREE.CircleGeometry(40, 96);
        const floorMat = new THREE.MeshPhysicalMaterial({
            color: 0x0a0a0c,
            roughness: 0.65,
            metalness: 0.0,
            clearcoat: 0.3,
            clearcoatRoughness: 0.6,
            // 環境マップの反射を切り、面光源のやわらかい映り込みと車の影だけを見せる
            envMapIntensity: 0.04
        });
        this.studioFloor = new THREE.Mesh(floorGeo, floorMat);
        this.studioFloor.rotation.x = -Math.PI / 2;
        this.studioFloor.receiveShadow = true;
        this.studioFloor.visible = false;
        this.scene.add(this.studioFloor);

        // 影受け専用の透明な床
        const shadowGeo = new THREE.PlaneGeometry(20, 20);
        const shadowMat = new THREE.ShadowMaterial({ opacity: 0.45, color: 0x000000, transparent: true, depthWrite: false });
        this.shadowFloor = new THREE.Mesh(shadowGeo, shadowMat);
        this.shadowFloor.rotation.x = -Math.PI / 2;
        this.shadowFloor.position.y = this.garageSettings.shadowFloorY;
        this.shadowFloor.receiveShadow = true;
        this.shadowFloor.renderOrder = 1; // ガレージの床より後に描いて影を確実に重ねる
        this.scene.add(this.shadowFloor);
    }

    /** 画質モードを切り替える。high はポストプロセス（GTAO・ブルーム・SMAA）を有効化する */
    setQuality(quality, persist = true) {
        this.quality = quality;
        if (quality === 'high') {
            if (!this.post) {
                try {
                    this.post = createComposer(this.renderer, this.scene, this.camera);
                    // 透かした壁の陰だけが残らないよう、AO用の法線描画でも同じ範囲を抜く
                    this.cutaway.install(this.post.gtao.normalMaterial);
                } catch (e) {
                    console.error('Post-processing unavailable, falling back to standard quality', e);
                    this.quality = 'low';
                }
            }
        } else if (this.post) {
            this.post.dispose();
            this.post = null;
        }
        if (this.keyLight) {
            const size = this.quality === 'high' ? 2048 : 1024;
            if (this.keyLight.shadow.mapSize.x !== size) {
                this.keyLight.shadow.mapSize.set(size, size);
                if (this.keyLight.shadow.map) {
                    this.keyLight.shadow.map.dispose();
                    this.keyLight.shadow.map = null;
                }
            }
        }
        this.renderer.shadowMap.needsUpdate = true;
        this.wake();
        const toggle = document.getElementById('qualityToggle');
        if (toggle) toggle.checked = this.quality === 'high';
        if (persist) {
            try { localStorage.setItem(STORAGE_KEYS.quality, this.quality); } catch (e) { /* ignore */ }
        }
    }

    // ------------------------------------------------------------------
    // 環境（スタジオ／ガレージ）
    // ------------------------------------------------------------------

    loadEnvironmentModel(envId) {
        const env = ENVIRONMENTS[envId];
        if (this.environmentModels[envId]) return this.environmentModels[envId];
        this.environmentModels[envId] = new Promise((resolve, reject) => {
            gltfLoader.load(env.model, (gltf) => {
                const model = gltf.scene;
                model.traverse((child) => {
                    if (child.isMesh) {
                        // 天井が影を落とすと床全体が暗くなり、車の影が埋もれる。影受けは専用床に任せる
                        child.castShadow = false;
                        child.receiveShadow = false;
                        if (child.material) {
                            child.material.envMapIntensity = env.envMapIntensity ?? 0.5;
                            this.cutaway.install(child.material);
                        }
                    }
                });
                model.visible = false;
                this.scene.add(model);
                log('Environment loaded:', envId);
                resolve(model);
            }, undefined, (error) => {
                console.error('Error loading environment:', envId, error);
                delete this.environmentModels[envId];
                reject(error);
            });
        });
        return this.environmentModels[envId];
    }

    async setEnvironment(envId) {
        const env = ENVIRONMENTS[envId];
        if (!env) return;
        this.currentConfig.environment = envId;
        this.garageSettings = { ...env.transform };
        this.syncGarageSliders();
        this.scene.background.set(env.background);
        this.scene.fog.color.set(env.background);
        if (env.fog) {
            this.scene.fog.near = env.fog[0];
            this.scene.fog.far = env.fog[1];
        }

        if (this.garageModel) this.garageModel.visible = false;
        this.garageModel = null;
        this.studioFloor.visible = !env.model;
        this.floorReflection.visible = !env.model;
        this.applyLighting();
        this.wake();
        this.updateGarageTransform();
        this.updateActiveOption('.env-option', envId, 'env');
        writeStateToURL(this.currentConfig);

        if (!env.model) {
            this.refreshReflections(envId);
            return;
        }
        try {
            const model = await this.loadEnvironmentModel(envId);
            if (this.currentConfig.environment !== envId) return; // 読み込み中に切り替わった
            this.garageModel = model;
            model.visible = true;
            this.updateGarageTransform();
            this.refreshReflections(envId);
        } catch (e) {
            // 読み込みに失敗した場合はスタジオにフォールバック
            this.studioFloor.visible = true;
            this.floorReflection.visible = true;
            this.refreshReflections('studio');
            this.showToast('背景を読み込めませんでした。スタジオを表示しています');
        }
    }

    updateGarageTransform() {
        const s = this.garageSettings;
        if (this.garageModel) {
            this.garageModel.scale.setScalar(s.scale);
            this.garageModel.position.set(s.x, s.height, s.z);
            this.garageModel.rotation.y = s.rotation * Math.PI / 180;
        }
        this.shadowFloor.position.set(CAR_CENTER.x, s.shadowFloorY, CAR_CENTER.z);
        this.shadowFloor.scale.setScalar(ENVIRONMENTS[this.currentConfig.environment].shadowScale ?? 1);
        // 接地影はタイヤの接地面に合わせ、床の上面からわずかに浮かせる
        this.contactShadow.group.position.y = Math.max(s.shadowFloorY, 0) + 0.003;
        this.applyShadowFloorSettings();
    }

    applyShadowFloorSettings() {
        const s = this.garageSettings;
        this.shadowFloor.visible = s.shadowFloorVisible;
        this.shadowFloor.material.opacity = s.shadowFloorOpacity;
        this.contactShadow.group.visible = s.shadowFloorVisible;
        this.wake();
    }

    /** ガレージ設定モーダルのスライダーを現在値に合わせる */
    syncGarageSliders() {
        const s = this.garageSettings;
        const fields = [
            ['garageScale', 'garageScaleValue', s.scale, v => v.toFixed(2) + 'x'],
            ['garageHeight', 'garageHeightValue', s.height, v => v.toFixed(1) + 'm'],
            ['garageX', 'garageXValue', s.x, v => v.toFixed(1) + 'm'],
            ['garageZ', 'garageZValue', s.z, v => v.toFixed(1) + 'm'],
            ['garageRotation', 'garageRotationValue', s.rotation, v => v.toFixed(0) + '°'],
            ['shadowFloorY', 'shadowFloorYValue', s.shadowFloorY, v => v.toFixed(2) + 'm']
        ];
        for (const [sliderId, valueId, value, fmt] of fields) {
            const slider = document.getElementById(sliderId);
            const label = document.getElementById(valueId);
            if (slider) slider.value = value;
            if (label) label.textContent = fmt(value);
        }
        this.updateShadowFloorUI();
    }

    // ------------------------------------------------------------------
    // 車両の読み込みと表示
    // ------------------------------------------------------------------

    loadCarAsset(carName) {
        if (this.loadedModels[carName]) return Promise.resolve(this.loadedModels[carName]);
        if (!this.loadingModels[carName]) {
            const path = this.availableCars[carName];
            this.loadingModels[carName] = new Promise((resolve, reject) => {
                gltfLoader.load(path, (gltf) => {
                    this.loadedModels[carName] = gltf.scene;
                    this.setCardState(carName, 'loaded');
                    log('Loaded:', carName);
                    resolve(gltf.scene);
                }, (e) => {
                    if (this.firstDisplay && e.total) this.setLoadProgress(e.loaded / e.total);
                }, (error) => {
                    console.error(`Error loading ${carName}:`, error);
                    delete this.loadingModels[carName];
                    this.setCardState(carName, 'error');
                    reject(error);
                });
            });
        }
        return this.loadingModels[carName];
    }

    /** 選択中の車を最優先で読み込んで表示し、残りは裏で順次読み込む */
    async loadCars() {
        const first = this.currentConfig.carModel;
        this.updateLoadingText(`${CARS[first].name} を読み込み中...`);
        try {
            await this.displayCar(first);
        } catch (e) {
            this.updateLoadingText('モデルの読み込みに失敗しました');
            return;
        }
        this.hideLoading();

        for (const name of Object.keys(CARS)) {
            if (name === first) continue;
            try { await this.loadCarAsset(name); } catch (e) { /* 個別に失敗しても継続 */ }
        }
    }

    setLoadProgress(ratio) {
        const bar = document.getElementById('loadBar');
        if (bar) bar.style.width = `${Math.round(ratio * 100)}%`;
    }

    updateLoadingText(text) {
        const loadingText = this.loadingScreen.querySelector('p');
        if (loadingText) loadingText.textContent = text;
    }

    hideLoading() {
        this.loadingScreen.classList.add('hidden');
        setTimeout(() => { this.loadingScreen.style.display = 'none'; }, 500);
    }

    setCardState(carName, state) {
        const card = document.querySelector(`.model-card[data-car="${carName}"]`);
        if (!card) return;
        card.classList.remove('loading', 'loaded', 'error');
        card.classList.add(state);
    }

    changeCar(carName) {
        if (!this.availableCars[carName]) return;
        this.displayCar(carName).catch(() => this.showToast(`${CARS[carName].name} を読み込めませんでした`));
    }

    removeCurrentCar() {
        if (!this.carModel) return;
        this.scene.remove(this.carModel);
        disposeMaterials(this.carMaterials);
        this.carModel = null;
        this.carParts = null;
        this.carMaterials = [];
        this.paintMaterial = null;
    }

    async displayCar(carName) {
        this.currentConfig.carModel = carName;
        this.updateActiveOption('.model-card', carName, 'car');
        if (!this.loadedModels[carName]) this.setCardState(carName, 'loading');

        const source = await this.loadCarAsset(carName);
        if (this.currentConfig.carModel !== carName) return; // 読み込み中に別の車が選ばれた

        this.removeCurrentCar();

        // clone() はジオメトリとマテリアルを共有するため、マテリアルは prepareCarModel 内で複製する
        this.carModel = source.clone();
        this.carModel.scale.set(0.5, 0.5, 0.5);
        this.carModel.position.set(0, 0, 0.5);

        const { parts, materials, paintMaterial } = prepareCarModel(this.carModel, {
            bodyColor: this.currentConfig.bodyColor,
            finish: this.currentConfig.finish,
            wheels: this.currentConfig.wheels,
            glass: this.currentConfig.glass,
            interior: this.currentConfig.interior
        });
        this.carParts = parts;
        this.carMaterials = materials;
        this.paintMaterial = paintMaterial;
        this.scene.add(this.carModel);

        this.carBox.setFromObject(this.carModel, true);
        this.contactShadow.update(this.carModel);
        this.headlights.fit(this.carBox);
        applyLights(this.carParts.lights.map(p => p.material), this.lightsOn);
        this.renderer.shadowMap.needsUpdate = true;
        this.wake();

        if (this.firstDisplay) {
            this.firstDisplay = false;
            this.setCameraView('front', false);
        }
        this.updateSpecPanel(carName);
        writeStateToURL(this.currentConfig);
    }

    // ------------------------------------------------------------------
    // カスタマイズ
    // ------------------------------------------------------------------

    changePaintColor(color) {
        this.currentConfig.bodyColor = color;
        if (this.paintMaterial) this.paintMaterial.color.set(color);
        writeStateToURL(this.currentConfig);
    }

    changeFinish(finishId) {
        if (!FINISHES[finishId]) return;
        this.currentConfig.finish = finishId;
        if (this.paintMaterial) applyFinish(this.paintMaterial, finishId);
        this.updateActiveOption('.finish-option', finishId, 'finish');
        writeStateToURL(this.currentConfig);
    }

    changeWheelFinish(id) {
        if (!WHEEL_FINISHES[id]) return;
        this.currentConfig.wheels = id;
        if (this.carParts) applyWheelFinish(this.carParts.rim.map(p => p.material), id);
        this.updateActiveOption('.wheel-option', id, 'wheels');
        writeStateToURL(this.currentConfig);
    }

    changeGlassTint(id) {
        if (!GLASS_TINTS[id]) return;
        this.currentConfig.glass = id;
        if (this.carParts) applyGlassTint(this.carParts.glass.map(p => p.material), id);
        this.updateActiveOption('.glass-option', id, 'glass');
        writeStateToURL(this.currentConfig);
    }

    changeInterior(id) {
        if (!INTERIORS[id]) return;
        this.currentConfig.interior = id;
        if (this.carParts) applyInterior(this.carParts.leather.map(p => p.material), id);
        this.updateActiveOption('.interior-option', id, 'interior');
        writeStateToURL(this.currentConfig);
    }

    /** 縦長画面では画角を広げ、車が小さくなりすぎないようにする */
    viewFov() {
        return this.camera.aspect < 1 ? Math.max(this.cameraSettings.fov, 44) : this.cameraSettings.fov;
    }

    /** 車体全体が画面に収まる最短のカメラ位置を、指定方向について求める */
    fitCamera(direction, fov = this.viewFov()) {
        const target = this.carBox.getCenter(new THREE.Vector3());
        const dir = new THREE.Vector3(...direction).normalize();
        const probe = new THREE.PerspectiveCamera(fov, this.camera.aspect, 0.01, 100);
        const { min, max } = this.carBox;
        const corners = [];
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) corners.push(new THREE.Vector3(x, y, z));
        const v = new THREE.Vector3();
        const fits = (d) => {
            probe.position.copy(target).addScaledVector(dir, d);
            probe.lookAt(target);
            probe.updateMatrixWorld(true);
            probe.updateProjectionMatrix();
            // 上のバーと下のタブに隠れないよう、縦は余裕を多めに取る
            return corners.every(c => {
                v.copy(c).applyMatrix4(probe.matrixWorldInverse);
                if (v.z > -0.05) return false;
                v.applyMatrix4(probe.projectionMatrix);
                return Math.abs(v.x) < 0.86 && Math.abs(v.y) < 0.74;
            });
        };
        let lo = 0.8, hi = 30;
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (fits(mid)) hi = mid; else lo = mid;
        }
        return { position: target.clone().addScaledVector(dir, hi), target, fov, distance: hi };
    }

    setCameraView(view, animate = true) {
        const preset = this.cameraPositions[view];
        if (!preset) return;
        this.noteInteraction();
        if (this.moviePlaying) this.stopMovie();
        const shot = this.fitCamera(preset.direction);
        this.controls.maxDistance = Math.max(8, shot.distance * 1.3);
        document.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
        this.tween.cancel();
        if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            this.tween.to(shot);
        } else {
            this.camera.position.copy(shot.position);
            this.controls.target.copy(shot.target);
            this.camera.fov = shot.fov;
            this.camera.updateProjectionMatrix();
            this.controls.update();
        }
        this.wake();
    }

    noteInteraction() {
        this.lastInteraction = performance.now();
        this.controls.autoRotate = false;
        this.wake();
    }

    /** 指定ミリ秒のあいだ描画を続ける。何も動いていないときは描画を止めて電力を節約する */
    wake(ms = 700) {
        this.awakeUntil = Math.max(this.awakeUntil, performance.now() + ms);
    }

    takeScreenshot() {
        const color = this.currentConfig.bodyColor.replace('#', '');
        const name = `jaguar-${this.currentConfig.carModel}-${color}.png`;
        downloadScreenshot(this.renderer.domElement, () => this.renderFrame(), name);
    }

    async shareLink() {
        const ok = await copyShareLink(this.currentConfig);
        this.showToast(ok ? 'リンクをコピーしました' : 'リンクを表示しました');
    }

    showToast(message) {
        const toast = document.getElementById('toast');
        if (!toast) return;
        toast.textContent = message;
        toast.classList.add('show');
        clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
    }

    // ------------------------------------------------------------------
    // UI
    // ------------------------------------------------------------------

    /** 設定データから選択 UI を生成する */
    buildUI() {
        const modelGrid = document.querySelector('.model-grid');
        if (modelGrid) {
            modelGrid.innerHTML = Object.entries(CARS).map(([id, car]) => `
                <div class="model-card" data-car="${id}" role="button" tabindex="0">
                    <h3>${car.name}</h3>
                    <p class="model-spec">${car.engine} · ${car.power}</p>
                </div>`).join('');
        }

        const colorGrid = document.querySelector('.color-grid');
        if (colorGrid) {
            colorGrid.innerHTML = COLORS.map(c => `
                <div class="color-option" data-color="${c.hex}" data-finish="${c.finish}" title="${c.name}" role="button" tabindex="0">
                    <div class="color-circle" style="background-color: ${c.hex};"></div>
                    <span>${c.name}</span>
                </div>`).join('');
        }

        const pill = (cls, id, label, extraStyle = '') =>
            `<button class="pill ${cls}" data-id="${id}" ${extraStyle}>${label}</button>`;

        const finishRow = document.querySelector('.finish-options');
        if (finishRow) {
            finishRow.innerHTML = Object.entries(FINISHES).map(([id, f]) => pill('finish-option', id, f.name)).join('');
        }
        const wheelRow = document.querySelector('.wheel-options');
        if (wheelRow) {
            wheelRow.innerHTML = Object.entries(WHEEL_FINISHES).map(([id, w]) =>
                `<button class="pill wheel-option" data-id="${id}"><span class="swatch" style="background:${w.color}"></span>${w.name}</button>`).join('');
        }
        const glassRow = document.querySelector('.glass-options');
        if (glassRow) {
            glassRow.innerHTML = Object.entries(GLASS_TINTS).map(([id, g]) =>
                `<button class="pill glass-option" data-id="${id}"><span class="swatch" style="background:${g.color}"></span>${g.name}</button>`).join('');
        }
        const interiorRow = document.querySelector('.interior-options');
        if (interiorRow) {
            interiorRow.innerHTML = Object.entries(INTERIORS).map(([id, t]) =>
                `<button class="pill interior-option" data-id="${id}"><span class="swatch" style="background:${t.swatch}"></span>${t.name}</button>`).join('');
        }
        const envRow = document.querySelector('.env-options');
        if (envRow) {
            envRow.innerHTML = Object.entries(ENVIRONMENTS).map(([id, e]) => pill('env-option', id, e.name)).join('');
        }
    }

    updateActiveOption(selector, id, attr) {
        document.querySelectorAll(selector).forEach(el => {
            const on = el.dataset[attr === 'car' ? 'car' : (attr === 'color' ? 'color' : 'id')] === id;
            el.classList.toggle('active', on);
            el.setAttribute('aria-pressed', on);
        });
    }

    updateSpecPanel(carName) {
        const car = CARS[carName];
        const panel = document.getElementById('specPanel');
        if (!car || !panel) return;
        panel.innerHTML = `
            <h3>${car.name}</h3>
            <dl>
                <dt>年式</dt><dd>${car.years}</dd>
                <dt>エンジン</dt><dd>${car.engine}</dd>
                <dt>最高出力</dt><dd>${car.power}</dd>
                <dt>特徴</dt><dd>${car.note}</dd>
            </dl>
            <p class="spec-note">※ 参考値</p>`;
    }

    initializeUI() {
        const modelTab = document.querySelector('.tab-btn[data-tab="models"]');
        const modelPanel = document.getElementById('models-panel');
        if (modelTab && modelPanel) {
            modelTab.classList.add('active');
            modelPanel.classList.add('active');
        }

        const c = this.currentConfig;
        this.updateActiveOption('.model-card', c.carModel, 'car');
        this.updateActiveOption('.color-option', c.bodyColor, 'color');
        this.updateActiveOption('.finish-option', c.finish, 'finish');
        this.updateActiveOption('.wheel-option', c.wheels, 'wheels');
        this.updateActiveOption('.glass-option', c.glass, 'glass');
        this.updateActiveOption('.interior-option', c.interior, 'interior');
        this.updateActiveOption('.env-option', c.environment, 'env');

        const colorPicker = document.getElementById('bodyColorPicker');
        if (colorPicker) colorPicker.value = c.bodyColor;

        const rotateToggle = document.getElementById('autoRotateToggle');
        if (rotateToggle) rotateToggle.checked = this.autoRotateEnabled;

        this.updateSpecPanel(c.carModel);
        this.syncGarageSliders();
    }

    setupEventListeners() {
        const container = document.querySelector('.configurator-container');

        // タブ切り替え。タッチ端末では hover が効かないため、クリックで開閉もする
        const tabNavigation = document.querySelector('.tab-navigation');
        if (tabNavigation) {
            tabNavigation.addEventListener('click', (e) => {
                const btn = e.target.closest('.tab-btn');
                if (!btn) return;
                const tabName = btn.dataset.tab;
                const wasActive = btn.classList.contains('active');
                if (wasActive && container.classList.contains('open')) {
                    container.classList.remove('open');
                    return;
                }
                container.classList.add('open');
                document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
                const targetPanel = document.getElementById(`${tabName}-panel`);
                if (targetPanel) targetPanel.classList.add('active');
            });
        }
        // キャンバス操作でパネルを閉じ、移動中のカメラは手に渡す
        this.renderer.domElement.addEventListener('pointerdown', () => {
            container?.classList.remove('open');
            this.closeDevMenu();
            this.tween.cancel();
            document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
        });

        // ムービー
        for (const id of ['playMovie', 'playMovieTop']) {
            const btn = document.getElementById(id);
            if (btn) {
                btn.addEventListener('click', () => {
                    if (this.moviePlaying) this.stopMovie(); else this.playMovie();
                });
            }
        }

        // モデル選択
        const modelGrid = document.querySelector('.model-grid');
        if (modelGrid) {
            const select = (e) => {
                const card = e.target.closest('.model-card');
                if (!card) return;
                this.changeCar(card.dataset.car);
            };
            modelGrid.addEventListener('click', select);
            modelGrid.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(e); } });
        }

        // カラー
        const colorGrid = document.querySelector('.color-grid');
        if (colorGrid) {
            const select = (e) => {
                const option = e.target.closest('.color-option');
                if (!option) return;
                const color = option.dataset.color;
                this.updateActiveOption('.color-option', color, 'color');
                this.changePaintColor(color);
                // プリセットカラーには推奨の仕上げを合わせる
                if (option.dataset.finish) this.changeFinish(option.dataset.finish);
                const colorPicker = document.getElementById('bodyColorPicker');
                if (colorPicker) colorPicker.value = color;
            };
            colorGrid.addEventListener('click', select);
            colorGrid.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(e); } });
        }

        const colorPicker = document.getElementById('bodyColorPicker');
        if (colorPicker) {
            colorPicker.addEventListener('input', (e) => {
                this.changePaintColor(e.target.value);
                document.querySelectorAll('.color-option').forEach(o => o.classList.remove('active'));
            });
        }

        // 仕上げ・ホイール・ガラス・環境
        const bindPills = (selector, handler) => {
            const row = document.querySelector(selector);
            if (!row) return;
            row.addEventListener('click', (e) => {
                const btn = e.target.closest('.pill');
                if (btn) handler(btn.dataset.id);
            });
        };
        bindPills('.finish-options', id => this.changeFinish(id));
        bindPills('.wheel-options', id => this.changeWheelFinish(id));
        bindPills('.glass-options', id => this.changeGlassTint(id));
        bindPills('.interior-options', id => this.changeInterior(id));
        bindPills('.env-options', id => this.setEnvironment(id));

        // ビュー
        const viewPresets = document.querySelector('.view-presets');
        if (viewPresets) {
            viewPresets.addEventListener('click', (e) => {
                const btn = e.target.closest('.view-btn');
                if (btn) this.setCameraView(btn.dataset.view);
            });
        }

        const rotateToggle = document.getElementById('autoRotateToggle');
        if (rotateToggle) {
            rotateToggle.addEventListener('change', (e) => {
                this.autoRotateEnabled = e.target.checked;
                this.noteInteraction();
            });
        }

        const qualityToggle = document.getElementById('qualityToggle');
        if (qualityToggle) {
            qualityToggle.checked = this.quality === 'high';
            qualityToggle.addEventListener('change', (e) => this.setQuality(e.target.checked ? 'high' : 'low'));
        }

        document.getElementById('lightsToggle')?.addEventListener('change', (e) => this.setLights(e.target.checked));

        // どこを操作しても、反映が終わるまでは描画を続ける
        for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'input', 'change', 'click']) {
            window.addEventListener(type, () => this.wake(), { passive: true, capture: true });
        }

        // UIを隠して車だけを見る
        const app = document.getElementById('app');
        const showUI = () => app.classList.remove('ui-hidden');
        document.getElementById('hideUI')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.hideUI();
        });
        // 視点を回すドラッグでは戻さず、タップとクリックだけで戻す
        let pressed = null;
        this.renderer.domElement.addEventListener('pointerdown', (e) => { pressed = [e.clientX, e.clientY]; });
        this.renderer.domElement.addEventListener('click', (e) => {
            if (pressed && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) < 6) showUI();
        });
        window.addEventListener('keydown', (e) => {
            if (e.key.toLowerCase() !== 'h') showUI();
        }, { capture: true });

        const recordBtn = document.getElementById('recordMovie');
        if (recordBtn) {
            recordBtn.hidden = !isRecordingSupported(this.renderer.domElement);
            recordBtn.addEventListener('click', () => this.recordMovie());
        }

        // 共有・スクリーンショット
        document.getElementById('shareLink')?.addEventListener('click', () => this.shareLink());
        document.getElementById('screenshotBtn')?.addEventListener('click', () => this.takeScreenshot());

        // 開発者メニュー
        const devMenuBtn = document.getElementById('devMenuBtn');
        const devMenu = document.getElementById('devMenu');
        if (devMenuBtn && devMenu) {
            devMenuBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                devMenu.classList.toggle('open');
            });
            devMenu.addEventListener('click', (e) => {
                const item = e.target.closest('[data-action]');
                if (!item) return;
                this.closeDevMenu();
                if (item.dataset.action === 'camera-editor') this.openModal('editorModal');
                if (item.dataset.action === 'garage') this.openModal('garageModal');
            });
            document.addEventListener('click', (e) => {
                if (!devMenu.contains(e.target) && e.target !== devMenuBtn) this.closeDevMenu();
            });
        }

        window.addEventListener('resize', () => {
            const width = this.container.clientWidth;
            const height = this.container.clientHeight;
            this.camera.aspect = width / height;
            this.camera.updateProjectionMatrix();
            this.renderer.setSize(width, height);
            if (this.post) this.post.setSize(width, height);
            this.wake();
        });

        // キーボードショートカット（入力中は無視）
        window.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return; // ブラウザのショートカットを奪わない
            const tag = (e.target.tagName || '').toLowerCase();
            if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
            if (e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); this.openModal('editorModal'); }
            else if (e.shiftKey && e.key.toLowerCase() === 'g') { e.preventDefault(); this.openModal('garageModal'); }
            else if (e.key === 'Escape') { this.closeModal('editorModal'); this.closeModal('garageModal'); }
            else if (e.key === '1') this.setCameraView('front');
            else if (e.key === '2') this.setCameraView('side');
            else if (e.key === '3') this.setCameraView('rear');
            else if (e.key === '4') this.setCameraView('top');
            else if (e.key.toLowerCase() === 'l') this.setLights(!this.lightsOn);
            else if (e.key.toLowerCase() === 'h') app.classList.contains('ui-hidden') ? showUI() : this.hideUI();
        });

        // モーダル
        document.getElementById('closeModal')?.addEventListener('click', () => this.closeModal('editorModal'));
        document.getElementById('closeGarageModal')?.addEventListener('click', () => this.closeModal('garageModal'));
        for (const id of ['editorModal', 'garageModal']) {
            const modal = document.getElementById(id);
            modal?.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('active'); });
        }
        this.setupModalDragging();
        this.setupGarageControls();

        // カメラFOV
        const cameraFOVSlider = document.getElementById('cameraFOV');
        const cameraFOVValue = document.getElementById('cameraFOVValue');
        if (cameraFOVSlider && cameraFOVValue) {
            cameraFOVSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                cameraFOVValue.textContent = value.toFixed(0) + '°';
                this.cameraSettings.fov = value;
                this.camera.fov = value;
                this.camera.updateProjectionMatrix();
            });
        }
    }

    openModal(id) {
        const modal = document.getElementById(id);
        if (!modal) return;
        modal.classList.add('active');
        if (id === 'editorModal' && !this.cameraEditor) this.setupCameraEditor();
    }

    closeModal(id) {
        document.getElementById(id)?.classList.remove('active');
    }

    hideUI() {
        document.getElementById('app').classList.add('ui-hidden');
        document.querySelector('.configurator-container')?.classList.remove('open');
    }

    closeDevMenu() {
        document.getElementById('devMenu')?.classList.remove('open');
    }

    // ------------------------------------------------------------------
    // 描画ループ
    // ------------------------------------------------------------------

    renderFrame() {
        this.floorReflection.needsCapture = true;
        this.cutaway.update(this.camera, this.currentConfig.environment === 'scifi' ? this.garageModel : null);
        if (this.currentConfig.environment === 'parking') this.cutaway.clearFront(this.camera, CAR_CENTER);
        this.renderer.toneMappingExposure = this.exposure * (1 - this.movieFade);
        if (this.post) this.post.render();
        else this.renderer.render(this.scene, this.camera);
    }

    animate(now = performance.now()) {
        requestAnimationFrame((t) => this.animate(t));

        let moving = this.cameraPreviewActive;
        if (this.moviePlaying) {
            this.movie.update(now);
            moving = true;
        } else if (this.tween.update(now)) {
            moving = true;
        } else if (!this.cameraPreviewActive) {
            if (this.autoRotateEnabled && !this.controls.autoRotate &&
                performance.now() - this.lastInteraction > this.idleDelay) {
                this.controls.autoRotate = true;
            }
            this.controls.update();
            moving = this.controls.autoRotate;
        }
        if (this.updateViewShift()) moving = true;
        if (!moving && performance.now() > this.awakeUntil) {
            this.lastFrame = null;
            return;
        }
        this.adaptResolution(now);
        this.renderFrame();
    }

    /** 縦長画面でパネルを開いたら、隠れない位置まで車を上へずらす。動いている間は true を返す */
    updateViewShift() {
        const panel = document.querySelector('.configurator-container');
        const open = this.camera.aspect < 1 && !this.moviePlaying && panel?.classList.contains('open');
        const goal = open ? panel.offsetHeight / 2 : 0;
        const shift = this.viewShift ?? 0;
        if (shift === goal) return false;
        this.viewShift = Math.abs(goal - shift) < 0.5 ? goal : shift + (goal - shift) * 0.18;
        if (this.viewShift) {
            const { clientWidth: w, clientHeight: h } = this.container;
            this.camera.setViewOffset(w, h, 0, this.viewShift, w, h);
        } else {
            this.camera.clearViewOffset();
        }
        return true;
    }

    /** 描画が追いつかない端末では解像度を段階的に下げる（画質をURLで固定したときは変えない） */
    adaptResolution(now) {
        if (this.lastFrame && document.visibilityState === 'visible') this.frameTimes.push(now - this.lastFrame);
        this.lastFrame = now;
        if (this.frameTimes.length < 45) return;
        const median = this.frameTimes.sort((a, b) => a - b)[22];
        this.frameTimes = [];
        if (median < 34 || this.qualityLocked || this.recorder) return;
        const ratio = this.renderer.getPixelRatio();
        if (ratio > 1) {
            const next = Math.max(1, ratio - 0.5);
            this.renderer.setPixelRatio(next);
            this.post?.setPixelRatio(next);
        } else if (this.quality === 'high') {
            this.setQuality('low', false);
            this.showToast('動作を優先して標準画質に切り替えました');
        }
    }

    setupGarageControls() {
        const garageScaleSlider = document.getElementById('garageScale');
        const garageScaleValue = document.getElementById('garageScaleValue');
        const garageHeightSlider = document.getElementById('garageHeight');
        const garageHeightValue = document.getElementById('garageHeightValue');
        const garageXSlider = document.getElementById('garageX');
        const garageXValue = document.getElementById('garageXValue');
        const garageZSlider = document.getElementById('garageZ');
        const garageZValue = document.getElementById('garageZValue');
        const garageRotationSlider = document.getElementById('garageRotation');
        const garageRotationValue = document.getElementById('garageRotationValue');
        const shadowFloorYSlider = document.getElementById('shadowFloorY');
        const shadowFloorYValue = document.getElementById('shadowFloorYValue');
        const shadowFloorOpacitySlider = document.getElementById('shadowFloorOpacity');
        const shadowFloorOpacityValue = document.getElementById('shadowFloorOpacityValue');
        const shadowFloorVisibleToggle = document.getElementById('shadowFloorVisible');
        
        if (garageScaleSlider && garageScaleValue) {
            garageScaleSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                garageScaleValue.textContent = value.toFixed(2) + 'x';
                this.garageSettings.scale = value;
                this.updateGarageTransform();
            });
        }
        
        if (garageHeightSlider && garageHeightValue) {
            garageHeightSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                garageHeightValue.textContent = value.toFixed(1) + 'm';
                this.garageSettings.height = value;
                this.updateGarageTransform();
            });
        }
        
        if (garageXSlider && garageXValue) {
            garageXSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                garageXValue.textContent = value.toFixed(1) + 'm';
                this.garageSettings.x = value;
                this.updateGarageTransform();
            });
        }
        
        if (garageZSlider && garageZValue) {
            garageZSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                garageZValue.textContent = value.toFixed(1) + 'm';
                this.garageSettings.z = value;
                this.updateGarageTransform();
            });
        }
        
        if (garageRotationSlider && garageRotationValue) {
            garageRotationSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                garageRotationValue.textContent = value.toFixed(0) + '°';
                this.garageSettings.rotation = value;
                this.updateGarageTransform();
            });
        }
        
        if (shadowFloorYSlider && shadowFloorYValue) {
            shadowFloorYSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                shadowFloorYValue.textContent = value.toFixed(2) + 'm';
                this.garageSettings.shadowFloorY = value;
                this.updateGarageTransform();
            });
        }

        if (shadowFloorOpacitySlider && shadowFloorOpacityValue) {
            shadowFloorOpacitySlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                this.garageSettings.shadowFloorOpacity = value;
                shadowFloorOpacityValue.textContent = value.toFixed(2);
                this.applyShadowFloorSettings();
            });
        }

        if (shadowFloorVisibleToggle) {
            shadowFloorVisibleToggle.addEventListener('change', (e) => {
                this.garageSettings.shadowFloorVisible = e.target.checked;
                this.applyShadowFloorSettings();
            });
        }
        
        // リセットボタン
        const resetButton = document.getElementById('resetGarage');
        if (resetButton) {
            resetButton.addEventListener('click', () => {
                this.garageSettings = { ...ENVIRONMENTS[this.currentConfig.environment].transform };
                
                this.syncGarageSliders();

                // カメラFOVもリセット
                this.cameraSettings.fov = 30;
                this.camera.fov = 30;
                this.camera.updateProjectionMatrix();
                const cameraFOVSlider = document.getElementById('cameraFOV');
                const cameraFOVValue = document.getElementById('cameraFOVValue');
                if (cameraFOVSlider) cameraFOVSlider.value = 30;
                if (cameraFOVValue) cameraFOVValue.textContent = '30°';
                
                // カメラエディターのFOVもリセット
                const cameraFOVEditorSlider = document.getElementById('cameraFOVEditor');
                const cameraFOVEditorValue = document.getElementById('cameraFOVEditorValue');
                if (cameraFOVEditorSlider) cameraFOVEditorSlider.value = 30;
                if (cameraFOVEditorValue) cameraFOVEditorValue.textContent = '30°';
                
                this.updateGarageTransform();
                this.applyShadowFloorSettings();
            });
        }

        // 適用ボタン（モーダルを閉じる）
        const applyButton = document.getElementById('applyGarage');
        if (applyButton) {
            applyButton.addEventListener('click', () => {
                const modal = document.getElementById('garageModal');
                if (modal) {
                    modal.classList.remove('active');
                }
            });
        }
    }

    updateShadowFloorUI() {
        const shadowFloorYSlider = document.getElementById('shadowFloorY');
        const shadowFloorYValue = document.getElementById('shadowFloorYValue');
        const shadowFloorOpacitySlider = document.getElementById('shadowFloorOpacity');
        const shadowFloorOpacityValue = document.getElementById('shadowFloorOpacityValue');
        const shadowFloorVisibleToggle = document.getElementById('shadowFloorVisible');
        if (shadowFloorYSlider) shadowFloorYSlider.value = this.garageSettings.shadowFloorY;
        if (shadowFloorYValue) shadowFloorYValue.textContent = this.garageSettings.shadowFloorY.toFixed(2) + 'm';
        if (shadowFloorOpacitySlider) shadowFloorOpacitySlider.value = this.garageSettings.shadowFloorOpacity;
        if (shadowFloorOpacityValue) shadowFloorOpacityValue.textContent = this.garageSettings.shadowFloorOpacity.toFixed(2);
        if (shadowFloorVisibleToggle !== null) shadowFloorVisibleToggle.checked = this.garageSettings.shadowFloorVisible;
    }
    
    setupModalDragging() {
        const modal = document.getElementById('editorModal');
        const modalContent = modal?.querySelector('.modal-content');
        const modalHeader = modal?.querySelector('.modal-header');
        
        if (!modal || !modalContent || !modalHeader) return;
        
        let isDragging = false;
        let currentX;
        let currentY;
        let initialX;
        let initialY;
        let xOffset = 0;
        let yOffset = 0;
        
        function dragStart(e) {
            if (e.target.closest('.modal-close')) return;
            
            initialX = e.clientX - xOffset;
            initialY = e.clientY - yOffset;
            
            if (e.target === modalHeader || modalHeader.contains(e.target)) {
                isDragging = true;
            }
        }
        
        function dragEnd(e) {
            initialX = currentX;
            initialY = currentY;
            isDragging = false;
        }
        
        function drag(e) {
            if (e.preventDefault) {
                e.preventDefault();
            }
            
            if (!isDragging) return;
            
            currentX = e.clientX - initialX;
            currentY = e.clientY - initialY;
            
            xOffset = currentX;
            yOffset = currentY;
            
            modalContent.style.transform = `translate(${currentX}px, ${currentY}px)`;
        }
        
        modalHeader.addEventListener('mousedown', dragStart);
        document.addEventListener('mousemove', drag);
        document.addEventListener('mouseup', dragEnd);
        
        // モーダルが閉じられたときにリセット
        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
                    if (!modal.classList.contains('active')) {
                        xOffset = 0;
                        yOffset = 0;
                        modalContent.style.transform = '';
                    }
                }
            });
        });
        
        observer.observe(modal, { attributes: true });
    }
    
    setupCameraEditor() {
        const canvas = document.getElementById('cameraEditor2D');
        if (!canvas) return;
        
        this.cameraEditor = new CameraEditor2D(canvas, this);
        
        // スライダーのイベントリスナー
        const startHeightSlider = document.getElementById('cameraStartHeight');
        const startHeightValue = document.getElementById('startHeightValue');
        const endHeightSlider = document.getElementById('cameraEndHeight');
        const endHeightValue = document.getElementById('endHeightValue');
        const speedSlider = document.getElementById('cameraSpeed');
        const speedValue = document.getElementById('speedValue');
        
        if (startHeightSlider && startHeightValue) {
            startHeightSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                startHeightValue.textContent = value.toFixed(1) + 'm';
                if (this.cameraEditor) {
                    this.cameraEditor.cameraStartHeight = value;
                }
            });
        }
        
        if (endHeightSlider && endHeightValue) {
            endHeightSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                endHeightValue.textContent = value.toFixed(1) + 'm';
                if (this.cameraEditor) {
                    this.cameraEditor.cameraEndHeight = value;
                }
            });
        }
        
        if (speedSlider && speedValue) {
            speedSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                speedValue.textContent = value.toFixed(1) + 'x';
                if (this.cameraEditor) {
                    this.cameraEditor.animationSpeed = value;
                }
            });
        }
        
        // カメラエディターのFOVスライダー
        const cameraFOVEditorSlider = document.getElementById('cameraFOVEditor');
        const cameraFOVEditorValue = document.getElementById('cameraFOVEditorValue');
        
        if (cameraFOVEditorSlider && cameraFOVEditorValue) {
            // 現在のFOV値をセット
            cameraFOVEditorSlider.value = this.cameraSettings.fov;
            cameraFOVEditorValue.textContent = this.cameraSettings.fov + '°';
            
            cameraFOVEditorSlider.addEventListener('input', (e) => {
                const value = parseFloat(e.target.value);
                cameraFOVEditorValue.textContent = value.toFixed(0) + '°';
                this.cameraSettings.fov = value;
                this.camera.fov = value;
                this.camera.updateProjectionMatrix();
                
                // ガレージ設定モーダルのFOVスライダーも更新
                const cameraFOVSlider = document.getElementById('cameraFOV');
                const cameraFOVValue = document.getElementById('cameraFOVValue');
                if (cameraFOVSlider) cameraFOVSlider.value = value;
                if (cameraFOVValue) cameraFOVValue.textContent = value.toFixed(0) + '°';
            });
        }
        
        // ボタンのイベントリスナー
        const clearPathBtn = document.getElementById('clearPath');
        if (clearPathBtn) {
            clearPathBtn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.clearPath();
                }
            });
        }
        
        const previewPathBtn = document.getElementById('previewPath');
        if (previewPathBtn) {
            previewPathBtn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.previewPath();
                }
            });
        }
        
        const applyPathBtn = document.getElementById('applyPath');
        if (applyPathBtn) {
            applyPathBtn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.applyPath();
                }
            });
        }
        
        // プリセットボタン
        const preset1Btn = document.getElementById('preset1');
        if (preset1Btn) {
            preset1Btn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.loadPreset(1);
                }
            });
        }
        
        const preset2Btn = document.getElementById('preset2');
        if (preset2Btn) {
            preset2Btn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.loadPreset(2);
                }
            });
        }
        
        const preset3Btn = document.getElementById('preset3');
        if (preset3Btn) {
            preset3Btn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.loadPreset(3);
                }
            });
        }
        
        // プリセット保存ボタン
        const savePresetBtn = document.getElementById('savePreset');
        if (savePresetBtn) {
            savePresetBtn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.savePreset();
                }
            });
        }
        
        // 高さテストボタン
        const testLowHeightBtn = document.getElementById('testLowHeight');
        if (testLowHeightBtn) {
            testLowHeightBtn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.testLowHeight();
                }
            });
        }
        
        const testHighHeightBtn = document.getElementById('testHighHeight');
        if (testHighHeightBtn) {
            testHighHeightBtn.addEventListener('click', () => {
                if (this.cameraEditor) {
                    this.cameraEditor.testHighHeight();
                }
            });
        }
    }
    
    playMovie() {
        this.tween.cancel();
        this.moviePlaying = true;
        this.controls.enabled = false;
        this.controls.autoRotate = false;
        this.setMovieUI(true);
        document.querySelector('.configurator-container')?.classList.remove('open');
        this.movie.start(performance.now());
    }

    setMovieUI(playing) {
        for (const id of ['playMovie', 'playMovieTop']) document.getElementById(id)?.classList.toggle('playing', playing);
        document.querySelector('.movie-progress')?.classList.toggle('active', playing);
        document.getElementById('movieProgressTop')?.classList.toggle('active', playing);
        const text = document.querySelector('#playMovie .movie-text');
        if (text) text.textContent = playing ? 'ムービー停止' : 'ムービー再生';
    }

    /** ムービーを最初から再生しながら録画し、終わったら動画ファイルとして保存する */
    async recordMovie() {
        if (this.recorder) {
            this.recordCancelled = true;
            this.stopMovie();
            return;
        }
        if (this.moviePlaying) this.stopMovie();
        const button = document.getElementById('recordMovie');
        const label = button?.querySelector('.record-text');
        this.recordCancelled = false;
        try {
            this.recorder = new CanvasRecorder(this.renderer.domElement);
            const finished = new Promise(resolve => { this.onMovieStopped = resolve; });
            button?.classList.add('recording');
            if (label) label.textContent = '録画を中止';
            this.playMovie();
            this.recorder.start();
            await finished;
            const blob = await this.recorder.stop();
            if (this.recordCancelled) {
                this.showToast('録画を中止しました');
            } else {
                this.recorder.download(blob, `jaguar-${this.currentConfig.carModel}.${this.recorder.extension}`);
                this.showToast('動画を保存しました');
            }
        } catch (e) {
            console.error('Recording failed', e);
            this.showToast('録画に失敗しました');
            if (this.moviePlaying) this.stopMovie();
        } finally {
            this.recorder = null;
            this.onMovieStopped = null;
            button?.classList.remove('recording');
            if (label) label.textContent = '動画を保存';
        }
    }
    
    stopMovie() {
        if (!this.moviePlaying) return;
        this.moviePlaying = false;
        this.movie.stop();
        this.setMovieUI(false);
        this.controls.enabled = true;
        this.onMovieStopped?.();
        this.setCameraView('front', false);
    }
    
    
    
    // 線形補間
    lerp(start, end, t) {
        return start + (end - start) * t;
    }
    
    // イージング関数
    easeInOutCubic(t) {
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }
    
    
    previewCameraPath(pathConfig) {
        if (this.moviePlaying) {
            this.stopMovie();
        }
        
        // オービットコントロールを無効化
        this.controls.enabled = false;
        
        // プレビュー中フラグを設定
        this.cameraPreviewActive = true;
        
        const startTime = Date.now();
        const duration = pathConfig.duration || 3000;
        
        const animatePreview = () => {
            const elapsed = Date.now() - startTime;
            const t = Math.min(elapsed / duration, 1);
            
            // 補間タイプに応じた進行率を計算
            let progress = t;
            switch (pathConfig.interpolation) {
                case 'easeInOut':
                    progress = this.easeInOutCubic(t);
                    break;
                case 'easeIn':
                    progress = t * t;
                    break;
                case 'easeOut':
                    progress = 1 - (1 - t) * (1 - t);
                    break;
            }
            
            // カメラ位置を補間
            const x = this.lerp(pathConfig.start.x, pathConfig.end.x, progress);
            const y = this.lerp(pathConfig.start.y, pathConfig.end.y, progress); // 高さも補間
            const z = this.lerp(pathConfig.start.z, pathConfig.end.z, progress);
            
            // 詳細なデバッグログ
            if (t === 0 || Math.abs(t - 0.25) < 0.01 || Math.abs(t - 0.5) < 0.01 || Math.abs(t - 0.75) < 0.01 || Math.abs(t - 1) < 0.01) {
                log(`\n=== Camera Animation Debug t=${t.toFixed(2)} ===`);
                log(`Interpolated position: x=${x.toFixed(3)}, y=${y.toFixed(3)}, z=${z.toFixed(3)}`);
                log(`Start height: ${pathConfig.start.y}, End height: ${pathConfig.end.y}`);
                log(`Camera world position:`, this.camera.position.toArray().map(v => v.toFixed(3)));
                log(`Camera FOV: ${this.camera.fov}°`);
                log(`Camera near/far: ${this.camera.near}/${this.camera.far}`);
            }
            
            this.camera.position.set(x, y, z);
            
            
            // カメラの向きを設定
            switch (pathConfig.lookMode || 'lookAtCar') {
                case 'lookAtCar':
                    // 車の中心を見る
                    this.camera.lookAt(this.carBox.getCenter(new THREE.Vector3()));
                    break;
                case 'lookForward':
                    // 進行方向を見る
                    const dx = pathConfig.end.x - pathConfig.start.x;
                    const dz = pathConfig.end.z - pathConfig.start.z;
                    const length = Math.sqrt(dx * dx + dz * dz);
                    if (length > 0) {
                        const normalizedDx = dx / length;
                        const normalizedDz = dz / length;
                        const lookDistance = 5; // 前方を見る距離
                        this.camera.lookAt(
                            x + normalizedDx * lookDistance,
                            y,
                            z + normalizedDz * lookDistance
                        );
                    }
                    break;
                case 'parallel':
                    // 平行移動（前方固定）
                    this.camera.lookAt(x, y, z - 10);
                    break;
                case 'angle':
                    // 角度指定
                    if (pathConfig.angles) {
                        const panRad = (pathConfig.angles.pan * Math.PI) / 180;
                        const tiltRad = (pathConfig.angles.tilt * Math.PI) / 180;
                        const distance = 10;
                        
                        // カメラの向きを計算
                        const lookX = x + distance * Math.sin(panRad) * Math.cos(tiltRad);
                        const lookY = y + distance * Math.sin(tiltRad);
                        const lookZ = z - distance * Math.cos(panRad) * Math.cos(tiltRad);
                        
                        this.camera.lookAt(lookX, lookY, lookZ);
                    }
                    break;
            }
            
            if (t < 1) {
                requestAnimationFrame(animatePreview);
            } else {
                // アニメーション終了
                this.cameraPreviewActive = false;
                this.controls.enabled = true;
                this.setCameraView('front');
                if (this.cameraEditor) {
                    this.cameraEditor.draw(); // エディターを更新
                }
                log('\n=== Camera Animation Complete ===');
                log('Final camera position:', this.camera.position.toArray().map(v => v.toFixed(3)));
            }
        };
        
        animatePreview();
    }
    
}

const configurator = new CarConfigurator();
window.configurator = configurator;
