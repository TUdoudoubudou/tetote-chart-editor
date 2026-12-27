/* VMD -> VRM retargeting, ported from JLChnToZ/vrm-dance-viewer (MIT).
 *
 * Source files:
 *   src/worker/loaders/vmd2vrmanim.ts
 *   src/worker/loaders/vmd2vrmanim.binding.ts
 *   src/worker/vrm-ik-handler.ts
 *
 * Why this module exists: we tried mirroring raw VRM bones through a shadow
 * skeleton (mmd-shadow.js). That is a Unity-side solution: Unity has no
 * normalized humanoid layer, so SBLS builds a MMD-shaped shadow hierarchy.
 * three-vrm DOES have one -- getNormalizedBoneNode() bones have identity rest
 * rotations, exactly like MMD bones. Writing there removes the entire
 * rest-pose correction problem. This module writes normalized bones and lets
 * vrm.update() bake them back to the model's real skeleton.
 *
 * The server (editor_server.py) already parses VMD into raw tracks:
 *   format: mmd-shadow/1
 *   tracks[name] = [[t, px,py,pz, qx,qy,qz,qw, bez0..15], ...]
 * No bone mapping / mirroring is done server side; everything happens here.
 */
import * as THREE from 'three';

const V = THREE.Vector3, Q = THREE.Quaternion;

// MMD bone name -> three-vrm humanoid bone name.
const BONE_MAP = new Map([
  ['下半身', 'hips'], ['上半身', 'spine'], ['上半身2', 'chest'],
  ['首', 'neck'], ['頭', 'head'], ['左目', 'leftEye'], ['右目', 'rightEye'],
  ['左肩', 'leftShoulder'], ['左腕', 'leftUpperArm'],
  ['左ひじ', 'leftLowerArm'], ['左手首', 'leftHand'],
  ['左親指０', 'leftThumbProximal'], ['左親指１', 'leftThumbMetacarpal'],
  ['左親指２', 'leftThumbDistal'],
  ['左人指１', 'leftIndexProximal'], ['左人指２', 'leftIndexIntermediate'],
  ['左人指３', 'leftIndexDistal'],
  ['左中指１', 'leftMiddleProximal'], ['左中指２', 'leftMiddleIntermediate'],
  ['左中指３', 'leftMiddleDistal'],
  ['左薬指１', 'leftRingProximal'], ['左薬指２', 'leftRingIntermediate'],
  ['左薬指３', 'leftRingDistal'],
  ['左小指１', 'leftLittleProximal'], ['左小指２', 'leftLittleIntermediate'],
  ['左小指３', 'leftLittleDistal'],
  ['右肩', 'rightShoulder'], ['右腕', 'rightUpperArm'],
  ['右ひじ', 'rightLowerArm'], ['右手首', 'rightHand'],
  ['右親指０', 'rightThumbProximal'], ['右親指１', 'rightThumbMetacarpal'],
  ['右親指２', 'rightThumbDistal'],
  ['右人指１', 'rightIndexProximal'], ['右人指２', 'rightIndexIntermediate'],
  ['右人指３', 'rightIndexDistal'],
  ['右中指１', 'rightMiddleProximal'], ['右中指２', 'rightMiddleIntermediate'],
  ['右中指３', 'rightMiddleDistal'],
  ['右薬指１', 'rightRingProximal'], ['右薬指２', 'rightRingIntermediate'],
  ['右薬指３', 'rightRingDistal'],
  ['右小指１', 'rightLittleProximal'], ['右小指２', 'rightLittleIntermediate'],
  ['右小指３', 'rightLittleDistal'],
  ['左足', 'leftUpperLeg'], ['左ひざ', 'leftLowerLeg'],
  ['左足首', 'leftFoot'], ['左つま先', 'leftToes'],
  ['右足', 'rightUpperLeg'], ['右ひざ', 'rightLowerLeg'],
  ['右足首', 'rightFoot'], ['右つま先', 'rightToes'],
]);
const IK_MAP = new Map([
  ['左足ＩＫ', 'leftFoot'], ['左つま先ＩＫ', 'leftToes'],
  ['右足ＩＫ', 'rightFoot'], ['右つま先ＩＫ', 'rightToes'],
  // Half-width variants seen in some exporters.
  ['左足IK', 'leftFoot'], ['左つま先IK', 'leftToes'],
  ['右足IK', 'rightFoot'], ['右つま先IK', 'rightToes'],
]);
const ALL_NAMES = new Set([...BONE_MAP.keys(), ...IK_MAP.keys(),
  '全ての親', 'センター', 'グルーブ']);

