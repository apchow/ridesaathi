// RideSaathi pitch video: three.js scenes driven by a timeline, so every frame can be rendered exactly.
import * as THREE from './vendor/three.module.js';

const W = 1280, H = 720;
const C = { cream: '#f4eedf', muted: '#a3aba2', teal: '#1d7d86', tealLt: '#4fbfb4', ok: '#4fbf7d',
            warn: '#d89a42', danger: '#c43d43', panel: '#16231f', line: '#2a3a35' };
const HEAD = 'Oswald, "Arial Narrow", sans-serif';
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.getElementById('stage').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#0b1210');
const camera = new THREE.PerspectiveCamera(42, W / H, 0.1, 300);
camera.position.set(0, 0.4, 12);
scene.add(new THREE.AmbientLight(0xffffff, 1.0));
const key = new THREE.DirectionalLight(0xffffff, 1.2);
key.position.set(3, 6, 8);
scene.add(key);

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...extra });
const basic = (color, extra = {}) => new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, ...extra });

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
// A flat panel with text drawn on a canvas. lines: [{text, size, weight, color, font, y}] with y in 0..1.
function textPanel(lines, w, h) {
  const cw = 1024, ch = Math.round(1024 * h / w);
  const c = document.createElement('canvas'); c.width = cw; c.height = ch;
  const g = c.getContext('2d');
  lines.forEach((L) => {
    g.font = `${L.weight || 600} ${L.size}px ${L.font || 'Inter, Arial, sans-serif'}`;
    g.fillStyle = L.color || C.cream; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (L.wrap) {
      const words = L.text.split(' '); const rows = []; let cur = '';
      words.forEach((w) => { const test = cur ? cur + ' ' + w : w; if (g.measureText(test).width > cw * 0.88 && cur) { rows.push(cur); cur = w; } else cur = test; });
      rows.push(cur);
      rows.forEach((r, k) => g.fillText(r, cw / 2, L.y * ch + k * L.size * 1.2));
    } else g.fillText(L.text, cw / 2, L.y * ch);
  });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), basic(0xffffff, { map: t }));
}
function place(m, x, y, z) { m.position.set(x, y, z); return m; }
function card(w, h, color = C.panel) {
  const g = new THREE.Group();
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(w, h), basic(new THREE.Color(color)));
  g.add(bg);
  g.userData.bg = bg;
  return g;
}
function loadTex(url) {
  return new Promise((res, rej) => new THREE.TextureLoader().load(url, (t) => { t.colorSpace = THREE.SRGBColorSpace; res(t); }, undefined, rej));
}

