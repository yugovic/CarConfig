// シネマティックなカメラワーク。視点切り替えのトゥイーンと、ムービー再生のディレクターを提供する。
// どちらも時刻を受け取って状態を進めるだけで、requestAnimationFrame は呼ばない（描画ループは呼び出し側が持つ）。
import * as THREE from 'three';

const DEG = Math.PI / 180;

// 車体との最低距離と、地面からの最低高さ
const BODY_MARGIN = 0.12;
const MIN_HEIGHT = 0.12;

// 車のサイズが取れないときに使う概寸
const FALLBACK_BOX = new THREE.Box3(
    new THREE.Vector3(-0.54, 0, -0.76),
    new THREE.Vector3(0.54, 0.9, 1.8)
);

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = t => Math.min(Math.max(t, 0), 1);
const easeInOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeInOutSine = t => 0.5 - 0.5 * Math.cos(Math.PI * t);

function usableBox(box) {
    return box && box.isBox3 && !box.isEmpty() ? box : FALLBACK_BOX;
}

/** 箱の内側の点 origin から dir 方向へ進んだとき、箱を出るまでの距離（外側の点なら 0） */
function exitDistance(box, origin, dir) {
    if (!box.containsPoint(origin)) return 0;
    let distance = Infinity;
    for (const axis of ['x', 'y', 'z']) {
        if (Math.abs(dir[axis]) < 1e-6) continue;
        const wall = dir[axis] > 0 ? box.max[axis] : box.min[axis];
        distance = Math.min(distance, (wall - origin[axis]) / dir[axis]);
    }
    return Number.isFinite(distance) ? distance : 0;
}

/**
 * 視点をなめらかに切り替える。注視点まわりの球面座標で補間するので、車を回り込むように動く。
 * 途中で車体に近づく経路では、半径をふくらませて外側を通す。
 */
export class CameraTween {
    /** @param {{getCarBox?: () => THREE.Box3}} [options] 省略時は概寸の箱で車体を避ける */
    constructor(camera, controls, { getCarBox } = {}) {
        this.camera = camera;
        this.controls = controls;
        this.getCarBox = getCarBox;
        this.state = null;
        this._pivot = new THREE.Vector3();
        this._look = new THREE.Vector3();
        this._dir = new THREE.Vector3();
        this._spherical = new THREE.Spherical();
    }

    get active() {
        return this.state !== null;
    }

    to({ position, target, fov }, durationMs = 1100) {
        const { camera, controls } = this;
        const fromPivot = controls.target.clone();
        const fromOffset = camera.position.clone().sub(fromPivot);
        const from = new THREE.Spherical().setFromVector3(fromOffset);
        const to = new THREE.Spherical().setFromVector3(position.clone().sub(target));

        // 方位角は近いほうへ回る
        let deltaTheta = (to.theta - from.theta) % (Math.PI * 2);
        if (deltaTheta > Math.PI) deltaTheta -= Math.PI * 2;
        if (deltaTheta < -Math.PI) deltaTheta += Math.PI * 2;

        // ムービー直後などカメラが注視点を向いていない場合は、今の向きから補間して視線の飛びを防ぐ
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        const toPivot = fromOffset.clone().negate().normalize();
        const facing = forward.dot(toPivot);
        const fromLook = facing > 0 && facing < 0.99999
            ? camera.position.clone().addScaledVector(forward, from.radius)
            : fromPivot.clone();

        const box = usableBox(this.getCarBox?.()).clone().expandByScalar(BODY_MARGIN);
        this.state = {
            startTime: null, // 最初の update で確定させ、呼び出し側の時計に合わせる
            duration: Math.max(durationMs, 0),
            from, to, deltaTheta, fromPivot, fromLook, box,
            endPosition: position.clone(),
            endTarget: target.clone(),
            fromFov: camera.fov,
            toFov: fov ?? null,
            minY: Math.min(camera.position.y, position.y, MIN_HEIGHT),
            // 車内視点など、端点そのものが箱の中にあるときは回避しない
            avoid: !box.containsPoint(camera.position) && !box.containsPoint(position),
            bulge: 0
        };
        if (this.state.avoid) this.state.bulge = this._measureBulge();
        return this;
    }

