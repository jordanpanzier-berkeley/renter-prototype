/*
 * Homi demo reel.
 *
 * Plays screen recordings of the prototype ("scenes", see scenes.json) inside a
 * phone frame on a 1920 × 1080 canvas, with:
 *   - speed: each scene's own speed, faster/slower time ranges, and a global
 *     speed you change while presenting;
 *   - holds: the recording freezes for a few seconds at a set time;
 *   - annotations: an olive dot on the phone screen, a line out of the phone,
 *     and a tag styled like the Homi stickers (icon + text, or text only);
 *   - reels: several scenes played one after another as one video;
 *   - export: the reel recorded from the canvas into a video file.
 *
 * URL options:  ?reel=<name>   ?scenes=a,b,c   ?loop   ?edit (shows time, click to get a point)
 *               ?live=<name>  the real, clickable prototype in the phone, with
 *                             the annotations of scenes.json "live" on top
 * Keys: Space play/pause · R replay · ←/→ scenes · −/+ speed · F full screen · H controls · M sound · Esc stop export
 */
(() => {
  'use strict';

  const W = 1920;
  const H = 1080;
  const COLOR = {
    cream: '#f5f1e8',
    ink: '#22251b',
    olive: '#C4BF34',
    pill: '#FFE0DA',
    pillText: '#FF3319',
  };
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
  const FONT = '"Outfit", sans-serif';
  const FADE_MS = 300;

  const params = new URLSearchParams(location.search);
  const EDIT = params.has('edit');
  let looping = params.has('loop'); // ?loop: play the reel over and over
  const $ = (s) => document.querySelector(s);
  const canvas = $('#stage');
  let ctx = canvas.getContext('2d');
  const LIVE = params.get('live');

  let data = null;
  let reelName = 'demo';
  let list = []; // scenes in play order
  const videos = new Map(); // scene id -> <video>
  const icons = new Map(); // icon name -> Image

  let idx = 0;
  let scene = null;
  let video = null;
  let playing = false;
  let speedIndex = SPEEDS.indexOf(1);
  let muted = true;
  let switching = false;
  let hold = null; // { until, remaining }
  let holdsDone = new Set();
  let fade = null; // { dir: 'in' | 'out', start }
  let finished = false;
  const annState = new Map(); // annotation index -> { on, ts }
  let geom = null; // last drawn phone screen rectangle
  let exportJob = null;

  // ───────────────────────── setup ─────────────────────────

  async function init() {
    if (EDIT) document.body.classList.add('edit');
    try {
      data = await (await fetch('scenes.json', { cache: 'no-store' })).json();
    } catch (e) {
      toast('Could not read scenes.json');
      return;
    }
    if (LIVE) return initLive();
    const reel = params.get('reel');
    const custom = params.get('scenes');
    let ids;
    if (custom) {
      ids = custom.split(',').map((s) => s.trim()).filter(Boolean);
      reelName = 'custom';
    } else if (reel && data.reels && data.reels[reel]) {
      ids = data.reels[reel];
      reelName = reel;
    } else {
      reelName = data.defaultReel || 'demo';
      ids = (data.reels && data.reels[reelName]) || Object.keys(data.scenes);
      if (reel) toast(`No reel called “${reel}”; playing “${reelName}”`);
    }
    const missing = ids.filter((id) => !data.scenes[id]);
    if (missing.length) toast(`Not in scenes.json: ${missing.join(', ')}`);
    list = ids.filter((id) => data.scenes[id]).map((id) => ({ id, ...data.scenes[id] }));
    if (!list.length) {
      toast('No scenes to play');
      return;
    }

    try {
      await document.fonts.load(`600 30px ${FONT}`);
    } catch (e) {
      /* falls back to sans-serif */
    }
    await Promise.all(list.flatMap((s) => (s.annotations || []).filter((a) => a.icon).map((a) => loadIcon(a.icon))));
    for (const s of list) videos.set(s.id, makeVideo(s));
    await Promise.all(list.map((s) => metadata(videos.get(s.id))));
    for (const s of list) {
      const v = videos.get(s.id);
      s.start = s.start || 0;
      s.end = Math.min(s.end ?? v.duration, v.duration);
    }
    drawMarks();
    await enterScene(0, false);
    $('#start').hidden = false;
    requestAnimationFrame(loop);
    // ?loop starts on its own (the videos are muted, so browsers allow it).
    if (looping) play();
  }

  function makeVideo(s) {
    const v = document.createElement('video');
    v.src = s.video;
    v.muted = muted;
    v.playsInline = true;
    v.preload = 'auto';
    return v;
  }

  function metadata(v) {
    return new Promise((resolve) => {
      if (v.readyState >= 1) return resolve();
      v.addEventListener('loadedmetadata', () => resolve(), { once: true });
      v.addEventListener('error', () => {
        toast(`Could not load ${v.getAttribute('src')}`);
        resolve();
      }, { once: true });
    });
  }

  function seek(v, time) {
    return new Promise((resolve) => {
      if (Math.abs(v.currentTime - time) < 0.01 && v.readyState >= 2) return resolve();
      const done = () => resolve();
      v.addEventListener('seeked', done, { once: true });
      setTimeout(done, 1500);
      v.currentTime = time;
    });
  }

  function loadIcon(name) {
    if (icons.has(name)) return Promise.resolve();
    const img = new Image();
    icons.set(name, img);
    const src = /[/.]/.test(name) ? name : `assets/icons/${name}.svg`;
    return new Promise((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => {
        toast(`No icon “${name}”`);
        icons.delete(name);
        resolve();
      };
      img.src = src;
    });
  }

  // ───────────────────────── playback ─────────────────────────

  // Times in scenes.json (annotations, holds, faster/slower parts) are the
  // recording's own clock, as QuickTime shows it, not counted from `start`.
  const sceneTime = () => (video ? video.currentTime : 0);
  const sceneLength = (s) => s.end - s.start;

  async function enterScene(i, autoplay) {
    if (video) video.pause();
    idx = Math.max(0, Math.min(i, list.length - 1));
    scene = list[idx];
    video = videos.get(scene.id);
    hold = null;
    holdsDone = new Set();
    annState.clear();
    finished = false;
    await seek(video, scene.start);
    applyRate(scene.start);
    fade = { dir: 'in', start: performance.now() };
    if (autoplay && playing) await video.play().catch(() => {});
    updateBar();
  }

  function rateAt(t) {
    const seg = (scene.segments || []).find((s) => t >= s.from && t < s.to);
    return (seg ? seg.speed : scene.speed || 1) * SPEEDS[speedIndex];
  }

  function applyRate(t) {
    const r = Math.min(16, Math.max(0.0625, rateAt(t)));
    if (Math.abs(video.playbackRate - r) > 0.001) video.playbackRate = r;
  }

  async function play() {
    $('#start').hidden = true;
    if (finished && idx === list.length - 1) await enterScene(0, false);
    playing = true;
    if (hold) hold.until = performance.now() + hold.remaining;
    else await video.play().catch(() => {});
    updateBar();
  }

  function pause() {
    playing = false;
    if (hold) hold.remaining = Math.max(0, hold.until - performance.now());
    video.pause();
    updateBar();
  }

  const toggle = () => (playing ? pause() : play());

  async function replay() {
    await enterScene(idx, true);
    if (!playing) play();
  }

  async function go(delta) {
    if (switching) return;
    await enterScene(idx + delta, true);
  }

  async function sceneEnded() {
    if (switching) return;
    const again = looping && !exportJob && idx === list.length - 1;
    if (idx < list.length - 1 || again) {
      switching = true;
      fade = { dir: 'out', start: performance.now() };
      await sleep(FADE_MS);
      await enterScene(again ? 0 : idx + 1, true);
      switching = false;
    } else {
      finished = true;
      playing = false;
      video.pause();
      updateBar();
      if (exportJob) finishExport();
    }
  }

  function step(now) {
    if (!video || !playing || switching) return;
    const t = sceneTime();
    if (hold) {
      if (now >= hold.until) {
        hold = null;
        video.play().catch(() => {});
      }
      return;
    }
    const holds = scene.holds || [];
    for (let i = 0; i < holds.length; i++) {
      if (!holdsDone.has(i) && t >= holds[i].at - 0.02) {
        holdsDone.add(i);
        video.pause();
        hold = { until: now + holds[i].seconds * 1000, remaining: holds[i].seconds * 1000 };
        return;
      }
    }
    applyRate(t);
    if (t >= scene.end - 0.03 || video.ended) sceneEnded();
  }

  // ───────────────────────── drawing ─────────────────────────

  function loop(now) {
    step(now);
    draw(now);
    updateProgress();
    requestAnimationFrame(loop);
  }

  function layout() {
    const c = scene.crop || { x: 0, y: 0, w: video.videoWidth || 390, h: video.videoHeight || 844 };
    const aspect = c.w / c.h;
    let h = 930;
    let w = h * aspect;
    if (w > 900) {
      w = 900;
      h = w / aspect;
    }
    const x = (scene.phoneX ?? 0.5) * W - w / 2;
    const y = (H - h) / 2;
    return { c, x, y, w, h, bezel: 16, radius: 50 };
  }

  function draw(now) {
    ctx.fillStyle = COLOR.cream;
    ctx.fillRect(0, 0, W, H);
    if (!scene || !video) return;
    const g = (geom = layout());

    // Phone frame.
    ctx.save();
    ctx.shadowColor = 'rgba(34, 37, 27, 0.18)';
    ctx.shadowBlur = 48;
    ctx.shadowOffsetY = 18;
    ctx.fillStyle = COLOR.ink;
    roundRect(g.x - g.bezel, g.y - g.bezel, g.w + g.bezel * 2, g.h + g.bezel * 2, g.radius + g.bezel);
    ctx.fill();
    ctx.restore();

    // Screen: the cropped recording.
    ctx.save();
    roundRect(g.x, g.y, g.w, g.h, g.radius);
    ctx.clip();
    ctx.fillStyle = '#fff';
    ctx.fillRect(g.x, g.y, g.w, g.h);
    if (video.readyState >= 2) ctx.drawImage(video, g.c.x, g.c.y, g.c.w, g.c.h, g.x, g.y, g.w, g.h);
    ctx.restore();

    // Annotations.
    const t = sceneTime();
    (scene.annotations || []).forEach((a, i) => {
      const pt = t >= a.from && t < a.to ? pointAt(a, t) : null;
      const visible = !!pt;
      let st = annState.get(i);
      if (!st || st.on !== visible) {
        st = { on: visible, ts: visible || st ? now : now - 2000, pt: st && st.pt };
        annState.set(i, st);
      }
      if (pt) st.pt = pt; // while fading out, stay where it was last seen
      const p = st.on ? clamp((now - st.ts) / 650) : 1 - clamp((now - st.ts) / 300);
      if (p > 0 && st.pt) drawAnnotation(a, g, p, now, st.pt);
    });

    // Fade between scenes.
    if (fade) {
      const k = clamp((now - fade.start) / FADE_MS);
      const alpha = fade.dir === 'out' ? k : 1 - k;
      if (fade.dir === 'in' && k >= 1) fade = null;
      ctx.fillStyle = `rgba(245, 241, 232, ${alpha})`;
      ctx.fillRect(0, 0, W, H);
    }

    if (EDIT && !exportJob) {
      ctx.font = '600 26px -apple-system, sans-serif';
      ctx.fillStyle = COLOR.ink;
      ctx.textBaseline = 'top';
      ctx.fillText(`${scene.id} · ${t.toFixed(1)} s${hold ? ' (hold)' : ''} · speed ${rateAt(t).toFixed(2)}×`, 32, 28);
      ctx.font = '400 20px -apple-system, sans-serif';
      ctx.fillText('Click the phone screen to copy a point', 32, 64);
    }
  }

  // Where the annotation's spot is at time t. With a `track` (made by
  // tools/track.py) the spot follows the item as the chat scrolls; without
  // one it stays at `point`. Returns null when the item is off the screen.
  function pointAt(a, t) {
    if (!a.point) return [a.side === 'left' ? 0 : 1, a.labelY ?? 0.5]; // a tag on its own
    const tr = a.track;
    if (!tr || !tr.length) return a.point;
    let k = tr.length - 1;
    for (let j = 0; j < tr.length; j++) if (tr[j][0] > t) { k = j - 1; break; }
    if (k < 0) k = 0;
    const p0 = tr[k];
    const p1 = tr[Math.min(k + 1, tr.length - 1)];
    if (p0[1] == null) return null;
    let x = p0[1], y = p0[2];
    if (p1 !== p0 && p1[1] != null && p1[0] > p0[0]) {
      const f = clamp((t - p0[0]) / (p1[0] - p0[0]));
      x += (p1[1] - x) * f;
      y += (p1[2] - y) * f;
    }
    if (x < 0 || x > 1 || y < 0.02 || y > 0.98) return null;
    return [x, y];
  }

  function drawAnnotation(a, g, p, now, pt) {
    const px = g.x + pt[0] * g.w;
    const py = g.y + pt[1] * g.h;
    // No `point`: a tag on its own beside the phone, with no dot or line.
    const tagOnly = a.dot === false || (!a.point && !a.target);
    const side = a.side === 'left' ? -1 : a.side === 'right' ? 1 : pt[0] < 0.5 ? -1 : 1;
    const edge = side > 0 ? g.x + g.w + g.bezel : g.x - g.bezel;
    // The tag moves with the spot; labelY sets its height at the start.
    const ly = tagOnly ? py : a.labelY != null ? g.y + (a.labelY + pt[1] - (a.point || pt)[1]) * g.h : py;
    const elbow = { x: edge + side * 70, y: ly };
    const tagNear = edge + side * (tagOnly ? 60 : 96);

    const pDot = tagOnly ? 0 : easeOutBack(clamp(p / 0.3));
    const pLine = tagOnly ? 0 : easeInOut(clamp((p - 0.2) / 0.45));
    const pTag = easeOut(clamp(tagOnly ? p / 0.6 : (p - 0.6) / 0.4));

    // Line: dot → elbow outside the phone → tag.
    if (pLine > 0) {
      const pts = [{ x: px, y: py }, elbow, { x: tagNear, y: ly }];
      ctx.save();
      ctx.strokeStyle = COLOR.ink;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      partialPath(pts, pLine);
      ctx.stroke();
      ctx.restore();
    }

    // Dot: olive with a white ring and a soft pulse.
    if (pDot > 0) {
      ctx.save();
      const pulse = ((now / 1000) % 1.6) / 1.6;
      ctx.globalAlpha = (1 - pulse) * 0.45 * Math.min(1, p * 2);
      ctx.fillStyle = COLOR.olive;
      ctx.beginPath();
      ctx.arc(px, py, 18 + pulse * 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.shadowColor = 'rgba(34, 37, 27, 0.25)';
      ctx.shadowBlur = 8;
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(px, py, 18 * pDot, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = COLOR.olive;
      ctx.beginPath();
      ctx.arc(px, py, 12.5 * pDot, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Tag: the sticker caption pill (white border, #FFE0DA, Outfit SemiBold, #FF3319).
    if (pTag > 0) {
      ctx.save();
      ctx.font = `600 30px ${FONT}`;
      const lines = wrap(a.text || '', a.maxWidth || 520);
      const lineH = 38;
      const padX = 26;
      const padY = 13;
      const border = 6;
      const icon = a.icon && icons.get(a.icon);
      const iconSize = icon ? 40 : 0;
      const gap = icon ? 14 : 0;
      const textW = Math.max(...lines.map((l) => ctx.measureText(l).width), 0);
      const w = padX * 2 + iconSize + gap + textW;
      const h = Math.max(padY * 2 + lines.length * lineH, iconSize + padY * 2);
      const r = lines.length > 1 ? 30 : h / 2;
      let x = side > 0 ? tagNear : tagNear - w;
      x = Math.max(28, Math.min(W - 28 - w, x));
      let y = ly - h / 2;
      y = Math.max(28, Math.min(H - 28 - h, y));
      const shift = (1 - pTag) * 14 * side;
      ctx.globalAlpha = pTag;
      ctx.translate(shift, 0);
      ctx.shadowColor = 'rgba(34, 37, 27, 0.16)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#fff';
      roundRect(x - border, y - border, w + border * 2, h + border * 2, r + border);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = a.fill || COLOR.pill;
      roundRect(x, y, w, h, r);
      ctx.fill();
      let tx = x + padX;
      if (icon) {
        const ih = iconSize;
        const iw = (icon.naturalWidth && icon.naturalHeight ? icon.naturalWidth / icon.naturalHeight : 1) * ih;
        ctx.drawImage(icon, tx + (iconSize - iw) / 2, y + h / 2 - ih / 2, iw, ih);
        tx += iconSize + gap;
      }
      ctx.fillStyle = a.color || COLOR.pillText;
      ctx.textBaseline = 'middle';
      const top = y + h / 2 - ((lines.length - 1) * lineH) / 2;
      lines.forEach((l, i) => ctx.fillText(l, tx, top + i * lineH + 1));
      ctx.restore();
    }
  }

  function wrap(text, maxW) {
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxW && line) {
        lines.push(line);
        line = word;
      } else line = test;
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  }

  function partialPath(pts, k) {
    const lens = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      lens.push(l);
      total += l;
    }
    let left = total * k;
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length && left > 0; i++) {
      const f = Math.min(1, left / (lens[i - 1] || 1));
      ctx.lineTo(pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f);
      left -= lens[i - 1];
    }
  }

  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  const clamp = (v) => Math.max(0, Math.min(1, v));
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOutBack = (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return t <= 0 ? 0 : 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ───────────────────────── control bar ─────────────────────────

  function updateBar() {
    $('#sceneName').textContent = scene ? scene.title || scene.id : '–';
    $('#sceneCount').textContent = list.length ? `${idx + 1} / ${list.length}` : '';
    const playBtn = document.querySelector('[data-act="play"]');
    playBtn.textContent = playing ? '❚❚' : '▶';
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('#speed').textContent = `${SPEEDS[speedIndex]}×`;
    $('#muteBtn').textContent = muted ? '🔇' : '🔊';
    $('#muteBtn').setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    $('#loopBtn').setAttribute('aria-pressed', String(looping));
  }

  function setLooping(on) {
    looping = on;
    toast(looping ? 'Loop on' : 'Loop off');
    updateBar();
  }

  function totalLength() {
    return list.reduce((sum, s) => sum + sceneLength(s), 0);
  }

  function drawMarks() {
    const bar = $('#progress');
    const total = totalLength();
    let acc = 0;
    list.slice(0, -1).forEach((s) => {
      acc += sceneLength(s);
      const m = document.createElement('div');
      m.className = 'mark';
      m.style.left = `${(acc / total) * 100}%`;
      bar.appendChild(m);
    });
  }

  function updateProgress() {
    if (!scene) return;
    const before = list.slice(0, idx).reduce((sum, s) => sum + sceneLength(s), 0);
    const k = (before + Math.min(Math.max(0, sceneTime() - scene.start), sceneLength(scene))) / totalLength();
    $('#progressFill').style.width = `${clamp(k) * 100}%`;
  }

  function setSpeed(delta) {
    speedIndex = Math.max(0, Math.min(SPEEDS.length - 1, speedIndex + delta));
    if (video) applyRate(sceneTime());
    toast(`Speed ${SPEEDS[speedIndex]}×`);
    updateBar();
  }

  function setMuted(m) {
    muted = m;
    videos.forEach((v) => (v.muted = muted));
    updateBar();
  }

  function fullScreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  let barPinnedHidden = false;
  let idleTimer = 0;
  function showBar() {
    document.body.classList.remove('cursorless');
    if (!barPinnedHidden) $('#bar').classList.remove('hidden');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (playing) {
        $('#bar').classList.add('hidden');
        document.body.classList.add('cursorless');
      }
    }, 2500);
  }

  const actions = {
    prev: () => go(-1),
    next: () => go(1),
    play: toggle,
    replay,
    slower: () => setSpeed(-1),
    faster: () => setSpeed(1),
    mute: () => setMuted(!muted),
    loop: () => setLooping(!looping),
    full: fullScreen,
    export: exportReel,
  };

  $('#bar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b) actions[b.dataset.act]();
  });
  $('#start').addEventListener('click', play);
  document.addEventListener('mousemove', showBar);

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (exportJob) {
      if (e.key === 'Escape') cancelExport();
      return;
    }
    if (LIVE) {
      if (e.key === 'f' || e.key === 'F') fullScreen();
      else if (e.key === 'r' || e.key === 'R') restartLive();
      else return;
      e.preventDefault();
      return;
    }
    const k = e.key;
    if (k === ' ' || k === 'k') toggle();
    else if (k === 'ArrowRight') go(1);
    else if (k === 'ArrowLeft') go(-1);
    else if (k === 'r' || k === 'R') replay();
    else if (k === '-' || k === '_') setSpeed(-1);
    else if (k === '+' || k === '=') setSpeed(1);
    else if (k === 'f' || k === 'F') fullScreen();
    else if (k === 'm' || k === 'M') setMuted(!muted);
    else if (k === 'l' || k === 'L') setLooping(!looping);
    else if (k === 'h' || k === 'H') {
      barPinnedHidden = !barPinnedHidden;
      $('#bar').classList.toggle('hidden', barPinnedHidden);
    } else return;
    e.preventDefault();
  });

  // Click the stage: play/pause, or in ?edit, copy the point under the pointer.
  canvas.addEventListener('click', (e) => {
    if (exportJob || LIVE) return;
    if (!EDIT) return toggle();
    if (!geom) return;
    const r = canvas.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * W;
    const sy = ((e.clientY - r.top) / r.height) * H;
    const x = (sx - geom.x) / geom.w;
    const y = (sy - geom.y) / geom.h;
    if (x < 0 || x > 1 || y < 0 || y > 1) return toast('Click on the phone screen');
    const t = Number(sceneTime().toFixed(1));
    const line = `{ "from": ${t}, "to": ${Number((t + 4).toFixed(1))}, "point": [${x.toFixed(3)}, ${y.toFixed(3)}], "text": "…", "icon": "mic" }`;
    navigator.clipboard?.writeText(line).catch(() => {});
    console.log(`[${scene.id}]`, line);
    toast(`Copied: ${scene.id} · ${t} s · point ${x.toFixed(3)}, ${y.toFixed(3)}`);
  });

  let toastTimer = 0;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), 2600);
  }

  // ───────────────────────── export ─────────────────────────

  function pickMime() {
    const options = [
      'video/mp4;codecs=avc1.640028',
      'video/mp4;codecs=avc1.4d0028',
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    return options.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  }

  async function exportReel() {
    if (exportJob) return;
    const mime = pickMime();
    if (!canvas.captureStream || !mime) return toast('This browser can’t record video. Try Chrome or Safari.');
    pause();
    document.body.classList.add('exporting');
    $('#start').hidden = true;
    toast(`Exporting “${reelName}” in real time (${Math.round(totalLength())} s of video). Keep this tab visible. Esc stops.`);
    await enterScene(0, false);
    const stream = canvas.captureStream(60);
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 16_000_000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    exportJob = { rec, chunks, mime, cancelled: false };
    window.__demoExport = { state: 'recording', mime };
    rec.start(250);
    await sleep(600); // a moment on the first frame
    play();
  }

  async function finishExport() {
    const job = exportJob;
    await sleep(800); // a moment on the last frame
    job.rec.onstop = () => {
      document.body.classList.remove('exporting');
      exportJob = null;
      if (job.cancelled) {
        window.__demoExport = { state: 'cancelled' };
        return toast('Export stopped');
      }
      const ext = job.mime.includes('mp4') ? 'mp4' : 'webm';
      const blob = new Blob(job.chunks, { type: job.mime.split(';')[0] });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `homi-demo-${reelName}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.__demoExport = { state: 'done', bytes: blob.size, ext };
      toast(`Saved ${a.download}${ext === 'webm' ? ' (WebM: this browser can’t make MP4)' : ''}`);
    };
    job.rec.stop();
  }

  function cancelExport() {
    if (!exportJob) return;
    exportJob.cancelled = true;
    pause();
    finishExport();
  }

  // ───────────────────────── live prototype ─────────────────────────
  // ?live=<name>: the phone holds the real chat (../whatsapp/?embed) in an
  // iframe, so every button works and voice notes play their sound. The
  // annotations are drawn on a see-through canvas above it that lets every
  // click through. Each one finds its element in the chat (`target`, a CSS
  // selector; the last match wins), so it sits on that element as the chat
  // scrolls, and shows `delay` seconds after the element appears.
  const LIVE_W = 390;
  const LIVE_H = 844;
  let frame = null; // the iframe
  let screenBox = null; // rounded box that holds it
  let overlay = null; // canvas above it
  let liveSeen = new Map(); // annotation index -> time its element appeared

  async function initLive() {
    const conf = data.live && data.live[LIVE];
    if (!conf) {
      toast(`No live scene called “${LIVE}” in scenes.json`);
      return;
    }
    scene = { id: LIVE, ...conf, crop: { x: 0, y: 0, w: LIVE_W, h: LIVE_H } };
    $('#bar').hidden = true;
    document.body.classList.add('live');
    try {
      await document.fonts.load(`600 30px ${FONT}`);
    } catch (e) {
      /* falls back to sans-serif */
    }
    await Promise.all((scene.annotations || []).filter((a) => a.icon).map((a) => loadIcon(a.icon)));

    screenBox = document.createElement('div');
    screenBox.className = 'live-screen';
    frame = document.createElement('iframe');
    frame.title = 'Homi WhatsApp prototype';
    frame.src = `../whatsapp/index.html?embed&v=${Date.now()}`; // always the latest chat, never a cached copy
    frame.width = LIVE_W;
    frame.height = LIVE_H;
    screenBox.appendChild(frame);
    overlay = document.createElement('canvas');
    overlay.className = 'live-overlay';
    overlay.width = W;
    overlay.height = H;
    overlay.setAttribute('aria-hidden', 'true');
    $('#stage-wrap').append(screenBox, overlay);

    window.addEventListener('message', (e) => {
      const m = e.data;
      if (!m || m.source !== 'homi-chat' || m.type !== 'ready' || !scene.jump || frame.dataset.jumped) return;
      frame.dataset.jumped = '1';
      frame.contentWindow.postMessage({ source: 'homi-parent', type: 'jump', number: String(scene.jump) }, '*');
    });
    toast('Live prototype · R restarts the chat · F full screen');
    requestAnimationFrame(liveLoop);
  }

  function restartLive() {
    if (!frame) return;
    liveSeen.clear();
    annState.clear();
    delete frame.dataset.jumped;
    frame.contentWindow.postMessage({ source: 'homi-parent', type: 'restart' }, '*');
    if (scene.jump) {
      frame.dataset.jumped = '1';
      frame.contentWindow.postMessage({ source: 'homi-parent', type: 'jump', number: String(scene.jump) }, '*');
    }
  }

  // Where annotation a sits on the phone screen (0–1), or null when its
  // element isn't on the screen yet (or has scrolled out of the chat).
  function livePoint(a, i, now) {
    let doc;
    try {
      doc = frame.contentDocument;
    } catch (e) {
      return null;
    }
    if (!doc || !a.target) return a.dot === false ? null : null;
    const all = doc.querySelectorAll(a.target);
    const el = all[all.length - 1];
    const chat = doc.querySelector('.wa-chat');
    if (!el) {
      liveSeen.delete(i);
      return null;
    }
    const r = el.getBoundingClientRect();
    const side = a.side === 'left' ? -1 : 1;
    const [ax, ay] = a.anchor || [side < 0 ? 0 : 1, 0.5];
    const x = r.left + r.width * ax;
    const y = r.top + r.height * ay;
    const c = chat ? chat.getBoundingClientRect() : { top: 0, bottom: LIVE_H };
    if (r.height === 0 || y < c.top + 6 || y > c.bottom - 6) return null;
    if (!liveSeen.has(i)) liveSeen.set(i, now);
    if (now - liveSeen.get(i) < (a.delay || 0) * 1000) return null;
    if (a.dot === false) return [side < 0 ? 0 : 1, a.labelY ?? 0.5];
    return [x / LIVE_W, y / LIVE_H];
  }

  function liveLoop(now) {
    const g = (geom = layout());
    // Background and phone frame on the main canvas.
    ctx.fillStyle = COLOR.cream;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.shadowColor = 'rgba(34, 37, 27, 0.18)';
    ctx.shadowBlur = 48;
    ctx.shadowOffsetY = 18;
    ctx.fillStyle = COLOR.ink;
    roundRect(g.x - g.bezel, g.y - g.bezel, g.w + g.bezel * 2, g.h + g.bezel * 2, g.radius + g.bezel);
    ctx.fill();
    ctx.restore();

    // Put the chat and the overlay exactly over the canvas.
    const box = canvas.getBoundingClientRect();
    const k = box.width / W;
    Object.assign(overlay.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const zoom = (g.h / LIVE_H) * k;
    Object.assign(screenBox.style, {
      left: `${box.left + g.x * k}px`,
      top: `${box.top + g.y * k}px`,
      width: `${g.w * k}px`,
      height: `${g.h * k}px`,
      borderRadius: `${g.radius * k}px`,
    });
    frame.style.transform = `scale(${zoom})`;

    // Annotations on the overlay.
    const main = ctx;
    ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    (scene.annotations || []).forEach((a, i) => {
      const pt = livePoint(a, i, now);
      const visible = !!pt;
      let st = annState.get(i);
      if (!st || st.on !== visible) {
        st = { on: visible, ts: visible || st ? now : now - 2000, pt: st && st.pt };
        annState.set(i, st);
      }
      if (pt) st.pt = pt;
      const p = st.on ? clamp((now - st.ts) / 650) : 1 - clamp((now - st.ts) / 300);
      if (p > 0 && st.pt) drawAnnotation(a, g, p, now, st.pt);
    });
    ctx = main;
    requestAnimationFrame(liveLoop);
  }

  init();
})();
