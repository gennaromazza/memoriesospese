import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

/*
 * Respiro · cornice con album (Peppe Lab).
 * Una cornice bianca laccata con il vetro davanti e il retro chiuso; a sinistra un portalbum bianco con due lastre
 * di plexiglass (con l'incavo per le dita) da cui l'album si sfila. Una fascia colorata (azzurro, rosa o tortora)
 * abbraccia la struttura dove il portalbum incontra la cornice.
 * L'album sta in piedi dentro: la sua copertina ha una finestra con la foto, che si vede attraverso il vetro;
 * il dorso, in un secondo tessuto, porta la frase in corsivo e si legge di lato attraverso il plexiglass.
 * Geometria procedurale in metri; tessuti dal campionario Custodia / Peppe Lab.
 */

const $ = id => document.getElementById(id);
// Dentro la piattaforma il visualizzatore è in un iframe: foto, scelte dello studio e salvataggio li gestisce l'host.
const embedded = window.parent !== window;
let phone = false;   // telefono nella piattaforma: lo decide l'host
let startIn3d = false;
if (embedded) document.body.classList.add('embedded');
const notify = (type, payload = {}) => { if (embedded) window.parent.postMessage({channel: 'memorie-mockup-v1', type, ...payload}, location.origin); };
const SRC = new URL('../custodia-v1/', import.meta.url);

// ---- Misure (metri) --------------------------------------------------------
const C = 0.003;                     // gioco attorno all'album
const AD = 0.032, BOARD = 0.0035;    // album: spessore e cartoni
const SPINE_WRAP = 0.032;            // quanto il tessuto del dorso entra sulle copertine
const T = 0.018;                     // spessore dei listelli bianchi sopra e sotto
const G = 0.003;                     // vetro e plexiglass
const FR = 0.012;                    // spessore della battuta della cornice e del retro
const WALL = 0.02;                   // fianco destro della cornice
const RIM = 0.024;                   // larghezza della battuta attorno al vetro
const BT = 0.009;                    // spessore della fascia
const MAT = 0.022;                   // margine di tessuto tra il bordo del vetro e la finestra della foto
const FORMATS = [[20, 30], [30, 20], [25, 35], [35, 25], [30, 40], [40, 30]];
let AW, AH;                          // album (larghezza × altezza)
let L, SH, FD, HL, BW, x0, xF, x1;   // struttura: lunghezza, altezza, profondità, portalbum, fascia, ascisse
function setDims(w, h) {
  AW = w; AH = h;
  L = AW + 2 * C + WALL;
  SH = AH + 2 * C + 2 * T;
  FD = AD + 2 * C + 2 * (G + FR);
  // Portalbum e fascia in proporzione alla larghezza: negli album stretti (verticali) la finestra resta ampia.
  HL = Math.min(.1, Math.max(.05, AW * .22));
  BW = Math.min(.07, Math.max(.04, AW * .16));
  x0 = -L / 2; xF = x0 + HL; x1 = L / 2;
}
setDims(.30, .20);
/** Finestra del vetro della cornice: [x sinistra, x destra, y basso, y alto]. La fascia ne copre l'inizio. */
const opening = () => [xF + BW + RIM * .6, x1 - RIM, T + RIM * .55, SH - T - RIM * .55];
/** Finestra della foto sulla copertina, nelle coordinate della scena quando l'album è dentro. */
function windowRect() {
  const [a, b, c, d] = opening(), m = Math.min(MAT, (b - a) * .1, (d - c) * .1);
  return [a + m, b - m, c + m, d - m];
}

// ---- Renderer e scena ------------------------------------------------------
const canvas = $('viewport'), stage = canvas.parentElement;
const renderer = new THREE.WebGLRenderer({canvas, antialias: true, alpha: true, preserveDrawingBuffer: false});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .95;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  $('status').textContent = 'Anteprima 3D interrotta. Ricarica la pagina.';
  renderer.setAnimationLoop(null);
  notify('fatal-error', {message: 'Anteprima 3D interrotta'});
}, false);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe9e8e0);
const camera = new THREE.PerspectiveCamera(36, 1, .01, 30);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.enablePan = false;
controls.minDistance = .25; controls.maxDistance = 3.5; controls.autoRotateSpeed = 1.3;
controls.minPolarAngle = .05; controls.maxPolarAngle = Math.PI / 2 + .25;
{
  const env = new RoomEnvironment(), pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(env, .04).texture; scene.environmentIntensity = .35;
  env.dispose(); pmrem.dispose();
}
scene.add(new THREE.HemisphereLight(0xffffff, 0xc0b7a5, .45));
const key = new THREE.DirectionalLight(0xfff8ee, 1.15);
key.position.set(-.6, 1.2, 1.3); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, {left: -1, right: 1, top: 1, bottom: -1, near: .05, far: 6});
key.shadow.bias = -.00008; scene.add(key);
// Luce morbida da dietro: il retro bianco non deve sembrare grigio.
const fill = new THREE.DirectionalLight(0xffffff, .8); fill.position.set(.5, .8, -1.2); scene.add(fill);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.ShadowMaterial({opacity: .13}));
ground.rotation.x = -Math.PI / 2; ground.position.y = -.0005; ground.receiveShadow = true; scene.add(ground);

// ---- Tessuti (campionario Custodia / Peppe Lab) -----------------------------
const catalogResponse = await fetch(new URL('peppe-lab-catalog.json', SRC));
if (!catalogResponse.ok) throw new Error('Catalogo materiali non disponibile');
const catalog = await catalogResponse.json();
const currentModel = catalog.models[0];
const laboratory = catalog.laboratories.find(l => l.id === currentModel.laboratoryId);
const allowed = new Set(currentModel.materialPolicy.allowedVariantIds);
const variants = catalog.variants.filter(v => v.laboratoryId === laboratory.id && allowed.has(v.id));
const assetUrl = path => new URL(path, SRC).href;

