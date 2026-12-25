// マテリアル関連。GLB のマテリアル名をもとにパーツを分類し、写実的なPBR設定に置き換える。
import * as THREE from 'three';
import { FINISHES, WHEEL_FINISHES, GLASS_TINTS, INTERIORS, log } from './config.js';

/**
 * マテリアル名の接頭辞でパーツ種別を判定する。
 * 例: "PaintSeafrost.001" -> paint, "PaintedBlack.003" -> trim, "Window.002" -> glass
 */
const PART_RULES = [
    ['trim', n => n.startsWith('painted')],
    ['paint', n => n.startsWith('paint')],
    ['chrome', n => n.startsWith('chrome')],
    ['glass', n => n.startsWith('window') || n.startsWith('glass')],
    ['lens', n => n.startsWith('lens')],
    ['lights', n => n.startsWith('light')],
    ['rim', n => n.startsWith('rim')],
    ['tire', n => n.startsWith('tire') || n.startsWith('tyre')],
    ['brakes', n => n.startsWith('brake')],
    ['leather', n => n.startsWith('leather')],
    ['plastic', n => n.startsWith('plastic')],
    ['rubber', n => n.startsWith('rubber')],
    ['underside', n => n.startsWith('underside')],
    ['badge', n => n.includes('badg')],
    ['gold', n => n === 'gold' || n.startsWith('gold.')],
    ['pinstripe', n => n.startsWith('pinstripe')],
    ['details', n => n.includes('details')]
];

export function emptyParts() {
    const parts = { other: [] };
    for (const [key] of PART_RULES) parts[key] = [];
    return parts;
}

function partTypeFor(materialName) {
    const n = (materialName || '').toLowerCase();
    for (const [key, test] of PART_RULES) {
        if (test(n)) return key;
    }
    return 'other';
}

/**
 * メタリックフレーク。塗装の法線を細かい粒ごとに少しずつ傾け、光の当たり方で粒がきらめくようにする。
 * モデルのUVに頼らずワールド座標で粒を決め、画面上の粒の大きさがほぼ一定になるよう距離で切り替える。
 * クリアコートの法線は傾けないので、表面のつやは滑らかなまま残る。
 */
function installFlakes(material) {
    const uniforms = { flakeStrength: { value: 0 } };
    material.userData.flakes = uniforms;
    material.onBeforeCompile = (shader) => {
        shader.uniforms.flakeStrength = uniforms.flakeStrength;
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vFlakePos;')
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFlakePos = (modelMatrix * vec4(position, 1.0)).xyz;');
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
                varying vec3 vFlakePos;
                uniform float flakeStrength;
                vec3 flakeCell(vec3 p) {
                    p = fract(floor(p) * vec3(0.1031, 0.1030, 0.0973));
                    p += dot(p, p.yxz + 33.33);
                    return fract((p.xxy + p.yxx) * p.zyx) * 2.0 - 1.0;
                }`)
            .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
                if (flakeStrength > 0.0) {
                    float footprint = max(length(fwidth(vFlakePos)), 1e-6);
                    float level = max(log2(footprint * 1.3 / 0.0005), 0.0);
                    float base = floor(level);
                    vec3 n0 = flakeCell(vFlakePos / (0.0005 * exp2(base)) + 500.0);
                    vec3 n1 = flakeCell(vFlakePos / (0.0005 * exp2(base + 1.0)) + 500.0);
                    vec3 flake = mix(n0, n1, level - base);
                    normal = normalize(normal + flake * flakeStrength * exp2(-level * 1.5));
                }`)
            // 車体の下端は自分の影になった床を映すので、床に近いほど映り込みを弱める
            .replace('#include <aomap_fragment>', `#include <aomap_fragment>
                {
                    float nearFloor = mix(0.3, 1.0, smoothstep(0.08, 0.36, vFlakePos.y));
                    reflectedLight.indirectDiffuse *= nearFloor;
                    reflectedLight.indirectSpecular *= nearFloor;
                    #ifdef USE_CLEARCOAT
                        clearcoatSpecularIndirect *= nearFloor;
                    #endif
                }`);
    };
}