scene.fog = new THREE.Fog('#0b1210', 16, 64);
const world = new THREE.Group(); scene.add(world);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(44, 140), mat('#10201c', { roughness: 1 }));
floor.rotation.x = -Math.PI / 2; floor.position.set(0, -3.4, -50); world.add(floor);
const marks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.02, 1.6), new THREE.MeshBasicMaterial({ color: '#d9d2bd' }), 30);
const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 1.4, 0.14), new THREE.MeshBasicMaterial({ color: '#2f4a43' }), 44);
const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: '#f2c57c' }), 44);
world.add(marks, posts, lamps);
const dummy = new THREE.Object3D();
function updateWorld(t) {
  for (let i = 0; i < 30; i++) { dummy.position.set(0, -3.38, 9 - ((i * 3.0 + t * 7) % 90)); dummy.updateMatrix(); marks.setMatrixAt(i, dummy.matrix); }
  for (let i = 0; i < 44; i++) {
    const z = 9 - ((((i >> 1) * 4.2) + t * 7) % 92); const x = (i % 2 ? 1 : -1) * 6.0;
    dummy.position.set(x, -2.7, z); dummy.updateMatrix(); posts.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, -1.95, z); dummy.updateMatrix(); lamps.setMatrixAt(i, dummy.matrix);
  }
  marks.instanceMatrix.needsUpdate = true; posts.instanceMatrix.needsUpdate = true; lamps.instanceMatrix.needsUpdate = true;
}
function makeBike() {
  const g = new THREE.Group();
  const wheels = [-0.9, 0.9].map((x) => {
    const w = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.09, 12, 28), mat('#0c0e0d'));
    w.position.set(x, 0, 0);
    w.add(new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.05, 0.05), mat('#6b7a74')));
    g.add(w); return w;
  });
  const part = (geo, color, x, y, rz = 0) => { const m = new THREE.Mesh(geo, mat(color)); m.position.set(x, y, 0); m.rotation.z = rz; g.add(m); return m; };
  part(new THREE.BoxGeometry(1.7, 0.2, 0.2), C.teal, 0, 0.35, 0.12);
  part(new THREE.BoxGeometry(0.75, 0.12, 0.32), '#1a1d1c', -0.35, 0.62);
  part(new THREE.BoxGeometry(0.1, 0.95, 0.1), '#1a1d1c', 0.9, 0.4, -0.25);
  part(new THREE.BoxGeometry(0.1, 0.1, 0.85), '#1a1d1c', 0.82, 0.88);
  part(new THREE.CapsuleGeometry(0.22, 0.6, 6, 12), C.warn, -0.2, 1.1);
  part(new THREE.SphereGeometry(0.23, 16, 16), '#f4eedf', -0.05, 1.62);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), new THREE.MeshBasicMaterial({ color: '#fff6c8' }));
  lamp.position.set(1.05, 0.82, 0); g.add(lamp);
  g.userData.wheels = wheels;
  return g;
}
function spin(b, lt) { b.userData.wheels.forEach((w) => { w.rotation.z = -lt * 9; }); }

// ---- scenes: each returns an update(lt, dur) function; lt is seconds into the scene ----
const SCENES = [];
function addScene(id, build) {
  SCENES.push({ id, build, group: null, update: () => {} });
}

// Filled during asset loading.
const A = {};

addScene('01_title', (g) => {
  const title = textPanel([{ text: 'RideSaathi', size: 170, weight: 700, font: HEAD, y: 0.5 }], 9, 4.5);
  g.add(title);
  const sub = textPanel([{ text: 'Before, during and after a two-wheeler crash', size: 46, color: C.muted, y: 0.5 }], 9, 1.4);
  sub.position.y = -1.9;
  g.add(sub);
  const bike = makeBike(); bike.position.set(-4.6, -2.9, 1.2); g.add(bike);
  const ring = new THREE.Group(); g.add(ring);
  for (let i = 0; i < 40; i++) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 12), mat(i % 3 ? C.teal : C.ok, { emissive: 0x0d3f44 }));
    m.userData = { a: (i / 40) * Math.PI * 2, r: 5.4 + (i % 4) * 0.3 };
    ring.add(m);
  }
  return (lt) => {
    spin(bike, lt); bike.position.x = -11 + 5.4 * ease(lt / 2.2); bike.position.y = -2.9 + Math.sin(lt * 7) * 0.02;
    title.scale.setScalar(0.75 + 0.25 * ease(lt / 1.4));
    title.material.opacity = ease(lt / 1.0);
    sub.material.opacity = ease((lt - 1.0) / 1.0);
    ring.children.forEach((m) => {
      const a = m.userData.a + lt * 0.18;
      m.position.set(Math.cos(a) * m.userData.r, Math.sin(a) * m.userData.r * 0.32, Math.sin(a) * 1.4);
    });
  };
});

addScene('02_problem', (g) => {
  const rows = [
    ['46.2%', "of India's 2024 road deaths were two-wheeler riders"],
    ['70.8%', 'of road deaths happened on rural roads'],
    ['20.6%', 'of crash victims reached hospital in the first hour (Sangli study)'],
  ];
  const cards = rows.map(([big, small], i) => {
    const c = card(3.6, 3.3);
    c.add(place(textPanel([
      { text: big, size: 170, weight: 700, font: HEAD, color: C.tealLt, y: 0.24 },
      { text: small, size: 54, color: C.cream, y: 0.52, wrap: true },
    ], 3.6, 3.3), 0, 0, 0.02));
    c.position.x = (i - 1) * 4.1;
    g.add(c);
    return c;
  });
  return (lt) => cards.forEach((c, i) => {
    const p = ease((lt - i * 0.7) / 0.9);
    c.position.y = (1 - p) * 3;
    c.scale.setScalar(0.6 + 0.4 * p);
    c.children.forEach((k) => { if (k.material) k.material.opacity = p; });
  });
});

