// Victorian people from the Quaternius Universal Base Characters (CC0).
// Only the head, exposed neckline and hands of the base body are drawn. The Victorian clothes are cut
// from the smoothed body surface (garments.js) and keep its skin weights, so shoulders, sleeves and
// collar stay attached to the body in every Universal Animation Library clip.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { lerp, smooth, measures, neckline, bareSkin, prepareSurface, normals, cut, around, drape, drapeRadius } from './garments.js';

const { Vector3, Color, Matrix4, BufferGeometry, Float32BufferAttribute, Uint16BufferAttribute } = THREE;

export async function loadPeopleKit(base) {
  const L = new GLTFLoader();
  const names = ['man', 'woman', 'anims', 'hair-simpleparted', 'hair-beard', 'hair-buns', 'hair-long', 'hair-buzzed'];
  const g = await Promise.all(names.map(n => L.loadAsync(base + n + '.glb')));
  const kit = { man: prepBase(g[0], false), woman: prepBase(g[1], true), clips: {}, hair: {} };
  for (const c of g[2].animations) kit.clips[c.name] = c;
  ['parted', 'beard', 'buns', 'long', 'buzzed'].forEach((k, i) => kit.hair[k] = prepHair(g[3 + i]));
  return kit;
}

// --- base body: bones, and the smoothed surface the clothes are cut from ---
function prepBase(gltf, skirt) {
  let body = null;
  gltf.scene.traverse(o => { if (o.isSkinnedMesh && o.material.name.startsWith('MI_Superhero')) body = o; });
  const bones = body.skeleton.bones;
  // bind-pose bone positions in the body's bind space
  const bind = {}, inv = new Matrix4();
  bones.forEach((b, i) => { inv.copy(body.skeleton.boneInverses[i]).invert(); bind[b.name] = new Vector3().setFromMatrixPosition(inv); });
  const M = measures(bind, skirt), g = body.geometry, P = g.attributes.position, I = g.attributes.skinIndex, W = g.attributes.skinWeight;
  // glTF attributes can be interleaved: read through the accessors, never through .array
  const pos = [], si = [], sw = [], p = new Vector3();
  for (let v = 0; v < P.count; v++) {
    p.fromBufferAttribute(P, v).applyMatrix4(body.bindMatrix); pos.push(p.x, p.y, p.z);
    si.push(I.getX(v), I.getY(v), I.getZ(v), I.getW(v)); sw.push(W.getX(v), W.getY(v), W.getZ(v), W.getW(v));
  }
  const surface = prepareSurface({ pos, si, sw, index: g.index.array }, M);
  return { gltf, bodyName: body.name, bind, boneNames: bones.map(b => b.name), M, surface, drapes: {}, skin: visibleSkin(g, pos, M) };
}
// Keep only head, neckline and hands; the shader trims the edge triangles at aKeep = 0.5.
function visibleSkin(source, pos, M) {
  const geo = source.clone(), keep = new Float32Array(pos.length / 3), ix = source.index, kept = [];
  for (let v = 0; v < keep.length; v++) keep[v] = Math.max(-5, Math.min(5, 0.5 + 60 * bareSkin(M, pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2])));
  for (let i = 0; i < ix.count; i += 3) { const a = ix.getX(i), b = ix.getX(i + 1), c = ix.getX(i + 2); if (Math.max(keep[a], keep[b], keep[c]) >= 0.5) kept.push(a, b, c); }
  geo.setAttribute('aKeep', new THREE.BufferAttribute(keep, 1)); geo.setIndex(kept);
  return geo;
}
function prepHair(gltf) {
  // Hair is a rigid mesh under the Head node: keep its transform relative to the head.
  gltf.scene.updateMatrixWorld(true);
  let head = null, mesh = null; gltf.scene.traverse(o => { if (o.name === 'Head') head = o; if (o.isMesh && !mesh) mesh = o; });
  const rel = new Matrix4().copy(head.matrixWorld).invert().multiply(mesh.matrixWorld);
  return { geometry: mesh.geometry, material: mesh.material, rel };
}