const coverFabric = new THREE.MeshStandardMaterial({color: 0xe8e2d8, roughness: .9});
const spineFabric = new THREE.MeshStandardMaterial({color: 0xd9aaa6, roughness: .9});
const fabricOf = {cover: coverFabric, spine: spineFabric};
const chosen = {cover: null, spine: null};
const fabricTokens = {cover: 0, spine: 0};
const loader = new THREE.TextureLoader(), cache = new Map();
let spineInk = [120, 64, 70];        // colore della frase: il tono del dorso, più scuro

function fabricTextures(id) {
  const variant = variants.find(v => v.id === id);
  if (!variant) throw new Error('Rivestimento non consentito per questo modello');
  if (!cache.has(id)) {
    cache.set(id, Promise.all([loader.loadAsync(assetUrl(variant.textureUrl)), loader.loadAsync(assetUrl(variant.heightUrl))]).then(([color, height]) => {
      color.colorSpace = THREE.SRGBColorSpace;
      for (const t of [color, height]) {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = renderer.capabilities.getMaxAnisotropy();
        // Le UV dei box sono in metri: una ripetizione della trama ogni `estimatedRepeatMeters`.
        t.repeat.setScalar(1 / variant.estimatedRepeatMeters);
      }
      return {color, height, variant, average: averageColor(color.image)};
    }).catch(error => { cache.delete(id); throw error; }));
  }
  return cache.get(id);
}
function averageColor(image) {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 1;
    const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(image, 0, 0, 1, 1);
    return [...x.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  } catch { return [200, 170, 165]; }
}
/** Frase stampata nel tono del dorso: più scura sui tessuti chiari, più chiara su quelli scuri. */
function inkFor([r, g, b]) {
  const lum = (r * .2126 + g * .7152 + b * .0722) / 255;
  return lum > .45 ? [r, g, b].map(v => Math.round(v * .5)) : [r, g, b].map(v => Math.round(v + (255 - v) * .7));
}

// Tessuti che non si sono caricati: l'avviso resta finché anche l'altro tessuto, caricandosi, non lo cancellerebbe.
const fabricErrors = new Set();
const showFabricStatus = () => { $('status').textContent = fabricErrors.size ? 'Impossibile caricare questo rivestimento. Riprova.' : ''; };
async function setFabric(id, name) {
  const token = ++fabricTokens[name];
  try {
    const {color, height, variant, average} = await fabricTextures(id);
    if (token !== fabricTokens[name]) return;
    const m = fabricOf[name];
    m.map = color; m.color.set(0xffffff); m.roughness = variant.roughness;
    m.bumpMap = height; m.bumpScale = variant.bumpScale * .55; m.needsUpdate = true;
    chosen[name] = variant;
    if (name === 'spine') { spineInk = inkFor(average); if (pieces.album) rebuildAlbum(); }
    fabricErrors.delete(name); showFabricStatus();
  } catch (error) {
    if (token === fabricTokens[name]) { fabricErrors.add(name); showFabricStatus(); }
    console.error(error);
  } finally { markSwatches(); updateSummary(); }
}

// ---- Materiali fissi -----------------------------------------------------------
const lacquer = new THREE.MeshStandardMaterial({color: 0xf4f2ec, roughness: .42, metalness: 0});
const BANDS = {
  azzurro: {label: 'Azzurro', hex: '#a9cbe0', text: 'Un azzurro chiaro e morbido.'},
  rosa: {label: 'Rosa', hex: '#e59ea9', text: 'Il rosa del modello in vetrina.'},
  tortora: {label: 'Tortora', hex: '#b5a798', text: 'Un grigio caldo, color tortora.'},
};
let bandColor = 'rosa';
const band = new THREE.MeshStandardMaterial({color: BANDS[bandColor].hex, roughness: .5, metalness: 0});
const plexi = new THREE.MeshPhysicalMaterial({
  color: 0xf2faf7, roughness: .05, metalness: 0, transparent: true, opacity: .16,
  clearcoat: 1, clearcoatRoughness: .04, depthWrite: false, side: THREE.DoubleSide,
});
const glass = new THREE.MeshPhysicalMaterial({
  color: 0xffffff, roughness: .03, metalness: 0, transparent: true, opacity: .1,
  clearcoat: 1, clearcoatRoughness: .02, depthWrite: false,
});
const plexiEdge = new THREE.LineBasicMaterial({color: 0x8fa9a2, transparent: true, opacity: .7});
const paper = new THREE.MeshStandardMaterial({color: 0xf1ead9, roughness: .95});

// ---- Geometria -------------------------------------------------------------
/** Box con UV in metri, così la trama del tessuto ha la stessa scala su ogni faccia. */
function metricBox(w, h, d, material) {
  const geometry = new THREE.BoxGeometry(w, h, d), uv = geometry.attributes.uv;
  const sizes = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let face = 0; face < 6; face++) for (let i = 0; i < 4; i++) {
    const index = face * 4 + i;
    uv.setXY(index, uv.getX(index) * sizes[face][0], uv.getY(index) * sizes[face][1]);
  }
  uv.needsUpdate = true;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
