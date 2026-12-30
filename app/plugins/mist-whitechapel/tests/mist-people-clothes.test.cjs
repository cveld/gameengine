const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Cuts the clothes out of the real models, without a browser or Three.js.
const pub = path.join(__dirname, "../public");
let G;
const people = {};

function readModel(file) {
  const b = fs.readFileSync(file), jsonLength = b.readUInt32LE(12);
  const gltf = JSON.parse(b.subarray(20, 20 + jsonLength)), bin = b.subarray(28 + jsonLength);
  const read = i => {
    const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
    const n = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type];
    const [size, get, max] = { 5121: [1, "readUInt8", 255], 5123: [2, "readUInt16LE", 65535], 5125: [4, "readUInt32LE", 1], 5126: [4, "readFloatLE", 1] }[a.componentType];
    const start = (v.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = v.byteStride ?? n * size, out = [];
    for (let k = 0; k < a.count; k++) for (let j = 0; j < n; j++) out.push(bin[get](start + k * stride + j * size) / (a.normalized ? max : 1));
    return out;
  };
  const node = gltf.nodes.find(n => n.mesh !== undefined && gltf.materials[gltf.meshes[n.mesh].primitives[0].material].name.startsWith("MI_Superhero"));
  const { attributes: A, indices } = gltf.meshes[node.mesh].primitives[0], skin = gltf.skins[node.skin];
  const names = skin.joints.map(j => gltf.nodes[j].name), inverse = read(skin.inverseBindMatrices), bones = {};
  names.forEach((name, i) => { // position of a rigid inverse bind matrix: -R^T t
    const m = inverse.slice(i * 16, i * 16 + 16), p = [0, 1, 2].map(c => -(m[c * 4] * m[12] + m[c * 4 + 1] * m[13] + m[c * 4 + 2] * m[14]));
    bones[name] = { x: p[0], y: p[1], z: p[2] };
  });
  return { names, bones, mesh: { pos: read(A.POSITION), si: read(A.JOINTS_0), sw: read(A.WEIGHTS_0), index: read(indices) } };
}

before(async () => {
  G = await import("data:text/javascript;base64," + fs.readFileSync(path.join(pub, "garments.js")).toString("base64"));
  for (const [who, skirt] of [["man", false], ["woman", true]]) {
    const model = readModel(path.join(pub, "models", who + ".glb")), M = G.measures(model.bones, skirt);
    const S = G.prepareSurface(model.mesh, M);
    const coat = G.cut(S, [(x, y) => y - M.waistY, (x, y, z) => -G.neckline(M, x, y, z), x => M.wristX - 0.012 - Math.abs(x)], () => 0.01);
    people[who] = { ...model, M, S, coat };
  }
});

for (const who of ["man", "woman"]) {
  test(`${who}: torso, shoulders and both sleeves are one connected surface`, () => {
    const { coat, M } = people[who], root = Array.from({ length: coat.pos.length / 3 }, (_, i) => i);
    const find = i => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
    for (let i = 0; i < coat.index.length; i += 3) { root[find(coat.index[i])] = find(coat.index[i + 1]); root[find(coat.index[i + 1])] = find(coat.index[i + 2]); }
    assert.equal(new Set(coat.index.map(find)).size, 1);
    const xs = coat.index.map(i => coat.pos[i * 3]);
    assert.ok(Math.max(...xs) > M.wristX - 0.03 && Math.min(...xs) < -M.wristX + 0.03, "reaches both wrists");
  });

  test(`${who}: the only open edges are the waist, the neckline and the two wrists`, () => {
    const { coat, M } = people[who], edges = new Map();
    for (let i = 0; i < coat.index.length; i += 3) for (let k = 0; k < 3; k++) {
      const key = [coat.index[i + k], coat.index[i + (k + 1) % 3]].sort((a, b) => a - b).join();
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    for (const [key, uses] of edges) if (uses === 1) for (const v of key.split(",")) {
      const [x, y, z] = coat.pos.slice(v * 3, v * 3 + 3);
      const gap = Math.min(Math.abs(y - M.waistY), Math.abs(G.neckline(M, x, y, z)), Math.abs(Math.abs(x) - M.wristX + 0.012));
      assert.ok(gap < 0.025, `hole in the cloth at ${[x, y, z].map(c => c.toFixed(3))}`);
    }
  });

  test(`${who}: shoulders follow the arm and shoulder bones`, () => {
    const { coat, M, names } = people[who]; let seen = 0;
    for (let v = 0; v < coat.pos.length / 3; v++) {
      const w = coat.sw.slice(v * 4, v * 4 + 4);
      assert.ok(Math.abs(w.reduce((a, b) => a + b) - 1) < 1e-6);
      if (Math.abs(Math.abs(coat.pos[v * 3]) - M.shoulderX - 0.05) > 0.02) continue;
      const side = coat.pos[v * 3] > 0 ? "_l" : "_r"; seen++;
      const arm = w.reduce((s, k, j) => s + (/^(clavicle|upperarm|lowerarm)/.test(names[coat.si[v * 4 + j]]) && names[coat.si[v * 4 + j]].endsWith(side) ? k : 0), 0);
      assert.ok(arm > 0.5, `shoulder vertex follows its arm for only ${arm}`);
    }
    assert.ok(seen > 20);
  });

  test(`${who}: head, throat and hands are bare; chest, shoulders and arms are not`, () => {
    const { M, bones: B } = people[who], bare = (x, y, z) => G.bareSkin(M, x, y, z) >= 0;
    assert.ok(bare(0, B.Head.y + 0.1, B.Head.z + 0.08));
    assert.ok(bare(0, B.neck_01.y + 0.04, B.neck_01.z + 0.06));
    assert.ok(bare(M.wristX + 0.03, B.hand_l.y, B.hand_l.z));
    for (const x of [-1, 1]) {
      assert.ok(!bare(x * M.shoulderX, B.upperarm_l.y + 0.05, B.upperarm_l.z), "shoulder");
      assert.ok(!bare(x * (M.wristX - 0.1), B.hand_l.y, B.hand_l.z), "forearm");
    }
    assert.equal(bare(0, M.shY - 0.03, 0.08), who === "woman", "only a dress shows the upper chest");
  });

  test(`${who}: hanging cloth stays outside hips and legs`, () => {
    const { S, M, bones: B } = people[who], gap = 0.02;
    const D = G.drape(S, M.waistY, B.calf_l.y, -0.01, { gap, flare: () => 0.02 });
    for (const { y, r } of D) G.outline(S, y, -0.01, r.length).forEach((body, k) => assert.ok(r[k] >= body + gap * 0.69, `body comes through at y=${y}`));
  });
}

test("cut() makes exact corners and around() fills the rest without overlap", () => {
  const S = { n: 4, pos: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], nor: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], si: Array(16).fill(0), sw: Array(4).fill([1, 0, 0, 0]).flat(), tris: [0, 1, 2, 0, 2, 3] };
  const area = g => { let s = 0; for (let i = 0; i < g.index.length; i += 3) { const [a, b, c] = [0, 1, 2].map(k => g.index[i + k] * 3), p = g.pos; s += ((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) / 2; } return s; };
  const hole = [x => x - 0.25, x => 0.75 - x, (x, y) => y - 0.5];
  assert.ok(Math.abs(area(G.cut(S, hole, () => 0)) - 0.25) < 1e-9);
  const rest = G.around([], hole).reduce((s, part) => s + area(G.cut(S, part, () => 0)), 0);
  assert.ok(Math.abs(rest - 0.75) < 1e-9);
});
