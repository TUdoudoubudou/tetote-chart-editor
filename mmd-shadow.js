/* MMD -> VRM retargeting for the chart editor preview.
 *
 * This is a direct port of the shadow skeleton that SBLS uses
 * (input/Assets/脚本/ArcadeNpc/Vmd/{MmdStandard,MmdSkeleton}.cs and
 * NpcAnimPlayer.ApplyVmd).  The previous preview wrote mirrored MMD
 * quaternions straight onto three-vrm bones, which cannot reproduce an
 * MMD pose: MMD rotations are relative to an MMD skeleton whose root is
 * turned 180 degrees and which carries 14 constraints (shoulder-C
 * subtracting shoulder-P, leg IK, toe look-at).  Mirroring a quaternion
 * alone only fixes the handedness, not the skeleton semantics.
 *
 * Coordinate mapping MMD(left handed) -> three.js(right handed):
 *   position (x, y, z) -> (x, y, -z)
 *   rotation (x, y, z, w) -> (-x, -y, z, w)
 * After that the models face the same way (+Z toward the camera), so the
 * shadow root still gets the 180 deg Y turn, exactly like SBLS.
 *
 * The raw MMD tracks arrive as format "mmd-shadow/1" from editor_server.py
 * with untouched bone names / numbers.
 */
import * as THREE from 'three';

// [0] MMD name, [1] parent index (-1 = shadow root),
// [2] VRM bone to read the world position from, [3] VRM bone to write to.
// Indices MUST match the MmdBoneId enum in MmdStandard.cs.
const DEF = [
  ['全ての親', -1, null, null],
  ['センター', 0, 'spine', null],
  ['グルーブ', 1, null, null],
  ['左足IK親', 0, 'leftFoot', null],
  ['左足ＩＫ', 3, null, null],
  ['左つま先ＩＫ', 4, 'leftToes', null],
  ['右足IK親', 0, 'rightFoot', null],
  ['右足ＩＫ', 6, null, null],
  ['右つま先ＩＫ', 7, 'rightToes', null],
  ['腰', 2, null, null],
  ['下半身', 9, 'spine', 'hips'],
  ['上半身', 9, 'spine', 'spine'],
  ['上半身2', 11, 'chest', 'chest'],
  ['首', 12, 'neck', 'neck'],
  ['頭', 13, 'head', 'head'],
  ['左目', 14, 'leftEye', 'leftEye'],
  ['右目', 14, 'rightEye', 'rightEye'],
  ['両目', 14, null, null],
  ['左肩P', 12, 'leftShoulder', null],
  ['左肩', 18, null, 'leftShoulder'],
  ['左肩C', 19, 'leftUpperArm', null],
  ['左腕', 20, null, 'leftUpperArm'],
  ['左腕捩', 21, 'leftLowerArm', null],
  ['左ひじ', 22, null, 'leftLowerArm'],
  ['左手捩', 23, 'leftHand', null],
  ['左手首', 24, null, 'leftHand'],
  ['右肩P', 12, 'rightShoulder', null],
  ['右肩', 26, null, 'rightShoulder'],
  ['右肩C', 27, 'rightUpperArm', null],
  ['右腕', 28, null, 'rightUpperArm'],
  ['右腕捩', 29, 'rightLowerArm', null],
  ['右ひじ', 30, null, 'rightLowerArm'],
  ['右手捩', 31, 'rightHand', null],
  ['右手首', 32, null, 'rightHand'],
  ['左足', 10, 'leftUpperLeg', null],
  ['左ひざ', 34, 'leftLowerLeg', null],
  ['左足首', 35, 'leftFoot', null],
  ['左つま先', 36, 'leftToes', null],
  ['右足', 10, 'rightUpperLeg', null],
  ['右ひざ', 38, 'rightLowerLeg', null],
  ['右足首', 39, 'rightFoot', null],
  ['右つま先', 40, 'rightToes', null],
  // D (duplicate) leg chains: SBLS copies FK rotations onto these, and only
  // the D bones carry a VRM target for the legs.  Keep that asymmetry.
  ['左足D', 10, 'leftUpperLeg', 'leftUpperLeg'],
  ['左ひざD', 42, 'leftLowerLeg', 'leftLowerLeg'],
  ['左足首D', 43, 'leftFoot', 'leftFoot'],
  ['左足先EX', 44, 'leftToes', 'leftToes'],
  ['右足D', 10, 'rightUpperLeg', 'rightUpperLeg'],
  ['右ひざD', 46, 'rightLowerLeg', 'rightLowerLeg'],
  ['右足首D', 47, 'rightFoot', 'rightFoot'],
  ['右足先EX', 48, 'rightToes', 'rightToes'],
  // Fingers
  ['左親指０', 25, 'leftThumbMetacarpal', 'leftThumbMetacarpal'],
  ['左親指１', 50, 'leftThumbProximal', 'leftThumbProximal'],
  ['左親指２', 51, 'leftThumbDistal', 'leftThumbDistal'],
  ['左人指１', 25, 'leftIndexProximal', 'leftIndexProximal'],
  ['左人指２', 53, 'leftIndexIntermediate', 'leftIndexIntermediate'],
  ['左人指３', 54, 'leftIndexDistal', 'leftIndexDistal'],
  ['左中指１', 25, 'leftMiddleProximal', 'leftMiddleProximal'],
  ['左中指２', 56, 'leftMiddleIntermediate', 'leftMiddleIntermediate'],
  ['左中指３', 57, 'leftMiddleDistal', 'leftMiddleDistal'],
  ['左薬指１', 25, 'leftRingProximal', 'leftRingProximal'],
  ['左薬指２', 59, 'leftRingIntermediate', 'leftRingIntermediate'],
  ['左薬指３', 60, 'leftRingDistal', 'leftRingDistal'],
  ['左小指１', 25, 'leftLittleProximal', 'leftLittleProximal'],
  ['左小指２', 62, 'leftLittleIntermediate', 'leftLittleIntermediate'],
  ['左小指３', 63, 'leftLittleDistal', 'leftLittleDistal'],
  ['右親指０', 33, 'rightThumbMetacarpal', 'rightThumbMetacarpal'],
  ['右親指１', 65, 'rightThumbProximal', 'rightThumbProximal'],
  ['右親指２', 66, 'rightThumbDistal', 'rightThumbDistal'],
  ['右人指１', 33, 'rightIndexProximal', 'rightIndexProximal'],
  ['右人指２', 68, 'rightIndexIntermediate', 'rightIndexIntermediate'],
  ['右人指３', 69, 'rightIndexDistal', 'rightIndexDistal'],
  ['右中指１', 33, 'rightMiddleProximal', 'rightMiddleProximal'],
  ['右中指２', 71, 'rightMiddleIntermediate', 'rightMiddleIntermediate'],
  ['右中指３', 72, 'rightMiddleDistal', 'rightMiddleDistal'],
  ['右薬指１', 33, 'rightRingProximal', 'rightRingProximal'],
  ['右薬指２', 74, 'rightRingIntermediate', 'rightRingIntermediate'],
  ['右薬指３', 75, 'rightRingDistal', 'rightRingDistal'],
  ['右小指１', 33, 'rightLittleProximal', 'rightLittleProximal'],
  ['右小指２', 77, 'rightLittleIntermediate', 'rightLittleIntermediate'],
  ['右小指３', 78, 'rightLittleDistal', 'rightLittleDistal'],
];