// --- automatic skin weights: inverse distance to the candidate bone segments ---
function segDist(p, a, b) { const ab = new Vector3().subVectors(b, a), t = Math.max(0, Math.min(1, new Vector3().subVectors(p, a).dot(ab) / ab.lengthSq())); return p.distanceTo(a.clone().addScaledVector(ab, t)); }
class ClothBuilder {
  constructor(baseInfo, skeleton) {
    this.bind = baseInfo.bind; this.idx = {}; baseInfo.boneNames.forEach((n, i) => this.idx[n] = i);
    this.child = {}; for (const b of skeleton.bones) { const c = b.children.find(x => x.isBone); if (c) this.child[b.name] = c.name; }
    this.pos = []; this.nor = []; this.col = []; this.si = []; this.sw = []; this.index = [];
  }
  seg(n) { const a = this.bind[n], c = this.child[n]; return [a, c ? this.bind[c] : a.clone().add(new Vector3(0, 0.1, 0))]; }
  weights(p, cands) {
    const ws = cands.map(n => { const [a, b] = this.seg(n); const d = Math.max(segDist(p, a, b), 0.01); return [this.idx[n], 1 / d ** 4]; }).sort((x, y) => y[1] - x[1]).slice(0, 4);
    const s = ws.reduce((t, w) => t + w[1], 0); while (ws.length < 4) ws.push([0, 0]); return ws.map(([i, w]) => [i, w / s]);
  }
  // Adds a geometry already positioned in bind space; cands: candidate bone names; fixed: four [bone, weight] pairs instead.
  add(geo, color, cands, fixed) {
    geo.computeVertexNormals(); const g = geo.index ? geo.toNonIndexed() : geo;
    const P = g.attributes.position, N = g.attributes.normal, fn = typeof color === 'function', c = new Color(fn ? 0 : color), base = this.pos.length / 3, p = new Vector3();
    for (let i = 0; i < P.count; i++) {
      this.index.push(base + i); p.fromBufferAttribute(P, i); this.pos.push(p.x, p.y, p.z); this.nor.push(N.getX(i), N.getY(i), N.getZ(i)); if (fn && i % 3 === 0) { const q = new Vector3().fromBufferAttribute(P, i).add(new Vector3().fromBufferAttribute(P, i + 1)).add(new Vector3().fromBufferAttribute(P, i + 2)).divideScalar(3); c.set(color(q)); } this.col.push(c.r, c.g, c.b);
      const w = fixed ?? this.weights(p, cands);
      for (const [bi, bw] of w) { this.si.push(bi); this.sw.push(bw); }
    }
  }
  // Adds a piece with its own weights and smooth normals (from cut() or hang()).
  piece(g, color) {
    const c = new Color(color), first = this.pos.length / 3;
    for (const v of g.pos) this.pos.push(v);
    for (const v of g.nor) this.nor.push(v);
    for (const v of g.si) this.si.push(v);
    for (const v of g.sw) this.sw.push(v);
    for (let i = 0; i < g.pos.length; i += 3) this.col.push(c.r, c.g, c.b);
    // shared vertices: every vertex is skinned once per frame instead of once per triangle
    for (const i of g.index) this.index.push(first + i);
  }
  build() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3)); g.setAttribute('skinIndex', new Uint16BufferAttribute(this.si, 4)); g.setAttribute('skinWeight', new Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.index); g.computeBoundingSphere(); return g;
  }
}
// tube along points with radius per point (rx, rz: radii perpendicular to the path)
function tube(points, radii, seg = 12, cap = false) {
  const pos = [], idx = [], n = points.length, up = new Vector3(), side = new Vector3(), fwd = new Vector3(), t = new Vector3();
  for (let i = 0; i < n; i++) {
    t.subVectors(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)]).normalize();
    side.set(1, 0, 0); if (Math.abs(t.dot(side)) > 0.9) side.set(0, 0, 1); fwd.crossVectors(t, side).normalize(); side.crossVectors(fwd, t).normalize();
    const [rx, rz] = Array.isArray(radii[i]) ? radii[i] : [radii[i], radii[i]];
    for (let k = 0; k < seg; k++) { const a = k / seg * Math.PI * 2; const p = points[i].clone().addScaledVector(side, Math.cos(a) * rx).addScaledVector(fwd, Math.sin(a) * rz); pos.push(p.x, p.y, p.z); }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < seg; k++) { const a = i * seg + k, b = i * seg + (k + 1) % seg, c = a + seg, d = b + seg; idx.push(a, c, b, b, c, d); }
  if (cap) { const c0 = pos.length / 3; pos.push(points[n - 1].x, points[n - 1].y, points[n - 1].z); for (let k = 0; k < seg; k++) idx.push((n - 1) * seg + k, c0, (n - 1) * seg + (k + 1) % seg); }
  const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setIndex(idx); return g;
}
const shade = (c, k) => new Color(c).multiplyScalar(k).getHex();