const at = (mesh, x = 0, y = 0, z = 0) => { mesh.position.set(x, y, z); return mesh; };
/** Box dai due spigoli opposti, più comodo per i pezzi della struttura. */
const span = ([ax, ay, az], [bx, by, bz], material) => at(metricBox(bx - ax, by - ay, bz - az, material), (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
function disposeGroup(group) {
  group.traverse(o => o.geometry?.dispose());
  group.parent?.remove(group);
}
/** Lastra del portalbum: plexiglass con l'incavo semicircolare per le dita sul bordo sinistro. */
function notchedPlexi(w, h, d) {
  const r = Math.min(.022, h * .12), shape = new THREE.Shape();
  shape.moveTo(-w / 2, -h / 2); shape.lineTo(w / 2, -h / 2); shape.lineTo(w / 2, h / 2); shape.lineTo(-w / 2, h / 2);
  shape.lineTo(-w / 2, r); shape.absarc(-w / 2, 0, r, Math.PI / 2, -Math.PI / 2, true); shape.lineTo(-w / 2, -h / 2);
  const geometry = new THREE.ExtrudeGeometry(shape, {depth: d, bevelEnabled: false, curveSegments: 24});
  geometry.translate(0, 0, -d / 2);
  const mesh = new THREE.Mesh(geometry, plexi);
  mesh.renderOrder = 2;
  mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), plexiEdge));
  return mesh;
}

// Foto: una sola, nella finestra della copertina, con un'immagine di esempio sostituibile.
const photoSlots = {
  cover: {label: 'Foto di copertina', aspect: () => { const [a, b, c, d] = windowRect(); return (b - a) / (d - c); }, hue: 150, state: 'esempio'},
};
for (const slot of Object.values(photoSlots)) slot.material = new THREE.MeshStandardMaterial({roughness: .45, metalness: 0});

/** Foto di esempio disegnata già nelle proporzioni del riquadro. */
function sampleCanvas(hue, label, aspect) {
  const w = aspect >= 1 ? 1600 : Math.round(1600 * aspect), h = aspect >= 1 ? Math.round(1600 / aspect) : 1600;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'), u = Math.min(w, h);
  const g = x.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, `hsl(${hue},45%,78%)`); g.addColorStop(.6, `hsl(${hue + 20},40%,58%)`); g.addColorStop(1, `hsl(${hue + 30},35%,28%)`);
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  x.fillStyle = 'rgba(255,248,230,.85)'; x.beginPath(); x.arc(w * .72, h * .26, u * .09, 0, Math.PI * 2); x.fill();
  x.fillStyle = `hsla(${hue + 25},30%,22%,.78)`; x.beginPath();
  x.moveTo(0, h * .69); x.lineTo(w * .23, h * .475); x.lineTo(w * .43, h * .63); x.lineTo(w * .65, h * .425); x.lineTo(w, h * .7); x.lineTo(w, h); x.lineTo(0, h); x.fill();
  x.fillStyle = 'rgba(255,255,255,.92)'; x.textAlign = 'center'; x.font = `600 ${Math.round(u * .06)}px system-ui,sans-serif`;
  x.fillText(label, w / 2, h * .89);
  return c;
}
/** Ritaglio "cover": la foto riempie il riquadro mantenendo le proporzioni. */
function photoTexture(source, aspect, longSide = 1400) {
  const w = aspect >= 1 ? longSide : Math.round(longSide * aspect);
  const h = aspect >= 1 ? Math.round(longSide / aspect) : longSide;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const scale = Math.max(w / source.width, h / source.height);
  c.getContext('2d').drawImage(source, (w - source.width * scale) / 2, (h - source.height * scale) / 2, source.width * scale, source.height * scale);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
function setPhoto(name, source, state) {
  const slot = photoSlots[name];
  slot.material.map?.dispose();
  slot.source = source; slot.state = state;
  slot.material.map = photoTexture(source, slot.aspect());
  slot.material.needsUpdate = true;
}
function showPhoto(name) {
  const slot = photoSlots[name];
  if (slot.loaded) setPhoto(name, slot.loaded.source, slot.loaded.state);
  else setPhoto(name, sampleCanvas(slot.hue, 'La tua foto', slot.aspect()), 'esempio');
}
const plane = (w, h, material) => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), material);
  mesh.receiveShadow = true; return mesh;
};