// Bone-name variants used by some VMD exporters -> canonical MMD name.
const ALIAS = {
  '左腕捩れ': '左腕捩', '左手捩れ': '左手捩',
  '右腕捩れ': '右腕捩', '右手捩れ': '右手捩',
  '左腕捻': '左腕捩', '左手捻': '左手捩',
  '右腕捻': '右腕捩', '右手捻': '右手捩',
};
const INDEX = {};
DEF.forEach((d, i) => { INDEX[d[0]] = i; });

// ---- action mirroring ---------------------------------------------------
// Tetote is played face-to-face: the dancer on screen looks at the player, so
// the model's OWN right hand sits on the screen's left. A dance authored from
// the player's point of view therefore has to be mirrored before it is played.
// Mirroring the model (scene.scale.x = -1) would also flip the mesh, the
// textures and every asymmetrical prop, so we mirror the MOTION instead:
//
//   * sample every bone from its left/right twin (左腕 <- 右腕, 右ひじ <- 左ひじ ...)
//   * negate the position X
//   * negate the rotation's Y and Z components  ((x,y,z,w) -> (x,-y,-z,w))
//
// That last rule is the classic MMD mirror: for a skeleton whose local axes
// are world aligned, M R M (M = mirror across X) maps to exactly that
// quaternion, so the pose is reflected without touching the rig.
const swapLR = (n) => n.replace(/[左右]/g, (c) => (c === '左' ? '右' : '左'));
const MIRROR_NAME = {};
DEF.forEach((d) => { MIRROR_NAME[d[0]] = swapLR(d[0]); });