// Coat tails and skirts: hang from the pelvis at the top, follow the thighs (and for skirts the calves) below.
// follow < 1: a standing skirt sways with the legs only partly, it does not wrap around them.
// half limits the piece to the front arc of that half-angle (aprons); extra is added to the radius.
function hang(cb, B, D, cz, { from, to, half = Math.PI, extra = 0, follow = 1 }) {
  const seg = half < Math.PI ? 14 : 40, rows = 14, g = { pos: [], si: [], sw: [], index: [] }, hip = B.thigh_l.y, knee = B.calf_l.y, id = cb.idx;
  for (let i = 0; i <= rows; i++) for (let k = 0; k <= seg; k++) {
    const y = lerp(from, to, i / rows), a = -half + 2 * half * k / seg, r = drapeRadius(D, y, a) + extra;
    const x = Math.sin(a) * r, z = cz + Math.cos(a) * r;
    g.pos.push(x, y, z);
    const leg = follow * smooth(hip + 0.04, hip - 0.12, y), calf = follow < 1 ? 0 : smooth(knee + 0.1, knee - 0.1, y), left = smooth(-0.1, 0.1, x);
    // five influences at most, of which the smallest is dropped
    const w = [[id.pelvis, 1 - leg], [id.thigh_l, leg * left * (1 - calf)], [id.thigh_r, leg * (1 - left) * (1 - calf)], [id.calf_l, leg * left * calf], [id.calf_r, leg * (1 - left) * calf]].sort((p, q) => q[1] - p[1]).slice(0, 4);
    const s = w.reduce((t, e) => t + e[1], 0); for (const [b, v] of w) { g.si.push(b); g.sw.push(v / s); }
  }
  const w = seg + 1;
  for (let i = 0; i < rows; i++) for (let k = 0; k < seg; k++) { const a = i * w + k, b = a + 1, c = a + w, d = c + 1; g.index.push(a, c, b, b, c, d); }
  g.nor = normals(g.pos, g.index);
  if (half === Math.PI) for (let i = 0; i <= rows; i++) { // same normal on both sides of the back seam
    const a = i * w * 3, b = a + seg * 3, n = [0, 1, 2].map(j => g.nor[a + j] + g.nor[b + j]), l = Math.hypot(...n) || 1;
    for (let j = 0; j < 3; j++) g.nor[a + j] = g.nor[b + j] = n[j] / l;
  }
  return g;
}

