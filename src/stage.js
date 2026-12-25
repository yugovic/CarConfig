// 車を置く「ステージ」の表現。映り込み用の環境マップ、接地影、床への反射、灯火類をまとめる。
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

/** 縁がやわらかく落ちるソフトボックス用テクスチャ */
function softboxTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const img = g.createImageData(128, 128);
    const edge = (t) => THREE.MathUtils.smoothstep(Math.min(t, 1 - t), 0, 0.16);
    for (let y = 0; y < 128; y++) {
        for (let x = 0; x < 128; x++) {
            const v = 255 * edge((x + 0.5) / 128) * edge((y + 0.5) / 128);
            const i = (y * 128 + x) * 4;
            img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
    }
    g.putImageData(img, 0, 0);
    return new THREE.CanvasTexture(c);
}

/**
 * 映り込み用の環境マップを、いま表示している背景から生成する。
 * スタジオでは照明パネルだけ、ガレージでは実際の壁や天井も車体に映る。
 */
export class ReflectionEnvironment {
    constructor(renderer, scene) {
        this.renderer = renderer;
        this.scene = scene;
        this.cache = new Map();
        this.pmrem = new THREE.PMREMGenerator(renderer);
        this.rig = this.buildRig();
        this.rig.visible = false;
        scene.add(this.rig);
    }

    buildRig() {
        const rig = new THREE.Group();
        const tex = softboxTexture();
        const panel = (w, h, intensity, position, tint = 0xffffff) => {
            const mat = new THREE.MeshBasicMaterial({
                map: tex, side: THREE.DoubleSide, fog: false, toneMapped: false,
                transparent: true, blending: THREE.AdditiveBlending, depthWrite: false
            });
            mat.color.set(tint).multiplyScalar(intensity);
            mat.userData.base = mat.color.clone();
            const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
            m.position.set(...position);
            m.lookAt(0, 0.5, 0.5);
            rig.add(m);
            return m;
        };
        // 天井の長いライト。ボンネットからルーフへ走るハイライトになる
        const top = panel(1.5, 5.5, 4.5, [0, 3.4, 0.5]);
        top.rotation.set(Math.PI / 2, 0, 0);
        // 左右のストリップ。ドアのプレスラインを浮かび上がらせる
        panel(6.5, 0.75, 5, [-4.2, 2.1, 0.5], 0xf2f6ff);
        panel(6.5, 0.75, 5, [4.2, 2.1, 0.5], 0xfff6ea);
        // 前後の大きく弱い面
        panel(4.5, 1.6, 1.6, [0, 1.8, -5.2]);
        panel(4.5, 1.6, 1.6, [0, 1.8, 6.2]);
        return rig;
    }

    /** hidden: 撮影中に隠すオブジェクト（車、反射床など） */
    get(id, { rigIntensity = 1, ambient = 0.05, hidden = [], center }) {
        if (this.cache.has(id)) return this.cache.get(id).texture;
        const target = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
        const cube = new THREE.CubeCamera(0.05, 60, target);
        cube.position.copy(center);
        const previous = hidden.filter(Boolean).map(o => [o, o.visible]);
        const background = this.scene.background;
        previous.forEach(([o]) => { o.visible = false; });
        this.scene.background = new THREE.Color(ambient, ambient, ambient * 1.05);
        this.rig.visible = true;
        this.rig.children.forEach(m => m.material.color.copy(m.material.userData.base).multiplyScalar(rigIntensity));
        cube.update(this.renderer, this.scene);
        this.rig.visible = false;
        this.scene.background = background;
        previous.forEach(([o, v]) => { o.visible = v; });
        const rt = this.pmrem.fromCubemap(target.texture);
        target.dispose();
        this.cache.set(id, rt);
        return rt.texture;
    }
}

/**
 * 接地影。車を真下から深度撮影してぼかし、タイヤまわりと床下の濃い影を作る。
 * 車種を切り替えたときに1回だけ描くので、毎フレームの負荷はほぼない。
 */