// Constraint indices into DEF.
const IDX = {
  mimi: INDEX['両目'], leftEye: INDEX['左目'], rightEye: INDEX['右目'],
  lShoulderP: INDEX['左肩P'], lShoulderC: INDEX['左肩C'],
  rShoulderP: INDEX['右肩P'], rShoulderC: INDEX['右肩C'],
  lFootIK: INDEX['左足ＩＫ'], lToeIK: INDEX['左つま先ＩＫ'],
  rFootIK: INDEX['右足ＩＫ'], rToeIK: INDEX['右つま先ＩＫ'],
  lFoot: INDEX['左足'], lKnee: INDEX['左ひざ'], lAnkle: INDEX['左足首'], lToe: INDEX['左つま先'],
  rFoot: INDEX['右足'], rKnee: INDEX['右ひざ'], rAnkle: INDEX['右足首'], rToe: INDEX['右つま先'],
  lFootD: INDEX['左足D'], lKneeD: INDEX['左ひざD'], lAnkleD: INDEX['左足首D'],
  rFootD: INDEX['右足D'], rKneeD: INDEX['右ひざD'], rAnkleD: INDEX['右足首D'],
  root: INDEX['全ての親'], center: INDEX['センター'],
};

const identity = () => new THREE.Quaternion(0, 0, 0, 1);
const v3 = () => new THREE.Vector3();

function mirrorPos(out, x, y, z) { return out.set(x, y, -z); }
function mirrorQuat(out, x, y, z, w) { return out.set(-x, -y, z, w).normalize(); }

function setWorldTRS(obj, worldPos, worldQuat) {
  const parent = obj.parent;
  if (!parent) { obj.position.copy(worldPos); obj.quaternion.copy(worldQuat); return; }
  parent.updateWorldMatrix(true, false);
  const pp = v3(), pq = new THREE.Quaternion(), ps = v3();
  parent.matrixWorld.decompose(pp, pq, ps);
  const inv = pq.clone().invert();
  obj.position.copy(worldPos).sub(pp).applyQuaternion(inv);
  if (ps.x || ps.y || ps.z) obj.position.divide(ps);
  obj.quaternion.copy(inv).multiply(worldQuat);
}

function setWorldQuat(obj, worldQuat) {
  setWorldTRS(obj, obj.getWorldPosition(v3()), worldQuat);
}

// Knee bend angle. Port of MmdSkeleton.CalcBend, but the input vectors are
// already MMD->three.js mirrored (z -> -z). That reflection flips the sign of
// the 2-D cross term (v0.y*v1.z - v1.y*v0.z), so the atan2 term must be ADDED
// here, not subtracted, to reproduce the original MMD bend angle. Using the
// unmirrored sign here made the knee bend far too small and dragged the foot.
function calcBend(v0, v1, dist) {
  const ax = v0.y, ay = v0.z;
  const bx = v1.y, bz = v1.z;
  const num = (dist * dist - v0.lengthSq() - v1.lengthSq()) / 2 - v0.x * v1.x;
  const cx = ax * bx + ay * bz;
  const cy = ax * bz - bx * ay;
  const m = Math.hypot(cx, cy);
  if (m < 1e-8) return 0;
  return Math.max(0, Math.acos(THREE.MathUtils.clamp(num / m, -1, 1)) + Math.atan2(cy, cx));
}

function applyRotAdd(bones, target, source, minus) {
  const t = bones[target].node, s = bones[source].node;
  t.updateWorldMatrix(true, false);
  s.updateWorldMatrix(true, false);
  if (!minus) {
    // target.localRotation = source.localRotation * target.localRotation
    // NOTE: capture the OLD target rotation first. Writing copy() into t.quaternion
    // and then multiply(t.quaternion) would square the source quaternion (s*s),
    // which is exactly what broke the leg D-chains (足D ← 足, ひざD ← ひざ,
    // 足首D ← 足首): those are the bones actually written to the VRM legs, so
    // the lower body rotated by the square of the intended angle.
    const oldT = t.quaternion.clone();
    t.quaternion.copy(s.quaternion).multiply(oldT);
    return;
  }
  // target.rotation = source.parent.rotation * inv(source.rotation) * target.rotation
  const spq = s.parent ? s.parent.getWorldQuaternion(new THREE.Quaternion()) : identity();
  const sq = s.getWorldQuaternion(new THREE.Quaternion());
  const tq = t.getWorldQuaternion(new THREE.Quaternion());
  const nq = spq.multiply(sq.invert()).multiply(tq);
  setWorldQuat(t, nq);
}

