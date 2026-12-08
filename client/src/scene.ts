// Everything drawn on screen: the fixed isometric camera, the map, characters and effects.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { ISO_PITCH, ISO_YAW, type MapDef } from '../../shared/src/index.ts';
import { MAP_ART, MODEL_URLS } from './art.ts';

export type ModelKind = keyof typeof MODEL_URLS;

const VIEW_HEIGHT = 13; // world units visible from top to bottom of the screen
const TILE_PX = 32;

interface Ent {
  group: THREE.Group;
  pivot: THREE.Group; // turns to face the walking direction
  pose: THREE.Group; // code-driven motion: bob, lean, lunge, flinch
  body: THREE.Object3D;
  kind: ModelKind;
  height: number;
  self: boolean;
  mats: THREE.Material[]; // this character's own copies, so a hit flash lights only it
  lx: number;
  lz: number;
  walkAmt: number;
  phase: number;
  atk: number; // seconds into each motion; Infinity = not playing
  hit: number;
  cast: number;
  hpFill: THREE.Sprite;
  weapon?: THREE.Group;
  tx: number;
  tz: number;
  mixer?: THREE.AnimationMixer;
  idle?: THREE.AnimationAction;
  walk?: THREE.AnimationAction;
  moving: boolean;
}

interface Fx { obj: THREE.Object3D; age: number; ttl: number; step: (k: number, obj: THREE.Object3D) => void; end?: () => void }

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder); // files from `npm run optimize` are meshopt-compressed
const textures = new THREE.TextureLoader();
const models = new Map<ModelKind, Promise<{ scene: THREE.Object3D; clips: THREE.AnimationClip[] } | null>>();

const ATK_S = 0.34, HIT_S = 0.28, CAST_S = 0.5;
// [outline colour, colour of the shape shown through walls, outline thickness in world units]
const LOOKS = { self: [0xd8f0ff, 0x4da3ff, 0.035], player: [0x9a8cff, 0x5a4cc0, 0.025], mob: [0x5a0d1c, 0x8a2a3a, 0.02] } as const;