// ---- Frase sul dorso ---------------------------------------------------------------
const SPINE_MAX = 40;
let spineText = '';
const SPINE_FONT = f => `400 ${f}px 'Segoe Script','Snell Roundhand','Apple Chancery','Brush Script MT','Lucida Handwriting',cursive`;
const normalizeLine = text => String(text || '').replace(/\s+/g, ' ').trim();
/** Texture della frase, lunga quanto il dorso (AH) e alta quanto il suo spessore (AD). */
function spineTexture(text) {
  const W = 2048, H = Math.max(64, Math.round(W * AD / AH));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const line = normalizeLine(text);
  if (line) {
    const probe = 100; x.font = SPINE_FONT(probe);
    const font = Math.min(probe * W * .8 / Math.max(x.measureText(line).width, 1), H * .62);
    x.font = SPINE_FONT(font); x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = `rgba(${spineInk.join(',')},.92)`;
    x.fillText(line, W / 2, H * .54);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}
const spineMaterials = new Set();
/** Piano della frase, girato sul fianco sinistro dell'album: si legge dall'alto in basso. */
function spinePlane(text) {
  const material = new THREE.MeshStandardMaterial({map: spineTexture(text), transparent: true, depthWrite: false, roughness: .7, polygonOffset: true, polygonOffsetFactor: -2});
  spineMaterials.add(material);
  const geometry = new THREE.PlaneGeometry(AH, AD);
  geometry.rotateZ(-Math.PI / 2); geometry.rotateY(-Math.PI / 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 3;
  return mesh;
}
function disposeSpineText(group) {
  group.traverse(o => { if (spineMaterials.has(o.material)) { o.material.map?.dispose(); o.material.dispose(); spineMaterials.delete(o.material); } });
}

// ---- Pezzi -----------------------------------------------------------------------
function buildFrame() {
  const g = new THREE.Group();
  const zf = FD / 2, zi = FD / 2 - FR;   // facciata e lato interno della battuta
  // Listelli bianchi sopra e sotto, per tutta la lunghezza: sotto poggia sul piano.
  g.add(span([x0, 0, -zf], [x1, T, zf], lacquer));
  g.add(span([x0, SH - T, -zf], [x1, SH, zf], lacquer));
  // Cornice: fianco destro, battuta davanti attorno al vetro, retro chiuso.
  g.add(span([x1 - WALL, T, -zf], [x1, SH - T, zf], lacquer));
  const [ox0, ox1, oy0, oy1] = opening();
  g.add(span([xF, T, zi], [ox0, SH - T, zf], lacquer));
  g.add(span([ox1, T, zi], [x1 - WALL, SH - T, zf], lacquer));
  g.add(span([ox0, T, zi], [ox1, oy0, zf], lacquer));
  g.add(span([ox0, oy1, zi], [ox1, SH - T, zf], lacquer));
  g.add(span([xF, T, -zf], [x1 - WALL, SH - T, -zi], lacquer));
  const pane = at(plane(ox1 - ox0, oy1 - oy0, glass), (ox0 + ox1) / 2, (oy0 + oy1) / 2, zi - G / 2);
  pane.renderOrder = 2; g.add(pane);
  // Portalbum: due lastre di plexiglass tra i listelli, con l'incavo verso l'esterno.
  const ph = SH - 2 * T, pz = AD / 2 + C + G / 2;
  for (const side of [-1, 1]) g.add(at(notchedPlexi(HL - .004, ph, G), x0 + .004 + (HL - .004) / 2, T + ph / 2, side * pz));
  // Fascia: abbraccia sopra, davanti e dietro dove il portalbum incontra la cornice; scende fino al piano.
  g.add(span([xF, SH, -zf - BT], [xF + BW, SH + BT, zf + BT], band));
  g.add(span([xF, 0, zf], [xF + BW, SH, zf + BT], band));
  g.add(span([xF, 0, -zf - BT], [xF + BW, SH, -zf], band));
  return g;
}

function buildAlbum() {
  const g = new THREE.Group(), face = AD / 2 - BOARD / 2;
  // Copertine: la striscia vicino al dorso nel tessuto del dorso, il resto nel tessuto della copertina.
  for (const z of [face, -face]) {
    g.add(at(metricBox(SPINE_WRAP, AH, BOARD, spineFabric), -AW / 2 + SPINE_WRAP / 2, 0, z));
    g.add(at(metricBox(AW - SPINE_WRAP, AH, BOARD, coverFabric), SPINE_WRAP / 2, 0, z));
  }
  g.add(at(metricBox(BOARD, AH, AD, spineFabric), -AW / 2 + BOARD / 2, 0, 0));
  g.add(at(metricBox(AW - 2 * BOARD, AH - .008, AD - 2 * BOARD - .002, paper), BOARD / 2, 0, 0));
  // Finestra della foto: allineata al vetro della cornice quando l'album è dentro.
  const [wx0, wx1, wy0, wy1] = windowRect(), [ix, iy] = albumInside();
  const cx = (wx0 + wx1) / 2 - ix, cy = (wy0 + wy1) / 2 - iy, w = wx1 - wx0, h = wy1 - wy0;
  const lip = .0025;   // bordo della finestra: un filo di carta bianca attorno alla foto
  g.add(at(metricBox(w + 2 * lip, h + 2 * lip, .0008, paper), cx, cy, AD / 2 + .0004));
  g.add(at(plane(w, h, photoSlots.cover.material), cx, cy, AD / 2 + .0009));
  g.add(at(spinePlane(spineText || 'La tua frase'), -AW / 2 - .0004, 0, 0));
  return g;
}

const pieces = {};
function buildPieces() {
  for (const name of Object.keys(pieces)) { disposeSpineText(pieces[name]); disposeGroup(pieces[name]); }
  pieces.frame = buildFrame(); pieces.album = buildAlbum();
  for (const piece of Object.values(pieces)) scene.add(piece);
  applyPose(poses()[mode], true);
}
/** Ricostruisce solo l'album (frase o tessuto del dorso cambiati), lasciandolo dov'è. */
function rebuildAlbum() {
  const old = pieces.album, keep = {p: old.position.toArray(), goal: old.userData.goal, queue: old.userData.queue};
  disposeSpineText(old); disposeGroup(old);
  pieces.album = buildAlbum(); scene.add(pieces.album);
  pieces.album.position.fromArray(keep.p); pieces.album.userData.goal = keep.goal; pieces.album.userData.queue = keep.queue;
}

// ---- Pose e viste ----------------------------------------------------------------
const albumInside = () => [x0 + C + AW / 2, T + C + AH / 2, 0];
const albumOutside = () => [x0 - AW / 2 - .05, AH / 2 + .0006, 0];
const scale = () => Math.max(1, Math.max(L, SH) / .36);
function poses() {
  const s = scale(), cy = SH / 2, out = albumOutside();
  const view = (t, o) => ({t, p: [t[0] + o[0] * s, t[1] + o[1] * s, t[2] + o[2] * s]});
  return {
    closed: {album: albumInside(), cam: view([0, cy, 0], [.16, .1, .78]), text: 'La foto della copertina si vede attraverso il vetro della cornice.'},
    side: {album: albumInside(), cam: view([x0, cy, 0], [-.62, .08, .24]), text: 'Di lato, attraverso il plexiglass, si legge la frase sul dorso.'},
    open: {album: out, cam: view([(out[0] + x1) / 2 - .05, cy, 0], [-.08, .12, 1.15]), text: 'L’album si sfila dal portalbum, a sinistra.'},
    back: {album: albumInside(), cam: view([0, cy, 0], [-.2, .12, -.78]), text: 'Il retro della cornice è chiuso, bianco come il resto.'},
  };
}
let mode = 'closed', camGoal = null;
/** L'album scorre in orizzontale alla sua altezza; fuori dal portalbum si appoggia sul piano, e per rientrare si rialza. */
function applyPose(pose, instant) {
  const album = pieces.album; if (!album) return;
  const final = pose.album, slide = [albumOutside()[0], albumInside()[1], 0];
  if (instant) { album.position.set(...final); album.userData.queue = []; album.userData.goal = null; return; }
  const goingOut = final[0] < x0, isOut = album.position.x < x0 - AW / 2;
  const path = goingOut ? (isOut ? [final] : [slide, final]) : (isOut ? [slide, final] : [final]);
  album.userData.goal = path[0]; album.userData.queue = path.slice(1);
}
function setMode(next, instant = false) {
  const pose = poses()[next];
  applyPose(pose, instant);
  mode = next;
  if (instant) { camera.position.set(...pose.cam.p); controls.target.set(...pose.cam.t); camGoal = null; }
  else camGoal = {p: new THREE.Vector3(...pose.cam.p), t: new THREE.Vector3(...pose.cam.t)};
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === next));
  $('modeText').textContent = pose.text;
}
controls.addEventListener('start', () => { camGoal = null; });