function applyLimbIK(bones, upper, lower, foot, footIK, copyQ) {
  const u = bones[upper].node, l = bones[lower].node, f = bones[foot].node;
  const ik = bones[footIK];
  if (!ik.ikEnabled) return;
  u.updateWorldMatrix(true, false);
  const toDir = u.worldToLocal(ik.node.getWorldPosition(v3()));
  const num = -calcBend(l.position, f.position, toDir.length());
  // MMD builds a quaternion (sin(num/2), 0, 0, cos(num/2)) = rotation about
  // local X by num. Right-handed three.js needs the mirrored sign.
  l.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -num);
  // SBLS reads foot.position AFTER bending the knee. three.js keeps stale
  // world matrices until updateMatrixWorld(), so refresh here or the upper
  // leg rotates toward the pre-bend foot direction and never reaches the IK.
  u.updateWorldMatrix(true, false);
  const curFoot = u.worldToLocal(f.getWorldPosition(v3()));
  const arc = new THREE.Quaternion().setFromUnitVectors(curFoot.normalize(), toDir.normalize());
  u.quaternion.multiply(arc);
  if (copyQ && ik.ikCopyQ) {
    u.updateWorldMatrix(true, false);
    f.updateWorldMatrix(true, false);
    setWorldQuat(f, ik.node.getWorldQuaternion(new THREE.Quaternion()));
  }
}

function applyLookAt(bones, foot, toe, footIK, toeIK, copyQ) {
  const f = bones[foot].node, t = bones[toe].node;
  const fik = bones[footIK], tik = bones[toeIK];
  if ((!fik || fik.ikEnabled) && tik && tik.ikEnabled) {
    f.updateWorldMatrix(true, false);
    const localToe = t.position.clone();
    const target = f.worldToLocal(tik.node.getWorldPosition(v3()));
    const arc = new THREE.Quaternion().setFromUnitVectors(localToe.normalize(), target.normalize());
    // SBLS: foot.rotation *= Quaternion.FromToRotation(...). Unity's world
    // rotation right-multiplied by a local-space delta (W' = W * q) equals
    // three.js local *= q, because W = parent * local, so
    // parent * (local * q) = (parent * local) * q. Keep it local and simple.
    f.quaternion.multiply(arc);
    if (copyQ && tik.ikCopyQ) {
      f.updateWorldMatrix(true, false);
      setWorldQuat(t, tik.node.getWorldQuaternion(new THREE.Quaternion()));
    }
  }
}

export class MmdShadowRig {
  constructor(vrm, motion, options = {}) {
    this.vrm = vrm;
    this.motion = motion;
    this.opts = Object.assign({
      armDropDeg: 30, mmdScale: 0, extraYawDeg: 0,
      lockFB: false, fbTravelScale: 1, mirror: false,
    }, options);
    this.tracks = {};
    for (const name of Object.keys(motion.tracks || {})) {
      this.tracks[ALIAS[name] || name] = motion.tracks[name];
    }
    // VMD IK on/off frames: [[frame, [[name, enabled], ...]], ...]
    this.ikFrames = motion.ik || [];
    this._lastIkIndex = -2;
    this._mirror = false;
    this.mirror = !!this.opts.mirror;
    this.restLocal = new Map();
    this.restPos = new Map();
    this.bones = [];
    this.root = null;
    this._framePos = DEF.map(() => v3());
    this._frameRot = DEF.map(() => identity());
    this._build();
  }

  // Sampling name for `name`, swapped to its left/right twin when mirrored.
  _trackName(name) {
    if (!this._mirror) return name;
    return MIRROR_NAME[name] || name;
  }

  get mirror() { return this._mirror; }

  set mirror(v) {
    const nv = !!v;
    if (nv === this._mirror) return;
    this._mirror = nv;
    // IK on/off defaults follow the mirrored track, so re-detect them.
    if (this._ikDefaults) this._ikDefaults = this._computeIkDefaults();
  }

  _computeIkDefaults() {
    const pairs = [[IDX.lFootIK, '左足ＩＫ'], [IDX.rFootIK, '右足ＩＫ'],
                   [IDX.lToeIK, '左つま先ＩＫ'], [IDX.rToeIK, '右つま先ＩＫ']];
    const out = new Map();
    for (const [ik, posName] of pairs) {
      const keys = this.tracks[this._trackName(posName)];
      let moved = false, rotated = false;
      if (keys && keys.length) {
        for (const k of keys) {
          if (Math.abs(k[4]) > 1e-5 || Math.abs(k[5]) > 1e-5 ||
              Math.abs(k[6]) > 1e-5 || Math.abs(k[7] - 1) > 1e-5) { rotated = true; }
          if (Math.abs(k[1]) > 1e-5 || Math.abs(k[2]) > 1e-5 || Math.abs(k[3]) > 1e-5) { moved = true; }
          if (moved && rotated) break;
        }
      }
      out.set(ik, { enabled: moved || rotated, copyQ: rotated && ik !== IDX.lToeIK && ik !== IDX.rToeIK });
    }
    return out;
  }