function dress(cb, base, L, sit) {
  const B = base.bind, M = base.M, S = base.surface, { waistY, chestY, wristX, shoulderX, N } = M;
  const coat = L.coat, dark = L.trousers ?? 0x16130f, boot = 0x0d0b09, shirt = L.shirt ?? 0xd8d2c2;
  const cz = (B.spine_01.z + B.spine_03.z) / 2 - 0.01, wear = L.skirt ? 0.008 : 0.018;
  // Fields for cut(): each is positive on the side of the cloth that stays.
  const above = h => (x, y) => y - h, below = h => (x, y) => h - y, front = (x, y, z) => z - cz - 0.02;
  const within = w => [x => w - x, x => w + x], covered = (x, y, z) => -neckline(M, x, y, z);
  // cloth hugs the skin at the neckline, sits looser elsewhere
  const loose = (x, y, z) => lerp(0.006, wear + (L.skirt ? 0.004 : 0.01) * smooth(shoulderX - 0.02, shoulderX + 0.08, Math.abs(x)), smooth(0, 0.06, covered(x, y, z)));
  const add = (fields, extra, color) => cb.piece(cut(S, fields, (x, y, z) => loose(x, y, z) + (typeof extra === 'function' ? extra(x, y, z) : extra)), color);

  // legs
  const hem = L.short ? M.hipY - 0.14 : B.calf_l.y + 0.12;
  for (const s of ['l', 'r']) {
    const ca = B['calf_' + s], ft = B['foot_' + s], ba = B['ball_' + s], toe = ba.clone().add(new Vector3(0, 0, 0.07));
    cb.add(tube([ft.clone().add(new Vector3(0, -0.01, -0.06)), ft.clone().lerp(ba, 0.5).setY(ft.y * 0.6), ba.clone().setY(0.04), toe.setY(0.035)], [[0.05, 0.055], [0.052, 0.05], [0.048, 0.035], [0.02, 0.02]], 10, true), boot, ['calf_' + s, 'foot_' + s, 'ball_' + s]);
    if (L.skirt) cb.add(tube([ca.clone().lerp(ft, 0.6), ft.clone().add(new Vector3(0, 0.02, 0))], [0.052, 0.05]), boot, ['calf_' + s, 'foot_' + s]);
  }
  // trousers stop under the coat: what nobody sees cannot come through it either
  if (!L.skirt) add([above(B.foot_l.y - 0.01), below(hem + 0.05)], (x, y) => 0.016 * smooth(0.35, 0.12, y) - 0.004, dark);

  // coat or bodice with its sleeves: one surface from cuff to cuff
  const body = [above(waistY), covered, ...within(wristX - 0.012)];
  const vTop = N.y - 0.01, vBot = chestY - 0.09, half = y => 0.054 * (y - vBot) / (vTop - vBot);
  if (L.skirt || L.belt) add(body, 0, coat);
  else {
    // the shirt shows in a V between the lapels; coat and shirt share their edge
    const vee = [above(vBot), front, (x, y) => half(y) - x, (x, y) => half(y) + x];
    for (const part of around(body, vee)) add(part, 0, coat);
    add([...body, ...vee], 0, shade(shirt, 0.9));
    const lapel = new Color(coat).lerp(new Color(0x6a6a70), 0.22).getHex();
    for (const s of [-1, 1]) add([above(vBot), front, covered, (x, y) => s * x - half(y) + 0.001, (x, y) => 1.9 * half(y) + 0.004 - s * x, (x, y) => half(y) + 0.036 - s * x], 0.004, lapel);
    add([...within(0.016), front, above(vTop - 0.12), (x, y, z) => covered(x, y, z) + 0.012], 0.008, L.tie ?? 0x1a1416);
  }
  // cuffs
  for (const s of [-1, 1]) add([x => s * x - wristX + 0.04, x => wristX + (L.skirt ? -0.004 : 0.004) - s * x], L.skirt ? 0.003 : -0.003, L.skirt ? shade(coat, 1.2) : shirt);
  // standing collar, a band around the real neck
  if (!L.skirt) add([(x, y, z) => 0.012 - covered(x, y, z), (x, y, z) => covered(x, y, z) + 0.022], 0.004, L.belt ? coat : shirt);

  // coat tails or skirt
  const top = waistY + 0.012, follow = L.skirt && !sit ? 0.45 : 1;
  // sitting: hardly any flare, or the cloth would stand up from the lap; a skirt widens below the knee
  const flare = L.skirt ? sit ? d => 0.04 + 0.2 * smooth(0.45, 0.7, d) : d => 0.42 * smooth(0.5, 0, d) + 0.16 : sit ? () => 0.02 : () => 0.2;
  const D = base.drapes[[!!L.skirt, !!L.short, !!sit]] ??= drape(S, top, L.skirt ? 0.03 : hem, cz, { gap: wear + 0.004, flare });
  cb.piece(hang(cb, B, D, cz, { from: top, to: L.skirt ? 0.03 : hem, follow }), L.skirt ? L.skirtCol ?? coat : coat);
  if (L.apron) {
    cb.piece(hang(cb, B, D, cz, { from: top, to: 0.34, half: 0.75, extra: 0.01, follow }), 0xcdc4ae);
    add([...within(0.085), front, above(waistY), below(chestY + 0.02)], 0.008, 0xcdc4ae);
  }
  if (L.skirt || L.belt) add([above(waistY - 0.014), below(waistY + 0.026)], 0.01, L.belt ? 0x0a0a0a : L.apron ? 0xcdc4ae : shade(coat, 0.8));
  // buttons sit on the coat and move with the cloth under them
  if (!L.skirt) for (let i = 0; i < 3; i++) {
    const x = L.belt ? 0 : -0.045, y = waistY + 0.045 + i * 0.055; let best = -1, d = 1;
    for (let v = 0; v < S.n; v++) if (S.pos[v * 3 + 2] > cz) { const e = Math.hypot(S.pos[v * 3] - x, S.pos[v * 3 + 1] - y); if (e < d) { d = e; best = v; } }
    const b = new THREE.SphereGeometry(0.01, 6, 4); b.translate(x, y, S.pos[best * 3 + 2] + wear + 0.002);
    cb.add(b, L.belt ? 0xb8b8b8 : 0x0a0908, null, [0, 1, 2, 3].map(j => [S.si[best * 4 + j], S.sw[best * 4 + j]]));
  }
  // shawl over shoulders and upper arms, looser towards its edge
  if (L.shawl) add([(x, y, z) => covered(x, y, z) - 0.004, (x, y) => y - chestY + 0.1 - 0.07 * smooth(0, 0.12, Math.abs(x)), ...within(shoulderX + 0.09)],
    (x, y, z) => 0.008 + 0.016 * smooth(0, 0.12, covered(x, y, z)), L.shawl);
}