/** Ricostruisce tutto per un nuovo formato (cm). */
function applyFormat(wCm, hCm) {
  setDims(wCm / 100, hCm / 100);
  for (const name of Object.keys(photoSlots)) showPhoto(name);
  buildPieces();
  setMode(mode, true);
  syncFormatUi();
}

// ---- Interfaccia -------------------------------------------------------------
const cm = n => String(Math.round(n * 10) / 10).replace('.', ',');
const orientation = () => AW > AH + 1e-6 ? 'orizzontale' : 'verticale';
function markSwatches() {
  for (const b of document.querySelectorAll('[data-finish]')) b.setAttribute('aria-pressed', String(chosen[b.dataset.target]?.id === b.dataset.finish));
}
function updateSummary() {
  const cover = photoSlots.cover;
  const lines = [
    `Formato album: ${cm(AW * 100)} × ${cm(AH * 100)} cm (${orientation()}), stabilito dallo studio`,
    `Respiro: ${cm(L * 100)} × ${cm((SH + BT) * 100)} × ${cm((FD + 2 * BT) * 100)} cm circa`,
    `Fascia: ${BANDS[bandColor].label.toLowerCase()} · cornice e portalbum bianchi`,
    `Tessuto della copertina: ${chosen.cover?.label || '—'}`,
    `Tessuto del dorso: ${chosen.spine?.label || '—'}`,
    `Foto nella finestra: ${cover.state === 'esempio' ? 'da scegliere' : cover.state}`,
    `Frase sul dorso: ${normalizeLine(spineText) ? `«${normalizeLine(spineText)}»` : 'da scrivere'}`,
  ];
  $('configurationSummary').textContent = lines.join('\n');
  emitChange();
  const label = chosen.cover ? `${chosen.cover.label}${chosen.spine ? ` + dorso ${chosen.spine.label}` : ''}` : 'Caricamento rivestimento…';
  $('materialLabel').textContent = chosen.cover ? `${label} · fascia ${BANDS[bandColor].label.toLowerCase()} · ${cm(AW * 100)} × ${cm(AH * 100)} cm` : label;
}

// Scelte dello studio: formato dell'album.
const assets = {cover: null};
let studioFormat = null;
let allowedMaterials = null;   // Set di id consentiti dal laboratorio; null = tutto il campionario
let locked = false;

/** Configurazione nel formato che la piattaforma salverà (da aggiungere a mockup-types.ts). */
function currentConfiguration() {
  const round = n => Math.round(n * 10) / 10;
  return {
    modelId: 'respiro', assetRevision: 1,
    materialId: chosen.cover?.id ?? null, appearanceRevision: chosen.cover?.appearanceRevision ?? 0,
    spineMaterialId: chosen.spine?.id ?? null, spineAppearanceRevision: chosen.spine?.appearanceRevision ?? 0,
    bandColor,
    format: studioFormat ? {w: studioFormat.w, h: studioFormat.h} : {w: round(AW * 100), h: round(AH * 100)},
    coverPhotoAssetId: assets.cover,
    spineText: normalizeLine(spineText),
  };
}
let lastSignature = '';
/** Avvisa l'host solo se la configurazione è davvero cambiata (cambiare vista non è una modifica). */
function emitChange(force = false) {
  if (!embedded) return;
  const configuration = currentConfiguration(), signature = JSON.stringify(configuration);
  if (!force && signature === lastSignature) return;
  lastSignature = signature;
  notify('change', {configuration});
}

function syncBandUi() {
  for (const b of document.querySelectorAll('[data-band]')) b.setAttribute('aria-pressed', String(b.dataset.band === bandColor));
  $('bandText').textContent = BANDS[bandColor].text;
}
function syncSpineUi() {
  if ($('spineText').value !== spineText) $('spineText').value = spineText;
  $('spineTextCount').textContent = `${spineText.length} / ${SPINE_MAX}`;
}
function syncFormatUi() {
  for (const b of document.querySelectorAll('[data-format]')) {
    const [w, h] = b.dataset.format.split('x').map(Number);
    b.setAttribute('aria-pressed', String(Math.abs(w - AW * 100) < .01 && Math.abs(h - AH * 100) < .01));
  }
  updateSummary();
}
function syncAll() { syncBandUi(); syncSpineUi(); syncFormatUi(); }