  _captureRest() {
    this.restLocal.clear();
    this.restPos.clear();
    const vrm = this.vrm;
    for (const d of DEF) {
      for (const n of [d[2], d[3]]) {
        if (!n || this.restLocal.has(n)) continue;
        const node = vrm.humanoid.getRawBoneNode(n);
        if (!node) continue;
        this.restLocal.set(n, node.quaternion.clone());
        this.restPos.set(n, node.position.clone());
      }
    }
  }

  restoreRest() {
    for (const [n, q] of this.restLocal) {
      const node = this.vrm.humanoid.getRawBoneNode(n);
      if (node) { node.quaternion.copy(q); node.position.copy(this.restPos.get(n)); }
    }
    this.vrm.scene.updateMatrixWorld(true);
  }

  // MMD rest pose has arms ~30 deg down; VRM is usually T/A pose. Lower the
  // upper arms to the MMD rest pose before capturing the shadow offsets.
  _applyArmPose(deg) {
    const vrm = this.vrm;
    const pairs = [['leftUpperArm', 'leftHand'], ['rightUpperArm', 'rightHand']];
    const scene = vrm.scene;
    // The finished VRM faces world +Z (the camera); rotate about that axis.
    // Do NOT use scene.quaternion here: VRM0's scene is turned 180 deg by
    // rotateVRM0(), so its local +Z points at the model's back.
    const forward = new THREE.Vector3(0, 0, 1);
    for (const [a, h] of pairs) {
      const u = vrm.humanoid.getRawBoneNode(a);
      const hand = vrm.humanoid.getRawBoneNode(h);
      if (!u || !hand) continue;
      // Work in world space, like SBLS's tr.InverseTransformVector on an
      // unrotated animator root: left arm has +X, right arm has -X.
      const v = hand.getWorldPosition(v3()).sub(u.getWorldPosition(v3()));
      if (Math.abs(v.x) < 1e-5 && Math.abs(v.y) < 1e-5) continue;
      // SBLS uses Mathf.Atan(v.y / v.x) -- single-argument atan, NOT atan2.
      // atan2(0, negativeX) returns 180 deg and flips one arm upward.
      const angle = Math.sign(v.x) * deg - THREE.MathUtils.radToDeg(Math.atan(v.y / v.x));
      if (!Number.isFinite(angle)) continue;
      u.rotateOnWorldAxis(forward, THREE.MathUtils.degToRad(angle));
    }
    scene.updateMatrixWorld(true);
  }

  _build() {
    const vrm = this.vrm;
    // three-vrm copies normalized -> raw on update(); we drive raw directly.
    if (vrm.humanoid) vrm.humanoid.autoUpdateHumanBones = false;
    this._captureRest();
    this.restoreRest();
    this._applyArmPose(Math.abs(this.opts.armDropDeg));

    const root = new THREE.Object3D();
    root.name = 'MMDArmature';
    // Mirrored MMD rotations live in three.js WORLD space (model faces +Z).
    // VRM0 models are rotated 180 deg by rotateVRM0(); cancel that here so the
    // shadow bones share the world frame. For VRM0 this makes the local root
    // rotation 180 deg -- the same value SBLS uses -- but for the right reason.
    vrm.scene.updateWorldMatrix(true, false);
    const sceneQ = vrm.scene.getWorldQuaternion(new THREE.Quaternion());
    const yaw = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(this.opts.extraYawDeg));
    root.quaternion.copy(sceneQ.invert()).multiply(yaw);
    vrm.scene.add(root);
    this.root = root;
    vrm.scene.updateMatrixWorld(true);