// Initial IK target offsets (from the original project). These encode the
// relationship between MMD's IK bone position and the VRM normalized bones.
const IK_INIT = {
  'センター':       { x: 0,  y: 1,  z: 0,  s: 10 },
  '左足ＩＫ':       { x: 1,  y: 1,  z: 0,  s: 10, dx: true },
  '右足ＩＫ':       { x: -1, y: 1,  z: 0,  s: 10, dx: true },
  '左つま先ＩＫ':   { x: 0,  y: -1, z: -1, s: 10, oy: 2.5, dx: true, dz: true },
  '右つま先ＩＫ':   { x: 0,  y: -1, z: -1, s: 10, oy: 2.5, dx: true, dz: true },
};

const Z_30_CW = new Q().setFromAxisAngle(new V(0, 0, 1), 30 * Math.PI / 180);
const Z_30_CCW = Z_30_CW.clone().invert();
const V0 = new V(), Q0 = new Q();
const Q_ID = new Q();

// --- timeline primitives --------------------------------------------------
function lerpKey(tl, frame) {
  if (!tl || !tl.length) return { frame, pos: new V(), rot: new Q(), isNew: true };
  const next = tl.findIndex(k => frame < k.frame);
  if (next === 0) return tl[0];
  if (next === -1) return tl[tl.length - 1];
  const a = tl[next - 1], b = tl[next];
  const u = (frame - a.frame) / (b.frame - a.frame || 1);
  return {
    bone: tl[0].bone, frame,
    pos: a.pos.clone().lerp(b.pos, u),
    rot: a.rot.clone().slerp(b.rot, u),
    isNew: true,
  };
}

function mergeTimelines(map, ...keys) {
  const tls = keys.map(k => Array.isArray(k) ? k : map.get(k)).filter(k => k && k.length);
  let bone = '';
  const last = keys[keys.length - 1];
  if (typeof last === 'string') bone = last;
  else bone = tls[tls.length - 1][0]?.bone || '';
  const out = [];
  for (const tl of tls) for (const f of tl) {
    const fr = f.frame;
    if (out[fr] != null) continue;
    const pos = new V(), rot = new Q();
    for (const otl of tls) {
      if (!otl.length) continue;
      const f2 = otl[0].bone === f.bone ? f : lerpKey(otl, fr);
      pos.add(V0.copy(f2.pos).applyQuaternion(rot));
      rot.multiply(f2.rot);
    }
    out[fr] = { bone, frame: fr, pos, rot };
  }
  return out.filter(Boolean);
}

function localizeTimeline(parent, child) {
  const bone = child[0].bone;
  const out = [];
  let isChild = false;
  for (const tl of [parent, child]) for (const f of tl) {
    const fr = f.frame;
    if (out[fr] != null) continue;
    const fp = isChild ? lerpKey(parent, fr) : f;
    const fc = isChild ? f : lerpKey(child, fr);
    out[fr] = {
      bone, frame: fr,
      pos: (fc.isNew ? fc.pos : fc.pos.clone()).sub(fp.pos),
      rot: (fc.isNew ? fc.rot : fc.rot.clone()).multiply(Q0.copy(fp.rot).invert()),
    };
  }
  return out.filter(Boolean);
}

function offsetTimeline(bone, raw) {
  const init = IK_INIT[bone] || { x: 0, y: 0, z: 0, s: 1 };
  const mk = (v, iv, d, s, o) => d || (isNaN(v) ? iv : v * (s ?? 1) + (o ?? 0));
  return [{
    bone: bone + 'Offset', frame: 0,
    pos: raw ? new V(
      mk(raw[0], init.x, init.dx, init.sx ?? init.s, init.ox ?? init.o),
      mk(raw[1], init.y, init.dy, init.sy ?? init.s, init.oy ?? init.o),
      mk(raw[2], init.z, init.dz, init.sz ?? init.s, init.oz ?? init.o)) :
      new V(init.x, init.y, init.z),
    rot: new Q(),
  }];
}