    /** 経路を先に調べ、車体を避けるのに必要な半径のふくらみを求める */
    _measureBulge() {
        let bulge = 0;
        for (let i = 1; i < 32; i++) {
            const k = i / 32;
            const radius = this._sample(k);
            const needed = exitDistance(this.state.box, this._pivot, this._dir) - radius;
            if (needed > 0) bulge = Math.max(bulge, needed / Math.sin(Math.PI * k));
        }
        return Math.min(bulge, 1.5);
    }

    /** 進行率 k での注視中心と方向を作業用ベクトルに書き、半径を返す */
    _sample(k) {
        const s = this.state;
        this._pivot.lerpVectors(s.fromPivot, s.endTarget, k);
        this._spherical.set(1, lerp(s.from.phi, s.to.phi, k), s.from.theta + s.deltaTheta * k).makeSafe();
        this._dir.setFromSpherical(this._spherical);
        return lerp(s.from.radius, s.to.radius, k);
    }

    /** 動作中なら true。最後のフレームも true を返し、その次から false になる */
    update(now = performance.now()) {
        const s = this.state;
        if (!s) return false;
        if (s.startTime === null) s.startTime = now;

        const { camera, controls } = this;
        const t = s.duration > 0 ? clamp01((now - s.startTime) / s.duration) : 1;
        const k = easeInOutSine(t); // 大きく回り込むときも速くなりすぎないよう、緩やかなカーブにする

        if (t >= 1) {
            camera.position.copy(s.endPosition);
            this._look.copy(s.endTarget);
            this.state = null;
        } else {
            let radius = this._sample(k);
            if (s.avoid) {
                radius = Math.max(
                    radius + s.bulge * Math.sin(Math.PI * k),
                    exitDistance(s.box, this._pivot, this._dir)
                );
            }
            camera.position.copy(this._pivot).addScaledVector(this._dir, radius);
            camera.position.y = Math.max(camera.position.y, s.minY);
            this._look.lerpVectors(s.fromLook, s.endTarget, k);
        }

        if (s.toFov !== null) {
            camera.fov = lerp(s.fromFov, s.toFov, k);
            camera.updateProjectionMatrix();
        }
        controls.target.copy(this._look);
        camera.lookAt(this._look);
        return true;
    }

    /** その場で止める（カメラは現在の位置のまま） */
    cancel() {
        this.state = null;
    }
}

/**
 * 車の箱を基準にした点。
 * x, z は箱の中心を0・端を±1、y は底面を0・上端を1とする割合で、offset はそこからのメートル単位のずれ。
 * 車の前は -Z なので、z = -1 がノーズ、z = 1 がテール。
 */
const at = (x, y, z, offset = [0, 0, 0]) => ({ ratio: [x, y, z], offset });

/**
 * 内蔵ショット。position と look はそれぞれ2点なら直線、3点以上なら Catmull-Rom で補間する。
 */
export const CINEMATIC_SHOTS = {
    // 低い位置から、フロント斜めへゆっくり寄る
    frontPushIn: {
        name: 'フロント・プッシュイン',
        duration: 3200,
        position: [at(1, 0, -1, [1.05, 0.26, -1.55]), at(1, 0, -1, [0.62, 0.34, -1.0])],
        look: [at(0.1, 0.42, -0.5), at(0.1, 0.42, -0.6)],
        fov: [32, 29]
    },
    // 前輪から後輪へ、ボディすれすれを横移動する
    flankTracking: {
        name: 'フランク・トラッキング',
        duration: 2900,
        position: [
            at(1, 0, -0.75, [0.62, 0.24, 0]),
            at(1, 0, 0.05, [0.5, 0.28, 0]),
            at(1, 0, 0.85, [0.62, 0.34, 0])
        ],
        look: [at(0.9, 0.3, -0.85), at(0.9, 0.34, -0.2), at(0.9, 0.36, 0.55)],
        fov: [40, 38]
    },
    // グリルとヘッドライトの寄り。わずかに横へ流す
    grilleDrift: {
        name: 'グリル・クローズアップ',
        duration: 2800,
        position: [at(-0.95, 0.46, -1, [0, 0, -0.62]), at(-0.1, 0.4, -1, [0, 0, -0.68])],
        look: [at(-0.5, 0.42, -0.95), at(-0.2, 0.4, -0.95)],
        fov: [36, 33]
    },
    // リア斜めから上昇する
    rearCrane: {
        name: 'リア・クレーン',
        duration: 3000,
        position: [
            at(-1, 0, 1, [-0.72, 0.24, 1.0]),
            at(-1, 0, 1, [-0.68, 0.62, 1.05]),
            at(-1, 0, 1, [-0.5, 1.22, 0.95])
        ],
        look: [at(0, 0.42, 0.45), at(0, 0.45, 0.2)],
        fov: [34, 36]
    },
    // 引きの周回で締める。最後は初期視点に近い左前で終わる
    closingOrbit: {
        name: 'クロージング・オービット',
        duration: 3800,
        position: [
            at(0, 0, 0, [1.78, 0.75, -2.54]),
            at(0, 0, 0, [0.54, 0.82, -3.05]),
            at(0, 0, 0, [-0.8, 0.92, -2.99]),
            at(0, 0, 0, [-2.07, 1.05, -2.3])
        ],
        look: [at(0, 0.42, -0.1), at(0, 0.45, 0)],
        fov: [32, 34]
    }
};

