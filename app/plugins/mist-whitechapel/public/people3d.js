// Victorian people from the Quaternius Universal Base Characters (CC0).
// Only the head, exposed neckline and hands of the base body are drawn; Victorian clothes are generated
// procedurally in bind-pose space and skinned to the same skeleton with automatic weights,
// so they bend with the Universal Animation Library clips.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const { Vector3, Color, Matrix4, BufferGeometry, Float32BufferAttribute, Uint16BufferAttribute } = THREE;

export async function loadPeopleKit(base) {
  const L = new GLTFLoader();
  const names = ['man', 'woman', 'anims', 'hair-simpleparted', 'hair-beard', 'hair-buns', 'hair-long', 'hair-buzzed'];
  const g = await Promise.all(names.map(n => L.loadAsync(base + n + '.glb')));
  const kit = { man: prepBase(g[0]), woman: prepBase(g[1]), clips: {}, hair: {} };
  for (const c of g[2].animations) kit.clips[c.name] = c;
  ['parted', 'beard', 'buns', 'long', 'buzzed'].forEach((k, i) => kit.hair[k] = prepHair(g[3 + i]));
  return kit;
}

// --- base body: mark which vertices stay visible (head, neck, hands) ---
const HAND_BONES = /^(hand_[lr]|(index|middle|ring|pinky|thumb)_0\d(_leaf)?_[lr])$/;
function prepBase(gltf) {
  let body = null, eyes = null, brows = null;
  gltf.scene.traverse(o => { if (o.isSkinnedMesh) { const n = o.material.name; if (n.startsWith('MI_Superhero')) body = o; else if (n === 'MI_Eyes') eyes = o; else brows = o; } });
  const bones = body.skeleton.bones;
  // bind-pose bone positions in the body's bind space
  const bind = {}, inv = new Matrix4();
  bones.forEach((b, i) => { inv.copy(body.skeleton.boneInverses[i]).invert(); bind[b.name] = new Vector3().setFromMatrixPosition(inv); });
  // Keep the source geometry intact: each outfit needs its own neckline mask.
  // A high-collar mask would leave a hole when a lower dress neckline is added.
  return { gltf, bodyName: body.name, bind, boneNames: bones.map(b => b.name) };
}
function visibleSkin(base, body, look) {
  const bones = body.skeleton.bones, N = base.bind.neck_01, H = base.bind.Head;
  const shY = (base.bind.upperarm_l.y + base.bind.upperarm_r.y) / 2 + 0.035;
  const handIdx = new Set(bones.map((b, i) => HAND_BONES.test(b.name) ? i : -1).filter(i => i >= 0));
  const neckIdx = bones.findIndex(b => b.name === 'neck_01'), headIdx = bones.findIndex(b => b.name === 'Head');
  const geo = body.geometry.clone(), si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, P = geo.attributes.position, keep = new Float32Array(si.count);
  const p = new Vector3(), local = new Vector3(), inverseBind = body.bindMatrix.clone().invert(), shaped = new Set();
  const normal = geo.attributes.normal, originalNormals = normal ? new Float32Array(P.count * 3) : null;
  // GLTF attributes can be interleaved: .array is not necessarily tightly packed xyz.
  if (normal) for (let i = 0; i < P.count; i++) originalNormals.set([normal.getX(i), normal.getY(i), normal.getZ(i)], i * 3);
  const C = (at, v, j) => j === 0 ? at.getX(v) : j === 1 ? at.getY(v) : j === 2 ? at.getZ(v) : at.getW(v);
  for (let v = 0; v < si.count; v++) { let h = 0, head = 0; for (let j = 0; j < 4; j++) { const bi = C(si, v, j), w = C(sw, v, j); if (handIdx.has(bi)) h += w; if (bones[bi]?.name === 'Head') head += w; }
    p.fromBufferAttribute(P, v).applyMatrix4(body.bindMatrix);
    const sourceX = Math.abs(p.x - N.x);
    const lowerNeck = p.y < H.y - 0.025 && p.z < H.z + 0.055;
    if (!look.skirt && h < 0.5 && sourceX < 0.3 && (head < 0.6 || lowerNeck) && p.y > N.y - 0.12 && p.y < N.y + 0.09) {
      // The superhero base has a very broad trapezius. Retain continuous skin,
      // but taper that hidden-under-a-high-collar area into a normal neck.
      // Rebind the reshaped skin to the neck rather than the old shoulder muscles.
      const t = Math.max(0, Math.min(1, (p.y - N.y) / (H.y - N.y)));
      const rx = lerp(0.074, 0.06, t), rz = lerp(0.07, 0.057, t), z = lerp(N.z, H.z, t);
      const d = Math.hypot((p.x - N.x) / rx, (p.z - z) / rz);
      if (d > 1) {
        p.x = N.x + (p.x - N.x) / d; p.z = z + (p.z - z) / d;
        local.copy(p).applyMatrix4(inverseBind); P.setXYZ(v, local.x, local.y, local.z); shaped.add(v);
      }
      si.setXYZW(v, neckIdx, headIdx, 0, 0); sw.setXYZW(v, 1 - t, t, 0, 0);
    }
    const x = Math.abs(p.x - N.x), front = p.z >= N.z;
    const cutY = look.skirt
      ? front ? shY - 0.062 + 0.08 * (x / 0.115) ** 2 : shY + 0.008
      : N.y - 0.035;
    let up = (p.y - cutY) * 60 + 0.5;
    if (look.skirt && head < 0.6 && p.y < N.y + 0.09) {
      // Independent side/back cuts prevent tall trapezius triangles from becoming
      // visible "wings" above a low collar. Do not trim the head or jaw.
      up = Math.min(up, (0.115 - x) * 150 + 0.5, (p.z - N.z + 0.072) * 150 + 0.5);
    }
    if (!look.skirt && (head < 0.6 || lowerNeck) && p.y < N.y + 0.09 && sourceX >= 0.16) up = -5;
    up = Math.max(-5, Math.min(5, up));
    keep[v] = h > 0.5 ? Math.max(h, up) : up;
  }
  geo.setAttribute('aKeep', new THREE.BufferAttribute(keep, 1));
  // drop the hidden triangles entirely (about 80% of the body), the shader trims the edges
  if (geo.index) { const ix = geo.index, kept = []; for (let i = 0; i < ix.count; i += 3) { const a = ix.getX(i), b = ix.getX(i + 1), c = ix.getX(i + 2); if (Math.max(keep[a], keep[b], keep[c]) >= 0.5) kept.push(a, b, c); } geo.setIndex(kept); }
  if (shaped.size) {
    geo.computeVertexNormals();
    // Preserve authored face normals (including split seams around ears and nose).
    if (originalNormals) for (let i = 0; i < P.count; i++) if (!shaped.has(i)) {
      geo.attributes.normal.setXYZ(i, originalNormals[i * 3], originalNormals[i * 3 + 1], originalNormals[i * 3 + 2]);
    }
  }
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
  // Adds a geometry already positioned in bind space; cands: candidate bone names.
  add(geo, color, cands, fixed) {
    geo.computeVertexNormals(); const g = geo.index ? geo.toNonIndexed() : geo;
    const P = g.attributes.position, N = g.attributes.normal, fn = typeof color === 'function', c = new Color(fn ? 0 : color), base = this.pos.length / 3, p = new Vector3();
    for (let i = 0; i < P.count; i++) {
      p.fromBufferAttribute(P, i); this.pos.push(p.x, p.y, p.z); this.nor.push(N.getX(i), N.getY(i), N.getZ(i)); if (fn && i % 3 === 0) { const q = new Vector3().fromBufferAttribute(P, i).add(new Vector3().fromBufferAttribute(P, i + 1)).add(new Vector3().fromBufferAttribute(P, i + 2)).divideScalar(3); c.set(color(q)); } this.col.push(c.r, c.g, c.b);
      const w = fixed ? [[this.idx[fixed], 1], [0, 0], [0, 0], [0, 0]] : this.weights(p, cands);
      for (const [bi, bw] of w) { this.si.push(bi); this.sw.push(bw); }
    }
  }
  build() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3)); g.setAttribute('skinIndex', new Uint16BufferAttribute(this.si, 4)); g.setAttribute('skinWeight', new Float32BufferAttribute(this.sw, 4));
    g.computeBoundingSphere(); return g;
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
// elliptic rings stacked along y around a centre line: rings = [[y, rx, rz, cz]]
// n > 2 gives a squarer (superellipse) cross-section: flatter front and back, as a tailored coat
function rings(list, seg = 20, n = 2) {
  const pos = [], idx = [];
  const se = v => Math.sign(v) * Math.abs(v) ** (2 / n);
  list.forEach(([y, rx, rz, cz = 0, cx = 0]) => { for (let k = 0; k < seg; k++) { const a = k / seg * Math.PI * 2; pos.push(cx + se(Math.sin(a)) * rx, y, cz + se(Math.cos(a)) * rz); } });
  for (let i = 0; i < list.length - 1; i++) for (let k = 0; k < seg; k++) { const a = i * seg + k, b = i * seg + (k + 1) % seg, c = a + seg, d = b + seg; idx.push(a, b, c, b, d, c); }
  const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setIndex(idx); return g;
}
// front arc of stacked ellipses (aprons): list = [[y, rx, rz, cz]], half-angle in radians
function arc(list, half, seg = 8) {
  const pos = [], idx = [];
  list.forEach(([y, rx, rz, cz = 0]) => { for (let k = 0; k <= seg; k++) { const a = -half + 2 * half * k / seg; pos.push(Math.sin(a) * rx, y, cz + Math.cos(a) * rz); } });
  const w = seg + 1; for (let i = 0; i < list.length - 1; i++) for (let k = 0; k < seg; k++) { const a = i * w + k, b = a + 1, c = a + w, d = c + 1; idx.push(a, b, c, b, d, c); }
  const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setIndex(idx); return g;
}
const lerp = (a, b, t) => a + (b - a) * t;
const shade = (c, k) => new Color(c).multiplyScalar(k).getHex();
function ringAtHeight(list, y) {
  if (y <= list[0][0]) return list[0].slice(1, 3);
  for (let i = 0; i < list.length - 1; i++) if (y <= list[i + 1][0]) {
    const t = (y - list[i][0]) / (list[i + 1][0] - list[i][0]);
    return [lerp(list[i][1], list[i + 1][1], t), lerp(list[i][2], list[i + 1][2], t)];
  }
  return list[list.length - 1].slice(1, 3);
}
function sleeveProfile(ua, la, hand, cz, dress) {
  return {
    points: [
      new Vector3(ua.x * (dress ? 0.78 : 0.72), ua.y - (dress ? 0.024 : 0.035), cz),
      new Vector3(ua.x, ua.y - (dress ? 0.006 : 0), (ua.z + cz) / 2),
      ua.clone().lerp(la, 0.5), la, la.clone().lerp(hand, 0.5), la.clone().lerp(hand, 0.97),
    ],
    radii: dress ? [0.048, 0.054, 0.051, 0.046, 0.044, 0.043] : [0.075, 0.074, 0.064, 0.058, 0.052, 0.05],
  };
}