// Sum local positions from `to` up to (and including) `from`.
function calcOffset(from, to) {
  if (!from || !to) return undefined;
  const chain = [to];
  let cur = to;
  while (cur.parent && cur !== from) { cur = cur.parent; chain.push(cur); }
  if (cur == null) return undefined;
  chain.reverse();
  const p = new V();
  for (const n of chain) p.add(n.position);
  return p.toArray();
}

export function vrmOffsets(vrm) {
  const h = vrm.humanoid;
  if (!h) return {};
  const pose = h.getNormalizedPose();
  h.resetNormalizedPose();
  const n = name => h.getNormalizedBoneNode(name);
  const hips = n('hips'), lFoot = n('leftFoot'), lToe = n('leftToes');
  const rFoot = n('rightFoot'), rToe = n('rightToes');
  const off = {
    hipsOffset:   calcOffset(hips, hips),
    leftFootOffset: calcOffset(hips, lFoot),
    leftToeOffset:  calcOffset(lFoot, lToe),
    rightFootOffset: calcOffset(hips, rFoot),
    rightToeOffset:  calcOffset(rFoot, rToe),
  };
  if (pose) h.setNormalizedPose(pose);
  return off;
}

// --- VMD track -> timelines ----------------------------------------------
function convert(doc, off) {
  const map = new Map();
  for (const name of ALL_NAMES) map.set(name, []);
  let last = 0;
  for (const [name, keys] of Object.entries(doc.tracks || {})) {
    if (!ALL_NAMES.has(name)) continue;
    for (const k of keys) {
      const fr = Math.round(k[0] * 30);
      if (fr > last) last = fr;
      map.get(name).push({
        bone: name, frame: fr,
        pos: new V(k[1], k[2], k[3]),
        rot: new Q(k[4], k[5], k[6], k[7]).normalize(),
      });
    }
  }
  for (const tl of map.values()) tl.sort((a, b) => a.frame - b.frame);

  // merge VMD's distributed translation bones into hips + IK targets
  const center = mergeTimelines(map, 'センター', offsetTimeline('センター', off.hipsOffset));
  const hipsTl = mergeTimelines(map, '全ての親', center, '下半身');
  map.set('上半身', localizeTimeline(hipsTl, mergeTimelines(map, '全ての親', center, '下半身')));
  map.set('下半身', hipsTl);

  const lf = offsetTimeline('左足ＩＫ', off.leftFootOffset);
  const rf = offsetTimeline('右足ＩＫ', off.rightFootOffset);
  if (map.get('左つま先ＩＫ')?.length) map.set('左つま先ＩＫ',
    mergeTimelines(map, '全ての親', lf, '右足ＩＫ',
      offsetTimeline('右つま先ＩＫ', off.leftToeOffset), '左つま先ＩＫ'));
  if (map.get('右つま先ＩＫ')?.length) map.set('右つま先ＩＫ',
    mergeTimelines(map, '全ての親', rf, '右足ＩＫ',
      offsetTimeline('右つま先ＩＫ', off.rightToeOffset), '右つま先ＩＫ'));
  if (map.get('左足ＩＫ')?.length) map.set('左足ＩＫ', mergeTimelines(map, '全ての親', lf, '左足ＩＫ'));
  if (map.get('右足ＩＫ')?.length) map.set('右足ＩＫ', mergeTimelines(map, '全ての親', rf, '右足ＩＫ'));
  map.delete('センター'); map.delete('全ての親'); map.delete('グルーブ');

  const timelines = [];
  for (const [name, tl] of map) {
    if (!tl.length) continue;
    const target = BONE_MAP.get(name) || IK_MAP.get(name);
    if (!target) continue;
    const isIK = !BONE_MAP.has(name) && IK_MAP.has(name);
    const times = [], rot = [], pos = [];
    for (const f of tl) {
      // MMD (left-handed, +Z forward) -> three.js (right-handed, +Z toward viewer)
      f.pos.x *= -1; f.rot.x *= -1; f.rot.w *= -1;
      switch (name) {
        case '左腕': f.rot.multiply(Z_30_CW); break;
        case '右腕': f.rot.multiply(Z_30_CCW); break;
        case '左ひじ': case '左手首':
        case '左親指０': case '左親指１': case '左親指２':
        case '左人指１': case '左人指２': case '左人指３':
        case '左中指１': case '左中指２': case '左中指３':
        case '左薬指１': case '左薬指２': case '左薬指３':
        case '左小指１': case '左小指２': case '左小指３':
          f.rot.premultiply(Z_30_CCW).multiply(Z_30_CW); break;
        case '右ひじ': case '右手首':
        case '右親指０': case '右親指１': case '右親指２':
        case '右人指１': case '右人指２': case '右人指３':
        case '右中指１': case '右中指２': case '右中指３':
        case '右薬指１': case '右薬指２': case '右薬指３':
        case '右小指１': case '右小指２': case '右小指３':
          f.rot.premultiply(Z_30_CW).multiply(Z_30_CCW); break;
      }
      f.pos.multiplyScalar(0.1);   // MMD units -> meters
      times.push(f.frame / 30);
      rot.push(f.rot.x, f.rot.y, f.rot.z, f.rot.w);
      pos.push(f.pos.x, f.pos.y, f.pos.z);
    }
    if (!times.length) continue;
    timelines.push({ name: target, type: 'rotation', isIK, times, values: rot });
    if (isIK || target === 'hips')
      timelines.push({ name: target, type: 'position', isIK, times, values: pos });
  }
  return { timelines, duration: last / 30 };
}