addScene('03_three_stages', (g) => {
  const labels = [
    ['BEFORE', 'Hard-braking map from fleet GPS'],
    ['DURING', 'Camera warns of a closing vehicle'],
    ['AFTER', 'Fall check, "Are you okay?", SOS'],
  ];
  const cards = labels.map(([h, s], i) => {
    const c = card(3.3, 2.7);
    c.add(place(textPanel([
      { text: h, size: 130, weight: 700, font: HEAD, color: C.tealLt, y: 0.24 },
      { text: s, size: 56, color: C.cream, y: 0.55, wrap: true },
    ], 3.3, 2.7), 0, 0, 0.02));
    c.position.x = (i - 1) * 4.0;
    g.add(c);
    return c;
  });
  return (lt, dur) => cards.forEach((c, i) => {
    const on = ease((lt - i * dur / 3.4) / 0.8);
    c.userData.bg.material.color.set(new THREE.Color(C.panel).lerp(new THREE.Color(C.teal), on * 0.85));
    c.scale.setScalar(0.95 + 0.05 * on);
  });
});

// A phone with a screen texture (rotates gently).
function phone(g, screenTex, w = 2.5, h = 5.0) {
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.22), mat('#101312', { roughness: 0.4 }));
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.92, h * 0.94), basic(0xffffff, { map: screenTex, depthWrite: true, transparent: false }));
  scr.position.z = 0.12;
  body.add(scr);
  g.add(body);
  return { body, scr };
}

addScene('04_on_the_phone', (g) => {
  const { body } = phone(g, A.screenMonitor);
  body.position.x = -2.2;
  const notes = textPanel([
    { text: 'Every decision on the phone', size: 72, font: HEAD, color: C.tealLt, y: 0.14 },
    { text: 'Camera, motion sensors and GPS feed the engines', size: 50, color: C.cream, y: 0.4, wrap: true },
    { text: 'The network carries only the SOS', size: 50, color: C.muted, y: 0.8, wrap: true },
  ], 6.4, 3.8);
  notes.position.set(3.3, 0.9, 0);
  g.add(notes);
  const bike = makeBike(); bike.position.set(3.0, -2.8, 1.0); bike.scale.setScalar(0.9); g.add(bike);
  return (lt) => { spin(bike, lt); body.rotation.y = Math.sin(lt * 0.5) * 0.25; body.position.y = Math.sin(lt * 0.8) * 0.1; };
});

addScene('05_real_footage', (g) => {
  const frames = A.clipFrames;
  const { body, scr } = phone(g, frames[0], 2.5, 5.0);
  body.scale.setScalar(1.12);
  body.position.set(-3.6, 0.3, 0);
  // timeline under the phone: alerts at 140.6 s and 152.8 s of the 136-160 s window
  const bar = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.08, 0.05), mat(C.line));
  bar.position.set(3.4, -1.9, 0); g.add(bar);
  const prog = new THREE.Mesh(new THREE.BoxGeometry(6.0, 0.1, 0.07), mat(C.tealLt));
  prog.position.set(3.4 - 3.0, -1.9, 0.02); g.add(prog);
  [140.6, 152.8].forEach((t) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 16), mat(C.danger, { emissive: 0x551010 }));
    m.position.set(3.4 - 3.0 + 6.0 * ((t - 136) / 24), -1.9, 0.1);
    g.add(m);
  });
  const facts = textPanel([
    { text: 'One real night recording', size: 64, font: HEAD, color: C.tealLt, y: 0.12 },
    { text: 'Six alerts in 5 min 28 s', size: 56, color: C.cream, y: 0.34 },
    { text: 'By eye: five parked bikes', size: 44, color: C.muted, y: 0.54 },
    { text: 'or people at the kerb, one shadow', size: 44, color: C.muted, y: 0.68 },
    { text: 'That is what we fix next', size: 50, color: C.warn, y: 0.88 },
  ], 6.6, 3.8);
  facts.position.set(3.2, 0.7, 0);
  g.add(facts);
  return (lt) => {
    const idx = Math.min(frames.length - 1, Math.floor(lt * 5));
    scr.material.map = frames[idx];
    scr.material.needsUpdate = true;
    prog.scale.x = clamp01(lt / 24) || 0.0001;
    prog.position.x = 3.4 - 3.0 + 3.0 * clamp01(lt / 24);
    body.rotation.y = 0;
  };
});