function dress(cb, B, L) {
  const coat = L.coat, dark = L.trousers ?? 0x16130f, boot = 0x0d0b09, shirt = L.shirt ?? 0xd8d2c2;
  const P = B.pelvis, S1 = B.spine_01, S3 = B.spine_03, N = B.neck_01, UAl = B.upperarm_l, UAr = B.upperarm_r;
  const cz = (S1.z + S3.z) / 2 + 0.01, hipY = P.y, waistY = S1.y + 0.04, chestY = S3.y + 0.04, shY = (UAl.y + UAr.y) / 2 + 0.035, neckY = N.y - 0.018;
  const shW = Math.abs(UAl.x - UAr.x) / 2 + 0.05;
  const torsoC = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'clavicle_l', 'clavicle_r', 'neck_01'];
  const torsoArmC = [...torsoC, 'upperarm_l', 'upperarm_r'];
  // refine a ring list: extra rings between existing ones, interpolated
  const refine = (list, n = 3) => { const out = []; for (let i = 0; i < list.length - 1; i++) for (let k = 0; k < n; k++) { const t = k / n; out.push(list[i].map((v, j) => lerp(v, list[i + 1][j], t))); } out.push(list[list.length - 1]); return out; };
  // legs
  for (const s of ['l', 'r']) {
    const th = B['thigh_' + s], ca = B['calf_' + s], ft = B['foot_' + s], ba = B['ball_' + s];
    if (!L.skirt) cb.add(tube([th.clone().add(new Vector3(0, 0.06, 0)), th.clone().lerp(ca, 0.5), ca, ca.clone().lerp(ft, 0.5), ft.clone().add(new Vector3(0, 0.03, 0))], [0.105, 0.085, 0.07, 0.062, 0.058]), dark, ['pelvis', 'thigh_' + s, 'calf_' + s, 'foot_' + s]);
    const toe = ba.clone().add(new Vector3(0, 0, 0.07));
    cb.add(tube([ft.clone().add(new Vector3(0, -0.01, -0.06)), ft.clone().lerp(ba, 0.5).setY(ft.y * 0.6), ba.clone().setY(0.04), toe.setY(0.035)], [[0.05, 0.055], [0.052, 0.05], [0.048, 0.035], [0.02, 0.02]], 10, true), boot, ['calf_' + s, 'foot_' + s, 'ball_' + s]);
    cb.add(tube([ca.clone().lerp(ft, 0.55), ft.clone().add(new Vector3(0, 0.02, 0))], [0.063, 0.06]), boot, ['calf_' + s, 'foot_' + s]);
  }
  // torso: coat (men) or bodice (women)
  const R = L.skirt
    ? [[waistY - 0.06, shW * 0.62, 0.13], [waistY, shW * 0.6, 0.125], [chestY - 0.06, shW * 0.72, 0.14], [chestY, shW * 0.8, 0.15]]
    : [[waistY - 0.1, shW * 0.78, 0.126], [waistY, shW * 0.75, 0.12], [chestY - 0.08, shW * 0.84, 0.114], [chestY, shW * 0.9, 0.108], [shY - 0.04, shW, 0.102], [shY - 0.008, shW * 0.9, 0.095], [neckY - 0.008, 0.098, 0.09], [neckY, 0.092, 0.084]];
  if (!L.skirt) { const hem = L.short ? hipY - 0.12 : B.calf_l.y + 0.12;
    R.unshift([hem, shW * 0.98, 0.17], [lerp(hem, hipY, 0.5), shW * 0.9, 0.155], [hipY, shW * 0.82, 0.14]); }
  const SE = L.skirt ? 2 : 2.6;
  const coatFront = (x, y) => {
    const [rx, rz] = ringAtHeight(R, y);
    return cz + rz * Math.max(0, 1 - Math.abs(x / rx) ** SE) ** (1 / SE);
  };
  cb.add(rings(refine(R.map(([y, rx, rz]) => [y, rx, rz, cz]), 2), 32, SE), coat, L.skirt ? torsoArmC : [...torsoArmC, 'thigh_l', 'thigh_r']);
  if (L.skirt) {
    // A scooped dress opening, not a standing collar. The shoulders remain covered.
    const shoulder = [shY - 0.035, shW * 0.95, 0.13, cz];
    const opening = [shY + 0.018, 0.115, 0.1, N.z + 0.025];
    const rows = refine([R[R.length - 1].concat(cz, 0), shoulder.concat(0.06), opening.concat(0.075)], 5);
    const neckline = rings(rows.map(r => r.slice(0, 4)), 32);
    const pos = neckline.attributes.position;
    for (let ring = 0; ring < rows.length; ring++) for (let k = 0; k < 32; k++) {
      const front = Math.max(0, Math.cos(k / 32 * Math.PI * 2));
      const i = ring * 32 + k;
      pos.setY(i, pos.getY(i) - rows[ring][4] * front ** 2);
    }
    cb.add(neckline, coat, torsoArmC);
  }
  // men: shirt front, lapels and cravat as thin strips that follow the coat surface 3 mm above it
  if (!L.skirt && !L.belt) {
    const vTop = neckY - 0.012, vBot = chestY - 0.07, rr = y => (y - vBot) / (vTop - vBot);
    const strip = (fl, fr, y0, y1, col, off = 0.003, rows = 14, cols = 4) => {
      const pos = [], idx = [];
      for (let j = 0; j <= rows; j++) { const y = lerp(y0, y1, j / rows), r = rr(y);
        for (let k = 0; k <= cols; k++) { const x = lerp(fl(r), fr(r), k / cols); pos.push(x, y, coatFront(x, y) + off); } }
      for (let j = 0; j < rows; j++) for (let k = 0; k < cols; k++) { const a = j * (cols + 1) + k, b = a + 1, c = a + cols + 1, d = c + 1; idx.push(a, b, c, b, d, c); }
      const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setIndex(idx); cb.add(g, col, torsoArmC); };
    const w = r => 0.012 + 0.062 * r, band = r => 0.026 + 0.016 * r, lapel = new Color(coat).lerp(new Color(0x6a6a70), 0.22).getHex();
    strip(r => -w(r), r => w(r), vBot, vTop, shade(shirt, 0.9));
    strip(r => -w(r) - band(r), r => -w(r), vBot, vTop, lapel, 0.004);
    strip(r => w(r), r => w(r) + band(r), vBot, vTop, lapel, 0.004);
    strip(() => -0.022, () => 0.022, vTop - 0.075, vTop, L.tie ?? 0x1a1416, 0.006, 4, 2);
  }
  // skirt
  if (L.skirt) { const sc = L.skirtCol ?? coat;
    cb.add(rings([[0.02, 0.42, 0.4, cz], [0.12, 0.41, 0.39, cz], [0.4, 0.35, 0.33, cz], [0.68, 0.27, 0.25, cz], [hipY, 0.2, 0.18, cz], [waistY - 0.04, shW * 0.64, 0.135, cz]]), sc, ['pelvis', 'spine_01']);
    if (L.apron) { cb.add(arc([[0.34, 0.37, 0.355, cz], [0.68, 0.29, 0.27, cz], [hipY, 0.222, 0.202, cz], [waistY - 0.04, shW * 0.67, 0.152, cz]], 0.75), 0xcdc4ae, ['pelvis', 'spine_01']);
      const bib = Array.from({ length: 13 }, (_, i) => {
        const y = lerp(waistY - 0.03, chestY + 0.02, i / 12), [rx, rz] = ringAtHeight(R, y);
        return [y, rx * 1.02, rz + 0.014, cz];
      });
      cb.add(arc(bib, 0.5), 0xcdc4ae, torsoArmC); }
  }
  // shirt front, cravat, lapels, buttons (men)
  if (!L.skirt) {
    const fz = cz + 0.116;
    for (let i = 0; i < 3; i++) { const b = new THREE.SphereGeometry(0.011, 6, 4); b.translate(L.belt ? 0 : -0.075, waistY - 0.06 + i * 0.09, fz + 0.005); cb.add(b, L.belt ? 0xb8b8b8 : 0x0a0908, torsoC); }
    const collar = rings([[N.y - 0.03, 0.091, 0.085, N.z + 0.015], [N.y - 0.006, 0.081, 0.073, N.z + 0.01]], 32);
    cb.add(collar, L.belt ? coat : shirt, ['neck_01', 'spine_03']);
    if (!L.belt) for (const side of [-1, 1]) {
      // Folded collar points sit on the shirt front and leave the jaw unobstructed.
      const g = new BufferGeometry(), pos = [], idx = [], rows = 8, cols = 3;
      for (let j = 0; j <= rows; j++) for (let k = 0; k <= cols; k++) {
        const t = j / rows, u = k / cols;
        const x = side * lerp(lerp(0.008, 0.021, t), lerp(0.07, 0.044, t), u);
        const y = N.y + lerp(lerp(-0.006, -0.032, t), lerp(-0.014, -0.045, t), u);
        const z = lerp(N.z + 0.084, coatFront(x, y) + 0.008, t);
        pos.push(x, y, y <= neckY ? Math.max(z, coatFront(x, y) + 0.008) : z);
      }
      for (let j = 0; j < rows; j++) for (let k = 0; k < cols; k++) {
        const a = j * (cols + 1) + k, b = a + 1, c = a + cols + 1, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
      g.setAttribute('position', new Float32BufferAttribute(pos, 3));
      g.setIndex(idx); cb.add(g, shirt, ['neck_01', 'spine_03']);
    }
    if (L.belt) { const belt = rings([[waistY - 0.03, shW * 0.77, 0.126, cz], [waistY + 0.02, shW * 0.77, 0.126, cz]], 32, SE); cb.add(belt, 0x0a0a0a, torsoC); }
  }
  if (L.shawl) cb.add(rings([[chestY - 0.1, shW * 0.86, 0.17, cz], [chestY, shW * 0.96, 0.172, cz], [shY, shW * 1.0, 0.15, cz], [neckY - 0.01, 0.085, 0.08, cz]]), L.shawl, torsoC);
  // Coats retain their padding; the dress shoulder surface meets its sleeves
  // directly, without separate spheres above the shoulder.
  if (!L.skirt) for (const s of ['l', 'r']) {
    const ua = B['upperarm_' + s], c = new Vector3(ua.x * 0.94, ua.y + 0.01, cz);
    const g = new THREE.SphereGeometry(1, 16, 12);
    g.scale(0.075, 0.068, 0.07);
    g.translate(c.x, c.y, c.z); cb.add(g, coat, ['clavicle_' + s, 'upperarm_' + s, 'spine_03']);
  }
  // sleeves
  for (const s of ['l', 'r']) {
    const ua = B['upperarm_' + s], la = B['lowerarm_' + s], h = B['hand_' + s];
    const sleeve = sleeveProfile(ua, la, h, cz, !!L.skirt);
    cb.add(tube(sleeve.points, sleeve.radii), coat, ['clavicle_' + s, 'upperarm_' + s, 'lowerarm_' + s, 'hand_' + s, 'spine_03']);
    cb.add(tube([la.clone().lerp(h, 0.93), la.clone().lerp(h, 1.02)], L.skirt ? [0.043, 0.042] : [0.046, 0.045]), L.skirt ? shade(coat, 1.2) : shirt, ['lowerarm_' + s, 'hand_' + s]);
  }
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
  body.geometry = visibleSkin(base, body, L);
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
  const cb = new ClothBuilder(base, body.skeleton); dress(cb, base.bind, L);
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