// hats in Head-bone space (y up, z forward; skull top at about +0.21)
function hatGeo(L) {
  const parts = [], add = (g, c) => parts.push([g, c]); const hc = L.hatCol ?? 0x0b0b0c;
  const C = (rt, rb, h, y, seg = 18) => { const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(0, y, 0); return g; };
  switch (L.hat) {
    case 'top': add(C(0.17, 0.17, 0.014, 0.17), hc); add(C(0.108, 0.1, 0.2, 0.275), hc); add(C(0.103, 0.103, 0.03, 0.19), 0x2a1a1a); break;
    case 'bowler': add(C(0.155, 0.155, 0.012, 0.17), hc); { const d = new THREE.SphereGeometry(0.108, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2); d.translate(0, 0.17, 0); add(d, hc); } break;
    case 'flatcap': { const c = L.hatCol ?? 0x2e2a24; const g = new THREE.SphereGeometry(1, 14, 8); g.scale(0.118, 0.05, 0.13); g.translate(0, 0.18, 0.01); add(g, c); const b = new THREE.BoxGeometry(0.18, 0.014, 0.1); b.rotateX(0.15); b.translate(0, 0.16, 0.12); add(b, c); } break;
    case 'helmet': { const c = 0x0e1220; add(C(0.112, 0.128, 0.16, 0.22), c); const d = new THREE.SphereGeometry(0.112, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2); d.translate(0, 0.3, 0); add(d, c); add(C(0.14, 0.14, 0.012, 0.145), c);
      const k = new THREE.SphereGeometry(0.022, 8, 6); k.translate(0, 0.42, 0); add(k, c); const badge = new THREE.BoxGeometry(0.045, 0.055, 0.01); badge.translate(0, 0.23, 0.122); add(badge, 0xb8b8b8); } break;
    case 'bonnet': { const c = L.hatCol ?? 0x1a1418; const g = new THREE.SphereGeometry(1, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.62); g.scale(0.135, 0.155, 0.145); g.rotateX(-1.3); g.translate(0, 0.09, -0.035); add(g, c);
      const t = new THREE.TorusGeometry(0.125, 0.022, 6, 16, Math.PI); t.rotateX(-0.35); t.translate(0, 0.105, 0.055); add(t, c); } break;
  }
  if (!parts.length) return null;
  const g = new BufferGeometry(); const pos = [], nor = [], col = [];
  for (const [p, c] of parts) { const q = p.index ? p.toNonIndexed() : p; q.computeVertexNormals(); const cc = new Color(c); pos.push(...q.attributes.position.array); nor.push(...q.attributes.normal.array); for (let i = 0; i < q.attributes.position.count; i++) col.push(cc.r, cc.g, cc.b); }
  g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(nor, 3)); g.setAttribute('color', new Float32BufferAttribute(col, 3)); return g;
}

const clothMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
const HAIR_FOR = { parted: 'parted', long: 'long', buns: 'buns', buzzed: 'buzzed' };
export function makePerson(kit, L, sit) {
  const base = L.skirt ? kit.woman : kit.man;
  const root = SkeletonUtils.clone(base.gltf.scene);
  let body = null, brows = null; const bones = {};
  root.traverse(o => { if (o.isBone) bones[o.name] = o; if (o.isSkinnedMesh) { if (o.name === base.bodyName) body = o; else if (o.material.name !== 'MI_Eyes') brows = o; } });
  body.geometry = base.skin;
  // body: skin tint, and only head/neck/hands are drawn
  const skinMat = body.material.clone(); skinMat.color.set(L.skinTint ?? 0xffffff);
  skinMat.onBeforeCompile = sh => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aKeep;\nvarying float vKeep;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvKeep = aKeep;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vKeep;').replace('void main() {', 'void main() {\nif (vKeep < 0.5) discard;');
  };
  skinMat.customProgramCacheKey = () => 'mist-skin';
  body.material = skinMat;
  const hairCol = new Color(L.hair ?? 0x2a1d14);
  if (brows) { brows.material = brows.material.clone(); brows.material.color.copy(hairCol).multiplyScalar(1.6); }
  // clothes, skinned to the same skeleton
  const cb = new ClothBuilder(base, body.skeleton); dress(cb, base, L, sit);
  body.updateMatrixWorld(true); const cg = cb.build(); cg.applyMatrix4(body.bindMatrixInverse);
  const cloth = new THREE.SkinnedMesh(cg, clothMat); cloth.frustumCulled = false; body.frustumCulled = false;
  body.parent.add(cloth); cloth.bind(body.skeleton, body.bindMatrix);
  // hair pieces and hat on the head bone
  const head = bones.Head; const hairMat = h => { const m = h.material.clone(); m.color.copy(hairCol).multiplyScalar(2.2); return m; };
  const addHair = key => { const h = kit.hair[key]; const m = new THREE.Mesh(h.geometry, hairMat(h)); m.matrixAutoUpdate = false; m.matrix.copy(h.rel); head.add(m); return m; };
  const hairKey = L.hairStyle ?? (L.skirt ? 'buns' : L.bald ? null : 'parted');
  if (hairKey && L.hat !== 'helmet' && !(L.hat === 'bonnet' && hairKey !== 'buns')) addHair(hairKey);
  if (L.beard === 'full' || L.beard === 'mutton') addHair('beard');
  const hg = hatGeo(L); if (hg) head.add(new THREE.Mesh(hg, clothMat));
  root.scale.setScalar((L.scale ?? 1) * (L.skirt ? 1 : 1));
  // animation
  const mixer = new THREE.AnimationMixer(root);
  const idle = mixer.clipAction(kit.clips[sit ? 'Sitting_Idle_Loop' : L.lantern ? 'Idle_Torch_Loop' : 'Idle_Loop']);
  const talk = mixer.clipAction(kit.clips[sit ? 'Sitting_Talking_Loop' : 'Idle_Talking_Loop']);
  idle.play(); idle.time = Math.random() * idle.getClip().duration;
  let talking = false;
  return {
    root, mixer, bones, head,
    setTalking(on) { if (on === talking) return; talking = on; if (on) { talk.reset().play(); idle.crossFadeTo(talk, 0.4, false); } else { idle.reset().play(); talk.crossFadeTo(idle, 0.5, false); } },
  };
}

// Game integration: per-frame update with an additive head turn (yaw, pitch in radians).
const _q = new THREE.Quaternion(), _e = new THREE.Euler();
export function updatePerson(p, dt, yaw, pitch) {
  p.mixer.update(dt);
  const neck = p.bones.neck_01, head = p.head;
  if (neck) { _e.set(pitch * 0.35, yaw * 0.4, 0); neck.quaternion.multiply(_q.setFromEuler(_e)); }
  _e.set(pitch * 0.65, yaw * 0.6, 0); head.quaternion.multiply(_q.setFromEuler(_e));
}