// 上映順。数値はユーザーが編集できるプリセットの番号
const SEQUENCE = ['frontPushIn', 1, 'flankTracking', 2, 'rearCrane', 3, 'grilleDrift', 'closingOrbit'];
const PRESET_DURATION = 4000;
const FADE_MS = 250;
const MAX_PORTRAIT_FOV = 60;

function resolvePoint({ ratio, offset }, box) {
    return new THREE.Vector3(
        lerp(box.min.x, box.max.x, (ratio[0] + 1) / 2) + offset[0],
        lerp(box.min.y, box.max.y, ratio[1]) + offset[1],
        lerp(box.min.z, box.max.z, (ratio[2] + 1) / 2) + offset[2]
    );
}

/** 点列を (t, out) => out の補間関数にする */
function makePath(points, box) {
    const resolved = points.map(p => resolvePoint(p, box));
    if (resolved.length === 2) return (t, out) => out.lerpVectors(resolved[0], resolved[1], t);
    const curve = new THREE.CatmullRomCurve3(resolved, false, 'centripetal');
    return (t, out) => curve.getPointAt(t, out);
}

/** 縦長画面では画角を広げ、正方形画面と同じ横幅が写るようにする */
function fitFov(fov, aspect) {
    if (!(aspect > 0) || aspect >= 1) return fov;
    const widened = 2 * Math.atan(Math.tan(fov * DEG / 2) / aspect) / DEG;
    return Math.max(fov, Math.min(widened, MAX_PORTRAIT_FOV));
}

const isPlayablePreset = p => Boolean(p && p.startPoint && p.endPoint);

/**
 * ムービーの進行役。内蔵ショットとユーザーのプリセットを交互に再生する。
 * onEnd は最後まで再生したときだけ呼ぶ（stop() による中断では呼ばない）。
 */
export class MovieDirector {
    constructor({ camera, getPresets, getCarBox, onProgress, onEnd, onFade }) {
        this.camera = camera;
        this.getPresets = getPresets;
        this.getCarBox = getCarBox;
        this.onProgress = onProgress;
        this.onEnd = onEnd;
        this.onFade = onFade;

        this.playing = false;
        this.duration = 0;
        this.shots = [];
        this._look = new THREE.Vector3();
        this._buildShots();
    }

    _buildShots() {
        const box = usableBox(this.getCarBox?.()).clone();
        const presets = this.getPresets?.() ?? {};
        this._bodyBox = box.clone().expandByScalar(BODY_MARGIN);
        this.shots = [];
        let start = 0;
        for (const entry of SEQUENCE) {
            let shot;
            if (typeof entry === 'number') {
                const preset = presets[entry];
                // 始点・終点が未設定のプリセットは飛ばす
                if (!isPlayablePreset(preset)) continue;
                shot = { type: 'preset', slot: entry, preset, name: preset.name, duration: PRESET_DURATION };
            } else {
                const def = CINEMATIC_SHOTS[entry];
                shot = {
                    type: 'cinematic', name: def.name, duration: def.duration, fov: def.fov,
                    position: makePath(def.position, box), look: makePath(def.look, box)
                };
            }
            shot.start = start;
            start += shot.duration;
            this.shots.push(shot);
        }
        this.duration = start;
    }

    /** now は update と同じ時計（ミリ秒）で渡す */
    start(now = performance.now()) {
        if (!this.playing) this._baseFov = this.camera.fov;
        this._buildShots();
        this._startTime = now;
        this.playing = true;
        this.update(now);
    }