addScene('06_crash_model', (g) => {
  const imp = A.importances;
  const entries = Object.entries(imp).sort((a, b) => b[1] - a[1]);
  const max = Math.max(...entries.map((e) => e[1]));
  const bars = entries.map(([name, v], i) => {
    const h = 3.6 * (v / max);
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, h, 0.4), mat(C.tealLt, { emissive: 0x0d3f44 }));
    m.position.set((i - 4) * 1.05, -1.5 + h / 2, 0);
    m.userData.h = h;
    g.add(m);
    const lab = textPanel([{ text: name.replace(/_/g, ' '), size: 40, color: C.cream, y: 0.5 }], 2.6, 0.5);
    lab.position.set((i - 4) * 1.05, -1.95 - (i % 2) * 0.42, 0.1);
    g.add(lab);
    return m;
  });
  const head = textPanel([
    { text: 'Nine features from the phone sensors', size: 64, font: HEAD, color: C.tealLt, y: 0.4 },
    { text: 'Random forest, 100 trees, threshold 0.31', size: 42, color: C.muted, y: 0.78 },
  ], 9, 1.6);
  head.position.set(0, 2.9, 0);
  g.add(head);
  return (lt) => bars.forEach((m, i) => { const p = ease((lt - i * 0.15) / 0.8); m.scale.y = Math.max(0.001, p); m.position.y = -1.5 + (m.userData.h * p) / 2; });
});

addScene('07_are_you_okay', (g) => {
  const n = 60, dots = [];
  for (let i = 0; i < n; i++) {
    const a = Math.PI / 2 - (i / n) * Math.PI * 2;
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 12), mat(C.danger, { emissive: 0x330a0a }));
    m.position.set(Math.cos(a) * 2.2, Math.sin(a) * 2.2, 0);
    g.add(m); dots.push(m);
  }
  const txt = textPanel([
    { text: 'Are you okay?', size: 110, weight: 700, font: HEAD, y: 0.4 },
    { text: 'क्या आप ठीक हैं?', size: 56, color: C.muted, y: 0.72, font: '"Noto Sans Devanagari", sans-serif' },
  ], 7.5, 3.0);
  txt.position.set(0, 0, 0.2);
  g.add(txt);
  const note = textPanel([
    { text: 'Early model at about 2 s · full model at 4.6 s · 20 s to cancel', size: 33, color: C.cream, y: 0.5 },
  ], 10, 0.8);
  note.position.set(1.2, -1.95, 0.3);
  g.add(note);
  const bike = makeBike(); bike.scale.setScalar(0.85); g.add(bike);
  return (lt, dur) => {
    const fall = ease((lt - 1.0) / 0.7);
    if (lt < 1.0) { spin(bike, lt); bike.position.set(-11 + 4.6 * (lt / 1.0), -2.9, 1.2); bike.rotation.z = 0; }
    else { bike.position.set(-6.4 + 0.8 * fall, -2.9 + 0.35 * fall, 1.2); bike.rotation.z = -1.45 * fall; spin(bike, 1.0 + (1 - fall) * 0.2); }
    const left = 1 - clamp01(lt / dur);
    dots.forEach((m, i) => { const on = i / n < left; m.material.emissive.setHex(on ? 0x551010 : 0x000000); m.material.color.set(on ? C.danger : C.line); });
  };
});

