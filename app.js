/* Tetote chart editor — 9:16 stage, game audio, visual editing. */
(() => {
  'use strict';

  const TYPES = {
    0: 'Hit', 1: 'Hit2Nodes', 2: 'Trace', 3: 'Hold', 4: 'Slash',
    5: 'Spark', 6: 'Pose', 7: 'Slash_SP', 8: 'Trace_Fit',
    9: 'Slash_SP_Pose', 10: 'HighTouch',
  };
  const TYPE_COLOR = {
    0: '#7fb0ff', 1: '#9f8bff', 2: '#5fd3c4', 3: '#ffc861', 4: '#ff7b9c',
    5: '#ffe27a', 6: '#c48bff', 7: '#ff5f7a', 8: '#59d6ff', 9: '#ff4770', 10: '#ff9a5c',
  };
  const SET_FOR_TYPE = {
    0: 'hitmarker', 1: 'hitmarker', 2: 'tracemarker', 3: 'holdmarker',
    4: 'slashmarker', 5: null, 6: null, 7: 'specialslashmarker',
    8: 'tracefitmarker', 9: 'specialslashmarker_pose', 10: 'hightouchmarker',
  };
  const COLOR_SETS = {
    MCS_01: ['pink', 'lightblue'], MCS_02: ['lightblue', 'pink'],
    MCS_03: ['green', 'orange'], MCS_04: ['orange', 'green'],
    MCS_05: ['yellow', 'blue'], MCS_06: ['blue', 'yellow'],
    MCS_07: ['purple', 'red'], MCS_08: ['red', 'purple'],
    MCS_09: ['pink', 'pink'], MCS_10: ['lightblue', 'lightblue'],
  };
  const SE_FOR_TYPE = {
    0: 'se_hit_perfect', 1: 'se_hit_perfect', 2: 'se_hit_trace',
    3: 'se_hit_perfect', 4: 'se_hit_great', 5: 'se_hit_great',
    6: 'se_pose_success', 7: 'se_hit_great', 8: 'se_hit_trace',
    9: 'se_hit_great', 10: 'se_hit_tap',
  };
  // fraction of stage WIDTH used as note size. For square sprites this is the
  // diameter; for wide sprites (slash) it is the HEIGHT, width = size * aspect.
  // Ratios follow the original sprite pixel sizes relative to the 110px hit note.
  const SIZE_RATIO = { 0: .16, 1: .18, 2: .15, 3: .17, 4: .15, 5: .16,
                       6: .18, 7: .23, 8: .16, 9: .23, 10: .20 };
  const SNAP_VALUES = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64];
  const isTrace = (m) => !!m && (m.y === 2 || m.y === 8);

  window.__TETOTE_CHART_CACHE__ = window.__TETOTE_CHART_CACHE__ || {};
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), sctx = stage.getContext('2d');
  const timeline = $('timeline'), tctx = timeline.getContext('2d');
  const charts = window.TETOTE_CHARTS || [];
  const library = window.TETOTE_LIBRARY || {};
  const allCharts = window.TETOTE_ALL_CHARTS || [];

  const state = {
    chartIndex: 0, colorSet: 'MCS_01', time: 0, playing: false, speed: 1,
    leadBeats: 5, hover: null, selected: null, dragging: null, dragMode: null,
    dragAlign: null,
    showGrid: true, showWave: true, snap: true, snapDiv: 8, traceSel: -1,
    curveA: -1, curveB: -1, curvePreview: null,
    tlZoom: 1, tlView: 0,
    tool: 'select', newType: 0, newHand: 0, newTrack: 0,
    lastTs: 0, images: {}, waveforms: null, audio: null, sePool: {},
    undo: [], redo: '', status: '', musicOverride: {}, musicToken: 0,
    clipboard: null, dragNoteStart: null,
    musicObjectUrls: [], loadSeq: 0, libraryMode: true,
    video: null, videoUrl: null, videoScale: 1, videoX: 0, videoY: 0,
    videoOpacity: 1, videoDelay: 0, videoFallbackTried: false,
    stageMouse: null, triggerMode: false, audioOffset: 0,
    // viewport mode: '9:16' (portrait) or '16:9' (wide). Pure editor view -
    // note coordinates are normalized +/-0.5 in both, matching the game where
    // screenPos = pos * canvas.pixelRect.size + size/2. Persisted locally.
    viewMode: '9:16',
    // cycling through overlapping notes on repeated stage clicks
    pickCycle: { key: '', list: [], idx: 0 },
    // custom song library / local save API
    apiReady: false, customSongs: [], customInfo: null, songsRoot: '',
    // songs folder gate: without an explicitly chosen folder (and with no song
    // found) the editor stays locked and the pick button is highlighted.
    songsConfigured: false, songCount: 0, needRoot: false, wrongRoot: false,
    gameRoot: '', suggestedRoot: '', suggestedCount: 0,
    dirty: false, dirtyCharts: {},
    // 曲率确认后：中继点的拖动是"贴着曲线滑"还是"拆成折线自由放"
    // （只影响编辑器手势，不写入谱面；偏好存 localStorage）
    curveLock: false,
    // 模型手部放置模式：点音符类型即按模型左/右手当前时刻的位置落音符。
    // 偏移量是舞台归一化单位（0.01 ≈ 舞台宽度的 1%），只影响编辑器，偏好存本地。
    modelPlace: false, handOffX: 0, handOffY: 0, handStep: 1 / 30,
    // selected song (chartSel) and difficulty (diffSel) are independent axes
    songValue: '', diffKey: 0,
  };

  // 可自定义快捷键（设置按钮），默认：切换音符类型 = Q，镜像 = M，
  // 切换左右手 = Tab，模型手部落音符 = F，设为结束时间 = E，
  // 各音符类型 = 数字 0-9（类型 10 默认无键，可在设置里指定）。
  // 按住 straightMod（默认 Ctrl）+ 设为结束时间：不沿手部曲线采样，只把首尾两点直接连线。
  // typeKeyPlace：开着「模型手部放置」时，按类型快捷键（数字 / Q）直接落音符。
  // 存浏览器 localStorage，与谱面数据无关。
  const HOTKEY_DEFAULT = { cycleType: 'q', mirror: 'm', hand: 'Tab', placeHand: 'f', setEnd: 'e', straightMod: 'Control', typeKeyPlace: true };
  Object.keys(TYPES).forEach(v => { HOTKEY_DEFAULT['type' + v] = Number(v) <= 9 ? String(v) : ''; });
  const HOTKEY_KEY = 'tetote_editor_hotkeys';
  let hotkeys = Object.assign({}, HOTKEY_DEFAULT);
  try { Object.assign(hotkeys, JSON.parse(localStorage.getItem(HOTKEY_KEY) || '{}')); } catch (e) {}
  let captureHotkey = null; // 按键捕获回调，设置面板录入时使用
  function saveHotkeys() {
    try { localStorage.setItem(HOTKEY_KEY, JSON.stringify(hotkeys)); } catch (e) {}
  }
  function normalizeHotkey(e) {
    let k = e.key;
    if (k === ' ') k = 'Space';
    if (k.length === 1) k = k.toLowerCase();
    return k || '';
  }
  function hotkeyLabel(k) {
    if (k === 'Space') return '空格';
    if (k === 'Tab') return 'Tab';
    return (k || '').toUpperCase();
  }
  function matchesHotkey(e, key) {
    if (!key || e.ctrlKey || e.metaKey || e.altKey) return false;
    const n = normalizeHotkey(e);
    return n === (key.length === 1 ? key.toLowerCase() : key);
  }
  function modifierHeld(e, which) {
    if (which === 'Control') return !!(e.ctrlKey || e.metaKey);
    if (which === 'Shift') return !!e.shiftKey;
    if (which === 'Alt') return !!e.altKey;
    return false;
  }
  // 「设为结束时间」专用：允许按下指定的修饰键。用 e.code 兜底，避免 Alt/Shift
  // 把字母键变成其它字符（部分浏览器里 Alt+E 的 e.key 不是 'e'）。
  function keyChar(e) {
    if (e.code && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
    if (e.code && /^Digit\d$/.test(e.code)) return e.code.slice(5);
    return normalizeHotkey(e);
  }
  function matchesModifiedHotkey(e, key, mod) {
    if (!key || !mod || !modifierHeld(e, mod)) return false;
    if (mod === 'Control' && (e.altKey || e.shiftKey)) return false;
    if (mod === 'Shift' && (e.ctrlKey || e.metaKey || e.altKey)) return false;
    if (mod === 'Alt' && (e.ctrlKey || e.metaKey || e.shiftKey)) return false;
    return keyChar(e) === (key.length === 1 ? key.toLowerCase() : key);
  }
  function setNewType(v) {
    if (!Object.prototype.hasOwnProperty.call(TYPES, v)) return;
    state.newType = Number(v);
    if ($('typeSel')) $('typeSel').value = String(v);
    document.querySelectorAll('#legend span').forEach((x, j) =>
      x.classList.toggle('active', Number(x.dataset.v) === state.newType));
  }
  // Return the note-type id whose hotkey matches this key event, or null.
  // Smallest id wins if two types share a key (documented in settings).
  function typeHotkeyMatch(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    const ids = Object.keys(TYPES).map(Number).sort((a, b) => a - b);
    for (const v of ids) {
      const hk = hotkeys['type' + v];
      if (hk && matchesHotkey(e, hk)) return v;
    }
    return null;
  }
  function cycleNoteType() {
    const ids = Object.keys(TYPES).map(Number).sort((a, b) => a - b);
    const i = ids.indexOf(state.newType);
    setNewType(ids[(i + 1 + ids.length) % ids.length]);
    if (hotkeys.typeKeyPlace && state.modelPlace) placeAtHand();
    else setStatus(`添加音符类型：${TYPES[state.newType]}`);
  }

  const chart = () => charts[state.chartIndex] || {};
  const markers = () => chart().markers || [];
  const duration = () => {
    // The loaded track IS the source of truth for the timeline length: the old
    // "+2s tail" on top of the last note made the ruler disagree with the mp3,
    // and switching songs briefly showed a length taken from the previous
    // chart. Only a note that genuinely lies past the end of the audio (a
    // mismatched chart) may extend it, so such a note stays reachable.
    let end = 0;
    for (const m of markers()) end = Math.max(end, m.t + (m.d || 0));
    const md = musicDuration();
    if (md > 0) return Math.max(md, end > md + 0.5 ? end : md);
    return Math.max(end + 1, 10);
  };
  const colorOf = (m) => (COLOR_SETS[state.colorSet] || COLOR_SETS.MCS_01)[m.h === 1 ? 1 : 0];
  const libEntry = () => library[(chart().song || '').toUpperCase()] || null;

  // The preview panel serves web_preview/ as its root, a plain local server may
  // serve the project root, and file:// resolves relative to web_preview/ — try
  // all three so the same index.html works everywhere.
  function pathVariants(rel) {
    if (!rel || /^[a-z]+:\/\//i.test(rel) || rel.startsWith('blob:')) return [rel].filter(Boolean);
    const out = [];
    const add = (p) => { if (p && !out.includes(p)) out.push(p); };
    add(rel);
    if (rel.startsWith('unpacked_songs/') || rel.startsWith('audio/') || rel.startsWith('assets/')) {
      add(`web_preview/${rel}`);
      add(`../${rel}`);
    }
    return out;
  }
  function bpmAt(t) {
    const segs = (chart().tempo || []).slice().sort((a, b) => (a.t || 0) - (b.t || 0));
    let bpm = segs.length ? segs[0].bpm : 120;
    for (const s of segs) {
      if ((s.t || 0) <= t) bpm = s.bpm || bpm;
      else break;
    }
    bpm = Number(bpm);
    return Number.isFinite(bpm) && bpm > 0 ? Math.max(30, Math.min(400, bpm)) : 120;
  }
  // note approach time measured in BEATS, so higher BPM notes really flow faster
  function leadSeconds() { return (60 / bpmAt(state.time)) * state.leadBeats; }
  // The editor works in seconds; the game chart format stores beats.
  // TempoMapCode.m_time is already seconds, marker times are beats.
  function tempoSegs(tempo) {
    const list = (tempo || []).slice().sort((a, b) => (a.t || 0) - (b.t || 0));
    if (!list.length) return [{ beat_start: 0, sec_start: 0, bpm: 120 }];
    const segs = [];
    for (let i = 0; i < list.length; i++) {
      const sec_start = list[i].t || 0, bpm = list[i].bpm || 120;
      const prev = segs[segs.length - 1];
      const beat_start = i === 0 ? 0
        : prev.beat_start + (sec_start - prev.sec_start) * prev.bpm / 60;
      segs.push({ beat_start, sec_start, bpm });
    }
    return segs;
  }
  function beatToSec(beat, tempo) {
    const segs = tempoSegs(tempo || chart().tempo);
    let s = segs[0];
    for (const q of segs) { if ((beat || 0) >= q.beat_start) s = q; else break; }
    return s.sec_start + ((beat || 0) - s.beat_start) * 60 / s.bpm;
  }
  function secToBeat(sec, tempo) {
    const segs = tempoSegs(tempo || chart().tempo);
    let s = segs[0];
    for (const q of segs) { if (sec >= q.sec_start) s = q; else break; }
    return s.beat_start + (sec - s.sec_start) * s.bpm / 60;
  }

  function sprite(m, part = 'body') {
    const set = SET_FOR_TYPE[m.y];
    if (!set) return null;
    const path = `assets/${set}_${colorOf(m)}_${part}.png`;
    if (!(path in state.images)) {
      const img = new Image(); img.src = path; state.images[path] = img;
    }
    const img = state.images[path];
    return img.complete && img.naturalWidth ? img : null;
  }

  function fitCanvas(canvas, ctx) {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: rect.width, h: rect.height };
  }

  // ---------- audio ----------
  function musicCandidates() {
    const sid = (chart().song || 'M001').toUpperCase();
    const raw = [];
    if (state.musicOverride[sid]) raw.push(state.musicOverride[sid]);
    // the selected chart's own folder is the primary source — game music packed
    // next to the chart JSON (unpacked library / imported folder).
    if (chart().music) {
      raw.push(chart().music);
      // The editor also writes a PCM copy for the game. If music.mp3 turns out
      // to be undecodable in <audio> (or is really a WAV under an .mp3 name),
      // the .wav sibling still plays instead of leaving the editor silent.
      if (/[?&]name=music\.mp3\b/.test(chart().music))
        raw.push(chart().music.replace(/([?&]name=)music\.mp3\b/, '$1music.wav'));
    }
    const lib = libEntry();
    if (lib && lib.music) raw.push(`unpacked_songs/${lib.folder}/${lib.music}`);
    raw.push(`audio/${sid.toLowerCase()}.mp3`); // built-in fallback
    const out = [];
    for (const r of raw) for (const p of pathVariants(r)) if (!out.includes(p)) out.push(p);
    return out;
  }
  // A token makes every pending "try next candidate" callback obsolete as soon
  // as the user imports a file or selects another chart.  Without it a late
  // error event from the previous source can silently replace the imported mp3.
  function loadMusicForChart() {
    if (!state.audio) return;
    const token = ++state.musicToken;
    const list = musicCandidates();
    let i = 0;
    const apply = () => {
      if (token !== state.musicToken) return;
      if (i >= list.length) {
        setStatus('音乐未找到，可用「选择歌曲文件」指定 mp3');
        if ($('musicLabel')) $('musicLabel').textContent = '音乐未找到';
        return;
      }
      const src = list[i++];
      state.audio.__tryNext = () => {
        if (token !== state.musicToken) return;
        // Say which file failed. Silently walking the fallback list looked
        // exactly like "the music did not load" with no clue why.
        setStatus(`音乐加载失败：${decodeURIComponent((src.split('/').pop() || src))}，尝试备用音源…`);
        apply();
      };
      state.audio.src = src;
      state.audio.playbackRate = state.speed;
      state.audio.load();
    };
    apply();
  }
  function musicDuration() {
    const a = state.audio;
    return a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
  }
  // Never wrap around: once the song ends it stays ended until the user seeks.
  function clampMusicTime(t) {
    const d = musicDuration();
    return d ? Math.max(0, Math.min(t, d - 0.02)) : t;
  }
  function formatSec(t) {
    if (!isFinite(t)) return '—';
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }
  function ensureAudio() {
    if (state.audio) return;
    const audio = new Audio();
    audio.loop = false; audio.preload = 'auto'; audio.playbackRate = state.speed;
    audio.addEventListener('error', () => { if (audio.__tryNext) audio.__tryNext(); });
    audio.addEventListener('ended', () => {
      if (!state.playing) return;
      state.playing = false; state.lastTs = 0;
      $('playBtn').textContent = '播放';
      setStatus(`音乐已结束（${formatSec(audio.duration)}）；谱面剩余部分可拖动时间轴查看`);
    });
    function updateMusicLabel() {
      if (!$('musicLabel')) return;
      const src = audio.currentSrc || audio.src || '';
      const file = decodeURIComponent(src.split('/').pop() || '');
      const song = (chart().title || chart().song || '').trim();
      const dur = musicDuration() ? ` · ${formatSec(audio.duration)}` : '';
      $('musicLabel').textContent = song ? `${song} · ${file}${dur}` : `${file}${dur}`;
      $('musicLabel').title = `当前谱面文件夹中的音乐（${formatSec(audio.duration)}）: ${src}`;
    }
    audio.addEventListener('loadedmetadata', () => {
      refreshStats(); updateMusicLabel();
      if (typeof drawTimeline === 'function') drawTimeline();
      if (state.time > 0 && !state.playing) { seekMusic(); seekVideo(); }
    });
    audio.addEventListener('canplay', () => {
      audio.playbackRate = state.speed;
      // Align the newly loaded song with the chart's current position.
      if (state.time > 0 && !state.playing) { seekMusic(); seekVideo(); }
      refreshStats(); updateMusicLabel();
      if (state.playing && $('musicOn').checked) audio.play().catch(() => {});
    });
    state.audio = audio;
    for (const name of Object.values(SE_FOR_TYPE)) {
      const a = new Audio(`audio/${name}.mp3`);
      a.preload = 'auto';
      state.sePool[name] = a;
    }
  }
  function initAudio() { ensureAudio(); loadMusicForChart(); }
  function playSE(m) {
    if (!$('seOn').checked) return;
    const name = SE_FOR_TYPE[m.y];
    const base = state.sePool[name];
    if (!base) return;
    const a = base.cloneNode();
    a.volume = ($('volume').value / 100) * 0.9;
    a.play().catch(() => {});
    setTimeout(() => { a.src = ''; }, 1200);
  }
  function syncMusic() {
    const a = state.audio;
    if (!a) return;
    a.volume = $('volume').value / 100;
    a.playbackRate = state.speed;
    if (!$('musicOn').checked) { if (!a.paused) a.pause(); return; }
    if (state.playing && a.paused && !a.ended) {
      try { a.currentTime = clampMusicTime(state.time - state.audioOffset); } catch (e) {}
      a.play().catch(() => {});
    }
  }
  function seekMusic() {
    const a = state.audio;
    if (a && musicDuration()) {
      try { a.currentTime = clampMusicTime(state.time - state.audioOffset); } catch (e) {}
    }
  }
  function updateCover() {
    const img = $('coverImg'), ph = $('coverPlaceholder');
    const raw = [];
    if (chart().jacket) raw.push(chart().jacket);
    const lib = libEntry();
    if (lib && lib.jacket) raw.push(`unpacked_songs/${lib.folder}/${lib.jacket}`);
    const candidates = [];
    for (const r of raw) for (const p of pathVariants(r)) if (!candidates.includes(p)) candidates.push(p);
    img.onerror = null; img.onload = null;
    const showImage = (ok) => {
      img.hidden = !ok;
      if (ph) ph.hidden = ok;
    };
    if (!candidates.length) { showImage(false); return; }
    let idx = 0;
    img.onload = () => showImage(true);
    img.onerror = () => {
      if (idx < candidates.length) img.src = candidates[idx++];
      else { showImage(false); img.onerror = null; }
    };
    showImage(true);
    img.src = candidates[idx++];
  }

  // ---------- preview video ----------
  // The video playhead follows the chart plus a user-adjustable delay.
  function videoTime() { return state.time + state.videoDelay; }
  function clampVideoTime(v, t) {
    if (!isFinite(v.duration) || v.duration <= 0) return Math.max(0, t);
    return Math.max(0, Math.min(t, v.duration - 0.02));
  }
  function setVideoStatus(msg, isErr) {
    const el = $('videoStatus');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('err', !!isErr);
  }
  function applyVideoTransform() {
    const v = state.video;
    if (!v) return;
    v.style.transform =
      `translate(${state.videoX * 50}%, ${-state.videoY * 50}%) scale(${state.videoScale})`;
    v.style.opacity = String(state.videoOpacity);
    v.playbackRate = state.speed;
    for (const [id, val] of [['videoScaleNum', state.videoScale.toFixed(2)],
                             ['videoXNum', state.videoX.toFixed(2)],
                             ['videoYNum', state.videoY.toFixed(2)],
                             ['videoOpacityNum', state.videoOpacity.toFixed(2)]]) {
      if ($(id)) $(id).textContent = val;
    }
    const slider = $('videoDelay'), num = $('videoDelayNum');
    if (slider && document.activeElement !== slider) slider.value = String(state.videoDelay);
    if (num && document.activeElement !== num) num.value = state.videoDelay.toFixed(2);
  }
  function seekVideo() {
    const v = state.video;
    if (!v) return;
    try { v.currentTime = clampVideoTime(v, videoTime()); } catch (e) {}
  }
  function syncVideo() {
    const v = state.video;
    if (!v) return;
    v.playbackRate = state.speed;
    v.muted = $('videoMute').checked;
    if (state.playing) { if (v.paused) v.play().catch(() => {}); }
    else if (!v.paused) v.pause();
  }
  function importVideo(file) {
    const v = $('stageVideo');
    if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
    state.videoFallbackTried = false;
    state.videoUrl = URL.createObjectURL(file);
    state.video = v;
    const fail = () => {
      setVideoStatus('无法解码：请换用 MP4(H.264) 或 WebM', true);
      setStatus(`视频无法解码：${file.name}（浏览器不支持该编码，请转为 H.264 MP4 或 WebM）`);
    };
    v.onloadedmetadata = () => {
      const dur = isFinite(v.duration) ? formatSec(v.duration) : '?';
      setVideoStatus(`就绪 ${dur} · ${v.videoWidth || 0}×${v.videoHeight || 0}`);
      if (isFinite(v.duration) && videoTime() > v.duration - 0.1)
        setStatus(`视频只有 ${dur}，当前谱面位置已超出视频末尾，请调整延迟或拖动时间轴`);
      seekVideo();
    };
    v.onloadeddata = () => { seekVideo(); };
    v.onerror = () => {
      // Some file:// / embedded WebViews reject blob URLs for media.
      if (!state.videoFallbackTried) {
        state.videoFallbackTried = true;
        setVideoStatus('兼容模式加载中…');
        const fr = new FileReader();
        fr.onload = () => { v.src = String(fr.result); v.load(); };
        fr.onerror = fail;
        fr.readAsDataURL(file);
        return;
      }
      fail();
    };
    v.src = state.videoUrl;
    v.style.display = 'block';
    v.load();
    seekVideo(); syncVideo(); applyVideoTransform();
    setVideoStatus('加载中…');
    $('videoControls').classList.remove('off');
    $('videoName').textContent = file.name;
    setStatus(`已导入视频: ${file.name}（显示在音符下方，用「延迟」对齐音乐）`);
  }

  // data/waveforms.js is loaded with a <script> tag so it also works on file://
  if (window.TETOTE_WAVEFORMS) state.waveforms = window.TETOTE_WAVEFORMS;
  else fetch('audio/waveforms.json').then(r => r.json()).then(j => {
    state.waveforms = j;
  }).catch(() => {});

  // ---------- history ----------
  function snapshot() {
    state.undo.push(JSON.stringify(chart().markers));
    if (state.undo.length > 50) state.undo.shift();
    state.redo = '';
    markDirty();
  }
  function undo() {
    const s = state.undo.pop();
    if (!s) return;
    state.redo = JSON.stringify(chart().markers);
    chart().markers = JSON.parse(s);
    state.selected = null; state.traceSel = -1;
    state.curveA = -1; state.curveB = -1; state.curvePreview = null;
    renderTraceEditor(); refreshStats(); setStatus('撤销');
  }
  function redo() {
    if (!state.redo) return;
    state.undo.push(JSON.stringify(chart().markers));
    chart().markers = JSON.parse(state.redo);
    state.redo = '';
    state.selected = null; state.traceSel = -1;
    state.curveA = -1; state.curveB = -1; state.curvePreview = null;
    renderTraceEditor(); refreshStats(); setStatus('重做');
  }
  function refreshBarInfo() {
    const el = $('barInfo');
    if (!el) return;
    const b = (60 / bpmAt(state.time)) * snapStepBeats();
    el.textContent = `小节 ${$('snapDiv').selectedOptions[0].textContent} · 格 ${b.toFixed(3)}s`;
  }
  function setStatus(msg, isErr) {
    const n = $('status');
    n.textContent = msg;
    n.classList.toggle('err', !!isErr);
    clearTimeout(setStatus.t);
    setStatus.t = setTimeout(() => { $('status').textContent = ''; }, 2500);
  }

  // ---------- edit helpers ----------
  // Snap in the beat domain so tempo changes and the timeline's measure lines
  // agree. snapDiv is a fraction of a 4/4 bar: 4 -> 1 beat, 8 -> 1/2 beat, etc.
  function snapStepBeats() { return 4 / Math.max(1, state.snapDiv || 4); }
  function snapTime(t) {
    if (!state.snap) return t;
    const step = snapStepBeats();
    return Math.max(0, beatToSec(Math.round(secToBeat(t) / step) * step));
  }
  function addMarker(t, x, y) {
    snapshot();
    const m = {
      t: Math.max(0, snapTime(t)), d: 0, y: state.newType, h: state.newHand,
      x: clampStageX(x), p: Math.max(-0.4, Math.min(0.4, y)),
      r: 0, a: 0, k: state.newTrack,
    };
    if (isTrace(m)) {
      // New slides start with the head as a control point (★) plus a temporary
      // tail; the tail is replaced once the user sets real relay/end points.
      m.d = 0.5;
      m.tf = [
        { s: m.t, x: m.x, y: m.p, ctrl: true },
        { s: m.t + m.d, x: m.x, y: Math.max(-0.5, Math.min(0.5, m.p + 0.15)) },
      ];
    }
    chart().markers.push(m);
    chart().markers.sort((a, b) => a.t - b.t);
    state.selected = m;
    refreshStats(); selectMarker(m); playSE(m);
    setStatus(`已添加 ${TYPES[m.y]} @ ${m.t.toFixed(2)}s`);
    return m;
  }
  // ---------- 模型手部放置 ----------
  // 预览模块把「某一时刻手掌关节在屏幕上的位置」换算成谱面坐标（x/y 都是
  // 舞台归一化 ±0.5，和 note 的坐标同一套），这里只负责加偏移、落音符。
  // 偏移是舞台归一化单位：0.01 ≈ 舞台宽度的 1%（9:16 时约 3.6px@360 宽）。
  const MODEL_PLACE_KEY = 'tetote_model_place';
  const HAND_OFF_KEY = 'tetote_hand_offset';
  // hand 用的是**玩家的手**（0=左 / 1=右）：游戏是两人面对面，谱面里 handLR 记的
  // 也是玩家要用的那只手，模型用哪只手演由镜像决定（预览模块里换算成骨骼）。
  function handSample(hand, t) {
    const f = window.TETOTE_PREVIEW_HAND_POS;
    if (typeof f !== 'function') return { ok: false, reason: 'no-preview' };
    const r = f(hand === 1 ? 'right' : 'left', t);
    return r && r.ok
      ? { ok: true, x: r.x, y: r.y, modelHand: r.modelHand, mirror: r.mirror }
      : { ok: false, reason: (r && r.reason) || 'no-model' };
  }
  function handPointAt(hand, t) {
    const r = handSample(hand, t);
    if (!r.ok) return r;
    return {
      ok: true,
      x: clampStageX(r.x + (Number(state.handOffX) || 0)),
      // Note vertical range in the game is +-0.4 (see addMarker), not +-0.5.
      y: Math.max(-0.4, Math.min(0.4, r.y + (Number(state.handOffY) || 0))),
      modelHand: r.modelHand,
      mirror: r.mirror,
    };
  }
  // 「玩家左手」在模型上永远是对面那只（模型右手）——面对面的几何关系，
  // 跟镜像开关无关：镜像只换模型用哪只手演，画面这一侧该用哪只手不变。
  function modelHandText(modelHand) {
    return modelHand === 'right' ? '右手' : modelHand === 'left' ? '左手' : '手';
  }
  function handReasonText(reason) {
    if (reason === 'no-preview') return '预览模块未加载：请确认用 start_editor.bat 打开（file:// 直接打开会失败）';
    if (reason === 'no-bone') return '这个模型没有手部骨骼，无法取手部位置';
    return '预览区还没有模型：先在顶部「导入 VRM 模型」，再用手部放置';
  }
  // 模型模式下点音符类型 → 直接在「当前播放头时间 + 对应手部位置」落一个音符。
  // Trace 先只放起点（单点轨迹），等用户把播放头移到结束时间再点「设为结束时间」，
  // 那时才按手部运动采样整条路径。
  function placeAtHand() {
    if (!state.modelPlace) return null;
    const t = snapTime(state.time);
    const hp = handPointAt(state.newHand, t);
    if (!hp.ok) { setStatus(handReasonText(hp.reason), true); return null; }
    const m = addMarker(t, hp.x, hp.y);
    if (isTrace(m)) {
      m.tf = [{ s: m.t, x: m.x, y: m.p, ctrl: true }];
      m.cv = []; m.d = 0;
      state.traceSel = 0;
      renderTraceEditor(); updateDetail(m); drawStage(); drawTimeline();
      setStatus(`已按玩家${m.h ? '右' : '左'}手位置放 ${TYPES[m.y]} 起点 @ ${m.t.toFixed(2)}s（当前落在模型${modelHandText(hp.modelHand)}上）—— 把播放头移到结束时间，点「设为结束时间」自动沿手部轨迹生成路径`);
    } else {
      setStatus(`已按玩家${m.h ? '右' : '左'}手位置放置 ${TYPES[m.y]} @ ${m.t.toFixed(2)}s (x=${m.x.toFixed(3)}, y=${m.p.toFixed(3)}，落在模型${modelHandText(hp.modelHand)}上)`);
    }
    return m;
  }
  // Trace 的结束时间 = 当前播放头时刻；模型模式下手部轨迹决定路径形状。
  // 没有模型/手部数据时退化为「按新时长等比拉伸现有点」，形状不变。
  function sampleTraceFromHand(m, straight) {
    if (!isTrace(m)) return;
    const t0 = Number(m.t) || 0;
    const end = snapTime(state.time);
    if (end <= t0 + 1 / 120) { setStatus('结束时间必须晚于起点：先把播放头移到更靠后的时刻'); return; }
    const pts = ensureTf(m).slice();
    const head = pts[0] || { s: t0, x: m.x, y: m.p };
    let knots = null, sampled = false, handPath = null;
    const pathFn = window.TETOTE_PREVIEW_HAND_PATH;
    if (state.modelPlace && typeof pathFn === 'function') {
      const r = pathFn(m.h === 1 ? 'right' : 'left', t0, end, state.handStep);
      if (r && r.ok && Array.isArray(r.points) && r.points.length >= 2) {
        const offX = Number(state.handOffX) || 0, offY = Number(state.handOffY) || 0;
        handPath = r.points.map(q => ({
          s: Math.max(t0, Math.min(end, q.s)),
          x: clampStageX(q.x + offX),
          y: Math.max(-0.4, Math.min(0.4, q.y + offY)),
        }));
        if (handPath[0].s > t0) handPath.unshift({ s: t0, x: handPath[0].x, y: handPath[0].y });
        if (handPath[handPath.length - 1].s < end)
          handPath.push({ s: end, x: handPath[handPath.length - 1].x, y: handPath[handPath.length - 1].y });
        handPath.sort((a, b) => a.s - b.s);
        sampled = true;
      }
    }
    if (straight) {
      // 按住直线修饰键时只要首尾两点，中间的手部抖动一律不要。
      const first = sampled ? handPath[0] : head;
      const lastPt = sampled ? handPath[handPath.length - 1]
                             : (pts.length > 1 ? pts[pts.length - 1] : head);
      knots = [
        { s: t0, x: first.x, y: first.y, ctrl: true },
        { s: end, x: lastPt.x, y: lastPt.y, ctrl: true },
      ];
      sampled = false;   // 不保留采样参考曲线，否则画出来的还是弯的
      handPath = null;
    }
    if (!knots) {
      if (sampled) {
        // Only the two ends become relay knots. The sampled dance curve lives
        // in m.hp, so the path is drawn perfectly without burying the stage in
        // dots; 「沿路径补齐」 bakes the samples into knots when needed.
        knots = [
          { s: t0, x: handPath[0].x, y: handPath[0].y, ctrl: true },
          { s: end, x: handPath[handPath.length - 1].x,
            y: handPath[handPath.length - 1].y, ctrl: true },
        ];
      } else {
        const spanOld = Math.max(1 / 60, (pts.length > 1 ? pts[pts.length - 1].s - (pts[0] || head).s : 0) || m.d || 1 / 60);
        const s0 = (pts[0] || head).s;
        knots = (pts.length ? pts : [head]).map(q => ({
          s: Math.max(t0, t0 + (q.s - s0) / spanOld * (end - t0)),
          x: q.x, y: q.y, ...(isCtrlPoint(q) ? { ctrl: true } : {}),
        }));
      }
    }
    knots.sort((a, b) => a.s - b.s);
    // Sampling may overshoot/undershoot the requested window by float error.
    if (knots[0].s > t0 + 1e-6) knots.unshift({ s: t0, x: head.x, y: head.y, ctrl: true });
    if (knots[knots.length - 1].s < end - 1e-6)
      knots.push({ s: end, x: knots[knots.length - 1].x, y: knots[knots.length - 1].y, ctrl: true });
    knots[0].s = t0;
    knots[knots.length - 1].s = end;
    snapshot();
    m.tf = knots;
    m.cv = [];                    // 采样点本身就是路径，旧曲线段失效
    m.hp = sampled ? { step: Number(state.handStep) || 1 / 30, pts: handPath } : null;
    m.d = Math.max(1 / 60, end - t0);
    state.traceSel = knots.length - 1;
    state.curveA = -1; state.curveB = -1; state.curvePreview = null;
    markDirty();
    renderTraceEditor(); updateDetail(m); syncPropFields(m); drawStage(); drawTimeline();
    setStatus(straight
      ? `已把结束时间设为 ${end.toFixed(2)}s：首尾两点直接连线（按住直线修饰键，未沿手部曲线采样）`
      : sampled
        ? `已按玩家${m.h ? '右' : '左'}手运动轨迹画出曲线（${handPath.length} 个采样，${t0.toFixed(2)} → ${end.toFixed(2)}s）：先只放首尾 2 个中继点，要逐点调速度再点「沿路径补齐」`
        : `已把结束时间设为 ${end.toFixed(2)}s（没有手部数据：路径按时长等比拉伸，形状不变）`);
  }
  // 模型此刻朝向（面向镜头 / 背对镜头）＋镜像开关，写进手部模式的提示条：
  // 模型面向镜头时，它的**左臂**天然就在画面右侧——很多「标签是不是反了」的帧，
  // 其实只是这只手画在了右边而已。跳舞中途会转身，所以这个是逐帧变的。
  function faceHint() {
    const f = window.TETOTE_PREVIEW_FACING;
    if (typeof f !== 'function') return '';
    const r = f();
    if (!r || !r.ok) return '';
    const mir = $('vrmMirror');
    const on = !!(mir && mir.checked);
    return ' · ' + (r.front ? '模型面向镜头' : '模型背对镜头')
      + (mir ? (on ? '（镜像开）' : '（镜像关）') : '');
  }
  function syncModelPlaceUI() {
    const b = $('modelPlaceBtn'), hint = $('modelPlaceHint');
    if (b) {
      b.classList.toggle('active', !!state.modelPlace);
      b.textContent = state.modelPlace ? '✋ 模型手部放置：开' : '✋ 模型手部放置：关';
      b.title = state.modelPlace
        ? '已开启：点上方任一音符类型，会按当前播放头时间 + 模型对应手部的位置直接落音符（再点一下关闭）'
        : '点一下开启：之后点音符类型不再只是“选中类型”，而是直接按模型手的位置在当前时间落音符';
    }
    if (hint) {
      const on = !!state.modelPlace;
      hint.textContent = on
        ? ('点类型即落音符 · 标签写「玩家的手」，下面小字是模型对应的那只手' + faceHint())
        : '开启后可用模型手部落音符';
      hint.classList.toggle('warn', on && typeof window.TETOTE_PREVIEW_HAND_POS !== 'function');
    }
  }
  // 舞台上画一个准星，显示「现在点类型会落在哪里」。
  // 手部放置的准星：**两只手都画**。当前手实心醒目，另一只淡一点。
  // 只画当前手时，一旦手臂交叉/贴在一起，就没法判断「标签是不是贴错了手」——
  // 之前按关节 / 按屏幕两边来回改都说不清，就是因为画面里只有一只手可对照。
  function drawHandTarget(ctx, w, h) {
    if (!state.modelPlace) return;
    const order = state.newHand === 1 ? [0, 1] : [1, 0];   // 当前手最后画，盖在上面
    for (const hand of order) drawOneHandTarget(ctx, w, h, hand);
  }
  function drawOneHandTarget(ctx, w, h, hand) {
    const active = hand === state.newHand;
    const r = handPointAt(hand, state.time);
    if (!r.ok) return;
    const x = stageX(r.x, w), y = stageY(r.y, h);
    const col = hand === 1 ? '#7fd1ff' : '#ff9ec4';
    const rad = Math.max(active ? 7 : 5, w * (active ? 0.022 : 0.016));
    const arm = w * (active ? 0.045 : 0.03);
    ctx.save();
    ctx.strokeStyle = col;
    ctx.globalAlpha = active ? 0.95 : 0.42;
    ctx.lineWidth = active ? 1.5 : 1;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash(active ? [3, 3] : [2, 4]);
    ctx.beginPath();
    ctx.moveTo(x - arm, y); ctx.lineTo(x + arm, y);
    ctx.moveTo(x, y - arm); ctx.lineTo(x, y + arm);
    ctx.stroke();
    ctx.setLineDash([]);
    // 标签主行写「玩家的手」（谱面里记的就是这个），次行写它此刻对应模型的哪只手。
    // 面对面镜像时这两个是反的：玩家右手 ＝ 模型左手，光看关节名容易以为标错了。
    ctx.globalAlpha = active ? 0.95 : 0.5;
    ctx.fillStyle = col;
    ctx.font = (active ? 'bold ' : '') + Math.max(9, Math.round(w * (active ? 0.028 : 0.023))) + 'px sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(hand === 1 ? '右手 R' : '左手 L',
      x + w * 0.035, y - w * (active ? 0.02 : 0.012));
    if (r.modelHand && modelHandText(r.modelHand)[0] !== (hand === 1 ? '右' : '左')) {
      ctx.font = Math.max(8, Math.round(w * (active ? 0.021 : 0.018))) + 'px sans-serif';
      ctx.fillText('模型' + modelHandText(r.modelHand), x + w * 0.035,
        y + w * (active ? 0.022 : 0.019));
    }
    ctx.restore();
  }
  function deleteMarker(m) {    if (!m) return;
    const i = chart().markers.indexOf(m);
    if (i < 0) return;
    snapshot();
    chart().markers.splice(i, 1);
    state.selected = null;
    refreshStats(); updateDetail(null);
    setStatus('已删除音符');
  }
  function selectMarker(m) {
    // Curve ends belong to the note they were picked on; keeping stale indices
    // would silently point at unrelated points of the next slide.
    if (state.selected !== m) { state.curveA = -1; state.curveB = -1; state.curvePreview = null; }
    state.selected = m;
    updateDetail(m);
    renderTraceEditor();
    if (!m) return;
    if (isTrace(m) && (state.traceSel < 0 || state.traceSel >= ensureTf(m).length))
      state.traceSel = Math.max(0, ensureTf(m).length - 1);
    $('pType').value = String(m.y);
    $('pTime').value = m.t.toFixed(2);
    $('pLen').value = (m.d || 0).toFixed(2);
    $('pTrack').value = String(m.k);
    $('pHand').value = String(m.h);
    $('pX').value = m.x.toFixed(3);
    $('pY').value = m.p.toFixed(3);
    $('pDir').value = String(m.a);
    $('pRad').value = String(m.r || 0);
  }
  // Length/track inputs are plain fields: after an action changes m.t / m.d
  // (「设为结束时间」, 「沿路径补齐」, drag) the stale field value would be written
  // back on its next change event and silently undo the action. Keep them in
  // sync with the model whenever they change.
  function syncPropFields(m) {
    if (!m || m !== state.selected) return;
    const active = document.activeElement;
    // Never overwrite a field the user is typing into.
    const put = (id, v) => {
      const el = $(id);
      if (el && el !== active && el.value !== v) el.value = v;
    };
    put('pLen', (Number(m.d) || 0).toFixed(2));
    put('pTime', (Number(m.t) || 0).toFixed(2));
    put('pTrack', String(m.k));
    put('pX', (Number(m.x) || 0).toFixed(3));
    put('pY', (Number(m.p) || 0).toFixed(3));
  }
  function applyProps() {
    const m = state.selected;
    if (!m) return;
    snapshot();
    m.y = Number($('pType').value);
    m.t = Math.max(0, snapTime(Number($('pTime').value) || 0));
    m.d = Math.max(0, snapTime(Number($('pLen').value) || 0));
    m.k = Math.max(0, Math.min(10, Number($('pTrack').value) || 0));
    m.h = Number($('pHand').value);
    // X may exceed +-0.5 in wide mode (extension area) but must not leave the
    // viewport: clampStageX follows the current playfield width.
    m.x = clampStageX(Number($('pX').value) || 0);
    $('pX').value = m.x.toFixed(3);
    m.p = Number($('pY').value) || 0;
    m.a = Number($('pDir').value) || 0;
    m.r = Number($('pRad').value) || 0;
    chart().markers.sort((a, b) => a.t - b.t);
    markDirty();
    refreshStats(); updateDetail(m); drawStage(); drawTimeline();
  }
  function duplicateMarker() {
    const m = state.selected;
    if (!m) return;
    snapshot();
    const copy = JSON.parse(JSON.stringify(m));
    copy.t += 0.5;
    chart().markers.push(copy);
    chart().markers.sort((a, b) => a.t - b.t);
    state.selected = copy; refreshStats(); selectMarker(copy);
    setStatus('已复制音符 (+0.5s)');
  }

  // ---------- clipboard / mirror ----------
  // A real clipboard: copy keeps the note untouched, cut removes it, paste
  // drops a deep copy at the playhead.  Whole-note JSON is cloned so slide
  // control points (tf) and path data (tp) come along intact.
  function copySelected(makeCut) {
    const m = state.selected;
    if (!m) { setStatus('请先选中一个音符'); return; }
    state.clipboard = JSON.parse(JSON.stringify(m));
    if (makeCut) {
      snapshot();
      const i = chart().markers.indexOf(m);
      if (i >= 0) chart().markers.splice(i, 1);
      state.selected = null; state.traceSel = -1;
      refreshStats(); updateDetail(null); renderTraceEditor();
      setStatus('已剪切音符，Ctrl+V 粘贴到游标处');
    } else {
      setStatus('已复制音符，Ctrl+V 粘贴到游标处');
    }
  }
  function pasteClipboard() {
    const src = state.clipboard;
    if (!src) { setStatus('剪贴板为空，请先复制或剪切音符'); return; }
    snapshot();
    const copy = JSON.parse(JSON.stringify(src));
    const dt = Math.max(0, snapTime(state.time)) - src.t;
    copy.t = Math.max(0, src.t + dt);
    // Slide path points carry their own times; shift them with the note.
    if (copy.tf && copy.tf.length) copy.tf.forEach(q => { q.s = Math.max(0, q.s + dt); });
    shiftHandPath(copy, dt);
    chart().markers.push(copy);
    chart().markers.sort((a, b) => a.t - b.t);
    selectMarker(copy); refreshStats();
    setStatus(`已粘贴到 ${copy.t.toFixed(2)}s`);
  }
  // Left-right mirror about the stage centre line (x -> -x).  For slides the
  // whole path is mirrored; for slashes the direction angle is mirrored too.
  function mirrorSelected() {
    const m = state.selected;
    if (!m) { setStatus('请先选中一个音符'); return; }
    snapshot();
    const fx = v => clampStageX(-Number(v) || 0);
    m.x = fx(m.x);
    if (m.tf && m.tf.length) m.tf.forEach(q => { q.x = fx(q.x); });
    if (hpPts(m)) for (const p of m.hp.pts) p.x = fx(p.x);
    if (m.tp && m.tp.length) for (let i = 0; i + 1 < m.tp.length; i += 2) m.tp[i] = fx(m.tp[i]);
    if (SLASH_TYPES.includes(m.y)) m.a = ((180 - (Number(m.a) || 0)) % 360 + 360) % 360;
    refreshStats(); updateDetail(m); drawStage();
    setStatus('已左右镜像选中音符');
  }

  // ---------- stage rendering ----------
  // The game maps a note's normalized x onto the 9:16 PLAYFIELD width, not onto
  // the whole screen:
  //   InGameUtils.GetWorldPosition: viewportWidth = Screen.height * 0.5625 / Screen.width
  //   screenX = (pos.x * viewportWidth + 0.5) * Screen.width
  // so +-0.5 always reaches the edges of the 9:16 strip (= height * 0.5625 px).
  // In 16:9 mode that strip is a centred column and pos.x beyond +-0.5 lands in
  // the former black-bar area - that is exactly the space wide mode opens up.
  // Keep every note size / grid step tied to this playfield width so switching
  // the view mode never rescales the notes.
  const PLAY_ASPECT = 0.5625;
  let STAGE_NW = 0;   // playfield width in CSS px (height * 0.5625)
  let STAGE_OX = 0;   // playfield left edge inside the canvas
  function playW(h) { return h * PLAY_ASPECT; }
  function setStage(rect) {
    STAGE_NW = Math.min(rect.width, playW(rect.height));
    STAGE_OX = (rect.width - STAGE_NW) / 2;
    return STAGE_NW;
  }
  function stageX(x, w) { return STAGE_OX + (w || STAGE_NW) * (0.5 + x); }
  function stageY(y, h) { return h * (0.5 - y); }
  function noteSize(m, w) { return (w || STAGE_NW) * (SIZE_RATIO[m.y] || .16); }
  // How far x may go: +-0.5 plus whatever the wide view added on each side.
  function maxStageX() {
    const nw = STAGE_NW || 1;
    return 0.5 + (STAGE_OX > 0 ? STAGE_OX / nw : 0);
  }
  function clampStageX(v) {
    const m = maxStageX(), n = Number(v) || 0;
    return Math.max(-m, Math.min(m, n));
  }
  function stageNormX(px, rect) {
    const nw = setStage(rect);
    return (px - STAGE_OX) / nw - 0.5;
  }
  function stageNormY(py, rect) { return 0.5 - py / rect.height; }
  function drawSprite(ctx, img, cx, cy, size, angle, alpha) {
    if (!img) return;
    ctx.save(); ctx.globalAlpha = alpha; ctx.translate(cx, cy);
    if (angle) ctx.rotate(angle);
    // Sprites keep their original texture aspect (slash is 2:1, special slash
    // ~1.72:1). `size` is the height; forcing a square squashed them.
    const ar = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
    const dw = size * ar, dh = size;
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }
  // The game positions a Trace/Trace_Fit head by interpolating its trace points
  // (MarkerUpdater_Trace*.GetMarkerPositionAtTime), NOT by MarkerData.position.
  // In our exported JSON m.x/m.p is the mirrored/gameplay value, so using it for
  // the head put left/right hands (and therefore pink/blue) on the wrong side.
  // ---------- curved segments ----------
  // A bend between two existing knots is stored on the marker, not baked into
  // the point list: m.cv = [{ a: knotTimeA, b: knotTimeB, amt: -1..1 }].
  // Keying by TIME (not index) means sorting / inserting / deleting points can
  // never leave a stale curve pointing at the wrong pair. Samples are only
  // generated when the user asks for them ("沿路径补齐") or on export.
  // The slider is expressed in "percent" and may go well past 100: a quadratic
  // bend only deviates by amt*len*0.25 from the chord, so 100% (amt=1) is a
  // fairly gentle arc. 3.0 lets the user pull the path into a real hook.
  const CURVE_MAX = 3;
  const CURVE_LOCK_KEY = 'tetote_curve_lock';
  function syncCurveLockBtn() {
    const b = $('curveLockBtn');
    if (!b) return;
    b.classList.toggle('active', !!state.curveLock);
    b.textContent = state.curveLock ? '✓ 中继点贴线' : '中继点贴线';
    b.title = state.curveLock
      ? '已开启（绿色）：拖动已曲线化那一段的中继点只会贴着曲线滑动，曲线保持原样；点一下关闭'
      : '点一下开启：拖动已曲线化那一段的中继点只会贴着曲线滑动，不会把曲线拖成折线';
  }
  function clampCurveAmt(v) {
    const n = Number(v) || 0;
    return Math.max(-CURVE_MAX, Math.min(CURVE_MAX, n));
  }
  function curveCtl(A, B, amt) {
    const dx = B.x - A.x, dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1e-6;
    const px = -dy / len, py = dx / len;
    return {
      x: (A.x + B.x) / 2 + px * amt * len * 0.5,
      y: (A.y + B.y) / 2 + py * amt * len * 0.5,
    };
  }
  function curveAt(m, t1, t2) {
    if (!m || !Array.isArray(m.cv)) return null;
    return m.cv.find(c => Math.abs(c.a - t1) < 1e-4 && Math.abs(c.b - t2) < 1e-4) || null;
  }
  // Curves are keyed by knot TIME, so moving one endpoint in time must move the
  // matching key too — otherwise the bend silently detaches from its points.
  function retimeCurves(m, oldS, newS) {
    if (!m || !Array.isArray(m.cv) || Math.abs(oldS - newS) < 1e-9) return;
    for (const c of m.cv) {
      if (Math.abs(c.a - oldS) < 1e-4) c.a = newS;
      if (Math.abs(c.b - oldS) < 1e-4) c.b = newS;
    }
  }
  function shiftCurves(m, delta) {
    if (!m || !Array.isArray(m.cv) || !delta) return;
    for (const c of m.cv) { c.a += delta; c.b += delta; }
  }
  // A bend is only meaningful while both of its knots exist; deleting one of
  // them would leave an orphan segment that can never be matched again.
  function pruneCurves(m) {
    if (!m || !Array.isArray(m.cv) || !m.cv.length) return;
    const pts = m.tf || [];
    const has = (t) => pts.some(q => Math.abs(q.s - t) < 1e-4);
    m.cv = m.cv.filter(c => has(c.a) && has(c.b));
  }
  // Release any bend whose interior contains this point. expandCurves ignores
  // knots inside a bend, so without this a dragged relay would look frozen.
  function dropBendAt(m, q) {
    if (!m || !Array.isArray(m.cv) || !m.cv.length || !q) return;
    const before = m.cv.length;
    m.cv = m.cv.filter(c => !(q.s > c.a + 1e-6 && q.s < c.b - 1e-6));
    if (m.cv.length !== before)
      setStatus('这段弯曲已转为折线：中继点仍在你放的位置');
  }
  // The committed bend a point sits inside (null when the point is on a plain
  // polyline stretch). Times are the bend's two ends, so it survives reordering.
  function bendAt(m, q) {
    if (!m || !Array.isArray(m.cv) || !m.cv.length || !q) return null;
    return m.cv.find(c => q.s > c.a + 1e-6 && q.s < c.b - 1e-6) || null;
  }
  // Nearest spot on that bend. Measured in stage pixels, so "the point hugs the
  // line" looks identical in the 9:16 and 16:9 views instead of drifting where
  // the aspect ratio stretches one axis.
  // Nearest point on the CURRENT path (sampled curve + knot offsets) at stage
  // coordinates (tx,ty). Used by 「中继点贴线」 so a relay can be slid along the
  // dance instead of being pulled off it.
  function nearestOnPath(m, tx, ty, rect) {
    const seg = traceSegments(m) || [];
    if (seg.length < 2) return null;
    const nw = setStage(rect);
    const d2 = (p) => {
      const dx = (p.x - tx) * nw, dy = (p.y - ty) * rect.height;
      return dx * dx + dy * dy;
    };
    let best = null, bd = Infinity;
    for (let i = 0; i + 1 < seg.length; i++) {
      const a = seg[i], b = seg[i + 1];
      for (let k = 0; k <= 8; k++) {
        const u = k / 8;
        const p = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
        const d = d2(p);
        if (d < bd) { bd = d; best = { t: a.t + (b.t - a.t) * u, x: p.x, y: p.y }; }
      }
    }
    return best;
  }
  function projectOnBend(m, cv, tx, ty, rect) {
    const pts = ensureTf(m);
    const A = pts.find(p => Math.abs(p.s - cv.a) < 1e-4);
    const B = pts.find(p => Math.abs(p.s - cv.b) < 1e-4);
    if (!A || !B || A === B) return null;
    const C = curveCtl(A, B, cv.amt);
    const nw = setStage(rect);
    const d2 = (p) => {
      const dx = (p.x - tx) * nw, dy = (p.y - ty) * rect.height;
      return dx * dx + dy * dy;
    };
    // Rough scan, then a few refinement passes around the winner.
    let bt = 0, bd = Infinity;
    for (let i = 0; i <= 96; i++) {
      const t = i / 96, d = d2(bezier(A, C, B, t));
      if (d < bd) { bd = d; bt = t; }
    }
    let lo = Math.max(0, bt - 1 / 96), hi = Math.min(1, bt + 1 / 96);
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i <= 16; i++) {
        const t = lo + (hi - lo) * (i / 16), d = d2(bezier(A, C, B, t));
        if (d < bd) { bd = d; bt = t; }
      }
      const w = (hi - lo) / 16;
      lo = Math.max(0, bt - w); hi = Math.min(1, bt + w);
    }
    const p = bezier(A, C, B, bt);
    return { x: p.x, y: p.y };
  }
  function bezier(A, C, B, u) {
    const v = 1 - u;
    return {
      x: v * v * A.x + 2 * v * u * C.x + u * u * B.x,
      y: v * v * A.y + 2 * v * u * C.y + u * u * B.y,
    };
  }
  // Expand every curve segment into dense samples (one per game frame) so the
  // drawn path, the moving head and the exported traceFitPoints all agree.
  // A bend may span several knots (makeCurve keeps the relay points and only
  // slides them onto the arc), so the far end of a bend is looked up by TIME
  // and the knots in between are skipped - they still exist and are editable,
  // they just sit on the bend instead of describing it.
  function expandCurves(m, knots) {
    if (!Array.isArray(m.cv) || !m.cv.length) return knots;
    const out = [knots[0]];
    for (let i = 0; i + 1 < knots.length; i++) {
      const A = knots[i];
      let cv = null, farT = 0, j = -1;
      for (const c of m.cv) {
        if (Math.abs(c.a - A.t) < 1e-4) { cv = c; farT = c.b; }
        else if (Math.abs(c.b - A.t) < 1e-4) { cv = c; farT = c.a; }
        if (cv) break;
      }
      if (cv) {
        for (let k = i + 1; k < knots.length; k++)
          if (Math.abs(knots[k].t - farT) < 1e-4) { j = k; break; }
      }
      if (j > i) {
        const B = knots[j];
        const C = curveCtl(A, B, cv.amt);
        const n = Math.max(6, Math.round(Math.abs(B.t - A.t) / FRAME_STEP));
        for (let k = 1; k < n; k++) {
          const q = bezier(A, C, B, k / n);
          out.push({ t: A.t + (B.t - A.t) * (k / n), x: q.x, y: q.y });
        }
        out.push(B);
        i = j - 1;   // the loop's i++ continues from the bend's far end
        continue;
      }
      out.push(knots[i + 1]);
    }
    return out;
  }
  // ---------- sampled dance path (m.hp) ----------
  // 「设为结束时间」 used to drop one relay dot every 1/30s straight into
  // m.tf.  A 6 second slide became 180 points: the stage turned into a cloud
  // of dots, the list became unreadable and every dot had to be dragged one by
  // one to fix the timing.  Now the sampled hand path is kept aside in m.hp
  // (a pure reference curve) and m.tf only holds the two end knots, so the
  // editor draws the dance as ONE smooth curve.  The knots then act as offsets
  // from that curve, blended linearly in time:
  //
  //     position(t) = hp(t) + lerp(knotA.delta, knotB.delta, u)
  //
  // so dragging a mid knot still reshapes the path locally (and retiming it
  // still changes the speed), while everything else keeps following the dance.
  // 「沿路径补齐」 bakes hp into real knots when the artist wants them.
  function hpPts(m) {
    const hp = m && m.hp;
    return (hp && Array.isArray(hp.pts) && hp.pts.length >= 2) ? hp.pts : null;
  }
  function hpAt(m, t) {
    const pts = hpPts(m);
    if (!pts) return null;
    if (t <= pts[0].s) return { s: pts[0].s, x: pts[0].x, y: pts[0].y };
    const last = pts[pts.length - 1];
    if (t >= last.s) return { s: last.s, x: last.x, y: last.y };
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].s <= t) lo = mid; else hi = mid;
    }
    const a = pts[lo], b = pts[hi];
    const u = (b.s - a.s) > 1e-9 ? (t - a.s) / (b.s - a.s) : 0;
    return { s: t, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  }
  // Blend the knot offsets over the base curve.  The knot times themselves are
  // inserted so a dragged knot lands exactly where the user dropped it.
  function expandHandPath(m, knots) {
    const pts = hpPts(m);
    if (!pts) return null;
    const ks = knots.map(k => {
      const b = hpAt(m, k.t);
      return { t: k.t, dx: b ? k.x - b.x : 0, dy: b ? k.y - b.y : 0 };
    }).sort((a, b) => a.t - b.t);
    const deltaAt = (t) => {
      if (!ks.length) return { dx: 0, dy: 0 };
      if (t <= ks[0].t) return ks[0];
      if (t >= ks[ks.length - 1].t) return ks[ks.length - 1];
      let lo = 0;
      while (lo + 1 < ks.length && ks[lo + 1].t <= t) lo++;
      const a = ks[lo], b = ks[Math.min(lo + 1, ks.length - 1)];
      const u = (b.t - a.t) > 1e-9 ? (t - a.t) / (b.t - a.t) : 0;
      return { dx: a.dx + (b.dx - a.dx) * u, dy: a.dy + (b.dy - a.dy) * u };
    };
    const times = new Set(pts.map(p => p.s));
    for (const k of ks) times.add(k.t);
    const out = [];
    for (const t of Array.from(times).sort((a, b) => a - b)) {
      const base = hpAt(m, t);
      if (!base) continue;
      const d = deltaAt(t);
      const x = base.x + d.dx, y = base.y + d.dy;
      const prev = out[out.length - 1];
      if (prev && Math.abs(prev.t - t) < 1e-6) { prev.x = x; prev.y = y; continue; }
      out.push({ t, x, y });
    }
    return out.length >= 2 ? out : null;
  }
  // Slide the whole reference curve (note retimed / moved / mirrored).
  function shiftHandPath(m, dt) {
    const pts = hpPts(m);
    if (!pts || !dt) return;
    for (const p of pts) p.s = Math.max(0, p.s + dt);
  }
  function moveHandPath(m, dx, dy) {
    const pts = hpPts(m);
    if (!pts) return;
    for (const p of pts) { p.x += dx; p.y += dy; }
  }
  function clearHandPath(m) {
    if (m && m.hp) { m.hp = null; }
  }
  function traceSegments(m) {
    if (m.tf && m.tf.length) {
      // m.tf is kept time-sorted by every edit; sort defensively for imports.
      const knots = m.tf.map(q => ({ t: Number(q.s) || 0, x: q.x, y: q.y }))
        .sort((p, q) => p.t - q.t);
      // While a sampled dance path is present it IS the shape; recorded bends
      // (cv) are a different tool and take over once the artist draws one.
      if (hpPts(m) && !(Array.isArray(m.cv) && m.cv.length)) {
        const hpSeg = expandHandPath(m, knots);
        if (hpSeg) return hpSeg;
      }
      return expandCurves(m, knots);
    }
    if (m.tp && m.tp.length >= 4) {
      const out = [], n = m.tp.length / 2, end = m.t + (m.d || 0);
      for (let i = 0; i < n; i++)
        out.push({ t: m.t + (end - m.t) * (n > 1 ? i / (n - 1) : 0),
                   x: m.tp[i * 2], y: m.tp[i * 2 + 1] });
      return out;
    }
    return [];
  }
  // Returns {x,y,done,i,frac} — the head position at time `now` along the path.
  function traceHead(m, now) {
    const seg = traceSegments(m);
    if (!seg.length) return null;
    if (seg.length === 1 || now <= seg[0].t) return { x: seg[0].x, y: seg[0].y, done: 0, i: 0, frac: 0 };
    const last = seg[seg.length - 1];
    if (now >= last.t) return { x: last.x, y: last.y, done: 1, i: seg.length - 1, frac: 1 };
    let totalSpan = 0;
    for (let i = 0; i + 1 < seg.length; i++) totalSpan += Math.max(0, seg[i + 1].t - seg[i].t);
    let acc = 0;
    for (let i = 0; i + 1 < seg.length; i++) {
      const a = seg[i], b = seg[i + 1], span = Math.max(0, b.t - a.t);
      if (now <= b.t || i === seg.length - 2) {
        const frac = span > 0 ? Math.max(0, Math.min(1, (now - a.t) / span)) : 1;
        return {
          x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac,
          done: totalSpan > 0 ? (acc + span * frac) / totalSpan : frac,
          i, frac,
        };
      }
      acc += span;
    }
    return { x: last.x, y: last.y, done: 1, i: seg.length - 1, frac: 1 };
  }

  // ---------- trace point editing ----------
  // Internally tf is [{s:seconds, x, y}]; legacy tp (flat x,y pairs) is
  // normalized to tf on first edit so both formats stay editable.
  function ensureTf(m) {
    if (!isTrace(m)) return [];
    if (!m.tf || !m.tf.length) {
      const conv = traceSegments(m).map(q => ({ s: q.t, x: q.x, y: q.y }));
      if (conv.length) {
        m.tf = conv;
      } else {
        // A plain Trace (type 2) imported from a game-format chart carries no
        // tracePoints at all, so the conversion above yields nothing - that left
        // the note with zero editable points ("Trace 的中继点挪不动"). Seed the
        // same head+tail pair addMarker() creates so every slide is editable.
        const t0 = Number(m.t) || 0;
        const x0 = Number(m.x) || 0;
        const y0 = Number(m.p) || 0;
        const span = Math.max(1 / 60, Number(m.d) || 0);
        m.tf = [
          { s: t0, x: x0, y: y0, ctrl: true },
          { s: t0 + span, x: x0, y: Math.max(-0.5, Math.min(0.5, y0 + 0.15)) },
        ];
      }
      m.tp = [];
    }
    return m.tf;
  }
  // The game samples Trace_Fit paths once per rendered frame (60 FPS):
  // dt ~= 0.01667s, first sample at t+1/60, last at t+d.  Positions between
  // sparse control points follow an eased curve.  Our editor keeps a few
  // control points (ctrl:true) and can regenerate the frame samples on demand.
  const FRAME_STEP = 1 / 60;
  const isCtrlPoint = (q) => !!(q && q.ctrl);
  // Set the selected item's TIME to the current playhead.  Works for every
  // note type; for a trace with a selected point it moves that point instead.
  function setSelectedTimeToCursor() {
    const m = state.selected;
    if (!m) { setStatus('请先选中一个音符'); return; }
    snapshot();
    const t = snapTime(state.time);
    if (isTrace(m) && state.traceSel >= 0 && ensureTf(m)[state.traceSel]) {
      const q = ensureTf(m)[state.traceSel];
      const oldS = q.s;
      q.s = t;
      retimeCurves(m, oldS, q.s);
      m.tf.sort((a, b) => a.s - b.s);
      state.traceSel = m.tf.indexOf(q);
      m.d = Math.max(m.d || 0, m.tf[m.tf.length - 1].s - m.t);
      setStatus(`已将轨迹点 ${state.traceSel + 1} 的时间设为 ${t.toFixed(3)}s`);
    } else {
      const delta = t - m.t;
      m.t = t;
      if (isTrace(m)) {
        // Shift the whole path with the note so its shape is preserved.
        for (const q of ensureTf(m)) q.s += delta;
        shiftHandPath(m, delta);
        shiftCurves(m, delta);
        m.tf.sort((a, b) => a.s - b.s);
      }
      setStatus(`已将 ${TYPES[m.y]} 的时间设为 ${t.toFixed(3)}s`);
    }
    chart().markers.sort((a, b) => a.t - b.t);
    renderTraceEditor(); updateDetail(m); selectMarker(m);
  }
  // Set the current playhead time as the selected note's end time.
  // Hold: just stores the length. Trace: the model's hand motion between start
  // and end becomes the path (fallback: stretch the existing shape).
  function setHoldEndTime(straight) {
    const m = state.selected;
    if (!m) { setStatus('请先选中一个音符'); return; }
    if (isTrace(m)) { sampleTraceFromHand(m, !!straight); return; }
    if (m.y !== 3) { setStatus('请先选中一个 Hold 或滑动音符'); return; }
    const end = Math.max(m.t + 1 / 60, snapTime(state.time));
    snapshot();
    m.d = Math.max(1 / 60, end - m.t);
    markDirty();
    updateDetail(m); selectMarker(m); syncPropFields(m);
    setStatus(`已将 Hold 结束时间设为 ${end.toFixed(3)}s（持续 ${m.d.toFixed(3)}s）`);
  }
  // Audio offset shifts the AUDIO relative to the chart: positive means the
  // music starts later (its waveform moves right), negative means it starts
  // earlier. Notes and the playhead never move. The value is saved with the
  // custom song so the in-game BGM can apply the same shift.
  function applyAudioOffset() {
    const input = $('audioOffset');
    const val = Number(input && input.value);
    if (!Number.isFinite(val)) { setStatus('音频偏移必须是数字'); return; }
    if (Math.abs(val - state.audioOffset) < 1e-9) {
      setStatus(`音频偏移已是 ${val.toFixed(3)}s，无需重复应用`); return;
    }
    state.audioOffset = val;
    chart().audioOffset = val;
    markDirty();
    syncSeek(); seekMusic(); drawTimeline();
    setStatus(`音频偏移 ${val >= 0 ? '+' : ''}${val.toFixed(3)}s：音符不动，音乐${val > 0 ? '延后' : val < 0 ? '提前' : '对齐'} ${Math.abs(val).toFixed(3)}s`);
  }
  // Add a relay point AT THE CURRENT PLAYHEAD: its time is the current cursor
  // time and its position is sampled from the trace's current path at that
  // instant.  The playhead can then be moved to any moment to add a point
  // exactly there, instead of blindly extending the selected point.
  function addRelayPoint() {
    const m = state.selected;
    if (!isTrace(m)) { setStatus('请先选中一条滑动音符'); return; }
    const pts = ensureTf(m);
    if (!pts.length) { setStatus('该滑动音符没有轨迹点'); return; }
    const t = snapTime(state.time);
    const head = traceHead(m, t);
    if (!head) { setStatus('无法计算当前时间的轨迹位置'); return; }
    snapshot();
    // If a point already sits at this time, just re-sample and select it.
    const near = pts.findIndex(q => Math.abs(q.s - t) < 1e-4);
    let q;
    if (near >= 0) {
      q = pts[near];
      q.x = clampStageX(head.x);
      q.y = Math.max(-0.5, Math.min(0.5, head.y));
      q.ctrl = true;
      state.traceSel = near;
    } else {
      q = {
        s: t,
        x: clampStageX(head.x),
        y: Math.max(-0.5, Math.min(0.5, head.y)),
        ctrl: true,
      };
      pts.push(q); pts.sort((a, b) => a.s - b.s);
      state.traceSel = pts.indexOf(q);
    }
    m.d = Math.max(m.d || 0, q.s - m.t);
    selectMarker(m); renderTraceEditor();
    setStatus(`已在当前时间 ${t.toFixed(3)}s 添加中继点 ★${state.traceSel + 1} (${q.x.toFixed(3)}, ${q.y.toFixed(3)})`);
  }
  function snapStepBeatsSec() {
    const bpm = bpmAt(state.time) || 120;
    return snapStepBeats() * 60 / bpm;
  }
  // Catmull-Rom through the existing path points.  Unlike a straight segment
  // between control points this preserves the curve of an imported path and
  // bends smoothly through any moved control points.
  function catmull(p0, p1, p2, p3, u) {
    const u2 = u * u, u3 = u2 * u;
    return 0.5 * ((2 * p1) + (-p0 + p2) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
  }
  // ---------- 曲线优化 ----------
  // Ramer–Douglas–Peucker：删掉「离首尾连线不足 tol」的中间点，保留真正的拐点。
  // 距离按屏幕高度归一化（舞台宽 = 高 * 0.5625），所以容差 % 在任何缩放下含义一致。
  function tracePointDistance(p, a, b) {
    const ax = a.x * 0.5625, ay = a.y;
    const bx = b.x * 0.5625, by = b.y;
    const px = p.x * 0.5625, py = p.y;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return Math.hypot(px - ax, py - ay);
    let u = ((px - ax) * dx + (py - ay) * dy) / l2;
    u = Math.max(0, Math.min(1, u));
    return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
  }
  function simplifyTracePoints(pts, tol) {
    if (!Array.isArray(pts) || pts.length < 3) return (pts || []).slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      if (b <= a + 1) continue;
      let far = -1, max = tol;
      for (let i = a + 1; i < b; i++) {
        const d = tracePointDistance(pts[i], pts[a], pts[b]);
        if (d > max) { max = d; far = i; }
      }
      if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }
  function optimizeTraceCurve() {
    const m = state.selected;
    if (!isTrace(m)) { setStatus('请先选中一条滑动音符'); return; }
    const raw = Number($('traceSmoothTol') && $('traceSmoothTol').value);
    const tol = Math.max(0.0005, Math.min(0.2, (Number.isFinite(raw) ? raw : 1.2) / 100));
    const done = (before, after) => {
      markDirty(); renderTraceEditor(); updateDetail(m); syncPropFields(m);
      drawStage(); drawTimeline();
      setStatus(`已优化曲线：${before} → ${after} 个点（容差 ${(tol * 100).toFixed(1)}%），轻微弯曲已拉直；Ctrl+Z 可撤销`);
    };
    const hp = hpPts(m);
    if (hp) {
      // 手部采样路径：先记下每个中继点相对原曲线的手工偏移，简化后原样贴回去。
      const deltas = (m.tf || []).map(q => {
        const b = hpAt(m, q.s);
        return { q, dx: b ? q.x - b.x : 0, dy: b ? q.y - b.y : 0 };
      });
      const slim = simplifyTracePoints(hp, tol);
      if (slim.length >= 2 && slim.length < hp.length) {
        snapshot();
        m.hp.pts = slim;
        for (const d of deltas) {
          const b = hpAt(m, d.q.s);
          if (!b) continue;
          d.q.x = clampStageX(b.x + d.dx);
          d.q.y = Math.max(-0.4, Math.min(0.4, b.y + d.dy));
        }
        pruneCurves(m);
        done(hp.length, slim.length);
      } else {
        setStatus(hp.length < 3 ? '这条曲线的采样点太少，无需优化'
          : `没有超过容差 ${(tol * 100).toFixed(1)}% 的弯曲：把容差调大再试`);
      }
      return;
    }
    // 已「沿路径补齐」的轨迹：直接简化中继点，时间不变、点数变少。
    const pts = ensureTf(m).slice().sort((a, b) => a.s - b.s);
    if (pts.length < 3) { setStatus('中继点不足 3 个，没有可优化的弯曲'); return; }
    const slim = simplifyTracePoints(pts, tol);
    if (slim.length >= 2 && slim.length < pts.length) {
      snapshot();
      const ctrlTimes = new Set(slim.filter(isCtrlPoint).map(q => q.s));
      m.tf = slim.map((q, i) => ({
        s: q.s, x: clampStageX(q.x), y: Math.max(-0.5, Math.min(0.5, q.y)),
        ...((i === 0 || i === slim.length - 1 || ctrlTimes.has(q.s)) ? { ctrl: true } : {}),
      }));
      pruneCurves(m);
      state.traceSel = -1; state.curveA = -1; state.curveB = -1; state.curvePreview = null;
      done(pts.length, slim.length);
    } else {
      setStatus(`没有超过容差 ${(tol * 100).toFixed(1)}% 的弯曲：把容差调大再试`);
    }
  }
  function fillTracePoints(stepSec) {
    const m = state.selected;
    if (!isTrace(m)) { setStatus('请先选中一条滑动音符'); return; }
    const pts = ensureTf(m);
    if (pts.length < 2) { setStatus('轨迹点不足，至少 2 个点'); return; }
    // A sampled dance path is already a dense polyline: bake it as it is.
    // Running Catmull-Rom between the two end knots would just straighten it.
    if (hpPts(m)) {
      const seg = traceSegments(m) || [];
      if (seg.length < 2) { setStatus('这条曲线没有可补齐的采样点'); return; }
      const step = Number(stepSec) > 0 ? Number(stepSec) : 0;
      const out = [];
      for (let i = 0; i < seg.length; i++) {
        const q = seg[i];
        if (step > 0 && i > 0 && i < seg.length - 1 &&
            (q.t - out[out.length - 1].s) < step - 1e-6) continue;
        out.push({ s: q.t, x: clampStageX(q.x), y: Math.max(-0.5, Math.min(0.5, q.y)) });
      }
      if (out.length > 2) { out[0].ctrl = true; out[out.length - 1].ctrl = true; }
      snapshot();
      m.tf = out;
      m.hp = null;          // baked: the knots now ARE the shape
      m.cv = [];
      m.d = Math.max(m.d || 0, out[out.length - 1].s - m.t);
      state.traceSel = 0;
      state.curveA = -1; state.curveB = -1; state.curvePreview = null;
      renderTraceEditor(); updateDetail(m); syncPropFields(m);
      setStatus(`已把这条曲线补齐成 ${out.length} 个中继点（曲线本身不变），现在可以逐点调速度`);
      return;
    }
    // Use every existing sample as a path knot so the original curve is kept,
    // not replaced by a straight line between sparse control points.
    const knots = pts.map(q => ({ s: q.s, x: q.x, y: q.y, ctrl: isCtrlPoint(q) }))
      .sort((a, b) => a.s - b.s);
    const dedup = [];
    for (const k of knots) {
      const last = dedup[dedup.length - 1];
      if (last && Math.abs(k.s - last.s) < 1e-6) { if (k.ctrl) last.ctrl = true; continue; }
      dedup.push(k);
    }
    if (dedup.length < 2) { setStatus('轨迹点时间重复，无法补齐'); return; }
    const step = Number(stepSec) > 0 ? Number(stepSec) : FRAME_STEP;
    const out = [];
    for (let i = 0; i + 1 < dedup.length; i++) {
      const p1 = dedup[i], p2 = dedup[i + 1];
      const p0 = dedup[Math.max(0, i - 1)], p3 = dedup[Math.min(dedup.length - 1, i + 2)];
      out.push({ s: p1.s, x: p1.x, y: p1.y, ...(p1.ctrl ? { ctrl: true } : {}) });
      const span = p2.s - p1.s;
      const n = Math.max(0, Math.round(span / step) - 1);
      // A recorded bend wins over Catmull-Rom: samples must follow the Bezier
      // the user previewed, otherwise 补齐 would silently straighten it out.
      const cv = curveAt(m, p1.s, p2.s);
      const C = cv ? curveCtl(p1, p2, cv.amt) : null;
      for (let k = 1; k <= n; k++) {
        const u = k / (n + 1);
        const q = C ? bezier(p1, C, p2, u) : {
          x: catmull(p0.x, p1.x, p2.x, p3.x, u),
          y: catmull(p0.y, p1.y, p2.y, p3.y, u),
        };
        out.push({
          s: p1.s + span * u,
          x: clampStageX(q.x),
          y: Math.max(-0.5, Math.min(0.5, q.y)),
        });
      }
    }
    const tail = dedup[dedup.length - 1];
    out.push({ s: tail.s, x: tail.x, y: tail.y, ...(tail.ctrl ? { ctrl: true } : {}) });
    snapshot();
    m.tf = out;
    m.cv = []; // baked into the samples above
    m.d = Math.max(m.d || 0, out[out.length - 1].s - m.t);
    state.traceSel = 0;
    state.curvePreview = null;
    renderTraceEditor(); updateDetail(m);
    setStatus(`已沿整条路径补齐为 ${out.length} 个轨迹点（步长 ${step.toFixed(4)}s）`);
  }
  // 删除所有中继点：只保留头部与尾部两个点，并清掉挂在旧点上的曲线段。
  function clearAllRelayPoints() {
    const m = state.selected;
    if (!isTrace(m)) { setStatus('请先选中一条滑动音符'); return; }
    const pts = ensureTf(m);
    if (pts.length <= 2 && !hpPts(m)) { setStatus('没有可清除的中继点（已只剩首尾）'); return; }
    const head = pts[0], tail = pts[pts.length - 1];
    snapshot();
    m.tf = [
      { s: head.s, x: head.x, y: head.y, ...(isCtrlPoint(head) ? { ctrl: true } : {}) },
      { s: tail.s, x: tail.x, y: tail.y, ...(isCtrlPoint(tail) ? { ctrl: true } : {}) },
    ];
    clearHandPath(m);   // 采样曲线也一并清掉
    m.cv = []; // 旧曲线挂在已删除的点上，一并清掉
    state.traceSel = 0;
    state.curveA = -1; state.curveB = -1; state.curvePreview = null;
    renderTraceEditor(); updateDetail(m); drawStage();
    setStatus(`已清除中继点，仅保留首尾 2 点`);
  }
  function tracePointHandles(m, w, h) {
    return ensureTf(m).map((q, i) => ({ i, x: stageX(q.x, w), y: stageY(q.y, h), ctrl: isCtrlPoint(q) }));
  }
  function drawDragAlignGuide(ctx, w, h) {
    const a = state.dragAlign;
    const m = state.selected;
    if (!a || !m || !m.tf || state.traceSel < 0 || state.traceSel >= m.tf.length) return;
    const q = m.tf[state.traceSel];
    if (!q) return;
    const x1 = stageX(a.prev.x, w), y1 = stageY(a.prev.y, h);
    const x2 = stageX(q.x, w), y2 = stageY(q.y, h);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(255,209,92,.9)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.setLineDash([]);
    const ax = a.axis === 'y' ? x1 : x2;
    const ay = a.axis === 'y' ? y1 : y2;
    ctx.strokeStyle = '#ffd15c'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ax - 5, ay); ctx.lineTo(ax + 5, ay);
    ctx.moveTo(ax, ay - 5); ctx.lineTo(ax, ay + 5); ctx.stroke();
    ctx.restore();
  }
  function drawTraceHandles(ctx, w, h) {
    const m = state.selected;
    if (!isTrace(m)) return;
    // ensureTf() also seeds head+tail for a Trace that arrived with no path
    // data, so its handles exist (and are grabbable) from the first selection.
    if (!ensureTf(m).length) return;
    ctx.save();
    for (const p of tracePointHandles(m, w, h)) {
      const on = p.i === state.traceSel;
      const end = p.i === state.curveA ? 'A' : (p.i === state.curveB ? 'B' : '');
      ctx.beginPath(); ctx.arc(p.x, p.y, on ? 5.5 : (p.ctrl ? 5 : 3.4), 0, Math.PI * 2);
      ctx.fillStyle = end ? '#7bffb0' : (on ? '#ffd15c' : (p.ctrl ? '#ffd15c' : 'rgba(89,214,255,.85)'));
      ctx.strokeStyle = '#0b1220'; ctx.lineWidth = 1.2; ctx.fill(); ctx.stroke();
      if (end) {
        ctx.fillStyle = '#0b1220'; ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(end, p.x, p.y - 8);
      }
      if (on) {
        ctx.fillStyle = '#0b1220'; ctx.font = 'bold 8px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(p.i + 1), p.x, p.y);
      }
    }
    ctx.restore();
  }
  function renderTraceEditor() {
    const box = $('traceEditor'), m = state.selected;
    if ($('traceSticky')) $('traceSticky').hidden = !m;
    const addRelay = $('traceAddRelayBtn'), fill = $('traceFillBtn');
    if (addRelay) addRelay.hidden = !isTrace(m);
    if (fill) fill.hidden = !isTrace(m);
    if ($('curveLockBtn')) $('curveLockBtn').hidden = !isTrace(m);
    if ($('traceStraightBtn')) $('traceStraightBtn').hidden = !isTrace(m);
    if ($('traceSmoothBtn')) $('traceSmoothBtn').hidden = !isTrace(m);
    if ($('traceSmoothLabel')) $('traceSmoothLabel').hidden = !isTrace(m);
    // End-time button: Hold stores its length; Trace uses it to sample the
    // model's hand motion over [start, playhead] into the path.
    const holdEnd = $('holdEndBtn');
    if (holdEnd) {
      holdEnd.hidden = !m || !(m.y === 3 || isTrace(m));
      holdEnd.textContent = isTrace(m) ? '设为结束时间' : '设为结束时间';
      holdEnd.title = isTrace(m)
        ? (state.modelPlace
          ? '把当前播放头时刻设为这条轨迹的结束时间，并按模型这只手的运动轨迹画出整条曲线（只留下首尾两个中继点，要逐点调速度再点「沿路径补齐」）'
          : '把当前播放头时刻设为结束时间：没有开「模型手部放置」时，路径按时长等比拉伸')
        : '把当前播放头时刻设为 Hold 的结束时间';
    }
    if ($('traceAddRow')) $('traceAddRow').hidden = !isTrace(m);
    if (!isTrace(m)) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const pts = ensureTf(m);
    if (state.traceSel >= pts.length) state.traceSel = pts.length - 1;
    const hp = hpPts(m);
    $('traceCount').textContent = hp ? `${pts.length} 点（曲线 ${hp.length} 采样）` : `${pts.length} 点`;
    if ($('traceHpNote')) {
      $('traceHpNote').hidden = !hp;
      if (hp) $('traceHpNote').textContent =
        '当前是手部轨迹画出的曲线：只有首尾中继点，拖动中继点可直接改形状/位置；'
        + '要逐点调速度就点「沿路径补齐」把曲线转成中继点';
    }
    const list = $('traceList');
    list.innerHTML = '';
    pts.forEach((q, i) => {
      const row = document.createElement('div');
      row.className = `trace-row${i === state.traceSel ? ' active' : ''}`;
      row.dataset.i = String(i);
      const isA = i === state.curveA, isB = i === state.curveB;
      row.innerHTML = `<span class="${q.ctrl ? 'ctrl' : ''}" title="${q.ctrl ? '控制点（补齐时保留）' : '采样点'}">${q.ctrl ? '★' : i + 1}</span>` +
        `<input type="number" step="0.01" data-k="s" value="${q.s.toFixed(2)}" title="时间(秒)">` +
        `<input type="number" step="0.01" data-k="x" value="${q.x.toFixed(3)}" title="X">` +
        `<input type="number" step="0.01" data-k="y" value="${q.y.toFixed(3)}" title="Y">` +
        `<button type="button" class="curve-end${isA ? ' on' : ''}" data-end="a" title="设为曲线起点 A">A</button>` +
        `<button type="button" class="curve-end${isB ? ' on' : ''}" data-end="b" title="设为曲线终点 B">B</button>` +
        `<button type="button" title="删除此点">×</button>`;
      row.addEventListener('click', e => {
        const t = e.target;
        if (t.tagName === 'BUTTON') {
          if (t.dataset.end) { setCurveEnd(i, t.dataset.end); return; }
          deleteTracePoint(i); return;
        }
        if (e.ctrlKey || e.metaKey) { pickCurveEnd(i); return; }
        state.traceSel = i; renderTraceEditor();
      });
      row.querySelectorAll('input').forEach(inp => {
        inp.addEventListener('change', e => {
          const k = e.target.dataset.k;
          const v = Number(e.target.value);
          if (!Number.isFinite(v)) return;
          snapshot();
          const q2 = ensureTf(m)[i];
          if (!q2) return;
          const oldS = q2.s;
          q2[k] = k === 's' ? Math.max(0, snapTime(v)) : (k === 'x' ? clampStageX(v) : Math.max(-0.5, Math.min(0.5, v)));
          if (k === 'x' || k === 'y') {
            // Same rule as dragging: 贴线开关打开 → 数值改动也落在曲线上；
            // 关闭 → 这段弯曲转成折线，点才真的动得了。
            const cv = state.curveLock ? bendAt(m, q2) : null;
            if (cv) {
              const p = projectOnBend(m, cv, q2.x, q2.y, stage.getBoundingClientRect());
              if (p) { q2.x = p.x; q2.y = p.y; }
            } else dropBendAt(m, q2);
          }
          if (k === 's') { retimeCurves(m, oldS, q2.s); m.tf.sort((a, b) => a.s - b.s); }
          state.traceSel = i; renderTraceEditor(); updateDetail(m);
          setStatus(`轨迹点 ${i + 1} 已更新`);
        });
      });
      list.appendChild(row);
    });
    // Keep the selected point visible when it was picked on the stage/timeline.
    const active = list.querySelector('.trace-row.active');
    if (active) {
      const top = active.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + active.offsetHeight > list.scrollTop + list.clientHeight)
        list.scrollTop = Math.max(0, top - list.clientHeight / 2 + active.offsetHeight / 2);
    }
    const bar = $('curveBar');
    // Show as soon as one end is picked so the slider is discoverable; the
    // button itself explains what is still missing.
    const validEnd = (i) => i >= 0 && i < pts.length;
    if (bar) bar.hidden = !((validEnd(state.curveA) || validEnd(state.curveB)) &&
      state.curveA !== state.curveB);
    if ($('curveVal')) $('curveVal').textContent = String($('curveAmount') ? $('curveAmount').value : '0');
    syncCurveLockBtn();
  }
  // Pick the two ends of a curve segment (A = start, B = end). Clicking the
  // same endpoint again clears it. Reordering by time is handled at generation.
  function setCurveEnd(i, which) {
    const field = which === 'a' ? 'curveA' : 'curveB';
    state[field] = state[field] === i ? -1 : i;
    state.traceSel = i;
    state.curvePreview = null;
    armCurvePreview();
    renderTraceEditor();
    setStatus(`曲线${which === 'a' ? '起点A' : '终点B'} = 点 ${i + 1}${state[field] < 0 ? '（已取消）' : ''}`);
  }
  // Show the current slider bend as soon as both ends exist, so the effect of
  // the slider is visible without having to click first.
  function armCurvePreview() {
    if (state.curveA >= 0 && state.curveB >= 0 && state.curveA !== state.curveB)
      state.curvePreview = clampCurveAmt((Number($('curveAmount') && $('curveAmount').value) || 0) / 100);
    else state.curvePreview = null;
  }
  // Ctrl/Cmd+click on a stage/timeline point: first click marks A, the next
  // marks B, clicking a marked point again clears it. This is the fast path —
  // the tiny A/B buttons in the list stay as a precise alternative.
  function pickCurveEnd(i) {
    if (state.curveA === i) state.curveA = -1;
    else if (state.curveB === i) state.curveB = -1;
    else if (state.curveA < 0) state.curveA = i;
    else if (state.curveB < 0) state.curveB = i;
    else { state.curveA = i; state.curveB = -1; } // both taken: restart from this one
    state.traceSel = i;
    state.curvePreview = null;
    armCurvePreview();
    renderTraceEditor();
    const a = state.curveA, b = state.curveB;
    if (a >= 0 && b >= 0) {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      setStatus(`曲线两端已选定：点 ${lo + 1} → 点 ${hi + 1}。绿色虚线是实时预览，调「曲率」看变化，点「两点曲线化」才写入（Ctrl+点击可重新选）`);
    } else if (a >= 0) {
      setStatus(`曲线起点 A = 点 ${a + 1}，再 Ctrl+点击另一个轨迹点选终点 B`);
    } else if (b >= 0) {
      setStatus(`曲线终点 B = 点 ${b + 1}，再 Ctrl+点击另一个轨迹点选起点 A`);
    } else {
      setStatus('已取消曲线端点，Ctrl+点击轨迹点可重新选择');
    }
  }
  // Record a bend between the two selected knots. Every relay point between A
  // and B is KEPT and slid onto the bend (projected by its own time), so no
  // hand-placed point is ever thrown away; the segment itself is stored in
  // m.cv and the 60FPS samples are only generated later by「沿路径补齐」.
  // Re-applying replaces the segment's amount.
  function makeCurve() {
    const m = state.selected;
    if (!isTrace(m)) { setStatus('请先选中一条滑动音符'); return; }
    if (state.curveA < 0 || state.curveB < 0 || state.curveA === state.curveB) {
      setStatus('请先选择曲线起点 A 和终点 B'); return;
    }
    let ai = state.curveA, bi = state.curveB;
    const pts = ensureTf(m);
    if (ai >= pts.length || bi >= pts.length) { setStatus('曲线端点无效，请重新选择'); return; }
    let A = pts[ai], B = pts[bi];
    if (A.s > B.s) { const t = ai; ai = bi; bi = t; A = pts[ai]; B = pts[bi]; }
    const amount = clampCurveAmt((Number($('curveAmount').value) || 0) / 100);
    const span = B.s - A.s;
    if (span <= 1e-6) { setStatus('两个端点时间相同，无法生成曲线'); return; }
    snapshot();
    // Keep the point list intact; move the interior relays onto the bend so the
    // visible polyline matches the curve instead of zig-zagging across it.
    const C = curveCtl(A, B, amount);
    let moved = 0;
    for (const q of pts) {
      if (q.s <= A.s + 1e-6 || q.s >= B.s - 1e-6) continue;
      const k = bezier(A, C, B, (q.s - A.s) / span);
      q.x = k.x; q.y = k.y; moved++;
    }
    m.tf.sort((a, b) => a.s - b.s);
    // Drop only bends that overlap this span; bends outside it stay untouched.
    const others = (Array.isArray(m.cv) ? m.cv : [])
      .filter(c => c.b <= A.s + 1e-6 || c.a >= B.s - 1e-6);
    m.cv = others.concat([{ a: A.s, b: B.s, amt: amount }]);
    clearHandPath(m);   // 手动曲线优先，采样曲线让位
    state.curveA = m.tf.indexOf(A); state.curveB = m.tf.indexOf(B);
    state.traceSel = Math.max(0, state.curveA);
    state.curvePreview = null;
    m.d = Math.max(m.d || 0, m.tf[m.tf.length - 1].s - m.t);
    renderTraceEditor(); updateDetail(m);
    setStatus(`已记录 A→B 曲线段（曲率 ${(amount * 100).toFixed(0)}），${moved} 个中继点已贴合曲线；点「沿路径补齐」生成 60FPS 采样`);
  }
  // Live bend preview between A and B while the 曲率 slider moves. Drawn on the
  // stage in a bright dashed stroke; nothing is written to the note until the
  // user clicks「两点曲线化」.
  function curvePreviewData() {
    const m = state.selected;
    if (!isTrace(m) || state.curvePreview == null) return null;
    const pts = ensureTf(m);
    const a = pts[state.curveA], b = pts[state.curveB];
    if (!a || !b || a === b) return null;
    const lo = a.s <= b.s ? a : b, hi = a.s <= b.s ? b : a;
    if (hi.s - lo.s <= 1e-6) return null;
    const amt = state.curvePreview;
    return { A: { x: lo.x, y: lo.y }, B: { x: hi.x, y: hi.y },
             C: curveCtl({ x: lo.x, y: lo.y }, { x: hi.x, y: hi.y }, amt), amt };
  }
  function drawCurvePreview(ctx, w, h) {
    const d = curvePreviewData();
    if (!d) return;
    const P = (q) => [stageX(q.x, w), stageY(q.y, h)];
    ctx.save();
    ctx.setLineDash([Math.max(4, w * 0.02), Math.max(3, w * 0.014)]);
    ctx.lineWidth = Math.max(2, w * 0.011);
    ctx.strokeStyle = 'rgba(123,255,176,.95)';
    ctx.beginPath();
    const p0 = P(d.A), p2 = P(d.B), pc = P(d.C);
    ctx.moveTo(p0[0], p0[1]);
    ctx.quadraticCurveTo(pc[0], pc[1], p2[0], p2[1]);
    ctx.stroke();
    ctx.setLineDash([]);
    // Control handle + chord, so the bend direction is unambiguous.
    ctx.strokeStyle = 'rgba(123,255,176,.45)'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo((p0[0] + p2[0]) / 2, (p0[1] + p2[1]) / 2);
    ctx.lineTo(pc[0], pc[1]);
    ctx.stroke();
    ctx.fillStyle = '#7bffb0';
    ctx.beginPath(); ctx.arc(pc[0], pc[1], Math.max(3, w * 0.011), 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#0b1220'; ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${(d.amt * 100).toFixed(0)}`, pc[0], pc[1]);
    ctx.restore();
  }
  function addTracePoint() {
    const m = state.selected;
    if (!isTrace(m)) return;
    snapshot();
    const pts = ensureTf(m);
    if (!pts.length) { pts.push({ s: m.t, x: m.x, y: m.p, ctrl: true }); }
    else {
      // Insert between the selected point and its successor (time midpoint).
      const i = Math.max(0, Math.min(pts.length - 1, state.traceSel));
      const a = pts[i], b = pts[Math.min(pts.length - 1, i + 1)];
      const s = snapTime((a.s + b.s) / 2);
      pts.splice(i + 1, 0, { s, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, ctrl: true });
      state.traceSel = i + 1;
    }
    renderTraceEditor(); updateDetail(m);
    setStatus(`已添加轨迹点（共 ${pts.length} 个）`);
  }
  function deleteTracePoint(i) {
    const m = state.selected;
    if (!isTrace(m)) return;
    const pts = ensureTf(m);
    if (pts.length <= 2) { setStatus('轨迹至少保留 2 个点'); return; }
    snapshot();
    pts.splice(i, 1);
    pruneCurves(m);
    state.traceSel = Math.max(0, Math.min(pts.length - 1, i - 1));
    renderTraceEditor(); updateDetail(m);
    setStatus(`已删除轨迹点（共 ${pts.length} 个）`);
  }
  function drawTrace(ctx, m, w, h, alpha, now, head, trigger) {
    const seg = traceSegments(m);
    const pts = seg.map(q => [stageX(q.x, w), stageY(q.y, h)]);
    if (pts.length < 2) return;
    ctx.save();
    if (trigger) {
      // Trigger-check mode: one crisp solid path at full opacity, no dashed
      // "unplayed" hint and no glow — the whole path must be verifiable.
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colorOf(m);
      ctx.lineWidth = Math.max(2.5, w * 0.013);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
      ctx.fillStyle = colorOf(m);
      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], Math.max(3, w * 0.012), 0, Math.PI * 2); ctx.fill();
    } else {
      // Unplayed path: faint dashed line with the note colour.
      ctx.globalAlpha = alpha * 0.55;
      ctx.strokeStyle = colorOf(m);
      ctx.lineWidth = Math.max(1.5, w * 0.008);
      ctx.setLineDash([Math.max(3, w * 0.018), Math.max(2, w * 0.012)]);
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = colorOf(m);
      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], Math.max(2, w * 0.009), 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    // Played portion: solid line filled with the note colour, up to the moving head.
    // Suppressed in trigger mode — that glow is an animation effect, not placement.
    if (!trigger && head && now > m.t) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha * 1.4);
      ctx.strokeStyle = colorOf(m);
      ctx.lineWidth = Math.max(4, w * 0.055);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.shadowColor = colorOf(m); ctx.shadowBlur = w * 0.022;
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i <= head.i; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.lineTo(stageX(head.x, w), stageY(head.y, h));
      ctx.stroke();
      ctx.restore();
    }
    const idx = Math.max(1, Math.floor(pts.length * 0.66));
    const a = pts[idx - 1], b = pts[idx];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const arrow = sprite(m, 'arrow');
    const aw = w * 0.075, ah = w * 0.095;
    const arrowAlpha = trigger ? 1 : alpha;
    if (arrow) {
      ctx.save(); ctx.globalAlpha = arrowAlpha; ctx.translate(b[0], b[1]);
      ctx.rotate(ang + Math.PI / 2);
      ctx.drawImage(arrow, -aw / 2, -ah / 2, aw, ah); ctx.restore();
    } else {
      ctx.save(); ctx.globalAlpha = arrowAlpha; ctx.translate(b[0], b[1]);
      ctx.rotate(ang); ctx.fillStyle = colorOf(m);
      ctx.beginPath(); ctx.moveTo(aw, 0); ctx.lineTo(-aw / 2, ah / 2); ctx.lineTo(-aw / 2, -ah / 2);
      ctx.closePath(); ctx.fill(); ctx.restore();
    }
  }
  // Slash direction is m.a in degrees, drawn as (m.a - 90) means the sprite's
  // "up" points along m.a.  A draggable ring on the stage edits it directly.
  const SLASH_TYPES = [4, 7, 9];
  function slashRing(m, rect) {
    const cx = stageX(m.x, STAGE_NW), cy = stageY(m.p, rect.height);
    const r = Math.max(noteSize(m, STAGE_NW) * 1.15, 20);
    return { cx, cy, r };
  }
  // Vector stand-in for a slash whose artwork is unavailable, so the note is
  // never invisible on the stage (missing PNG, slow load, unknown palette).
  function drawSlashPlaceholder(ctx, m, cx, cy, size, angle, alpha) {
    const h = Math.max(8, size), w = h * 1.6;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-w / 2, -h / 2);
    ctx.lineTo(w / 2, 0);
    ctx.lineTo(-w / 2, h / 2);
    ctx.lineTo(-w / 4, 0);
    ctx.closePath();
    ctx.fillStyle = colorOf(m) || '#ff7b9c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(12,18,32,.85)';
    ctx.lineWidth = Math.max(1, h * 0.06);
    ctx.stroke();
    ctx.restore();
  }
  function drawSlashHandle(ctx, m, w, h) {
    const { cx, cy, r } = slashRing(m, { width: w, height: h });
    const a = (Number.isFinite(m.a) ? m.a : 0) * Math.PI / 180;
    const hx = cx + Math.sin(a) * r, hy = cy - Math.cos(a) * r;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 1.2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(255,255,255,.25)';
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(hx, hy); ctx.stroke();
    ctx.fillStyle = '#ffd15c'; ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#0b1220'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = '10px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(Number.isFinite(m.a) ? m.a : 0)}°`, cx, cy - r - 6);
    ctx.restore();
  }
  function slashRingHit(m, px, py, rect) {
    if (!m || !SLASH_TYPES.includes(m.y)) return null;
    const { cx, cy, r } = slashRing(m, rect);
    const d = Math.hypot(px - cx, py - cy);
    return Math.abs(d - r) <= Math.max(11, STAGE_NW * 0.04) ? { cx, cy, r } : null;
  }
  function drawMarker(ctx, m, w, h, now) {
    const trigger = state.triggerMode;
    const dt = m.t - now;
    const lead = leadSeconds();
    const hasLen = (m.d || 0) > 0.01 && ![0, 4, 7, 9].includes(m.y);
    const end = m.t + (hasLen ? m.d : 0);
    if (trigger) {
      // Trigger-check mode: show ONLY notes firing at this exact instant.
      // Notes still approaching (now < m.t) — i.e. visible only because of the
      // fall-in animation — are excluded.  A short grace window keeps d=0
      // notes (Hit/Slash) visible long enough to actually inspect them.
      const grace = 0.12;
      const showUntil = m.t + Math.max(hasLen ? m.d : 0, grace);
      if (now < m.t || now > showUntil) return;
    } else if (now > end + 0.35 || dt > lead) return;
    let alpha, scale;
    if (trigger) {
      alpha = 1; scale = 1; // no fade-in, no scale-in, no glow
    } else if (dt >= 0) {
      alpha = Math.max(0.25, 1 - dt / (lead * 1.35));
      scale = Math.max(0.68, 1 - dt / (lead * 2.6));
    } else {
      // The note has already started.  Measure the fade from its END and clamp
      // at 0: for a long hold/trace `now - end` stays NEGATIVE for seconds
      // while the playhead travels through the body, which drove `scale` (and
      // every canvas radius built from it) negative - ctx.arc then threw
      // "The radius provided is negative" and aborted the whole frame.
      const after = Math.max(0, now - end);
      alpha = Math.max(0, 1 - after / 0.35);
      scale = 1 + after * 0.5;
    }
    const isTrace = m.y === 2 || m.y === 8;
    const head = isTrace ? traceHead(m, now) : null;
    const hx = head ? head.x : m.x, hy = head ? head.y : m.p;
    const cx = stageX(hx, w), cy = stageY(hy, h);
    // Belt and braces: no canvas radius may ever be negative (see the sustain
    // clamp above; a zero-sized stage can also produce 0 here).
    const size = Math.max(0.5, noteSize(m, w) * scale);

    if (m === state.selected && !trigger) {
      ctx.save(); ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, w * 0.006);
      ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.arc(cx, cy, size * 0.72, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]); ctx.restore();
    }
    if (isTrace) drawTrace(ctx, m, w, h, alpha, now, head, trigger);
    if (m.y === 3 && hasLen) {
      const topImg = sprite(m, 'top'), body = sprite(m, 'body');
      const prog = Math.max(0, Math.min(1, (now - m.t) / m.d));
      ctx.save(); ctx.globalAlpha = alpha * 0.55; ctx.strokeStyle = colorOf(m);
      ctx.lineWidth = size * 0.36; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy - size * 0.32); ctx.stroke();
      ctx.globalAlpha = alpha; ctx.strokeStyle = '#fff'; ctx.lineWidth = size * 0.1;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy - size * 0.32 * prog); ctx.stroke();
      ctx.restore();
      drawSprite(ctx, body, cx, cy, size, 0, alpha);
      // The X overlay is concentric with the hold body in the game artwork.
      if (topImg) drawSprite(ctx, topImg, cx, cy, size * 0.75, 0, alpha);
      return;
    }
    if (m.y === 10) {
      const ring = sprite(m, 'ring');
      if (ring) drawSprite(ctx, ring, cx, cy, size * 2.2, 0, alpha * 0.5);
    }
    if (m.y === 6) {
      ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = colorOf(m); ctx.lineWidth = w * 0.012;
      ctx.beginPath(); ctx.arc(cx, cy, size * 0.46, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = alpha * 0.5;
      ctx.beginPath(); ctx.arc(cx, cy, size * 0.3, -Math.PI / 2, -Math.PI / 2 + Math.PI * 1.4); ctx.stroke();
      ctx.fillStyle = colorOf(m); ctx.font = `${Math.round(size * 0.36)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.pi != null ? String(m.pi) : 'P', cx, cy); ctx.restore();
      return;
    }
    if (m.y === 5) {
      ctx.save(); ctx.globalAlpha = alpha; ctx.translate(cx, cy);
      ctx.strokeStyle = colorOf(m); ctx.lineWidth = Math.max(1, w * 0.006);
      for (let i = 0; i < 12; i++) {
        const a = i * Math.PI / 6;
        ctx.beginPath(); ctx.moveTo(Math.cos(a) * size * 0.15, Math.sin(a) * size * 0.15);
        ctx.lineTo(Math.cos(a) * size * 0.48, Math.sin(a) * size * 0.48); ctx.stroke();
      }
      ctx.restore(); return;
    }
    let angle = 0;
    if (SLASH_TYPES.includes(m.y) && Number.isFinite(m.a) && Math.abs(m.a) < 1000)
      angle = (m.a - 90) * Math.PI / 180;
    const img = sprite(m);
    if (img) drawSprite(ctx, img, cx, cy, size, angle, alpha);
    // A slash whose artwork is missing (404, still loading, or an unknown
    // colour/type pairing) used to draw NOTHING at all, which reads as "the
    // note vanished from the stage". Fall back to a vector chevron so it is
    // always visible and selectable at the right spot.
    else if (SLASH_TYPES.includes(m.y)) drawSlashPlaceholder(ctx, m, cx, cy, size, angle, alpha);
    if (SLASH_TYPES.includes(m.y) && m === state.selected && !trigger) drawSlashHandle(ctx, m, w, h);
  }
  function drawStage() {
    const { w, h } = fitCanvas(stage, sctx);
    const nw = setStage({ width: w, height: h });
    const cx = STAGE_OX + nw / 2;          // playfield centre (screen centre when 9:16)
    sctx.clearRect(0, 0, w, h);
    sctx.save();
    sctx.strokeStyle = 'rgba(120,150,200,.10)'; sctx.lineWidth = 1;
    for (let i = -4; i <= 4; i++) {
      const x = cx + i * 0.11 * nw;
      sctx.beginPath(); sctx.moveTo(x, 0); sctx.lineTo(x, h); sctx.stroke();
    }
    for (let i = -4; i <= 4; i++) {
      const y = stageY(i * 0.11, h);
      sctx.beginPath(); sctx.moveTo(0, y); sctx.lineTo(w, y); sctx.stroke();
    }
    sctx.strokeStyle = 'rgba(120,150,200,.20)';
    sctx.beginPath(); sctx.moveTo(cx, 0); sctx.lineTo(cx, h); sctx.stroke();
    sctx.beginPath(); sctx.moveTo(0, h / 2); sctx.lineTo(w, h / 2); sctx.stroke();
    sctx.fillStyle = 'rgba(160,190,230,.28)';
    sctx.beginPath(); sctx.arc(cx, h / 2, Math.max(2, nw * 0.008), 0, Math.PI * 2); sctx.fill();
    sctx.restore();
    // Wide view: outline the original 9:16 playfield so it is obvious which
    // notes are in the extension area (those are the 16:9-only ones).
    if (w - nw > 2) {
      sctx.save();
      sctx.strokeStyle = 'rgba(120,150,200,.45)'; sctx.lineWidth = 1;
      sctx.setLineDash([6, 5]);
      sctx.beginPath(); sctx.moveTo(STAGE_OX, 0); sctx.lineTo(STAGE_OX, h); sctx.stroke();
      sctx.beginPath(); sctx.moveTo(STAGE_OX + nw, 0); sctx.lineTo(STAGE_OX + nw, h); sctx.stroke();
      sctx.restore();
    }
    // Trigger-check mode filters inside drawMarker (only notes firing NOW).
    // Normal mode keeps the approach animation for every upcoming note.
    for (const m of markers()) drawMarker(sctx, m, nw, h, state.time);
    // Editing handles are hidden in trigger mode — it is a verification view.
    if (!state.triggerMode) {
      drawDragAlignGuide(sctx, nw, h);
      drawTraceHandles(sctx, nw, h);
      drawCurvePreview(sctx, nw, h);
      drawHandTarget(sctx, nw, h);
    }
    if (state.lastBarBpm !== bpmAt(state.time)) { state.lastBarBpm = bpmAt(state.time); refreshBarInfo(); }
    if (state.triggerMode) {
      const now = state.time;
      const active = markers().filter(m => {
        const hasLen = (m.d || 0) > 0.01 && ![0, 4, 7, 9].includes(m.y);
        return now >= m.t && now <= m.t + Math.max(hasLen ? m.d : 0, 0.12);
      });
      const names = active.slice(0, 4).map(m => TYPES[m.y] || `?${m.y}`).join(' / ');
      $('stageMeta').textContent = `触发核对 ${now.toFixed(2)}s · 当前 ${active.length} 个${active.length ? '：' + names : '（无）'}`;
    } else {
      $('stageMeta').textContent = `t=${state.time.toFixed(2)}s · ${bpmAt(state.time).toFixed(0)}BPM 流速 ${leadSeconds().toFixed(2)}s · ${state.tool === 'add' ? '点击放置' : state.tool === 'erase' ? '点击擦除' : state.traceSel >= 0 && isTrace(state.selected) ? '拖动轨迹点' : '拖动音符'}`;
    }
    updateFaceHint();
  }

  // 手部模式的提示条要跟着播放头走：模型一转身，「面向镜头 / 背对镜头」就变了。
  // 只在文字真的变化时才写 DOM，避免每帧都触发一次排版。
  function updateFaceHint() {
    const hint = $('modelPlaceHint');
    if (!hint || !state.modelPlace) return;
    const txt = '点类型即落音符 · 两只手都标着（淡的那只是另一只）' + faceHint();
    if (hint.textContent !== txt) hint.textContent = txt;
  }

  // ---------- timeline ----------
  const TL = { top: 24, laneH: 16, left: 6, right: 6 };
  function laneH(h) { return Math.min(TL.laneH, (h - TL.top - 6) / 11); }
  function tlSpan() { return duration() / (state.tlZoom || 1); }
  function tlViewStart() {
    return Math.max(0, Math.min(duration() - tlSpan(), state.tlView || 0));
  }
  function tlPlotW(w) { return Math.max(1, w - TL.left - TL.right); }
  function clampTlView(v) { return Math.max(0, Math.min(duration() - tlSpan(), v)); }
  function tlTimeToX(t, w) { return TL.left + ((t - tlViewStart()) / tlSpan()) * tlPlotW(w); }
  function tlXToTime(x, w) { return tlViewStart() + ((x - TL.left) / tlPlotW(w)) * tlSpan(); }
  // Keep the playhead inside the visible window when zoomed in.
  function ensureView(t) {
    if (state.tlZoom <= 1) { state.tlView = 0; return; }
    const span = tlSpan(), v = tlViewStart();
    if (t < v + span * 0.08 || t > v + span * 0.92)
      state.tlView = Math.max(0, Math.min(duration() - span, t - span * 0.5));
  }
  // Grid lines follow the same bar fraction as snapping. When lines would be
  // denser than ~5px we fall back to a coarser bar fraction so they stay legible.
  function beatTimes(w) {
    const out = [];
    const view = tlViewStart(), end = view + tlSpan();
    const bpm = bpmAt(state.time) || 120;
    const minSec = (tlSpan() / Math.max(1, tlPlotW(w))) * 0.8;
    let step = snapStepBeats();
    while (step * 60 / bpm < minSec) step *= 2;
    const endBeat = secToBeat(end) + step;
    for (let beat = 0; beat <= endBeat; beat += step) {
      const t = beatToSec(beat);
      if (t < view - 1e-6 || t > end + 1e-6) continue;
      out.push({ t, strong: Math.abs(beat / 4 - Math.round(beat / 4)) < 0.01 });
    }
    return out;
  }
  // The waveform is overlaid across the whole timeline (behind notes/grid)
  // so it stays visible at any zoom, instead of a clipped 5px strip at the
  // bottom of the canvas.
  function drawWave(ctx, w, h, lh) {
    const arr = state.waveforms && state.waveforms[chart().song];
    if (!Array.isArray(arr) || !arr.length || !state.showWave) return;
    const top = TL.top, bottom = top + 11 * lh;
    const mid = (top + bottom) / 2;
    const half = Math.max(4, (bottom - top) / 2 - 2);
    const headHalf = Math.max(2, top / 2 - 2);
    const view = tlViewStart(), span = tlSpan(), dur = duration();
    const step = dur / arr.length;
    const barW = Math.max(0.6, (step / span) * tlPlotW(w));
    // The waveform is drawn at the chart time where that audio sample is heard.
    const shift = state.audioOffset || 0;
    ctx.save();
    for (let i = 0; i < arr.length; i++) {
      const t = i * step + shift;
      if (t + step < view || t > view + span) continue;
      const x = tlTimeToX(t, w);
      const amp = Math.max(0, Math.min(1, arr[i] || 0));
      const bh = Math.max(1, amp * half);
      ctx.fillStyle = 'rgba(92,166,255,.28)';
      ctx.fillRect(x, mid - bh, barW, bh * 2);
      // A second, brighter strip in the timeline header makes peaks readable
      // even when the note lanes are dense.
      const hh = Math.max(1, amp * headHalf);
      ctx.fillStyle = 'rgba(132,196,255,.5)';
      ctx.fillRect(x, (top - hh) / 2, barW, hh);
    }
    ctx.fillStyle = 'rgba(150,170,200,.75)'; ctx.font = '9px sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('WAVE', TL.left + 2, 9);
    ctx.restore();
  }
  function drawTimeline() {
    const { w, h } = fitCanvas(timeline, tctx);
    tctx.clearRect(0, 0, w, h);
    const lh = laneH(h);
    for (let i = 0; i < 11; i++) {
      const y = TL.top + i * lh;
      tctx.fillStyle = i % 2 ? 'rgba(255,255,255,.022)' : 'rgba(255,255,255,.045)';
      tctx.fillRect(TL.left, y, w - TL.left - TL.right, lh - 1);
      tctx.fillStyle = '#7f8aa3'; tctx.font = '10px sans-serif'; tctx.textAlign = 'left';
      tctx.fillText(String(i), 8, y + lh - 3);
    }
    // Overlay first so notes, grid and playhead stay readable on top of it.
    drawWave(tctx, w, h, lh);
    if (state.showGrid) {
      for (const b of beatTimes(w)) {
        const x = tlTimeToX(b.t, w);
        if (x < TL.left || x > w - TL.right) continue;
        tctx.strokeStyle = b.strong ? 'rgba(200,190,120,.42)' : 'rgba(140,170,220,.13)';
        tctx.lineWidth = b.strong ? 1.4 : 1;
        tctx.beginPath(); tctx.moveTo(x, TL.top); tctx.lineTo(x, TL.top + 11 * lh); tctx.stroke();
      }
      tctx.lineWidth = 1;
    }
    for (const m of markers()) {
      const x = tlTimeToX(m.t, w);
      const y = TL.top + Math.min(10, Math.max(0, m.k)) * lh + lh / 2;
      const r = m.y === 7 || m.y === 9 ? 5 : 3.6;
      tctx.save();
      tctx.fillStyle = m.h === 1 ? COLOR_SETS[state.colorSet][1] : COLOR_SETS[state.colorSet][0];
      tctx.globalAlpha = m === state.selected ? 1 : (m === state.hover ? .95 : .8);
      if (m.y === 3) {
        // Hold: draw the full sustained length as a thick bar with both ends
        // marked, so its duration is obvious on the timeline.
        const x2 = tlTimeToX(m.t + (m.d || 0), w);
        const barW = Math.max(3, x2 - x);
        tctx.fillRect(x, y - 3, barW, 6);
        tctx.strokeStyle = m === state.selected ? '#fff' : 'rgba(255,255,255,.55)';
        tctx.lineWidth = m === state.selected ? 1.6 : 1;
        tctx.strokeRect(x, y - 3, barW, 6);
        if (m === state.selected) {
          tctx.beginPath(); tctx.arc(x2, y, 3.5, 0, Math.PI * 2);
          tctx.fillStyle = '#fff'; tctx.fill();
        }
      } else {
        tctx.beginPath();
        if ([4, 7, 9].includes(m.y)) {
          tctx.moveTo(x, y - r); tctx.lineTo(x + r, y); tctx.lineTo(x, y + r); tctx.lineTo(x - r, y); tctx.closePath();
        } else tctx.arc(x, y, r, 0, Math.PI * 2);
        tctx.fill();
        if (m === state.selected) {
          tctx.strokeStyle = '#fff'; tctx.lineWidth = 1.5;
          tctx.beginPath(); tctx.arc(x, y, r + 3, 0, Math.PI * 2); tctx.stroke();
        }
      }
      tctx.restore();
    }
    // Trace/Trace_Fit sample points live on their track lane so the whole path
    // is visible while editing.  ★ control points are drawn larger/yellow.
    for (const m of markers()) {
      if (!isTrace(m)) continue;
      const pts = ensureTf(m).map(q => ({ x: tlTimeToX(q.s, w), ctrl: isCtrlPoint(q) }));
      const vis = pts.filter(p => p.x >= TL.left - 2 && p.x <= w - TL.right + 2);
      if (vis.length < 2) continue;
      const y = TL.top + Math.max(0, Math.min(10, m.k)) * lh + lh / 2;
      const on = m === state.selected;
      tctx.save();
      tctx.globalAlpha = on ? 0.9 : 0.4;
      tctx.strokeStyle = colorOf(m); tctx.lineWidth = on ? 2 : 1;
      tctx.beginPath(); tctx.moveTo(vis[0].x, y);
      for (let i = 1; i < vis.length; i++) tctx.lineTo(vis[i].x, y);
      tctx.stroke();
      for (let i = 0; i < vis.length; i++) {
        const p = vis[i];
        const r = on ? (p.ctrl ? 3.2 : 1.8) : 1.4;
        tctx.beginPath(); tctx.arc(p.x, y, r, 0, Math.PI * 2);
        tctx.fillStyle = on && p.ctrl ? '#ffd15c' : colorOf(m); tctx.fill();
      }
      tctx.restore();
    }
    for (const e of (chart().events || [])) {
      if (e.y !== 2 && e.y !== 5 && e.y !== 0) continue;
      const x = tlTimeToX(e.t, w);
      tctx.strokeStyle = e.y === 2 ? 'rgba(255,220,120,.5)' : 'rgba(160,200,255,.35)';
      tctx.setLineDash([3, 3]);
      tctx.beginPath(); tctx.moveTo(x, TL.top); tctx.lineTo(x, TL.top + 11 * lh); tctx.stroke();
      tctx.setLineDash([]);
    }
    // single playhead — the only vertical cursor, in the timeline only
    const px = tlTimeToX(state.time, w);
    tctx.strokeStyle = '#ff5c8a'; tctx.lineWidth = 2;
    tctx.beginPath(); tctx.moveTo(px, 0); tctx.lineTo(px, TL.top + 11 * lh + 4); tctx.stroke();
    tctx.fillStyle = '#ff5c8a';
    tctx.beginPath(); tctx.moveTo(px - 5, 0); tctx.lineTo(px + 5, 0); tctx.lineTo(px, 8); tctx.fill();
    if (state.tlZoom > 1) {
      tctx.fillStyle = '#8fa4c4'; tctx.font = '9px sans-serif'; tctx.textAlign = 'right';
      tctx.fillText(`${tlViewStart().toFixed(1)}–${(tlViewStart() + tlSpan()).toFixed(1)}s`, w - TL.right - 3, 11);
    }
  }

  function updateDetail(m) {
    const el = $('detail');
    if (!m) { el.innerHTML = '点击音符选中'; syncPropFields(null); return; }
    syncPropFields(m);
    const rows = [
      ['类型', TYPES[m.y] || m.y], ['时间', `${m.t.toFixed(3)} s`],
      ['长度', m.d ? `${m.d.toFixed(3)} s` : '瞬时'], ['轨道', m.k],
      ['手别', m.h === 1 ? '右' : '左'],
      ['位置', ((m.y === 2 || m.y === 8) && traceHead(m, state.time))
        ? `${traceHead(m, state.time).x.toFixed(3)}, ${traceHead(m, state.time).y.toFixed(3)}（轨迹）`
        : `${m.x.toFixed(3)}, ${m.p.toFixed(3)}`],
      ['方向', Number.isFinite(m.a) ? `${m.a.toFixed(1)}°` : '—'],
      ['判定半径', m.r || '—'],
      ['轨迹点', (() => {
        const q = isTrace(m) && state.traceSel >= 0 ? ensureTf(m)[state.traceSel] : null;
        if (q) return `#${state.traceSel + 1}${isCtrlPoint(q) ? '★' : ''} ${q.s.toFixed(3)}s (${q.x.toFixed(3)}, ${q.y.toFixed(3)}) / ${ensureTf(m).length}点`;
        return m.tf ? m.tf.length : (m.tp ? m.tp.length / 2 : 0);
      })()],
    ];
    el.innerHTML = rows.map(([k, v]) => `<div class="row"><span>${k}</span><span>${v}</span></div>`).join('');
  }
  function pickTimeline(clientX, clientY) {
    const rect = timeline.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    const t = tlXToTime(x, rect.width);
    const track = Math.floor((y - TL.top) / laneH(rect.height));
    let best = null, bestDist = 12;
    for (const m of markers()) {
      if (track >= 0 && m.k !== track) continue;
      const d = Math.abs(tlTimeToX(m.t, rect.width) - x);
      if (d > bestDist) continue;
      // Two notes can sit on the SAME time (left-hand + right-hand slide), so
      // they are the same pixel in the timeline. A plain "strictly nearer" test
      // then keeps whichever happens to come first in the marker array, and
      // merely scrubbing the playhead would silently re-select the other note.
      // On such a tie, keep the note that is already selected.
      if (d < bestDist - 0.75) { best = m; bestDist = d; }
      else if (m === state.selected && d <= bestDist + 0.75) { best = m; bestDist = d; }
    }
    return { marker: best, time: t, track };
  }
  // Timeline trace points are on the note's own lane.  A click near one of
  // them selects that point on its slide (ctrl points win ties; the currently
  // selected slide wins over others).
  function pickTimelineTracePoint(clientX, clientY) {
    const rect = timeline.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    const track = Math.floor((y - TL.top) / laneH(rect.height));
    if (track < 0 || track > 10) return null;
    let best = null, bestScore = Infinity;
    for (const m of markers()) {
      if (!isTrace(m) || m.k !== track) continue;
      ensureTf(m).forEach((q, i) => {
        const d = Math.abs(tlTimeToX(q.s, rect.width) - x);
        if (d > 9) return;
        const score = d + (isCtrlPoint(q) ? 0 : 2) + (m === state.selected ? 0 : 4);
        if (score < bestScore) { bestScore = score; best = { m, i }; }
      });
    }
    return best;
  }
  function pickStage(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const nw = setStage(rect);
    const px = clientX - rect.left, py = clientY - rect.top;
    let best = null, bestD = Math.max(20, nw * 0.08);
    for (const m of markers()) {
      const dt = m.t - state.time;
      if (dt > leadSeconds() || dt < -0.6) continue;
      const head = (m.y === 2 || m.y === 8) ? traceHead(m, state.time) : null;
      const x = stageX(head ? head.x : m.x, nw);
      const y = stageY(head ? head.y : m.p, rect.height);
      const d = Math.hypot(x - px, y - py);
      if (d < bestD) { best = m; bestD = d; }
    }
    return { marker: best, px, py, rect };
  }
  // All notes whose hit circle contains the point, nearest first.  Used so a
  // repeated click on an overlapping spot cycles through the candidates.
  function pickStageAll(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const nw = setStage(rect);
    const px = clientX - rect.left, py = clientY - rect.top;
    const radius = Math.max(20, nw * 0.08);
    const hits = [];
    for (const m of markers()) {
      const dt = m.t - state.time;
      if (dt > leadSeconds() || dt < -0.6) continue;
      const head = isTrace(m) ? traceHead(m, state.time) : null;
      const x = stageX(head ? head.x : m.x, nw);
      const y = stageY(head ? head.y : m.p, rect.height);
      const d = Math.hypot(x - px, y - py);
      if (d <= radius) hits.push({ m, d });
    }
    hits.sort((a, b) => a.d - b.d);
    return { list: hits.map(h => h.m), px, py, rect, radius };
  }
  // Handle click target on a slide path.  ★ control points get a small
  // priority so a dense 60FPS sampling never steals their selection.
  // `rect` is the stage's client rect.  Handles are DRAWN against the 9:16
  // playfield width (stageX uses STAGE_NW), so the hit test must use the same
  // width - passing rect.width directly made every point unclickable in wide
  // mode, where the canvas is far wider than the playfield.
  function pickTraceHandle(m, px, py, rect) {
    if (!isTrace(m)) return -1;
    const w = setStage(rect), h = rect.height;
    let best = -1, bestScore = Infinity;
    for (const p of tracePointHandles(m, w, h)) {
      const d = Math.hypot(p.x - px, p.y - py);
      // Sample points of a filled Trace_Fit are dense and tiny, so the grab
      // radius stays generous; control points get a small bonus so the star
      // wins over a sample sitting on top of it.
      if (d > Math.max(11, w * 0.035)) continue;
      const score = d - (p.ctrl ? 3 : 0);
      if (score < bestScore) { bestScore = score; best = p.i; }
    }
    return best;
  }
  // Relay/control point under the pointer across *every* visible slide, not
  // only the selected one. The add tool uses this so clicking a point selects
  // and drags it instead of dropping a brand new note on top of it.
  function pickTraceHandleAnywhere(px, py, rect) {
    const seen = [];
    if (isTrace(state.selected)) seen.push(state.selected);
    for (const mm of markers()) {
      if (!isTrace(mm) || mm === state.selected) continue;
      const end = mm.t + (mm.d || 0);
      if (state.time > end + 0.35 || mm.t - state.time > leadSeconds()) continue;
      seen.push(mm);
    }
    let best = null;
    for (const mm of seen) {
      const i = pickTraceHandle(mm, px, py, rect);
      if (i < 0) continue;
      const p = tracePointHandles(mm, setStage(rect), rect.height)[i];
      if (!p) continue;
      const d = Math.hypot(p.x - px, p.y - py);
      if (!best || d < best.d) best = { m: mm, i, d };
    }
    return best;
  }
  // Select a note from a stage click.  Clicking the same spot again cycles
  // through every note whose hit area overlaps that spot.
  function selectFromStageClick(all) {
    const key = `${Math.round(all.px / 6)}:${Math.round(all.py / 6)}:${state.time.toFixed(2)}`;
    let list = all.list;
    if (state.pickCycle.key === key && list.length) {
      const cur = state.pickCycle.list.indexOf(state.selected);
      state.pickCycle.idx = (cur + 1) % list.length;
      selectMarker(list[state.pickCycle.idx]);
    } else {
      state.pickCycle = { key, list: list.slice(), idx: 0 };
      if (list.length) selectMarker(list[0]);
    }
    return list[state.pickCycle.idx] || null;
  }

  // ---------- interaction ----------
  // The dragged note's own starting position, NOT the pointer position.
  // Shift axis-lock uses this so the note keeps its own row/column and is never
  // pulled toward the click point or a neighbouring note.
  function noteDragOrigin(m) {
    const head = (m.y === 2 || m.y === 8) ? traceHead(m, state.time) : null;
    return { x: head ? head.x : m.x, y: head ? head.y : m.p };
  }
  timeline.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  // Mouse wheel over the timeline pans the visible time window instead of
  // scrolling the page.  deltaX also pans (trackpads).
  timeline.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = timeline.getBoundingClientRect();
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    const secondsPerPixel = tlSpan() / tlPlotW(rect.width);
    const step = (e.deltaMode === 1 ? delta * 16 : e.deltaMode === 2 ? delta * rect.height : delta);
    state.tlView = clampTlView(state.tlView + step * secondsPerPixel * 0.8);
  }, { passive: false });
  timeline.addEventListener('mousedown', (e) => {
    if (e.button === 1) {
      // Middle button pans the visible time window; left button never pans.
      e.preventDefault();
      state.dragging = { pan: true, startX: e.clientX, startView: tlViewStart() };
      timeline.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0) return;
    const rect = timeline.getBoundingClientRect();
    // Clicking a trace point selects that point (and its slide) directly.
    const hit = pickTimelineTracePoint(e.clientX, e.clientY);
    if (hit && (e.ctrlKey || e.metaKey)) {
      if (hit.m !== state.selected) selectMarker(hit.m);
      pickCurveEnd(hit.i);
      return;
    }
    if (hit) {
      if (hit.m !== state.selected) selectMarker(hit.m);
      state.traceSel = hit.i;
      renderTraceEditor(); updateDetail(state.selected);
      const q = ensureTf(hit.m)[hit.i];
      state.time = Math.max(0, Math.min(duration(), q ? q.s : state.time));
      state.dragging = { seek: true };
      syncSeek(); seekMusic(); seekVideo();
      return;
    }
    const p = pickTimeline(e.clientX, e.clientY);
    // The timeline is for selection + seeking only.  Adding is done with the
    // stage "add" tool or the "+ at cursor" button, never by clicking here.
    // The time ruler (above the lanes) is for scrubbing only: clicking there
    // must never swap the selection, otherwise starting a playhead drag on top
    // of a note silently selects whatever note the ruler hit-test finds.
    if (p.track >= 0 && p.marker && p.marker !== state.selected) selectMarker(p.marker);
    state.time = Math.max(0, Math.min(duration(), state.snap ? snapTime(p.time) : p.time));
    state.dragging = { seek: true };
    syncSeek(); seekMusic(); seekVideo();
  });
  timeline.addEventListener('mousemove', (e) => {
    if (state.dragging && state.dragging.pan) {
      const rect = timeline.getBoundingClientRect();
      const dx = e.clientX - state.dragging.startX;
      state.tlView = clampTlView(state.dragging.startView - (dx / tlPlotW(rect.width)) * tlSpan());
      timeline.style.cursor = 'grabbing';
      return;
    }
    if (state.dragging && state.dragging.seek) {
      const rect = timeline.getBoundingClientRect();
      const t = tlXToTime(e.clientX - rect.left, rect.width);
      state.time = Math.max(0, Math.min(duration(), state.snap ? snapTime(t) : t));
      syncSeek(); seekMusic(); seekVideo(); return;
    }
    const p = pickTimeline(e.clientX, e.clientY);
    if (p.marker !== state.hover) { state.hover = p.marker; updateDetail(p.marker || state.selected); }
    timeline.style.cursor = pickTimelineTracePoint(e.clientX, e.clientY) ? 'pointer' : 'crosshair';
  });
  // 右键在“选择 / 添加”之间切换工具：整个页面生效，不弹出浏览器菜单。
  // 只有真正能输入文字的控件（文本框/数字框/文本域/正在编辑的文字）例外，
  // 保留原生右键以便复制粘贴。下拉框、复选框、滑块、文件框一律屏蔽。
  const isTypingTarget = (t) => !!t && !!t.closest &&
    !!t.closest('input[type="text"], input[type="number"], textarea, [contenteditable="true"]');
  document.addEventListener('contextmenu', (e) => { if (!isTypingTarget(e.target)) e.preventDefault(); });
  document.addEventListener('mousedown', (e) => {
    if (e.button === 2 && !isTypingTarget(e.target)) {
      e.preventDefault();
      setTool(state.tool === 'add' ? 'select' : 'add');
      setStatus(`工具：${state.tool === 'add' ? '添加（右键切回选择）' : '选择（右键切到添加）'}`);
      return;
    }
  });
  stage.addEventListener('mousedown', (e) => {
    if (e.button === 2) return; // 已在 document 层统一处理
    if (e.button === 1) {
      // 中键留给 VRM 预览模块拖动模型；这里只阻止自动滚动与误选音符。
      e.preventDefault();
      return;
    }
    const p = pickStage(e.clientX, e.clientY);
    // Ctrl/Cmd+click a visible path point to mark it as a curve end instead of
    // dragging it (dragging here would nudge the point by a pixel or two).
    // Points of a slide that is not selected yet are accepted too.
    if (e.ctrlKey || e.metaKey) {
      const r0 = stage.getBoundingClientRect();
      const px = e.clientX - r0.left, py = e.clientY - r0.top;
      const seen = [];
      if (isTrace(state.selected)) seen.push(state.selected);
      for (const mm of pickStageAll(e.clientX, e.clientY).list)
        if (isTrace(mm) && !seen.includes(mm)) seen.push(mm);
      for (const mm of seen) {
        const hi = pickTraceHandle(mm, px, py, r0);
        if (hi >= 0) {
          if (mm !== state.selected) selectMarker(mm);
          pickCurveEnd(hi);
          return;
        }
      }
    }
    // Relay / control points win over everything else: selecting another note,
    // and - the important one - the add tool dropping a fresh note on top of a
    // point.  A selected slide's points stay draggable even when the note sits
    // outside the playhead window, because they are drawn unconditionally.
    if (state.tool !== 'erase') {
      const r = stage.getBoundingClientRect();
      const hit = pickTraceHandleAnywhere(e.clientX - r.left, e.clientY - r.top, r);
      if (hit) {
        snapshot();
        if (hit.m !== state.selected) selectMarker(hit.m);
        state.traceSel = hit.i;
        renderTraceEditor(); updateDetail(hit.m);
        state.dragging = hit.m; state.dragMode = 'tracePoint';
        return;
      }
    }
    // Dragging a selected slash's ring edits only its direction (m.a).
    if (state.tool === 'select' && state.selected && SLASH_TYPES.includes(state.selected.y)) {
      const r = stage.getBoundingClientRect();
      if (slashRingHit(state.selected, e.clientX - r.left, e.clientY - r.top, r)) {
        snapshot(); state.dragging = state.selected; state.dragMode = 'slashDir'; return;
      }
    }
    // Selection wins over adding: clicking inside any note's hit area selects
    // it (and cycles through overlapping notes on repeated clicks), regardless
    // of the active tool.  Only an empty spot creates a note in add mode.
    const all = pickStageAll(e.clientX, e.clientY);
    if (all.list.length) {
      const picked = selectFromStageClick(all);
      if (state.tool !== 'erase' && picked) {
        snapshot();
        state.dragNoteStart = noteDragOrigin(picked);
        state.dragging = picked; state.dragMode = 'stage';
        if (isTrace(picked)) {
          const best = pickTraceHandle(picked, all.px, all.py, all.rect);
          if (best >= 0) { state.traceSel = best; state.dragMode = 'tracePoint'; renderTraceEditor(); }
        }
        return;
      }
    }
    if (state.tool === 'add') {
      // Map the click through the 9:16 playfield, so notes can be dropped into
      // the wide-mode extension area (x beyond +-0.5) as well as inside it.
      const x = clampStageX(stageNormX(p.px, p.rect));
      const y = stageNormY(p.py, p.rect);
      addMarker(state.time, x, y); return;
    }
    if (state.tool === 'erase' && p.marker) { deleteMarker(p.marker); return; }
    if (p.marker) {
      snapshot(); selectMarker(p.marker);
      state.dragNoteStart = noteDragOrigin(p.marker);
      state.dragging = p.marker; state.dragMode = 'stage';
      if (isTrace(p.marker)) {
        // Clicking directly on a visible control point edits just that point.
        const best = pickTraceHandle(p.marker, p.px, p.py, p.rect);
        if (best >= 0) { state.traceSel = best; state.dragMode = 'tracePoint'; renderTraceEditor(); }
      }
    }
  });
  stage.addEventListener('mousemove', (e) => {
    const rect0 = stage.getBoundingClientRect();
    state.stageMouse = {
      x: clampStageX(stageNormX(e.clientX - rect0.left, rect0)),
      y: Math.max(-0.5, Math.min(0.5, 0.5 - (e.clientY - rect0.top) / rect0.height)),
    };
    if (state.dragging && state.dragMode === 'slashDir') {
      const m = state.dragging;
      const { cx, cy } = slashRing(m, rect0);
      const deg = Math.atan2(e.clientY - rect0.top - cy, e.clientX - rect0.left - cx) * 180 / Math.PI;
      m.a = ((Math.round(deg + 90) % 360) + 360) % 360;
      selectMarker(m);
      return;
    }
    if (state.dragging && (state.dragMode === 'stage' || state.dragMode === 'tracePoint')) {
      const rect = rect0;
      const m = state.dragging;
      const rawX = state.stageMouse.x, rawY = state.stageMouse.y;
      if (state.dragMode === 'tracePoint' && state.traceSel >= 0) {
        const nx = rawX, ny = rawY;
        // Move one point of the selected slide path. Holding Shift constrains
        // it to the previous point's X or Y (whichever axis moves less).
        const pts = ensureTf(m);
        const q = pts[state.traceSel];
        if (q) {
          let tx = nx, ty = ny;
          state.dragAlign = null;
          if (e.shiftKey && state.traceSel > 0) {
            const prev = pts[state.traceSel - 1];
            const dx = nx - prev.x, dy = ny - prev.y;
            if (Math.abs(dx) >= Math.abs(dy)) {
              ty = prev.y; // horizontal alignment: same Y as previous point
            } else {
              tx = prev.x; // vertical alignment: same X as previous point
            }
            state.dragAlign = { prev, axis: Math.abs(dx) >= Math.abs(dy) ? 'y' : 'x' };
          }
          // 曲率已确认 + 「中继点贴线」开关打开：拖动只沿这条曲线滑动，
          // 曲线本身保持不变（不会像默认那样把这段拆成折线）。
          // A sampled dance path (m.hp) slides differently: the point follows
          // the curve AND its time changes, which is how a mid-slide knot
          // controls the speed of that stretch.
          const hpLock = (state.curveLock && hpPts(m)) ? nearestOnPath(m, tx, ty, rect) : null;
          const locked = state.curveLock ? bendAt(m, q) : null;
          if (hpLock) {
            q.x = hpLock.x; q.y = hpLock.y;
            const lo = state.traceSel > 0 ? pts[state.traceSel - 1].s + 1e-4 : m.t;
            const hi = state.traceSel < pts.length - 1
              ? pts[state.traceSel + 1].s - 1e-4 : (m.t + (Number(m.d) || 0));
            q.s = Math.max(lo, Math.min(hi, hpLock.t));
          } else if (locked) {
            const p = projectOnBend(m, locked, tx, ty, rect);
            if (p) { q.x = p.x; q.y = p.y; }
          } else {
            // A bend owns the shape between its two ends, and expandCurves
            // skips any knot sitting inside it. A manual drag must still win,
            // so the bend is released into a plain polyline (the point keeps
            // the exact spot the user dropped it on).
            dropBendAt(m, q);
            q.x = tx; q.y = ty;
          }
        }
        renderTraceEditor(); return;
      }
      // Normal note drag. Holding Shift locks movement to the dominant axis
      // measured from the note's OWN start position (not the pointer and not
      // any other note), so one note can be aligned without being dragged onto
      // a neighbour's row/column.
      let nx = rawX, ny = rawY;
      if (e.shiftKey && state.dragNoteStart) {
        const dx = nx - state.dragNoteStart.x, dy = ny - state.dragNoteStart.y;
        if (Math.abs(dx) >= Math.abs(dy)) ny = state.dragNoteStart.y;  // keep own Y
        else nx = state.dragNoteStart.x;  // keep own X
      }
      if (m.y === 2 || m.y === 8) {
        // Drag the visible head; shift every trace point by the same delta so
        // the whole slide path moves instead of leaving the path behind.
        const head = traceHead(m, state.time);
        if (head) {
          const dx = nx - head.x, dy = ny - head.y;
          if (m.tf) m.tf.forEach(q => { q.x += dx; q.y += dy; });
          moveHandPath(m, dx, dy);
          if (m.tp) for (let i = 0; i + 1 < m.tp.length; i += 2) { m.tp[i] += dx; m.tp[i + 1] += dy; }
        }
      } else { m.x = nx; m.p = ny; }
      selectMarker(m); return;
    }
    const p = pickStage(e.clientX, e.clientY);
    if (p.marker !== state.hover) { state.hover = p.marker; updateDetail(p.marker || state.selected); }
    const ring = state.tool === 'select' && state.selected
      ? slashRingHit(state.selected, e.clientX - rect0.left, e.clientY - rect0.top, rect0) : null;
    stage.style.cursor = ring ? 'grab' : (state.dragMode === 'slashDir' ? 'grabbing' : 'crosshair');
  });
  window.addEventListener('mouseup', () => {
    if (state.dragging && !state.dragging.seek) refreshStats();
    state.dragging = null; state.dragMode = null; state.dragAlign = null;
    state.dragNoteStart = null;
    stage.style.cursor = 'crosshair';
    timeline.style.cursor = 'crosshair';
  });
  timeline.addEventListener('mouseleave', () => {
    if (!state.dragging) { state.hover = null; updateDetail(state.selected); }
  });

  // ---------- import / export ----------
  function importCharts(files) {
    let added = 0;
    Array.from(files).forEach(f => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const d = JSON.parse(String(reader.result));
          const mk = d.markers || d.Markers || [];
          if (!mk.length && (d.charts || []).length) {
            // Game-format dump (charts[11] + eventData). Normalise it instead of
            // rejecting the file; this is what the shipped charts look like.
            const conv = editorChartFromDoc(d);
            if (!conv.markers.length) return;
            const c2 = {
              id: d._meta?.chartId || d.id || f.name.replace(/\.json$/i, ''),
              title: d._meta?.chartId || f.name, artist: '', song: (d._meta?.chartId || 'M001').slice(0, 4),
              difficulty: d._meta?.difficulty || 'IMPORT', level: undefined,
              markers: conv.markers, events: conv.events, tempo: conv.tempo,
              music: null, jacket: null,
            };
            charts.push(c2);
            rebuildChartOptions();
            setChart(charts.length - 1);
            added++;
            setStatus(`已导入 ${c2.id} (${conv.markers.length} 音符，已从游戏格式还原)`);
            return;
          }
          if (!mk.length) return;
          const tempo = d.tempo || [];
          const inBeats = d._timeUnit !== 'sec';
          const normalized = mk.map(m => ({
            t: inBeats ? beatToSec(Number(m.t ?? m.time) || 0, tempo) : (Number(m.t ?? m.time) || 0),
            d: inBeats ? beatToSec(Number(m.d ?? m.length) || 0, tempo) : (Number(m.d ?? m.length) || 0),
            y: Number(typeof m.y === 'number' ? m.y : (TYPES[m.y] ?? m.type ?? 0)) || 0,
            h: Number(m.h ?? m.handLR) || 0,
            x: Number(m.x ?? m.position?.x) || 0,
            p: Number(m.p ?? m.position?.y) || 0,
            r: Number(m.r ?? m.hitRadius) || 0,
            a: Number(m.a ?? m.direction) || 0,
            k: Number(m.k ?? 0) || 0,
            tp: m.tp || m.tracePoints || [], tf: m.tf || m.traceFitPoints || [],
            pi: m.pi ?? m.poseIndex, rid: m.rid ?? m.repeatedlyId,
          }));
          const c = {
            id: d.id || f.name.replace(/\.json$/i, ''),
            title: d.title || d.id || f.name, artist: d.artist || '',
            song: d.song || (d.id || '').slice(0, 4) || 'M001',
            difficulty: d.difficulty || 'IMPORT', level: d.level,
            markers: normalized,
            events: (d.events || []).map(e => ({
              ...e, t: inBeats ? beatToSec(Number(e.t) || 0, tempo) : (Number(e.t) || 0),
            })),
            tempo,
            music: null, jacket: null,
          };
          charts.push(c);
          rebuildChartOptions();
          setChart(charts.length - 1);
          added++;
          const autoMusic = !!(c.music || libEntry()?.music);
          setStatus(`已导入 ${c.id} (${normalized.length} 音符)${autoMusic ? ' · 已自动加载文件夹音乐' : ' · 可用「选择歌曲文件」指定歌曲'}`);
        } catch (err) { setStatus(`导入失败: ${f.name}`); }
      };
      reader.readAsText(f);
    });
  }
  // The button selects the music FILE for the current custom song. It always
  // writes into that song's folder (music.mp3 + preview.mp3), so an existing
  // file must be confirmed before being overwritten.
  function chooseSongMusic(file) {
    if (!isCustom()) {
      setStatus('请先新建或选择一首自制歌曲，再为它选择歌曲文件');
      return;
    }
    const c = chart();
    const s = customSongByFolder(c._customFolder);
    const hasMusic = !!(s && s.music);
    const apply = async () => {
      const sid = (c.song || 'C001').toUpperCase();
      const url = URL.createObjectURL(file);
      state.musicObjectUrls.push(url);
      state.musicOverride[sid] = url;
      if (state.audio) {
        // invalidate any in-flight candidate chain before taking over the element
        state.musicToken++;
        const a = state.audio;
        a.__tryNext = null;
        a.pause();
        a.src = url;
        a.playbackRate = state.speed;
        a.load();
        if ($('musicLabel')) $('musicLabel').textContent = `${c.title || sid} · ${file.name}`;
        if (state.playing && $('musicOn').checked) a.play().catch(() => {});
      }
      try {
        const bytes = await readFileBytes(file);
        await uploadSongFile(c._customFolder, 'music.mp3', bytes);
        await uploadSongFile(c._customFolder, 'preview.mp3', bytes);
        setStatus(`已将「${file.name}」设为 ${c.title} 的歌曲音乐与预览音乐`);
      } catch (err) {
        setStatus('歌曲文件写入失败：' + err.message);
      }
    };
    if (!hasMusic) { apply(); return; }
    showModal('覆盖当前音乐文件', `
      <p>自制歌曲「${esc(c.title || c.song)}」已经有音乐文件。<br>
      选择「${esc(file.name)}」会覆盖文件夹里的 <b>music.mp3</b> 和 <b>preview.mp3</b>。</p>
      <p>此操作不可撤销，确认要替换吗？</p>
    `, [
      { label: '覆盖并替换', cls: 'primary', fn: async () => { closeModal(); await apply(); } },
      { label: '取消', fn: closeModal },
    ]);
  }
  // Trace markers are read positionally by the game:
  //   MarkerUpdater_Trace.GetMarkerPositionAtTime indexes m_tracePoints[0] / [n-1]
  //   MarkerUpdater_TraceFit logs "Trace_Fit：軌道がありません" and afterwards indexes
  //   m_traceFitPoints[Count-1], so an empty list throws inside the updater.
  // Always emit at least two samples; a stationary path keeps the note hittable.
  function tracePathOf(m) {
    let pts = traceSegments(m).map(q => ({ s: q.t, x: q.x, y: q.y }));
    if (!pts.length) {
      const t0 = Number(m.t) || 0, d = Number(m.d) || 0;
      pts = [{ s: t0, x: m.x, y: m.p },
             { s: t0 + Math.max(1 / 60, d), x: m.x, y: m.p }];
    } else if (pts.length === 1) {
      const d = Number(m.d) || 0;
      pts.push({ s: pts[0].s + Math.max(1 / 60, d), x: pts[0].x, y: pts[0].y });
    }
    return pts;
  }

  // Official charts spread notes round-robin over the 11 tracks in time order:
  // track = timeRank % 11, so id (= track + 11 * orderInTrack) becomes timeRank.
  // Track has no gameplay meaning (MarkerUpdater never reads it) but it does
  // feed id -> z (get_posZ = id / 10), so dense ids keep the depth steps at 0.1
  // instead of 1.1 when everything sits on track 0. Applied on every save.
  function normalizeTracks(c) {
    const order = c.markers.map((m, i) => ({ m, i }))
      .sort((a, b) => ((Number(a.m.t) || 0) - (Number(b.m.t) || 0)) || (a.i - b.i));
    let changed = 0;
    order.forEach((e, rank) => {
      const k = rank % 11;
      if (e.m.k !== k) { e.m.k = k; changed++; }
    });
    c.markers.sort((a, b) => (Number(a.t) || 0) - (Number(b.t) || 0));
    return changed;
  }
  // Build the game-format chart document for any loaded chart object.
  // Used both by "导出 JSON" (download) and by the local save API.
  //
  // TIME BASES — the file mixes three of them, and getting them wrong is silent:
  //   marker time / length -> BEATS   (MarkerData.IsInTimeWindow compares with MusicTime.Beat)
  //   event time           -> SECONDS (EventChartPlayer compares MusicTime.RelativeSecond)
  //   traceFitPoints[].sec -> SECONDS (MarkerUpdater_TraceFit compares MusicTime.Second)
  // Proof from the shipped charts: M001_0 ends at time 243 with BPM 154 and a 96.7s mp3;
  // 243 beats = 94.7s fits, 243 seconds would run past the song. Writing seconds here put
  // every custom note at half its authored time on a 120 BPM song.
  function buildChartDoc(c) {
    const tempo = c.tempo || [];
    const beat = (t) => secToBeat(t, tempo);
    const n = c.markers.length;
    // MarkerData.score is read directly by MarkerUpdater.UpdateScore (score * coefficient),
    // so all-zero scores mean a full combo still ends on 0 points. Official charts spread
    // ~1,000,000 across the notes (94 notes -> 10638/10639, 125 -> 8000, 256 -> 3906/3907).
    const baseScore = n ? Math.floor(1000000 / n) : 0;
    const extra = n ? 1000000 - baseScore * n : 0;
    // Official id layout is track + 11 * orderInTrack; MarkerUpdater.get_posZ divides it,
    // so duplicate ids collapse every note onto the same z and they z-fight.
    const order = Array.from({ length: 11 }, () => 0);
    const ids = new Array(n), scores = new Array(n);
    c.markers.map((m, i) => i)
      .sort((a, b) => (Number(c.markers[a].t) || 0) - (Number(c.markers[b].t) || 0))
      .forEach((idx, rank) => {
        const k = Math.max(0, Math.min(10, c.markers[idx].k | 0));
        ids[idx] = k + 11 * order[k]++;
        scores[idx] = baseScore + (rank < extra ? 1 : 0);
      });
    const rawMarkers = c.markers.map((m, i) => {
      const t0 = Number(m.t) || 0, t1 = t0 + (Number(m.d) || 0);
      const trace = isTrace(m);
      const path = trace ? tracePathOf(m) : [];
      return {
        type: m.y, time: beat(t0), length: Math.max(0, beat(t1) - beat(t0)),
        position: { x: m.x, y: m.p }, hitRadius: m.r || 0, direction: m.a || 0,
        handLR: m.h || 0,
        // Trace (type 2) reads tracePoints, Trace_Fit (type 8) reads traceFitPoints.
        tracePoints: trace ? path.reduce((a, q) => (a.push(q.x, q.y), a), []) : (m.tp || []),
        traceFitPoints: trace ? path.map(q => ({ sec: q.s, pos: { x: q.x, y: q.y } })) : [],
        poseIndex: m.pi || 0, id: ids[i], score: scores[i], repeatedlyId: m.rid || 0,
        editedTrace: !!(m.tf && m.tf.length), gradingTime_lead: -1, gradingTime_tail: -1,
      };
    });
    const tracks = Array.from({ length: 11 }, () => ({ type: 0, begin: 0, groupList: [], m_Markers: [] }));
    rawMarkers.forEach((m, i) => tracks[Math.max(0, Math.min(10, c.markers[i].k))].m_Markers.push(m));
    const sid = (c.song || (c.id || '').slice(0, 4) || 'C001').toUpperCase();
    return {
      _meta: {
        chartId: c.id,
        base: `G:/Tetotev1.2.17/Tetotev1.2.17/Vision_Data/StreamingAssets/AssetBundles/chartdata/m_${sid.slice(1)}_${c.id.slice(-1)}`,
        difficulty: c.difficulty, exportedBy: 'Tetote Web Editor',
        customFolder: c._customFolder || null, customChart: c._customChart || null,
        audioOffset: state.audioOffset || 0,
      },
      markerNum: c.markers.length, synchroScoreBase: 6.6225, charts: tracks,
      // Editor-native source (seconds). The game ignores these fields, but the
      // editor reads them back after a reload — without them every saved chart
      // appeared empty even though the game-format `charts` array was intact.
      // `_timeUnit` tells the importer these markers are already seconds.
      _timeUnit: 'sec',
      markers: JSON.parse(JSON.stringify(c.markers)),
      events: JSON.parse(JSON.stringify(c.events || [])),
      tempo: JSON.parse(JSON.stringify(tempo)),
      eventData: {
        type: 0, begin: 0,
        m_Events: (c.events || []).map(e => ({
          type: e.y, time: e.t, index0: e.a || 0, index1: e.b || 0, index2: e.c || 0,
        })),
        m_TempoMapCode: tempo.map(q => ({
          m_Tempo: q.bpm, m_time: q.t, m_CalculatedBeat: 0,
          m_Numerator: q.n || 4, m_Denominator: q.d || 4, m_CalculatedMeasure: 0,
        })),
        m_ReadyAnimationCode: [],
      },
    };
  }
  function exportJSON() {
    const c = chart();
    const moved = normalizeTracks(c);
    const doc = buildChartDoc(c);
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${c.id}_edited.json`;
    a.click(); URL.revokeObjectURL(a.href);
    setStatus(`已导出 JSON（可用于 tetote_chart.py build）${moved ? `，${moved} 个音符已按官方规则自动归轨` : ''}`);
  }

  // ---------- custom song library + local save API ----------
  const DIFF_NAMES = ['EASY', 'NORMAL', 'HARD', 'MANIAC', 'CONNECT'];
  const DIFF_LEVELS = [1, 3, 6, 12, 18];
  const diffLabel = (s, key) => {
    const d = ((s && s.difficulties) || []).find(x => String(x.key) === String(key));
    return d ? d.name : (DIFF_NAMES[Number(key)] || String(key));
  };
  const isCustom = () => !!(chart() && chart()._customFolder);

  // A "song" is the outer selector; difficulty is a separate axis. These
  // helpers map the currently loaded chart back to both axes.
  function diffIndexOf(c) {
    c = c || chart();
    if (!c) return 0;
    if (c._customChart) {
      const m = String(c._customChart).match(/_(\d)\.json$/i);
      if (m) return Number(m[1]);
    }
    const n = DIFF_NAMES.indexOf(String(c.difficulty || '').toUpperCase());
    return n >= 0 ? n : 0;
  }
  function songValueOf(c) {
    c = c || chart();
    if (!c) return '';
    if (c._customFolder) return 'custom:' + c._customFolder;
    if (c._refIndex != null) return 'lib:' + c.song;
    return 'imp:' + String(state.chartIndex);
  }
  const customSongByFolder = (folder) => state.customSongs.find(s => s.folder === folder);
  // Existing files may not follow the strict <id>_<key>.json naming; prefer a
  // chart file that already ends in _<key>.json for this song.
  function customChartName(s, key) {
    if (!s) return '';
    const found = (s.charts || []).find(n => new RegExp('_' + key + '\\.json$', 'i').test(n));
    return found || `${s.id || s.folder}_${key}.json`;
  }
  const chartNameFor = customChartName;
  const customHasChart = (s, key) => !!s && (s.charts || []).some(n =>
    new RegExp('_' + key + '\\.json$', 'i').test(n));
  const loadedCustomIdx = (folder, name) => charts.findIndex(x =>
    x._customFolder === folder && x._customChart === name);
  const loadedLibIdx = (refIndex) => charts.findIndex(x => x._refIndex === refIndex);
  function libRefFor(sid, key) {
    return allCharts.find(r => r.song === sid &&
      DIFF_NAMES.indexOf(String(r.difficulty || '').toUpperCase()) === key);
  }
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, ch =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  // Song-level metadata for the song currently selected in chartSel.
  // Values: custom:<folder> | lib:<songId> | imp:<chartIndex>
  function songMeta(v) {
    v = v || state.songValue;
    if (!v) return null;
    if (v.startsWith('custom:')) {
      const s = customSongByFolder(v.slice(7));
      return s ? { title: s.title, artist: s.artist, bpm: s.bpm, id: s.id,
                   folder: s.folder, custom: true, song: s } : null;
    }
    if (v.startsWith('lib:')) {
      const sid = v.slice(4);
      const ref = allCharts.find(r => r.song === sid);
      const libInfo = library[sid] || {};
      const loaded = charts.find(x => x.song === sid && x.tempo && x.tempo[0]);
      return ref ? { title: libInfo.title || ref.title, artist: libInfo.artist || ref.artist,
                     bpm: (loaded && loaded.tempo[0].bpm) || Number(ref.bpm) || 120,
                     id: sid, custom: false, ref } : null;
    }
    if (v.startsWith('imp:')) {
      const c = charts[Number(v.slice(4))];
      return c ? { title: c.title, artist: c.artist, id: c.id, custom: false, chart: c } : null;
    }
    return null;
  }
  // Which of the five difficulty slots actually exist for a song.
  function songDiffKeys(v) {
    const keys = new Set();
    v = v || state.songValue;
    if (!v) return keys;
    if (v.startsWith('custom:')) {
      const s = customSongByFolder(v.slice(7));
      if (s) {
        (s.charts || []).forEach(name => {
          const m = String(name).match(/_(\d)\.json$/i);
          if (m) keys.add(Number(m[1]));
        });
        (s.difficulties || []).forEach(d => keys.add(Number(d.key)));
      }
    } else if (v.startsWith('lib:')) {
      const sid = v.slice(4);
      allCharts.forEach(r => {
        if (r.song !== sid) return;
        const i = DIFF_NAMES.indexOf(String(r.difficulty || '').toUpperCase());
        if (i >= 0) keys.add(i);
      });
    } else if (v.startsWith('imp:')) {
      const c = charts[Number(v.slice(4))];
      if (c) keys.add(diffIndexOf(c));
    }
    return keys;
  }
  // 记住每首歌「上次编辑的难度」：打开/切换歌曲时优先回到这个难度，
  // 否则选一个该歌已有的难度，而不是沿用上一首歌的难度导致弹「该难度还不存在」。
  // 按 songValue（custom:folder / lib:id / imp:n）存 localStorage，与谱面数据无关。
  const LAST_DIFF_KEY = 'tetote_last_diff';
  let lastDiffs = {};
  try { Object.assign(lastDiffs, JSON.parse(localStorage.getItem(LAST_DIFF_KEY) || '{}')); } catch (e) {}
  function rememberDiff(v, key) {
    if (!v || !Number.isFinite(Number(key))) return;
    const k = Number(key);
    if (lastDiffs[v] === k) return;
    lastDiffs[v] = k;
    try { localStorage.setItem(LAST_DIFF_KEY, JSON.stringify(lastDiffs)); } catch (e) {}
  }
  function pickDiffForSong(v, fallback) {
    const keys = Array.from(songDiffKeys(v)).sort((a, b) => a - b);
    const last = lastDiffs[v];
    if (keys.length && Number.isFinite(last) && keys.indexOf(Number(last)) >= 0) return Number(last);
    if (keys.length) return keys[0];
    return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
  }

  async function api(path, opts) {
    const r = await fetch(path, opts);
    let d;
    try { d = JSON.parse(await r.text()); } catch (e) { d = null; }
    if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
    return d;
  }
  function readFileBytes(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(new Uint8Array(r.result));
      r.onerror = rej;
      r.readAsArrayBuffer(file);
    });
  }
  async function detectApi() {
    let d = null;
    try {
      d = await api('/api/status');
      state.apiReady = !!(d && d.ok);
      state.songsRoot = (d && d.songsRoot) || '';
      state.songsConfigured = !!(d && d.configured);
      state.songCount = (d && d.songs) || 0;
      state.gameRoot = (d && d.gameRoot) || '';
      state.suggestedRoot = (d && d.suggested) || '';
      state.suggestedCount = (d && d.suggestedCount) || 0;
    } catch (e) {
      state.apiReady = false; state.songsRoot = '';
      state.songsConfigured = false; state.songCount = 0;
    }
    applySongsRootLabel();
    updateNeedRoot();
    if (!state.apiReady) {
      setStatus('本地保存服务未启用：运行编辑器里的 start_editor.bat 即可新建/保存歌曲');
      $('newSongBtn').title = '需要 start_editor.bat 启动的本地服务';
      $('saveBtn').title = '需要 start_editor.bat 启动的本地服务';
    } else if (state.needRoot) {
      setStatus('请先选择歌曲文件夹（游戏里的 BepInEx\\plugins\\CustomSong\\songs），选完才能保存歌曲');
    } else if (!state.songCount) {
      setStatus('这个歌曲文件夹里还没有歌：点「＋ 新建歌曲」做第一首，或把别人的歌曲文件夹拷进 songs');
    }
    await loadCustomSongs();
  }

  // ---- 歌曲文件夹闸门 ---------------------------------------------------
  // The shipped editor carries no songs, so "nothing chosen yet" used to look
  // exactly like "folder is empty" - the user could not tell why the list was
  // empty. Unlock only when a folder was chosen or songs were actually found.
  function songsReady() {
    if (!state.apiReady) return true;
    if (state.songCount > 0) return true;
    if (!state.songsConfigured) return false;
    // A folder was chosen, but it is empty while the real game library has
    // songs: that means the wrong folder was picked (usually the pack's own
    // empty songs/). Treat it like "not chosen" so the user gets the guide.
    return !(state.suggestedCount > 0 &&
             winPath(state.songsRoot) !== winPath(state.suggestedRoot));
  }
  function winPath(p) {
    return p ? p.replace(/\//g, '\\') : '';
  }
  function updateNeedRoot() {
    const need = state.apiReady && !songsReady();
    const wrong = need && state.songsConfigured && !state.songCount &&
                  state.suggestedCount > 0;
    state.needRoot = need;
    state.wrongRoot = wrong;
    const bar = $('needRootBar');
    if (bar) bar.hidden = !need;
    const bEl = bar && bar.querySelector('b');
    if (bEl) bEl.textContent = wrong
      ? '选错文件夹了：这里没有歌曲，请切换到游戏目录'
      : '① 还没有选择歌曲文件夹：新建 / 保存歌曲已锁定';
    const pickEl = $('needRootPick');
    if (pickEl) pickEl.textContent = wrong ? '一键切换到正确目录' : '选择文件夹';
    const p = $('needRootPath');
    if (p) p.textContent = winPath(state.suggestedRoot) || 'BepInEx\\plugins\\CustomSong\\songs';
    const rootBtn = $('songsRootBtn');
    if (rootBtn) rootBtn.classList.toggle('attention', need);
    ['newSongBtn', 'saveBtn', 'importMusicBtn'].forEach(id => {
      const b = $(id);
      if (!b) return;
      b.classList.toggle('locked', need);
      b.setAttribute('aria-disabled', need ? 'true' : 'false');
      b.title = need
        ? '请先点「歌曲文件夹」，选择游戏里的 BepInEx\\plugins\\CustomSong\\songs'
        : (id === 'newSongBtn' ? '新建一首自定义歌曲（需要 start_editor.bat 启动的本地服务）'
          : id === 'saveBtn' ? '保存歌曲信息与谱面到自定义歌曲文件夹'
            : '为当前自制歌曲选择音乐文件；会同时写入 music.mp3 与 preview.mp3');
    });
  }
  function guardSongsRoot() {
    if (!state.needRoot) return true;
    setStatus('请先选择歌曲文件夹：' + (state.suggestedRoot || 'BepInEx\\plugins\\CustomSong\\songs'));
    const btn = $('songsRootBtn');
    if (btn) {
      btn.classList.add('attention');
      try { btn.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) { /* old browser */ }
    }
    return false;
  }

  // ---- 自定义歌曲文件夹 -------------------------------------------------
  // The editor is handed to other people, so the songs folder must be
  // selectable instead of baked into this machine's layout. The server keeps
  // the choice in editor_config.json.
  function applySongsRootLabel() {
    const b = $('songsRootBtn');
    if (!b) return;
    if (state.songsRoot && (state.songsConfigured || state.songCount > 0)) {
      b.title = '当前自定义歌曲文件夹：\n' + state.songsRoot +
        '\n\n点击可以换成你自己的文件夹（游戏目录下 BepInEx\\plugins\\CustomSong\\songs）';
      b.classList.remove('danger');
    } else {
      b.title = '还没有选择自定义歌曲文件夹：点击选择游戏里的\n' +
        (state.suggestedRoot || 'BepInEx\\plugins\\CustomSong\\songs');
      b.classList.add('danger');
    }
  }
  async function pickSongsRoot() {
    if (!state.apiReady) {
      setStatus('请先运行 start_editor.bat 启动本地服务，再选择歌曲文件夹');
      return;
    }
    try {
      setStatus('请在弹出的窗口里选择 CustomSong\\songs 文件夹…');
      const d = await api('/api/pick-folder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (!d) return;
      if (d.cancelled) { setStatus('已取消，仍然使用：' + (state.songsRoot || '(未设置)')); return; }
      state.songsRoot = d.songsRoot || '';
      state.songsConfigured = !!d.configured;
      state.songCount = typeof d.count === 'number' ? d.count : (d.songs || 0);
      state.suggestedRoot = d.suggested || state.suggestedRoot;
      state.suggestedCount = typeof d.suggestedCount === 'number'
        ? d.suggestedCount : state.suggestedCount;
      state.customSongs = [];
      state.songValue = '';
      applySongsRootLabel();
      updateNeedRoot();
      setStatus(state.songCount
        ? ('歌曲文件夹已切换：' + state.songsRoot + '（' + state.songCount + ' 首）')
        : ('已选定文件夹：' + state.songsRoot + '　—　里面还没有歌，点「＋ 新建歌曲」开始做第一首'));
      await loadCustomSongs();
      openFirstCustomIfIdle();
    } catch (e) {
      setStatus('切换歌曲文件夹失败：' + e.message);
    }
  }
  // The error banner offers a one-click fix: point the server at the game's
  // real library instead of asking the user to navigate there again.
  async function switchToSuggested() {
    if (!state.suggestedRoot) return pickSongsRoot();
    try {
      setStatus('正在切换到：' + winPath(state.suggestedRoot));
      const d = await api('/api/songs-root', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: state.suggestedRoot }),
      });
      if (!d || d.error) throw new Error((d && d.error) || '切换失败');
      state.songsRoot = d.songsRoot || state.suggestedRoot;
      state.songsConfigured = !!d.configured;
      state.songCount = typeof d.count === 'number' ? d.count : (d.songs || 0);
      state.suggestedCount = typeof d.suggestedCount === 'number'
        ? d.suggestedCount : state.suggestedCount;
      applySongsRootLabel();
      updateNeedRoot();
      setStatus(state.songCount
        ? ('已切换到游戏目录：' + winPath(state.songsRoot) + '（' + state.songCount + ' 首）')
        : ('已切换到游戏目录：' + winPath(state.songsRoot)));
      await loadCustomSongs();
      openFirstCustomIfIdle();
    } catch (e) {
      setStatus('切换失败：' + e.message);
    }
  }

  // Shipped editor has no official-song data, so after the song list arrives
  // open the first custom chart instead of leaving an empty grid on screen.
  function openFirstCustomIfIdle() {
    if (charts.length || !state.customSongs.length) return;
    for (const s of state.customSongs) {
      const names = s.charts || [];
      for (const n of names) {
        const m = String(n).match(/_(\d)\.json$/i);
        if (!m) continue;
        openSongAtDiff('custom:' + s.folder, Number(m[1]));
        return;
      }
    }
  }
  let _customSongsRetry;
  async function loadCustomSongs() {
    if (!state.apiReady) {
      // The page can open before the local service is up (or after a quick
      // restart). Do not leave the custom-song group empty forever: probe
      // /api/status again and reload once it answers.
      if (!_customSongsRetry) {
        _customSongsRetry = setTimeout(async () => {
          _customSongsRetry = null;
          try {
            const d = await api('/api/status');
            state.apiReady = !!(d && d.ok);
          } catch (e) { /* still down */ }
          if (state.apiReady) { detectApi(); return; }
          loadCustomSongs();
        }, 1500);
      }
      return;
    }
    try {
      const d = await api('/api/songs');
      state.customSongs = (d && d.songs) || [];
      state.songCount = state.customSongs.length;
      if (d && typeof d.configured === 'boolean') {
        state.songsConfigured = d.configured || state.songsConfigured;
      }
      applySongsRootLabel();
      updateNeedRoot();
      rebuildChartOptions();
      openFirstCustomIfIdle();
    } catch (e) {
      setStatus('读取自定义歌曲失败：' + e.message);
      if (!_customSongsRetry) {
        _customSongsRetry = setTimeout(() => {
          _customSongsRetry = null;
          loadCustomSongs();
        }, 1500);
      }
    }
  }
  // Custom songs have no pre-baked entry in data/waveforms.js (that file only
  // holds official M### ids). Decode the folder's music in the browser and
  // build the same peak array so the timeline waveform shows for custom songs.
  const _wavePending = new Set();
  async function ensureCustomWaveform(c) {
    const key = c.song;
    if (!key || (state.waveforms && Object.prototype.hasOwnProperty.call(state.waveforms, key))) return;
    if (!c.music || _wavePending.has(key)) return;
    _wavePending.add(key);
    try {
      const resp = await fetch(c.music);
      if (!resp.ok) return;
      const buf = await resp.arrayBuffer();
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const decoded = await ctx.decodeAudioData(buf);
      try { await ctx.close(); } catch (_) {}
      const raw = decoded.getChannelData(0);
      const N = 3000; // match official waveform resolution
      const step = Math.max(1, Math.floor(raw.length / N));
      const arr = [];
      for (let i = 0; i < N; i++) {
        let peak = 0;
        const s0 = i * step, e0 = Math.min(raw.length, s0 + step);
        for (let j = s0; j < e0; j++) {
          const v = raw[j] < 0 ? -raw[j] : raw[j];
          if (v > peak) peak = v;
        }
        arr.push(Number(peak.toFixed(3)));
      }
      if (!state.waveforms) state.waveforms = {};
      state.waveforms[key] = arr;
      if (typeof drawTimeline === 'function') drawTimeline();
      setStatus(`已生成波形：${key}（${N} 采样）`);
    } catch (e) { /* decoding unavailable: silently skip the waveform */ }
    finally { _wavePending.delete(key); }
  }

  // A chart file may only carry the game-format `charts` array (hand-written,
  // imported, or saved before the editor started mirroring its own markers).
  // Convert it back so opening such a file never shows an empty grid.
  function editorChartFromDoc(d) {
    const tempo = (d.tempo && d.tempo.length) ? d.tempo
      : (((d.eventData || {}).m_TempoMapCode) || []).map(q => ({
          t: q.m_time || 0, bpm: q.m_Tempo || 120,
          n: q.m_Numerator || 4, d: q.m_Denominator || 4,
        }));
    const sec = (b) => beatToSec(b, tempo);
    const markers = [];
    (d.charts || []).forEach((tr, k) => {
      (tr.m_Markers || []).forEach(m => {
        const len = sec((m.time || 0) + (m.length || 0)) - sec(m.time || 0);
        markers.push({
          t: sec(m.time || 0), d: Math.max(0, len),
          y: Number(m.type) || 0, h: Number(m.handLR) || 0,
          x: m.position ? Number(m.position.x) || 0 : 0,
          p: m.position ? Number(m.position.y) || 0 : 0,
          r: Number(m.hitRadius) || 0, a: Number(m.direction) || 0, k,
          tp: m.tracePoints || [],
          tf: (m.traceFitPoints || []).map(q => ({ s: q.sec, x: q.pos.x, y: q.pos.y })),
          pi: m.poseIndex, rid: m.repeatedlyId,
        });
      });
    });
    markers.sort((a, b) => a.t - b.t);
    const events = (((d.eventData || {}).m_Events) || []).map(e => ({
      t: e.time, y: e.type, a: e.index0, b: e.index1, c: e.index2,
    }));
    return { markers, events, tempo };
  }

  async function loadCustomChart(folder, name) {
    const s = state.customSongs.find(x => x.folder === folder);
    if (!s) { setStatus('找不到歌曲文件夹：' + folder); return; }
    try {
      const d = await api('/api/song/file?folder=' + encodeURIComponent(folder) +
        '&name=charts%2F' + encodeURIComponent(name));
      const m = String(name).match(/_(\d)\.json$/i);
      const dk = m ? m[1] : '0';
      const q = encodeURIComponent(folder);
      // Prefer the editor-native fields; fall back to the game-format array.
      let markers = d.markers || [], events = d.events || [], tempo = d.tempo || [];
      if (!markers.length) {
        const conv = editorChartFromDoc(d);
        if (conv.markers.length) {
          markers = conv.markers; events = events.length ? events : conv.events;
          if (!tempo.length) tempo = conv.tempo;
        }
      }
      const c = {
        id: (s.id || folder) + '_' + dk,
        title: s.title, artist: s.artist, song: s.id || folder,
        difficulty: diffLabel(s, dk), level: (s.levels || {})[dk],
        markers, events, tempo,
        music: '/api/song/file?folder=' + q + '&name=music.mp3',
        jacket: '/api/song/file?folder=' + q + '&name=jacket.png&t=' + Date.now(),
        _customFolder: folder, _customChart: name,
        // /api/songs includes the whole info.json; keep it so a plain 保存
        // writes back audioOffset / motion / template instead of dropping them.
        _customInfo: Object.assign({}, s.info || {}, {
          motion: (s.info || {}).motion || '',
          motionReady: (s.info || {}).motionReady || '',
          hasMotion: !!s.hasMotion,
          motionFile: s.motionFile || '',
          motionFormat: s.motionFormat || '',
        }),
        audioOffset: Number((s.info || {}).audioOffset) || 0,
      };
      if (!c.tempo.length) c.tempo = [{ t: 0, bpm: Number(s.bpm) || 120, n: 4, d: 4 }];
      charts.push(c);
      state.chartIndex = charts.length - 1;
      state.customInfo = c._customInfo;
      $('songFilter').value = '';
      rebuildChartOptions();
      setChart(state.chartIndex);
      setStatus(`已加载自定义谱面 ${c.id}（${c.markers.length} 音符）`);
      ensureCustomWaveform(c);
    } catch (e) { setStatus('加载自定义谱面失败：' + e.message); }
  }

  function markDirty() {
    const c = chart();
    if (!c || !c._customFolder) return;
    state.dirty = true;
    state.dirtyCharts[c._customChart] = true;
    updateSaveUI();
  }
  function dropDirty() {
    state.dirty = false; state.dirtyCharts = {}; updateSaveUI();
  }
  function updateSaveUI() {
    const b = $('saveBtn');
    if (!b) return;
    b.textContent = state.dirty ? '保存 ●' : '保存';
    b.title = state.dirty
      ? '有未保存改动，点击写入自定义歌曲文件夹'
      : '保存歌曲信息与谱面到自定义歌曲文件夹';
  }
  function blankChartDoc(bpm) {
    return {
      _meta: { exportedBy: 'Tetote Web Editor', difficulty: '', customFolder: '' },
      markerNum: 0, synchroScoreBase: 6.6225,
      charts: Array.from({ length: 11 }, () => ({ type: 0, begin: 0, groupList: [], m_Markers: [] })),
      eventData: {
        type: 0, begin: 0,
        m_Events: [{ type: 2, time: 0, index0: bpm, index1: 4, index2: 4 }],
        m_TempoMapCode: [{
          m_Tempo: bpm, m_time: 0, m_CalculatedBeat: 0,
          m_Numerator: 4, m_Denominator: 4, m_CalculatedMeasure: 0,
        }],
        m_ReadyAnimationCode: [],
      },
    };
  }

  // Apply a song-info edit. title/artist/bpm affect every loaded difficulty of
  // the same song; level affects only the chart currently being edited.
  function updateSongInfo(key, value) {
    const c = chart();
    if (!isCustom()) { setStatus('非自定义歌曲：请先「新建歌曲」再修改信息'); return; }
    if (key === 'title' || key === 'artist') {
      c[key] = value;
      charts.forEach(x => { if (x._customFolder === c._customFolder) x[key] = value; });
    } else if (key === 'bpm') {
      const bpm = Math.max(30, Math.min(400, Number(value) || 120));
      c.tempo = c.tempo && c.tempo.length ? c.tempo : [{ t: 0, bpm, n: 4, d: 4 }];
      c.tempo[0].bpm = bpm;
      charts.forEach(x => {
        if (x._customFolder === c._customFolder && x.tempo && x.tempo.length) x.tempo[0].bpm = bpm;
      });
    } else if (key === 'level') {
      const lv = Math.max(1, Math.min(50, Number(value) || 1));
      c.level = lv;
      const m = String(c._customChart || '').match(/_(\d)\.json$/);
      if (m && c._customInfo) {
        c._customInfo.levels = c._customInfo.levels || {};
        c._customInfo.levels[m[1]] = lv;
        (c._customInfo.difficulties || []).forEach(x => {
          if (String(x.key) === m[1]) x.level = lv;
        });
      }
    }
    markDirty();
    refreshStats(); refreshBarInfo();
    setStatus(`已修改 ${key}，点「保存」写入歌曲文件夹`);
  }

  async function saveSong(after) {
    const c = chart();
    if (!state.apiReady) {
      setStatus('需要本地服务才能保存：请运行 start_editor.bat');
      if (after) after();
      return false;
    }
    if (state.needRoot) {
      guardSongsRoot();
      if (after) after();
      return false;
    }
    if (!isCustom()) {
      setStatus('当前谱面不是自定义歌曲：请用「导出 JSON」保存');
      if (after) after();
      return false;
    }
    try {
      const info = JSON.parse(JSON.stringify(c._customInfo || {}));
      delete info.hasMotion;   // read-only flag from /api/songs, not part of info.json
      delete info.motionFormat; // derived from the file name, do not persist
      info.audioOffset = state.audioOffset || 0;
      // VRM 预览里拖动/滑出来的模型摆位只存在预览模块内存中，直到点「保存参数」。
      // 主「保存」必须带上当前值，否则 info.json 里的旧坐标会把新摆位盖回去。
      const pt = window.TETOTE_PREVIEW_TUNING && window.TETOTE_PREVIEW_TUNING();
      if (pt && pt.folder && pt.folder === c._customFolder) Object.assign(info, pt.values);
      info.title = c.title;
      info.artist = c.artist;
      info.bpm = (c.tempo && c.tempo[0]) ? c.tempo[0].bpm : 120;
      charts.forEach(x => {
        if (x._customFolder !== c._customFolder) return;
        const m = String(x._customChart || '').match(/_(\d)\.json$/);
        if (!m || x.level == null) return;
        info.levels = info.levels || {};
        info.levels[m[1]] = x.level;
        (info.difficulties || []).forEach(d => { if (String(d.key) === m[1]) d.level = x.level; });
      });
      const payload = { folder: c._customFolder, info, charts: {} };
      // Track assignment is auto-normalised on save: notes are dealt over the
      // 11 tracks in time order (official layout), which keeps ids = timeRank.
      const moved = normalizeTracks(c);
      if (moved) {
        if (state.selected) { $('pTrack').value = String(state.selected.k); }
        refreshStats(); updateDetail(state.selected);
      }
      // Save only the difficulty currently open. buildChartDoc already writes
      // both the game fields (charts[11]/eventData) and the editor fields
      // (markers/events/tempo), so reloading this chart keeps its notes.
      if (c._customChart) payload.charts[c._customChart] = buildChartDoc(c);
      await api('/api/song/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      charts.forEach(x => { if (x._customFolder === c._customFolder) x._customInfo = info; });
      state.customInfo = info;
      if (pt && window.TETOTE_PREVIEW_TUNING_SAVED) window.TETOTE_PREVIEW_TUNING_SAVED();
      dropDirty();
      setStatus(`已保存到 songs/${c._customFolder}/（${Object.keys(payload.charts).length} 个谱面${moved ? `，${moved} 个音符自动归轨` : ''}）`);
      await loadCustomSongs();
      if (after) after();
      return true;
    } catch (e) {
      setStatus('保存失败：' + e.message);
      return false;
    }
  }

  function showModal(title, bodyHtml, actions) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    const box = $('modalActions');
    box.innerHTML = '';
    actions.forEach(a => {
      const b = document.createElement('button');
      b.textContent = a.label;
      if (a.cls) b.className = a.cls;
      b.onclick = a.fn;
      box.appendChild(b);
    });
    $('modal').hidden = false;
  }
  function closeModal() { $('modal').hidden = true; }
  function renderSettings() {
    const body =
      '<p>点击按键框后直接按下想要使用的键。快捷键只作用于主编辑区（在输入框中打字不受影响）。</p>' +
      '<div class="form-row"><label>切换音符类型</label>' +
        `<button type="button" id="hkCycleType" style="min-width:120px">${hotkeyLabel(hotkeys.cycleType)}</button></div>` +
      '<div class="form-row"><label>左右镜像</label>' +
        `<button type="button" id="hkMirror" style="min-width:120px">${hotkeyLabel(hotkeys.mirror)}</button></div>` +
      '<div class="form-row"><label>切换左手 / 右手</label>' +
        `<button type="button" id="hkHand" style="min-width:120px">${hotkeyLabel(hotkeys.hand) || '未设置'}</button></div>` +
      '<div class="form-row"><label>模型手部落音符</label>' +
        `<button type="button" id="hkPlaceHand" style="min-width:120px">${hotkeyLabel(hotkeys.placeHand) || '未设置'}</button></div>` +
      '<div class="form-row"><label>类型快捷键也落音符</label>' +
        `<input type="checkbox" id="hkTypePlace"${hotkeys.typeKeyPlace === false ? '' : ' checked'} title="开启 ✋ 模型手部放置后，按数字 / Q 切类型时立刻在当前播放头 + 手部位置落一个音符；关掉则只切换类型"></div>` +
      '<div class="form-row"><label>设为结束时间</label>' +
        `<button type="button" id="hkSetEnd" style="min-width:120px">${hotkeyLabel(hotkeys.setEnd) || '未设置'}</button></div>` +
      '<div class="form-row"><label>直线修饰键（按住 + 结束时间键）</label>' +
        '<select id="hkStraightMod">' +
        [['Control', 'Ctrl（默认）'], ['Shift', 'Shift'], ['Alt', 'Alt'], ['', '不设置']].map(([v, t]) =>
          `<option value="${v}"${(hotkeys.straightMod || '') === v ? ' selected' : ''}>${t}</option>`).join('') +
        '</select></div>' +
      '<p style="font-size:11px">「模型手部落音符」只在开启 ✋ 模型手部放置后生效，按一下就在当前播放头位置、按当前手别落一个音符；' +
      '勾选「类型快捷键也落音符」后，开着模型手部放置按数字 / Q 切类型会<b>立刻落那个音符</b>（默认开，取消勾选就只切类型）。' +
      '「设为结束时间」等价于轨迹工具条里的同名按钮，先选中 Hold / 滑动音符再按。<br>' +
      '按住直线修饰键再按结束时间键（或按住它点按钮），Trace 不再沿手部曲线采样，只把首尾两点<b>直接连线</b>；' +
      '选「不设置」则只能用工具条上的「直线连线」按钮。</p>' +
      '<h3 style="margin:14px 0 6px;font-size:13px">音符类型快捷键（按下即选用该类型）</h3>' +
      '<div class="hl-type-grid">' +
      Object.keys(TYPES).map(v =>
        `<div class="form-row"><label>${v} ${TYPES[v]}</label>` +
        `<button type="button" id="hkType${v}" style="min-width:120px">${hotkeyLabel(hotkeys['type' + v]) || '未设置'}</button></div>`
      ).join('') +
      '</div>' +
      '<p style="font-size:11px">方向键按当前选择的小节移动时间轴。' +
      '设成相同键时以编号靠前的类型为准，请避免与其它功能键重复。</p>';
    showModal('快捷键设置', body, [
      { label: '恢复默认', fn: () => { hotkeys = Object.assign({}, HOTKEY_DEFAULT); saveHotkeys(); renderSettings(); } },
      { label: '完成', cls: 'primary', fn: closeModal },
    ]);
    const bind = (id, field) => {
      const b = $(id);
      if (!b) return;
      b.onclick = () => {
        b.textContent = '请按键…';
        captureHotkey = (key) => { hotkeys[field] = key; saveHotkeys(); };
      };
    };
    bind('hkCycleType', 'cycleType');
    bind('hkMirror', 'mirror');
    bind('hkHand', 'hand');
    bind('hkPlaceHand', 'placeHand');
    bind('hkSetEnd', 'setEnd');
    const typePlace = $('hkTypePlace');
    if (typePlace) typePlace.onchange = () => { hotkeys.typeKeyPlace = typePlace.checked; saveHotkeys(); };
    const modSel = $('hkStraightMod');
    if (modSel) modSel.onchange = () => { hotkeys.straightMod = modSel.value; saveHotkeys(); };
    Object.keys(TYPES).forEach(v => bind('hkType' + v, 'type' + v));
  }
  function confirmUnsaved(action) {
    if (!state.dirty) { action(); return; }
    showModal('未保存的改动',
      '<p>当前歌曲有未保存的改动。要保存后再继续吗？</p>', [
        { label: '保存并继续', cls: 'primary', fn: async () => {
            closeModal(); await saveSong(); action();
          } },
        { label: '不保存，继续', fn: () => { dropDirty(); closeModal(); action(); } },
        { label: '取消', fn: closeModal },
      ]);
  }

  function openNewSongDialog() {
    if (!state.apiReady) {
      setStatus('新建歌曲需要本地服务：请运行 start_editor.bat');
      return;
    }
    ['newMusicFile', 'newJacketFile'].forEach(id => { $(id).value = ''; });
    const defaults = [1, 3, 6, 12, 18];
    // Only one difficulty is chosen: the one that will be edited right away.
    const diffBtns = DIFF_NAMES.map((n, i) =>
      `<label class="diff-pick-item${i === 1 ? ' active' : ''}" data-diff="${i}">` +
      `<input type="radio" name="nsDiff" value="${i}" ${i === 1 ? 'checked' : ''}>${n}</label>`).join('');
    showModal('新建歌曲', `
      <div class="form-row"><label>歌曲名 *</label><input type="text" id="nsTitle" placeholder="例如：我的第一首歌"></div>
      <div class="form-row"><label>艺术家</label><input type="text" id="nsArtist" placeholder="可留空"></div>
      <div class="form-row"><label>BPM</label><input type="number" id="nsBpm" value="120" min="30" max="400"></div>
      <div class="form-row"><label>音乐文件 *</label><div class="form-file">
        <button type="button" id="nsPickMusic">选择 mp3</button>
        <span class="fname" id="nsMusicName">未选择</span></div></div>
      <div class="form-row"><label>封面图片</label><div class="form-file">
        <button type="button" id="nsPickJacket">选择图片</button>
        <span class="fname" id="nsJacketName">未选择（可稍后在歌曲信息里设置）</span></div></div>
      <div class="form-row"><label>难度</label><div class="diff-pick" id="nsDiffPick">${diffBtns}</div></div>
      <div class="form-row"><label>等级</label><input type="number" id="nsLevel" value="3" min="1" max="50"></div>
      <p>音乐会作为歌曲音乐复制进文件夹，并另存一份用于预览；封面会同时生成游戏需要的两个版本。<br>
      编号自动分配，确定后直接进入所选难度的编辑界面。</p>
    `, [
      { label: '确定', cls: 'primary', fn: createSong },
      { label: '取消', fn: closeModal },
    ]);
    $('nsPickMusic').onclick = () => $('newMusicFile').click();
    $('nsPickJacket').onclick = () => $('newJacketFile').click();
    $('newMusicFile').onchange = (e) => {
      $('nsMusicName').textContent = (e.target.files[0] || {}).name || '未选择';
    };
    $('newJacketFile').onchange = (e) => {
      $('nsJacketName').textContent = (e.target.files[0] || {}).name || '未选择';
    };
    $('nsDiffPick').addEventListener('change', (e) => {
      const selected = e.target.value;
      if (selected == null) return;
      const defs = [1, 3, 6, 12, 18];
      $('nsLevel').value = String(defs[Number(selected)] || 1);
      $('nsDiffPick').querySelectorAll('.diff-pick-item').forEach(el =>
        el.classList.toggle('active', el.dataset.diff === selected));
    });
  }
  async function uploadSongFile(folder, name, bytes) {
    await api('/api/song/upload?folder=' + encodeURIComponent(folder) +
      '&name=' + encodeURIComponent(name), { method: 'POST', body: bytes });
  }
  async function createSong() {
    const title = ($('nsTitle').value || '').trim();
    if (!title) { setStatus('请填写歌曲名'); return; }
    const music = $('newMusicFile').files[0];
    if (!music) { setStatus('请选择音乐文件'); return; }
    const bpm = Math.max(30, Math.min(400, Number($('nsBpm').value) || 120));
    const key = Number($('nsDiffPick').querySelector('input:checked').value);
    const level = Math.max(1, Math.min(50, Number($('nsLevel').value) || 1));
    const difficulties = [{ key: String(key), name: DIFF_NAMES[key], level }];
    const base = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'CustomSong';
    try {
      // Avoid overwriting an existing song folder when titles repeat.
      let folder = base, r = null;
      for (let n = 1; n < 100; n++) {
        try {
          r = await api('/api/song/new', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              folder, title, artist: ($('nsArtist').value || '').trim(), bpm, difficulties,
              template: 'M115',
            }),
          });
          break;
        } catch (err) {
          if (n >= 99 || !/已存在/.test(err.message)) throw err;
          folder = base + '_' + (n + 1);
        }
      }
      // The chosen music is BOTH the song music and the preview source.
      const musicBytes = await readFileBytes(music);
      await uploadSongFile(folder, 'music.mp3', musicBytes);
      await uploadSongFile(folder, 'preview.mp3', musicBytes);
      const jacket = $('newJacketFile').files[0];
      if (jacket) {
        // The game loads two cover bundles (jacket / jacket_d); keep both in sync.
        const jacketBytes = await readFileBytes(jacket);
        await uploadSongFile(folder, 'jacket.png', jacketBytes);
        await uploadSongFile(folder, 'jacket_d.png', jacketBytes);
      }
      const chartsMap = { [`${r.id}_${key}.json`]: blankChartDoc(bpm) };
      await api('/api/song/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, charts: chartsMap }),
      });
      closeModal();
      dropDirty();
      await loadCustomSongs();
      state.songValue = 'custom:' + folder;
      state.diffKey = key;
      rebuildChartOptions();
      await openSongAtDiff('custom:' + folder, key);
      setStatus(`已新建歌曲 ${r.id}「${title}」（${DIFF_NAMES[key]} Lv${level}），开始编辑`);
    } catch (e) { setStatus('新建歌曲失败：' + e.message); }
  }

  function setEditableText(id, value) {
    const el = $(id);
    if (el && !el.classList.contains('editing')) el.textContent = value;
  }
  function bindEditable(id, key) {
    const el = $(id);
    if (!el) return;
    el.addEventListener('focus', () => { el.dataset.old = el.textContent; });
    el.addEventListener('click', () => {
      if (el.classList.contains('editing')) return;
      el.classList.add('editing');
      el.contentEditable = 'true';
      el.focus();
      const r = document.createRange(); r.selectNodeContents(el);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    });
    const commit = (apply) => {
      if (!el.classList.contains('editing')) return;
      el.classList.remove('editing');
      el.contentEditable = 'false';
      const v = el.textContent.trim();
      if (apply && v && v !== el.dataset.old) updateSongInfo(key, v);
      else el.textContent = el.dataset.old || el.textContent;
    };
    el.addEventListener('blur', () => commit(true));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); el.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); el.textContent = el.dataset.old || ''; commit(false); }
    });
  }
  function bindCoverPicker() {
    const pick = () => {
      if (!isCustom()) { setStatus('非自定义歌曲：请先「新建歌曲」'); return; }
      $('editJacketFile').click();
    };
    if ($('coverImg')) $('coverImg').onclick = pick;
    if ($('coverPlaceholder')) $('coverPlaceholder').onclick = pick;
    const inp = $('editJacketFile');
    if (!inp) return;
    inp.addEventListener('change', async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f || !isCustom()) return;
      const c = chart();
      try {
        const bytes = await readFileBytes(f);
        await uploadSongFile(c._customFolder, 'jacket.png', bytes);
        await uploadSongFile(c._customFolder, 'jacket_d.png', bytes);
        c.jacket = '/api/song/file?folder=' + encodeURIComponent(c._customFolder) +
          '&name=jacket.png&t=' + Date.now();
        updateCover();
        markDirty();
        setStatus('封面已更换，点「保存」写入歌曲信息');
      } catch (err) { setStatus('封面上传失败：' + err.message); }
    });
  }

  // ---------- controls ----------
  function syncSeek() {
    const max = duration();
    $('seek').max = String(max); $('seek').value = String(state.time);
    $('timeLabel').textContent = `${state.time.toFixed(2)} / ${max.toFixed(2)} s`;
  }
  function refreshStats() {
    const c = chart();
    $('sNotes').textContent = String(c.markers.length);
    $('sBpm').textContent = c.tempo && c.tempo.length ? String(c.tempo[0].bpm) : '—';
    $('sLevel').textContent = c.level != null ? String(c.level) : '—';
    const md = musicDuration();
    $('sDur').textContent = `${duration().toFixed(0)}s`;
    $('sDur').title = md ? `谱面 ${duration().toFixed(1)}s · 音乐 ${formatSec(md)}（${md.toFixed(1)}s），音乐不循环` : '谱面时长';
    setEditableText('sTitle', c.title || c.id || '—');
    setEditableText('sArtist', c.artist || (isCustom() ? '点击填写艺术家' : ''));
    const hint = $('songEditHint');
    if (hint) hint.textContent = isCustom()
      ? '封面 / 歌名 / 艺术家 / BPM 点击即改（作用于该曲全部难度）；等级只改当前难度；改完点「保存」。'
      : '当前是游戏自带谱面（只读信息）。用「＋ 新建歌曲」创建可编辑、可保存的自定义歌曲。';
    refreshMotionBtn();
  }
  // Re-read the current custom song's derived info (motionFile / hasMotion …)
  // from the server. Anything written by the VRM preview panel (importing a
  // motion or model file, 保存参数) bypasses the editor's own state, so without
  // this the 歌曲信息 panel keeps showing the previous action file name.
  async function refreshCustomInfo() {
    if (!state.apiReady) return;
    const c = chart();
    const folder = c && c._customFolder;
    if (!folder) return;
    try {
      const d = await api('/api/songs');
      state.customSongs = (d && d.songs) || [];
      const s = state.customSongs.find(x => x.folder === folder);
      if (!s) return;
      const patch = {
        motion: (s.info || {}).motion || '',
        motionReady: (s.info || {}).motionReady || '',
        hasMotion: !!s.hasMotion,
        motionFile: s.motionFile || '',
        motionFormat: s.motionFormat || '',
      };
      charts.forEach(x => {
        if (x._customFolder !== folder || !x._customInfo) return;
        Object.assign(x._customInfo, patch);
      });
      if (state.customInfo && state.customInfo !== c._customInfo) Object.assign(state.customInfo, patch);
      refreshStats();
    } catch (e) { /* transient: keep the old labels */ }
  }
  // ---------- dance motion (reuse a shipped Timeline) ----------
  // A custom song ships no timeline bundle, but the game loads dances by
  // resource path ("Timelines/M_001_1_senbonzakura") from its own bundles, so a
  // custom song can point at any shipped dance. Stored in info.json as
  // `motion` (and optional `motionReady`); the mod writes them into
  // ChartInfo.motionName / introSkipMotionName while injecting the song.
  function refreshMotionBtn() {
    const btn = $('motionBtn');
    if (!btn) return;
    const info = (isCustom() && chart()._customInfo) || {};
    const m = String(info.motion || '');
    const ready = String(info.motionReady || '');
    const custom = !!info.hasMotion;
    btn.disabled = !isCustom();
    btn.classList.toggle('on', custom || !!m);
    if (custom) {
      const f = String(info.motionFile || 'motion.json');
      const fmt = String(info.motionFormat || '').toUpperCase();
      btn.textContent = `动作：${f}`;
      btn.title = `songs/${chart()._customFolder || ''}/${f}（${fmt}）会直接驱动角色骨骼，` +
        '完全覆盖模板曲舞蹈。也可以把 .anim / .vmd / .bvh / .glb / .gltf 直接丢进歌曲文件夹。';
      return;
    }
    btn.textContent = m
      ? `动作：${m.replace(/^Timelines\//, '')}${ready ? '（含 Ready）' : ''}`
      : '动作：跟随模板曲';
    btn.title = m
      ? `当前动作 ${m}${ready ? '，Ready: ' + ready : ''}。点击更换，或选「跟随模板曲」还原。` +
        ' 预览里会解码播放这个官方动作。'
      : '为这首自定义曲指定舞蹈动作：复用游戏内置的 Timeline（AssetBundles/timelines）。';
  }
  async function openMotionDialog() {
    if (!isCustom()) { setStatus('动作只对自定义歌曲有效：请先新建或打开自定义歌曲'); return; }
    if (!state.apiReady) { setStatus('读取动作列表需要本地服务：请运行 start_editor.bat'); return; }
    let list = [];
    try { list = (await api('/api/motions')).motions || []; }
    catch (e) { setStatus('读取动作列表失败：' + e.message); return; }
    const c = chart();
    const info = c._customInfo || (c._customInfo = {});
    const cur = String(info.motion || '');
    const dances = list.filter(x => !x.ready).sort((a, b) => a.bundle.localeCompare(b.bundle));
    const opts = ['<option value="">（跟随模板曲）</option>'].concat(dances.map(x =>
      `<option value="${x.name}"${x.name === cur ? ' selected' : ''}>` +
      `${x.name.replace(/^Timelines\//, '')}</option>`)).join('');
    showModal('选择舞蹈动作', `
      <p>两种方式：<b>复用内置 Timeline</b>（不用自己准备动作），或者
      <b>放一个动作文件</b>到歌曲文件夹里，由 Mod 直接驱动骨骼。</p>
      <div class="form-row"><label>预览</label>
        <label style="gap:6px"><input type="checkbox" id="moShowDance"${info.vrmShowDance ? ' checked' : ''}>
        在 VRM 预览里播放这个官方动作（直接解码游戏内置 Timeline，不用进游戏）</label>
      </div>
      <p class="hint">勾上后编辑器会就地解码游戏里的 AnimationClip（首次约 3 秒，之后有缓存），
      预览里放的就是游戏实际会跳的动作；不勾则预览继续用你上传的动作文件（info.json 里的 vrmMotion）。
      注意：只搬运骨骼旋转，不搬重心位移，所以蹲下/起跳时模型高度不变。</p>
      <div class="form-row"><label>动作</label><select id="moSel" style="max-width:340px">${opts}</select></div>
      <div class="form-row"><label>或手填</label><input type="text" id="moText" placeholder="Timelines/M_002_1_takingoff" value="${cur}"></div>
      <div class="form-row"><label>本地动作</label>
        <input type="file" id="moFile" accept=".json,.vmd,.bvh,.glb,.gltf,.anim" style="max-width:340px">
      </div>
      <p class="hint">本地动作文件支持 <code>.anim</code>（Unity Humanoid 肌肉动作）、<code>.vmd</code>（MMD）、<code>.bvh</code>（动捕）、
      <code>.glb/.gltf</code>（Blender / Mixamo 导出）、<code>.json</code>（本格式）。上传后会写成 <code>songs/&lt;文件夹&gt;/motion.*</code>，
      优先级高于下面的内置动作，重启游戏生效。也可以自己把文件拷进该文件夹。</p>
    `, [
      { label: '确定', cls: 'primary', fn: () => applyMotion(info, list) },
      { label: '取消', fn: closeModal },
    ]);
    const sel = $('moSel');
    if (sel) sel.onchange = () => { $('moText').value = sel.value; };
    const fi = $('moFile');
    if (fi) fi.onchange = () => uploadMotion(fi.files && fi.files[0]);
  }

  async function uploadMotion(file) {
    if (!file) return;
    if (!/\.(json|vmd|bvh|glb|gltf|anim)$/i.test(file.name)) {
      setStatus('只支持 .json / .vmd / .bvh / .glb / .gltf / .anim'); return;
    }
    const folder = chart()._customFolder;
    if (!folder) { setStatus('请先打开一首自定义歌曲'); return; }
    try {
      setStatus(`上传 ${file.name}（${Math.round(file.size / 1024)} KB）…`);
      const r = await api('/api/song/motion?folder=' + encodeURIComponent(folder) +
        '&name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
      closeModal();
      await loadCustomSongs();
      refreshMotionBtn();
      setStatus(`已写入 ${r.file}。重启游戏后角色会跳这个动作；可在游戏日志里确认 "dance attached"。`);
    } catch (e) { setStatus('上传失败：' + e.message); }
  }
  function applyMotion(info, list) {
    const text = String(($('moText') && $('moText').value) || '').trim();
    const name = text.replace(/^Timelines\//i, '');
    if (!name) {
      // Explicit empty strings (not delete): the save endpoint merges onto the
      // info.json on disk, so a missing key would keep the old motion alive.
      info.motion = ''; info.motionReady = ''; info.vrmShowDance = false;
      closeModal(); refreshMotionBtn(); markDirty();
      setStatus('动作已恢复为跟随模板曲（保存后生效）');
      return;
    }
    const canon = 'Timelines/' + name.charAt(0).toUpperCase() + name.slice(1);
    const known = list.find(x => x.name.toLowerCase() === canon.toLowerCase());
    if (!known) { setStatus('找不到动作「' + canon + '」，请从列表选择'); return; }
    info.motion = known.name;
    info.motionReady = '';
    if (!/_ready$/i.test(known.name)) {
      const ready = list.find(x => x.name.toLowerCase() === (known.name + '_ready').toLowerCase());
      if (ready) info.motionReady = ready.name;
    }
    if ($('moShowDance')) info.vrmShowDance = !!$('moShowDance').checked;
    closeModal(); refreshMotionBtn(); markDirty();
    setStatus(`动作已设为 ${known.name}${info.motionReady ? '（含 Ready）' : ''}` +
      (info.vrmShowDance ? '，预览会解码播放' : '') + '，点「保存」写入 info.json');
  }

  // ---------- 歌曲信息设置（歌曲 / 封面 / 难度 / 动作文件） ----------
  // The song pane's ⚙ opens one dialog that edits everything about a custom
  // song: name / artist / BPM, music file, cover, difficulty levels (plus
  // creating missing difficulties) and the dance motion file.
  async function openSongSettings() {
    if (!isCustom()) { setStatus('歌曲设置只对自定义歌曲有效：请先新建歌曲'); return; }
    if (!state.apiReady) { setStatus('需要本地服务：请运行 start_editor.bat'); return; }
    const folder = chart()._customFolder;
    const s = customSongByFolder(folder);
    if (!s) { setStatus('找不到歌曲信息：' + folder); return; }
    const info = Object.assign({}, s.info || {}, chart()._customInfo || {});
    const diffs = s.difficulties || info.difficulties || [];
    const levels = s.levels || info.levels || {};
    const cells = DIFF_NAMES.map((name, i) => {
      const d = diffs.find(x => String(x.key) === String(i));
      const has = !!d;
      const lvl = has ? (Number(d.level) || Number(levels[i]) || 1) : (DIFF_LEVELS[i] || 1);
      return `<div class="diff-cell"><label><input type="checkbox" id="ssDiff${i}"${has ? ' checked disabled' : ''}>${name}</label>` +
        `<input type="number" id="ssLvl${i}" value="${lvl}" min="1" max="50"${has ? '' : ' disabled'}>` +
        (has ? '<div style="font-size:9px;color:var(--muted);margin-top:2px">已有</div>' : '') + '</div>';
    }).join('');
    const mf = s.motionFile || info.motionFile || '';
    const mIdle = mf ? ('当前：' + mf) : '当前：无（未放动作文件）';
    showModal('编辑歌曲信息', `
      <div class="form-row"><label>歌曲名 *</label><input type="text" id="ssTitle" value="${esc(s.title || info.title || folder)}"></div>
      <div class="form-row"><label>艺术家</label><input type="text" id="ssArtist" value="${esc(s.artist || info.artist || '')}"></div>
      <div class="form-row"><label>BPM</label><input type="number" id="ssBpm" value="${Number(s.bpm || info.bpm) || 120}" min="30" max="400"></div>
      <div class="form-row"><label>音乐文件</label><div class="form-file">
        <button type="button" id="ssPickMusic">选择 mp3 / wav</button>
        <span class="fname" id="ssMusicName">保持当前音乐（不替换）</span></div></div>
      <div class="form-row"><label>封面图片</label><div class="form-file">
        <button type="button" id="ssPickJacket">选择图片</button>
        <span class="fname" id="ssJacketName">保持当前封面（不替换）</span></div></div>
      <div class="form-row"><label>难度</label><div class="diff-grid" id="ssDiffs">${cells}</div></div>
      <p class="hint" style="margin:0 0 10px 100px">已有难度只能改等级（要删除请用工具栏「删除难度」）；勾选未建的难度，保存后会生成该难度的空白谱面。</p>
      <div class="form-row"><label>动作文件</label><div class="form-file">
        <button type="button" id="ssPickMotion">选择动作文件</button>
        <span class="fname" id="ssMotionName">${esc(mIdle)}</span></div></div>
      <p class="hint" style="margin:0 0 0 100px">支持 <code>.anim</code>（Unity Humanoid）/ <code>.vmd</code> / <code>.bvh</code> / <code>.glb</code> / <code>.gltf</code> / <code>.json</code>。
      选中后写成 <code>songs/&lt;文件夹&gt;/motion.*</code>，预览和游戏都用它，「动作」一行也会显示这个文件名。</p>
    `, [
      { label: '保存', cls: 'primary', fn: () => applySongSettings(folder) },
      { label: '取消', fn: closeModal },
    ]);
    [['Music', '保持当前音乐（不替换）'], ['Jacket', '保持当前封面（不替换）'], ['Motion', mIdle]]
      .forEach(([k, idle]) => {
        const btn = $('ssPick' + k), inp = $('ssFile' + k), lab = $('ss' + k + 'Name');
        if (btn && inp) btn.onclick = () => inp.click();
        if (!inp || !lab) return;
        inp.onchange = () => {
          const f = inp.files && inp.files[0];
          lab.textContent = f ? ('已选择：' + f.name) : idle;
        };
      });
    DIFF_NAMES.forEach((name, i) => {
      const chk = $('ssDiff' + i), lvl = $('ssLvl' + i);
      if (!chk || !lvl) return;
      chk.onchange = () => { if (!chk.disabled) lvl.disabled = !chk.checked; };
    });
  }

  async function applySongSettings(folder) {
    const c = chart();
    const s = customSongByFolder(folder);
    if (!c || !s) return;
    const title = ($('ssTitle').value || '').trim();
    if (!title) { setStatus('歌曲名不能为空'); return; }
    const artist = ($('ssArtist').value || '').trim();
    const bpm = Math.max(30, Math.min(400, Number($('ssBpm').value) || 120));
    const picked = [];
    DIFF_NAMES.forEach((name, i) => {
      const chk = $('ssDiff' + i), lvl = $('ssLvl' + i);
      if (!chk || !chk.checked) return;
      picked.push({ key: String(i), name, level: Math.max(1, Math.min(50, Number(lvl && lvl.value) || 1)) });
    });
    if (!picked.length) { setStatus('至少要保留一个难度'); return; }
    const mfIn = $('ssFileMusic'), jfIn = $('ssFileJacket'), afIn = $('ssFileMotion');
    const mf = mfIn && mfIn.files && mfIn.files[0];
    const jf = jfIn && jfIn.files && jfIn.files[0];
    const af = afIn && afIn.files && afIn.files[0];
    if (af && !/\.(json|vmd|bvh|glb|gltf|anim)$/i.test(af.name)) {
      setStatus('动作文件只支持 .anim / .vmd / .bvh / .glb / .gltf / .json'); return;
    }
    if (mf && !/\.(mp3|wav|ogg)$/i.test(mf.name)) { setStatus('音乐文件只支持 mp3 / wav / ogg'); return; }
    if (jf && !/^image\//.test(jf.type || '') && !/\.(png|jpe?g|webp)$/i.test(jf.name)) {
      setStatus('封面请选择图片文件（png / jpg）'); return;
    }
    const info = JSON.parse(JSON.stringify(c._customInfo || s.info || {}));
    try {
      setStatus('保存歌曲信息中…');
      if (jf) {
        const bytes = await readFileBytes(jf);
        // The game loads two cover bundles (jacket / jacket_d); keep both in sync.
        await uploadSongFile(folder, 'jacket.png', bytes);
        await uploadSongFile(folder, 'jacket_d.png', bytes);
      }
      if (mf) {
        const bytes = await readFileBytes(mf);
        await uploadSongFile(folder, 'music.mp3', bytes);
        await uploadSongFile(folder, 'preview.mp3', bytes);
      }
      if (af) {
        // Same endpoint the VRM toolbar uses: writes motion.<ext> and points
        // both info.motionFile (game) and info.vrmMotion (preview) at it.
        const r = await api('/api/song/motion?folder=' + encodeURIComponent(folder) +
          '&name=' + encodeURIComponent(af.name), { method: 'POST', body: af });
        info.motionFile = r.file;
        info.vrmMotion = r.file;
        info.motionFormat = String(r.file).split('.').pop().toLowerCase();
        info.hasMotion = true;
      }
      const oldDiffs = info.difficulties || s.difficulties || [];
      const levels = {};
      const newCharts = {};
      picked.forEach((d) => {
        levels[d.key] = d.level;
        if (!oldDiffs.some(x => String(x.key) === d.key)) {
          const chartName = `${info.id || s.id || folder}_${d.key}.json`;
          newCharts[chartName] = blankChartDoc(bpm);
        }
      });
      info.title = title; info.artist = artist; info.bpm = bpm;
      info.difficulties = picked; info.levels = levels;
      info.folder = info.folder || folder;
      delete info.hasMotion;
      await api('/api/song/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, info, charts: newCharts }),
      });
      // Keep the in-memory charts of this song in sync. (Unsaved note edits on
      // the open chart stay dirty; this only touches song-level fields.)
      charts.forEach(x => {
        if (x._customFolder !== folder) return;
        x.title = title; x.artist = artist;
        if (x.tempo && x.tempo.length) x.tempo[0].bpm = bpm;
        else x.tempo = [{ t: 0, bpm, n: 4, d: 4 }];
        const mk = String(x._customChart || '').match(/_(\d)\.json$/);
        if (mk && levels[mk[1]] != null) x.level = levels[mk[1]];
        if (jf) x.jacket = '/api/song/file?folder=' + encodeURIComponent(folder) +
          '&name=jacket.png&t=' + Date.now();
        x._customInfo = Object.assign(x._customInfo || {}, info);
      });
      state.customInfo = c._customInfo;
      closeModal();
      await loadCustomSongs();
      await refreshCustomInfo();
      rebuildChartOptions();
      syncSelectors();
      refreshStats();
      updateCover();
      if (mf) { try { loadMusicForChart(); } catch (e) { /* audio reload is best-effort */ } }
      setStatus(`已保存歌曲信息「${title}」` +
        (af ? `，动作文件 ${info.motionFile}` : '') +
        (Object.keys(newCharts).length ? `，新建 ${Object.keys(newCharts).length} 个难度` : ''));
    } catch (e) { setStatus('保存歌曲信息失败：' + e.message); }
  }

  // The full unpacked library is the default song list. chartSel now selects a
  // SONG only; difficulty is a separate selector (diffSel).
  function rebuildChartOptions() {
    if (state.libraryMode) { buildLibraryOptions(); return; }
    const sel = $('chartSel'); sel.innerHTML = '';
    const filter = ($('songFilter').value || '').toLowerCase().trim();
    charts.forEach((c, i) => {
      if (filter && !`${c.id} ${c.title || ''} ${c.song || ''}`.toLowerCase().includes(filter)) return;
      const o = document.createElement('option');
      o.value = songValueOf(c); o.textContent = `${c.id} ${c.title || ''}`;
      sel.appendChild(o);
    });
    if (sel.options.length) syncSelectors();
  }
  function buildLibraryOptions() {
    const sel = $('chartSel');
    sel.innerHTML = '';
    const filter = ($('songFilter').value || '').toLowerCase().trim();
    const groups = {};
    // custom songs from BepInEx/plugins/CustomSong/songs/ come first: one per song
    if (state.customSongs.length) {
      const cg = document.createElement('optgroup');
      cg.label = '★ 自定义歌曲 (songs/)';
      state.customSongs.forEach(s => {
        if (filter && !`${s.id} ${s.title} ${s.artist}`.toLowerCase().includes(filter)) return;
        const o = document.createElement('option');
        o.value = `custom:${s.folder}`;
        o.textContent = `${s.id} ${s.title} (自定义)`;
        cg.appendChild(o);
      });
      if (cg.children.length) sel.appendChild(cg);
    }
    // official songs: one option per song group (difficulty chosen in diffSel)
    const isMisc = (r) => r.song === 'MISC' || String(r.path || '').startsWith('unpacked_songs/_');
    const ordered = allCharts.map((ref, i) => ({ ref, i })).sort((a, b) => {
      const au = isMisc(a.ref) ? 1 : 0, bu = isMisc(b.ref) ? 1 : 0;
      return au - bu || a.i - b.i;
    });
    const seen = new Set();
    ordered.forEach(({ ref }) => {
      if (seen.has(ref.song)) return;
      seen.add(ref.song);
      if (filter && !`${ref.id} ${ref.title || ''} ${ref.song || ''}`.toLowerCase().includes(filter)) return;
      const g = groups[ref.song] || (groups[ref.song] = document.createElement('optgroup'));
      if (!g.label) { g.label = `${ref.song} ${ref.title}`; sel.appendChild(g); }
      const o = document.createElement('option');
      o.value = `lib:${ref.song}`;
      o.textContent = `${ref.song} ${ref.title || ''}`;
      g.appendChild(o);
    });
    // charts imported from files stay reachable at the end of the list
    charts.forEach((c, i) => {
      if (c._refIndex != null || c._customFolder) return;
      if (filter && !`${c.id} ${c.title || ''} ${c.song || ''}`.toLowerCase().includes(filter)) return;
      const o = document.createElement('option');
      o.value = `imp:${i}`; o.textContent = `${c.id} ${c.title || ''} (导入)`;
      sel.appendChild(o);
    });
    syncSelectors();
  }
  // Populate the difficulty selector for the currently selected song. A slot
  // that has no chart is still selectable so the user can create it.
  function rebuildDiffOptions() {
    const sel = $('diffSel');
    if (!sel) return;
    sel.innerHTML = '';
    const keys = songDiffKeys(state.songValue);
    const s = state.songValue.startsWith('custom:') ? customSongByFolder(state.songValue.slice(7)) : null;
    DIFF_NAMES.forEach((name, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      let lv = s && (s.levels || {})[i];
      if (!lv && state.songValue.startsWith('lib:')) {
        const ref = libRefFor(state.songValue.slice(4), i);
        lv = ref && ref.level;
      }
      o.textContent = `${name}${lv ? ' Lv' + lv : ''}${keys.has(i) ? '' : '（无）'}`;
      sel.appendChild(o);
    });
    sel.value = String(state.diffKey);
    // Delete button only makes sense for an existing custom-song difficulty.
    const del = $('delDiffBtn');
    if (del) {
      const s = state.songValue.startsWith('custom:') ? customSongByFolder(state.songValue.slice(7)) : null;
      del.hidden = !(s && keys.has(state.diffKey) && (s.difficulties || []).some(d => String(d.key) === String(state.diffKey)));
    }
  }
  async function deleteCurrentDifficulty() {
    if (!state.songValue.startsWith('custom:')) return;
    const s = customSongByFolder(state.songValue.slice(7));
    if (!s) return;
    const key = String(state.diffKey);
    const name = DIFF_NAMES[Number(key)] || key;
    const left = (s.difficulties || []).filter(d => String(d.key) !== key);
    if (!left.length) { setStatus('至少要保留一个难度，无法删除'); return; }
    showModal('删除难度', `
      <p>确定删除「${esc(s.title || s.folder)}」的 <b>${name}</b> 难度吗？</p>
      <p>该难度的谱面文件 <code>${esc(s.id || s.folder)}_${key}.json</code> 会一并删除，且无法撤销。</p>`,
      [
        { label: '取消', fn: closeModal },
        { label: '删除', cls: 'danger', fn: async () => {
          try {
            const r = await api('/api/song/difficulty/delete', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ folder: s.folder, key }),
            });
            closeModal();
            // 磁盘文件删掉后，浏览器内存里那份旧 chart 对象也要一起清掉。
            // 否则新建同一难度时 openSongAtDiff → loadedCustomIdx 会命中这个
            // 带旧音符的缓存对象，看起来就像「删除没生效、谱面信息还在」。
            const dropRe = new RegExp('_' + key + '\\.json$', 'i');
            for (let i = charts.length - 1; i >= 0; i--) {
              const x = charts[i];
              if (!x || x._customFolder !== s.folder) continue;
              if (!dropRe.test(x._customChart || '')) continue;
              delete state.dirtyCharts[x._customChart];
              if (x === state.customInfo) state.customInfo = null;
              charts.splice(i, 1);
            }
            state.chartIndex = Math.min(state.chartIndex, charts.length - 1);
            await loadCustomSongs();
            // Fall back to another remaining difficulty.
            const nextKey = Number(left[0].key);
            const removed = (r && r.deleted) || [];
            setStatus(`已删除 ${name} 难度（谱面文件：${removed.length ? removed.join('、') : '无残留'}）`);
            await openSongAtDiff('custom:' + s.folder, nextKey);
          } catch (e) { setStatus('删除难度失败：' + e.message); }
        } },
      ]);
  }
  function syncSelectors() {
    const songSel = $('chartSel'), diffSel = $('diffSel');
    if (songSel && state.songValue &&
        Array.from(songSel.options).some(o => o.value === state.songValue)) {
      songSel.value = state.songValue;
    }
    rebuildDiffOptions();
  }
  // Load one of the unpacked charts on demand.  fetch() is blocked on file://,
  // so fall back to a <script> wrapper generated by build_offline_assets.py.
  function loadChartViaScript(ref, apply) {
    const key = ref.path;
    if (window.__TETOTE_CHART_CACHE__[key]) {
      apply(window.__TETOTE_CHART_CACHE__[key]);
      return;
    }
    const s = document.createElement('script');
    s.src = key.replace(/\.json$/i, '.js');
    s.onload = () => {
      const d = window.__TETOTE_CHART_CACHE__[key];
      s.remove();
      if (d) apply(d);
      else setStatus(`加载失败：${ref.id} 未找到数据脚本`);
    };
    s.onerror = () => { s.remove(); setStatus(`加载失败：${ref.id}`); };
    document.head.appendChild(s);
  }
  function loadChartRef(ref) {
    const seq = ++state.loadSeq;
    const apply = (d) => {
      if (seq !== state.loadSeq || !d) return;
      const c = {
        id: ref.id, title: ref.title, artist: ref.artist, song: ref.song,
        difficulty: ref.difficulty, level: ref.level,
        markers: d.markers || [], events: d.events || [], tempo: d.tempo || [],
        music: ref.music || null, jacket: ref.jacket || null,
        _refIndex: allCharts.indexOf(ref),
      };
      charts.push(c);
      state.chartIndex = charts.length - 1;
      $('songFilter').value = '';
      setChart(state.chartIndex); // also rebuilds + syncs both selectors
      setStatus(`已加载 ${ref.id} (${c.markers.length} 音符)`);
    };
    if (window.__TETOTE_CHART_CACHE__[ref.path]) apply(window.__TETOTE_CHART_CACHE__[ref.path]);
    else if (location.protocol === 'file:') loadChartViaScript(ref, apply);
    else fetch(ref.path).then(r => r.json()).then(apply)
         .catch(() => loadChartViaScript(ref, apply));
  }
  function onChartSelect(e) {
    // 切歌时优先选「这首歌上次编辑的难度」，否则选一个它已有的难度；
    // 都不存在时才沿用当前 key（这时 openSongAtDiff 会提示是否新建）。
    const v = e.target.value;
    openSongAtDiff(v, pickDiffForSong(v, state.diffKey));
  }
  function onDiffSelect(e) {
    openSongAtDiff(state.songValue, Number(e.target.value) || 0);
  }
  // Select <song> at <key>, creating the difficulty on demand. This is the
  // single entry point for both dropdowns so they never disagree.
  async function openSongAtDiff(v, key) {
    if (!v) return;
    state.songValue = v;
    state.diffKey = key;
    if (v.startsWith('custom:')) {
      const folder = v.slice(7);
      const s = customSongByFolder(folder);
      if (!s) return;
      const name = customChartName(s, key);
      if (!customHasChart(s, key)) { promptCreateDifficulty(v, key); return; }
      const idx = loadedCustomIdx(folder, name);
      if (idx >= 0) setChart(idx); else await loadCustomChart(folder, name);
    } else if (v.startsWith('lib:')) {
      const ref = libRefFor(v.slice(4), key);
      if (!ref) { promptCreateDifficulty(v, key); return; }
      const idx = loadedLibIdx(allCharts.indexOf(ref));
      if (idx >= 0) setChart(idx); else loadChartRef(ref);
    } else if (v.startsWith('imp:')) {
      setChart(Number(v.slice(4)));
    }
  }
  function promptCreateDifficulty(v, key) {
    const meta = songMeta(v) || {};
    const d = Number(key) || 0;
    const level = (meta.custom && (meta.song.levels || {})[d]) || 1;
    showModal('该难度还不存在', `
      <p>「${esc(meta.title || meta.id || v)}」当前没有 <b>${DIFF_NAMES[d]}</b> 难度谱面。<br>
      是否新建这个难度并直接进入编辑？新建后会刷新谱面数据。</p>
      <div class="form-row"><label>等级</label><input type="number" id="ndLevel" value="${level}" min="1" max="50"></div>
    `, [
      { label: '新建并编辑', cls: 'primary', fn: () => createDifficulty(v, d, Number($('ndLevel').value) || 1) },
      { label: '取消', fn: restoreSelectors },
    ]);
  }
  // Revert both dropdowns to the chart that is actually open (used when the
  // user declines to create a missing difficulty).
  function restoreSelectors() {
    const c = chart();
    state.songValue = songValueOf(c);
    state.diffKey = diffIndexOf(c);
    rebuildChartOptions();
    syncSelectors();
    closeModal();
  }
  async function createDifficulty(v, key, level) {
    const meta = songMeta(v);
    if (!meta) return;
    const bpm = Number(meta.bpm) || 120;
    const name = DIFF_NAMES[key];
    try {
      let nextValue = v;
      if (meta.custom) {
        const s = meta.song;
        const doc = blankChartDoc(bpm);
        const r = await api('/api/song/difficulty', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            folder: s.folder, key: String(key), name, level,
            chart: `${s.id || s.folder}_${key}.json`, doc,
          }),
        });
        if (r && r.folder) nextValue = 'custom:' + r.folder;
      } else {
        // Official song: derive an editable copy in songs/ so the new
        // difficulty uses the same music/cover and can be saved locally.
        const lib = library[meta.id] || {};
        const r = await api('/api/song/derive', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            song: meta.id, sourceFolder: lib.folder, key: String(key), name, level,
            title: meta.title, artist: meta.artist, bpm,
            template: lib.template || 'M115', motion: lib.motion || '',
            doc: blankChartDoc(bpm),
          }),
        });
        nextValue = 'custom:' + r.folder;
      }
      closeModal();
      await loadCustomSongs();
      setStatus(`已新建 ${name} 难度（Lv${level}），刷新谱面数据中…`);
      await openSongAtDiff(nextValue, key);
    } catch (e) {
      setStatus('新建难度失败：' + e.message);
    }
  }
  function setChart(i) {
    const c = charts[i] || {};
    state.chartIndex = i;
    state.time = c.markers && c.markers.length ? Math.max(0, c.markers[0].t - 1.2) : 0;
    state.selected = null; state.hover = null; state.undo = []; state.redo = '';
    state.traceSel = -1; state.curveA = -1; state.curveB = -1; state.curvePreview = null; renderTraceEditor();
    state.audioOffset = Number(c.audioOffset) || 0;
    if ($('audioOffset')) $('audioOffset').value = String(state.audioOffset);
    state.dragging = null; state.dragMode = null; state.dragAlign = null; state.dragNoteStart = null;
    state.playing = false; state.lastTs = 0; $('playBtn').textContent = '播放';
    state.tlView = 0; ensureView(state.time);
    refreshStats(); syncSeek(); updateDetail(null); updateCover(); refreshBarInfo();
    // song and difficulty are independent selectors; keep both in sync
    state.songValue = songValueOf(c);
    state.diffKey = diffIndexOf(c);
    // 记住这首歌这次打开的是哪个难度，下次切回来优先回到它。
    rememberDiff(state.songValue, state.diffKey);
    rebuildChartOptions();
    syncSelectors();
    // selecting a chart immediately loads the song stored in its folder
    ensureAudio();
    if (!state.audio.paused) state.audio.pause();
    loadMusicForChart();
    if (c._customFolder) ensureCustomWaveform(c);
    if (state.video) { state.video.pause(); seekVideo(); }
  }
  function setTool(name) {
    state.tool = name;
    ['Select', 'Add', 'Erase'].forEach(t => $('tool' + t).classList.toggle('active', t.toLowerCase() === name));
  }
  function togglePlay() {
    state.playing = !state.playing;
    $('playBtn').textContent = state.playing ? '暂停' : '播放';
    state.lastTs = 0;
    state.dragging = null; state.dragMode = null; state.dragAlign = null; state.dragNoteStart = null; state.hover = null;
    if (state.playing) {
      if (!state.audio) initAudio();
      syncMusic(); seekMusic(); seekVideo(); syncVideo();
    } else {
      if (state.audio) state.audio.pause();
      if (state.video) state.video.pause();
    }
  }
  function initControls() {
    buildLibraryOptions();
    const songsRootBtn = $('songsRootBtn');
    if (songsRootBtn) songsRootBtn.addEventListener('click', pickSongsRoot);
    const needRootPick = $('needRootPick');
    if (needRootPick) needRootPick.addEventListener('click',
      () => state.wrongRoot ? switchToSuggested() : pickSongsRoot());
    Object.keys(COLOR_SETS).forEach(k => {
      const o = document.createElement('option');
      o.value = k; o.textContent = `${k} (${COLOR_SETS[k][0]}/${COLOR_SETS[k][1]})`;
      $('colorSel').appendChild(o);
    });
    Object.entries(TYPES).forEach(([v, n]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = `${v} ${n}`;
      $('typeSel').appendChild(o); $('pType').appendChild(o.cloneNode(true));
    });
    for (let i = 0; i < 11; i++) {
      const o = document.createElement('option'); o.value = String(i); o.textContent = `Track ${i}`;
      $('trackSel').appendChild(o);
    }
    Object.entries(TYPES).forEach(([v, n]) => {
      const s = document.createElement('span');
      s.dataset.v = v;
      s.title = `添加 ${v} ${n}`;
      s.innerHTML = `<i style="background:${TYPE_COLOR[v]}"></i>${n}`;
      s.onclick = () => {
        setNewType(v);
        // 模型手部放置模式：点类型就是“在这里落一个音符”，不再需要再点舞台。
        if (state.modelPlace) { placeAtHand(); return; }
        setTool('add');
      };
      $('legend').appendChild(s);
    });
    setNewType(state.newType); // 高亮当前音符类型（默认 0）
    $('chartSel').addEventListener('change', onChartSelect);
    $('diffSel').addEventListener('change', onDiffSelect);
    if ($('delDiffBtn')) $('delDiffBtn').addEventListener('click', deleteCurrentDifficulty);
    if ($('curveAmount')) $('curveAmount').addEventListener('input', e => {
      if ($('curveVal')) $('curveVal').textContent = e.target.value;
      // Live preview: the bend is drawn on the stage immediately, but the note
      // data only changes when「两点曲线化」is clicked.
      const m = state.selected;
      if (isTrace(m) && state.curveA >= 0 && state.curveB >= 0 && state.curveA !== state.curveB) {
        // Must use the SAME conversion as armCurvePreview()/makeCurve(), otherwise
        // the live preview freezes at ±100 while the slider (and the committed
        // bend) keeps going to ±300 — the bend looks like it stops moving.
        state.curvePreview = clampCurveAmt((Number(e.target.value) || 0) / 100);
      }
    });
    if ($('curveMakeBtn')) $('curveMakeBtn').addEventListener('click', makeCurve);
    // 中继点贴线：常驻按钮（只要选中轨迹就看得见），开/关状态记在本地
    try { state.curveLock = localStorage.getItem(CURVE_LOCK_KEY) === '1'; } catch (e) {}
    syncCurveLockBtn();
    if ($('curveLockBtn')) $('curveLockBtn').addEventListener('click', () => {
      state.curveLock = !state.curveLock;
      try { localStorage.setItem(CURVE_LOCK_KEY, state.curveLock ? '1' : '0'); } catch (err) {}
      syncCurveLockBtn();
      const hasBend = !!(state.selected && Array.isArray(state.selected.cv) && state.selected.cv.length);
      setStatus(!state.curveLock
        ? '中继点贴线：关 —— 拖动中继点会把它移出曲线（该段变成折线）'
        : (hasBend
          ? '中继点贴线：开 —— 拖动已曲线化那一段的中继点，只会贴着曲线滑动'
          : '中继点贴线：开 —— 这条轨迹还没有曲线段，先用「两点曲线化」记录一段弯曲'));
    });
    $('songFilter').addEventListener('input', rebuildChartOptions);
    $('colorSel').addEventListener('change', e => { state.colorSet = e.target.value; state.images = {}; });
    $('speedSel').addEventListener('change', e => {
      state.speed = Number(e.target.value) || 1;
      if (state.audio) state.audio.playbackRate = state.speed;
      if (state.video) state.video.playbackRate = state.speed;
    });
    $('flowSel').addEventListener('change', e => {
      const v = e.target.value;
      state.leadBeats = v[0] === 'b' ? (Number(v.slice(1)) || 5) : 5 * (Number(v) || 1);
    });
    $('tlZoom').addEventListener('change', e => {
      state.tlZoom = Math.max(1, Number(e.target.value) || 1);
      state.tlView = 0; ensureView(state.time); syncSeek();
    });
    $('typeSel').addEventListener('change', e => { state.newType = Number(e.target.value); });
    // 左右手改为两个按钮；syncHandButtons 统一刷新选中态（点击与 Tab 都调用）
    function syncHandButtons() {
      const left = $('handLeft'), right = $('handRight');
      if (left) left.classList.toggle('active', state.newHand === 0);
      if (right) right.classList.toggle('active', state.newHand === 1);
    }
    const handLeftBtn = $('handLeft'), handRightBtn = $('handRight');
    if (handLeftBtn) handLeftBtn.onclick = () => { state.newHand = 0; syncHandButtons(); drawStage(); setStatus('添加手别：玩家左手'); };
    if (handRightBtn) handRightBtn.onclick = () => { state.newHand = 1; syncHandButtons(); drawStage(); setStatus('添加手别：玩家右手'); };
    syncHandButtons();
    // ---- 模型手部放置：开关 + 偏移 / 采样步长（本地偏好，不进谱面） ----
    try { state.modelPlace = localStorage.getItem(MODEL_PLACE_KEY) === '1'; } catch (e) {}
    try {
      const off = JSON.parse(localStorage.getItem(HAND_OFF_KEY) || '{}');
      if (Number.isFinite(Number(off && off.x))) state.handOffX = Number(off.x);
      if (Number.isFinite(Number(off && off.y))) state.handOffY = Number(off.y);
      if (Number.isFinite(Number(off && off.step)) && Number(off.step) > 0) state.handStep = Number(off.step);
    } catch (e) {}
    if ($('handOffX')) $('handOffX').value = String(state.handOffX);
    if ($('handOffY')) $('handOffY').value = String(state.handOffY);
    if ($('handStep')) $('handStep').value = state.handStep.toFixed(3);
    syncModelPlaceUI();
    if ($('modelPlaceBtn')) $('modelPlaceBtn').addEventListener('click', () => {
      state.modelPlace = !state.modelPlace;
      try { localStorage.setItem(MODEL_PLACE_KEY, state.modelPlace ? '1' : '0'); } catch (e) {}
      syncModelPlaceUI();
      drawStage();
      if (!state.modelPlace) { setStatus('模型手部放置：关 —— 点音符类型只选用类型，再点舞台放置'); return; }
      const r = handPointAt(state.newHand, state.time);
      setStatus(r.ok
        ? `模型手部放置：开（玩家${state.newHand ? '右' : '左'}手 → 当前落在模型${modelHandText(r.modelHand)}上）—— 点音符类型即以准星位置落音符；`
          + `谱面手别按「玩家的手」记${faceHint()}`
        : handReasonText(r.reason), !r.ok);
    });
    const saveHandOff = () => {
      state.handOffX = Number($('handOffX') && $('handOffX').value) || 0;
      state.handOffY = Number($('handOffY') && $('handOffY').value) || 0;
      const st = Number($('handStep') && $('handStep').value);
      if (Number.isFinite(st) && st > 0) state.handStep = Math.max(0.005, Math.min(0.2, st));
      if ($('handStep')) $('handStep').value = state.handStep.toFixed(3);
      try {
        localStorage.setItem(HAND_OFF_KEY,
          JSON.stringify({ x: state.handOffX, y: state.handOffY, step: state.handStep }));
      } catch (e) {}
      drawStage();
    };
    ['handOffX', 'handOffY', 'handStep'].forEach(id => {
      const inp = $(id);
      if (inp) inp.addEventListener('change', saveHandOff);
    });
    $('trackSel').addEventListener('change', e => { state.newTrack = Number(e.target.value); });
    $('snapOn').addEventListener('change', e => { state.snap = e.target.checked; });
    $('snapDiv').addEventListener('change', e => {
      state.snapDiv = Number(e.target.value) || 8;
      refreshBarInfo();
      setStatus(`小节 ${e.target.selectedOptions[0].textContent} · 吸附 ${((60 / bpmAt(state.time)) * snapStepBeats()).toFixed(3)}s（时间轴小节线已更新）`);
    });
    $('showGrid').addEventListener('change', e => { state.showGrid = e.target.checked; });
    $('waveform').addEventListener('change', e => { state.showWave = e.target.checked; });
    $('triggerModeBtn').onclick = () => {
      state.triggerMode = !state.triggerMode;
      $('triggerModeBtn').classList.toggle('active', state.triggerMode);
      $('triggerModeBtn').textContent = state.triggerMode ? '● 触发核对（开）' : '● 触发时刻核对';
      setStatus(state.triggerMode
        ? '触发核对：只显示此刻触发的音符与轨迹，无下落/渐变；可用左右方向键逐帧核对'
        : '已退出触发核对，恢复正常预览');
    };
    // Viewport mode: switch editor stage between 9:16 portrait and 16:9 wide.
    // Note x is normalized +/-0.5 in both modes, so widening the stage simply
    // spreads notes over a wider area - identical to the game's 16:9 mode.
    const VIEW_KEY = 'tetote.viewMode';
    function applyViewMode(mode) {
      state.viewMode = mode;
      const wrap = $('stageWrap');
      const btn = $('viewModeBtn');
      const label = $('stageRatioLabel');
      if (wrap) wrap.classList.toggle('wide', mode === '16:9');
      if (btn) btn.textContent = mode === '16:9'
        ? '▭ 16:9 宽屏（点击切回 9:16）'
        : '▭ 9:16 竖屏（点击切 16:9 宽屏）';
      if (label) label.textContent = mode === '16:9' ? '16:9 宽屏舞台' : '9:16 舞台';
      // Height-reference plate follows the mode: the bundled 9:16 shot no longer
      // lines up with a 16:9 stage, so wide mode uses its own 1920x1080 capture.
      const ref = $('refImage');
      if (ref) {
        const want = mode === '16:9' ? 'ref_height_wide.jpg' : 'ref_height.jpg';
        const cur = (ref.getAttribute('src') || '').split('?')[0];
        if (cur !== want) ref.src = want;
      }
      try { localStorage.setItem(VIEW_KEY, mode); } catch (e) {}
    }
    if ($('viewModeBtn')) {
      $('viewModeBtn').onclick = () => {
        const next = state.viewMode === '16:9' ? '9:16' : '16:9';
        applyViewMode(next);
        setStatus(next === '16:9'
          ? '16:9 宽屏：超出原竖屏的左右区域也可放 note；游戏中按 F1 切到 16:9 游玩'
          : '9:16 竖屏舞台');
        // stage size changed: redraw notes and let the VRM renderer re-fit
        requestAnimationFrame(() => { if (typeof drawStage === 'function') drawStage(); });
      };
      let savedView = '9:16';
      try { savedView = localStorage.getItem(VIEW_KEY) || '9:16'; } catch (e) {}
      // ?view=16:9 forces the wide stage (handy for screenshots / sharing a link
      // that opens straight into the wide layout).
      try {
        const q = new URLSearchParams(location.search).get('view');
        if (q === '16:9' || q === '9:16') savedView = q;
      } catch (e) {}
      applyViewMode(savedView === '16:9' ? '16:9' : '9:16');
    }
    $('toolSelect').onclick = () => setTool('select');
    $('toolAdd').onclick = () => setTool('add');
    $('toolErase').onclick = () => setTool('erase');
    if ($('settingsBtn')) $('settingsBtn').onclick = renderSettings;
    if ($('addAtCursor')) $('addAtCursor').onclick = () => addMarker(state.time, 0, 0);
    $('deleteBtn').onclick = () => deleteMarker(state.selected);
    $('copyBtn').onclick = () => copySelected(false);
    $('cutBtn').onclick = () => copySelected(true);
    $('pasteBtn').onclick = pasteClipboard;
    $('mirrorBtn').onclick = mirrorSelected;
    if ($('dupeBtn')) $('dupeBtn').onclick = duplicateMarker;
    // 属性面板改动即时生效，无需再点“应用”
    ['pType', 'pTime', 'pLen', 'pTrack', 'pHand', 'pX', 'pY', 'pDir', 'pRad'].forEach(id => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => { if (state.selected) applyProps(); });
    });
    $('traceAddBtn').onclick = addTracePoint;
    $('traceDelBtn').onclick = () => deleteTracePoint(state.traceSel);
    $('traceSetBtn').onclick = setSelectedTimeToCursor;
    $('traceAddRelayBtn').onclick = addRelayPoint;
    $('traceFillBtn').onclick = () => fillTracePoints();
    if ($('traceSmoothBtn')) $('traceSmoothBtn').onclick = optimizeTraceCurve;
    if ($('traceStraightBtn')) $('traceStraightBtn').onclick = () => setHoldEndTime(true);
    if ($('traceClearRelayBtn')) $('traceClearRelayBtn').onclick = clearAllRelayPoints;
    $('holdEndBtn').onclick = (e) => setHoldEndTime(modifierHeld(e, hotkeys.straightMod));
    $('audioOffsetApply').onclick = applyAudioOffset;
    $('audioOffset').addEventListener('keydown', e => { if (e.key === 'Enter') applyAudioOffset(); });
    $('undoBtn').onclick = undo;
    $('redoBtn').onclick = redo;
    $('exportBtn').onclick = exportJSON;
    $('newSongBtn').onclick = () => { if (!guardSongsRoot()) return; confirmUnsaved(openNewSongDialog); };
    if ($('motionBtn')) $('motionBtn').onclick = openMotionDialog;
    if ($('songCfgBtn')) $('songCfgBtn').onclick = openSongSettings;
    $('saveBtn').onclick = () => { if (!guardSongsRoot()) return; saveSong(); };
    bindEditable('sTitle', 'title');
    bindEditable('sArtist', 'artist');
    bindEditable('sBpm', 'bpm');
    bindEditable('sLevel', 'level');
    bindCoverPicker();
    $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
    $('importChartBtn').onclick = () => $('chartFile').click();
    $('chartFile').addEventListener('change', e => { importCharts(e.target.files); e.target.value = ''; });
    $('importMusicBtn').onclick = () => { if (!guardSongsRoot()) return; $('musicFile').click(); };
    $('musicFile').addEventListener('change', e => { if (e.target.files[0]) chooseSongMusic(e.target.files[0]); e.target.value = ''; });
    $('importVideoBtn').onclick = () => $('videoFile').click();
    $('videoFile').addEventListener('change', e => {
      if (e.target.files[0]) importVideo(e.target.files[0]);
      e.target.value = '';
    });
    const bindVideo = (id, key) => {
      $(id).addEventListener('input', e => { state[key] = Number(e.target.value); applyVideoTransform(); });
    };
    bindVideo('videoScale', 'videoScale');
    bindVideo('videoX', 'videoX');
    bindVideo('videoY', 'videoY');
    bindVideo('videoOpacity', 'videoOpacity');
    const setDelay = (val) => {
      const d = Math.max(-600, Math.min(600, Number(val) || 0));
      state.videoDelay = d;
      $('videoDelay').value = String(Math.max(-60, Math.min(60, d)));
      $('videoDelayNum').value = d.toFixed(2);
      seekVideo();
    };
    $('videoDelay').addEventListener('input', e => setDelay(e.target.value));
    $('videoDelayNum').addEventListener('change', e => setDelay(e.target.value));
    $('videoMute').addEventListener('change', syncVideo);
    $('videoReset').onclick = () => {
      state.videoScale = 1; state.videoX = 0; state.videoY = 0; state.videoOpacity = 1;
      state.videoDelay = 0;
      $('videoScale').value = '1'; $('videoX').value = '0';
      $('videoY').value = '0'; $('videoOpacity').value = '1';
      $('videoDelay').value = '0'; $('videoDelayNum').value = '0.00';
      applyVideoTransform(); seekVideo();
    };

    // Model-height reference image: toggle + opacity, persisted per browser.
    // Pure preview aid, so it is deliberately NOT written to info.json and
    // never reaches the game.
    const REF_KEY = 'tetote_ref_overlay';
    let refCfg = { show: false, opacity: 0.5 };
    try { Object.assign(refCfg, JSON.parse(localStorage.getItem(REF_KEY) || '{}')); } catch (e) {}
    const applyRefOverlay = () => {
      const img = $('refImage');
      if (!img) return;
      img.style.display = refCfg.show ? 'block' : 'none';
      img.style.opacity = String(refCfg.opacity);
      const btn = $('refToggleBtn');
      if (btn) {
        btn.classList.toggle('active', !!refCfg.show);
        btn.textContent = refCfg.show ? '隐藏参考图' : '显示参考图';
      }
      const bar = $('refControls');
      if (bar) bar.classList.toggle('off', !refCfg.show);
      if ($('refOpacity')) $('refOpacity').value = String(refCfg.opacity);
      if ($('refOpacityNum')) $('refOpacityNum').textContent = Number(refCfg.opacity).toFixed(2);
      try { localStorage.setItem(REF_KEY, JSON.stringify(refCfg)); } catch (e) {}
    };
    $('refToggleBtn')?.addEventListener('click', () => {
      refCfg.show = !refCfg.show;
      applyRefOverlay();
      setStatus(refCfg.show ? '已显示模型高度参考图' : '已隐藏模型高度参考图');
    });
    $('refOpacity')?.addEventListener('input', e => {
      refCfg.opacity = Math.max(0, Math.min(1, Number(e.target.value)));
      applyRefOverlay();
    });
    applyRefOverlay();

    $('playBtn').onclick = togglePlay;
    const seekTo = (t) => {
      state.time = Math.max(0, Math.min(duration(), t));
      ensureView(state.time); syncSeek(); seekMusic(); seekVideo();
    };
    $('seek').addEventListener('input', e => seekTo(Number(e.target.value)));
    // 预览曲区滚动鼠标滚轮 = 按当前小节移动时间轴
    const stageWrapEl = $('stageWrap');
    if (stageWrapEl) stageWrapEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const dir = e.deltaY > 0 ? 1 : -1;
      seekTo(state.time + dir * snapStepBeatsSec());
    }, { passive: false });
    $('stepBack').onclick = () => seekTo(state.time - 1);
    $('stepFwd').onclick = () => seekTo(state.time + 1);
    $('resetBtn').onclick = () => seekTo(0);
    $('musicOn').addEventListener('change', syncMusic);
    $('volume').addEventListener('input', syncMusic);
    window.addEventListener('keydown', (e) => {
      // 快捷键捕获模式（设置面板里按键录入）优先处理
      if (captureHotkey) {
        e.preventDefault();
        const key = normalizeHotkey(e);
        if (key) { captureHotkey(key); captureHotkey = null; renderSettings(); }
        return;
      }
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteMarker(state.selected); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') { e.preventDefault(); copySelected(false); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') { e.preventDefault(); copySelected(true); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteClipboard(); }
      // 快速切换添加音符的左手 / 右手（默认 Tab，可在设置里改）
      else if (matchesHotkey(e, hotkeys.hand)) {
        e.preventDefault();
        state.newHand = state.newHand ? 0 : 1;
        syncHandButtons();
        setStatus(`添加手别：玩家${state.newHand ? '右' : '左'}手`);
      }
      else if (matchesHotkey(e, hotkeys.mirror)) { e.preventDefault(); mirrorSelected(); }
      else if (matchesHotkey(e, hotkeys.cycleType)) { e.preventDefault(); cycleNoteType(); }
      // 模型手部放置：F 直接按当前播放头 + 当前手别落一个音符（和点类型按钮一样）。
      else if (matchesHotkey(e, hotkeys.placeHand)) {
        e.preventDefault();
        if (state.modelPlace) placeAtHand();
        else setStatus('按 F 快速落音符需要先开启「模型手部放置」模式', true);
      }
      // E 把播放头设为当前音符的结束时间（Hold 记时长，Trace 沿手部轨迹采样）。
      // 按住直线修饰键（默认 Ctrl）时改为首尾两点直接连线。
      else if (matchesModifiedHotkey(e, hotkeys.setEnd, hotkeys.straightMod)) {
        e.preventDefault(); setHoldEndTime(true);
      }
      else if (matchesHotkey(e, hotkeys.setEnd)) { e.preventDefault(); setHoldEndTime(false); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        // 左右键按当前选择的小节（吸附步长对应的秒数）移动时间轴；触发核对模式仍逐帧。
        const step = state.triggerMode ? FRAME_STEP : snapStepBeatsSec();
        const delta = (e.key === 'ArrowRight' ? 1 : -1) * step;
        seekTo(state.time + delta);
      }
      else {
        // 音符类型快捷键：按下已绑定的键即选用该类型（默认数字 0-9）。
        const hit = typeHotkeyMatch(e);
        if (hit !== null) {
          setNewType(hit);
          // 模型手部放置 + 开关打开：按类型键就等于点类型按钮，立刻落音符。
          if (hotkeys.typeKeyPlace && state.modelPlace) placeAtHand();
          else setStatus(`添加音符类型：${TYPES[hit]}`);
        }
      }
    });
    window.addEventListener('resize', () => { drawStage(); drawTimeline(); });
  }

  // ---------- main loop ----------
  // Always reschedule: a single bad marker must not kill rendering forever.
  function frame(ts) {
    try {
      if (state.playing) {
        if (!state.lastTs) state.lastTs = ts;
        const dt = Math.min(0.1, (ts - state.lastTs) / 1000);
        state.lastTs = ts;
        const prev = state.time;
        state.time += dt * state.speed;
        for (const m of markers()) if (m.t > prev && m.t <= state.time) playSE(m);
        if (state.playing && state.audio) {
          const a = state.audio;
          a.playbackRate = state.speed;
          const d = musicDuration();
          if (a.paused && !a.ended && $('musicOn').checked) a.play().catch(() => {});
          const want = clampMusicTime(state.time - state.audioOffset);
          if (d && !a.ended && Math.abs(a.currentTime - want) > 0.4) {
            try { a.currentTime = want; } catch (e) {}
          }
        }
        if (state.playing && state.video && isFinite(state.video.duration)) {
          const v = state.video;
          v.playbackRate = state.speed;
          if (v.paused) v.play().catch(() => {});
          const target = clampVideoTime(v, videoTime());
          if (Math.abs(v.currentTime - target) > 0.5) {
            try { v.currentTime = target; } catch (e) {}
          }
        }
        if (state.time >= duration()) {
          state.time = duration(); state.playing = false; $('playBtn').textContent = '播放';
          if (state.audio) state.audio.pause();
        }
        ensureView(state.time);
        syncSeek();
      } else state.lastTs = 0;
      drawStage(); drawTimeline();
    } catch (err) {
      console.error('[Tetote] render error', err);
      setStatus(`渲染异常：${(err && err.message) || err}`);
      state.playing = false; $('playBtn').textContent = '播放';
    } finally {
      requestAnimationFrame(frame);
    }
  }

  initControls();
  detectApi(); // enables custom-song list, new-song dialog and save button
  const params = new URLSearchParams(location.search);
  if (state.libraryMode && allCharts.length) {
    // Open straight into the full library — the first chart (or ?chart=N).
    const idx = params.has('chart')
      ? Math.max(0, Math.min(allCharts.length - 1, Number(params.get('chart')) || 0))
      : Math.max(0, allCharts.findIndex(r =>
          r.song !== 'MISC' && !String(r.path || '').startsWith('unpacked_songs/_')));
    loadChartRef(allCharts[idx]);
  } else if (charts.length) {
    const initial = Math.max(0, Math.min(charts.length - 1, Number(params.get('chart')) || 0));
    setChart(initial);
  } else $('sTitle').textContent = '未找到谱面数据（可用「导入谱面」加载）';
  if (params.has('t')) {
    state.time = Math.max(0, Math.min(duration(), Number(params.get('t')) || 0));
    syncSeek();
  }
  requestAnimationFrame(frame);

  // Small read-only bridge for the optional VRM preview module. The editor's
  // own state stays private; this only lets the preview follow the playhead
  // and write its tuning parameters into the current song's info.json.
  window.TETOTE_PREVIEW_API = {
    state: () => ({
      folder: chart()._customFolder || '',
      info: chart()._customInfo || {},
      time: state.time,
      playing: state.playing,
    }),
    api, markDirty, setStatus,
    // 手动工具：一次把本谱面所有音符的手别取反（可撤销）。切换「动作左右镜像」时
    // **不会**再自动调用它——谱面里的 handLR 记的是「玩家要用的那只手」，镜像只
    // 改变模型用哪只手演，玩家那只手不变，所以音符数据不该跟着翻。
    // 只有旧版本（按模型关节记的谱面）需要手动翻一次时才用得上。
    swapHands: () => {
      const c = chart();
      const list = (c && Array.isArray(c.markers)) ? c.markers : [];
      const targets = list.filter(m => m && (m.h === 0 || m.h === 1));
      if (!targets.length) return 0;
      snapshot();
      targets.forEach(m => { m.h = m.h ? 0 : 1; });
      if (state.selected && state.selected.h !== undefined) {
        $('pHand').value = String(state.selected.h || 0);
      }
      refreshStats(); updateDetail(state.selected);
      drawStage(); drawTimeline();
      return targets.length;
    },
    saveInfo: async (info) => {
      const folder = chart()._customFolder;
      if (!folder) return false;
      await api('/api/song/save', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, info }) });
      charts.forEach(x => {
        if (x._customFolder === folder && x._customInfo) Object.assign(x._customInfo, info);
      });
      if (chart()._customInfo) Object.assign(chart()._customInfo, info);
      await refreshCustomInfo();
      return true;
    },
  };
  // Opt-in debug handle (?debug=1) for scripted checks; inert in normal use.
  if (/[?&]debug=1\b/.test(location.search))
    window.TETOTE_DEBUG = {
      state, chart, markers: () => markers(), ensureTf, selectMarker, sprite,
      traceSegments: (m) => traceSegments(m), addMarker, setChart, duration,
      charts: () => charts, musicDuration, musicCandidates, saveSong,
      bendAt, projectOnBend, stageX, stageY, setStage,
      placeAtHand, sampleTraceFromHand, handPointAt, syncModelPlaceUI,
      loadCustomChart, loadCustomSongs,
      redraw: () => { drawStage(); drawTimeline(); },
    };
})();
