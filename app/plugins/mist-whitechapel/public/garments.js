// Clothes cut from the body mesh itself. No three.js here, so node tests can run it on the real models.
// A garment is a piece of the (smoothed, slightly inflated) body surface and keeps the authored
// skin weights: torso, shoulders and sleeves are one surface that bends exactly like the body.

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp01 = t => Math.max(0, Math.min(1, t));
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// Measurements shared by the clothes and the skin mask, from the bind-pose bones.
export function measures(B, skirt) {
  const shY = (B.upperarm_l.y + B.upperarm_r.y) / 2 + 0.035;
  return {
    skirt: !!skirt, N: B.neck_01, shY, hipY: B.pelvis.y, waistY: B.spine_01.y + (skirt ? 0.02 : 0.03),
    chestY: B.spine_03.y + 0.04, wristX: Math.abs(B.hand_l.x), shoulderX: Math.abs(B.upperarm_l.x),
  };
}
// Signed distance-like height above the neckline: positive is bare skin, negative is covered.
export function neckline(M, x, y, z) {
  // The x term keeps shoulders covered and is smooth on purpose: a hard limit would notch the edge.
  const ax = Math.abs(x), N = M.N;
  if (!M.skirt) return y - (N.y + 0.024 - 0.25 * (z - N.z)) - 25 * Math.max(0, ax - 0.07) ** 2;
  const front = M.shY - 0.055 + 6 * ax ** 2, back = M.shY + 0.012 + 14 * Math.max(0, ax - 0.06) ** 2;
  return y - lerp(back, front, smooth(N.z - 0.03, N.z + 0.07, z));
}
// Bare skin: above the neckline and past the wrists, with a margin that stays under the cloth.
export function bareSkin(M, x, y, z) {
  return Math.max(neckline(M, x, y, z) + 0.014, Math.abs(x) - (M.wristX - 0.012));
}

// Weld split vertices, then relax the surface so that muscles do not show through the clothes.
// pos: xyz per vertex, si/sw: 4 bone indices/weights per vertex, index: triangles.
export function prepareSurface({ pos, si, sw, index }, M) {
  const ids = new Map(), map = new Int32Array(pos.length / 3), P = [], SI = [], SW = [];
  for (let v = 0; v < map.length; v++) {
    const k = [0, 1, 2].map(j => Math.round(pos[v * 3 + j] * 1e4)).join();
    let id = ids.get(k);
    if (id === undefined) {
      ids.set(k, id = P.length / 3);
      for (let j = 0; j < 3; j++) P.push(pos[v * 3 + j]);
      for (let j = 0; j < 4; j++) { SI.push(si[v * 4 + j]); SW.push(sw[v * 4 + j]); }
    }
    map[v] = id;
  }
  const n = P.length / 3, tris = [], near = Array.from({ length: n }, () => new Set());
  for (let i = 0; i < index.length; i += 3) {
    const a = map[index[i]], b = map[index[i + 1]], c = map[index[i + 2]];
    if (a === b || b === c || a === c) continue;
    tris.push(a, b, c); near[a].add(b).add(c); near[b].add(a).add(c); near[c].add(a).add(b);
  }
  const links = near.map(s => [...s]);
  let cur = Float64Array.from(P);
  for (let it = 0; it < 24; it++) {
    const next = cur.slice();
    for (let v = 0; v < n; v++) { const l = links[v]; if (!l.length) continue;
      for (let j = 0; j < 3; j++) { let s = 0; for (const q of l) s += cur[q * 3 + j]; next[v * 3 + j] = lerp(cur[v * 3 + j], s / l.length, 0.6); } }
    cur = next;
  }
  // Follow the real skin closely where the two meet: at the neckline and the wrists.
  for (let v = 0; v < n; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    const k = smooth(0, 0.07, -neckline(M, x, y, z)) * smooth(0, 0.08, M.wristX - Math.abs(x));
    for (let j = 0; j < 3; j++) cur[v * 3 + j] = lerp(P[v * 3 + j], cur[v * 3 + j], k);
  }
  const S = { n, pos: cur, si: SI, sw: SW, tris };
  // Even out the directions the cloth is pushed in, or the free edges (collar, hems) become ragged.
  S.nor = normals(cur, tris);
  for (let it = 0; it < 4; it++) S.nor = S.nor.map((c, i) => { const l = links[(i - i % 3) / 3]; let s = c; for (const q of l) s += S.nor[q * 3 + i % 3]; return s / (l.length + 1); });
  for (let v = 0; v < n; v++) { const l = Math.hypot(S.nor[v * 3], S.nor[v * 3 + 1], S.nor[v * 3 + 2]) || 1; for (let j = 0; j < 3; j++) S.nor[v * 3 + j] /= l; }
  return S;
}
export function normals(pos, tris) {
  const nor = new Float64Array(pos.length);
  for (let i = 0; i < tris.length; i += 3) {
    const [a, b, c] = [tris[i] * 3, tris[i + 1] * 3, tris[i + 2] * 3];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const f = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const q of [a, b, c]) for (let j = 0; j < 3; j++) nor[q + j] += f[j];
  }
  for (let i = 0; i < nor.length; i += 3) { const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1; for (let j = 0; j < 3; j++) nor[i + j] /= l; }
  return nor;
}