// --- CCD foot IK ----------------------------------------------------------
const BONE_ORDER = [
  'chest', 'head', 'hips', 'jaw', 'leftEye', 'leftFoot', 'leftHand',
  'leftIndexDistal', 'leftIndexIntermediate', 'leftIndexProximal',
  'leftLittleDistal', 'leftLittleIntermediate', 'leftLittleProximal',
  'leftLowerArm', 'leftLowerLeg',
  'leftMiddleDistal', 'leftMiddleIntermediate', 'leftMiddleProximal',
  'leftRingDistal', 'leftRingIntermediate', 'leftRingProximal',
  'leftShoulder', 'leftThumbDistal', 'leftThumbMetacarpal', 'leftThumbProximal',
  'leftToes', 'leftUpperArm', 'leftUpperLeg', 'neck', 'rightEye', 'rightFoot',
  'rightHand', 'rightIndexDistal', 'rightIndexIntermediate', 'rightIndexProximal',
  'rightLittleDistal', 'rightLittleIntermediate', 'rightLittleProximal',
  'rightLowerArm', 'rightLowerLeg',
  'rightMiddleDistal', 'rightMiddleIntermediate', 'rightMiddleProximal',
  'rightRingDistal', 'rightRingIntermediate', 'rightRingProximal',
  'rightShoulder', 'rightThumbDistal', 'rightThumbMetacarpal', 'rightThumbProximal',
  'rightToes', 'rightUpperArm', 'rightUpperLeg', 'spine', 'upperChest',
];
const IDX = new Map(BONE_ORDER.map((b, i) => [b, i]));

function clampPi(v, min, max) {
  if (min !== undefined && max !== undefined && min === max) return min;
  const T = Math.PI * 2;
  if (min !== undefined) min = ((min % T) + T) % T;
  if (max !== undefined) max = ((max % T) + T) % T;
  v = ((v % T) + T) % T;
  if (min !== undefined && max !== undefined && min >= max) {
    max += T;
    if (v < Math.PI) v += T;
  }
  if (max !== undefined && v > max) v = max;
  else if (min !== undefined && v < min) v = min;
  return ((v % T) + T) % T;
}