// Strumenti studio (solo prototipo, #studio): formato.
for (const [w, h] of FORMATS) {
  const b = document.createElement('button'); b.type = 'button'; b.dataset.format = `${w}x${h}`;
  b.textContent = `${w} × ${h} ${w > h ? 'orizzontale' : 'verticale'}`;
  b.onclick = () => applyFormat(w, h);
  $('formatChoice').append(b);
}
$('openStudio').hidden = location.hash !== '#studio';
$('openStudio').onclick = () => $('studioDialog').showModal();

// Fascia
for (const [id, spec] of Object.entries(BANDS)) {
  const b = document.createElement('button'); b.type = 'button'; b.dataset.band = id;
  const swatch = document.createElement('i'); swatch.style.background = spec.hex;
  b.append(swatch, document.createTextNode(spec.label));
  b.onclick = () => { bandColor = id; band.color.set(spec.hex); syncBandUi(); updateSummary(); };
  $('bandChoice').append(b);
}

// Tessuti: copertina e dorso
const byLegacy = id => variants.find(v => v.legacyId === id);
const initialCover = byLegacy('cablo-09') || variants[0];
const initialSpine = byLegacy('cablo-01') || variants[0];
function buildSwatches(container, target) {
  container.textContent = '';
  const initial = target === 'spine' ? initialSpine : initialCover;
  for (const family of catalog.families.filter(f => f.laboratoryId === laboratory.id)) {
    const samples = variants.filter(v => v.familyId === family.id && (!allowedMaterials || allowedMaterials.has(v.id)));
    if (!samples.length) continue;
    const section = document.createElement('details'); section.className = 'material-category';
    if (phone || samples.some(v => v.id === initial.id)) section.open = true;
    const title = document.createElement('summary'); title.textContent = `${family.name} · ${samples.length} rivestimenti`;
    const grid = document.createElement('div'); grid.className = 'materials';
    for (const variant of samples) {
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.finish = variant.id; button.dataset.target = target; button.title = variant.internalCode;
      const swatch = document.createElement('span'); swatch.className = 'swatch'; swatch.style.backgroundImage = `url('${assetUrl(variant.textureUrl)}')`;
      button.append(swatch, document.createTextNode(variant.label));
      button.onclick = () => setFabric(variant.id, target);
      button.setAttribute('aria-pressed', 'false');
      grid.append(button);
    }
    section.append(title, grid); container.append(section);
  }
}
function rebuildSwatches() { buildSwatches($('materialsCover'), 'cover'); buildSwatches($('materialsSpine'), 'spine'); markSwatches(); }
rebuildSwatches();

// Frase sul dorso
let typingTimer = 0;
const afterTyping = fn => { clearTimeout(typingTimer); typingTimer = setTimeout(fn, 180); };
$('spineText').oninput = () => {
  spineText = $('spineText').value.replace(/\n/g, ' ').slice(0, SPINE_MAX);
  $('spineTextCount').textContent = `${spineText.length} / ${SPINE_MAX}`;
  afterTyping(() => { rebuildAlbum(); updateSummary(); });
};

// Passi: uno per ogni scelta. Il formato lo decide lo studio.
const STEPS = [
  {id: 'stepBand', title: 'Colore della fascia', view: 'closed'},
  {id: 'stepFabric', title: 'I tessuti dell’album', view: 'open'},
  {id: 'stepCover', title: 'Foto della copertina', view: 'closed'},
  {id: 'stepSpine', title: 'Frase sul dorso', view: 'side'},
  {id: 'stepSummary', title: 'Riepilogo', view: 'closed'},
];
let step = 0;
for (let i = 0; i < STEPS.length; i++) $('progress').append(document.createElement('i'));
function goStep(index, {focus = true} = {}) {
  step = Math.max(0, Math.min(index, STEPS.length - 1));
  for (const section of document.querySelectorAll('[data-step]')) section.hidden = true;
  $(STEPS[step].id).hidden = false;
  [...$('progress').children].forEach((bar, i) => { bar.className = i <= step ? 'done' : ''; });
  $('stepCount').textContent = `Passo ${step + 1} di ${STEPS.length}`;
  const last = step === STEPS.length - 1;
  $('stepTitle').textContent = phone && last ? 'Ecco il tuo Respiro' : STEPS[step].title;
  document.body.classList.toggle('mq-final', phone && last);
  document.body.classList.remove('mq-3d');
  notify('step', {index: step, last});
  $('prev').disabled = step === 0;
  $('next').textContent = last ? 'Ricomincia' : 'Avanti';
  $('next').hidden = embedded && last;
  document.querySelector('.panel-content').scrollTop = 0;
  if (mode !== STEPS[step].view) setMode(STEPS[step].view);
  if (focus) $('stepTitle').focus({preventScroll: true});
}
$('prev').onclick = () => goStep(step - 1);
$('next').onclick = () => goStep(step === STEPS.length - 1 ? 0 : step + 1);

for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => setMode(b.dataset.mode);
$('reset').onclick = () => setMode(mode);
$('rotate').onclick = () => {
  controls.autoRotate = !controls.autoRotate; camGoal = null;
  $('rotate').setAttribute('aria-pressed', String(controls.autoRotate));
};
const zoom = factor => { camGoal = null; camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target); };
$('plus').onclick = () => zoom(.85); $('minus').onclick = () => zoom(1.18);