    for (let i = 0; i < DEF.length; i++) {
      const d = DEF[i];
      const parent = d[1] < 0 ? root : this.bones[d[1]].node;
      const node = new THREE.Object3D();
      node.name = 'mmd_' + d[0];
      parent.add(node);

      if (d[2]) {
        const src = vrm.humanoid.getRawBoneNode(d[2]);
        if (src) {
          parent.updateWorldMatrix(true, false);
          node.position.copy(parent.worldToLocal(src.getWorldPosition(v3())));
        }
      }
      node.updateWorldMatrix(true, false);
      const b = {
        node,
        localPosition0: node.position.clone(),
        target: null,
        targetPosition: null,
        targetRotation: null,
        ikEnabled: false,
        ikCopyQ: false,
      };
      if (d[3]) {
        const tgt = vrm.humanoid.getRawBoneNode(d[3]);
        if (tgt) {
          node.updateWorldMatrix(true, false);
          b.target = tgt;
          b.targetPosition = node.worldToLocal(tgt.getWorldPosition(v3()));
          const swq = node.getWorldQuaternion(new THREE.Quaternion());
          const twq = tgt.getWorldQuaternion(new THREE.Quaternion());
          b.targetRotation = swq.invert().multiply(twq);
        }
      }
      this.bones[i] = b;
    }

    // IK defaults: a track that never moves / rotates means the IK is unused.
    // (VMD IK on/off frames, when present, override these in applyIKFrame.)
    // Keys are [frame, px,py,pz, qx,qy,qz,qw, ip0..15].
    // Toe IK never copies rotation (matches NpcAnimPlayer.ApplyIKDefault).
    this.bones[IDX.lToeIK].ikCopyQ = false;
    this.bones[IDX.rToeIK].ikCopyQ = false;
    // Remember the defaults so a loop back to frame 0 can restore them. VMD
    // IK on/off frames only cover part of a dance; without this the last
    // frame's IK state leaks into the next loop and the feet snap.
    this._ikDefaults = this._computeIkDefaults();
    for (const [id, v] of this._ikDefaults) {
      this.bones[id].ikEnabled = v.enabled;
      this.bones[id].ikCopyQ = v.copyQ;
    }