export class ContactShadow {
    constructor(renderer, width = 2.6, depth = 4.2, height = 0.34) {
        this.renderer = renderer;
        const res = 512;
        this.target = new THREE.WebGLRenderTarget(res, res);
        this.blurTarget = new THREE.WebGLRenderTarget(res, res);
        this.group = new THREE.Group();

        this.plane = new THREE.Mesh(
            new THREE.PlaneGeometry(width, depth).rotateX(Math.PI / 2),
            new THREE.MeshBasicMaterial({ map: this.target.texture, transparent: true, depthWrite: false, opacity: 0.95, fog: false })
        );
        this.plane.renderOrder = 2;
        this.plane.scale.y = -1;
        this.group.add(this.plane);

        this.camera = new THREE.OrthographicCamera(-width / 2, width / 2, depth / 2, -depth / 2, 0, height);
        this.camera.rotation.x = Math.PI / 2;
        this.group.add(this.camera);

        this.depthMaterial = new THREE.MeshDepthMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        this.depthMaterial.onBeforeCompile = (s) => {
            s.fragmentShader = s.fragmentShader.replace(
                'gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );',
                'gl_FragColor = vec4( vec3( 0.0 ), pow( 1.0 - fragCoordZ, 0.7 ) );'
            );
        };
        const blur = (dir) => new THREE.ShaderMaterial({
            uniforms: { t: { value: null }, r: { value: 1 / res } },
            vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }',
            fragmentShader: `uniform sampler2D t; uniform float r; varying vec2 vUv;
                void main(){ vec4 s=vec4(0.); float w=0.;
                for(int i=-6;i<=6;i++){ float k=exp(-float(i*i)/14.); s+=texture2D(t,vUv+${dir}*float(i)*r)*k; w+=k; }
                gl_FragColor=s/w; }`,
            depthTest: false, depthWrite: false, blending: THREE.NoBlending
        });
        this.blurH = blur('vec2(1.,0.)');
        this.blurV = blur('vec2(0.,1.)');
        this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blurH);
        this.quad.frustumCulled = false;
        this.quadScene = new THREE.Scene();
        this.quadScene.add(this.quad);
    }

    pass(material, from, to, spread) {
        material.uniforms.t.value = from.texture;
        material.uniforms.r.value = spread / from.width;
        this.quad.material = material;
        this.renderer.setRenderTarget(to);
        this.renderer.clear();
        this.renderer.render(this.quadScene, this.camera);
    }

    update(car) {
        const { renderer } = this;
        const parent = car.parent;
        const scene = new THREE.Scene();
        scene.overrideMaterial = this.depthMaterial;
        scene.add(car);
        this.group.updateMatrixWorld(true);
        const alpha = renderer.getClearAlpha();
        const color = renderer.getClearColor(new THREE.Color());
        const autoUpdate = renderer.shadowMap.autoUpdate;
        renderer.shadowMap.autoUpdate = false;
        renderer.setClearColor(0x000000, 0);
        renderer.setRenderTarget(this.target);
        renderer.clear();
        renderer.render(scene, this.camera);
        for (const spread of [1.6, 0.7]) {
            this.pass(this.blurH, this.target, this.blurTarget, spread);
            this.pass(this.blurV, this.blurTarget, this.target, spread);
        }
        renderer.setRenderTarget(null);
        renderer.setClearColor(color, alpha);
        renderer.shadowMap.autoUpdate = autoUpdate;
        if (parent) parent.add(car);
    }
}

/** 磨いた床への映り込み。車の近くだけに出し、視線が浅いほど強くする */
export function createFloorReflection(center, size = 1024) {
    const mirror = new Reflector(new THREE.PlaneGeometry(9, 9), {
        textureWidth: size, textureHeight: size, clipBias: 0.001, multisample: 4,
        shader: {
            name: 'FloorReflection',
            uniforms: {
                color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
                strength: { value: 0.32 }, center: { value: new THREE.Vector2(center.x, center.z) }
            },
            vertexShader: `uniform mat4 textureMatrix; varying vec4 vUvP; varying vec3 vWorld;
                void main(){ vUvP=textureMatrix*vec4(position,1.); vec4 w=modelMatrix*vec4(position,1.); vWorld=w.xyz;
                gl_Position=projectionMatrix*viewMatrix*w; }`,
            fragmentShader: `uniform sampler2D tDiffuse; uniform float strength; uniform vec2 center;
                varying vec4 vUvP; varying vec3 vWorld;
                void main(){
                    vec2 uv=vUvP.xy/vUvP.w; vec3 c=vec3(0.); float w=0.;
                    for(int x=-2;x<=2;x++) for(int y=-3;y<=3;y++){
                        float k=exp(-float(x*x+y*y)/6.);
                        c+=min(texture2D(tDiffuse,uv+vec2(float(x)*.0011,float(y)*.0019)).rgb,vec3(4.))*k; w+=k; }
                    c/=w;
                    vec3 v=normalize(cameraPosition-vWorld);
                    float fres=mix(.22,1.,pow(1.-clamp(v.y,0.,1.),2.5));
                    vec2 d=(vWorld.xz-center)/vec2(2.6,3.4);
                    float fade=1.-smoothstep(.45,1.,length(d));
                    gl_FragColor=vec4(c*strength*fres*fade,1.);
                    #include <tonemapping_fragment>
                    #include <colorspace_fragment>
                }`
        }
    });
    mirror.material.transparent = true;
    mirror.material.blending = THREE.AdditiveBlending;
    mirror.material.depthWrite = false;
    mirror.rotation.x = -Math.PI / 2;
    mirror.position.set(center.x, 0.004, center.z);
    mirror.renderOrder = 3;

    // ポストプロセスは1フレームに何度もシーンを描くため、反射の撮影は1回に抑える
    const capture = mirror.onBeforeRender;
    mirror.needsCapture = true;
    mirror.hideWhileCapturing = [];
    mirror.onBeforeRender = (renderer, scene, camera) => {
        if (!mirror.needsCapture) return;
        mirror.needsCapture = false;
        const prev = mirror.hideWhileCapturing.map(o => [o, o.visible]);
        prev.forEach(([o]) => { o.visible = false; });
        capture(renderer, scene, camera);
        prev.forEach(([o, v]) => { o.visible = v; });
    };
    return mirror;
}