    /** 中断する。画角と暗転だけを戻し、カメラの位置は呼び出し側に任せる */
    stop() {
        if (!this.playing) return;
        this.playing = false;
        this._setFov(this._baseFov);
        this.onFade?.(0);
    }

    /** 再生中なら true */
    update(now = performance.now()) {
        if (!this.playing) return false;
        const elapsed = Math.max(now - this._startTime, 0);
        if (elapsed >= this.duration) {
            this.onProgress?.(1);
            this.stop();
            this.onEnd?.();
            return false;
        }

        const shot = this.shots.find(s => elapsed < s.start + s.duration);
        const local = elapsed - shot.start;
        this.applyShot(shot, local / shot.duration);

        // ショットの両端で暗転させ、切り替わりの瞬間を真っ黒にする
        const edge = Math.min(local, shot.duration - local);
        this.onFade?.(1 - easeInOutSine(clamp01(edge / FADE_MS)));
        this.onProgress?.(elapsed / this.duration);
        return this.playing;
    }

    /** 1ショット分の姿勢をカメラに反映する */
    applyShot(shot, progress) {
        if (shot.type === 'preset') {
            // 再生中にエディターで編集された内容もそのまま反映する
            const current = this.getPresets?.()?.[shot.slot];
            this._applyPreset(isPlayablePreset(current) ? current : shot.preset, progress);
            return;
        }
        const k = easeInOutSine(clamp01(progress));
        shot.position(k, this.camera.position);
        this._keepOutside(this.camera.position);
        this.camera.lookAt(shot.look(k, this._look));
        this._setFov(fitFov(lerp(shot.fov[0], shot.fov[1], k), this.camera.aspect));
    }

    /** ユーザーのプリセット。補間と向きの計算は main.js の applyPresetAnimation と同じ */
    _applyPreset(preset, progress) {
        const { camera } = this;
        let k = progress;
        switch (preset.interpolationType) {
            case 'easeInOut': k = easeInOutCubic(progress); break;
            case 'easeIn': k = progress * progress; break;
            case 'easeOut': k = 1 - (1 - progress) * (1 - progress); break;
        }

        const x = lerp(preset.startPoint.x, preset.endPoint.x, k);
        const y = lerp(preset.cameraStartHeight, preset.cameraEndHeight, k);
        const z = lerp(preset.startPoint.z, preset.endPoint.z, k);
        camera.position.set(x, y, z);
        this._setFov(fitFov(preset.fov ?? this._baseFov ?? camera.fov, camera.aspect));

        switch (preset.cameraLookMode) {
            case 'lookForward': {
                // 進行方向を見る（始点と終点が同じなら向きを変えない）
                const dx = preset.endPoint.x - preset.startPoint.x;
                const dz = preset.endPoint.z - preset.startPoint.z;
                const length = Math.hypot(dx, dz);
                if (length > 0) camera.lookAt(x + (dx / length) * 5, y, z + (dz / length) * 5);
                break;
            }
            case 'parallel':
                camera.lookAt(x, y, z - 10);
                break;
            case 'angle': {
                const pan = preset.cameraPan * DEG;
                const tilt = preset.cameraTilt * DEG;
                camera.lookAt(
                    x + 10 * Math.sin(pan) * Math.cos(tilt),
                    y + 10 * Math.sin(tilt),
                    z - 10 * Math.cos(pan) * Math.cos(tilt)
                );
                break;
            }
            case 'lookAtCar':
            default:
                camera.lookAt(0, 0.5, 0);
                break;
        }
    }

    /** 車体の箱に入り込んだ場合の保険。いちばん近い側面から外へ押し出す */
    _keepOutside(position) {
        position.y = Math.max(position.y, MIN_HEIGHT);
        const { min, max } = this._bodyBox;
        if (!this._bodyBox.containsPoint(position)) return;
        const exits = [
            ['x', min.x], ['x', max.x], ['y', max.y], ['z', min.z], ['z', max.z]
        ].sort((a, b) => Math.abs(position[a[0]] - a[1]) - Math.abs(position[b[0]] - b[1]));
        position[exits[0][0]] = exits[0][1];
    }

    _setFov(fov) {
        if (!Number.isFinite(fov) || this.camera.fov === fov) return;
        this.camera.fov = fov;
        this.camera.updateProjectionMatrix();
    }
}
