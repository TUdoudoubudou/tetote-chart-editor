/* Optional VRM preview for the chart editor.
 *
 * The editor itself is plain 2D canvas; this module draws a VRM model on a
 * second, transparent canvas layered under the note canvas.  Model, motion and
 * tuning values are written into the song's info.json so the next session
 * starts with exactly the same framing.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from 'three/addons/three-vrm.module.js';
import { MmdShadowRig } from './mmd-shadow.js';

const bridge = window.TETOTE_PREVIEW_API;
if (!bridge) console.warn('[vrm-preview] editor bridge not loaded; preview disabled');

// 改这个文件就把标签改成新的（VRM 工具栏会显示）。排查「开关没反应」时先看
// 这一格是不是最新版：浏览器缓存旧脚本时，新控件的监听器根本不存在。
const BUILD_TAG = '1227-1535';


function el(id) { return document.getElementById(id); }function apiState() { return bridge ? bridge.state() : { folder: '', info: {}, time: 0 }; }
function status(msg, err) {
  const n = el('vrmStatus');
  if (n) { n.textContent = msg || ''; n.classList.toggle('err', !!err); }
  if (bridge && msg) bridge.setStatus(msg);
}

const DEFAULTS = {
  vrmScale: 1, vrmX: 0, vrmY: 0, vrmZ: 0, vrmDelay: 0,
  vrmLockFB: false, vrmFbTravel: 1,
  // Tetote is a face-to-face game: the dancer looks at the player, so a dance
  // authored from the player's view has to be mirrored (left/right action
  // swapped) without flipping the mesh itself. ON unless info.json says false.
  vrmMirror: true,
};

function init() {
  const canvas = el('vrmCanvas');
  const wrap = el('stageWrap');
  if (!canvas || !wrap) return;

  // The VRM canvas sits between the video (bottom) and the note canvas (top).
  // It MUST composite as truly transparent or it paints an opaque black plate
  // over the video. premultipliedAlpha:false + an explicit transparent clear
  // colour is the reliable way to get that on every browser/GPU; alpha:true
  // alone can turn into an opaque layer during GPU compositing.
  const renderer = new THREE.WebGLRenderer({
    canvas, alpha: true, antialias: true, premultipliedAlpha: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.setClearAlpha(0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 9 / 16, 0.01, 100);
  camera.position.set(0, 1.25, 3.2);
  camera.lookAt(0, 1.0, 0);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x35405c, 2.2));
  const key = new THREE.DirectionalLight(0xffffff, 1.1);
  key.position.set(1.5, 3, 2);
  scene.add(key);

  let vrm = null;
  let mixer = null;
  let clips = [];
  let motion = null;          // motion document (tetote-motion/1 or mmd-shadow/1)
  let shadowRig = null;       // MMD -> VRM retargeting, when motion is VMD
  let restQuat = new Map();   // node -> bind quaternion
  let modelKey = '';
  let modelFolder = '';   // song folder the currently displayed model belongs to
  let motionKey = '';
  let loadedFolder = '';
  let lastPoll = 0;
  let tuningFolder = '';
  let tuning = null;   // slider edits not yet written to info.json
  const clock = new THREE.Clock();
  let lastApplied = null;   // motion time currently on screen (for hand sampling)

  // Merge saved info.json values with the current song's unsaved slider edits.
  // Without this the 350 ms poll in frame() re-applies the old saved values and
  // syncNumbers() resets the sliders, so any adjustment snaps straight back.
  function tuningFor(folder, info) {
    const base = Object.assign({}, DEFAULTS, info || {});
    if (tuning && tuningFolder === folder) Object.assign(base, tuning);
    return base;
  }

  function resize() {
    const w = wrap.clientWidth || 372;
    const h = wrap.clientHeight || Math.round(w * 16 / 9);
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) ||
        canvas.height !== Math.round(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }

  function applyTransform(info) {
    if (!vrm) return;
    const s = Number(info.vrmScale ?? DEFAULTS.vrmScale) || 1;
    vrm.scene.scale.setScalar(s);
    vrm.scene.position.set(
      Number(info.vrmX ?? 0) || 0,
      Number(info.vrmY ?? 0) || 0,
      Number(info.vrmZ ?? 0) || 0,
    );
  }

  function fileUrl(folder, name) {
    return '/api/song/file?folder=' + encodeURIComponent(folder) +
      '&name=' + encodeURIComponent(name);
  }

  // VMD needs a full shadow-skeleton retarget. Build it only once both the
  // model and the motion are present; rebuild whenever either is replaced.
  function rebuildRig() {
    if (shadowRig) { shadowRig.dispose(); shadowRig = null; }
    // NOTE: do not clear restQuat here. It holds the model's bind-pose local
    // rotations; clearing it made the keyframe path re-capture whatever pose
    // was on screen after a humanoid `.anim` motion had rotated the bones.
    if (!vrm || !vrm.humanoid || !motion || motion.format !== 'mmd-shadow/1') return;
    const st = apiState();
    const info = tuningFor(st.folder, st.info);
    try {
      shadowRig = new MmdShadowRig(vrm, motion, {
        armDropDeg: Number(info.vrmArmDrop ?? 30),
        extraYawDeg: Number(info.vrmExtraYaw ?? 0),
        mmdScale: Number(info.vrmMmdScale ?? 0),
        lockFB: !!info.vrmLockFB,
        fbTravelScale: Number(info.vrmFbTravel ?? 1),
        mirror: info.vrmMirror !== false,
      });
      status('VMD 影子骨架已就绪');
    } catch (e) {
      status('VMD 骨架初始化失败：' + e.message, true);
    }
  }

  // Drop the model completely. Kept separate from loadModel('') because the
  // hand-sampling API must not answer with the PREVIOUS song's pose after the
  // user switches to a song that carries no model.
  function clearModel() {
    if (mixer) { mixer.stopAllAction(); mixer.uncacheRoot(vrm ? vrm.scene : scene); mixer = null; }
    clips = [];
    restQuat.clear();
    if (shadowRig) { shadowRig.dispose(); shadowRig = null; }
    if (vrm) {
      scene.remove(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
      vrm = null;
    }
    lastApplied = null;
    modelFolder = '';
    restHipsNode = null;
    canvas.style.display = 'none';
    const ctl = el('vrmControls');
    if (ctl) ctl.classList.add('off');
    const nm = el('vrmName');
    if (nm) nm.textContent = '';
  }

  async function loadModel(folder, name) {
    if (!name) { clearModel(); return; }
    status('载入模型 ' + name + '…');
    // Re-importing a model in the SAME song must keep the framing already
    // dialled in. Capture the outgoing model's actual transform: it may hold
    // unsaved slider edits that info.json does not know about yet. Switching
    // to a different song deliberately starts from that song's saved values.
    const inherit = vrm && modelFolder === folder
      ? { scale: vrm.scene.scale.x, x: vrm.scene.position.x,
          y: vrm.scene.position.y, z: vrm.scene.position.z }
      : null;
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    try {
      const gltf = await new Promise((res, rej) =>
        loader.load(fileUrl(folder, name), res, undefined, rej));
      if (vrm) {
        if (mixer) { mixer.stopAllAction(); mixer.uncacheRoot(vrm.scene); }
        scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
      }
      mixer = null; clips = []; restQuat.clear();
      lastApplied = null;   // new rig: no pose applied yet
      if (shadowRig) { shadowRig.dispose(); shadowRig = null; }
      vrm = gltf.userData.vrm || null;
      const root = vrm ? vrm.scene : gltf.scene;
      VRMUtils.removeUnnecessaryVertices(root);
      VRMUtils.combineSkeletons(root);
      if (vrm) VRMUtils.rotateVRM0(vrm);
      scene.add(root);
      modelFolder = folder;
      // Capture the rest pose BEFORE any motion is applied: a shadow rig or a
      // previous dance would otherwise be baked into the reference frame.
      captureRestWorld();
      if (motion) buildAlign(motion);
      rebuildRig();
      if (gltf.animations && gltf.animations.length) {
        clips = gltf.animations;
        mixer = new THREE.AnimationMixer(root);
        mixer.clipAction(clips[0]).play();
      }
      const st0 = apiState();
      if (inherit) {
        tuningFolder = folder;
        tuning = Object.assign({}, tuning || {}, {
          vrmScale: inherit.scale, vrmX: inherit.x,
          vrmY: inherit.y, vrmZ: inherit.z,
        });
        applyTransform(tuningFor(folder, st0.info));
        syncNumbers();
        // Persist the inherited framing as well, so a later reload restores
        // exactly what is on screen instead of the pre-import values.
        bridge.saveInfo({
          vrmScale: inherit.scale, vrmX: inherit.x,
          vrmY: inherit.y, vrmZ: inherit.z,
        }).catch(() => {});
      } else {
        applyTransform(tuningFor(st0.folder, st0.info));
      }
      canvas.style.display = 'block';
      el('vrmControls').classList.remove('off');
      el('vrmName').textContent = name;
      // Do not stomp on the motion status: a 100 MB model finishes loading after
      // the dance JSON, and "模型已载入" would hide whether the dance worked.
      if (!motion) status('模型已载入' + (vrm ? '（VRM）' : '（glTF）'));
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/404/.test(msg)) {
        // The song points at a preview model that is not in its folder (the
        // shipped pack drops the 100 MB+ preview file). That is not an error,
        // the chart/music still work - so say so without the red warning.
        canvas.style.display = 'none';
        el('vrmControls').classList.add('off');
        status('这首歌没有附带模型预览文件');
      } else {
        status('模型载入失败：' + msg, true);
      }
    }
  }

  // info.json "motion" pointing at a shipped dance ("Timelines/M_...") can be
  // previewed as well; the server decodes it on demand.
  function danceMotionKey(info) {
    // Opt-in: the retarget is still approximate (see applyWorldMotion), so it
    // must not silently replace the uploaded preview motion.
    if (!info || info.vrmShowDance !== true) return '';
    const m = String((info && info.motion) || '');
    return /^timelines\//i.test(m) ? 'official:' + m : '';
  }

  // Put every normalized humanoid bone back on its bind rotation. Called
  // whenever the motion document is replaced, so a stale `.anim` / dance pose
  // cannot leak onto bones the new motion does not drive (and cannot be
  // mistaken for the bind pose by nodeFor()).
  function resetNormalizedPose() {
    for (const [node, q] of restQuat) node.quaternion.copy(q);
    if (restHipsNode) restHipsNode.position.copy(restHipsPos);
    if (typeof animDelta !== 'undefined') { animDelta.clear(); animSrc.clear(); animRaw.clear(); }
    if (typeof poseWorld !== 'undefined') poseWorld.clear();
    lastApplied = null;
  }

  async function loadMotion(folder, name) {
    resetNormalizedPose();
    if (!name) { motion = null; mixer = null; clips = []; rebuildRig(); lastApplied = null; return; }
    // A shipped dance is stored as AssetBundles + Timeline in the game, so the
    // server decodes it into the same document the VMD/keyframe path uses.
    // Prefix `official:` keeps the two apart in one string (info.json "motion"
    // stays untouched - the mod still needs "Timelines/M_..." for the game).
    if (name.indexOf('official:') === 0) {
      const dance = name.slice('official:'.length);
      status('正在解码官方舞蹈 ' + dance.split('/').pop() + '…（首次约 3 秒）');
      try {
        const r = await fetch('/api/preview/dance?name=' + encodeURIComponent(dance));
        const doc = await r.json();
        if (doc.error) throw new Error(doc.error);
        motion = doc;
        buildAlign(doc);
        mixer = null;
        clips = [];
        rebuildRig();
        lastApplied = null;
        status('官方舞蹈已载入：' + Object.keys(doc.bones || {}).length + ' 骨，' +
               Math.round(Number(doc.length) || 0) + ' 秒');
      } catch (e) {
        motion = null;
        rebuildRig();
        status('官方舞蹈载入失败：' + e.message, true);
      }
      return;
    }
    status('载入动作 ' + name + '…');
    try {
      const ext = (name.split('.').pop() || '').toLowerCase();
      if (ext === 'glb' || ext === 'gltf') {
        // glTF animations are loaded together with the model. If this is a
        // separate animation file, reload it as a scene just for its clips.
        const loader = new GLTFLoader();
        const gltf = await new Promise((res, rej) =>
          loader.load(fileUrl(folder, name), res, undefined, rej));
        if (gltf.animations && gltf.animations.length && vrm) {
          clips = gltf.animations;
          mixer = new THREE.AnimationMixer(vrm.scene);
          mixer.clipAction(clips[0]).play();
        }
        motion = null;
      } else {
        // preview_motion.<ext> is overwritten in place on every upload; the
        // query nonce keeps the browser from serving a cached copy of it.
        const r = await fetch('/api/preview/motion?folder=' + encodeURIComponent(folder) +
          '&name=' + encodeURIComponent(name) + '&_=' + Date.now());
        const doc = await r.json();
        if (doc.error) throw new Error(doc.error);
        motion = doc;
        buildAlign(doc);
        mixer = null;
      }
      rebuildRig();
      lastApplied = null;
      status('动作已载入' + (motion && motion.format === 'mmd-shadow/1' ? '（VMD 影子骨架）' : '')
        + (motion && motion.space === 'humanoid-anim/1' ? '（Unity Humanoid .anim）' : ''));
    } catch (e) {
      status('动作载入失败：' + e.message, true);
    }
  }

  const HUMAN = {
    Hips: 'hips', Spine: 'spine', Chest: 'chest', UpperChest: 'upperChest',
    Neck: 'neck', Head: 'head',
    LeftShoulder: 'leftShoulder', LeftArm: 'leftUpperArm',
    LeftForeArm: 'leftLowerArm', LeftHand: 'leftHand',
    RightShoulder: 'rightShoulder', RightArm: 'rightUpperArm',
    RightForeArm: 'rightLowerArm', RightHand: 'rightHand',
    LeftUpLeg: 'leftUpperLeg', LeftLeg: 'leftLowerLeg',
    LeftFoot: 'leftFoot', LeftToeBase: 'leftToes',
    RightUpLeg: 'rightUpperLeg', RightLeg: 'rightLowerLeg',
    RightFoot: 'rightFoot', RightToeBase: 'rightToes',
    // fingers: 30 finger bones. VRM 1.0 names; a VRM 0.x model's
    // leftHandThumb1/2/3 are exposed by three-vrm as
    // leftThumbMetacarpal/Proximal/Distal, same as the Unity chain.
    LeftThumbProximal: 'leftThumbMetacarpal',
    LeftThumbIntermediate: 'leftThumbProximal', LeftThumbDistal: 'leftThumbDistal',
    LeftIndexProximal: 'leftIndexProximal', LeftIndexIntermediate: 'leftIndexIntermediate',
    LeftIndexDistal: 'leftIndexDistal',
    LeftMiddleProximal: 'leftMiddleProximal', LeftMiddleIntermediate: 'leftMiddleIntermediate',
    LeftMiddleDistal: 'leftMiddleDistal',
    LeftRingProximal: 'leftRingProximal', LeftRingIntermediate: 'leftRingIntermediate',
    LeftRingDistal: 'leftRingDistal',
    LeftLittleProximal: 'leftLittleProximal', LeftLittleIntermediate: 'leftLittleIntermediate',
    LeftLittleDistal: 'leftLittleDistal',
    RightThumbProximal: 'rightThumbMetacarpal',
    RightThumbIntermediate: 'rightThumbProximal', RightThumbDistal: 'rightThumbDistal',
    RightIndexProximal: 'rightIndexProximal', RightIndexIntermediate: 'rightIndexIntermediate',
    RightIndexDistal: 'rightIndexDistal',
    RightMiddleProximal: 'rightMiddleProximal', RightMiddleIntermediate: 'rightMiddleIntermediate',
    RightMiddleDistal: 'rightMiddleDistal',
    RightRingProximal: 'rightRingProximal', RightRingIntermediate: 'rightRingIntermediate',
    RightRingDistal: 'rightRingDistal',
    RightLittleProximal: 'rightLittleProximal', RightLittleIntermediate: 'rightLittleIntermediate',
    RightLittleDistal: 'rightLittleDistal',
  };

  function nodeFor(name) {
    if (!vrm || !vrm.humanoid) return null;
    const h = HUMAN[name];
    if (!h) return null;
    const node = vrm.humanoid.getNormalizedBoneNode(h);
    if (!node) return null;
    if (!restQuat.has(node)) restQuat.set(node, node.quaternion.clone());
    return node;
  }

  // ---- world-space retargeting (official dances) --------------------------
  // A shipped dance is authored on the game's own rig, whose bones carry FBX
  // Z-up -> Y-up pre-rotations (up to 148 deg on Hips).  Handing those local
  // deltas to a VRM rig tips the dancer over, because local axes differ.  The
  // exporter therefore emits *world* rotation deltas; here we rebuild them
  // against this model's own rest pose, parent first.
  const HUMAN_PARENT = {
    Hips: null, Spine: 'Hips', Chest: 'Spine', UpperChest: 'Chest',
    Neck: 'UpperChest', Head: 'Neck',
    LeftShoulder: 'UpperChest', LeftArm: 'LeftShoulder',
    LeftForeArm: 'LeftArm', LeftHand: 'LeftForeArm',
    RightShoulder: 'UpperChest', RightArm: 'RightShoulder',
    RightForeArm: 'RightArm', RightHand: 'RightForeArm',
    LeftUpLeg: 'Hips', LeftLeg: 'LeftUpLeg', LeftFoot: 'LeftLeg',
    LeftToeBase: 'LeftFoot',
    RightUpLeg: 'Hips', RightLeg: 'RightUpLeg', RightFoot: 'RightLeg',
    RightToeBase: 'RightFoot',
    LeftThumbProximal: 'LeftHand', LeftThumbIntermediate: 'LeftThumbProximal',
    LeftThumbDistal: 'LeftThumbIntermediate',
    LeftIndexProximal: 'LeftHand', LeftIndexIntermediate: 'LeftIndexProximal',
    LeftIndexDistal: 'LeftIndexIntermediate',
    LeftMiddleProximal: 'LeftHand', LeftMiddleIntermediate: 'LeftMiddleProximal',
    LeftMiddleDistal: 'LeftMiddleIntermediate',
    LeftRingProximal: 'LeftHand', LeftRingIntermediate: 'LeftRingProximal',
    LeftRingDistal: 'LeftRingIntermediate',
    LeftLittleProximal: 'LeftHand', LeftLittleIntermediate: 'LeftLittleProximal',
    LeftLittleDistal: 'LeftLittleIntermediate',
    RightThumbProximal: 'RightHand', RightThumbIntermediate: 'RightThumbProximal',
    RightThumbDistal: 'RightThumbIntermediate',
    RightIndexProximal: 'RightHand', RightIndexIntermediate: 'RightIndexProximal',
    RightIndexDistal: 'RightIndexIntermediate',
    RightMiddleProximal: 'RightHand', RightMiddleIntermediate: 'RightMiddleProximal',
    RightMiddleDistal: 'RightMiddleIntermediate',
    RightRingProximal: 'RightHand', RightRingIntermediate: 'RightRingProximal',
    RightRingDistal: 'RightRingIntermediate',
    RightLittleProximal: 'RightHand', RightLittleIntermediate: 'RightLittleProximal',
    RightLittleDistal: 'RightLittleIntermediate',
  };
  // Parents must precede children (captureRestWorld resolves rigParent while
  // walking this list; applyAnimHumanoid evaluates bones in the same order).
  const HUMAN_ORDER = [
    'Hips', 'Spine', 'Chest', 'UpperChest', 'Neck', 'Head',
    'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
    'LeftThumbProximal', 'LeftThumbIntermediate', 'LeftThumbDistal',
    'LeftIndexProximal', 'LeftIndexIntermediate', 'LeftIndexDistal',
    'LeftMiddleProximal', 'LeftMiddleIntermediate', 'LeftMiddleDistal',
    'LeftRingProximal', 'LeftRingIntermediate', 'LeftRingDistal',
    'LeftLittleProximal', 'LeftLittleIntermediate', 'LeftLittleDistal',
    'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
    'RightThumbProximal', 'RightThumbIntermediate', 'RightThumbDistal',
    'RightIndexProximal', 'RightIndexIntermediate', 'RightIndexDistal',
    'RightMiddleProximal', 'RightMiddleIntermediate', 'RightMiddleDistal',
    'RightRingProximal', 'RightRingIntermediate', 'RightRingDistal',
    'RightLittleProximal', 'RightLittleIntermediate', 'RightLittleDistal',
    'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase',
    'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase',
  ];
  const restWorld = new Map();        // motion bone -> rest world quaternion
  const restParentWorld = new Map();  // motion bone -> parent rest world quat
  const poseWorld = new Map();        // motion bone -> target world quat (frame)
  const rigParent = new Map();        // motion bone -> nearest existing ancestor
  const restPos = new Map();          // motion bone -> rest world position
  const restAim = new Map();          // motion bone -> rest aim direction
  // Normalized hips node + its rest local position, and the inverse of the
  // normalized-rig root world rotation (world offsets -> normalized local).
  let restHipsNode = null;
  const restHipsPos = new THREE.Vector3();
  const restHipsRootQInv = new THREE.Quaternion();

  // Preferred child for aim-direction retargeting (same table as anim_motion.py)
  const AIM_CANDIDATES = {
    Hips: ['Spine'], Spine: ['Chest', 'UpperChest', 'Neck'],
    Chest: ['UpperChest', 'Neck'], UpperChest: ['Neck'], Neck: ['Head'], Head: [],
    LeftShoulder: ['LeftArm'], LeftArm: ['LeftForeArm'],
    LeftForeArm: ['LeftHand'], LeftHand: [],
    RightShoulder: ['RightArm'], RightArm: ['RightForeArm'],
    RightForeArm: ['RightHand'], RightHand: [],
    LeftUpLeg: ['LeftLeg'], LeftLeg: ['LeftFoot'],
    LeftFoot: ['LeftToeBase'], LeftToeBase: [],
    RightUpLeg: ['RightLeg'], RightLeg: ['RightFoot'],
    RightFoot: ['RightToeBase'], RightToeBase: [],
    LeftThumbProximal: ['LeftThumbIntermediate', 'LeftThumbDistal'],
    LeftThumbIntermediate: ['LeftThumbDistal'], LeftThumbDistal: [],
    LeftIndexProximal: ['LeftIndexIntermediate', 'LeftIndexDistal'],
    LeftIndexIntermediate: ['LeftIndexDistal'], LeftIndexDistal: [],
    LeftMiddleProximal: ['LeftMiddleIntermediate', 'LeftMiddleDistal'],
    LeftMiddleIntermediate: ['LeftMiddleDistal'], LeftMiddleDistal: [],
    LeftRingProximal: ['LeftRingIntermediate', 'LeftRingDistal'],
    LeftRingIntermediate: ['LeftRingDistal'], LeftRingDistal: [],
    LeftLittleProximal: ['LeftLittleIntermediate', 'LeftLittleDistal'],
    LeftLittleIntermediate: ['LeftLittleDistal'], LeftLittleDistal: [],
    RightThumbProximal: ['RightThumbIntermediate', 'RightThumbDistal'],
    RightThumbIntermediate: ['RightThumbDistal'], RightThumbDistal: [],
    RightIndexProximal: ['RightIndexIntermediate', 'RightIndexDistal'],
    RightIndexIntermediate: ['RightIndexDistal'], RightIndexDistal: [],
    RightMiddleProximal: ['RightMiddleIntermediate', 'RightMiddleDistal'],
    RightMiddleIntermediate: ['RightMiddleDistal'], RightMiddleDistal: [],
    RightRingProximal: ['RightRingIntermediate', 'RightRingDistal'],
    RightRingIntermediate: ['RightRingDistal'], RightRingDistal: [],
    RightLittleProximal: ['RightLittleIntermediate', 'RightLittleDistal'],
    RightLittleIntermediate: ['RightLittleDistal'], RightLittleDistal: [],
  };

  function captureRestWorld() {
    restWorld.clear();
    restParentWorld.clear();
    rigParent.clear();
    restPos.clear();
    restAim.clear();
    if (!vrm || !vrm.humanoid) return;
    vrm.scene.updateMatrixWorld(true);
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    for (const name of HUMAN_ORDER) {
      const node = vrm.humanoid.getNormalizedBoneNode(HUMAN[name]);
      if (!node) continue;
      node.getWorldQuaternion(q);
      restWorld.set(name, q.clone());
      node.getWorldPosition(p);
      restPos.set(name, p.clone());
      restQuat.set(node, node.quaternion.clone());
      // Not every VRM has upperChest; shoulders/neck must then hang off
      // chest, otherwise the parent lookup returns nothing and the bone's
      // world rotation would be written as its local one.
      let par = HUMAN_PARENT[name];
      while (par && !restWorld.has(par)) par = HUMAN_PARENT[par];
      rigParent.set(name, par || null);
      if (par) {
        restParentWorld.set(name, restWorld.get(par).clone());
      } else if (node.parent) {
        node.parent.getWorldQuaternion(q);
        restParentWorld.set(name, q.clone());
      }
    }
    for (const name of HUMAN_ORDER) {
      const a = restPos.get(name);
      if (!a) continue;
      const cands = AIM_CANDIDATES[name] || [];
      for (const c of cands) {
        const b = restPos.get(c);
        if (!b) continue;
        const d = b.clone().sub(a);
        if (d.lengthSq() > 1e-10) restAim.set(name, d.normalize());
        break;
      }
    }
    // Normalized hips node (RootT travel) + the rotation that maps world
    // offsets into the normalized-bone root space (VRM0's 180 deg Y turn is
    // already applied to the scene at this point).
    restHipsNode = vrm.humanoid.getNormalizedBoneNode('hips');
    if (restHipsNode) {
      restHipsPos.copy(restHipsNode.position);
      const rq = new THREE.Quaternion();
      (restHipsNode.parent || vrm.scene).getWorldQuaternion(rq);
      restHipsRootQInv.copy(rq).invert();
    } else {
      restHipsPos.set(0, 0, 0);
      restHipsRootQInv.identity();
    }
  }

  function applyWorldMotion(doc, t, absolute) {
    if (!vrm || !restWorld.size) return;
    poseWorld.clear();
    for (const name of HUMAN_ORDER) {
      const node = vrm.humanoid.getNormalizedBoneNode(HUMAN[name]);
      const rw = restWorld.get(name);
      if (!node || !rw) continue;
      const entry = doc.bones[name];
      const keys = entry && entry.rot;
      const a = align && align.get(name);
      let target;
      if (!forceRest && keys && keys.length) {
        const d = sampleRotKeys(keys, t);
        // world-delta (current export): targetWorld = delta * rest, i.e. the
        // bone turns about the same *world* axes the game rig turns about.
        // world-absolute (older cache files): source world quats, aligned per
        // bone through vrmRest * srcRest^-1.
        if (absolute && a) target = _tmpW.copy(a).multiply(d);
        else target = _tmpW.copy(d).multiply(rw);
      } else {
        target = _tmpW.copy(rw);
      }
      const par = rigParent.get(name);
      const pw = (par && poseWorld.get(par)) || restParentWorld.get(name);
      if (pw) node.quaternion.copy(pw).invert().multiply(target);
      else node.quaternion.copy(target);
      poseWorld.set(name, target.clone());
    }
  }

  // ---- Unity Humanoid `.anim` (muscle space) retargeting ------------------
  // `humanoid-anim/1` documents carry the source avatar's world-space bone
  // rotations and its T-pose aim directions, both converted to this viewer's
  // world axes.  For every bone with an aim child we match the child direction
  // onto the source while preserving the source's twist about that axis; leaf
  // bones (head, hands, toes) keep their source rotation relative to the
  // parent.  This handles T-pose and A-pose VRM models alike.
  const animDelta = new Map();
  const animSrc = new Map();
  const animRaw = new Map();
  // Left <-> right counterpart used by the mirror switch (X mid-plane).
  const ANIM_MIRROR = {
    LeftShoulder: 'RightShoulder', RightShoulder: 'LeftShoulder',
    LeftArm: 'RightArm', RightArm: 'LeftArm',
    LeftForeArm: 'RightForeArm', RightForeArm: 'LeftForeArm',
    LeftHand: 'RightHand', RightHand: 'LeftHand',
    LeftUpLeg: 'RightUpLeg', RightUpLeg: 'LeftUpLeg',
    LeftLeg: 'RightLeg', RightLeg: 'LeftLeg',
    LeftFoot: 'RightFoot', RightFoot: 'LeftFoot',
    LeftToeBase: 'RightToeBase', RightToeBase: 'LeftToeBase',
  };
  for (const side of [['Left', 'Right'], ['Right', 'Left']]) {
    const a = side[0], b = side[1];
    for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
      for (const part of ['Proximal', 'Intermediate', 'Distal']) {
        ANIM_MIRROR[a + f + part] = b + f + part;
      }
    }
  }
  function mirrorQuatX(q) { return new THREE.Quaternion(q.x, -q.y, -q.z, q.w); }
  function sampleAnimKey(keys, t, sr) {
    const f = Math.max(0, t * sr);
    const i = Math.min(keys.length - 1, Math.floor(f + 1e-6));
    const j = Math.min(keys.length - 1, i + 1);
    const a = keys[i], b = keys[j];
    const span = b[0] - a[0];
    const u = span > 1e-6 ? Math.max(0, Math.min(1, (t - a[0]) / span)) : 0;
    const qa = new THREE.Quaternion(a[1], a[2], a[3], a[4]).normalize();
    const qb = new THREE.Quaternion(b[1], b[2], b[3], b[4]).normalize();
    return qa.slerp(qb, u);
  }
  function sampleAnimVec(keys, t, sr) {
    // [t, x, y, z] keys on a uniform sr grid
    const f = Math.max(0, t * sr);
    const i = Math.min(keys.length - 1, Math.floor(f + 1e-6));
    const j = Math.min(keys.length - 1, i + 1);
    const a = keys[i], b = keys[j];
    const span = b[0] - a[0];
    const u = span > 1e-6 ? Math.max(0, Math.min(1, (t - a[0]) / span)) : 0;
    return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
  }

  function applyAnimHips(doc, t, sr, mirrored, liveInfo) {
    if (!restHipsNode) return;
    restHipsNode.position.copy(restHipsPos);
    const keys = doc.hips;
    if (!keys || !keys.length) return;
    const v = sampleAnimVec(keys, t, sr);
    let dx = v[0];
    const dy = v[1];
    let dz = v[2];
    if (mirrored) dx = -dx;
    // Same travel controls as the VMD shadow rig: 锁定前后走位 zeroes the
    // forward/back (Z) travel, 走位倍数 scales it. Left/right (X) stays.
    const lockFB = !!(liveInfo && liveInfo.vrmLockFB);
    const fbRaw = Number(liveInfo && liveInfo.vrmFbTravel);
    const fb = Number.isFinite(fbRaw) ? fbRaw : 1;
    if (lockFB) dz = 0;
    else if (fb !== 1) dz *= fb;
    // Source metres -> this model's size (torso length, else hips height).
    const src = doc.src || {};
    const hs = restPos.get('Hips');
    const nk = restPos.get('Neck') || restPos.get('Head');
    let sc = 1;
    if (hs && nk && src.torso > 1e-4) sc = hs.distanceTo(nk) / src.torso;
    else if (hs && src.hipsY > 1e-4) sc = hs.y / src.hipsY;
    const off = new THREE.Vector3(dx * sc, dy * sc, dz * sc).applyQuaternion(restHipsRootQInv);
    restHipsNode.position.copy(restHipsPos).add(off);
  }

  function applyAnimHumanoid(doc, t, liveInfo) {
    if (!vrm || !restWorld.size) return;
    animDelta.clear();
    animSrc.clear();
    animRaw.clear();
    poseWorld.clear();
    const sr = Number(doc.sampleRate) || 30;
    const dirS = new THREE.Vector3();
    // Pass 1: retarget every bone against the source pose (no mirror yet).
    for (const name of HUMAN_ORDER) {
      const rw = restWorld.get(name);
      if (!rw) continue;
      const entry = doc.bones && doc.bones[name];
      const keys = entry && entry.rot;
      if (!keys || !keys.length) continue;
      const ws = sampleAnimKey(keys, t, sr);
      animSrc.set(name, ws);
      const aim = doc.aim && doc.aim[name];
      const sd = doc.restDirs && doc.restDirs[name];
      // Target aim direction: prefer the same child the source aimed at (e.g.
      // Chest -> Neck when the source avatar has no UpperChest), otherwise the
      // first candidate this model actually has.
      let vd = null;
      const aimPos = aim && restPos.get(aim);
      const selfPos = restPos.get(name);
      if (aimPos && selfPos) {
        dirS.copy(aimPos).sub(selfPos);
        if (dirS.lengthSq() > 1e-10) vd = dirS.clone().normalize();
      }
      if (!vd) vd = restAim.get(name);
      let delta;
      if (aim && sd && vd) {
        // Stable rest-frame retarget: turn this model's rest aim onto the
        // source's rest aim, then apply the source's world rotation:
        //   delta = W_src * fromTo(vd, sd)  =>  delta * vd = W_src * sd
        // The old swing/twist decomposition about the *posed* direction
        // (twist = W_src * fromTo(sd,dirT)^-1, delta = twist * fromTo(vd,dirT))
        // is mathematically equivalent only near rest and its axis degenerates
        // when a limb points nearly opposite its rest direction (folded arms,
        // curled fingers): two models whose rest aims differ by a couple of
        // degrees then picked radically different twists (up to ~170 deg), and
        // the editor preview flipped while the game model did not.
        dirS.set(sd[0], sd[1], sd[2]).normalize();
        const align = new THREE.Quaternion().setFromUnitVectors(vd, dirS);
        delta = ws.clone().multiply(align);
      } else {
        const par = rigParent.get(name);
        const pwS = par && animSrc.get(par);
        const pwD = par && animRaw.get(par);
        delta = (pwS && pwD) ? pwD.clone().multiply(pwS.invert()).multiply(ws) : ws.clone();
      }
      animRaw.set(name, delta);
    }
    // Pass 2: optional left/right mirror. Tetote is face-to-face, so the
    // dance the player sees has to be mirrored, same as the VMD path does:
    // each bone plays the opposite side's delta, reflected across X.
    const mirrored = !(liveInfo && liveInfo.vrmMirror === false);
    for (const name of HUMAN_ORDER) {
      const node = vrm.humanoid.getNormalizedBoneNode(HUMAN[name]);
      if (!node || !restWorld.has(name)) continue;
      const par = rigParent.get(name);
      const srcName = mirrored ? (ANIM_MIRROR[name] || name) : name;
      const rawD = animRaw.get(srcName) || animRaw.get(name);
      if (!rawD) {
        // Bone exists on this model but the source clip has no track for it
        // (e.g. upperChest: the model has one, the reference avatar does not).
        // Leave its normalized local at rest so it just follows its parent,
        // and publish the inherited world delta so children parented to it
        // (neck, shoulders) still compute a correct local rotation.
        const pd0 = par && animDelta.get(par);
        animDelta.set(name, pd0 ? pd0.clone() : new THREE.Quaternion());
        continue;
      }
      const delta = mirrored ? mirrorQuatX(rawD) : rawD;
      animDelta.set(name, delta);
      // VRMHumanoidRig.update() applies the normalized local N conjugated by
      // vrm.scene's 180 deg Y rotation (VRMUtils.rotateVRM0), i.e. world axes
      // (x,y,z) -> (-x,y,-z). Convert the world-space parent delta into that
      // frame before writing the normalized local quaternion.
      const pd = par && animDelta.get(par);
      const rel = pd ? pd.clone().invert().multiply(delta) : delta.clone();
      node.quaternion.set(-rel.x, rel.y, -rel.z, rel.w);
    }
    // Hips travel (RootT): without it the dancer looks pinned to the centre
    // of the stage while stepping / swaying.
    applyAnimHips(doc, t, sr, mirrored, liveInfo);
  }

  function sampleRotKeys(keys, t) {
    let i = 0;
    while (i < keys.length - 1 && keys[i + 1][0] <= t) i++;
    const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)];
    const span = b[0] - a[0];
    const u = span > 1e-6 ? Math.max(0, Math.min(1, (t - a[0]) / span)) : 0;
    const qa = new THREE.Quaternion(a[1], a[2], a[3], a[4]).normalize();
    const qb = new THREE.Quaternion(b[1], b[2], b[3], b[4]).normalize();
    return qa.slerp(qb, u);
  }

  const _tmpW = new THREE.Quaternion();
  let forceRest = false;                 // debug: ignore motion, show rest only
  // Per-bone alignment offset: vrmRest * srcRest^-1.  Multiplying the source's
  // absolute world rotation by it gives the same *world* orientation on this
  // rig, so differences in bone axes / rest pose cancel at t=0 and carry over
  // while dancing.  Built once per motion document.
  let align = null;
  const _qTmp = new THREE.Quaternion();
  function buildAlign(doc) {
    align = null;
    const src = doc && doc.rest;
    if (!src || !restWorld.size) return;
    align = new Map();
    for (const name of HUMAN_ORDER) {
      const rw = restWorld.get(name);
      const sr = src[name];
      if (!rw || !sr) continue;
      _qTmp.set(sr[0], sr[1], sr[2], sr[3]).normalize();
      align.set(name, rw.clone().multiply(_qTmp.invert()));
    }
  }

  function applyMotion(time, liveInfo) {
    if (!motion) return;
    const len = Number(motion.length) || 0;
    let t = time;
    if (len > 0) {
      if (motion.loop !== false) t = ((t % len) + len) % len;
      else t = Math.min(Math.max(t, 0), len);
    }
    // The VMD shadow rig works in seconds too. It used to receive the raw
    // chart time, so once the chart outlasted the dance it held the last pose
    // instead of looping like SBLS does.
    if (shadowRig) {
      // Travel controls are edited live; keep the rig in sync without forcing
      // a full rebuild (which would re-capture rest quaternions mid-dance).
      shadowRig.opts.lockFB = !!(liveInfo && liveInfo.vrmLockFB);
      // Applied through the property (not opts) so the IK defaults follow.
      shadowRig.mirror = !(liveInfo && liveInfo.vrmMirror === false);
      const fb = Number(liveInfo && liveInfo.vrmFbTravel);
      shadowRig.opts.fbTravelScale = Number.isFinite(fb) ? fb : 1;
      shadowRig.apply(t);
      return;
    }
    if (!motion.bones) return;
    // `world-delta` is what the official-dance exporter emits; `world-absolute`
    // is the older cached form and still needs the per-bone align offset.
    const sp = String(motion.space || '');
    if (sp === 'humanoid-anim/1') {
      applyAnimHumanoid(motion, t, liveInfo);
      return;
    }
    if (sp === 'world-delta' || sp === 'world-absolute') {
      applyWorldMotion(motion, t, sp === 'world-absolute');
      return;
    }
    for (const name of Object.keys(motion.bones)) {
      const node = nodeFor(name);
      if (!node) continue;
      const keys = motion.bones[name].rot;
      if (!keys || !keys.length) continue;
      let i = 0;
      while (i < keys.length - 1 && keys[i + 1][0] <= t) i++;
      const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)];
      const span = b[0] - a[0];
      const u = span > 1e-6 ? Math.max(0, Math.min(1, (t - a[0]) / span)) : 0;
      const qa = new THREE.Quaternion(a[1], a[2], a[3], a[4]).normalize();
      const qb = new THREE.Quaternion(b[1], b[2], b[3], b[4]).normalize();
      qa.slerp(qb, u);
      node.quaternion.copy(restQuat.get(node)).multiply(qa);
    }
  }

  // ---- model-driven note placement --------------------------------------
  // The editor asks "where is the model's hand at time T?" and drops a note
  // there. Both canvases share one rect and the note coordinate system is the
  // 9:16 playfield (x -0.5..0.5 across it, y -0.5..0.5 across the height), so
  // projecting the hand through this module's own camera yields numbers the
  // editor can use directly - model scale / offset / dance pose all included.
  const HAND_BONE = { left: 'leftHand', right: 'rightHand' };
  const _handWp = new THREE.Vector3();

  // Pose the rig at an arbitrary time. vrm.update(0) pushes the normalized
  // rotations into the raw bones without advancing the spring bones, so the
  // measurement is exact and leaves no drift behind.
  function poseAt(t, info) {
    applyMotion(t, info || tuningFor(apiState().folder, apiState().info));
    if (mixer && clips.length) mixer.setTime(Math.max(0, t));
    // Keyframe motions drive the NORMALIZED bones, so one update() pushes them
    // into the raw bones. The VMD shadow rig writes the RAW bones directly -
    // calling update() there would copy the (untouched) normalized rest pose
    // back over it and erase the sampled frame.
    if (vrm && !shadowRig && !(mixer && clips.length)) vrm.update(0);
    if (vrm) vrm.scene.updateMatrixWorld(true);
    lastApplied = t;
  }

  function handWorld(hand) {
    if (!vrm || !vrm.humanoid) return null;
    // Raw bones are the pose that is actually on screen for both motion paths.
    const node = vrm.humanoid.getRawBoneNode(HAND_BONE[hand] || 'leftHand');
    if (!node) return null;
    vrm.scene.updateMatrixWorld(true);
    node.getWorldPosition(_handWp);
    return _handWp.clone();
  }

  function projectToStage(v) {
    const w = wrap.clientWidth || 372;
    const h = wrap.clientHeight || Math.round(w * 16 / 9);
    const p = v.clone().project(camera);          // camera aspect == w/h (resize)
    const px = (p.x * 0.5 + 0.5) * w;
    const py = (1 - (p.y * 0.5 + 0.5)) * h;
    const nw = Math.min(w, h * 0.5625);           // 9:16 playfield width
    const ox = (w - nw) / 2;
    return { x: (px - ox) / nw - 0.5, y: 0.5 - py / h };
  }

  // 骨骼名归一化：'left' = leftHand、'right' = rightHand。
  // 关节名是取「手在哪」的唯一稳定依据——跳舞时手臂会交叉、抬手、背手，
  // 按屏幕左右去猜必然认错（镜像之后整个姿势还会翻一次）。
  function handBone(hand) {
    return hand === 'right' ? 'right' : 'left';
  }

  // 动作镜像到底有没有真正作用在这一帧的骨架上看 shadowRig.mirror：镜像只实现在
  // VMD 影子骨架里，关键帧 / glTF 动作没有左右轨道可换，勾了框也不翻。
  function mirrorNow() {
    return shadowRig ? !!shadowRig.mirror : false;
  }

  // 谱面里的 handLR 记的是**玩家要用的那只手**，不是模型关节。游戏是两人面对面：
  // 玩家站在屏幕前、模型站在屏幕里，两人正对着，所以「同一个画面位置上的两只手」
  // 一只是玩家的左手、另一只必然是模型的右手。这个对应关系是面对面的几何结果，
  // **跟镜像开关无关**——镜像只是换模型哪只手来演，画面这一侧该用哪只手不变。
  // 所以换算永远是取反：
  //   玩家左手 ↔ 模型右手 ｜ 玩家右手 ↔ 模型左手
  // 不要再按 mirrorNow() 分支（以前镜像开走「同侧」，结果镜像后画面左边抬起来
  // 的手被标成「右手 R」——那一侧明明是玩家的左手）。
  function modelHandOf(playerHand) {
    const p = handBone(playerHand);
    return p === 'right' ? 'left' : 'right';
  }
  // 反向：模型关节 → 玩家手（画标签用），同样是取反。
  function playerHandOf(modelHand) {
    const m = handBone(modelHand);
    return m === 'right' ? 'left' : 'right';
  }

  // {ok:true, x, y} in chart coordinates, or {ok:false, reason}.
  // hand 传的是**玩家的手**（0/1 → 'left'/'right'），内部换算成模型关节去取骨骼。
  window.TETOTE_PREVIEW_HAND_POS = (hand, time) => {
    if (!vrm) return { ok: false, reason: 'no-model' };
    const st = apiState();
    const t = Number.isFinite(Number(time)) ? Number(time) : st.time;
    const info = tuningFor(st.folder, st.info);
    const prev = lastApplied;
    // frame() poses the rig at (chart time + vrmDelay); sample the same instant
    // so the crosshair sits on the hand the user actually sees and the live-pose
    // fast path still applies.
    const mt = t + (Number(info.vrmDelay) || 0);
    if (prev == null || Math.abs(prev - mt) > 1e-3) poseAt(mt, info);
    const who = modelHandOf(hand);
    const wp = handWorld(who);
    if (!wp) return { ok: false, reason: 'no-bone' };
    const q = projectToStage(wp);
    if (prev != null && Math.abs(lastApplied - prev) > 1e-6) poseAt(prev, info);
    return {
      ok: true, x: q.x, y: q.y, t,
      modelHand: who, playerHand: handBone(hand), mirror: mirrorNow(),
    };
  };

  // 骨骼节点查找：先走 VRM 语义名，找不到再退回 glTF 里的原始节点名。
  function boneNode(names) {
    if (!vrm) return null;
    for (const n of names) {
      const b = (vrm.humanoid && vrm.humanoid.getRawBoneNode(n)) || vrm.scene.getObjectByName(n);
      if (b) return b;
    }
    return null;
  }

  // 模型这一刻朝哪儿：脚尖（脚踝→脚尖）在 Z 上的分量。相机在 +Z 往 -Z 看，
  // 所以 toeZ > 0 = 面向镜头（玩家），< 0 = 背对镜头。跳舞中间会转身，所以
  // 同一首歌不同时刻可能不一样——「左边那只手是谁的手」看不出差别就是因为这个。
  function facingNow() {
    if (!vrm) return { ok: false, reason: 'no-model' };
    vrm.scene.updateMatrixWorld(true);
    const pos = (names) => { const b = boneNode(names); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
    let z = 0, n = 0;
    for (const [f, t] of [['leftFoot', 'leftToes'], ['rightFoot', 'rightToes']]) {
      const a = pos([f, f === 'leftFoot' ? 'Foot_L' : 'Foot_R']);
      const b = pos([t, t === 'leftToes' ? 'Toe_L' : 'Toe_R']);
      if (a && b) { z += b.z - a.z; n++; }
    }
    if (!n) return { ok: false, reason: 'no-feet' };
    return { ok: true, toeZ: z / n, front: z > 0 };
  }
  window.TETOTE_PREVIEW_FACING = facingNow;

  // 诊断用：一次把「模型这一刻朝哪儿」和「两只手分别在哪」都报出来。
  // toeZ > 0 = 脚尖朝镜头（模型面向玩家）；< 0 = 背对镜头。跳舞中间会转身，
  // 所以同一首歌不同时间点可能是 front 也可能是 back —— 这正是「左边那只手
  // 到底是谁的手」看不出来的原因。
  window.TETOTE_PREVIEW_PROBE = (time) => {
    if (!vrm || !vrm.humanoid) return { ok: false, reason: 'no-model' };
    const st = apiState();
    const info = tuningFor(st.folder, st.info);
    const prev = lastApplied;
    const mt = (Number.isFinite(Number(time)) ? Number(time) : (Number(st.time) || 0))
      + (Number(info.vrmDelay) || 0);
    if (prev == null || Math.abs(prev - mt) > 1e-3) poseAt(mt, info);
    vrm.scene.updateMatrixWorld(true);
    const pos = (names) => { const b = boneNode(names); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
    const face = facingNow();
    const lh = pos(['leftHand', 'Hand_L']);
    const rh = pos(['rightHand', 'Hand_R']);
    const out = {
      ok: true,
      at: Number(mt.toFixed(3)),
      toeZ: face.ok ? Number(face.toeZ.toFixed(3)) : null,
      facing: face.ok ? (face.front ? 'front' : 'back') : 'unknown',
      leftHand: lh ? projectToStage(lh) : null,
      rightHand: rh ? projectToStage(rh) : null,
    };
    if (prev != null && Math.abs(lastApplied - prev) > 1e-6) poseAt(prev, info);
    return out;
  };

  // Sample the same hand across [from, to] for a trace path:
  // {ok:true, points:[{s,x,y}...]} with s in seconds (chart time).
  // hand 传**玩家的手**；换算出的模型关节在起点判一次，整段固定用同一根骨骼
  // （中途换骨骼会把轨迹撕成两段）。
  window.TETOTE_PREVIEW_HAND_PATH = (hand, from, to, step) => {
    if (!vrm) return { ok: false, reason: 'no-model' };
    const a = Math.max(0, Math.min(Number(from) || 0, Number(to) || 0));
    const b = Math.max(Number(from) || 0, Number(to) || 0);
    if (b - a < 1e-6) return { ok: false, reason: 'empty-range' };
    let dt = Number(step) > 0 ? Number(step) : 1 / 60;
    dt = Math.max(1 / 240, Math.min(0.25, dt));
    if ((b - a) / dt > 3000) dt = (b - a) / 3000;   // never block the UI for long
    const st = apiState();
    const info = tuningFor(st.folder, st.info);
    const prev = lastApplied;
    const delay = Number(info.vrmDelay) || 0;
    poseAt(a + delay, info);
    const who = modelHandOf(hand);
    const pts = [];
    for (let t = a; t <= b + 1e-9; t += dt) {
      poseAt(t + delay, info);
      const wp = handWorld(who);
      if (!wp) { pts.length = 0; break; }
      const q = projectToStage(wp);
      pts.push({ s: Math.min(t, b), x: q.x, y: q.y });
    }
    if (prev != null) poseAt(prev, info);
    return pts.length ? { ok: true, points: pts } : { ok: false, reason: 'no-bone' };
  };

  function frame() {
    requestAnimationFrame(frame);
    if (!bridge) return;
    const dt = Math.min(clock.getDelta(), 0.1);
    const st = apiState();
    const folder = st.folder;
    if (folder !== tuningFolder) { tuningFolder = folder; tuning = null; }

    // Follow song changes and files written by the upload buttons.
    const now = performance.now();
    if (folder && now - lastPoll > 350) {
      lastPoll = now;
      const raw = st.info || {};
      const mk = folder + '|' + (raw.vrmModel || '');
      if (mk !== modelKey) { modelKey = mk; loadModel(folder, raw.vrmModel || ''); }
      // The shipped dance wins when one is assigned: it is exactly what the
      // game will play, while vrmMotion is only a preview stand-in. Clearing
      // the assigned dance falls back to that uploaded file again.
      const mk2 = danceMotionKey(raw) || raw.vrmMotion || '';
      const k2 = folder + '|' + mk2;
      if (k2 !== motionKey) { motionKey = k2; loadMotion(folder, mk2); }
      applyTransform(tuningFor(folder, raw));
    }

    if (vrm) {
      vrm.update(dt);
      const info = tuningFor(folder, st.info);
      if (el('vrmPlay') && el('vrmPlay').checked) {
        const t = st.time + (Number(info.vrmDelay) || 0);
        applyMotion(t, info);
        if (mixer && clips.length) mixer.setTime(Math.max(0, t));
        lastApplied = t;
      }
    }
    resize();
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  // Opt-in probe (?debug=1): lets a scripted check read the rig without a
  // screen. Inert during normal editing.
  if (/[?&]debug=1\b/.test(location.search)) {
    window.__VRM_DEBUG = {
      vrm: () => vrm,
      motion: () => motion,
      restWorld, poseWorld,
      forceRest: (v) => { forceRest = !!v; },
      boneWorld: (name) => {
        if (!vrm || !vrm.humanoid) return null;
        const n = vrm.humanoid.getNormalizedBoneNode(HUMAN[name] || name);
        if (!n) return null;
        vrm.scene.updateMatrixWorld(true);
        const p = new THREE.Vector3();
        n.getWorldPosition(p);
        const q = new THREE.Quaternion();
        n.getWorldQuaternion(q);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
        return { x: p.x, y: p.y, z: p.z,
                 q: [q.x, q.y, q.z, q.w],
                 up: [up.x, up.y, up.z] };
      },
      motionSpace: () => (motion && motion.space) || '',
      alignSize: () => (align ? align.size : 0),
    };
  }

  // --- UI ----------------------------------------------------------------
  function syncNumbers() {
    const st = apiState();
    const info = tuningFor(st.folder, st.info);
    for (const k of ['vrmScale', 'vrmX', 'vrmY', 'vrmZ']) {
      const input = el(k), num = el(k + 'Num');
      if (!input) continue;
      const v = Number(info[k] ?? DEFAULTS[k]);
      if (!Number.isNaN(v)) input.value = String(v);
      if (num) num.textContent = v.toFixed(2);
    }
    if (el('vrmLockFB')) el('vrmLockFB').checked = !!info.vrmLockFB;
    if (el('vrmMirror')) el('vrmMirror').checked = info.vrmMirror !== false;
    if (el('vrmFbTravel')) {
      const fb = Number(info.vrmFbTravel ?? DEFAULTS.vrmFbTravel);
      if (Number.isFinite(fb)) {
        el('vrmFbTravel').value = String(fb);
        const num = el('vrmFbTravelNum');
        if (num) num.textContent = fb.toFixed(2);
      }
    }
    if (el('vrmDelay') && info.vrmDelay !== undefined)
      el('vrmDelay').value = String(info.vrmDelay);
  }
  for (const k of ['vrmScale', 'vrmX', 'vrmY', 'vrmZ']) {
    const input = el(k);
    if (!input) continue;
    input.addEventListener('input', () => {
      const v = Number(input.value);
      const num = el(k + 'Num');
      if (num) num.textContent = v.toFixed(2);
      const st = apiState();
      tuningFolder = st.folder;
      tuning = Object.assign({}, tuning || {}, {
        vrmScale: el('vrmScale').value, vrmX: el('vrmX').value,
        vrmY: el('vrmY').value, vrmZ: el('vrmZ').value,
      });
      applyTransform(tuningFor(st.folder, st.info));
      if (bridge && bridge.markDirty) bridge.markDirty();  // 保存按钮显示 ●
    });
  }
  // 预览区中键拖动模型位置（左右=X，上下=Y）。只在模型已载入时生效；
  // app.js 已在舞台 canvas 上拦截中键默认行为与误选音符。
  (() => {
    const wrap = el('stageWrap');
    if (!wrap) return;
    let drag = null;
    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 1 || !vrm) return;
      e.preventDefault();
      const st = apiState();
      const info = tuningFor(st.folder, st.info);
      drag = {
        sx: e.clientX, sy: e.clientY,
        ox: Number(info.vrmX ?? 0) || 0,
        oy: Number(info.vrmY ?? 0) || 0,
        folder: st.folder,
      };
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag || !vrm) return;
      const h = wrap.clientHeight || 600;
      const scale = 3 / h; // 整个舞台高度约对应 3 个世界单位
      const nx = drag.ox + (e.clientX - drag.sx) * scale;
      const ny = drag.oy - (e.clientY - drag.sy) * scale; // 屏幕上=世界里+Y
      tuningFolder = drag.folder;
      tuning = Object.assign({}, tuning || {}, { vrmX: nx, vrmY: ny });
      const st = apiState();
      applyTransform(tuningFor(st.folder, st.info));
      syncNumbers();
    });
    window.addEventListener('mouseup', (e) => {
      if (!drag || e.button !== 1) return;
      drag = null;
      if (bridge && bridge.markDirty) bridge.markDirty();
      status('模型位置已调整（点「保存」或「保存参数」写入 info.json）');
    });
  })();

  // 「播放」没勾时 frame() 不再调 applyMotion（那是为了让用户停帧摆 note），
  // 这类「下一帧才生效」的参数改了之后画面纹丝不动，用户只会看到开关没反应。
  // 所以开关一响就按当前时间立刻重摆一次姿势。
  function repaintNow(st) {
    if (!vrm) return false;
    st = st || apiState();
    if (!motion && !(mixer && clips.length)) return false;   // 没有动作，摆不出差别
    const info = tuningFor(st.folder, st.info);
    // 「播放」没勾时画面停在最后一次摆出来的那一帧，重摆也要用同一个动作
    // 时间，否则开关会让模型跳一下（跳到播放头所在的帧）。
    const t = lastApplied != null
      ? lastApplied
      : (Number(st.time) || 0) + (Number(info.vrmDelay) || 0);
    poseAt(t, info);
    return true;
  }

  el('vrmLockFB')?.addEventListener('change', () => {
    const st = apiState();
    tuningFolder = st.folder;
    tuning = Object.assign({}, tuning || {}, { vrmLockFB: el('vrmLockFB').checked });
    repaintNow(st);
    if (bridge && bridge.markDirty) bridge.markDirty();
  });
  el('vrmMirror')?.addEventListener('change', () => {
    const st = apiState();
    const on = !!el('vrmMirror').checked;
    tuningFolder = st.folder;
    tuning = Object.assign({}, tuning || {}, { vrmMirror: on });
    if (shadowRig) shadowRig.mirror = on;
    const painted = repaintNow(st);
    if (bridge && bridge.markDirty) bridge.markDirty();
    if (!painted) {
      status('当前歌曲没有动作文件（info.json 的 vrmMotion），镜像是播放动作后才看得出来的', true);
      return;
    }
    const isHumanoidAnim = !!(motion && motion.space === 'humanoid-anim/1');
    if (!shadowRig && !isHumanoidAnim) {
      // 镜像只实现在 VMD 影子骨架（换左右轨道 + 反射四元数）和 Unity Humanoid
      // .anim 重定向（左右骨交换 + X 反射）里。普通关键帧/glTF 动作是游戏空间
      // 的人形骨骼，硬换左右会直接扭坏，所以这里明确说出来。
      status('当前动作既不是 .vmd 也不是 .anim，「动作左右镜像」只对这两种动作生效', true);
      return;
    }
    // 手别在谱面里记的是「玩家要用的那只手」，所以这里按玩家的手报位置，
    // 同时把对应的模型关节写清楚——面对面镜像的对应关系一眼就能对上。
    const hands = (() => {
      const out = {};
      for (const p of ['left', 'right']) {
        const mh = modelHandOf(p);
        const wp = handWorld(mh);
        out[p] = wp ? { q: projectToStage(wp), modelHand: mh } : null;
      }
      return out;
    })();
    // 镜像只改变「模型用哪只手演」，玩家要用的手不变，所以谱面里的 handLR
    // 不需要跟着翻：同一个音符镜像前后都是玩家的同一只手。
    const fmt = (p) => hands[p]
      ? `玩家${p === 'left' ? '左' : '右'}手（模型${hands[p].modelHand === 'left' ? '左' : '右'}手）`
        + `(${hands[p].q.x.toFixed(3)}, ${hands[p].q.y.toFixed(3)})` : '(取不到)';
    status((on
      ? '动作已左右镜像：模型本身不翻转，只是左右手的动作互换（面对面视角）'
      : '动作未镜像：左右手动作按动作文件原样播放')
      + `｜${fmt('left')} ${fmt('right')}`
      + '｜谱面手别按「玩家的手」记，切换镜像不改音符');
  });
  el('vrmFbTravel')?.addEventListener('input', () => {
    const v = Number(el('vrmFbTravel').value);
    const num = el('vrmFbTravelNum');
    if (num) num.textContent = v.toFixed(2);
    const st = apiState();
    tuningFolder = st.folder;
    tuning = Object.assign({}, tuning || {}, { vrmFbTravel: el('vrmFbTravel').value });
    repaintNow(st);
    if (bridge && bridge.markDirty) bridge.markDirty();
  });
  el('vrmDelay')?.addEventListener('input', () => {
    const st = apiState();
    tuningFolder = st.folder;
    tuning = Object.assign({}, tuning || {}, { vrmDelay: el('vrmDelay').value });
    repaintNow(st);
    if (bridge && bridge.markDirty) bridge.markDirty();
  });
  el('vrmReset')?.addEventListener('click', () => {
    for (const k of ['vrmScale', 'vrmX', 'vrmY', 'vrmZ']) {
      const input = el(k); if (input) input.value = String(DEFAULTS[k]);
      const num = el(k + 'Num'); if (num) num.textContent = Number(DEFAULTS[k]).toFixed(2);
    }
    if (el('vrmLockFB')) el('vrmLockFB').checked = false;
    if (el('vrmMirror')) el('vrmMirror').checked = !!DEFAULTS.vrmMirror;
    if (shadowRig) shadowRig.mirror = !!DEFAULTS.vrmMirror;
    if (el('vrmFbTravel')) {
      el('vrmFbTravel').value = String(DEFAULTS.vrmFbTravel);
      const num = el('vrmFbTravelNum');
      if (num) num.textContent = DEFAULTS.vrmFbTravel.toFixed(2);
    }
    if (el('vrmDelay')) el('vrmDelay').value = '0';
    const st = apiState();
    tuningFolder = st.folder;
    tuning = Object.assign({}, DEFAULTS);
    applyTransform(tuningFor(st.folder, st.info));
    repaintNow(st);
    if (bridge && bridge.markDirty) bridge.markDirty();
    // 重置可能把镜像翻回默认值。玩家手与模型关节的换算随之改变，但谱面里记的是
    // 玩家的手，所以音符本身不用动——这里只报一句，别把数据改坏。
    status('显示参数已重置（点「保存」或「保存参数」写入）');
  });
  el('vrmSavePreset')?.addEventListener('click', async () => {
    const st = apiState();
    if (!st.folder) { status('请先打开一首自定义歌曲', true); return; }
    const info = {
      vrmScale: Number(el('vrmScale').value), vrmX: Number(el('vrmX').value),
      vrmY: Number(el('vrmY').value), vrmZ: Number(el('vrmZ').value),
      vrmDelay: Number(el('vrmDelay').value),
      vrmLockFB: !!(el('vrmLockFB') && el('vrmLockFB').checked),
      vrmFbTravel: Number(el('vrmFbTravel') ? el('vrmFbTravel').value : 1),
      vrmMirror: !(el('vrmMirror') && !el('vrmMirror').checked),
      vrmModel: st.info.vrmModel || '', vrmMotion: st.info.vrmMotion || '',
    };
    try {
      await bridge.saveInfo(info);
      tuning = null;   // info.json now holds these exact values
      status('参数已保存到 info.json，下次打开自动恢复');
    } catch (e) { status('保存失败：' + e.message, true); }
  });

  // 谱面「保存」也要带上模型当前的摆位：中键拖动 / 滑块改动只落在内存的
  // `tuning` 里，info.json 还是上一次「保存参数」的值；主保存若只写 info.json
  // 的旧值，重新打开模型就跳回原位（"保存没有保存模型的位置"）。
  function currentTuning() {
    const st = apiState();
    if (!st.folder) return null;
    const info = tuningFor(st.folder, st.info);
    return {
      folder: st.folder,
      values: {
        vrmScale: Number(info.vrmScale ?? DEFAULTS.vrmScale),
        vrmX: Number(info.vrmX ?? DEFAULTS.vrmX),
        vrmY: Number(info.vrmY ?? DEFAULTS.vrmY),
        vrmZ: Number(info.vrmZ ?? DEFAULTS.vrmZ),
        vrmDelay: Number(info.vrmDelay ?? DEFAULTS.vrmDelay),
        vrmLockFB: !!info.vrmLockFB,
        vrmFbTravel: Number(info.vrmFbTravel ?? DEFAULTS.vrmFbTravel),
        vrmMirror: info.vrmMirror !== false,
      },
    };
  }
  window.TETOTE_PREVIEW_TUNING = currentTuning;
  // Called once the editor has written those values, so the in-memory overlay
  // can be dropped and info.json becomes the single source of truth again.
  window.TETOTE_PREVIEW_TUNING_SAVED = () => { tuning = null; };

  async function upload(kind, file) {
    const st = apiState();
    if (!st.folder) { status('请先打开一首自定义歌曲', true); return; }
    if (!file) return;
    // 动作统一写到 songs/<folder>/motion.<ext>（与歌曲信息里选动作文件同一个
    // 入口）：这样歌曲信息显示的当前动作名、游戏实际播放的动作、预览的都是
    // 同一个文件，不会再出现「换了动作但歌曲信息还是旧名字」。
    const ep = kind === 'model' ? '/api/song/model' : '/api/song/motion';
    status('上传 ' + file.name + '…');
    try {
      const r = await fetch(ep + '?folder=' + encodeURIComponent(st.folder) +
        '&name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      const key = kind === 'model' ? 'vrmModel' : 'vrmMotion';
      // An explicitly imported motion must win over the optional official
      // dance preview; otherwise the 350 ms poll would immediately switch the
      // model back to the Timeline dance the moment the upload finishes.
      const patch = { [key]: j.file };
      if (kind === 'motion') patch.vrmShowDance = false;
      await bridge.saveInfo(patch);
      if (kind === 'model') {
        // The 350 ms poll keys on the file NAME, so re-importing the same
        // filename (e.g. an updated VRM) would otherwise never reload it.
        // Load explicitly and keep the poll key in sync to avoid a double load.
        modelKey = st.folder + '|' + j.file;
        await loadModel(st.folder, j.file);
      } else {
        // motion/ always writes motion.<ext>, so re-importing the same type
        // keeps the same name. Without this explicit reload the poll key stayed
        // equal and the model kept the old dance.
        motionKey = st.folder + '|' + j.file;
        await loadMotion(st.folder, j.file);
      }
      status('已写入 ' + j.file + '，参数已保存');
    } catch (e) { status('上传失败：' + e.message, true); }
  }

  // Clear the input value after each pick: selecting the SAME file again would
  // otherwise not fire `change`, so re-importing an updated motion did nothing.
  el('importVrmBtn')?.addEventListener('click', () => el('vrmFile')?.click());
  el('vrmFile')?.addEventListener('change', (e) => {
    const f = e.target.files[0]; e.target.value = ''; upload('model', f);
  });
  el('importVrmMotionBtn')?.addEventListener('click', () => el('vrmMotionFile')?.click());
  el('vrmMotionFile')?.addEventListener('change', (e) => {
    const f = e.target.files[0]; e.target.value = ''; upload('motion', f);
  });
  window.addEventListener('TETOTE_CHART_CHANGED', () => {
    const st = apiState();
    if (st.folder !== tuningFolder) { tuningFolder = st.folder; tuning = null; }
    syncNumbers();
  });
  setInterval(syncNumbers, 1000);
  syncNumbers();
  // 脚本版本号：排查「改了没反应」时先看这一格是不是最新版（浏览器缓存旧
  // 脚本时，新控件的监听器根本不存在，看起来就像开关坏了）。
  if (el('vrmBuild')) el('vrmBuild').textContent = 'v' + BUILD_TAG;
  // 页面里写着自己的版本（index.html 的 meta），两边对不上就是「html 是新的、
  // 脚本是旧的」这种缓存错配——这正是开关点了没反应时的典型状态。
  const pageTag = document.querySelector('meta[name="tetote-build"]')?.content || '';
  if (pageTag && pageTag !== BUILD_TAG) {
    status('页面 ' + pageTag + ' / 脚本 ' + BUILD_TAG + ' 版本不一致，浏览器加载的是旧脚本，请 Ctrl+Shift+R 硬刷新', true);
    if (el('vrmBuild')) el('vrmBuild').classList.add('stale');
  }
}

if (bridge) init();
