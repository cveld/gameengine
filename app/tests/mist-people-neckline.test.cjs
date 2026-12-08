const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Exercise the CPU skin mask without a browser or a network-loaded Three.js.
class Attribute {
  constructor(array, size) { this.array = Float32Array.from(array); this.itemSize = size; this.count = array.length / size; }
  getX(i) { return this.array[i * this.itemSize]; }
  getY(i) { return this.array[i * this.itemSize + 1]; }
  getZ(i) { return this.array[i * this.itemSize + 2]; }
  getW(i) { return this.array[i * this.itemSize + 3]; }
  setXYZ(i, x, y, z) { this.array.set([x, y, z], i * this.itemSize); }
  setXYZW(i, x, y, z, w) { this.array.set([x, y, z, w], i * this.itemSize); }
  clone() { return new Attribute(this.array, this.itemSize); }
}
class InterleavedNormal extends Attribute {
  constructor(array) { super(array, 3); this.count = array.length / 5; }
  getX(i) { return this.array[i * 5 + 1]; }
  getY(i) { return this.array[i * 5 + 2]; }
  getZ(i) { return this.array[i * 5 + 3]; }
  setXYZ(i, x, y, z) { this.array.set([x, y, z], i * 5 + 1); }
  clone() { return new InterleavedNormal(this.array); }
}
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
  fromBufferAttribute(a, i) { return this.set(a.getX(i), a.getY(i), a.getZ(i)); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copy(p) { return this.set(p.x, p.y, p.z); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  lerp(p, t) { return this.set(this.x + (p.x - this.x) * t, this.y + (p.y - this.y) * t, this.z + (p.z - this.z) * t); }
  applyMatrix4() { return this; } // fixtures are already in identity bind space
}
class Geometry {
  constructor(attributes) { this.attributes = attributes; }
  clone() {
    return new Geometry(Object.fromEntries(Object.entries(this.attributes).map(([name, a]) =>
      [name, a.clone()])));
  }
  setAttribute(name, a) { this.attributes[name] = a; }
  computeVertexNormals() {
    this.normalsComputed = true;
    this.attributes.normal?.array.fill(0);
  }
}
const source = fs.readFileSync(path.join(__dirname, "../public/assets/mist-whitechapel/people3d.js"), "utf8");
const noop = class {};
const context = vm.createContext({ THREE: {
  Vector3, BufferAttribute: Attribute, MeshLambertMaterial: noop, Quaternion: noop, Euler: noop,
} });
vm.runInContext(source.replace(/^import .*;\r?$/gm, "").replace(/\bexport /g, "") +
  "\nglobalThis.subject = { visibleSkin, ringAtHeight, sleeveProfile };", context);
const { visibleSkin, ringAtHeight, sleeveProfile } = context.subject;

function fixture() {
  const positions = [
    0, 1.51, 0.02,       // throat
    0, 1.41, 0.10,       // upper chest in the dress opening
    0.20, 1.44, 0.02,    // covered shoulder
    0.10, 1.54, -0.16,   // exaggerated superhero trapezius
    0.105, 1.65, 0.02,   // head, never narrowed
    0.50, 1.10, 0.02,    // hand, below the neckline cut
  ];
  const indices = [1, 2, 2, 1, 0, 3].flatMap(i => [i, 0, 0, 0]);
  const geometry = new Geometry({
    position: new Attribute(positions, 3),
    normal: new Attribute(positions.map((_, i) => i % 3 === 2 ? 1 : 0), 3),
    skinIndex: new Attribute(indices, 4),
    skinWeight: new Attribute(positions.flatMap((_, i) => i % 3 ? [] : [1, 0, 0, 0]), 4),
  });
  const matrix = { clone() { return this; }, invert() { return this; } };
  return {
    base: { bind: {
      neck_01: { x: 0, y: 1.5, z: -0.04 }, Head: { x: 0, y: 1.58, z: -0.016 },
      upperarm_l: { y: 1.42 }, upperarm_r: { y: 1.42 },
    } },
    body: { geometry, bindMatrix: matrix, skeleton: {
      bones: ["Head", "neck_01", "spine_03", "hand_l"].map(name => ({ name })),
    } },
  };
}

test("the dress opening exposes upper-chest skin, while the shirt hides it", () => {
  const { base, body } = fixture();
  const dress = visibleSkin(base, body, { skirt: true });
  const shirt = visibleSkin(base, body, {});
  assert.ok(dress.attributes.aKeep.getX(1) > 0.5);
  assert.ok(shirt.attributes.aKeep.getX(1) < 0.5);
  for (const g of [dress, shirt]) {
    assert.ok(g.attributes.aKeep.getX(0) > 0.5, "the throat remains visible");
    assert.ok(g.attributes.aKeep.getX(2) < 0.5, "the shoulder is covered");
    assert.ok(g.attributes.aKeep.getX(4) > 0.5, "the head remains visible");
    assert.ok(g.attributes.aKeep.getX(5) >= 0.5, "hands remain visible");
  }
});

test("neck shaping retains continuous skin without changing the face or shared model", () => {
  const { base, body } = fixture();
  const original = Array.from(body.geometry.attributes.position.array);
  const g = visibleSkin(base, body, {});
  assert.ok(g.attributes.aKeep.getX(3) > 0.5);
  assert.ok(g.attributes.position.getZ(3) > original[11], "the broad back of the neck is tapered");
  assert.deepEqual(Array.from(g.attributes.position.array.slice(12, 15)), original.slice(12, 15));
  assert.deepEqual(Array.from(g.attributes.normal.array.slice(12, 15)),
    Array.from(body.geometry.attributes.normal.array.slice(12, 15)), "authored face normals are preserved");
  assert.deepEqual(Array.from(body.geometry.attributes.position.array), original);
  assert.equal(body.geometry.attributes.aKeep, undefined);
  assert.deepEqual(Array.from(g.attributes.skinWeight.array.slice(16, 20)),
    Array.from(body.geometry.attributes.skinWeight.array.slice(16, 20)), "face weights remain unchanged");
  assert.notDeepEqual(Array.from(g.attributes.skinWeight.array.slice(12, 16)),
    Array.from(body.geometry.attributes.skinWeight.array.slice(12, 16)), "reshaped neck skin follows neck/head joints");
  assert.equal(g.normalsComputed, true);
});

test("shirt and collar surface interpolation uses the right ring at the ends and between rings", () => {
  const list = [[1, 0.2, 0.12], [1.4, 0.15, 0.10], [1.5, 0.09, 0.08]];
  assert.deepEqual(Array.from(ringAtHeight(list, 0.8)), [0.2, 0.12]);
  assert.deepEqual(Array.from(ringAtHeight(list, 1.6)), [0.09, 0.08]);
  const middle = ringAtHeight(list, 1.45);
  assert.ok(Math.abs(middle[0] - 0.12) < 1e-8);
  assert.ok(Math.abs(middle[1] - 0.09) < 1e-8);
});

test("interleaved GLTF normals are read through accessors, not as packed xyz", () => {
  const { base, body } = fixture();
  body.geometry.attributes.normal = new InterleavedNormal(
    Array.from({ length: 6 }, () => [99, 0, 0, 1, 99]).flat());
  const g = visibleSkin(base, body, {});
  const n = g.attributes.normal;
  assert.deepEqual([n.getX(4), n.getY(4), n.getZ(4)], [0, 0, 1]);
});

test("wrist-transition vertices at neck height in the bind pose are not pulled into the neck", () => {
  const { base, body } = fixture();
  body.geometry.attributes.position.setXYZ(5, 0.5, 1.51, 0.02);
  body.geometry.attributes.skinIndex.setXYZW(5, 3, 2, 0, 0);
  body.geometry.attributes.skinWeight.setXYZW(5, 0.4, 0.6, 0, 0);
  const g = visibleSkin(base, body, {});
  assert.deepEqual(Array.from(g.attributes.position.array.slice(15, 18)),
    Array.from(body.geometry.attributes.position.array.slice(15, 18)));
});

test("dress sleeves have a slimmer integrated shoulder without changing coat sleeves", () => {
  const ua = new Vector3(0.15, 1.42, -0.05), la = new Vector3(0.3, 1.12, 0), h = new Vector3(0.4, 0.92, 0);
  const dress = sleeveProfile(ua, la, h, 0.01, true);
  const coat = sleeveProfile(ua, la, h, 0.01, false);
  assert.deepEqual(Array.from(coat.radii), [0.075, 0.074, 0.064, 0.058, 0.052, 0.05]);
  assert.ok(dress.radii.every((r, i) => r < coat.radii[i]));
  assert.ok(dress.points[0].x < ua.x && dress.points[0].y < ua.y, "the sleeve begins below the covered shoulder, clear of the neckline");
  assert.ok(dress.points[1].y > dress.points[0].y && dress.points[1].y <= ua.y,
    "the sleeve rises gently into the horizontal bind-pose arm without a downward kink");
  assert.deepEqual(dress.points[5], coat.points[5], "cuffs still end at the same wrist position");
});

test("dress sleeve joins are mirrored and leave the source bone positions unchanged", () => {
  const ua = new Vector3(0.15, 1.42, -0.05), la = new Vector3(0.3, 1.12, 0), hand = new Vector3(0.4, 0.92, 0);
  const left = sleeveProfile(ua, la, hand, 0.01, true);
  const right = sleeveProfile(new Vector3(-ua.x, ua.y, ua.z), new Vector3(-la.x, la.y, la.z), new Vector3(-hand.x, hand.y, hand.z), 0.01, true);
  for (let i = 0; i < left.points.length; i++) {
    assert.equal(left.points[i].x, -right.points[i].x);
    assert.equal(left.points[i].y, right.points[i].y);
    assert.equal(left.points[i].z, right.points[i].z);
  }
  assert.deepEqual(ua, new Vector3(0.15, 1.42, -0.05));
});