/**
 * ガレージのカットアウェイ。カメラが壁や天井の外に出たとき、手前側の壁だけを描かずに車を見せる。
 * 床は残す。
 */
export class Cutaway {
    constructor(inset = 0.36) {
        this.inset = inset;
        this.box = new THREE.Box3();
        this.model = null;
        const far = 1e4;
        this.open = new THREE.Vector4(-far, far, -far, far);
        this.uniforms = {
            cutXZ: { value: this.open.clone() },
            cutY: { value: new THREE.Vector2(far, 0.05) },
            cutNear: { value: new THREE.Vector3(0, 0, 0) } // xy: カメラの水平位置, z: この距離より手前を抜く
        };
    }

    install(material) {
        if (!material || material.userData.cutaway) return;
        material.userData.cutaway = true;
        material.onBeforeCompile = (shader) => {
            Object.assign(shader.uniforms, this.uniforms);
            shader.vertexShader = shader.vertexShader
                .replace('void main() {', 'varying vec3 vCutPos;\nvoid main() {')
                .replace('#include <project_vertex>', '#include <project_vertex>\nvCutPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
            shader.fragmentShader = shader.fragmentShader
                .replace('void main() {', `varying vec3 vCutPos; uniform vec4 cutXZ; uniform vec2 cutY; uniform vec3 cutNear;
                    void main() {
                        if (vCutPos.y > cutY.x || (vCutPos.y > cutY.y && (vCutPos.x < cutXZ.x || vCutPos.x > cutXZ.y || vCutPos.z < cutXZ.z || vCutPos.z > cutXZ.w))) discard;
                        if (vCutPos.y > cutY.y && distance(vCutPos.xz, cutNear.xy) < cutNear.z) discard;`);
        };
        material.needsUpdate = true;
    }

    /** 車より手前にある柱を抜く。clearance は車の中心からこの半径まで残す距離 */
    clearFront(camera, center, clearance = 1.5) {
        const { x, z } = camera.position;
        this.uniforms.cutNear.value.set(x, z, Math.max(0, Math.hypot(x - center.x, z - center.z) - clearance));
    }

    update(camera, model) {
        const { cutXZ, cutY, cutNear } = this.uniforms;
        cutNear.value.z = 0;
        cutXZ.value.copy(this.open);
        cutY.value.x = 1e4;
        if (!model) return;
        const { min, max } = this.box.setFromObject(model);
        const p = camera.position, i = this.inset;
        if (p.x < min.x + i) cutXZ.value.x = min.x + i;
        if (p.x > max.x - i) cutXZ.value.y = max.x - i;
        if (p.z < min.z + i) cutXZ.value.z = min.z + i;
        if (p.z > max.z - i) cutXZ.value.w = max.z - i;
        if (p.y > max.y - 0.3) cutY.value.x = max.y - 0.5;
    }
}

/** ヘッドライトの照射。灯体の発光は materials.js 側で行う */
export class Headlights {
    constructor(scene) {
        this.group = new THREE.Group();
        this.lamps = [-1, 1].map((side) => {
            const lamp = new THREE.SpotLight(0xfff0d8, 0, 9, 0.42, 0.75, 1.4);
            this.group.add(lamp, lamp.target);
            return { side, lamp };
        });
        this.on = false;
        scene.add(this.group);
    }

    /** 車体の外寸に合わせて位置を決める（車の前方は -Z） */
    fit(box) {
        const halfWidth = (box.max.x - box.min.x) * 0.34;
        const cx = (box.max.x + box.min.x) / 2;
        for (const { side, lamp } of this.lamps) {
            lamp.position.set(cx + side * halfWidth, 0.33, box.min.z - 0.02);
            lamp.target.position.set(cx + side * halfWidth * 1.15, 0.0, box.min.z - 2.6);
        }
    }

    set(on) {
        this.on = on;
        for (const { lamp } of this.lamps) lamp.intensity = on ? 34 : 0;
    }
}