    // Scale: MMD units -> metres. SBLS uses animator.humanScale * 0.08305648,
    // where humanScale is ~1 for a normally imported avatar. Using the raw
    // head height here made the factor ~1.5x too large (1.5 m * 0.083), which
    // pushed the foot IK targets far from the hips and stretched the legs.
    if (!(this.opts.mmdScale > 0)) {
      this.opts.mmdScale = 0.08305648;
    }
    // DetectScale's per-toe-IK override (MmdMotion.EstimateRotationCenter).
    this.scaleOverride = new Float32Array(this.bones.length);
    for (const id of [IDX.lToeIK, IDX.rToeIK]) {
      const keys = this.tracks[this._trackName(DEF[id][0])];
      if (!keys || keys.length < 3) continue;
      const c = this._estimateRotationCenter(keys);
      const cm = Math.hypot(c[0], c[1], c[2]);
      if (cm < 1e-6) continue;
      const lp = this.bones[id].localPosition0.length();
      const ov = lp / cm;
      if (ov > 0 && Number.isFinite(ov)) this.scaleOverride[id] = ov;
    }
  }

  // Least-squares sphere centre from the toe-IK position track; port of
  // MmdBoneCurve.EstimateRotationCenterFromPosition (solves a 3x3 system).
  _estimateRotationCenter(keys) {
    let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
    let cx = 0, cy = 0, cz = 0, dx = 0, dy = 0, dz = 0;
    for (let i = 1; i < keys.length - 1; i++) {
      const p = keys[i], p0 = keys[i - 1], p1 = keys[i + 1];
      const px = p[1], py = p[2], pz = p[3];
      const half = (px * px + py * py + pz * pz) / 2;
      const w = Math.hypot(px - p0[1], py - p0[2], pz - p0[3]) +
                Math.hypot(px - p1[1], py - p1[2], pz - p1[3]);
      ax += w * px * px; ay += w * px * py; az += w * px * pz;
      bx += w * py * px; by += w * py * py; bz += w * py * pz;
      cx += w * pz * px; cy += w * pz * py; cz += w * pz * pz;
      dx += w * half * px; dy += w * half * py; dz += w * half * pz;
    }
    // Matrix rows (Unity's Matrix4x4(a,b,c,_) uses a,b,c as COLUMNS, so the
    // linear system is M·r = d with M = [[ax,bx,cx],[ay,by,cz?]]; here a=w*px*p
    // etc. produce the symmetric normal-equations matrix):
    //   [ax ay az][x]   [dx]
    //   [ay by bz][y] = [dy]
    //   [az bz cz][z]   [dz]
    const m = [[ax, ay, az], [ay, by, bz], [az, bz, cz]];
    const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
              - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
              + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    if (Math.abs(det) < 1e-12) return [0, 0, 0];
    const d = [dx, dy, dz];
    const solve = (col) => {
      const mm = m.map((r, i) => r.map((v, j) => j === col ? d[i] : v));
      const dd = mm[0][0] * (mm[1][1] * mm[2][2] - mm[1][2] * mm[2][1])
               - mm[0][1] * (mm[1][0] * mm[2][2] - mm[1][2] * mm[2][0])
               + mm[0][2] * (mm[1][0] * mm[2][1] - mm[1][1] * mm[2][0]);
      return dd / det;
    };
    // SBLS returns -center from the estimator.
    return [-solve(0), -solve(1), -solve(2)];
  }

  // VMD bezier ease, port of MmdBoneCurve.Ease / VmdTrack.Ease. The control
  // points come from the END key of the interval (that is how MMD stores them:
  // a key's 64-byte block describes the curve ENTERING that key). ip is stored
  // compactly as 4 values [AX,AY,BX,BY] per curve, 0..127 (see editor_server).
  _ease(key, ch, f0, frame) {
    const span = key[0] - f0;
    const t = span > 1e-6 ? THREE.MathUtils.clamp((frame - f0) / span, 0, 1) : 0;
    const o = 8 + ch * 4;
    const x0 = key[o] / 127, y0 = key[o + 1] / 127;
    const x1 = key[o + 2] / 127, y1 = key[o + 3] / 127;
    if (x0 === y0 && x1 === y1) return t;           // linear
    // 22-step binary solve of B_x(s)=t (fixed-count, same as SBLS).
    let s = 0.5;
    for (let step = 0.25; step > 1e-6; step *= 0.5) {
      s -= step * Math.sign(s * (3 * (1 - s) * (x0 + s * (x1 - x0)) + s * s) - t);
    }
    return s * (3 * (1 - s) * (y0 + s * (y1 - y0)) + s * s);
  }

  // Port of MmdBoneCurve.Sample: before the first key, interpolate from
  // (frame 0 / zero position / identity rotation); between keys, bezier ease
  // using the later key's interpolation block; after the last, hold it.
  _sample(name, frame) {
    const keys = this.tracks[this._trackName(name)];
    if (!keys || !keys.length) return null;
    const n = keys.length;
    // firstTrue = first key with key.frame >= frame
    let lo = 0, hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid][0] >= frame) hi = mid; else lo = mid + 1;
    }
    const a = lo > 0 ? keys[lo - 1] : null;
    const b = lo < n ? keys[lo] : null;
    const f0 = a ? a[0] : 0;
    const px = a ? a[1] : 0, py = a ? a[2] : 0, pz = a ? a[3] : 0;
    const qa = a ? new THREE.Quaternion(a[4], a[5], a[6], a[7]).normalize()
                 : new THREE.Quaternion(0, 0, 0, 1);
    // Landing exactly on the first key: take it directly (avoid a rest flash).
    if (!a && b && b[0] <= frame) {
      return { pos: v3().set(b[1], b[2], b[3]),
               rot: new THREE.Quaternion(b[4], b[5], b[6], b[7]).normalize() };
    }
    let outPos = v3().set(px, py, pz);
    let outRot = qa;
    if (b) {
      const ex = this._ease(b, 0, f0, frame);
      const ey = this._ease(b, 1, f0, frame);
      const ez = this._ease(b, 2, f0, frame);
      const er = this._ease(b, 3, f0, frame);
      outPos.set(THREE.MathUtils.lerp(px, b[1], ex),
                 THREE.MathUtils.lerp(py, b[2], ey),
                 THREE.MathUtils.lerp(pz, b[3], ez));
      const qb = new THREE.Quaternion(b[4], b[5], b[6], b[7]).normalize();
      outRot = qa.clone().slerp(qb, er);
    }
    return { pos: outPos, rot: outRot };
  }

  // Port of NpcAnimPlayer.ApplyIKFrame + MmdMotion.FindIkIndex. VMD can turn an
  // IK chain off mid-motion (e.g. for a kick); honour those frames instead of
  // leaving the per-track default from _build in place for the whole dance.
  applyIKFrame(frame) {
    const ik = this.ikFrames;
    if (!ik || !ik.length) return;
    let lo = 0, hi = ik.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ik[mid][0] - 1 >= frame) hi = mid; else lo = mid + 1;
    }
    const idx = lo - 1;
    if (idx === this._lastIkIndex) return;
    this._lastIkIndex = idx;
    if (idx < 0) {
      // No IK switch frame applies yet (e.g. just after looping). Restore the
      // per-track defaults instead of inheriting the previous loop's state.
      if (this._ikDefaults) {
        for (const [bi, v] of this._ikDefaults) {
          this.bones[bi].ikEnabled = v.enabled;
          this.bones[bi].ikCopyQ = v.copyQ;
        }
      }
      return;
    }
    for (const [name, enabled] of (ik[idx][1] || [])) {
      const bi = INDEX[this._trackName(ALIAS[name] || name)];
      if (bi === undefined || !this.bones[bi]) continue;
      this.bones[bi].ikEnabled = !!enabled;
    }
  }

  apply(time) {
    const bones = this.bones;
    const s = this.opts.mmdScale;
    this.applyIKFrame(time * 30);
    for (let i = 0; i < DEF.length; i++) {
      const sampled = this._sample(DEF[i][0], time);
      // Mirror is applied in MMD space, BEFORE the MMD->three.js conversion:
      // X negated, rotation Y/Z negated (see MIRROR_NAME above).
      const mir = this._mirror;
      if (sampled && sampled.pos) {
        mirrorPos(this._framePos[i], mir ? -sampled.pos.x : sampled.pos.x,
                  sampled.pos.y, sampled.pos.z);
      } else this._framePos[i].set(0, 0, 0);
      if (sampled && sampled.rot) {
        mirrorQuat(this._frameRot[i], sampled.rot.x,
                   mir ? -sampled.rot.y : sampled.rot.y,
                   mir ? -sampled.rot.z : sampled.rot.z,
                   sampled.rot.w);
      } else this._frameRot[i].identity();
    }
    // Travel controls belong here, before the shadow matrices are refreshed:
    // Z is the forward/back axis after the MMD->three mirror. Locking only Z
    // leaves the left/right (X) path untouched, as the editor toggle promises.
    const lockFB = !!this.opts.lockFB;
    const fbScale = Number.isFinite(this.opts.fbTravelScale)
      ? this.opts.fbTravelScale : 1;
    if (lockFB || fbScale !== 1) {
      for (let i = 0; i < DEF.length; i++) {
        if (lockFB) this._framePos[i].z = 0;
        else this._framePos[i].z *= fbScale;
      }
    }
    const ov = this.scaleOverride;
    for (let i = 0; i < bones.length; i++) {
      const si = ov && ov[i] > 0 ? ov[i] : s;
      bones[i].node.position.copy(bones[i].localPosition0).addScaledVector(this._framePos[i], si);
      bones[i].node.quaternion.copy(this._frameRot[i]);
    }
    this.root.updateMatrixWorld(true);

    // Constraints, in the same order as MmdStandard.Constraints.
    applyRotAdd(bones, IDX.leftEye, IDX.mimi, false);
    applyRotAdd(bones, IDX.rightEye, IDX.mimi, false);
    applyRotAdd(bones, IDX.lShoulderC, IDX.lShoulderP, true);
    applyRotAdd(bones, IDX.rShoulderC, IDX.rShoulderP, true);
    applyLimbIK(bones, IDX.lFoot, IDX.lKnee, IDX.lAnkle, IDX.lFootIK, false);
    applyLookAt(bones, IDX.lAnkle, IDX.lToe, IDX.lFootIK, IDX.lToeIK, false);
    applyRotAdd(bones, IDX.lFootD, IDX.lFoot, false);
    applyRotAdd(bones, IDX.lKneeD, IDX.lKnee, false);
    applyRotAdd(bones, IDX.lAnkleD, IDX.lAnkle, false);
    applyLimbIK(bones, IDX.rFoot, IDX.rKnee, IDX.rAnkle, IDX.rFootIK, false);
    applyLookAt(bones, IDX.rAnkle, IDX.rToe, IDX.rFootIK, IDX.rToeIK, false);
    applyRotAdd(bones, IDX.rFootD, IDX.rFoot, false);
    applyRotAdd(bones, IDX.rKneeD, IDX.rKnee, false);
    applyRotAdd(bones, IDX.rAnkleD, IDX.rAnkle, false);
    this.root.updateMatrixWorld(true);

    // Finally copy the shadow pose onto the real VRM bones.
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      if (!b.target) continue;
      b.node.updateWorldMatrix(true, false);
      const wp = b.node.localToWorld(b.targetPosition.clone());
      const wq = b.node.getWorldQuaternion(new THREE.Quaternion()).multiply(b.targetRotation);
      setWorldTRS(b.target, wp, wq);
    }
  }

  dispose() {
    if (this.root) {
      this.root.parent?.remove(this.root);
      this.root = null;
    }
    if (this.vrm.humanoid) this.vrm.humanoid.autoUpdateHumanBones = true;
    this.restoreRest();
    this.bones = [];
  }
}