addScene('08_near_miss', (g) => {
  const city = A.city, ev = A.nearmiss;
  const [lat0, lon0, lat1, lon1] = city.bbox;
  const toXZ = (lat, lon) => [((lon - lon0) / (lon1 - lon0)) * 9 - 4.5, ((lat - lat0) / (lat1 - lat0)) * 5.2 - 2.6];
  const cg = new THREE.Group(); cg.rotation.x = -1.0; cg.position.y = -0.7; cg.scale.setScalar(1.1); g.add(cg);
  const lines = [];
  city.streets.forEach((s) => {
    const pts = s.coords.map(([la, lo]) => { const [x, z] = toXZ(la, lo); return new THREE.Vector3(x, 0, -z); });
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    lines.push(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: C.line })));
  });
  lines.forEach((l) => cg.add(l));
  const zoneById = Object.fromEntries(ev.zones.map((z) => [z.id, z]));
  const pillars = city.simulation_truth.zones.map((z) => {
    const [x, zz] = toXZ(z.lat, z.lon);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 1.4, 16), mat(C.warn, { emissive: 0x3a2508 }));
    m.position.set(x, 0.05, -zz);
    m.scale.y = 0.001;
    m.userData.day = zoneById[z.id] ? zoneById[z.id].first_flagged_day : null;
    cg.add(m);
    return m;
  });
  const label = document.getElementById('day');
  const head = textPanel([
    { text: 'Fleet hard braking finds the danger spots', size: 62, font: HEAD, color: C.tealLt, y: 0.5 },
  ], 10, 1.0);
  head.position.set(0, 3.15, 0);
  g.add(head);
  return (lt, dur) => {
    const day = Math.round(clamp01(lt / (dur * 0.55)) * 7);
    label.textContent = `FLEET GPS · DAY ${day} OF 28`;
    pillars.forEach((m) => {
      const on = m.userData.day !== null && day >= m.userData.day;
      const target = on ? 1 : 0.001;
      m.scale.y += (target - m.scale.y) * 0.25;
      m.position.y = (m.scale.y * 1.4) / 2 - 0.1;
    });
  };
});

addScene('09_sos_path', (g) => {
  const row = new THREE.Group(); g.add(row);
  for (let i = 0; i < 32; i++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.5, 0.2), mat(i < 4 ? C.teal : i < 6 ? C.warn : C.tealLt, { emissive: 0x0a1f22 }));
    b.position.set((i - 15.5) * 0.28, 2.6, 0);
    row.add(b);
  }
  const rowLab = textPanel([{ text: 'The SOS: 32 bytes', size: 56, color: C.cream, y: 0.5 }], 6, 0.9);
  rowLab.position.set(0, 3.3, 0);
  g.add(rowLab);
  const pts = [new THREE.Vector3(-5, -0.8, 0), new THREE.Vector3(0, -1.6, 1.0), new THREE.Vector3(5, -0.8, 0)];
  const curve = new THREE.CatmullRomCurve3(pts);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(60)), new THREE.LineBasicMaterial({ color: C.line }));
  g.add(line);
  const nodes = [['Your phone', -5], ['Passing rider', 0], ['Signal back: contacts and 108', 5]].map(([t, x], i) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 20), mat(i === 2 ? C.ok : C.teal));
    m.position.set(x, [-0.8, -1.6, -0.8][i], i === 1 ? 1.0 : 0);
    g.add(m);
    const lab = textPanel([{ text: t, size: 58, color: C.cream, y: 0.5 }], 5.4, 0.8);
    lab.position.set(x, m.position.y - 0.7, m.position.z);
    g.add(lab);
    return m;
  });
  const pkt = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 16), mat(C.warn, { emissive: 0x552a08 }));
  g.add(pkt);
  return (lt, dur) => {
    const p = ease(clamp01((lt - 1.0) / (dur - 2.0)));
    pkt.position.copy(curve.getPoint(p));
    row.children.forEach((b, i) => { b.material.emissiveIntensity = 0.3 + (i / 32 < p ? 0.7 : 0); });
  };
});