// Prova locale: foto dal dispositivo.
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
async function readImage(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, {imageOrientation: 'from-image'}); } catch { /* ripiega su <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } finally { URL.revokeObjectURL(url); }
}
$('coverUpload').onchange = async () => {
  const input = $('coverUpload'), status = $('coverStatus'), file = input.files?.[0]; if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { status.textContent = 'Formato non supportato: usa JPG, PNG o WebP.'; input.value = ''; return; }
  if (file.size > MAX_PHOTO_BYTES) { status.textContent = 'Il file supera i 20 MB.'; input.value = ''; return; }
  try {
    photoSlots.cover.loaded = {source: await readImage(file), state: file.name}; showPhoto('cover');
    status.textContent = `Caricata: ${file.name}`; updateSummary();
  } catch (error) { status.textContent = 'Impossibile leggere questo file.'; console.error(error); }
};

// ---- Ciclo di rendering ------------------------------------------------------
function resize() {
  const {clientWidth: w, clientHeight: h} = stage;
  if (!w || !h) return;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage); resize();

const clock = new THREE.Clock();
const tmp = new THREE.Vector3(), orbitFrom = new THREE.Spherical(), orbitTo = new THREE.Spherical();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), .05), k = 1 - Math.exp(-dt * 5.5);
  const album = pieces.album, goal = album?.userData.goal;
  if (goal) {
    // L'album scorre in orizzontale, alla sua altezza: entra ed esce dal portalbum senza toccare i listelli.
    album.position.lerp(tmp.set(...goal), k);
    if (album.position.distanceTo(tmp) < .003) {
      const next = album.userData.queue?.shift();
      if (next) album.userData.goal = next; else { album.position.copy(tmp); album.userData.goal = null; }
    }
  }
  if (camGoal) {
    // La camera gira attorno alla struttura (coordinate sferiche): andando sul retro non la attraversa.
    const from = orbitFrom.setFromVector3(tmp.copy(camera.position).sub(controls.target));
    const to = orbitTo.setFromVector3(tmp.copy(camGoal.p).sub(camGoal.t));
    let dTheta = to.theta - from.theta;
    if (dTheta > Math.PI) dTheta -= 2 * Math.PI; else if (dTheta < -Math.PI) dTheta += 2 * Math.PI;
    from.radius += (to.radius - from.radius) * k; from.phi += (to.phi - from.phi) * k; from.theta += dTheta * k;
    controls.target.lerp(camGoal.t, k);
    camera.position.setFromSpherical(from).add(controls.target);
    if (camera.position.distanceTo(camGoal.p) < .003 && controls.target.distanceTo(camGoal.t) < .003) camGoal = null;
  }
  controls.update();
  renderer.render(scene, camera);
});

// ---- Avvio -------------------------------------------------------------------
for (const name of Object.keys(photoSlots)) showPhoto(name);
buildPieces();
await Promise.all([setFabric(initialCover.id, 'cover'), setFabric(initialSpine.id, 'spine')]);
setMode('closed', true);
syncAll();
goStep(0, {focus: false});
$('status').textContent = '';
document.body.dataset.ready = 'true';

if (embedded) {
  /** Foto scelta nell'host (galleria o caricamento): arriva con il suo id. */
  async function setHostImage(slot, {id, blob, name}) {
    if (slot !== 'cover') return;
    const image = await readImage(blob), label = name || 'foto scelta';
    assets.cover = id;
    photoSlots.cover.loaded = {source: image, state: label};
    showPhoto('cover');
    $('coverStatus').textContent = `Foto scelta: ${label}`;
  }
  function applyLock(value) {
    locked = value === true;
    for (const el of document.querySelectorAll('.panel-content button, .panel-content input')) el.disabled = locked;
    document.body.classList.toggle('locked', locked);
    if (phone && locked && startIn3d) document.body.classList.add('mq-3d');
  }
  async function applyFromHost(data) {
    const option = data.option || {}, setup = option.setup;
    if (Array.isArray(option.materials)) { allowedMaterials = new Set(option.materials.map(m => m.id)); rebuildSwatches(); }
    if (setup?.format && FORMATS.some(([w, h]) => w === setup.format.w && h === setup.format.h)) {
      studioFormat = {w: setup.format.w, h: setup.format.h};
      if (Math.abs(studioFormat.w - AW * 100) > .01 || Math.abs(studioFormat.h - AH * 100) > .01) applyFormat(studioFormat.w, studioFormat.h);
    }
    const cfg = data.configuration;
    if (cfg && cfg.modelId === 'respiro') {
      if (BANDS[cfg.bandColor]) { bandColor = cfg.bandColor; band.color.set(BANDS[bandColor].hex); }
      spineText = normalizeLine(cfg.spineText).slice(0, SPINE_MAX);
      assets.cover = cfg.coverPhotoAssetId || null;
      await Promise.all([setFabric(cfg.materialId, 'cover'), setFabric(cfg.spineMaterialId, 'spine')]);
    } else if (allowedMaterials) {
      const first = variants.find(v => allowedMaterials.has(v.id));
      for (const name of ['cover', 'spine']) if (first && chosen[name] && !allowedMaterials.has(chosen[name].id)) await setFabric(first.id, name);
    }
    const photos = data.photos || {};
    if (photos.cover) await setHostImage('cover', photos.cover);
    showPhoto('cover');
    rebuildAlbum(); syncAll();
    if (data.readOnly !== undefined) applyLock(data.readOnly);
  }

  /** Viste per il report di conferma dello studio. */
  const EXPORT_SIZE = [1200, 900];
  function exportViews() {
    const s = scale(), cy = SH / 2, [wx0, wx1, wy0, wy1] = windowRect(), out = albumOutside();
    const prevMode = mode, prevCam = camera.position.clone(), prevTarget = controls.target.clone();
    const prevRatio = renderer.getPixelRatio();
    const add = (t, o) => ({t, p: [t[0] + o[0], t[1] + o[1], t[2] + o[2]]});
    const views = [
      ['Vista frontale', 'closed', add([0, cy, 0], [0, .02 * s, 1.05 * s])],
      ['Tre quarti', 'closed', poses().closed.cam],
      ['Foto nella finestra', 'closed', add([(wx0 + wx1) / 2, (wy0 + wy1) / 2, FD / 2], [.03 * s, .02 * s, .5 * s])],
      ['Fascia', 'closed', add([xF + BW / 2, cy, FD / 2], [.14 * s, .12 * s, .42 * s])],
      ['Frase sul dorso', 'side', poses().side.cam],
      ['Album fuori', 'open', poses().open.cam],
      ['Copertina dell’album', 'open', add(out, [.02 * s, .04 * s, .7 * s])],
      ['Retro chiuso', 'back', poses().back.cam],
    ];
    renderer.setPixelRatio(1); renderer.setSize(...EXPORT_SIZE, false);
    camera.aspect = EXPORT_SIZE[0] / EXPORT_SIZE[1]; camera.updateProjectionMatrix();
    const previews = [];
    try {
      for (const [label, viewMode, cam] of views) {
        setMode(viewMode, true);
        camera.position.set(...cam.p); controls.target.set(...cam.t); controls.update();
        renderer.render(scene, camera);
        previews.push({label, image: canvas.toDataURL('image/jpeg', .85)});
      }
    } finally {
      renderer.setPixelRatio(prevRatio); resize();
      setMode(prevMode, true);
      camera.position.copy(prevCam); controls.target.copy(prevTarget); controls.update();
    }
    return previews;
  }

  // ---- Telefono: galleria nello slide, 3D in miniatura, azioni finali ----
  const picked = {cover: null};
  let galleryData = {photos: [], chapters: []};
  function renderGallery(slot) {
    const box = document.querySelector(`[data-gallery="${slot}"]`); if (!box) return;
    const active = box.dataset.chapter || '';
    const used = galleryData.chapters.filter(c => galleryData.photos.some(p => p.chapterId === c.id));
    box.textContent = '';
    if (used.length) {
      const chips = document.createElement('div'); chips.className = 'mq-chips';
      for (const [id, label] of [['', 'Tutte'], ...used.map(c => [c.id, c.titolo])]) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.setAttribute('aria-pressed', String(id === active));
        b.onclick = () => { box.dataset.chapter = id; renderGallery(slot); };
        chips.append(b);
      }
      box.append(chips);
    }
    const grid = document.createElement('div'); grid.className = 'mq-thumbs';
    for (const photo of galleryData.photos.filter(p => !active || p.chapterId === active)) {
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', photo.name || 'Foto');
      b.style.backgroundImage = `url("${String(photo.thumbnailUrl || photo.url).replace(/"/g, '%22')}")`;
      b.setAttribute('aria-pressed', String(picked[slot] === photo.id));
      b.disabled = locked;
      b.onclick = () => { picked[slot] = photo.id; renderGallery(slot); notify('pick-gallery', {slot, photoId: photo.id}); };
      grid.append(b);
    }
    if (!galleryData.photos.length) { const p = document.createElement('p'); p.textContent = 'Caricamento della galleria…'; grid.append(p); }
    box.append(grid);
  }
  function setPhone(value, openIn3d) {
    phone = value === true;
    startIn3d = openIn3d === true;
    document.body.classList.toggle('phone', phone); document.body.classList.toggle('mq-phone', phone);
    if (phone) for (const d of document.querySelectorAll('.material-category')) d.open = true;
    updateSummary();
    goStep(step, {focus: false});
    if (phone && locked && startIn3d) document.body.classList.add('mq-3d');
  }
  $('pipOpen').onclick = () => document.body.classList.add('mq-3d');
  $('pipClose').onclick = () => document.body.classList.remove('mq-3d');
  $('closeHost').onclick = () => notify('close');
  $('editAgain').onclick = () => goStep(0);
  $('submitHost').onclick = () => notify('submit');

  for (const b of document.querySelectorAll('[data-pick]')) b.onclick = () => notify('pick-photo', {slot: b.dataset.pick.split(':')[0], source: b.dataset.pick.split(':')[1]});
  window.addEventListener('message', async event => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.channel !== 'memorie-mockup-v1') return;
    const data = event.data;
    try {
      if (data.type === 'apply') {
        notify('busy', {busy: true});
        await applyFromHost(data);
        notify('busy', {busy: false});
        emitChange(true);
        notify('applied');
      } else if (data.type === 'lock') applyLock(data.readOnly);
      else if (data.type === 'layout') setPhone(data.phone, data.startIn3d);
      else if (data.type === 'gallery') { galleryData = {photos: data.photos || [], chapters: data.chapters || []}; renderGallery('cover'); }
      else if (data.type === 'status') { $('hostStatus').textContent = data.text || ''; $('submitHost').disabled = !data.canSubmit; $('submitHost').textContent = data.submitLabel || 'Invia allo studio'; }
      else if (data.type === 'export') {
        try { notify('exported', {requestId: data.requestId, previews: exportViews(), configuration: currentConfiguration()}); }
        catch (error) { console.error(error); notify('export-error', {requestId: data.requestId}); }
      }
    } catch (error) { console.error(error); notify('busy', {busy: false}); notify('fatal-error', {message: 'Impossibile applicare le scelte'}); }
  });
}
notify('ready');