export class VrmIkHandler {
  constructor(vrm) {
    const h = vrm.humanoid;
    if (!h) throw new Error('VRM has no humanoid');
    this.bones = BONE_ORDER.map(n => h.getNormalizedBoneNode(n));
    this.root = this.bones[IDX.get('hips')]?.parent || vrm.scene;
    this.targets = new Map();
    this.iks = new Map();
    const leg = (foot, lower, upper, iter, maxAngle, minRot) => {
      const id = IDX.get(foot);
      this.iks.set(id, {
        effector: id, target: id, iteration: iter, maxAngle,
        links: [
          { index: IDX.get(lower), enabled: false, rotationMin: minRot,
            rotationMax: minRot ? new V(0, 0, 0) : undefined },
          { index: IDX.get(upper), enabled: false },
        ],
      });
    };
    const kneeMin = new V(-Math.PI, 0, 0);
    leg('leftFoot', 'leftLowerLeg', 'leftUpperLeg', 40, 0.5, kneeMin);
    leg('rightFoot', 'rightLowerLeg', 'rightUpperLeg', 40, 0.5, kneeMin);
    leg('leftToes', 'leftFoot', null, 3, 1, null);
    leg('rightToes', 'rightFoot', null, 3, 1, null);
  }
  getAndEnable(name) {
    const id = IDX.get(name);
    if (id === undefined) return null;
    const ik = this.iks.get(id);
    if (ik) for (const l of ik.links) l.enabled = true;
    let t = this.targets.get(id);
    if (!t) {
      t = new THREE.Object3D();
      t.name = name + 'IK';
      this.root.add(t);
      this.targets.set(id, t);
    }
    return t;
  }
  disableAll() {
    for (const ik of this.iks.values()) for (const l of ik.links) l.enabled = false;
  }
  update() {
    const tp = new V(), tv = new V(), ep = new V(), ev = new V(), lp = new V(),
      ls = new V(), axis = new V(), q = new Q();
    for (const ik of this.iks.values()) {
      const eff = this.bones[ik.effector], target = this.targets.get(ik.target);
      if (!eff || !target) continue;
      tp.setFromMatrixPosition(target.matrixWorld);
      for (let j = 0; j < ik.iteration; j++) {
        let rotated = false;
        for (const link of ik.links) {
          if (!link.enabled) break;
          const b = this.bones[link.index];
          if (!b) continue;
          b.matrixWorld.decompose(lp, q, ls);
          q.invert();
          ep.setFromMatrixPosition(eff.matrixWorld);
          ev.subVectors(ep, lp).applyQuaternion(q).normalize();
          tv.subVectors(tp, lp).applyQuaternion(q).normalize();
          let a = Math.max(-1, Math.min(1, tv.dot(ev)));
          a = Math.acos(a);
          if (a < 1e-5) continue;
          if (ik.maxAngle !== undefined && a > ik.maxAngle) a = ik.maxAngle;
          axis.crossVectors(ev, tv).normalize();
          b.quaternion.multiply(q.setFromAxisAngle(axis, a));
          if (link.rotationMin) b.rotation.set(
            clampPi(b.rotation.x, link.rotationMin.x, link.rotationMax.x),
            clampPi(b.rotation.y, link.rotationMin.y, link.rotationMax.y),
            clampPi(b.rotation.z, link.rotationMin.z, link.rotationMax.z));
          b.updateMatrixWorld(true);
          rotated = true;
        }
        if (!rotated) break;
      }
    }
  }
}

// --- build AnimationClip --------------------------------------------------
export function buildVmdClip(vrm, doc) {
  if (!vrm || !vrm.humanoid || !doc || doc.format !== 'mmd-shadow/1')
    throw new Error('需要 VRM 模型 + mmd-shadow/1 动作');
  const ik = new VrmIkHandler(vrm);
  ik.disableAll();
  const data = convert(doc, vrmOffsets(vrm));
  const tracks = [];
  for (const tl of data.timelines) {
    let node;
    if (tl.isIK) node = ik.getAndEnable(tl.name);
    else node = vrm.humanoid.getNormalizedBoneNode(tl.name);
    if (!node) continue;
    if (tl.type === 'rotation')
      tracks.push(new THREE.QuaternionKeyframeTrack(node.name + '.quaternion',
        tl.times, tl.values));
    else
      tracks.push(new THREE.VectorKeyframeTrack(node.name + '.position',
        tl.times, tl.values));
  }
  const clip = new THREE.AnimationClip('vmd-retarget', data.duration, tracks);
  return { clip, ik };
}