const shared = new Map<string, THREE.Material>();
/** Outline: the mesh again, pushed out along its normals and showing only its back faces. */
function outlineMaterial(color: number, t: number): THREE.Material {
  const key = `o${color}:${t.toFixed(4)}`;
  let m = shared.get(key);
  if (!m) {
    // Pushed back in depth so it shows around the body only, not along creases inside it.
    m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4000 });
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\ntransformed += normalize(normal) * ${t.toFixed(4)};`);
    };
    m.customProgramCacheKey = () => key;
    shared.set(key, m);
  }
  return m;
}
/** Flat shape drawn only where something nearer (a wall) covers the character. */
function ghostMaterial(color: number): THREE.Material {
  const key = `g${color}`;
  let m = shared.get(key);
  if (!m) {
    // Half see-through. The stencil lets each pixel be tinted once, however many faces overlap there.
    m = new THREE.MeshBasicMaterial({
      color, opacity: 0.5, blending: THREE.CustomBlending, depthFunc: THREE.GreaterDepth, depthWrite: false,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
    });
    shared.set(key, m);
  }
  return m;
}

export interface SheetDef { url: string; frames: number; columns: number; frameW: number; frameH: number; fps: number }
export const SHEETS = {
  // explosions/plasma-explosion from pixelfx, recoloured violet. The outer ring is about 0.42 of the frame width.
  shadowBurst: { url: '/fx/shadow_burst.webp', frames: 52, columns: 7, frameW: 224, frameH: 200, fps: 30 },
} satisfies Record<string, SheetDef>;

const sheets = new Map<string, THREE.Texture>();
function sheetTexture(sheet: SheetDef): THREE.Texture {
  let tex = sheets.get(sheet.url);
  if (!tex) {
    tex = textures.load(sheet.url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = tex.minFilter = THREE.NearestFilter; // keep the pixels crisp
    tex.generateMipmaps = false;
    sheets.set(sheet.url, tex);
  }
  return tex;
}

/** Resolves to null when the file is missing, so callers keep the placeholder shape. */
function loadModel(kind: ModelKind) {
  if (!models.has(kind)) {
    models.set(kind, loader.loadAsync(MODEL_URLS[kind]).then((g) => ({ scene: g.scene, clips: g.animations }), () => null));
  }
  return models.get(kind)!;
}

function textSprite(text: string, color: string, height: number): THREE.Sprite {
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = '600 40px system-ui, "Noto Sans Thai", sans-serif';
  g.font = font;
  c.width = Math.ceil(g.measureText(text).width) + 16;
  c.height = 56;
  g.font = font;
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,.85)';
  g.strokeText(text, 8, 28);
  g.fillStyle = color;
  g.fillText(text, 8, 28);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set((height * c.width) / c.height, height, 1);
  s.renderOrder = 10;
  return s;
}

function flatSprite(color: number, w: number, h: number): THREE.Sprite {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ color, depthTest: false }));
  s.scale.set(w, h, 1);
  s.renderOrder = 9;
  return s;
}

function drawGrid(map: MapDef, debug: boolean, guide = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = map.w * TILE_PX;
  c.height = map.h * TILE_PX;
  const g = c.getContext('2d')!;
  const floor = guide ? ['#d9d9d9', '#cfcfcf'] : map.safe ? ['#2b2d3a', '#30323f'] : ['#1d1830', '#221c38'];
  map.rows.forEach((row, z) => [...row].forEach((ch, x) => {
    if (debug) {
      if (ch !== '#') return;
      g.fillStyle = 'rgba(255,60,60,.45)';
    } else if (ch === 'G' || ch === 'X') g.fillStyle = '#7a4dff';
    else g.fillStyle = ch === '#' ? (guide ? '#6b6b6b' : '#0d0b18') : floor[(x + z) % 2];
    g.fillRect(x * TILE_PX, z * TILE_PX, TILE_PX, TILE_PX);
  }));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

export class World {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.OrthographicCamera();
  private mapGroup = new THREE.Group();
  private debugGrid?: THREE.Mesh;
  private ents = new Map<string, Ent>();
  private fx: Fx[] = [];
  private time = 0;
  private focus = new THREE.Vector3();
  private ring: THREE.Mesh;
  // Camera axes in world space; fixed because the camera never rotates.
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();
  private fwd = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene.background = new THREE.Color(0x0b0a14);
    this.scene.add(new THREE.HemisphereLight(0xe6e2ff, 0x4a4470, 1.8));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(-3, 8, 5);
    this.scene.add(sun, this.mapGroup);

    this.camera.position.set(Math.sin(ISO_YAW) * Math.cos(ISO_PITCH), Math.sin(ISO_PITCH), Math.cos(ISO_YAW) * Math.cos(ISO_PITCH)).multiplyScalar(60);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.right.setFromMatrixColumn(this.camera.matrixWorld, 0);
    this.up.setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.fwd.setFromMatrixColumn(this.camera.matrixWorld, 2).negate();

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.7, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff5c7a, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.ring.visible = false;
    this.scene.add(this.ring);

    Object.values(SHEETS).forEach(sheetTexture); // start downloading effect sheets
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  private resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    const halfH = VIEW_HEIGHT / 2, halfW = (halfH * w) / h;
    Object.assign(this.camera, { left: -halfW, right: halfW, top: halfH, bottom: -halfH, near: 0.1, far: 200 });
    this.camera.updateProjectionMatrix();
  }

  // ---------- map ----------

  /**
   * Dev tool: draws the whole map in plain colours as a layout guide for painting background art,
   * and returns the picture plus the numbers that place a picture of this framing in MAP_ART.
   */
  renderGuide(map: MapDef, ppu: number) {
    const wallH = 1.4;
    this.loadMap(map, true);
    this.scene.background = new THREE.Color(0xffffff);
    const xs: number[] = [], ys: number[] = [];
    for (const x of [0, map.w]) for (const z of [0, map.h]) for (const y of [0, wallH]) {
      const p = new THREE.Vector3(x, y, z);
      xs.push(p.dot(this.right));
      ys.push(p.dot(this.up));
    }
    const pad = 0.5;
    const minX = Math.min(...xs) - pad, maxX = Math.max(...xs) + pad, minY = Math.min(...ys) - pad, maxY = Math.max(...ys) + pad;
    const w = Math.round((maxX - minX) * ppu), h = Math.round((maxY - minY) * ppu);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    Object.assign(this.camera, { left: minX, right: maxX, top: maxY, bottom: minY });
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.fwd).multiplyScalar(-60);
    this.renderer.render(this.scene, this.camera);
    return { png: this.renderer.domElement.toDataURL('image/png'), width: w, height: h, pixelsPerUnit: ppu, originX: -minX * ppu, originY: maxY * ppu };
  }

  loadMap(map: MapDef, guide = false) {
    this.mapGroup.clear();
    this.ids().forEach((id) => this.remove(id));
    this.fx.forEach((f) => this.scene.remove(f.obj));
    this.fx = [];
    this.ring.visible = false;

    const flat = (tex: THREE.Texture, y: number, opts: THREE.MeshBasicMaterialParameters = {}) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(map.w, map.h).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, ...opts }));
      m.position.set(map.w / 2, y, map.h / 2);
      return m;
    };
    // Collision overlay for lining art up with the walkable grid. Toggle with the G key.
    this.debugGrid = flat(drawGrid(map, true), 0.02, { transparent: true, depthTest: false });
    this.debugGrid.visible = false;
    this.mapGroup.add(this.debugGrid);

    const cells: [number, number][] = [];
    map.rows.forEach((row, z) => [...row].forEach((ch, x) => ch === '#' && cells.push([x, z])));
    const wallBlocks = (h: number, material: THREE.Material) => {
      const walls = new THREE.InstancedMesh(new THREE.BoxGeometry(1, h, 1), material, cells.length);
      const m4 = new THREE.Matrix4();
      cells.forEach(([x, z], i) => walls.setMatrixAt(i, m4.makeTranslation(x + 0.5, h / 2, z + 0.5)));
      return walls;
    };

    const art = guide ? undefined : MAP_ART[map.id];
    if (art) {
      this.scene.background = new THREE.Color(0x000000);
      textures.load(art.background, (tex) => this.mapGroup.add(this.backgroundQuad(tex, art.pixelsPerUnit, art.originX, art.originY)));
      art.occluders?.forEach((o) => textures.load(o.image, (tex) => this.mapGroup.add(this.occluder(tex, art.pixelsPerUnit, o.x, o.z))));
      // The walls are only paint, so draw invisible blocks where they stand: they write depth but no colour,
      // which hides whatever part of a character is behind a wall.
      const hidden = wallBlocks(art.wallHeight ?? 1.4, new THREE.MeshBasicMaterial({ colorWrite: false }));
      hidden.renderOrder = -1;
      this.mapGroup.add(hidden);
      return;
    }

    // Placeholder look: checkered floor and plain blocks for walls.
    this.scene.background = new THREE.Color(0x0b0a14);
    this.mapGroup.add(flat(drawGrid(map, false, guide), 0));
    const wallH = guide ? 1.4 : map.safe ? 2.4 : 1.4;
    const walls = wallBlocks(wallH, new THREE.MeshToonMaterial({ color: guide ? 0x6b6b6b : map.safe ? 0x4a4f6a : 0x3a2d5c }));
    walls.renderOrder = -1; // before the through-wall shapes of characters
    this.mapGroup.add(walls);
  }

  toggleDebugGrid() {
    if (this.debugGrid) this.debugGrid.visible = !this.debugGrid.visible;
  }

  /** Floor point that appears at a picture pixel, given where tile (0,0) is in the picture. */
  private pixelToFloor(px: number, py: number, ppu: number, ox: number, oy: number): THREE.Vector3 {
    const sx = (px - ox) / ppu, sy = -(py - oy) / ppu;
    const t = -(sy * this.up.y) / this.fwd.y; // slide along the view direction until y = 0
    return new THREE.Vector3().addScaledVector(this.right, sx).addScaledVector(this.up, sy).addScaledVector(this.fwd, t);
  }

  /** Lays a pre-painted picture on the floor so that, seen through this camera, it looks exactly like the picture. */
  private backgroundQuad(tex: THREE.Texture, ppu: number, ox: number, oy: number): THREE.Mesh {
    tex.colorSpace = THREE.SRGBColorSpace;
    const { width: w, height: h } = tex.image as HTMLImageElement;
    const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => this.pixelToFloor(x, y, ppu, ox, oy));
    const geo = new THREE.BufferGeometry().setFromPoints(corners);
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 1, 0], 2));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    // Drawn first and without depth, so the invisible wall blocks never hide the picture itself.
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, depthTest: false, depthWrite: false }));
    mesh.renderOrder = -2;
    return mesh;
  }

  /** An upright cut-out standing at (x,z); the depth buffer then hides characters that walk behind it. */
  private occluder(tex: THREE.Texture, ppu: number, x: number, z: number): THREE.Mesh {
    tex.colorSpace = THREE.SRGBColorSpace;
    const { width: w, height: h } = tex.image as HTMLImageElement;
    const worldH = h / ppu / Math.cos(ISO_PITCH); // undo the camera's vertical squash
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w / ppu, worldH), new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.5 }));
    m.position.set(x, worldH / 2, z);
    m.rotation.y = ISO_YAW;
    return m;
  }

  // ---------- characters ----------

  has(id: string) {
    return this.ents.has(id);
  }

  ids() {
    return [...this.ents.keys()];
  }

  add(id: string, kind: ModelKind, label: string, color: number, height: number, x: number, z: number, self = false) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const shadow = new THREE.Mesh(new THREE.CircleGeometry(height * 0.28, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.35 }));
    shadow.position.y = 0.01;

    // Placeholder: a capsule with a visor so facing is visible.
    const r = height * 0.2;
    const body = new THREE.Group();
    const capsule = new THREE.Mesh(new THREE.CapsuleGeometry(r, height - 2 * r, 4, 12), new THREE.MeshToonMaterial({ color }));
    capsule.position.y = height / 2;
    const visor = new THREE.Mesh(new THREE.BoxGeometry(r * 1.2, r * 0.4, r * 0.5), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    visor.position.set(0, height * 0.78, r * 0.9);
    body.add(capsule, visor);

    const name = textSprite(label, kind === 'player' ? '#e9e6ff' : '#ffb0b0', 0.42);
    name.position.y = height + 0.55;
    const hpBack = flatSprite(0x1c1938, 1.04, 0.13);
    hpBack.position.y = height + 0.25;
    const hpFill = flatSprite(kind === 'player' ? 0x5cff9d : 0xff5c7a, 1, 0.09);
    hpFill.center.set(0, 0.5);
    hpFill.position.set(0, height + 0.25, 0);
    hpFill.renderOrder = 10;

    const pose = new THREE.Group().add(body);
    const pivot = new THREE.Group().add(pose);
    group.add(shadow, pivot, name, hpBack, hpFill);
    this.scene.add(group);
    const ent: Ent = {
      group, pivot, pose, body, hpFill, kind, height, self, mats: [], tx: x, tz: z, moving: false,
      lx: x, lz: z, walkAmt: 0, phase: Math.random() * 6, atk: Infinity, hit: Infinity, cast: Infinity,
    };
    this.ents.set(id, ent);
    this.dress(ent);
    if (kind === 'player') void this.equip(ent, 'wooden_sword', height);

    void loadModel(kind).then((model) => {
      if (!model || this.ents.get(id) !== ent) return;
      const obj = cloneSkinned(model.scene);
      const box = new THREE.Box3().setFromObject(obj);
      const scale = height / (box.max.y - box.min.y || 1);
      obj.scale.setScalar(scale);
      obj.position.y = -box.min.y * scale; // feet on the floor
      const weapon = ent.weapon;
      pose.remove(ent.body);
      pose.add(obj);
      ent.body = obj;
      this.dress(ent);
      if (weapon) this.hold(ent, weapon, height);
      if (model.clips.length) {
        ent.mixer = new THREE.AnimationMixer(obj);
        const clip = (re: RegExp) => model.clips.find((c) => re.test(c.name));
        const idle = clip(/idle|stand/i) ?? model.clips[0];
        const walk = clip(/walk|run/i);
        ent.idle = ent.mixer.clipAction(idle);
        ent.idle.play();
        if (walk) ent.walk = ent.mixer.clipAction(walk);
      }
    });
  }

  /** Gives the body its outline, its through-wall shape and its own materials. */
  private dress(e: Ent) {
    const [line, ghost, t] = LOOKS[e.self ? 'self' : e.kind === 'player' ? 'player' : 'mob'];
    const meshes: THREE.Mesh[] = [];
    e.body.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    e.group.updateWorldMatrix(true, true);
    e.mats.forEach((m) => m.dispose());
    e.mats = [];
    const v = new THREE.Vector3();
    for (const m of meshes) {
      if (!Array.isArray(m.material)) e.mats.push(m.material = m.material.clone());
      const skin = (m as THREE.SkinnedMesh).isSkinnedMesh ? (m as THREE.SkinnedMesh) : null;
      const copy = (material: THREE.Material) => {
        const c = skin ? new THREE.SkinnedMesh(m.geometry, material) : new THREE.Mesh(m.geometry, material);
        if (skin) (c as THREE.SkinnedMesh).bind(skin.skeleton, skin.bindMatrix);
        m.add(c);
        return c;
      };
      copy(outlineMaterial(line, +(t / (m.getWorldScale(v).x || 1)).toPrecision(2)));
      copy(ghostMaterial(ghost)).renderOrder = -0.5; // after the walls, before any character
    }
  }

  private async equip(ent: Ent, kind: ModelKind, height: number) {
    const model = await loadModel(kind);
    if (!model || !this.scene.getObjectById(ent.group.id)) return;
    const obj = model.scene.clone();
    const box = new THREE.Box3().setFromObject(obj);
    // Weapons are modelled blade-up; put the bottom of the grip at the origin and size it to the holder.
    obj.position.set(-(box.min.x + box.max.x) / 2, -box.min.y - (box.max.y - box.min.y) * 0.12, -(box.min.z + box.max.z) / 2);
    const weapon = new THREE.Group().add(obj);
    weapon.userData.length = (height * 0.62) / (box.max.y - box.min.y || 1);
    this.hold(ent, weapon, height);
  }

  /** Puts the weapon in the right hand bone when the body has one, otherwise beside the body. */
  private hold(ent: Ent, weapon: THREE.Group, height: number) {
    ent.weapon = weapon;
    let hand: THREE.Object3D | undefined;
    ent.body.traverse((o) => { if (!hand && (o as THREE.Bone).isBone && /right.?hand$/i.test(o.name)) hand = o; });
    const parent = hand ?? ent.body;
    parent.add(weapon);
    parent.updateWorldMatrix(true, false);
    const s = parent.getWorldScale(new THREE.Vector3()).x || 1; // cancel the parent's scale
    weapon.scale.setScalar(weapon.userData.length / s);
    if (hand) weapon.position.set(0, 0, 0);
    else {
      weapon.position.set((-height * 0.27) / s, (height * 0.42) / s, (height * 0.12) / s);
      weapon.rotation.x = 0.5;
    }
    weapon.userData.baseX = weapon.rotation.x;
  }

  /** `die` plays a short collapse first (monsters only). */
  remove(id: string, die = false) {
    const e = this.ents.get(id);
    if (!e) return;
    this.ents.delete(id);
    const end = () => e.mats.forEach((m) => m.dispose());
    if (!die || e.kind === 'player') {
      this.scene.remove(e.group);
      return end();
    }
    this.fx.push({ obj: e.group, age: 0, ttl: 0.45, end, step: (k) => {
      e.pose.rotation.x = -1.3 * k; // falls on its back
      e.group.scale.setScalar(1 - k * k * k);
    } });
  }

  private faceTo(e: Ent, id: string) {
    const p = this.position(id), q = e.group.position;
    if (p && p !== q) e.pivot.rotation.y = Math.atan2(p.x - q.x, p.z - q.z);
  }

  /** Swing at `targetId`. */
  attack(id: string, targetId: string) {
    const e = this.ents.get(id);
    if (!e) return;
    this.faceTo(e, targetId);
    e.atk = 0;
  }

  /** Flinch and flash white. */
  hurt(id: string) {
    const e = this.ents.get(id);
    if (e) e.hit = 0;
  }

  cast(id: string, x: number, z: number) {
    const e = this.ents.get(id);
    if (!e) return;
    const q = e.group.position;
    if (Math.hypot(x - q.x, z - q.z) > 0.1) e.pivot.rotation.y = Math.atan2(x - q.x, z - q.z);
    e.cast = 0;
  }

  private animate(e: Ent, dt: number) {
    const p = e.group.position, h = e.height;
    const speed = Math.hypot(p.x - e.lx, p.z - e.lz) / Math.max(dt, 1e-3);
    e.lx = p.x;
    e.lz = p.z;
    e.walkAmt += (Math.min(1, speed / 2) - e.walkAmt) * Math.min(1, dt * 10);
    e.phase += dt * 11 * e.walkAmt;
    const w = e.walk ? 0 : e.walkAmt; // a real walk clip replaces the bob
    let y = Math.abs(Math.sin(e.phase)) * 0.07 * h * w;
    let z = 0, rx = 0.14 * w, swing = 0, wide = 1;
    const rz = Math.sin(e.phase) * 0.08 * w;
    let tall = 1 + Math.sin(this.time * 2.4 + e.phase) * 0.015 * (1 - w); // breathing

    if (e.atk < ATK_S) {
      const k = e.atk / ATK_S;
      e.atk += dt;
      if (k < 0.3) { // wind up
        const a = k / 0.3;
        rx -= 0.2 * a;
        z -= 0.05 * h * a;
        swing = -0.9 * a;
      } else { // strike, then recover
        const b = (k - 0.3) / 0.7, lunge = Math.sin(Math.PI * b);
        const out = 1 - Math.pow(1 - Math.min(1, b / 0.4), 3);
        rx += 0.3 * lunge - 0.2 * (1 - b);
        z += 0.22 * h * lunge - 0.05 * h * (1 - b);
        swing = (-0.9 + 2.6 * out) * (1 - Math.max(0, b - 0.5) * 2);
      }
    }
    if (e.cast < CAST_S) {
      const up = Math.sin((Math.PI * e.cast) / CAST_S);
      e.cast += dt;
      y += 0.18 * h * up;
      rx -= 0.15 * up;
      swing -= 1.2 * up;
    }
    if (e.hit < HIT_S) {
      e.hit += dt;
      const k = Math.min(1, e.hit / HIT_S), squash = Math.sin(Math.PI * k) * 0.12; // reaches 1, so the flash always ends dark
      z -= 0.14 * h * (1 - k) * (1 - k);
      tall -= squash;
      wide += squash * 0.6;
      for (const m of e.mats as THREE.MeshStandardMaterial[]) {
        if (!m.emissive) continue;
        m.emissive.setScalar(1 - k);
        m.emissiveIntensity = 0.5;
      }
    }
    e.pose.position.set(0, y, z);
    e.pose.rotation.set(rx, 0, rz);
    e.pose.scale.set(wide, tall, wide);
    if (e.weapon) e.weapon.rotation.x = e.weapon.userData.baseX + swing;
  }

  /** `snap` places the character immediately (used for the local, predicted player). */
  set(id: string, x: number, z: number, hpRatio: number, snap = false) {
    const e = this.ents.get(id);
    if (!e) return;
    if (snap) {
      this.face(e, x - e.group.position.x, z - e.group.position.z);
      e.group.position.set(x, 0, z);
    }
    e.tx = x;
    e.tz = z;
    // The bar is a camera-facing sprite, so offset its left edge along the camera's right axis.
    e.hpFill.scale.x = Math.max(0.001, Math.min(1, hpRatio));
    e.hpFill.position.x = -0.5 * this.right.x;
    e.hpFill.position.z = -0.5 * this.right.z;
  }

  position(id: string) {
    return this.ents.get(id)?.group.position;
  }

  private face(e: Ent, dx: number, dz: number) {
    const moving = Math.hypot(dx, dz) > 0.002;
    if (moving) e.pivot.rotation.y = Math.atan2(dx, dz);
    if (moving !== e.moving && e.walk && e.idle) {
      e.moving = moving;
      const [from, to] = moving ? [e.idle, e.walk] : [e.walk, e.idle];
      to.reset().play();
      from.crossFadeTo(to, 0.15, false);
    }
  }

  setTarget(id: string | null) {
    const p = id ? this.position(id) : null;
    this.ring.visible = !!p;
    if (p) this.ring.position.set(p.x, 0.03, p.z);
  }

  // ---------- effects ----------

  private addFx(obj: THREE.Object3D, ttl: number, step: Fx['step'], end?: () => void) {
    this.scene.add(obj);
    this.fx.push({ obj, age: 0, ttl, step, end });
  }

  floatText(id: string, text: string, color: string, size = 0.5) {
    const p = this.position(id);
    if (!p) return;
    const s = textSprite(text, color, size);
    s.position.set(p.x + (Math.random() - 0.5) * 0.5, 2, p.z);
    this.addFx(s, 0.8, (k, o) => {
      o.position.y = 2 + k * 1.2;
      (o as THREE.Sprite).material.opacity = 1 - k * k;
    });
  }

  /** A ground circle that fills in until the blast lands. */
  telegraph(x: number, z: number, r: number, ms: number, hostile: boolean) {
    const color = hostile ? 0xff3344 : 0x9b6bff;
    const g = new THREE.Group();
    const edge = new THREE.Mesh(new THREE.RingGeometry(r - 0.08, r, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false }));
    const fill = new THREE.Mesh(new THREE.CircleGeometry(r, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthTest: false }));
    g.add(edge, fill);
    g.position.set(x, 0.03, z);
    const total = ms / 1000 + 0.25;
    const landAt = ms / 1000 / total;
    this.addFx(g, total, (k) => {
      fill.scale.setScalar(Math.min(1, k / landAt));
      const flash = k > landAt ? 1 - (k - landAt) / (1 - landAt) : 0;
      fill.material.opacity = k > landAt ? 0.9 * flash : 0.35;
      edge.material.opacity = k > landAt ? flash : 1;
    });
  }

  /** Plays a sprite-sheet effect (made with pixelfx) as a camera-facing picture centred on a floor point. */
  playSheet(sheet: SheetDef, x: number, z: number, worldWidth: number) {
    const base = sheetTexture(sheet);
    if (!base.image) return; // still downloading
    const tex = base.clone(); // own frame offset, same pixels
    tex.needsUpdate = true;
    const rows = Math.ceil(sheet.frames / sheet.columns);
    tex.repeat.set(1 / sheet.columns, 1 / rows);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    s.scale.set(worldWidth, (worldWidth * sheet.frameH) / sheet.frameW, 1);
    s.position.set(x, 0, z);
    s.renderOrder = 8;
    this.addFx(s, sheet.frames / sheet.fps, (k) => {
      const f = Math.min(sheet.frames - 1, Math.floor(k * sheet.frames));
      tex.offset.set((f % sheet.columns) / sheet.columns, 1 - (Math.floor(f / sheet.columns) + 1) / rows);
    }, () => tex.dispose());
  }

  // ---------- per frame ----------

  update(dt: number, focusId: string | null) {
    this.time += dt;
    const k = 1 - Math.exp(-14 * dt);
    this.ents.forEach((e) => {
      const p = e.group.position;
      const dx = (e.tx - p.x) * k, dz = (e.tz - p.z) * k;
      if (Math.abs(e.tx - p.x) + Math.abs(e.tz - p.z) > 0) {
        this.face(e, dx, dz);
        p.x += dx;
        p.z += dz;
      }
      e.mixer?.update(dt);
      this.animate(e, dt);
    });

    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.age += dt;
      if (f.age >= f.ttl) {
        f.end?.();
        this.scene.remove(f.obj);
        this.fx.splice(i, 1);
      } else f.step(f.age / f.ttl, f.obj);
    }

    const p = focusId ? this.position(focusId) : null;
    if (p) this.focus.copy(p);
    this.camera.position.copy(this.focus).addScaledVector(this.fwd, -60);
    this.renderer.render(this.scene, this.camera);
  }

  // ---------- input helpers ----------

  /** Screen-space stick (x right, y up) to a world direction on the floor. */
  stickToWorld(x: number, y: number) {
    return { dx: x * Math.cos(ISO_YAW) - y * Math.sin(ISO_YAW), dz: -x * Math.sin(ISO_YAW) - y * Math.cos(ISO_YAW) };
  }

  screenToFloor(clientX: number, clientY: number) {
    const sx = (clientX / innerWidth) * 2 - 1, sy = -(clientY / innerHeight) * 2 + 1;
    const o = new THREE.Vector3(sx, sy, -1).unproject(this.camera);
    const t = -o.y / this.fwd.y;
    return { x: o.x + this.fwd.x * t, z: o.z + this.fwd.z * t };
  }
}