addScene('10_close', (g) => {
  const lines = textPanel([
    { text: 'Every number here is simulated, or labelled as such', size: 40, color: C.cream, y: 0.12 },
    { text: 'Near-miss: 10 of 10 planted spots in 7 days of fleet GPS', size: 32, color: C.tealLt, y: 0.3 },
    { text: 'Crash model: 99.8% caught on simulated rides', size: 32, color: C.tealLt, y: 0.44 },
    { text: 'Not yet tested: real crashes, a phone camera test, a pilot', size: 32, color: C.warn, y: 0.62 },
    { text: 'Ask: a four-week pilot on one rural corridor', size: 36, font: HEAD, color: C.cream, y: 0.82 },
  ], 11, 5.0);
  g.add(lines);
  return () => {};
});

// ---- timeline ----
let starts = [], totalDuration = 0, sceneTexts = [], narrDur = [];
function captionFor(i, lt) {
  const sents = (sceneTexts[i] || '').split(/(?<=[.!?:])\s+/).filter(Boolean);
  if (!sents.length) return '';
  const total = sents.reduce((a, x) => a + x.length, 0);
  const p = clamp01((lt - 0.5) / (narrDur[i] || 10));
  let acc = 0;
  for (const x of sents) { acc += x.length; if (p <= acc / total) return x; }
  return sents[sents.length - 1];
}
const cap = document.getElementById('cap');
const dayLabel = document.getElementById('day');

window.renderAt = (t) => {
  let i = 0;
  while (i < SCENES.length - 1 && t >= starts[i + 1]) i++;
  const lt = t - starts[i];
  const dur = starts[i + 1] !== undefined ? starts[i + 1] - starts[i] : totalDuration - starts[i];
  SCENES.forEach((s, k) => { s.group.visible = k === i; });
  SCENES[i].update(lt, dur);
  updateWorld(t);
  camera.position.z = 12 - 0.06 * lt;
  camera.lookAt(0, 0, 0);
  cap.textContent = captionFor(i, lt);
  if (SCENES[i].id !== '08_near_miss') dayLabel.textContent = '';
  renderer.render(scene, camera);
};
window.totalDuration = 0;

async function boot() {
  await document.fonts.ready;
  await Promise.all([document.fonts.load('700 100px Oswald'), document.fonts.load('600 30px Inter')]);
  const [dur, script, city, nearmiss, report, ...rest] = await Promise.all([
    fetch('./durations.json').then((r) => r.json()),
    fetch('./script.json').then((r) => r.json()),
    fetch('../../app/data/city.json').then((r) => r.json()),
    fetch('../../app/data/nearmiss_eval.json').then((r) => r.json()),
    fetch('../../outputs/crash_report.json').then((r) => r.json()),
    loadTex('../screenshots/light_monitor.png'),
  ]);
  A.city = city;
  A.nearmiss = nearmiss;
  A.importances = report.importances;
  A.screenMonitor = rest[0];
  A.clipFrames = await Promise.all(Array.from({ length: 120 }, (_, i) => loadTex(`clip/c${String(i).padStart(3, '0')}.jpg`)));
  SCENES.forEach((sc) => { sc.group = new THREE.Group(); sc.group.visible = false; scene.add(sc.group); sc.update = sc.build(sc.group) || (() => {}); });
  let t = 0;
  script.scenes.forEach((s) => {
    const narr = dur[s.id] || 10;
    const d = narr + 1.4;
    starts.push(t);
    sceneTexts.push(s.text);
    narrDur.push(narr);
    t += d;
  });
  totalDuration = t;
  window.totalDuration = t;
  window.sceneStarts = starts;
  window.ready = true;
}
boot().catch((e) => { document.body.dataset.error = String(e && e.stack || e); window.ready = 'error'; });