/** 塗装の仕上げをマテリアルに適用する */
export function applyFinish(material, finishId) {
    const f = FINISHES[finishId] || FINISHES.solid;
    material.metalness = f.metalness;
    material.roughness = f.roughness;
    material.clearcoat = f.clearcoat;
    material.clearcoatRoughness = f.clearcoatRoughness;
    material.iridescence = f.iridescence || 0;
    if (f.iridescence) {
        material.iridescenceIOR = f.iridescenceIOR || 1.3;
        material.iridescenceThicknessRange = [100, 400];
    }
    material.userData.flakes.flakeStrength.value = f.flakes;
    material.envMapIntensity = finishId === 'matte' ? 0.6 : 1.0;
    material.needsUpdate = true;
}

/** ボディ塗装用の MeshPhysicalMaterial を生成する */
export function createPaintMaterial(colorHex, finishId) {
    const mat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(colorHex),
        side: THREE.FrontSide
    });
    mat.name = 'CarPaint';
    installFlakes(mat);
    applyFinish(mat, finishId);
    return mat;
}

export function applyWheelFinish(materials, finishId) {
    const f = WHEEL_FINISHES[finishId] || WHEEL_FINISHES.silver;
    for (const mat of materials) {
        mat.color.set(f.color);
        mat.metalness = f.metalness;
        mat.roughness = f.roughness;
        mat.envMapIntensity = 1.4;
        mat.needsUpdate = true;
    }
}

export function applyGlassTint(materials, tintId) {
    const t = GLASS_TINTS[tintId] || GLASS_TINTS.clear;
    for (const mat of materials) {
        mat.color.set(t.color);
        mat.opacity = t.opacity;
        mat.needsUpdate = true;
    }
}

export function applyInterior(materials, id) {
    const t = INTERIORS[id] || INTERIORS.black;
    for (const mat of materials) mat.color.set(t.color);
}