// Cut the part where every field(x, y, z) >= 0 out of the surface and push it out along the normals
// by offset(x, y, z). The fields are applied one after the other to each triangle, so an edge is
// straight where its field is linear and corners between two edges are exact.
export function cut(S, fields, offset) {
  const out = { pos: [], nor: [], si: [], sw: [], index: [] }, ids = new Map(), corner = [];
  const at = v => corner[v] ??= { p: [0, 1, 2].map(j => S.pos[v * 3 + j]), q: [0, 1, 2].map(j => S.nor[v * 3 + j]), w: new Map([0, 1, 2, 3].filter(j => S.sw[v * 4 + j] > 0).map(j => [S.si[v * 4 + j], S.sw[v * 4 + j]])) };
  const between = (a, b, t) => {
    const w = new Map(); for (const [m, k] of [[a.w, 1 - t], [b.w, t]]) for (const [i, s] of m) w.set(i, (w.get(i) ?? 0) + s * k);
    return { p: a.p.map((v, j) => lerp(v, b.p[j], t)), q: a.q.map((v, j) => lerp(v, b.q[j], t)), w };
  };
  const emit = c => {
    if (c.id !== undefined) return c.id;
    const key = c.p.map(v => Math.round(v * 1e6)).join(); let id = ids.get(key);
    if (id === undefined) {
      ids.set(key, id = out.pos.length / 3);
      const l = Math.hypot(...c.q) || 1, o = offset(...c.p);
      for (let j = 0; j < 3; j++) { out.pos.push(c.p[j] + c.q[j] / l * o); out.nor.push(c.q[j] / l); }
      const top = [...c.w].sort((x, y) => y[1] - x[1]).slice(0, 4), sum = top.reduce((s, e) => s + e[1], 0) || 1;
      for (let j = 0; j < 4; j++) { out.si.push(top[j]?.[0] ?? 0); out.sw.push((top[j]?.[1] ?? 0) / sum); }
    }
    return c.id = id;
  };
  for (let i = 0; i < S.tris.length; i += 3) {
    let poly = [at(S.tris[i]), at(S.tris[i + 1]), at(S.tris[i + 2])];
    for (const field of fields) {
      const f = poly.map(c => field(...c.p));
      if (f.every(v => v >= 0)) continue;
      const next = [];
      for (let k = 0; k < poly.length; k++) {
        const m = (k + 1) % poly.length;
        if (f[k] >= 0) next.push(poly[k]);
        // always interpolate from the inside corner, so that both triangles on an edge agree
        if (f[k] >= 0 !== f[m] >= 0) next.push(f[k] >= 0 ? between(poly[k], poly[m], f[k] / (f[k] - f[m])) : between(poly[m], poly[k], f[m] / (f[m] - f[k])));
      }
      poly = next; if (poly.length < 3) break;
    }
    for (let k = 2; k < poly.length; k++) {
      const t = [emit(poly[0]), emit(poly[k - 1]), emit(poly[k])];
      if (t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]) out.index.push(...t);
    }
  }
  return out;
}
// Everything inside `within` but outside the intersection of `hole`, as lists of fields for cut().
export function around(within, hole) {
  return hole.map((h, i) => [...within, ...hole.slice(0, i), (x, y, z) => -h(x, y, z)]);
}

// Outline of torso and legs at height y: the radius in each of seg directions around (0, cz).
export function outline(S, y, cz, seg, maxX = 0.3) {
  const r = new Float64Array(seg);
  for (let i = 0; i < S.tris.length; i += 3) {
    const hit = [];
    for (let k = 0; k < 3; k++) {
      const a = S.tris[i + k] * 3, b = S.tris[i + (k + 1) % 3] * 3, ya = S.pos[a + 1] - y, yb = S.pos[b + 1] - y;
      if (ya < 0 === yb < 0) continue;
      const t = ya / (ya - yb); hit.push([lerp(S.pos[a], S.pos[b], t), lerp(S.pos[a + 2], S.pos[b + 2], t) - cz]);
    }
    if (hit.length < 2 || Math.abs(hit[0][0]) > maxX) continue;
    const [[x0, z0], [x1, z1]] = hit;
    for (let k = 0; k < seg; k++) {
      const s = Math.sin(k / seg * Math.PI * 2), c = Math.cos(k / seg * Math.PI * 2), d0 = x0 * c - z0 * s, d1 = x1 * c - z1 * s;
      if (d0 < 0 === d1 < 0) continue;
      const t = d0 / (d0 - d1), d = lerp(x0, x1, t) * s + lerp(z0, z1, t) * c;
      if (d > r[k]) r[k] = d;
    }
  }
  return r;
}
// Hanging cloth (coat tails, skirt): from the waist outline downwards it only ever gets wider,
// so hips and seat cannot come through. flare: extra radius per metre at drop d.
export function drape(S, top, hem, cz, { gap, flare, rows = 14, seg = 40 }) {
  const out = [];
  for (let i = 0; i <= rows; i++) {
    const y = lerp(top, hem, i / rows), body = outline(S, y, cz, seg), prev = out[i - 1]?.r;
    let r = body.map((b, k) => Math.max(b + gap, prev ? prev[k] + flare(top - y) * (top - hem) / rows : 0));
    if (i) for (let n = 0; n < 3; n++) r = r.map((v, k) => Math.max(body[k] + gap * 0.7, (r[(k + seg - 1) % seg] + 2 * v + r[(k + 1) % seg]) / 4));
    out.push({ y, r });
  }
  return out;
}
export function drapeRadius(D, y, angle) {
  const at = r => { const a = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * r.length, k = Math.floor(a); return lerp(r[k % r.length], r[(k + 1) % r.length], a - k); };
  let i = 0; while (i < D.length - 2 && y < D[i + 1].y) i++;
  return lerp(at(D[i].r), at(D[i + 1].r), clamp01((D[i].y - y) / (D[i].y - D[i + 1].y)));
}