/** 灯火類の点灯。レンズの写真テクスチャを発光色に使うので、前は白く、後ろは赤く光る */
export function applyLights(materials, on) {
    for (const mat of materials) {
        if (!mat.userData.lamp) {
            mat.userData.lamp = true;
            // 1枚の写真に全灯火が入っているため、色と前後で光り方を分ける（ウインカーは点灯しない）
            mat.onBeforeCompile = (shader) => {
                shader.vertexShader = shader.vertexShader
                    .replace('#include <common>', '#include <common>\nvarying float vLampZ;')
                    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLampZ = (modelMatrix * vec4(position, 1.0)).z;');
                shader.fragmentShader = shader.fragmentShader
                    .replace('#include <common>', '#include <common>\nvarying float vLampZ;')
                    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
                        {
                            vec3 e = totalEmissiveRadiance;
                            float peak = max(max(e.r, e.g), max(e.b, 1e-4));
                            float white = smoothstep(0.55, 0.85, e.b / peak) * step(vLampZ, 0.0);
                            float red = (1.0 - smoothstep(0.12, 0.3, e.g / peak)) * step(0.0, vLampZ);
                            totalEmissiveRadiance = e * white * vec3(2.6, 2.35, 1.9) + e * red * 1.6;
                        }`);
            };
        }
        mat.emissive.set(on ? 0xffffff : 0x000000);
        mat.emissiveMap = mat.map;
        mat.emissiveIntensity = on ? 2.4 : 0;
        mat.needsUpdate = true;
    }
}

function toPhysical(mat, overrides = {}) {
    const p = new THREE.MeshPhysicalMaterial();
    if (mat.color) p.color.copy(mat.color);
    p.map = mat.map || null;
    p.normalMap = mat.normalMap || null;
    p.emissive = mat.emissive ? mat.emissive.clone() : new THREE.Color(0);
    p.emissiveMap = mat.emissiveMap || null;
    p.emissiveIntensity = mat.emissiveIntensity ?? 1;
    p.alphaMap = mat.alphaMap || null;
    p.transparent = mat.transparent;
    p.opacity = mat.opacity;
    p.side = mat.side;
    p.metalness = mat.metalness ?? 0;
    p.roughness = mat.roughness ?? 0.5;
    p.name = mat.name;
    Object.assign(p, overrides);
    return p;
}

/**
 * 車両モデルを写実的なマテリアルに整える。
 * 元のマテリアルはキャッシュ元と共有されているため、必ず複製してから調整する。
 * @returns {{parts: object, materials: THREE.Material[]}} 分類済みパーツと生成したマテリアル
 */
export function prepareCarModel(root, options) {
    const { bodyColor, finish, wheels, glass, interior } = options;
    const parts = emptyParts();
    const created = [];
    const paintMaterial = createPaintMaterial(bodyColor, finish);
    created.push(paintMaterial);

    root.traverse((child) => {
        if (!child.isMesh) return;
        child.castShadow = true;
        child.receiveShadow = true;

        const sourceMats = Array.isArray(child.material) ? child.material : [child.material];
        const newMats = sourceMats.map((mat) => {
            const type = partTypeFor(mat.name);
            let out;
            switch (type) {
                case 'paint':
                    out = paintMaterial;
                    break;
                case 'trim':
                    out = toPhysical(mat, { metalness: 0.1, roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.15 });
                    break;
                case 'chrome':
                    out = toPhysical(mat, { metalness: 1.0, roughness: 0.07, envMapIntensity: 1.6 });
                    out.color.set('#e9ebee');
                    break;
                case 'gold':
                    out = toPhysical(mat, { metalness: 1.0, roughness: 0.18, envMapIntensity: 1.5 });
                    break;
                case 'glass':
                    // 反射を強くしすぎると窓が白く飛ぶため、環境の映り込みは控えめにする
                    out = toPhysical(mat, {
                        metalness: 0.25, roughness: 0.03, transparent: true, depthWrite: false,
                        envMapIntensity: 0.4, ior: 1.5, side: THREE.DoubleSide
                    });
                    break;
                case 'lens':
                    out = toPhysical(mat, { metalness: 0.0, roughness: 0.05, transparent: true, envMapIntensity: 1.5, clearcoat: 1.0 });
                    out.opacity = Math.min(mat.opacity ?? 1, 0.85);
                    break;
                case 'lights':
                    out = toPhysical(mat, { metalness: 0.9, roughness: 0.2, envMapIntensity: 1.4 });
                    break;
                case 'rim':
                    out = toPhysical(mat, { clearcoat: 0.8, clearcoatRoughness: 0.1 });
                    break;
                case 'tire':
                    out = toPhysical(mat, { metalness: 0.0, roughness: 0.88, envMapIntensity: 0.4 });
                    out.color.set('#161616');
                    break;
                case 'brakes':
                    out = toPhysical(mat, { metalness: 0.85, roughness: 0.45 });
                    break;
                // 車内は本来ボディに遮られて暗いが、面光源は影を落とさないため明るくなりすぎる。
                // 反射環境を弱め、色も暗めに補正して室内の暗さを再現する
                case 'leather':
                    out = toPhysical(mat, { metalness: 0.0, roughness: 0.55, sheen: 0.15, sheenRoughness: 0.9, envMapIntensity: 0.35 });
                    break;
                case 'plastic':
                    out = toPhysical(mat, { metalness: 0.0, roughness: 0.75, envMapIntensity: 0.12 });
                    out.color.multiplyScalar(0.4);
                    break;
                case 'rubber':
                    out = toPhysical(mat, { metalness: 0.0, roughness: 0.9, envMapIntensity: 0.3 });
                    break;
                case 'underside':
                    out = toPhysical(mat, { metalness: 0.2, roughness: 0.9, envMapIntensity: 0.2 });
                    break;
                default:
                    out = toPhysical(mat);
            }
            if (out !== paintMaterial) created.push(out);
            parts[type].push({ mesh: child, material: out });
            return out;
        });

        child.material = Array.isArray(child.material) ? newMats : newMats[0];
    });

    applyWheelFinish(parts.rim.map(p => p.material), wheels);
    applyGlassTint(parts.glass.map(p => p.material), glass);
    applyInterior(parts.leather.map(p => p.material), interior);

    log('Car parts classified:', Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.length])));
    return { parts, materials: created, paintMaterial };
}

/** 生成したマテリアルを解放する */
export function disposeMaterials(materials) {
    for (const m of materials) {
        m.dispose();
    }
}
