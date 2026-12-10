import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FlightAudio } from './audio.js';

// ============================================================================
// 1. RENDERER, SCENE, LIGHTING & ATMOSPHERE
// ============================================================================
const canvas = document.getElementById('scene');
const hudCanvas = document.getElementById('hud-canvas');
const hudCtx = hudCanvas.getContext('2d');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x88b4d8, 0.000145);

const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.4, 22000);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.72;

// Golden-hour sunlit sky dome
const sunDir = new THREE.Vector3(0.55, 0.34, -0.76).normalize();
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  uniforms: {
    sunDir: { value: sunDir },
    topColor: { value: new THREE.Color(0x0c2d5c) },
    midColor: { value: new THREE.Color(0x4b89c4) },
    horizonColor: { value: new THREE.Color(0xdbe8f4) },
    sunColor: { value: new THREE.Color(0xfff1c4) },
  },
  vertexShader: `
    varying vec3 vWorldDir;
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldDir = normalize(position);
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: `
    uniform vec3 sunDir;
    uniform vec3 topColor;
    uniform vec3 midColor;
    uniform vec3 horizonColor;
    uniform vec3 sunColor;
    varying vec3 vWorldDir;
    void main() {
      vec3 d = normalize(vWorldDir);
      float h = clamp(d.y, 0.0, 1.0);
      vec3 col = mix(horizonColor, midColor, pow(h, 0.45));
      col = mix(col, topColor, pow(h, 1.25));
      float sunAmt = max(dot(d, sunDir), 0.0);
      col += sunColor * pow(sunAmt, 14.0) * 0.32;
      col += vec3(1.0, 0.98, 0.9) * smoothstep(0.9982, 0.9994, sunAmt) * 1.4;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
scene.add(new THREE.Mesh(new THREE.SphereGeometry(16000, 32, 20), skyMat));

const sunLight = new THREE.DirectionalLight(0xfff3dc, 2.7);
sunLight.position.copy(sunDir).multiplyScalar(1500);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 200;
sunLight.shadow.camera.far = 3600;
const dCam = 180;
sunLight.shadow.camera.left = -dCam;
sunLight.shadow.camera.right = dCam;
sunLight.shadow.camera.top = dCam;
sunLight.shadow.camera.bottom = -dCam;
scene.add(sunLight);
scene.add(sunLight.target);
scene.add(new THREE.HemisphereLight(0x9ed0ff, 0x2a4052, 0.95));

// ============================================================================
// 2. PROCEDURAL ARCHIPELAGO TERRAIN, OCEAN, RUNWAY & CLOUDS
// ============================================================================
function fbmNoise(x, z) {
  let v = 0;
  v += Math.sin(x * 0.00085 + 0.4) * Math.cos(z * 0.00085 - 0.3) * 0.50;
  v += Math.sin((x * 0.0017 - z * 0.0013) + 1.7) * 0.28;
  v += Math.cos((x * 0.0031 + z * 0.0029) - 0.9) * 0.14;
  v += Math.sin((x * 0.0064 - z * 0.0052) + 2.3) * 0.08;
  return v;
}

function computeRawTerrain(x, z) {
  const distFromCenter = Math.hypot(x, z + 1500);
  const n = fbmNoise(x, z);
  const ridge = 1.0 - Math.abs(Math.sin(x * 0.0012 + z * 0.0009 + n * 1.4));
  let h = (n * 0.65 + ridge * ridge * 0.72 - 0.38) * 520;
  const valleyMask = Math.exp(-Math.pow((x - Math.sin(z * 0.0008) * 320) / 480, 2));
  h -= valleyMask * 190;
  const ringBoost = Math.max(0, (distFromCenter - 1600) / 2600);
  h += Math.min(ringBoost, 1.3) * 140 * Math.max(0, n + 0.4);
  const fade = Math.max(0, 1 - Math.max(0, distFromCenter - 5200) / 2200);
  return h * fade - (1 - fade) * 40;
}

const RUNWAYS = [
  { name: 'ALPHA BASE', x: 0, zCenter: -130, zMin: -470, zMax: 210, halfW: 25, y: 8.5, tower: new THREE.Vector3(52, 46, -100) },
  { name: 'BRAVO BASE', x: 0, zCenter: -2530, zMin: -2870, zMax: -2190, halfW: 25, y: 8.5, tower: new THREE.Vector3(-52, 46, -2530) },
];

function getTerrainHeight(x, z) {
  // Flatten South (Alpha) & North (Bravo) airbase islands to y=8.0
  for (const rwy of RUNWAYS) {
    const rx = Math.max(0, Math.abs(x - rwy.x) - 85);
    const rz = z < (rwy.zMin - 50) ? ((rwy.zMin - 50) - z) : (z > (rwy.zMax + 50) ? z - (rwy.zMax + 50) : 0);
    const dist = Math.hypot(rx, rz);
    if (dist < 120) {
      const t = Math.max(0, Math.min(1, (dist - 25) / 95));
      const smooth = t * t * (3 - 2 * t);
      return 8.0 * (1 - smooth) + computeRawTerrain(x, z) * smooth;
    }
  }
  // Carve clear approach & flat deck for the Mountain Blast Tunnel at (640, -880)
  const tx = Math.max(0, Math.abs(x - 640) - 52);
  const tz = Math.max(0, Math.abs(z - (-880)) - 260);
  const tDist = Math.hypot(tx, tz);
  if (tDist < 90) {
    const t = Math.max(0, Math.min(1, (tDist - 15) / 75));
    const smooth = t * t * (3 - 2 * t);
    return 66.0 * (1 - smooth) + computeRawTerrain(x, z) * smooth;
  }
  return computeRawTerrain(x, z);
}

// Build Terrain Mesh
const TERRAIN_SIZE = 14000;
const TERRAIN_SEG = 200;
const terrainGeo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEG, TERRAIN_SEG);
terrainGeo.rotateX(-Math.PI / 2);

const posAttr = terrainGeo.attributes.position;
const colors = new Float32Array(posAttr.count * 3);
const cSand = new THREE.Color(0xc2b28a);
const cGrass = new THREE.Color(0x3a6445);
const cForest = new THREE.Color(0x284735);
const cRock = new THREE.Color(0x5b636b);
const cSnow = new THREE.Color(0xeef5fc);
const tmpCol = new THREE.Color();

for (let i = 0; i < posAttr.count; i++) {
  const vx = posAttr.getX(i);
  const vz = posAttr.getZ(i);
  const vy = getTerrainHeight(vx, vz);
  posAttr.setY(i, vy);
  if (vy < 6) tmpCol.copy(cSand);
  else if (vy < 75) tmpCol.copy(cGrass).lerp(cForest, (vy - 6) / 69);
  else if (vy < 210) tmpCol.copy(cForest).lerp(cRock, (vy - 75) / 135);
  else if (vy < 320) tmpCol.copy(cRock).lerp(cSnow, (vy - 210) / 110);
  else tmpCol.copy(cSnow);
  colors[i * 3] = tmpCol.r;
  colors[i * 3 + 1] = tmpCol.g;
  colors[i * 3 + 2] = tmpCol.b;
}
terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
terrainGeo.computeVertexNormals();

const terrainMesh = new THREE.Mesh(
  terrainGeo,
  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.04, flatShading: true })
);
terrainMesh.receiveShadow = true;
scene.add(terrainMesh);

const oceanMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(36000, 36000, 1, 1),
  new THREE.MeshStandardMaterial({ color: 0x0d3b66, roughness: 0.16, metalness: 0.65 })
);
oceanMesh.rotation.x = -Math.PI / 2;
scene.add(oceanMesh);

// Dual Airbase Runways & Control Towers (Alpha South + Bravo North)
const runwayGroup = new THREE.Group();
const towerBeacons = [];
const stripeMat = new THREE.MeshBasicMaterial({ color: 0xe8eef5 });
const threshMat = new THREE.MeshBasicMaterial({ color: 0x4ade80 });
const edgeLightMat = new THREE.MeshBasicMaterial({ color: 0x56f0ff });
const towerMat = new THREE.MeshStandardMaterial({ color: 0x9aa7b5, roughness: 0.5, metalness: 0.2 });
const towerGlassMat = new THREE.MeshStandardMaterial({ color: 0x1e384d, roughness: 0.12, metalness: 0.8 });

RUNWAYS.forEach((rwy) => {
  const len = rwy.zMax - rwy.zMin;
  const asphalt = new THREE.Mesh(
    new THREE.BoxGeometry(46, 0.6, len),
    new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.85 })
  );
  asphalt.position.set(rwy.x, rwy.y - 0.3, rwy.zCenter);
  asphalt.receiveShadow = true;
  runwayGroup.add(asphalt);

  // Threshold green light bars at both ends
  [rwy.zMin + 6, rwy.zMax - 6].forEach((tz) => {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(38, 0.2, 3.0), threshMat);
    bar.position.set(rwy.x, rwy.y + 0.08, tz);
    runwayGroup.add(bar);
  });

  // Centerline dashes & edge lights
  for (let z = rwy.zMin + 24; z <= rwy.zMax - 24; z += 36) {
    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.15, 16), stripeMat);
    dash.position.set(rwy.x, rwy.y + 0.05, z);
    runwayGroup.add(dash);
    const lLight = new THREE.Mesh(new THREE.SphereGeometry(0.9, 6, 6), edgeLightMat);
    lLight.position.set(rwy.x - 22, rwy.y + 0.6, z);
    runwayGroup.add(lLight);
    const rLight = lLight.clone();
    rLight.position.x = rwy.x + 22;
    runwayGroup.add(rLight);
  }

  // Control Tower
  const towerBase = new THREE.Mesh(new THREE.BoxGeometry(14, 34, 14), towerMat);
  towerBase.position.set(rwy.tower.x, 25, rwy.tower.z);
  runwayGroup.add(towerBase);
  const towerCab = new THREE.Mesh(new THREE.CylinderGeometry(11, 8, 8, 8), towerGlassMat);
  towerCab.position.set(rwy.tower.x, 46, rwy.tower.z);
  runwayGroup.add(towerCab);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.8, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff3b3b }));
  beacon.position.set(rwy.tower.x, 53, rwy.tower.z);
  runwayGroup.add(beacon);
  towerBeacons.push(beacon);
});
scene.add(runwayGroup);

// ============================================================================
// 2B. STUNT OBSTACLES: ARCH BRIDGES, MOUNTAIN BLAST TUNNEL & SLALOM PYLONS
// ============================================================================
const stuntBridges = [];
const stuntPylons = [];
const stuntTunnel = { x: 640, yFloor: 68, zMin: -990, zMax: -770, halfW: 36, height: 46, entered: false, cooldown: 0 };

function buildStuntObstacles() {
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x384352, metalness: 0.72, roughness: 0.36 });
  const redPaintMat = new THREE.MeshStandardMaterial({ color: 0xd9383a, metalness: 0.35, roughness: 0.45 });
  const whitePaintMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.2, roughness: 0.5 });
  const glowCyan = new THREE.MeshBasicMaterial({ color: 0x38e8ff });
  const glowAmber = new THREE.MeshBasicMaterial({ color: 0xffb703 });
  const glowPink = new THREE.MeshBasicMaterial({ color: 0xf43f5e });

  // 1. Two Massive Fly-Under Arch Suspension Bridges
  const bridgeSpecs = [
    { name: 'WEST BAY BRIDGE', x: -520, z: -1150, spanX: 300, clearHalfX: 72, deckY: 74 },
    { name: 'NORTH GORGE BRIDGE', x: 440, z: -1950, spanX: 300, clearHalfX: 72, deckY: Math.max(76, getTerrainHeight(440, -1950) + 74) },
  ];
  bridgeSpecs.forEach((b) => {
    const g = new THREE.Group();
    g.position.set(b.x, 0, b.z);
    // Roadway deck
    const deck = new THREE.Mesh(new THREE.BoxGeometry(b.spanX, 5.5, 24), steelMat);
    deck.position.set(0, b.deckY, 0);
    g.add(deck);
    // Glowing under-deck guide strip
    const underStrip = new THREE.Mesh(new THREE.BoxGeometry(b.clearHalfX * 2 - 12, 1.2, 2.5), glowCyan);
    underStrip.position.set(0, b.deckY - 3.2, 0);
    g.add(underStrip);
    // Twin towering crimson bridge pylons + crossbeams + red beacons
    [-b.clearHalfX - 8, b.clearHalfX + 8].forEach((px) => {
      const hTower = b.deckY + 82;
      [-10, 10].forEach((pz) => {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(8, hTower, 8), redPaintMat);
        leg.position.set(px, hTower / 2 - 10, pz);
        g.add(leg);
      });
      const cross = new THREE.Mesh(new THREE.BoxGeometry(8, 6, 26), whitePaintMat);
      cross.position.set(px, b.deckY + 56, 0);
      g.add(cross);
      const bcn = new THREE.Mesh(new THREE.SphereGeometry(2.4, 8, 8), glowPink);
      bcn.position.set(px, hTower - 6, 0);
      g.add(bcn);
      towerBeacons.push(bcn);
    });
    // Steel parabolic overhead arch ribs
    for (let i = -5; i <= 5; i++) {
      const t = i / 5;
      const ax = t * (b.clearHalfX + 8);
      const ay = b.deckY + 54 * (1 - t * t);
      const rib = new THREE.Mesh(new THREE.BoxGeometry(28, 3.5, 22), steelMat);
      rib.position.set(ax, ay, 0);
      rib.rotation.z = -t * 0.62;
      g.add(rib);
    }
    scene.add(g);
    stuntBridges.push({ ...b, prevSide: 0, cooldown: 0 });
  });

  // 2. Colossal Armored Mountain Blast Tunnel (East Ridge: x=640, z=-990..-770)
  const tunGroup = new THREE.Group();
  const tLen = stuntTunnel.zMax - stuntTunnel.zMin;
  const tMidZ = (stuntTunnel.zMin + stuntTunnel.zMax) / 2;
  // Reinforced tunnel floor deck
  const tFloor = new THREE.Mesh(new THREE.BoxGeometry(stuntTunnel.halfW * 2 + 12, 4, tLen + 20), steelMat);
  tFloor.position.set(stuntTunnel.x, stuntTunnel.yFloor - 2, tMidZ);
  tunGroup.add(tFloor);
  // Vaulted half-cylinder outer shell + glowing interior chevron ribs
  const archGeo = new THREE.CylinderGeometry(stuntTunnel.halfW + 4, stuntTunnel.halfW + 4, tLen, 20, 1, true, 0, Math.PI);
  archGeo.rotateZ(Math.PI / 2);
  archGeo.rotateY(Math.PI / 2);
  const archMesh = new THREE.Mesh(
    archGeo,
    new THREE.MeshStandardMaterial({ color: 0x28313d, metalness: 0.65, roughness: 0.45, side: THREE.DoubleSide })
  );
  archMesh.position.set(stuntTunnel.x, stuntTunnel.yFloor + 2, tMidZ);
  tunGroup.add(archMesh);
  // Illuminated portal rings & interior ribs
  const ribGeo = new THREE.TorusGeometry(stuntTunnel.halfW + 1.5, 1.3, 8, 24, Math.PI);
  for (let z = stuntTunnel.zMin; z <= stuntTunnel.zMax; z += 27.5) {
    const isPortal = z === stuntTunnel.zMin || z === stuntTunnel.zMax;
    const rib = new THREE.Mesh(ribGeo, isPortal ? glowAmber : glowCyan);
    rib.position.set(stuntTunnel.x, stuntTunnel.yFloor + 2, z);
    tunGroup.add(rib);
  }
  scene.add(tunGroup);

  // 3. Three Towering Red-Bull-Style Slalom Pylon Gates
  const pylonSpecs = [
    { name: 'BAY SLALOM GATE', x: -320, z: -580, halfGap: 34, height: 175 },
    { name: 'CANYON SLALOM GATE', x: 240, z: -1480, halfGap: 34, height: 175 },
    { name: 'NORTH STRAIT GATE', x: -280, z: -2100, halfGap: 34, height: 175 },
  ];
  pylonSpecs.forEach((p) => {
    const baseY = Math.max(0, getTerrainHeight(p.x, p.z));
    const g = new THREE.Group();
    g.position.set(p.x, baseY, p.z);
    [-p.halfGap, p.halfGap].forEach((ox) => {
      const segs = 6;
      const segH = p.height / segs;
      for (let s = 0; s < segs; s++) {
        const rBot = 7.5 * (1 - s / (segs + 1));
        const rTop = 7.5 * (1 - (s + 1) / (segs + 1));
        const cone = new THREE.Mesh(
          new THREE.CylinderGeometry(rTop, rBot, segH, 8),
          s % 2 === 0 ? redPaintMat : whitePaintMat
        );
        cone.position.set(ox, s * segH + segH / 2, 0);
        g.add(cone);
      }
      const tip = new THREE.Mesh(new THREE.SphereGeometry(3.2, 8, 8), glowPink);
      tip.position.set(ox, p.height + 2, 0);
      g.add(tip);
      towerBeacons.push(tip);
    });
    // Translucent holographic top gate crossbar
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.7, p.halfGap * 2, 6),
      new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.45 })
    );
    beam.rotation.z = Math.PI / 2;
    beam.position.set(0, p.height - 6, 0);
    g.add(beam);
    scene.add(g);
    stuntPylons.push({ ...p, baseY, prevSide: 0, cooldown: 0 });
  });
}
buildStuntObstacles();

// Deterministic Cloud Deck (same clouds for every LAN player!)
function seededRand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}
const cloudGroup = new THREE.Group();
const cloudMat = new THREE.MeshStandardMaterial({
  color: 0xf4f8fc, roughness: 0.95, metalness: 0.0, transparent: true, opacity: 0.86, flatShading: true,
});
const puffGeo = new THREE.IcosahedronGeometry(1, 1);
for (let i = 0; i < 65; i++) {
  const cluster = new THREE.Group();
  const angle = seededRand(i * 3 + 1) * Math.PI * 2;
  const radius = 350 + seededRand(i * 3 + 2) * 5200;
  cluster.position.set(
    Math.cos(angle) * radius,
    340 + seededRand(i * 3 + 3) * 480,
    Math.sin(angle) * radius - 1000
  );
  const puffs = 3 + Math.floor(seededRand(i * 7 + 4) * 4);
  for (let p = 0; p < puffs; p++) {
    const m = new THREE.Mesh(puffGeo, cloudMat);
    const s = 32 + seededRand(i * 19 + p * 5) * 46;
    m.scale.set(s * 1.45, s * 0.58, s * 1.15);
    m.position.set(
      (seededRand(i * 11 + p) - 0.5) * 95,
      (seededRand(i * 13 + p) - 0.5) * 20,
      (seededRand(i * 17 + p) - 0.5) * 75
    );
    cluster.add(m);
  }
  cloudGroup.add(cluster);
}
scene.add(cloudGroup);

// ============================================================================
// 3. LOAD EXACT RAPTOR.GLB + REMOTE PLAYER JET CLONER
// ============================================================================
const jetGroup = new THREE.Group();
scene.add(jetGroup);

let raptorLoaded = false;
let raptorTemplate = null;
let abMaterials = [];
const plumePairs = [];

function createAfterburnerPlume(parentGroup, xOffset) {
  const g = new THREE.Group();
  g.position.set(xOffset, 0.02, 8.75);

  const outerGeo = new THREE.ConeGeometry(0.46, 5.2, 14, 1, true);
  outerGeo.rotateX(Math.PI / 2);
  outerGeo.translate(0, 0, 2.6);
  const outerMat = new THREE.MeshBasicMaterial({
    color: 0x3898ff, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const outerCone = new THREE.Mesh(outerGeo, outerMat);

  const innerGeo = new THREE.ConeGeometry(0.24, 3.0, 12, 1, true);
  innerGeo.rotateX(Math.PI / 2);
  innerGeo.translate(0, 0, 1.5);
  const innerMat = new THREE.MeshBasicMaterial({
    color: 0xffc864, transparent: true, opacity: 0.85,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const innerCone = new THREE.Mesh(innerGeo, innerMat);

  g.add(outerCone, innerCone);
  parentGroup.add(g);
  return { group: g, outerMat, innerMat };
}
plumePairs.push(createAfterburnerPlume(jetGroup, -0.68), createAfterburnerPlume(jetGroup, 0.68));

const abLight = new THREE.PointLight(0x5ea8ff, 3, 28);
abLight.position.set(0, 0.1, 10.5);
jetGroup.add(abLight);

// Retractable 3-Point Tricycle Landing Gear mounted cleanly under Raptor belly
const gearPivots = [];
function buildLandingGear() {
  const strutMat = new THREE.MeshStandardMaterial({ color: 0xb8c4d0, metalness: 0.85, roughness: 0.25 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x15181e, roughness: 0.9, metalness: 0.05 });

  function makeLeg(x, y, z, strutLen, wheelR, dual) {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, z);
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.09, strutLen, 8), strutMat);
    strut.position.y = -strutLen / 2;
    pivot.add(strut);
    const wheelGeo = new THREE.CylinderGeometry(wheelR, wheelR, 0.22, 14);
    wheelGeo.rotateZ(Math.PI / 2);
    if (dual) {
      [-0.22, 0.22].forEach((ox) => {
        const w = new THREE.Mesh(wheelGeo, tireMat);
        w.position.set(ox, -strutLen, 0);
        pivot.add(w);
      });
    } else {
      const w = new THREE.Mesh(wheelGeo, tireMat);
      w.position.set(0, -strutLen, 0);
      pivot.add(w);
    }
    jetGroup.add(pivot);
    gearPivots.push(pivot);
  }
  // Nose gear (forward chin) + Left/Right main gear (under wings)
  makeLeg(0, -0.55, -5.0, 1.32, 0.27, true);
  makeLeg(-1.95, -0.45, 0.9, 1.36, 0.36, false);
  makeLeg(1.95, -0.45, 0.9, 1.36, 0.36, false);
}
buildLandingGear();

// Wingtip ribbon contrails
const TRAIL_POINTS = 48;
function createWingtipTrail() {
  const positions = new Float32Array(TRAIL_POINTS * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({ color: 0xe6f4ff, transparent: true, opacity: 0.42 });
  const line = new THREE.Line(geo, mat);
  line.frustumCulled = false;
  scene.add(line);
  return { line, positions, mat, history: [] };
}
const leftTrail = createWingtipTrail();
const rightTrail = createWingtipTrail();
const leftTipLocal = new THREE.Vector3(-6.78, -0.14, 2.27);
const rightTipLocal = new THREE.Vector3(6.78, -0.14, 2.27);

function prepareRaptorModel(srcScene, isLocal) {
  const model = srcScene.clone(true);
  model.rotation.y = Math.PI;
  model.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = isLocal;
      obj.receiveShadow = isLocal;
      const m = obj.material;
      if (m) {
        if (isLocal && (m.name === 'afterburner_blue' || m.name === 'afterburner_core')) {
          abMaterials.push(m);
        }
        if (obj.name === 'nav_light_left') {
          obj.material = m.clone();
          obj.material.color.setRGB(0.15, 0.95, 0.35);
          obj.material.emissive.setRGB(0.1, 1.0, 0.32);
          obj.material.emissiveIntensity = 2.6;
        } else if (obj.name === 'nav_light_right') {
          obj.material = m.clone();
          obj.material.color.setRGB(0.98, 0.16, 0.14);
          obj.material.emissive.setRGB(1.0, 0.12, 0.1);
          obj.material.emissiveIntensity = 2.6;
        }
      }
    }
  });
  return model;
}

// Remote LAN players map: id -> { group, targetPos, targetQuat, plumes, beaconMat, meta }
const remoteJets = new Map();

function ensureRemoteJet(pMeta) {
  let r = remoteJets.get(pMeta.id);
  if (!r) {
    const group = new THREE.Group();
    if (raptorTemplate) {
      group.add(prepareRaptorModel(raptorTemplate, false));
    }
    const plumes = [
      createAfterburnerPlume(group, -0.68),
      createAfterburnerPlume(group, 0.68),
    ];
    // High-visibility squadron beacon stripe above spine so teams are readable at range
    const beaconMat = new THREE.MeshBasicMaterial({ color: pMeta.color || '#38bdf8' });
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 3.2), beaconMat);
    beacon.position.set(0, 1.55, 1.0);
    group.add(beacon);

    scene.add(group);
    r = {
      group,
      plumes,
      beaconMat,
      targetPos: new THREE.Vector3(0, 120, 160),
      targetQuat: new THREE.Quaternion(),
      boosting: false,
      alive: true,
      hp: 100,
      meta: pMeta,
    };
    remoteJets.set(pMeta.id, r);
  } else {
    r.meta = pMeta;
    r.beaconMat.color.set(pMeta.color || '#38bdf8');
    if (raptorTemplate && r.group.children.length < 4) {
      r.group.add(prepareRaptorModel(raptorTemplate, false));
    }
  }
  return r;
}

function removeRemoteJet(id) {
  const r = remoteJets.get(id);
  if (!r) return;
  scene.remove(r.group);
  remoteJets.delete(id);
}

const loader = new GLTFLoader();
loader.load(
  './raptor.glb',
  (gltf) => {
    raptorTemplate = gltf.scene;
    jetGroup.add(prepareRaptorModel(raptorTemplate, true));
    // Backfill any remote players who connected before GLB finished
    for (const r of remoteJets.values()) {
      if (r.group.children.length < 4) {
        r.group.add(prepareRaptorModel(raptorTemplate, false));
      }
    }
    raptorLoaded = true;
    updateLobbyButtons();
    refreshSavedClipsUI();
  },
  undefined,
  (err) => {
    console.error('Failed to load raptor.glb:', err);
    document.getElementById('btn-launch').textContent = 'FAILED TO LOAD RAPTOR.GLB';
  }
);

// ============================================================================
// 4. SKY RINGS, SYNCHRONIZED DRONES, PROJECTILES & EXPLOSIONS
// ============================================================================
const rings = [];
const RING_RADIUS = 30;
const ringGeo = new THREE.TorusGeometry(RING_RADIUS, 1.8, 12, 36);
const ringInnerGeo = new THREE.TorusGeometry(RING_RADIUS - 3.0, 0.55, 8, 36);

function buildRingCourse() {
  const waypoints = [
    [0, 120, -680], [130, 145, -1180], [290, 175, -1720], [110, 140, -2300],
    [-260, 180, -2780], [-680, 240, -2550], [-980, 290, -1950], [-820, 230, -1250],
    [-460, 165, -720], [-180, 220, -150], [240, 270, 280], [680, 210, -80],
    [820, 185, -720], [520, 150, -1350], [140, 115, -360], [0, 95, 220],
  ];
  waypoints.forEach((wp, idx) => {
    const groundY = Math.max(0, getTerrainHeight(wp[0], wp[2]));
    const y = Math.max(wp[1], groundY + 75);
    const g = new THREE.Group();
    g.position.set(wp[0], y, wp[2]);
    const next = waypoints[(idx + 1) % waypoints.length];
    g.lookAt(next[0], Math.max(next[1], Math.max(0, getTerrainHeight(next[0], next[2])) + 75), next[2]);

    const mat = new THREE.MeshStandardMaterial({
      color: 0x38e8ff, emissive: 0x00b4d8, emissiveIntensity: 1.2, roughness: 0.25, metalness: 0.6,
    });
    const innerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 });
    g.add(new THREE.Mesh(ringGeo, mat), new THREE.Mesh(ringInnerGeo, innerMat));
    scene.add(g);
    rings.push({ group: g, mat, innerMat });
  });
}
buildRingCourse();

// Deterministic synchronized Rogue Drones (driven by serverNow so all LAN players see exact same positions!)
const drones = [];
function createDroneMesh() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.OctahedronGeometry(5.5, 0),
    new THREE.MeshStandardMaterial({ color: 0x1e222b, metalness: 0.75, roughness: 0.3 })
  );
  body.scale.set(1.0, 0.55, 1.9);
  const wing = new THREE.Mesh(
    new THREE.BoxGeometry(22, 0.9, 5.5),
    new THREE.MeshStandardMaterial({ color: 0x2e3440, metalness: 0.6, roughness: 0.4 })
  );
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(2.4, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0xff3b3b })
  );
  core.position.set(0, 1.1, 0);
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(6.8, 0.45, 6, 20),
    new THREE.MeshBasicMaterial({ color: 0xff5a36, transparent: true, opacity: 0.65 })
  );
  halo.rotation.x = Math.PI / 2;
  g.add(body, wing, core, halo);
  return g;
}

for (let i = 0; i < 10; i++) {
  const mesh = createDroneMesh();
  scene.add(mesh);
  const angle = (i / 10) * Math.PI * 2;
  drones.push({
    id: i,
    mesh,
    orbitCenter: new THREE.Vector3(
      Math.cos(angle) * (650 + (i % 3) * 420),
      190 + (i % 4) * 55,
      Math.sin(angle) * (650 + (i % 3) * 420) - 1100
    ),
    orbitRadius: 210 + (i % 3) * 110,
    orbitSpeed: (0.28 + (i % 4) * 0.08) * (i % 2 === 0 ? 1 : -1),
    baseAngle: (i * 1.73) % (Math.PI * 2),
    alive: true,
    respawnTimer: 0,
  });
}

// Projectiles & Explosions
const projectiles = [];
const missileGeo = new THREE.CylinderGeometry(0.22, 0.28, 4.0, 8);
missileGeo.rotateX(Math.PI / 2);
const boltGeo = new THREE.CylinderGeometry(0.18, 0.18, 7.2, 6);
boltGeo.rotateX(Math.PI / 2);

const explosions = [];
const sparkGeo = new THREE.DodecahedronGeometry(1.4, 0);

function spawnExplosion(pos, scale = 1.0) {
  const p = Array.isArray(pos) ? new THREE.Vector3(pos[0], pos[1], pos[2]) : pos;
  if (p.distanceTo(camera.position) < 2800) audio.playExplosion();
  for (let i = 0; i < 20; i++) {
    const isFire = i < 13;
    const mat = new THREE.MeshBasicMaterial({
      color: isFire ? (Math.random() > 0.4 ? 0xff9a2e : 0xffe478) : 0x444b54,
      transparent: true,
      opacity: 0.95,
    });
    const m = new THREE.Mesh(sparkGeo, mat);
    m.position.copy(p);
    const vel = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5)
      .normalize()
      .multiplyScalar((25 + Math.random() * 85) * scale);
    scene.add(m);
    explosions.push({ mesh: m, mat, vel, life: 0.7 + Math.random() * 0.5, maxLife: 1.2, scale });
  }
}

// ============================================================================
// 5. NETWORK / MULTIPLAYER STATE + SOLO FALLBACK
// ============================================================================
const audio = new FlightAudio();
const keys = {};
let invertPitch = false;
let camMode = 0;
const CAM_NAMES = ['CHASE', 'WINGMAN', 'COCKPIT'];
const RADAR_RANGES = [3000, 6000, 1500];
let radarRangeIdx = 0;

const net = {
  ws: null,
  connected: false,
  soloMode: false,
  myId: null,
  myName: localStorage.getItem('apex22_name') || `RAPTOR-${Math.floor(10 + Math.random() * 89)}`,
  myTeam: 'alpha',
  hostId: null,
  phase: 'lobby',        // 'lobby' | 'playing' | 'ended'
  mode: 'ffa',           // 'ffa' | 'teams'
  spawnMode: 'runway',   // 'runway' | 'air'
  durationSec: 180,
  timeRemaining: 180,
  activeRingIdx: 0,
  roster: [],
  teamScores: { alpha: 0, bravo: 0 },
  lanUrl: window.location.origin,
  serverTimeOffsetMs: 0,
  lastSendMs: 0,
};

const state = {
  pos: new THREE.Vector3(0, 105, 160),
  quat: new THREE.Quaternion(),
  speed: 155,
  throttle: 0.55,        // 0.0 (0% idle) .. 1.0 (100% mil power)
  minSpeed: 52,
  cruiseSpeed: 155,
  maxMilSpeed: 270,
  maxSpeed: 390,
  boost: 100,
  hp: 100,
  alive: true,
  grounded: false,
  gearDown: false,
  gearDeploy: 0,         // 0 = retracted, 1 = deployed
  groundYaw: 0,
  takeoffAwarded: false,
  takeoffGrace: 0,
  landingCooldown: 0,
  rollAccum: 0,
  rollTimer: 0,
  invertedTimer: 0,
  skimTimer: 0,
  towerBuzzCooldown: 0,
  pitchRate: 0,
  rollRate: 0,
  yawRate: 0,
  gLoad: 1.0,
  score: 0,
  kills: 0,
  deaths: 0,
  ringsPassed: 0,
  dronesDestroyed: 0,
  fireCooldown: 0,
  lockedTarget: null, // { kind: 'player'|'drone', id, posObj }
  lockProgress: 0,
  shake: 0,
  toastTimer: 0,
  missileWarnTimer: 0,
  soloRespawnTimer: 0,
};

const camSmoothPos = new THREE.Vector3(0, 118, 200);
const camSmoothLook = new THREE.Vector3(0, 105, 80);

// ============================================================================
// 6. DOM REFS & LOBBY / HUD BINDINGS
// ============================================================================
const overlay = document.getElementById('overlay');
const lobbyView = document.getElementById('lobby-view');
const resultsView = document.getElementById('results-view');
const hudUi = document.getElementById('hud-ui');
const sbModal = document.getElementById('scoreboard-modal');
const killcamOverlay = document.getElementById('killcam-overlay');
const kcModeLabel = document.getElementById('kc-mode-label');
const kcReplayTime = document.getElementById('kc-replay-time');
const kcKillerText = document.getElementById('kc-killer-text');
const kcWeaponBadge = document.getElementById('kc-weapon-badge');
const kcRespawnText = document.getElementById('kc-respawn-text');

// ============================================================================
// 5B. 5-SECOND RING-BUFFER KILLCAM REPLAY ENGINE
// ============================================================================
const replayBuf = [];       // [{ t, actors: Map<key, {pos, quat, boosting, alive}> }]
const replayShots = [];     // [{ t, isMissile, pos, vel, quat, ownerId }]
let lastRecordMs = 0;

const killcam = {
  active: false,
  duration: 5.0,
  elapsed: 0,
  frames: [],
  shots: [],
  shotSpawned: [],
  tempMeshes: [],
  killerId: null,
  deathTime: 0,
  startTime: 0,
  playTime: 0,
  impactPos: new THREE.Vector3(),
  impactTriggered: false,
  camPos: new THREE.Vector3(),
  camLook: new THREE.Vector3(),
};

function recordReplayFrame(nowMs, boosting) {
  if (nowMs - lastRecordMs < 33) return; // ~30 Hz ring buffer
  lastRecordMs = nowMs;
  const actors = new Map();
  const localKey = net.myId ?? 'local';
  actors.set(localKey, {
    pos: [state.pos.x, state.pos.y, state.pos.z],
    quat: [state.quat.x, state.quat.y, state.quat.z, state.quat.w],
    boosting: !!boosting,
    alive: state.alive,
  });
  for (const [id, r] of remoteJets.entries()) {
    actors.set(id, {
      pos: [r.group.position.x, r.group.position.y, r.group.position.z],
      quat: [r.group.quaternion.x, r.group.quaternion.y, r.group.quaternion.z, r.group.quaternion.w],
      boosting: r.boosting,
      alive: r.alive,
    });
  }
  replayBuf.push({ t: nowMs, actors });
  const cutoff = nowMs - 25000; // Keep 25s for both 5s killcam & instant 20s stunt clips!
  while (replayBuf.length > 0 && replayBuf[0].t < cutoff) replayBuf.shift();
  while (replayShots.length > 0 && replayShots[0].t < cutoff) replayShots.shift();

  // Also capture compact frame into stunt highlight buffer & manual recorder
  recordStuntFrame(nowMs, boosting);
}

// ============================================================================
// 5C. STUNT RECORDER + MULTI-ANGLE VARIABLE-SPEED REPLAY STUDIO + WEBM EXPORT
// ============================================================================
const STORAGE_CLIPS_KEY = 'apex22_stunt_clips_v1';
const highlightFrames = [];
const highlightShots = [];

const recorder = {
  active: false,
  startMs: 0,
  frames: [],
  shots: [],
};

const studio = {
  active: false,
  returnTo: 'lobby', // 'flight' | 'lobby'
  clip: null,
  playing: true,
  loop: true,
  speed: 1.0,
  playTimeMs: 0,
  camMode: 'orbit', // 'orbit' | 'chase' | 'flyby' | 'wingman' | 'nose' | 'cockpit'
  orbitYaw: 0.65,
  orbitPitch: 0.24,
  orbitDist: 28,
  dragging: false,
  lastPtrX: 0,
  lastPtrY: 0,
  flybyAnchor: new THREE.Vector3(),
  flybyReady: false,
  savedFlightState: null,
  tempShots: [],
  lastShotCursorMs: -1,
  mediaRecorder: null,
  videoChunks: [],
  recordingVideo: false,
  ghostJets: new Map(), // temporary remote jets for offline clip playback
};

function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }

function buildCompactFrame(nowMs, boosting) {
  const syncSec = (nowMs + net.serverTimeOffsetMs) / 1000;
  const h = [
    round2(state.pos.x), round2(state.pos.y), round2(state.pos.z),
    round4(state.quat.x), round4(state.quat.y), round4(state.quat.z), round4(state.quat.w),
    boosting ? 1 : 0,
    round2(state.gearDeploy),
  ];
  const o = [];
  for (const [id, r] of remoteJets.entries()) {
    if (!r.alive) continue;
    o.push([
      id,
      round2(r.group.position.x), round2(r.group.position.y), round2(r.group.position.z),
      round4(r.group.quaternion.x), round4(r.group.quaternion.y), round4(r.group.quaternion.z), round4(r.group.quaternion.w),
      r.boosting ? 1 : 0,
    ]);
  }
  return { t: nowMs, syncSec: round2(syncSec), h, o };
}

function recordStuntFrame(nowMs, boosting) {
  if (studio.active || killcam.active) return;
  const f = buildCompactFrame(nowMs, boosting);
  highlightFrames.push(f);
  const hlCut = nowMs - 24000;
  while (highlightFrames.length > 0 && highlightFrames[0].t < hlCut) highlightFrames.shift();
  while (highlightShots.length > 0 && highlightShots[0].t < hlCut) highlightShots.shift();

  if (recorder.active) {
    recorder.frames.push(f);
    const durSec = (nowMs - recorder.startMs) / 1000;
    const m = Math.floor(durSec / 60);
    const s = Math.floor(durSec % 60);
    recIndicator.textContent = `● REC ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    if (durSec >= 90) {
      stopRecordingAndReview();
    }
  }
}

function finalizeClipFromRaw(rawFrames, rawShots, label) {
  if (!rawFrames || rawFrames.length < 4) return null;
  const t0 = rawFrames[0].t;
  const tEnd = rawFrames[rawFrames.length - 1].t;
  const frames = rawFrames.map((f) => ({
    t: Math.round(f.t - t0),
    syncSec: f.syncSec,
    h: f.h,
    o: f.o,
  }));
  const shots = (rawShots || [])
    .filter((s) => s.t >= t0 && s.t <= tEnd)
    .map((s) => ({
      t: Math.round(s.t - t0),
      m: s.isMissile ? 1 : 0,
      p: [round2(s.pos.x), round2(s.pos.y), round2(s.pos.z)],
      v: [round2(s.vel.x), round2(s.vel.y), round2(s.vel.z)],
      q: [round4(s.quat.x), round4(s.quat.y), round4(s.quat.z), round4(s.quat.w)],
    }));
  return {
    id: `clip_${Date.now()}`,
    name: label,
    createdAt: Date.now(),
    durationMs: Math.max(500, Math.round(tEnd - t0)),
    frames,
    shots,
  };
}

function toggleManualRecording() {
  if (net.phase !== 'playing' || !state.alive || studio.active || killcam.active) return;
  if (!recorder.active) {
    recorder.active = true;
    recorder.startMs = performance.now();
    recorder.frames = [];
    recorder.shots = [];
    btnRec.classList.add('recording');
    btnRec.textContent = '■ STOP [V]';
    recIndicator.classList.remove('hidden');
    recIndicator.textContent = '● REC 00:00';
    showToast('STUNT RECORDING STARTED — PRESS [V] TO STOP & REPLAY', 2.0);
  } else {
    stopRecordingAndReview();
  }
}

function stopRecordingAndReview() {
  if (!recorder.active) return;
  recorder.active = false;
  btnRec.classList.remove('recording');
  btnRec.textContent = '● REC [V]';
  recIndicator.classList.add('hidden');
  const nowStr = new Date().toTimeString().slice(0, 5);
  const clip = finalizeClipFromRaw(recorder.frames, recorder.shots, `${net.myName} STUNT ${nowStr}`);
  if (!clip) {
    showToast('CLIP TOO SHORT — FLY A FEW SECONDS FIRST', 1.6);
    return;
  }
  openReplayStudio(clip, 'flight');
}

function captureLast20sHighlight() {
  if (studio.active || killcam.active) return;
  const nowMs = performance.now();
  const cutoff = nowMs - 20000;
  const sliceFrames = highlightFrames.filter((f) => f.t >= cutoff);
  const sliceShots = highlightShots.filter((s) => s.t >= cutoff);
  const nowStr = new Date().toTimeString().slice(0, 5);
  const clip = finalizeClipFromRaw(sliceFrames, sliceShots, `${net.myName} HIGHLIGHT ${nowStr}`);
  if (!clip) {
    showToast('FLY A FEW SECONDS TO CAPTURE A HIGHLIGHT CLIP', 1.6);
    return;
  }
  openReplayStudio(clip, 'flight');
}

function loadSavedClips() {
  try {
    const raw = localStorage.getItem(STORAGE_CLIPS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeSavedClips(arr) {
  try {
    localStorage.setItem(STORAGE_CLIPS_KEY, JSON.stringify(arr));
    return true;
  } catch {
    return false;
  }
}

function refreshSavedClipsUI() {
  const clips = loadSavedClips();
  lobbySavedCount.textContent = clips.length;
  rsSavedCount.textContent = clips.length;
  btnOpenStudio.disabled = !raptorLoaded;

  rsClipsList.innerHTML = '';
  if (clips.length === 0) {
    rsClipsList.innerHTML = '<div style="font-size:11px;color:#94a3b8;padding:8px 2px;">No saved clips yet. Press [V] to record or [B] to grab the last 20s!</div>';
    return;
  }
  clips.forEach((c) => {
    const row = document.createElement('div');
    row.className = 'rs-clip-item';
    const dur = (c.durationMs / 1000).toFixed(1);
    row.innerHTML = `
      <div class="clip-meta">
        <strong>${c.name}</strong>
        <span class="clip-sub">${dur}s · ${c.frames.length} frames</span>
      </div>
      <div class="rs-clip-btns">
        <button class="mini-btn" data-play-clip="${c.id}">PLAY</button>
        <button class="mini-btn danger-btn" data-del-clip="${c.id}">✕</button>
      </div>
    `;
    row.querySelector('[data-play-clip]').addEventListener('click', () => {
      rsClipsDrawer.classList.add('hidden');
      loadClipIntoStudio(c);
    });
    row.querySelector('[data-del-clip]').addEventListener('click', () => {
      const next = loadSavedClips().filter((x) => x.id !== c.id);
      writeSavedClips(next);
      refreshSavedClipsUI();
    });
    rsClipsList.appendChild(row);
  });
}

function formatStudioTime(ms) {
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
}

function clearStudioTempMeshes() {
  for (const s of studio.tempShots) scene.remove(s.mesh);
  studio.tempShots.length = 0;
  for (const g of studio.ghostJets.values()) scene.remove(g.group);
  studio.ghostJets.clear();
}

function loadClipIntoStudio(clip) {
  clearStudioTempMeshes();
  studio.clip = clip;
  studio.playTimeMs = 0;
  studio.playing = true;
  studio.flybyReady = false;
  studio.lastShotCursorMs = -1;
  leftTrail.history.length = 0;
  rightTrail.history.length = 0;
  rsClipName.textContent = clip.name;
  rsTimeTot.textContent = formatStudioTime(clip.durationMs);
  rsTimeCur.textContent = formatStudioTime(0);
  rsScrubber.value = '0';
  rsBtnPlay.textContent = '❚❚';
}

function openReplayStudio(clip, returnTo = 'lobby') {
  stopKillcam();
  if (recorder.active) {
    recorder.active = false;
    btnRec.classList.remove('recording');
    btnRec.textContent = '● REC [V]';
    recIndicator.classList.add('hidden');
  }
  studio.active = true;
  studio.returnTo = returnTo;
  studio.savedFlightState = {
    pos: state.pos.clone(),
    quat: state.quat.clone(),
    gearDeploy: state.gearDeploy,
    alive: state.alive,
  };

  hudUi.classList.add('hidden');
  overlay.classList.add('hidden');
  sbModal.classList.add('hidden');
  killcamOverlay.classList.add('hidden');
  replayStudioEl.classList.remove('hidden');
  rsClipsDrawer.classList.add('hidden');
  hudCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  audio.updateEngine(0.2, 0);

  loadClipIntoStudio(clip);
  refreshSavedClipsUI();
}

function closeReplayStudio() {
  if (!studio.active) return;
  stopVideoExport();
  clearStudioTempMeshes();
  studio.active = false;
  replayStudioEl.classList.add('hidden');
  rsClipsDrawer.classList.add('hidden');

  if (studio.savedFlightState) {
    state.pos.copy(studio.savedFlightState.pos);
    state.quat.copy(studio.savedFlightState.quat);
    state.gearDeploy = studio.savedFlightState.gearDeploy;
    jetGroup.position.copy(state.pos);
    jetGroup.quaternion.copy(state.quat);
    jetGroup.visible = state.alive;
  }
  for (const r of remoteJets.values()) {
    r.group.position.copy(r.targetPos);
    r.group.quaternion.copy(r.targetQuat);
    r.group.visible = r.alive;
  }
  leftTrail.history.length = 0;
  rightTrail.history.length = 0;

  if (studio.returnTo === 'flight' && net.phase === 'playing') {
    hudUi.classList.remove('hidden');
  } else {
    overlay.classList.remove('hidden');
    lobbyView.classList.remove('hidden');
    resultsView.classList.add('hidden');
    audio.updateEngine(0, 0);
    updateLobbyButtons();
  }
}

function setStudioSpeed(spd) {
  studio.speed = THREE.MathUtils.clamp(Number(spd) || 1, 0.05, 3.0);
  rsSpeedSlider.value = String(studio.speed);
  rsSpeedVal.textContent = `${studio.speed.toFixed(2)}×`;
  rsSpeedBtns.forEach((b) => b.classList.toggle('active', Math.abs(Number(b.dataset.spd) - studio.speed) < 0.02));
}

function setStudioCam(mode) {
  studio.camMode = mode;
  studio.flybyReady = false;
  rsCamBtns.forEach((b) => b.classList.toggle('active', b.dataset.rcam === mode));
  rsCamHint.textContent = mode === 'orbit'
    ? 'FREE ORBIT: DRAG TO ROTATE 360° · SCROLL TO ZOOM · SWITCH SPEED LIVE'
    : `CAMERA: ${mode.toUpperCase()} · SWITCH ANGLES & SPEED LIVE · EXPORT .WEBM ANYTIME`;
}

function startVideoExport() {
  if (!studio.active || !studio.clip) return;
  if (studio.recordingVideo) {
    stopVideoExport();
    return;
  }
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
    showToast('VIDEO EXPORT NOT SUPPORTED IN THIS BROWSER', 2.2);
    return;
  }
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  try {
    const stream = canvas.captureStream(60);
    const mr = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 6_000_000 } : undefined);
    studio.videoChunks = [];
    mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) studio.videoChunks.push(e.data); };
    mr.onstop = () => {
      const blob = new Blob(studio.videoChunks, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = (studio.clip?.name || 'stunt').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      a.download = `apex22-${safeName}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      rsExportPill.classList.add('hidden');
      rsBtnExportWebm.classList.remove('recording');
      rsBtnExportWebm.textContent = 'EXPORT VIDEO (.WEBM)';
      studio.recordingVideo = false;
      studio.mediaRecorder = null;
    };
    studio.mediaRecorder = mr;
    studio.recordingVideo = true;
    // Start cleanly from beginning of clip at current speed & angle
    studio.playTimeMs = 0;
    studio.lastShotCursorMs = -1;
    studio.playing = true;
    studio.flybyReady = false;
    rsBtnPlay.textContent = '❚❚';
    rsExportPill.classList.remove('hidden');
    rsBtnExportWebm.classList.add('recording');
    rsBtnExportWebm.textContent = '■ STOP & SAVE VIDEO';
    mr.start(200);
  } catch (err) {
    console.error('Video export error:', err);
  }
}

function stopVideoExport() {
  if (studio.mediaRecorder && studio.mediaRecorder.state !== 'inactive') {
    studio.mediaRecorder.stop();
  }
}

const stPosA = new THREE.Vector3();
const stPosB = new THREE.Vector3();
const stPosNow = new THREE.Vector3();
const stQuatA = new THREE.Quaternion();
const stQuatB = new THREE.Quaternion();
const stQuatNow = new THREE.Quaternion();
const stVelDir = new THREE.Vector3();

function updateReplayStudio(dt, elapsed) {
  const clip = studio.clip;
  if (!clip || clip.frames.length < 2) return;

  if (studio.playing) {
    studio.playTimeMs += dt * 1000 * studio.speed;
    if (studio.playTimeMs >= clip.durationMs) {
      if (studio.recordingVideo) {
        studio.playTimeMs = clip.durationMs;
        stopVideoExport();
      }
      if (studio.loop) {
        studio.playTimeMs = 0;
        studio.lastShotCursorMs = -1;
        studio.flybyReady = false;
        leftTrail.history.length = 0;
        rightTrail.history.length = 0;
      } else {
        studio.playTimeMs = clip.durationMs;
        studio.playing = false;
        rsBtnPlay.textContent = '▶';
      }
    }
  }

  rsTimeCur.textContent = formatStudioTime(studio.playTimeMs);
  rsScrubber.value = String(Math.round((studio.playTimeMs / Math.max(1, clip.durationMs)) * 1000));

  // Locate bracketing frames
  const frames = clip.frames;
  let idx = 0;
  while (idx < frames.length - 2 && frames[idx + 1].t < studio.playTimeMs) idx++;
  const fA = frames[idx];
  const fB = frames[idx + 1];
  const span = Math.max(1, fB.t - fA.t);
  const alpha = THREE.MathUtils.clamp((studio.playTimeMs - fA.t) / span, 0, 1);

  // Interpolate hero Raptor
  stPosA.set(fA.h[0], fA.h[1], fA.h[2]);
  stPosB.set(fB.h[0], fB.h[1], fB.h[2]);
  stPosNow.copy(stPosA).lerp(stPosB, alpha);
  stQuatA.set(fA.h[3], fA.h[4], fA.h[5], fA.h[6]);
  stQuatB.set(fB.h[3], fB.h[4], fB.h[5], fB.h[6]);
  stQuatNow.copy(stQuatA).slerp(stQuatB, alpha);
  const heroBoost = fB.h[7] > 0;
  const heroGear = THREE.MathUtils.lerp(fA.h[8] || 0, fB.h[8] || 0, alpha);

  jetGroup.visible = true;
  jetGroup.position.copy(stPosNow);
  jetGroup.quaternion.copy(stQuatNow);
  jetGroup.updateMatrixWorld();

  // Animate landing gear & afterburner plumes in replay
  gearPivots.forEach((piv) => {
    piv.visible = heroGear > 0.03;
    piv.rotation.x = -(1 - heroGear) * (Math.PI * 0.52);
    piv.scale.setScalar(0.4 + 0.6 * heroGear);
  });
  const ab = heroBoost ? 1.0 : 0.35;
  const flick = 0.9 + Math.sin(elapsed * 45) * 0.1;
  plumePairs.forEach((p) => {
    p.group.scale.set(0.75 + ab * 0.42, 0.75 + ab * 0.42, (0.35 + ab * 1.4) * flick);
    p.outerMat.opacity = 0.25 + ab * 0.55;
    p.innerMat.opacity = 0.35 + ab * 0.65;
  });
  abLight.intensity = 1.5 + ab * 7.5 * flick;
  abMaterials.forEach((m) => (m.emissiveIntensity = 1.5 + ab * 3.2));

  sunLight.position.copy(stPosNow).addScaledVector(sunDir, 900);
  sunLight.target.position.copy(stPosNow);

  if (studio.playing) {
    updateTrail(leftTrail, leftTipLocal, heroBoost || stPosB.distanceTo(stPosA) > 4.2);
    updateTrail(rightTrail, rightTipLocal, heroBoost || stPosB.distanceTo(stPosA) > 4.2);
  }

  // Sync drones to recorded syncSec
  const recSyncSec = THREE.MathUtils.lerp(fA.syncSec || 0, fB.syncSec || 0, alpha);
  for (const d of drones) {
    const ang = d.baseAngle + recSyncSec * d.orbitSpeed;
    const nx = d.orbitCenter.x + Math.cos(ang) * d.orbitRadius;
    const nz = d.orbitCenter.z + Math.sin(ang) * d.orbitRadius;
    const ny = Math.max(d.orbitCenter.y + Math.sin(ang * 2) * 24, getTerrainHeight(nx, nz) + 65);
    d.mesh.position.set(nx, ny, nz);
    d.mesh.visible = true;
  }

  // Pose recorded other jets (using live remoteJets if present, else temporary cloned ghosts!)
  for (const r of remoteJets.values()) r.group.visible = false;
  for (const g of studio.ghostJets.values()) g.group.visible = false;
  const mapA = new Map((fA.o || []).map((arr) => [arr[0], arr]));
  for (const arrB of (fB.o || [])) {
    const id = arrB[0];
    const arrA = mapA.get(id) || arrB;
    let holder = remoteJets.get(id);
    if (!holder) {
      holder = studio.ghostJets.get(id);
      if (!holder && raptorTemplate) {
        const grp = new THREE.Group();
        grp.add(prepareRaptorModel(raptorTemplate, false));
        const pl = [createAfterburnerPlume(grp, -0.68), createAfterburnerPlume(grp, 0.68)];
        scene.add(grp);
        holder = { group: grp, plumes: pl };
        studio.ghostJets.set(id, holder);
      }
    }
    if (!holder) continue;
    holder.group.visible = true;
    holder.group.position.set(
      THREE.MathUtils.lerp(arrA[1], arrB[1], alpha),
      THREE.MathUtils.lerp(arrA[2], arrB[2], alpha),
      THREE.MathUtils.lerp(arrA[3], arrB[3], alpha)
    );
    kcQuatA.set(arrA[4], arrA[5], arrA[6], arrA[7]);
    kcQuatB.set(arrB[4], arrB[5], arrB[6], arrB[7]);
    holder.group.quaternion.copy(kcQuatA).slerp(kcQuatB, alpha);
    const oAb = arrB[8] ? 1.0 : 0.35;
    holder.plumes.forEach((p) => p.group.scale.set(0.8, 0.8, 0.4 + oAb * 1.2));
  }

  // Replay recorded weapon shots cleanly
  if (studio.playing && clip.shots && clip.shots.length > 0) {
    for (const s of clip.shots) {
      if (s.t > studio.lastShotCursorMs && s.t <= studio.playTimeMs) {
        const m = new THREE.Mesh(
          s.m ? missileGeo : boltGeo,
          new THREE.MeshBasicMaterial({ color: s.m ? 0xffe082 : 0x67ffba })
        );
        m.position.set(s.p[0], s.p[1], s.p[2]);
        m.quaternion.set(s.q[0], s.q[1], s.q[2], s.q[3]);
        scene.add(m);
        studio.tempShots.push({ mesh: m, vel: new THREE.Vector3(s.v[0], s.v[1], s.v[2]), life: s.m ? 4.0 : 1.6 });
      }
    }
    studio.lastShotCursorMs = studio.playTimeMs;
  }
  for (let i = studio.tempShots.length - 1; i >= 0; i--) {
    const p = studio.tempShots[i];
    if (studio.playing) {
      p.life -= dt * studio.speed;
      p.mesh.position.addScaledVector(p.vel, dt * studio.speed);
    }
    if (p.life <= 0) {
      scene.remove(p.mesh);
      studio.tempShots.splice(i, 1);
    }
  }

  // ---- 6 CINEMATIC REPLAY CAMERA ANGLES ----
  camera.up.set(0, 1, 0);
  if (studio.camMode === 'orbit') {
    if (pad.orbitX || pad.orbitY) {
      studio.orbitYaw -= pad.orbitX * 2.2 * dt;
      studio.orbitPitch = THREE.MathUtils.clamp(studio.orbitPitch + pad.orbitY * 1.6 * dt, -1.25, 1.35);
    }
    if (Math.abs(pad.zoom) > 0.08) {
      studio.orbitDist = THREE.MathUtils.clamp(studio.orbitDist * (1 + pad.zoom * 1.4 * dt), 10, 160);
    }
    const cx = stPosNow.x + Math.cos(studio.orbitPitch) * Math.sin(studio.orbitYaw) * studio.orbitDist;
    const cy = stPosNow.y + Math.sin(studio.orbitPitch) * studio.orbitDist;
    const cz = stPosNow.z + Math.cos(studio.orbitPitch) * Math.cos(studio.orbitYaw) * studio.orbitDist;
    camera.position.set(cx, Math.max(cy, getTerrainHeight(cx, cz) + 3), cz);
    camera.lookAt(stPosNow);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 58, 1 - Math.exp(-6 * dt));
  } else if (studio.camMode === 'chase') {
    const desPos = new THREE.Vector3(0, 6.2, 26.5).applyMatrix4(jetGroup.matrixWorld);
    const desLook = new THREE.Vector3(0, 1.5, -45).applyMatrix4(jetGroup.matrixWorld);
    camera.position.lerp(desPos, 1 - Math.exp(-9 * dt));
    camera.up.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(stQuatNow));
    camera.lookAt(desLook);
    camera.fov = THREE.MathUtils.lerp(camera.fov, heroBoost ? 76 : 62, 1 - Math.exp(-5 * dt));
  } else if (studio.camMode === 'wingman') {
    const desPos = new THREE.Vector3(12.5, 4.2, 15.5).applyMatrix4(jetGroup.matrixWorld);
    camera.position.lerp(desPos, 1 - Math.exp(-8 * dt));
    camera.lookAt(stPosNow);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 54, 1 - Math.exp(-5 * dt));
  } else if (studio.camMode === 'nose') {
    // Top-Gun reverse nose action cam looking back at pilot canopy & wings!
    const desPos = new THREE.Vector3(0, 2.5, -13.5).applyMatrix4(jetGroup.matrixWorld);
    const desLook = new THREE.Vector3(0, 0.8, 4.0).applyMatrix4(jetGroup.matrixWorld);
    camera.position.copy(desPos);
    camera.up.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(stQuatNow));
    camera.lookAt(desLook);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 66, 1 - Math.exp(-6 * dt));
  } else if (studio.camMode === 'cockpit') {
    camera.position.copy(new THREE.Vector3(0, 1.52, -3.55)).applyMatrix4(jetGroup.matrixWorld);
    camera.quaternion.copy(stQuatNow);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 66, 1 - Math.exp(-6 * dt));
  } else if (studio.camMode === 'flyby') {
    // Dramatic stationary airshow flyby cam that leaps ahead along flight path!
    stVelDir.set(0, 0, -1).applyQuaternion(stQuatNow).normalize();
    const distToAnchor = camera.position.distanceTo(stPosNow);
    const passedAnchor = stPosNow.clone().sub(studio.flybyAnchor).dot(stVelDir) > 135;
    if (!studio.flybyReady || passedAnchor || distToAnchor > 420) {
      const sideSign = Math.random() > 0.5 ? 1 : -1;
      const rightV = new THREE.Vector3(1, 0, 0).applyQuaternion(stQuatNow);
      studio.flybyAnchor
        .copy(stPosNow)
        .addScaledVector(stVelDir, 155)
        .addScaledVector(rightV, sideSign * 26)
        .add(new THREE.Vector3(0, 12, 0));
      const minG = Math.max(8, getTerrainHeight(studio.flybyAnchor.x, studio.flybyAnchor.z) + 10);
      studio.flybyAnchor.y = Math.max(studio.flybyAnchor.y, minG);
      studio.flybyReady = true;
    }
    camera.position.copy(studio.flybyAnchor);
    camera.lookAt(stPosNow);
    // Zoom in slightly when jet is distant, widen as it screams right past the lens!
    const dynFov = THREE.MathUtils.clamp(34 + (1 - Math.min(distToAnchor, 220) / 220) * 32, 34, 68);
    camera.fov = THREE.MathUtils.lerp(camera.fov, dynFov, 1 - Math.exp(-6 * dt));
  }
  camera.updateProjectionMatrix();
}

function startKillcam({ killerId = null, killerName = null, weapon = null, crashReason = null, duration = 5.0 }) {
  stopKillcam();
  const nowMs = performance.now();
  // Capture final moment into buffer if needed
  recordReplayFrame(nowMs + 40, false);

  killcam.active = true;
  killcam.duration = duration;
  killcam.elapsed = 0;
  killcam.killerId = killerId;
  killcam.impactTriggered = false;
  killcam.impactPos.copy(state.pos);
  killcam.frames = replayBuf.slice();
  killcam.shots = replayShots.slice();
  killcam.shotSpawned = new Array(killcam.shots.length).fill(false);

  if (killcam.frames.length >= 2) {
    killcam.deathTime = killcam.frames[killcam.frames.length - 1].t;
    killcam.startTime = Math.max(killcam.frames[0].t, killcam.deathTime - 4200);
  } else {
    killcam.deathTime = nowMs;
    killcam.startTime = nowMs;
  }
  killcam.playTime = killcam.startTime;

  // Configure cinema HUD text
  if (killerName) {
    kcModeLabel.textContent = 'KILLCAM REPLAY';
    kcKillerText.textContent = `SHOT DOWN BY ${killerName}`;
    kcWeaponBadge.textContent = weapon || 'FOX-3';
    kcWeaponBadge.classList.remove('hidden');
  } else {
    kcModeLabel.textContent = 'CRASH CAM REPLAY';
    kcKillerText.textContent = crashReason || 'AIRFRAME LOST';
    kcWeaponBadge.classList.add('hidden');
  }
  kcRespawnText.textContent = `RESPAWNING IN ${duration.toFixed(1)}s`;

  hudUi.classList.add('hidden');
  sbModal.classList.add('hidden');
  respawnBanner.classList.add('hidden');
  alertBanner.classList.add('hidden');
  missileBanner.classList.add('hidden');
  killcamOverlay.classList.remove('hidden');
  audio.updateEngine(0.25, 0);
}

function stopKillcam() {
  if (!killcam.active) return;
  killcam.active = false;
  killcamOverlay.classList.add('hidden');
  for (const m of killcam.tempMeshes) scene.remove(m.mesh);
  killcam.tempMeshes.length = 0;
  // Restore remote jets to their current live state immediately
  for (const r of remoteJets.values()) {
    r.group.position.copy(r.targetPos);
    r.group.quaternion.copy(r.targetQuat);
    r.group.visible = r.alive;
  }
  if (net.phase === 'playing' && overlay.classList.contains('hidden')) {
    hudUi.classList.remove('hidden');
  }
}

const kcPosA = new THREE.Vector3();
const kcPosB = new THREE.Vector3();
const kcQuatA = new THREE.Quaternion();
const kcQuatB = new THREE.Quaternion();
const kcVictimPos = new THREE.Vector3();
const kcKillerPos = new THREE.Vector3();
const kcKillerQuat = new THREE.Quaternion();

function sampleReplayActor(fA, fB, alpha, key, outPos, outQuat) {
  const a = fA.actors.get(key);
  const b = fB.actors.get(key);
  if (!a && !b) return null;
  const sA = a || b;
  const sB = b || a;
  kcPosA.set(sA.pos[0], sA.pos[1], sA.pos[2]);
  kcPosB.set(sB.pos[0], sB.pos[1], sB.pos[2]);
  outPos.copy(kcPosA).lerp(kcPosB, alpha);
  kcQuatA.set(sA.quat[0], sA.quat[1], sA.quat[2], sA.quat[3]);
  kcQuatB.set(sB.quat[0], sB.quat[1], sB.quat[2], sB.quat[3]);
  outQuat.copy(kcQuatA).slerp(kcQuatB, alpha);
  return { boosting: sB.boosting, alive: sA.alive };
}

function updateKillcam(dt, elapsed) {
  killcam.elapsed += dt;
  const remaining = Math.max(0, killcam.duration - killcam.elapsed);
  kcRespawnText.textContent = `RESPAWNING IN ${remaining.toFixed(1)}s`;

  // Time scaling: 1.0x during lead-up, eases into dramatic 0.55x slow-mo for the final 0.8s!
  const timeToImpactMs = killcam.deathTime - killcam.playTime;
  const timeScale = timeToImpactMs < 850 && timeToImpactMs > 0 ? 0.55 : 1.0;
  killcam.playTime = Math.min(killcam.deathTime, killcam.playTime + dt * 1000 * timeScale);

  const relSec = (killcam.playTime - killcam.deathTime) / 1000;
  kcReplayTime.textContent = relSec >= -0.02 ? 'IMPACT' : `T ${relSec.toFixed(1)}s`;

  const frames = killcam.frames;
  let hasKiller = false;
  const localKey = net.myId ?? 'local';

  if (frames.length >= 2) {
    // Locate bracketing frames for killcam.playTime
    let idx = 0;
    while (idx < frames.length - 2 && frames[idx + 1].t < killcam.playTime) idx++;
    const fA = frames[idx];
    const fB = frames[idx + 1];
    const span = Math.max(1, fB.t - fA.t);
    const alpha = THREE.MathUtils.clamp((killcam.playTime - fA.t) / span, 0, 1);

    // Pose victim (local jet) until impact moment
    const vInfo = sampleReplayActor(fA, fB, alpha, localKey, kcVictimPos, kcQuatA);
    if (vInfo) {
      jetGroup.visible = !killcam.impactTriggered;
      jetGroup.position.copy(kcVictimPos);
      jetGroup.quaternion.copy(kcQuatA);
      jetGroup.updateMatrixWorld();
      const ab = vInfo.boosting ? 1.0 : 0.4;
      plumePairs.forEach((p) => p.group.scale.set(0.85, 0.85, 0.5 + ab * 1.2));
    }

    // Pose every remote jet in the replay
    for (const [id, r] of remoteJets.entries()) {
      const rPos = new THREE.Vector3();
      const rQuat = new THREE.Quaternion();
      const rInfo = sampleReplayActor(fA, fB, alpha, id, rPos, rQuat);
      if (rInfo) {
        r.group.visible = rInfo.alive;
        r.group.position.copy(rPos);
        r.group.quaternion.copy(rQuat);
        r.group.updateMatrixWorld();
        const ab = rInfo.boosting ? 1.0 : 0.4;
        r.plumes.forEach((p) => p.group.scale.set(0.85, 0.85, 0.5 + ab * 1.2));
        if (id === killcam.killerId) {
          hasKiller = true;
          kcKillerPos.copy(rPos);
          kcKillerQuat.copy(rQuat);
        }
      }
    }

    // Spawn recorded weapon shots as replay time passes them
    for (let i = 0; i < killcam.shots.length; i++) {
      if (killcam.shotSpawned[i]) continue;
      const s = killcam.shots[i];
      if (s.t >= killcam.startTime && s.t <= killcam.playTime) {
        killcam.shotSpawned[i] = true;
        const m = new THREE.Mesh(
          s.isMissile ? missileGeo : boltGeo,
          new THREE.MeshBasicMaterial({ color: s.isMissile ? 0xffe082 : 0xff758f })
        );
        m.position.copy(s.pos);
        m.quaternion.copy(s.quat);
        scene.add(m);
        killcam.tempMeshes.push({ mesh: m, vel: s.vel.clone(), isMissile: s.isMissile, life: 3.5 });
      }
    }
  } else {
    kcVictimPos.copy(killcam.impactPos);
    jetGroup.visible = false;
  }

  // Advance temporary replay projectiles
  for (let i = killcam.tempMeshes.length - 1; i >= 0; i--) {
    const p = killcam.tempMeshes[i];
    p.life -= dt * timeScale;
    if (p.isMissile && !killcam.impactTriggered) {
      const toV = kcVictimPos.clone().sub(p.mesh.position).normalize();
      const spd = p.vel.length();
      p.vel.normalize().lerp(toV, 1 - Math.exp(-8 * dt * timeScale)).normalize().multiplyScalar(spd);
      p.mesh.lookAt(p.mesh.position.clone().add(p.vel));
    }
    p.mesh.position.addScaledVector(p.vel, dt * timeScale);
    if (p.life <= 0 || p.mesh.position.distanceTo(kcVictimPos) < 12) {
      scene.remove(p.mesh);
      killcam.tempMeshes.splice(i, 1);
    }
  }

  // Trigger dramatic impact explosion at deathTime!
  if (!killcam.impactTriggered && killcam.playTime >= killcam.deathTime - 15) {
    killcam.impactTriggered = true;
    jetGroup.visible = false;
    spawnExplosion(kcVictimPos, 2.3);
  }

  // Cinematic Camera Framing
  camera.up.set(0, 1, 0);
  if (hasKiller && !killcam.impactTriggered) {
    // Over-the-wing Killer POV watching them line up & shoot down your Raptor!
    const offset = new THREE.Vector3(7.5, 5.2, 22.0).applyQuaternion(kcKillerQuat);
    const desiredCam = kcKillerPos.clone().add(offset);
    // Blend gaze between killer's nose and victim so both planes stay framed cinematically!
    const midLook = kcKillerPos.clone().lerp(kcVictimPos, 0.72);
    if (killcam.elapsed < 0.06) {
      killcam.camPos.copy(desiredCam);
      killcam.camLook.copy(midLook);
    } else {
      killcam.camPos.lerp(desiredCam, 1 - Math.exp(-7 * dt));
      killcam.camLook.lerp(midLook, 1 - Math.exp(-9 * dt));
    }
    camera.position.copy(killcam.camPos);
    camera.lookAt(killcam.camLook);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 54, 1 - Math.exp(-4 * dt));
  } else {
    // Dramatic sweeping orbit around the victim / crash explosion!
    const ang = elapsed * 0.65;
    const rad = killcam.impactTriggered ? 42 : 34;
    const desiredCam = new THREE.Vector3(
      kcVictimPos.x + Math.cos(ang) * rad,
      Math.max(kcVictimPos.y + 14, getTerrainHeight(kcVictimPos.x + Math.cos(ang) * rad, kcVictimPos.z + Math.sin(ang) * rad) + 14),
      kcVictimPos.z + Math.sin(ang) * rad
    );
    if (killcam.elapsed < 0.06) {
      killcam.camPos.copy(desiredCam);
      killcam.camLook.copy(kcVictimPos);
    } else {
      killcam.camPos.lerp(desiredCam, 1 - Math.exp(-5 * dt));
      killcam.camLook.lerp(kcVictimPos, 1 - Math.exp(-8 * dt));
    }
    camera.position.copy(killcam.camPos);
    camera.lookAt(killcam.camLook);
    camera.fov = THREE.MathUtils.lerp(camera.fov, 56, 1 - Math.exp(-4 * dt));
  }
  camera.updateProjectionMatrix();

  // Safety exit if solo mode or after full duration
  if (killcam.elapsed >= killcam.duration + 0.6) {
    stopKillcam();
  }
}

const wsDot = document.getElementById('ws-dot');
const lanUrlText = document.getElementById('lan-url-text');
const btnCopyLan = document.getElementById('btn-copy-lan');
const inputName = document.getElementById('input-name');
const btnSetName = document.getElementById('btn-set-name');
const btnModeFfa = document.getElementById('mode-ffa');
const btnModeTeams = document.getElementById('mode-teams');
const btnSpawnRunway = document.getElementById('spawn-runway');
const btnSpawnAir = document.getElementById('spawn-air');
const teamPickerWrap = document.getElementById('team-picker-wrap');
const btnPickAlpha = document.getElementById('pick-alpha');
const btnPickBravo = document.getElementById('pick-bravo');
const presetBtns = Array.from(document.querySelectorAll('.preset-btn'));
const customMin = document.getElementById('custom-min');
const customSec = document.getElementById('custom-sec');
const btnApplyTimer = document.getElementById('btn-apply-timer');
const rosterCount = document.getElementById('roster-count');
const rosterList = document.getElementById('roster-list');
const btnLaunch = document.getElementById('btn-launch');
const btnSolo = document.getElementById('btn-solo');
const btnRematch = document.getElementById('btn-rematch');
const btnBackLobby = document.getElementById('btn-back-lobby');
const btnExitLobby = document.getElementById('btn-exit-lobby');
const btnEndLobby = document.getElementById('btn-end-lobby');

const hudCallsign = document.getElementById('hud-callsign');
const camLabel = document.getElementById('cam-label');
const modeBadge = document.getElementById('mode-badge');
const padBadge = document.getElementById('pad-badge');
const matchClock = document.getElementById('match-clock');
const teamBar = document.getElementById('team-bar');
const alphaScoreEl = document.getElementById('alpha-score');
const bravoScoreEl = document.getElementById('bravo-score');
const leaderPill = document.getElementById('leader-pill');
const killFeedEl = document.getElementById('kill-feed');
const alertBanner = document.getElementById('alert-banner');
const missileBanner = document.getElementById('missile-banner');
const ilsBanner = document.getElementById('ils-banner');
const respawnBanner = document.getElementById('respawn-banner');
const toastBanner = document.getElementById('toast-banner');
const damageVignette = document.getElementById('damage-vignette');

const scoreVal = document.getElementById('score-val');
const killsVal = document.getElementById('kills-val');
const ringsVal = document.getElementById('rings-val');
const dronesVal = document.getElementById('drones-val');
const hpVal = document.getElementById('hp-val');
const hpBar = document.getElementById('hp-bar');
const machVal = document.getElementById('mach-val');
const throttlePctEl = document.getElementById('throttle-pct');
const boostVal = document.getElementById('boost-val');
const gloadVal = document.getElementById('gload-val');
const throttleBar = document.getElementById('throttle-bar');
const boostBar = document.getElementById('boost-bar');
const gloadBar = document.getElementById('gload-bar');
const controlsPanel = document.getElementById('controls-panel');
const btnRec = document.getElementById('btn-rec');
const btnClip20 = document.getElementById('btn-clip20');
const recIndicator = document.getElementById('rec-indicator');
const btnOpenStudio = document.getElementById('btn-open-studio');
const lobbySavedCount = document.getElementById('lobby-saved-count');

const replayStudioEl = document.getElementById('replay-studio');
const rsClipName = document.getElementById('rs-clip-name');
const rsExportPill = document.getElementById('rs-export-pill');
const rsBtnSaveClip = document.getElementById('rs-btn-save-clip');
const rsBtnExportJson = document.getElementById('rs-btn-export-json');
const rsBtnExportWebm = document.getElementById('rs-btn-export-webm');
const rsBtnClipsDrawer = document.getElementById('rs-btn-clips-drawer');
const rsSavedCount = document.getElementById('rs-saved-count');
const rsBtnExit = document.getElementById('rs-btn-exit');
const rsClipsDrawer = document.getElementById('rs-clips-drawer');
const rsClipsList = document.getElementById('rs-clips-list');
const rsImportFile = document.getElementById('rs-import-file');
const rsCamHint = document.getElementById('rs-cam-hint');
const rsBtnPlay = document.getElementById('rs-btn-play');
const rsTimeCur = document.getElementById('rs-time-cur');
const rsTimeTot = document.getElementById('rs-time-tot');
const rsScrubber = document.getElementById('rs-scrubber');
const rsBtnLoop = document.getElementById('rs-btn-loop');
const rsSpeedSlider = document.getElementById('rs-speed-slider');
const rsSpeedVal = document.getElementById('rs-speed-val');
const rsCamBtns = Array.from(document.querySelectorAll('[data-rcam]'));
const rsSpeedBtns = Array.from(document.querySelectorAll('[data-spd]'));

const btnGear = document.getElementById('btn-gear');
const btnCam = document.getElementById('btn-cam');
const btnRadar = document.getElementById('btn-radar');
const btnInvert = document.getElementById('btn-invert');
const btnMute = document.getElementById('btn-mute');
const btnHelp = document.getElementById('btn-help');

inputName.value = net.myName;

function formatClock(sec) {
  if (sec <= 0 && net.durationSec === 0) return '∞';
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function showToast(msg, dur = 1.8) {
  toastBanner.textContent = msg;
  toastBanner.classList.remove('hidden');
  state.toastTimer = dur;
}

function addKillFeedItem(text, accent = '#7cffb2') {
  const div = document.createElement('div');
  div.className = 'feed-item';
  div.style.color = accent;
  div.textContent = text;
  killFeedEl.prepend(div);
  while (killFeedEl.children.length > 5) killFeedEl.lastChild.remove();
  setTimeout(() => {
    div.style.opacity = '0';
    div.style.transition = 'opacity 0.5s';
    setTimeout(() => div.remove(), 550);
  }, 6500);
}

function flashDamage() {
  damageVignette.classList.add('hit');
  setTimeout(() => damageVignette.classList.remove('hit'), 180);
}

function sendWS(obj) {
  if (net.ws && net.ws.readyState === WebSocket.OPEN) {
    net.ws.send(JSON.stringify(obj));
  }
}

function isHost() {
  return net.connected && net.myId !== null && net.myId === net.hostId;
}

// ============================================================================
// 6B. GAMEPAD / CONTROLLER SUPPORT (XBOX / PLAYSTATION / STANDARD USB & BT)
// ============================================================================
const pad = {
  connected: false,
  index: null,
  prevButtons: [],
  pitch: 0,
  roll: 0,
  yaw: 0,
  thrUp: 0,
  thrDown: 0,
  boost: false,
  brake: false,
  fire: false,
  orbitX: 0,
  orbitY: 0,
  zoom: 0,
};

function applyDeadzoneCurve(val, dz = 0.11) {
  const abs = Math.abs(val);
  if (abs < dz) return 0;
  const norm = (abs - dz) / (1 - dz);
  // Blend linear + cubic for fine center precision & crisp full deflection
  const curved = norm * 0.55 + norm * norm * norm * 0.45;
  return Math.sign(val) * Math.min(1, curved);
}

function pulseRumble(strong = 0.4, weak = 0.25, duration = 120) {
  if (!pad.connected || pad.index === null || !navigator.getGamepads) return;
  const gp = navigator.getGamepads()[pad.index];
  const act = gp && (gp.vibrationActuator || gp.hapticActuators?.[0]);
  if (act && typeof act.playEffect === 'function') {
    act.playEffect('dual-rumble', {
      startDelay: 0,
      duration,
      weakMagnitude: Math.min(1, weak),
      strongMagnitude: Math.min(1, strong),
    }).catch(() => {});
  }
}

window.addEventListener('gamepadconnected', (e) => {
  pad.connected = true;
  pad.index = e.gamepad.index;
  padBadge.classList.remove('hidden');
  showToast('CONTROLLER CONNECTED', 2.0);
});

window.addEventListener('gamepaddisconnected', (e) => {
  if (pad.index === e.gamepad.index) {
    pad.connected = false;
    pad.index = null;
    padBadge.classList.add('hidden');
    showToast('CONTROLLER DISCONNECTED', 1.8);
  }
});

function pollGamepad(dt) {
  pad.pitch = 0; pad.roll = 0; pad.yaw = 0;
  pad.thrUp = 0; pad.thrDown = 0;
  pad.boost = false; pad.brake = false; pad.fire = false;
  pad.orbitX = 0; pad.orbitY = 0; pad.zoom = 0;

  if (!navigator.getGamepads) return;
  const list = navigator.getGamepads();
  let gp = pad.index !== null ? list[pad.index] : null;
  if (!gp) {
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].connected) {
        gp = list[i];
        pad.index = i;
        if (!pad.connected) {
          pad.connected = true;
          padBadge.classList.remove('hidden');
        }
        break;
      }
    }
  }
  if (!gp || !gp.connected) {
    if (pad.connected) {
      pad.connected = false;
      padBadge.classList.add('hidden');
    }
    return;
  }

  const btnVal = (i) => {
    const b = gp.buttons[i];
    if (!b) return 0;
    return typeof b === 'number' ? b : (b.value ?? (b.pressed ? 1 : 0));
  };
  const isPressed = (i) => {
    const b = gp.buttons[i];
    return !!(b && (b.pressed || b.value > 0.5));
  };
  const justPressed = (i) => isPressed(i) && !pad.prevButtons[i];

  // Analog sticks (Standard mapping: 0=LX, 1=LY, 2=RX, 3=RY)
  const lx = applyDeadzoneCurve(gp.axes[0] || 0);
  const ly = applyDeadzoneCurve(gp.axes[1] || 0);
  const rx = applyDeadzoneCurve(gp.axes[2] || 0);
  const ry = applyDeadzoneCurve(gp.axes[3] || 0);

  const rt = btnVal(7); // RT / R2: Throttle up (+ AB when full squeeze at 100%)
  const lt = btnVal(6); // LT / L2: Throttle down (+ Airbrake/Wheel brake)
  const lb = isPressed(4) ? 1 : 0; // LB / L1: Yaw Left
  const rb = isPressed(5) ? 1 : 0; // RB / R1: Yaw Right

  const inOverlay = !overlay.classList.contains('hidden');

  if (studio.active) {
    // Replay Studio controller controls!
    pad.orbitX = rx || lx;
    pad.orbitY = ry || ly;
    pad.zoom = lt - rt;
    if (justPressed(0)) rsBtnPlay.click(); // A / Cross: Play / Pause
    if (justPressed(3)) {                  // Y / Triangle: Cycle replay angles
      const modes = ['orbit', 'chase', 'flyby', 'wingman', 'nose', 'cockpit'];
      const next = modes[(modes.indexOf(studio.camMode) + 1) % modes.length];
      setStudioCam(next);
    }
    if (justPressed(5)) setStudioSpeed(Math.min(3.0, +(studio.speed + 0.25).toFixed(2))); // RB faster
    if (justPressed(4)) setStudioSpeed(Math.max(0.05, +(studio.speed - 0.25).toFixed(2))); // LB slower
    if (justPressed(1) || justPressed(9)) closeReplayStudio(); // B or Start: Exit Studio
  } else if (inOverlay) {
    // Start / A from Lobby launches match or Solo Practice
    if ((justPressed(0) || justPressed(9)) && raptorLoaded) {
      if (!resultsView.classList.contains('hidden')) {
        if (!btnRematch.disabled) btnRematch.click();
        else btnBackLobby.click();
      } else if (!btnLaunch.disabled) {
        btnLaunch.click();
      } else if (!btnSolo.disabled) {
        btnSolo.click();
      }
    }
  } else if (net.phase === 'playing') {
    // Flight controls (Ace Combat style!)
    pad.roll = -lx;
    pad.pitch = ly; // Pull stick down (+1) = pitch up (matches S/ArrowDown, respects invertPitch!)
    pad.yaw = THREE.MathUtils.clamp((lb - rb) - rx * 0.85, -1, 1);

    pad.thrUp = Math.max(rt > 0.08 ? rt : 0, ry < -0.15 ? -ry : 0);
    pad.thrDown = Math.max(lt > 0.08 ? lt : 0, ry > 0.15 ? ry : 0);
    pad.boost = isPressed(1) || (rt > 0.94 && state.throttle >= 0.98); // B/Circle OR full RT at 100%
    pad.brake = lt > 0.75;
    pad.fire = isPressed(0); // A / Cross

    if (justPressed(2)) btnGear.click();           // X / Square: Landing Gear
    if (justPressed(3)) btnCam.click();            // Y / Triangle: Switch Camera
    if (justPressed(12)) toggleManualRecording();  // D-Pad Up: Record Stunt
    if (justPressed(13)) captureLast20sHighlight();// D-Pad Down: Clip Last 20s
    if (justPressed(15)) btnRadar.click();         // D-Pad Right: Radar Zoom
    if (justPressed(14)) btnInvert.click();        // D-Pad Left: Invert Pitch
    if (justPressed(9)) returnToLocalLobby();      // Start / Options: Back to Lobby

    // Select / Share (button 8): Hold for Live Scoreboard
    if (!net.soloMode) {
      if (isPressed(8)) sbModal.classList.remove('hidden');
      else if (pad.prevButtons[8] && !keys['Tab']) sbModal.classList.add('hidden');
    }

    if (pad.fire || pad.boost || pad.thrUp > 0.2) audio.init();
  }

  for (let i = 0; i < gp.buttons.length; i++) {
    pad.prevButtons[i] = isPressed(i);
  }
}

function updateLobbyButtons() {
  const host = isHost();
  btnSolo.disabled = !raptorLoaded;

  // Enable/disable host-only settings
  btnModeFfa.disabled = !host;
  btnModeTeams.disabled = !host;
  btnSpawnRunway.disabled = net.connected && !host;
  btnSpawnAir.disabled = net.connected && !host;
  presetBtns.forEach((b) => (b.disabled = !host));
  customMin.disabled = !host;
  customSec.disabled = !host;
  btnApplyTimer.disabled = !host;

  btnModeFfa.classList.toggle('active', net.mode === 'ffa');
  btnModeTeams.classList.toggle('active', net.mode === 'teams');
  btnSpawnRunway.classList.toggle('active', net.spawnMode === 'runway');
  btnSpawnAir.classList.toggle('active', net.spawnMode === 'air');
  teamPickerWrap.classList.toggle('hidden', net.mode !== 'teams');
  btnPickAlpha.classList.toggle('active', net.myTeam === 'alpha');
  btnPickBravo.classList.toggle('active', net.myTeam === 'bravo');

  presetBtns.forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.sec) === net.durationSec);
  });

  if (!raptorLoaded) {
    btnLaunch.disabled = true;
    btnLaunch.textContent = 'LOADING RAPTOR.GLB...';
  } else if (!net.connected) {
    btnLaunch.disabled = true;
    btnLaunch.textContent = 'LAN SERVER OFFLINE';
  } else if (net.phase === 'playing') {
    btnLaunch.disabled = false;
    btnLaunch.textContent = 'JOIN MATCH IN PROGRESS';
  } else if (host) {
    btnLaunch.disabled = false;
    btnLaunch.textContent = `START LAN MATCH (${net.roster.length} PILOT${net.roster.length === 1 ? '' : 'S'})`;
  } else {
    btnLaunch.disabled = true;
    btnLaunch.textContent = 'WAITING FOR HOST TO START...';
  }

  btnRematch.disabled = !(net.soloMode || host);
  btnBackLobby.disabled = false;
  btnRematch.textContent = (net.soloMode || host) ? 'PLAY AGAIN' : 'WAITING FOR HOST...';
  btnEndLobby.classList.toggle('hidden', !(host && !net.soloMode));
}

function renderRosterAndScoreboards() {
  rosterCount.textContent = `${net.roster.length} ONLINE`;
  rosterList.innerHTML = '';
  for (const p of net.roster) {
    const row = document.createElement('div');
    row.className = 'roster-row';
    row.style.borderLeftColor = p.color;
    const teamTag = net.mode === 'teams'
      ? `<span class="team-pill ${p.team}">${p.team.toUpperCase()}</span>`
      : `<span class="team-pill ffa">FFA</span>`;
    row.innerHTML = `
      <div class="pilot-meta">
        <strong>${p.name}</strong>
        ${p.id === net.myId ? '<span class="host-tag">YOU</span>' : ''}
        ${p.isHost ? '<span class="host-tag">HOST</span>' : ''}
      </div>
      ${teamTag}
    `;
    rosterList.appendChild(row);
  }

  // Update TAB live scoreboard
  const sbBody = document.getElementById('sb-body');
  const sbTeams = document.getElementById('sb-teams-summary');
  document.getElementById('sb-clock').textContent = formatClock(net.timeRemaining);
  if (net.mode === 'teams') {
    sbTeams.classList.remove('hidden');
    sbTeams.innerHTML = `<span style="color:#38bdf8">ALPHA: ${net.teamScores.alpha.toLocaleString()}</span><span style="color:#64748b">VS</span><span style="color:#fb7185">BRAVO: ${net.teamScores.bravo.toLocaleString()}</span>`;
  } else {
    sbTeams.classList.add('hidden');
  }
  sbBody.innerHTML = '';
  net.roster.forEach((p, idx) => {
    const tr = document.createElement('tr');
    if (p.id === net.myId) tr.className = 'me-row';
    const teamLabel = net.mode === 'teams'
      ? `<span class="team-pill ${p.team}">${p.team.toUpperCase()}</span>`
      : '—';
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td><strong style="color:${p.color}">${p.name}</strong></td>
      <td>${teamLabel}</td>
      <td><strong>${p.score.toLocaleString()}</strong></td>
      <td>${p.kills} / ${p.deaths}</td>
      <td>${p.rings}</td>
      <td>${p.drones}</td>
    `;
    sbBody.appendChild(tr);
  });

  // Update top-center team bar / leader pill & my stats
  if (!net.soloMode) {
    const me = net.roster.find((p) => p.id === net.myId);
    if (me) {
      state.score = me.score;
      state.kills = me.kills;
      state.deaths = me.deaths;
      state.ringsPassed = me.rings;
      state.dronesDestroyed = me.drones;
      state.hp = me.hp;
      state.alive = me.alive;
      net.myTeam = me.team;
      if (!killcam.active) jetGroup.visible = state.alive;
      respawnBanner.classList.toggle('hidden', state.alive || killcam.active || net.phase !== 'playing');
    }

    if (net.mode === 'teams') {
      teamBar.classList.remove('hidden');
      leaderPill.classList.add('hidden');
      alphaScoreEl.textContent = net.teamScores.alpha.toLocaleString();
      bravoScoreEl.textContent = net.teamScores.bravo.toLocaleString();
      modeBadge.textContent = net.myTeam.toUpperCase();
    } else {
      teamBar.classList.add('hidden');
      leaderPill.classList.remove('hidden');
      const top = net.roster[0];
      leaderPill.textContent = top ? `LEADER: ${top.name} (${top.score.toLocaleString()})` : 'LEADER: —';
      modeBadge.textContent = 'SINGLES';
    }
  }
  updateHUDNumbers();
}

function updateHUDNumbers() {
  hudCallsign.textContent = net.myName;
  scoreVal.textContent = state.score.toLocaleString();
  killsVal.textContent = state.kills;
  ringsVal.textContent = state.ringsPassed;
  dronesVal.textContent = state.dronesDestroyed;
  hpVal.textContent = `${Math.round(state.hp)}%`;
  hpBar.style.width = `${Math.max(0, Math.min(100, state.hp))}%`;
  matchClock.textContent = formatClock(net.timeRemaining);
  matchClock.classList.toggle('low-time', net.durationSec > 0 && net.timeRemaining <= 15 && net.phase === 'playing');
}

function awardStunt(label, pts, accent = '#c084fc', repair = false) {
  audio.playStunt();
  state.boost = Math.min(100, state.boost + 35);
  if (repair) state.hp = 100;
  showToast(`${label}  +${pts}${repair ? ' · REPAIRED!' : ''}`, 1.9);
  if (net.soloMode) {
    state.score += pts;
    addKillFeedItem(`${net.myName} [${label}] +${pts}`, accent);
    updateHUDNumbers();
  } else {
    sendWS({ type: 'stunt', label, pts, accent, repair });
  }
}

function setGear(down) {
  state.gearDown = !!down;
  btnGear.textContent = `GEAR: ${state.gearDown ? 'DN' : 'UP'} [G]`;
  btnGear.style.borderColor = state.gearDown ? '#38bdf8' : 'rgba(124, 255, 178, 0.35)';
}

function applySpawn(pos, yaw = 0, grounded = false) {
  stopKillcam();
  replayBuf.length = 0;
  replayShots.length = 0;
  state.pos.set(pos[0], grounded ? 10.6 : pos[1], pos[2]);
  state.quat.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
  state.grounded = !!grounded;
  state.groundYaw = yaw;
  state.throttle = grounded ? 0.0 : 0.55;
  state.speed = grounded ? 0 : 155;
  state.takeoffAwarded = !grounded;
  setGear(grounded);
  state.gearDeploy = grounded ? 1.0 : 0.0;
  state.boost = 100;
  state.hp = 100;
  state.alive = true;
  state.pitchRate = 0;
  state.rollRate = 0;
  state.yawRate = 0;
  state.gLoad = 1.0;
  state.rollAccum = 0;
  state.invertedTimer = 0;
  state.skimTimer = 0;
  leftTrail.history.length = 0;
  rightTrail.history.length = 0;
  jetGroup.visible = true;
  jetGroup.position.copy(state.pos);
  jetGroup.quaternion.copy(state.quat);
  jetGroup.updateMatrixWorld();

  const behind = new THREE.Vector3(0, 8, 32).applyMatrix4(jetGroup.matrixWorld);
  const ahead = new THREE.Vector3(0, 1.5, -50).applyMatrix4(jetGroup.matrixWorld);
  camSmoothPos.copy(behind);
  camSmoothLook.copy(ahead);
  respawnBanner.classList.add('hidden');
  alertBanner.classList.add('hidden');
  ilsBanner.classList.add('hidden');
  updateHUDNumbers();
}

function enterPlayingView() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  audio.init();
  overlay.classList.add('hidden');
  resultsView.classList.add('hidden');
  lobbyView.classList.remove('hidden');
  hudUi.classList.remove('hidden');
  showToast(net.soloMode ? 'SOLO PRACTICE // WEAPONS FREE' : 'SORTIE LIVE // WEAPONS FREE', 2.2);
}

function showMatchOver(msg) {
  stopKillcam();
  hudUi.classList.add('hidden');
  sbModal.classList.add('hidden');
  overlay.classList.remove('hidden');
  lobbyView.classList.add('hidden');
  resultsView.classList.remove('hidden');
  audio.updateEngine(0, 0);

  document.getElementById('winner-banner').textContent = msg.winnerText;
  const rTeams = document.getElementById('results-teams');
  if (net.mode === 'teams') {
    rTeams.classList.remove('hidden');
    rTeams.innerHTML = `<span style="color:#38bdf8">ALPHA: ${msg.teamScores.alpha.toLocaleString()}</span><span style="color:#64748b">VS</span><span style="color:#fb7185">BRAVO: ${msg.teamScores.bravo.toLocaleString()}</span>`;
  } else {
    rTeams.classList.add('hidden');
  }

  const body = document.getElementById('results-body');
  body.innerHTML = '';
  msg.roster.forEach((p, idx) => {
    const tr = document.createElement('tr');
    if (p.id === net.myId) tr.className = 'me-row';
    const teamLabel = net.mode === 'teams'
      ? `<span class="team-pill ${p.team}">${p.team.toUpperCase()}</span>`
      : '—';
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td><strong style="color:${p.color}">${p.name}</strong></td>
      <td>${teamLabel}</td>
      <td><strong>${p.score.toLocaleString()}</strong></td>
      <td>${p.kills} / ${p.deaths}</td>
      <td>${p.rings}</td>
      <td>${p.drones}</td>
    `;
    body.appendChild(tr);
  });
  updateLobbyButtons();
}

// ============================================================================
// 7. WEBSOCKET LAN CLIENT
// ============================================================================
function connectLAN() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws`;
  const ws = new WebSocket(wsUrl);
  net.ws = ws;

  ws.addEventListener('open', () => {
    net.connected = true;
    wsDot.classList.add('online');
    sendWS({ type: 'join', name: net.myName, team: net.myTeam });
    updateLobbyButtons();
  });

  ws.addEventListener('close', () => {
    net.connected = false;
    wsDot.classList.remove('online');
    lanUrlText.textContent = 'DISCONNECTED — RECONNECTING...';
    updateLobbyButtons();
    setTimeout(connectLAN, 2500);
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    switch (msg.type) {
      case 'welcome': {
        net.myId = msg.id;
        net.myTeam = msg.team;
        net.serverTimeOffsetMs = msg.serverNow - performance.now();
        const isLocalHost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
        if (isLocalHost && msg.lan && msg.lan.length > 0) {
          net.lanUrl = msg.lan[0].url;
          lanUrlText.textContent = `LAN JOIN URL: ${net.lanUrl}  (share on same Wi-Fi)`;
        } else {
          net.lanUrl = window.location.origin;
          lanUrlText.textContent = `ROOM JOIN URL: ${net.lanUrl}  (share with friends)`;
        }
        sendWS({ type: 'join', name: net.myName, team: net.myTeam });
        break;
      }

      case 'room_state': {
        const prevPhase = net.phase;
        net.phase = msg.phase;
        net.mode = msg.mode;
        if (msg.spawnMode) net.spawnMode = msg.spawnMode;
        net.durationSec = msg.durationSec;
        net.timeRemaining = msg.timeRemaining;
        net.hostId = msg.hostId;
        net.activeRingIdx = msg.activeRingIdx;
        net.teamScores = msg.teamScores;
        net.roster = msg.roster;
        net.serverTimeOffsetMs = msg.serverNow - performance.now();

        // Sync drone alive flags
        if (Array.isArray(msg.drones)) {
          for (const d of msg.drones) {
            if (drones[d.id]) {
              drones[d.id].alive = d.alive;
              drones[d.id].mesh.visible = d.alive;
            }
          }
        }

        // Sync remote 3D jets
        const activeIds = new Set();
        for (const p of net.roster) {
          if (p.id === net.myId) continue;
          activeIds.add(p.id);
          ensureRemoteJet(p);
        }
        for (const existingId of Array.from(remoteJets.keys())) {
          if (!activeIds.has(existingId)) removeRemoteJet(existingId);
        }

        // Sync custom timer inputs for non-hosts
        if (!isHost()) {
          customMin.value = Math.floor(net.durationSec / 60);
          customSec.value = net.durationSec % 60;
        }

        if (!net.soloMode) {
          if (prevPhase !== 'playing' && net.phase === 'playing') {
            enterPlayingView();
          } else if (net.phase === 'lobby' && prevPhase !== 'lobby') {
            stopKillcam();
            hudUi.classList.add('hidden');
            sbModal.classList.add('hidden');
            overlay.classList.remove('hidden');
            resultsView.classList.add('hidden');
            lobbyView.classList.remove('hidden');
            audio.updateEngine(0, 0);
          }
        }

        renderRosterAndScoreboards();
        updateLobbyButtons();
        break;
      }

      case 'spawn': {
        if (!net.soloMode) applySpawn(msg.pos, msg.yaw || 0, !!msg.grounded);
        break;
      }

      case 'snapshots': {
        if (net.soloMode) return;
        for (const s of msg.players) {
          if (s.id === net.myId) continue;
          const r = remoteJets.get(s.id);
          if (!r) continue;
          r.targetPos.set(s.pos[0], s.pos[1], s.pos[2]);
          r.targetQuat.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
          r.boosting = s.boosting;
          r.alive = s.alive;
          r.hp = s.hp;
          if (!killcam.active && !studio.active) r.group.visible = s.alive;
        }
        break;
      }

      case 'fire': {
        if (net.soloMode) return;
        spawnProjectileMesh({
          ownerId: msg.ownerId,
          isLocal: false,
          isMissile: msg.isMissile,
          pos: new THREE.Vector3(...msg.pos),
          vel: new THREE.Vector3(...msg.vel),
          quat: new THREE.Quaternion(...msg.quat),
          targetPlayerId: msg.targetPlayerId,
          targetDroneId: msg.targetDroneId,
        });
        break;
      }

      case 'missile_warn': {
        if (net.soloMode) return;
        state.missileWarnTimer = 2.6;
        missileBanner.textContent = `MISSILE INCOMING (${msg.from})`;
        missileBanner.classList.remove('hidden');
        audio.playMissileWarning();
        break;
      }

      case 'damaged': {
        if (net.soloMode) return;
        state.hp = msg.hp;
        state.shake = Math.max(state.shake, 0.55);
        flashDamage();
        audio.playHit();
        pulseRumble(0.8, 0.5, 220);
        updateHUDNumbers();
        break;
      }

      case 'killed': {
        if (net.soloMode) return;
        state.alive = false;
        state.hp = 0;
        flashDamage();
        updateHUDNumbers();
        startKillcam({
          killerId: msg.killerId,
          killerName: msg.killerName,
          weapon: msg.weapon,
          duration: (msg.respawnMs || 5200) / 1000,
        });
        break;
      }

      case 'hit_confirm': {
        audio.playHit();
        if (msg.killed) showToast('SPLASH // BANDIT DOWN!', 1.8);
        break;
      }

      case 'explosion': {
        spawnExplosion(msg.pos, msg.scale || 1.5);
        break;
      }

      case 'feed': {
        if (msg.item) addKillFeedItem(msg.item.text, msg.item.accent);
        break;
      }

      case 'match_over': {
        if (!net.soloMode) showMatchOver(msg);
        break;
      }
    }
  });
}
connectLAN();

// Lobby Controls
btnCopyLan.addEventListener('click', () => {
  navigator.clipboard?.writeText(net.lanUrl).catch(() => {});
  btnCopyLan.textContent = 'COPIED!';
  setTimeout(() => (btnCopyLan.textContent = 'COPY URL'), 1500);
});

function commitName() {
  const val = inputName.value.trim().toUpperCase().slice(0, 14) || 'PILOT';
  net.myName = val;
  inputName.value = val;
  localStorage.setItem('apex22_name', val);
  sendWS({ type: 'join', name: net.myName, team: net.myTeam });
}
btnSetName.addEventListener('click', commitName);
inputName.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitName(); });

btnModeFfa.addEventListener('click', () => sendWS({ type: 'set_config', mode: 'ffa' }));
btnModeTeams.addEventListener('click', () => sendWS({ type: 'set_config', mode: 'teams' }));
btnSpawnRunway.addEventListener('click', () => {
  net.spawnMode = 'runway';
  if (isHost()) sendWS({ type: 'set_config', spawnMode: 'runway' });
  updateLobbyButtons();
});
btnSpawnAir.addEventListener('click', () => {
  net.spawnMode = 'air';
  if (isHost()) sendWS({ type: 'set_config', spawnMode: 'air' });
  updateLobbyButtons();
});
btnPickAlpha.addEventListener('click', () => { net.myTeam = 'alpha'; sendWS({ type: 'set_team', team: 'alpha' }); });
btnPickBravo.addEventListener('click', () => { net.myTeam = 'bravo'; sendWS({ type: 'set_team', team: 'bravo' }); });

presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const sec = Number(btn.dataset.sec);
    customMin.value = Math.floor(sec / 60);
    customSec.value = sec % 60;
    sendWS({ type: 'set_config', durationSec: sec });
  });
});

btnApplyTimer.addEventListener('click', () => {
  const m = Math.max(0, Math.min(60, Number(customMin.value) || 0));
  const s = Math.max(0, Math.min(59, Number(customSec.value) || 0));
  sendWS({ type: 'set_config', durationSec: m * 60 + s });
});

btnLaunch.addEventListener('click', () => {
  commitName();
  net.soloMode = false;
  if (net.phase === 'playing') {
    enterPlayingView();
  } else {
    sendWS({ type: 'start_match' });
  }
});

function returnToLocalLobby() {
  stopKillcam();
  if (studio.active) closeReplayStudio();
  if (recorder.active) {
    recorder.active = false;
    btnRec.classList.remove('recording');
    btnRec.textContent = '● REC [V]';
    recIndicator.classList.add('hidden');
  }
  if (net.soloMode) {
    net.soloMode = false;
    net.phase = net.connected ? net.phase : 'lobby';
  }
  hudUi.classList.add('hidden');
  sbModal.classList.add('hidden');
  resultsView.classList.add('hidden');
  lobbyView.classList.remove('hidden');
  overlay.classList.remove('hidden');
  audio.updateEngine(0, 0);
  updateLobbyButtons();
  refreshSavedClipsUI();
}

function startSoloPractice() {
  commitName();
  net.soloMode = true;
  net.phase = 'playing';
  net.mode = 'ffa';
  net.durationSec = Math.max(0, (Number(customMin.value) || 0) * 60 + (Number(customSec.value) || 0));
  net.timeRemaining = net.durationSec;
  net.activeRingIdx = 0;
  state.score = 0;
  state.kills = 0;
  state.deaths = 0;
  state.ringsPassed = 0;
  state.dronesDestroyed = 0;
  drones.forEach((d) => { d.alive = true; d.mesh.visible = true; });
  teamBar.classList.add('hidden');
  leaderPill.classList.add('hidden');
  modeBadge.textContent = 'SOLO';
  if (net.spawnMode === 'runway') {
    applySpawn([0, 10.6, 155], 0, true);
  } else {
    applySpawn([0, 105, 160], 0, false);
  }
  enterPlayingView();
}

btnSolo.addEventListener('click', startSoloPractice);

btnRematch.addEventListener('click', () => {
  if (net.soloMode) startSoloPractice();
  else sendWS({ type: 'start_match' });
});
btnBackLobby.addEventListener('click', () => {
  if (!net.soloMode && isHost()) sendWS({ type: 'return_lobby' });
  returnToLocalLobby();
});
btnExitLobby.addEventListener('click', returnToLocalLobby);
btnEndLobby.addEventListener('click', () => {
  sendWS({ type: 'return_lobby' });
  returnToLocalLobby();
});

btnGear.addEventListener('click', () => {
  if (state.grounded) {
    showToast('CANNOT RETRACT GEAR ON RUNWAY', 1.2);
    return;
  }
  setGear(!state.gearDown);
  showToast(state.gearDown ? 'LANDING GEAR DEPLOYED' : 'LANDING GEAR RETRACTED', 1.1);
});
btnCam.addEventListener('click', () => {
  camMode = (camMode + 1) % 3;
  camLabel.textContent = CAM_NAMES[camMode];
});
btnRadar.addEventListener('click', () => {
  radarRangeIdx = (radarRangeIdx + 1) % RADAR_RANGES.length;
  const km = (RADAR_RANGES[radarRangeIdx] / 1000).toFixed(RADAR_RANGES[radarRangeIdx] % 1000 === 0 ? 0 : 1);
  btnRadar.textContent = `RADAR: ${km}KM [N]`;
});
btnInvert.addEventListener('click', () => {
  invertPitch = !invertPitch;
  btnInvert.textContent = `PITCH: ${invertPitch ? 'INV' : 'NORM'} [I]`;
});
btnMute.addEventListener('click', () => {
  audio.setMuted(!audio.muted);
  btnMute.textContent = `SFX: ${audio.muted ? 'OFF' : 'ON'} [M]`;
});
btnHelp.addEventListener('click', () => controlsPanel.classList.toggle('hidden'));

window.addEventListener('keydown', (e) => {
  if (document.activeElement === inputName || document.activeElement === customMin || document.activeElement === customSec) {
    return;
  }
  const code = e.code;
  keys[code] = true;
  if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
    e.preventDefault();
  }
  if (code === 'Tab' && net.phase === 'playing' && !net.soloMode) {
    sbModal.classList.remove('hidden');
  }
  if (code === 'KeyG' && net.phase === 'playing' && overlay.classList.contains('hidden') && !studio.active) btnGear.click();
  if (code === 'KeyV' && net.phase === 'playing' && overlay.classList.contains('hidden') && !studio.active) toggleManualRecording();
  if (code === 'KeyB' && net.phase === 'playing' && overlay.classList.contains('hidden') && !studio.active) captureLast20sHighlight();
  // Instant throttle presets: Backquote=0%, Digit1..Digit9=10..90%, Digit0=100%
  if (net.phase === 'playing' && overlay.classList.contains('hidden') && !studio.active) {
    if (code === 'Backquote') {
      state.throttle = 0.0;
    } else if (code.startsWith('Digit') && code.length === 6) {
      const d = Number(code[5]);
      state.throttle = d === 0 ? 1.0 : d / 10;
    }
  }
  if (code === 'Space' && studio.active) {
    rsBtnPlay.click();
    return;
  }
  if (code === 'KeyC' && !studio.active) btnCam.click();
  if (code === 'KeyN' && !studio.active) btnRadar.click();
  if (code === 'KeyI') btnInvert.click();
  if (code === 'KeyM') btnMute.click();
  if (code === 'KeyH') btnHelp.click();
  if (code === 'Escape') {
    if (studio.active) closeReplayStudio();
    else if (overlay.classList.contains('hidden')) returnToLocalLobby();
  }
});

// Stunt Recorder & Replay Studio Event Listeners
btnRec.addEventListener('click', toggleManualRecording);
btnClip20.addEventListener('click', captureLast20sHighlight);
btnOpenStudio.addEventListener('click', () => {
  const clips = loadSavedClips();
  if (clips.length === 0) {
    alert('No saved stunt clips yet! Launch Solo Practice or LAN, perform a stunt, and press [V] to record or [B] to clip the last 20s.');
    return;
  }
  openReplayStudio(clips[0], 'lobby');
  rsClipsDrawer.classList.remove('hidden');
});

rsBtnPlay.addEventListener('click', () => {
  studio.playing = !studio.playing;
  rsBtnPlay.textContent = studio.playing ? '❚❚' : '▶';
});
rsBtnLoop.addEventListener('click', () => {
  studio.loop = !studio.loop;
  rsBtnLoop.classList.toggle('active', studio.loop);
});
rsScrubber.addEventListener('input', () => {
  if (!studio.clip) return;
  studio.playTimeMs = (Number(rsScrubber.value) / 1000) * studio.clip.durationMs;
  studio.lastShotCursorMs = studio.playTimeMs;
  studio.flybyReady = false;
});
rsCamBtns.forEach((b) => b.addEventListener('click', () => setStudioCam(b.dataset.rcam)));
rsSpeedBtns.forEach((b) => b.addEventListener('click', () => setStudioSpeed(Number(b.dataset.spd))));
rsSpeedSlider.addEventListener('input', () => setStudioSpeed(Number(rsSpeedSlider.value)));
rsBtnExit.addEventListener('click', closeReplayStudio);
rsBtnClipsDrawer.addEventListener('click', () => rsClipsDrawer.classList.toggle('hidden'));
rsBtnExportWebm.addEventListener('click', startVideoExport);

rsBtnSaveClip.addEventListener('click', () => {
  if (!studio.clip) return;
  const custom = prompt('Name your stunt clip:', studio.clip.name);
  if (custom === null) return;
  studio.clip.name = (custom.trim() || studio.clip.name).slice(0, 32);
  rsClipName.textContent = studio.clip.name;
  const list = loadSavedClips().filter((c) => c.id !== studio.clip.id);
  list.unshift(studio.clip);
  while (list.length > 15) list.pop();
  if (!writeSavedClips(list)) {
    alert('Browser storage full — try deleting an older clip or use EXPORT .JSON / EXPORT VIDEO!');
  } else {
    rsBtnSaveClip.textContent = 'SAVED ✓';
    setTimeout(() => (rsBtnSaveClip.textContent = 'SAVE CLIP'), 1400);
    refreshSavedClipsUI();
  }
});

rsBtnExportJson.addEventListener('click', () => {
  if (!studio.clip) return;
  const blob = new Blob([JSON.stringify(studio.clip)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safeName = studio.clip.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  a.download = `apex22-${safeName}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

rsImportFile.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const clip = JSON.parse(String(reader.result));
      if (!clip || !Array.isArray(clip.frames) || clip.frames.length < 2) throw new Error('Invalid clip');
      clip.id = clip.id || `clip_${Date.now()}`;
      clip.name = clip.name || file.name.replace(/\.json$/i, '');
      const list = loadSavedClips();
      list.unshift(clip);
      writeSavedClips(list.slice(0, 15));
      refreshSavedClipsUI();
      loadClipIntoStudio(clip);
      rsClipsDrawer.classList.add('hidden');
    } catch {
      alert('Could not import stunt clip JSON.');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

// Free-Orbit Mouse Drag & Scroll Zoom inside Replay Studio
canvas.addEventListener('pointerdown', (e) => {
  if (studio.active && studio.camMode === 'orbit') {
    studio.dragging = true;
    studio.lastPtrX = e.clientX;
    studio.lastPtrY = e.clientY;
  }
});
window.addEventListener('pointermove', (e) => {
  if (!studio.dragging || !studio.active) return;
  const dx = e.clientX - studio.lastPtrX;
  const dy = e.clientY - studio.lastPtrY;
  studio.lastPtrX = e.clientX;
  studio.lastPtrY = e.clientY;
  studio.orbitYaw -= dx * 0.0075;
  studio.orbitPitch = THREE.MathUtils.clamp(studio.orbitPitch + dy * 0.006, -1.25, 1.35);
});
window.addEventListener('pointerup', () => { studio.dragging = false; });
canvas.addEventListener('wheel', (e) => {
  if (!studio.active || studio.camMode !== 'orbit') return;
  e.preventDefault();
  studio.orbitDist = THREE.MathUtils.clamp(studio.orbitDist * (1 + e.deltaY * 0.0012), 10, 160);
}, { passive: false });

refreshSavedClipsUI();
window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
  if (e.code === 'Tab') sbModal.classList.add('hidden');
});
canvas.addEventListener('mousedown', (e) => {
  if (e.button === 0 && net.phase === 'playing' && state.alive && !studio.active && !killcam.active && overlay.classList.contains('hidden')) {
    audio.init();
    fireWeapon();
  }
});

// ============================================================================
// 8. WEAPONS & PROJECTILES
// ============================================================================
function spawnProjectileMesh(opts) {
  // Record shot for killcam & stunt replay playback
  const shotRec = {
    t: performance.now(),
    isMissile: !!opts.isMissile,
    pos: opts.pos.clone(),
    vel: opts.vel.clone(),
    quat: opts.quat.clone(),
    ownerId: opts.ownerId,
  };
  replayShots.push(shotRec);
  highlightShots.push(shotRec);
  if (recorder.active) recorder.shots.push(shotRec);
  const mat = new THREE.MeshBasicMaterial({
    color: opts.isMissile ? 0xffe082 : (opts.isLocal ? 0x67ffba : 0xff758f),
  });
  const mesh = new THREE.Mesh(opts.isMissile ? missileGeo : boltGeo, mat);
  mesh.position.copy(opts.pos);
  mesh.quaternion.copy(opts.quat);
  scene.add(mesh);
  projectiles.push({
    mesh,
    ownerId: opts.ownerId,
    isLocal: opts.isLocal,
    isMissile: opts.isMissile,
    vel: opts.vel.clone(),
    targetPlayerId: opts.targetPlayerId ?? null,
    targetDroneId: opts.targetDroneId ?? null,
    life: opts.isMissile ? 5.5 : 2.1,
  });
}

function fireWeapon() {
  if (net.phase !== 'playing' || !state.alive || state.fireCooldown > 0) return;
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(state.quat);

  // FOX-3 Homing Missile when fully locked!
  if (state.lockedTarget && state.lockProgress >= 0.98) {
    state.fireCooldown = 0.45;
    audio.playMissile();
    pulseRumble(0.6, 0.4, 180);
    const spawnPos = state.pos.clone().add(new THREE.Vector3(0, -1.2, 0).applyQuaternion(state.quat));
    const vel = forward.clone().multiplyScalar(state.speed + 370);
    const targetPlayerId = state.lockedTarget.kind === 'player' ? state.lockedTarget.id : null;
    const targetDroneId = state.lockedTarget.kind === 'drone' ? state.lockedTarget.id : null;

    spawnProjectileMesh({
      ownerId: net.myId,
      isLocal: true,
      isMissile: true,
      pos: spawnPos,
      vel,
      quat: state.quat,
      targetPlayerId,
      targetDroneId,
    });

    if (!net.soloMode) {
      sendWS({
        type: 'fire',
        isMissile: true,
        pos: [spawnPos.x, spawnPos.y, spawnPos.z],
        vel: [vel.x, vel.y, vel.z],
        quat: [state.quat.x, state.quat.y, state.quat.z, state.quat.w],
        targetPlayerId,
        targetDroneId,
      });
    }
    showToast('FOX-3 // MISSILE AWAY', 1.0);
    return;
  }

  // Twin Cannon Bolts
  state.fireCooldown = 0.13;
  audio.playCannon();
  pulseRumble(0.18, 0.3, 65);
  const vel = forward.clone().multiplyScalar(state.speed + 660);
  [-1.6, 1.6].forEach((side) => {
    const offset = new THREE.Vector3(side, -0.35, -4.2).applyQuaternion(state.quat);
    const spawnPos = state.pos.clone().add(offset);
    spawnProjectileMesh({
      ownerId: net.myId,
      isLocal: true,
      isMissile: false,
      pos: spawnPos,
      vel,
      quat: state.quat,
    });
    if (!net.soloMode && side > 0) {
      // Broadcast single synced cannon stream per burst to save LAN bandwidth
      sendWS({
        type: 'fire',
        isMissile: false,
        pos: [spawnPos.x, spawnPos.y, spawnPos.z],
        vel: [vel.x, vel.y, vel.z],
        quat: [state.quat.x, state.quat.y, state.quat.z, state.quat.w],
      });
    }
  });
}

// ============================================================================
// 9. VECTOR FIGHTER HUD CANVAS (WITH FRIENDLY / ENEMY PLAYER TAGS & LOCK)
// ============================================================================
const projVec = new THREE.Vector3();
function projectToScreen(worldPos) {
  projVec.copy(worldPos).project(camera);
  return {
    x: (projVec.x * 0.5 + 0.5) * window.innerWidth,
    y: (-projVec.y * 0.5 + 0.5) * window.innerHeight,
    behind: projVec.z > 1,
  };
}

function isEnemyPlayer(remote) {
  if (net.mode === 'teams') return remote.meta.team !== net.myTeam;
  return true;
}

function drawHUD() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  hudCtx.clearRect(0, 0, w, h);
  if (net.phase !== 'playing' || killcam.active || !overlay.classList.contains('hidden')) return;

  const cx = w / 2;
  const cy = h / 2;
  const hudColor = 'rgba(116, 255, 178, 0.84)';
  const hudDim = 'rgba(116, 255, 178, 0.34)';

  const euler = new THREE.Euler().setFromQuaternion(state.quat, 'YXZ');
  const pitchDeg = THREE.MathUtils.radToDeg(euler.x);
  const rollRad = euler.z;
  let headingDeg = (-THREE.MathUtils.radToDeg(euler.y)) % 360;
  if (headingDeg < 0) headingDeg += 360;

  // Tight boresight radar lock ring (~7.5 deg lock zone visual cue)
  const lockRingR = Math.min(w, h) * 0.105;
  hudCtx.strokeStyle = state.lockedTarget ? 'rgba(255, 196, 60, 0.55)' : 'rgba(116, 255, 178, 0.24)';
  hudCtx.lineWidth = 1.2;
  hudCtx.setLineDash([4, 5]);
  hudCtx.beginPath();
  hudCtx.arc(cx, cy, lockRingR, 0, Math.PI * 2);
  hudCtx.stroke();
  hudCtx.setLineDash([]);

  // Boresight reticle
  hudCtx.strokeStyle = hudColor;
  hudCtx.lineWidth = 1.6;
  hudCtx.beginPath();
  hudCtx.moveTo(cx - 22, cy); hudCtx.lineTo(cx - 8, cy);
  hudCtx.lineTo(cx - 4, cy + 5); hudCtx.lineTo(cx, cy);
  hudCtx.lineTo(cx + 4, cy + 5); hudCtx.lineTo(cx + 8, cy);
  hudCtx.lineTo(cx + 22, cy);
  hudCtx.stroke();

  // Artificial Horizon & Pitch Ladder
  hudCtx.save();
  hudCtx.beginPath();
  hudCtx.arc(cx, cy, Math.min(w, h) * 0.24, 0, Math.PI * 2);
  hudCtx.clip();
  hudCtx.translate(cx, cy);
  hudCtx.rotate(-rollRad);
  const pxPerDeg = 5.5;
  const baseY = pitchDeg * pxPerDeg;
  hudCtx.font = '10px ui-monospace, Menlo, monospace';
  hudCtx.fillStyle = hudColor;
  hudCtx.lineWidth = 1.2;

  for (let deg = -60; deg <= 60; deg += 10) {
    const y = baseY - deg * pxPerDeg;
    if (Math.abs(y) > h * 0.28) continue;
    const halfW = deg === 0 ? 110 : 42;
    const gap = 22;
    hudCtx.strokeStyle = deg === 0 ? hudColor : hudDim;
    hudCtx.setLineDash(deg < 0 ? [5, 4] : []);
    hudCtx.beginPath();
    hudCtx.moveTo(-halfW, y); hudCtx.lineTo(-gap, y);
    hudCtx.moveTo(gap, y); hudCtx.lineTo(halfW, y);
    hudCtx.stroke();
    if (deg !== 0) hudCtx.fillText(`${deg > 0 ? '+' : ''}${deg}`, halfW + 6, y + 3);
  }
  hudCtx.setLineDash([]);
  hudCtx.restore();

  // Airspeed & Altitude Tapes
  const knots = Math.round(state.speed * 1.94384);
  const altFt = Math.max(0, Math.round(state.pos.y * 3.28084));
  const tapeOffset = Math.min(w * 0.26, 260);
  hudCtx.strokeStyle = hudDim;
  hudCtx.lineWidth = 1.3;
  hudCtx.beginPath();
  hudCtx.moveTo(cx - tapeOffset, cy - 82); hudCtx.lineTo(cx - tapeOffset, cy + 82);
  hudCtx.moveTo(cx + tapeOffset, cy - 82); hudCtx.lineTo(cx + tapeOffset, cy + 82);
  hudCtx.stroke();

  hudCtx.fillStyle = 'rgba(6, 20, 24, 0.55)';
  hudCtx.strokeStyle = hudColor;
  hudCtx.fillRect(cx - tapeOffset - 66, cy - 14, 60, 28);
  hudCtx.strokeRect(cx - tapeOffset - 66, cy - 14, 60, 28);
  hudCtx.fillRect(cx + tapeOffset + 6, cy - 14, 66, 28);
  hudCtx.strokeRect(cx + tapeOffset + 6, cy - 14, 66, 28);

  hudCtx.fillStyle = '#e8fff2';
  hudCtx.font = 'bold 13px ui-monospace, Menlo, monospace';
  hudCtx.textAlign = 'right';
  hudCtx.fillText(`${knots}`, cx - tapeOffset - 12, cy + 5);
  hudCtx.font = '9px ui-monospace, Menlo, monospace';
  hudCtx.fillStyle = hudColor;
  hudCtx.fillText('KTS', cx - tapeOffset - 12, cy - 20);

  hudCtx.textAlign = 'left';
  hudCtx.fillStyle = '#e8fff2';
  hudCtx.font = 'bold 13px ui-monospace, Menlo, monospace';
  hudCtx.fillText(`${altFt}`, cx + tapeOffset + 12, cy + 5);
  hudCtx.font = '9px ui-monospace, Menlo, monospace';
  hudCtx.fillStyle = hudColor;
  hudCtx.fillText('ALT FT', cx + tapeOffset + 12, cy - 20);

  // Active Sky Ring Waypoint
  const activeRing = rings[net.activeRingIdx];
  if (activeRing) {
    const p = projectToScreen(activeRing.group.position);
    const dist = Math.round(state.pos.distanceTo(activeRing.group.position));
    const margin = 44;
    let sx = p.x, sy = p.y;
    const offscreen = p.behind || sx < margin || sx > w - margin || sy < margin || sy > h - margin;
    if (offscreen) {
      let dx = p.x - cx, dy = p.y - cy;
      if (p.behind) { dx = -dx; dy = -dy; }
      const ang = Math.atan2(dy, dx);
      sx = cx + Math.cos(ang) * Math.min(w * 0.43, h * 0.41);
      sy = cy + Math.sin(ang) * Math.min(w * 0.43, h * 0.41);
    }
    hudCtx.save();
    hudCtx.translate(sx, sy);
    hudCtx.strokeStyle = '#ffd166';
    hudCtx.lineWidth = 1.8;
    hudCtx.beginPath();
    hudCtx.moveTo(0, -10); hudCtx.lineTo(10, 0); hudCtx.lineTo(0, 10); hudCtx.lineTo(-10, 0);
    hudCtx.closePath();
    hudCtx.stroke();
    hudCtx.fillStyle = '#ffe599';
    hudCtx.font = '10px ui-monospace, Menlo, monospace';
    hudCtx.textAlign = 'center';
    hudCtx.fillText(`RING ${dist}m`, 0, 22);
    hudCtx.restore();
  }

  // Remote Players IFF Brackets (Friendly Cyan vs Enemy Red + Lock Diamond!)
  for (const r of remoteJets.values()) {
    if (!r.alive) continue;
    const enemy = isEnemyPlayer(r);
    const p = projectToScreen(r.group.position);
    const dist = Math.round(state.pos.distanceTo(r.group.position));
    const margin = 42;
    let sx = p.x, sy = p.y;
    const offscreen = p.behind || sx < margin || sx > w - margin || sy < margin || sy > h - margin;

    if (offscreen) {
      if (!enemy && dist > 3500) continue;
      let dx = p.x - cx, dy = p.y - cy;
      if (p.behind) { dx = -dx; dy = -dy; }
      const ang = Math.atan2(dy, dx);
      sx = cx + Math.cos(ang) * Math.min(w * 0.44, h * 0.42);
      sy = cy + Math.sin(ang) * Math.min(w * 0.44, h * 0.42);
      hudCtx.save();
      hudCtx.translate(sx, sy);
      hudCtx.rotate(ang);
      hudCtx.fillStyle = enemy ? '#ff4d6d' : '#38bdf8';
      hudCtx.beginPath();
      hudCtx.moveTo(10, 0); hudCtx.lineTo(-6, -6); hudCtx.lineTo(-6, 6);
      hudCtx.closePath();
      hudCtx.fill();
      hudCtx.restore();
      continue;
    }

    const isTarget = state.lockedTarget && state.lockedTarget.kind === 'player' && state.lockedTarget.id === r.meta.id;
    const locked = isTarget && state.lockProgress >= 0.98;

    hudCtx.save();
    hudCtx.translate(sx, sy);
    const col = !enemy ? '#38bdf8' : (locked ? '#ff3344' : (isTarget ? '#ffb703' : '#ff6b6b'));
    hudCtx.strokeStyle = col;
    hudCtx.lineWidth = locked ? 2.4 : 1.5;
    const sz = locked ? 20 : 15;
    hudCtx.strokeRect(-sz, -sz, sz * 2, sz * 2);

    // Health bar above remote jet
    const hpFrac = Math.max(0, Math.min(1, r.hp / 100));
    hudCtx.fillStyle = 'rgba(0,0,0,0.55)';
    hudCtx.fillRect(-18, -sz - 9, 36, 4);
    hudCtx.fillStyle = enemy ? '#ff4d6d' : '#38bdf8';
    hudCtx.fillRect(-18, -sz - 9, 36 * hpFrac, 4);

    if (isTarget) {
      hudCtx.beginPath();
      hudCtx.arc(0, 0, sz + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.lockProgress);
      hudCtx.stroke();
      hudCtx.fillStyle = locked ? '#ff5c5c' : '#ffd166';
      hudCtx.font = 'bold 10px ui-monospace, Menlo, monospace';
      hudCtx.textAlign = 'center';
      hudCtx.fillText(locked ? 'FOX-3 LOCK [SPACE]' : 'LOCKING...', 0, -sz - 16);
    }

    hudCtx.fillStyle = col;
    hudCtx.font = 'bold 10px ui-monospace, Menlo, monospace';
    hudCtx.textAlign = 'center';
    hudCtx.fillText(`${r.meta.name} · ${dist}m`, 0, sz + 14);
    hudCtx.restore();
  }

  // Rogue Drone Brackets
  for (const d of drones) {
    if (!d.alive) continue;
    const p = projectToScreen(d.mesh.position);
    if (p.behind) continue;
    const dist = state.pos.distanceTo(d.mesh.position);
    if (dist > 2400) continue;
    const isTarget = state.lockedTarget && state.lockedTarget.kind === 'drone' && state.lockedTarget.id === d.id;
    const locked = isTarget && state.lockProgress >= 0.98;

    hudCtx.save();
    hudCtx.translate(p.x, p.y);
    hudCtx.strokeStyle = locked ? '#ff3b3b' : (isTarget ? '#ffb703' : 'rgba(255, 140, 100, 0.6)');
    hudCtx.lineWidth = locked ? 2.1 : 1.2;
    const sz = locked ? 17 : 12;
    hudCtx.strokeRect(-sz, -sz, sz * 2, sz * 2);
    if (isTarget) {
      hudCtx.beginPath();
      hudCtx.arc(0, 0, sz + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.lockProgress);
      hudCtx.stroke();
      hudCtx.fillStyle = locked ? '#ff5c5c' : '#ffd166';
      hudCtx.font = 'bold 10px ui-monospace, Menlo, monospace';
      hudCtx.textAlign = 'center';
      hudCtx.fillText(locked ? 'LOCK [SPACE]' : 'LOCKING...', 0, -sz - 10);
    }
    hudCtx.fillStyle = 'rgba(255, 190, 165, 0.8)';
    hudCtx.font = '9px ui-monospace, Menlo, monospace';
    hudCtx.textAlign = 'center';
    hudCtx.fillText(`DRONE ${Math.round(dist)}m`, 0, sz + 12);
    hudCtx.restore();
  }

  // --- Tactical Heading-Up Fighter Radar / Minimap (Bottom-Right) ---
  drawRadar(w, h);
}

const radarFwd = new THREE.Vector3();
const radarEnemyFwd = new THREE.Vector3();
function drawRadar(w, h) {
  const R = Math.min(92, Math.max(68, Math.min(w, h) * 0.125));
  const rx = w - R - 22;
  const ry = h - R - 22;
  const range = RADAR_RANGES[radarRangeIdx];

  // Player horizontal forward vector & yaw heading
  radarFwd.set(0, 0, -1).applyQuaternion(state.quat);
  let yaw = Math.atan2(radarFwd.x, -radarFwd.z); // 0 = North (-Z), +PI/2 = East (+X)
  if (!Number.isFinite(yaw)) yaw = 0;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  // Convert world (x, z) to radar-local (px, py) where UP (-y) is straight ahead!
  function worldToRadar(wx, wz) {
    const dx = wx - state.pos.x;
    const dz = wz - state.pos.z;
    // Rotate into heading-up frame: forward = (sinY, -cosY), right = (cosY, sinY)
    const right = dx * cosY + dz * sinY;
    const ahead = dx * sinY - dz * cosY;
    return {
      x: (right / range) * R,
      y: -(ahead / range) * R,
      dist: Math.hypot(dx, dz),
    };
  }

  hudCtx.save();
  hudCtx.translate(rx, ry);

  // Dark circular MFD glass background
  hudCtx.beginPath();
  hudCtx.arc(0, 0, R, 0, Math.PI * 2);
  hudCtx.fillStyle = 'rgba(4, 16, 20, 0.76)';
  hudCtx.fill();
  hudCtx.lineWidth = 1.8;
  hudCtx.strokeStyle = 'rgba(116, 255, 178, 0.58)';
  hudCtx.stroke();

  // Clip radar interior
  hudCtx.save();
  hudCtx.beginPath();
  hudCtx.arc(0, 0, R - 1, 0, Math.PI * 2);
  hudCtx.clip();

  // Forward 15-deg FOX-3 radar lock cone (matches tight 0.13 rad half-angle)
  hudCtx.beginPath();
  hudCtx.moveTo(0, 0);
  hudCtx.arc(0, 0, R, -Math.PI / 2 - 0.14, -Math.PI / 2 + 0.14);
  hudCtx.closePath();
  hudCtx.fillStyle = 'rgba(72, 255, 165, 0.12)';
  hudCtx.fill();

  // Concentric range rings + crosshairs
  hudCtx.strokeStyle = 'rgba(116, 255, 178, 0.18)';
  hudCtx.lineWidth = 1;
  [0.33, 0.66].forEach((f) => {
    hudCtx.beginPath();
    hudCtx.arc(0, 0, R * f, 0, Math.PI * 2);
    hudCtx.stroke();
  });
  hudCtx.beginPath();
  hudCtx.moveTo(-R, 0); hudCtx.lineTo(R, 0);
  hudCtx.moveTo(0, -R); hudCtx.lineTo(0, R);
  hudCtx.stroke();

  // Rotating subtle radar sweep beam
  const sweepAng = (performance.now() * 0.0024) % (Math.PI * 2);
  hudCtx.beginPath();
  hudCtx.moveTo(0, 0);
  hudCtx.arc(0, 0, R, sweepAng - 0.32, sweepAng);
  hudCtx.closePath();
  hudCtx.fillStyle = 'rgba(72, 255, 165, 0.09)';
  hudCtx.fill();

  // Both Airbase Runways on Radar (Alpha South & Bravo North)
  hudCtx.strokeStyle = 'rgba(148, 220, 255, 0.55)';
  hudCtx.lineWidth = 3;
  for (const rwy of RUNWAYS) {
    const a = worldToRadar(rwy.x, rwy.zMin);
    const b = worldToRadar(rwy.x, rwy.zMax);
    hudCtx.beginPath();
    hudCtx.moveTo(a.x, a.y);
    hudCtx.lineTo(b.x, b.y);
    hudCtx.stroke();
  }

  // Stunt Obstacles on Radar (Violet markers: B=Bridge, T=Tunnel, P=Pylon Gate)
  hudCtx.font = 'bold 8px ui-monospace, Menlo, monospace';
  hudCtx.textAlign = 'center';
  hudCtx.textBaseline = 'middle';
  const drawStuntPin = (wx, wz, ch) => {
    const sp = worldToRadar(wx, wz);
    if (Math.hypot(sp.x, sp.y) > R - 7) return;
    hudCtx.fillStyle = 'rgba(192, 132, 252, 0.9)';
    hudCtx.beginPath();
    hudCtx.arc(sp.x, sp.y, 5.5, 0, Math.PI * 2);
    hudCtx.fill();
    hudCtx.fillStyle = '#0b0816';
    hudCtx.fillText(ch, sp.x, sp.y + 0.5);
  };
  for (const b of stuntBridges) drawStuntPin(b.x, b.z, 'B');
  drawStuntPin(stuntTunnel.x, (stuntTunnel.zMin + stuntTunnel.zMax) / 2, 'T');
  for (const p of stuntPylons) drawStuntPin(p.x, p.z, 'P');

  // Active Sky Ring (Gold circle, clamped to edge if out of range)
  const activeRing = rings[net.activeRingIdx];
  if (activeRing) {
    const rp = worldToRadar(activeRing.group.position.x, activeRing.group.position.z);
    const len = Math.hypot(rp.x, rp.y);
    const maxR = R - 8;
    const px = len > maxR ? (rp.x / len) * maxR : rp.x;
    const py = len > maxR ? (rp.y / len) * maxR : rp.y;
    hudCtx.strokeStyle = '#ffd166';
    hudCtx.lineWidth = 2;
    hudCtx.beginPath();
    hudCtx.arc(px, py, 5, 0, Math.PI * 2);
    hudCtx.stroke();
  }

  // Patrolling Rogue Drones (Orange diamonds)
  for (const d of drones) {
    if (!d.alive) continue;
    const dp = worldToRadar(d.mesh.position.x, d.mesh.position.z);
    if (Math.hypot(dp.x, dp.y) > R - 5) continue;
    hudCtx.save();
    hudCtx.translate(dp.x, dp.y);
    hudCtx.fillStyle = '#fb923c';
    hudCtx.beginPath();
    hudCtx.moveTo(0, -4); hudCtx.lineTo(4, 0); hudCtx.lineTo(0, 4); hudCtx.lineTo(-4, 0);
    hudCtx.closePath();
    hudCtx.fill();
    hudCtx.restore();
  }

  // Active Missiles (bright yellow pips)
  for (const p of projectiles) {
    if (!p.isMissile) continue;
    const mp = worldToRadar(p.mesh.position.x, p.mesh.position.z);
    if (Math.hypot(mp.x, mp.y) > R - 4) continue;
    hudCtx.fillStyle = '#fde047';
    hudCtx.beginPath();
    hudCtx.arc(mp.x, mp.y, 2.5, 0, Math.PI * 2);
    hudCtx.fill();
  }

  // Remote Players (Directional aircraft triangles! Clamped to rim if far so you ALWAYS see enemies!)
  for (const r of remoteJets.values()) {
    if (!r.alive) continue;
    const enemy = isEnemyPlayer(r);
    const pp = worldToRadar(r.group.position.x, r.group.position.z);
    const len = Math.hypot(pp.x, pp.y);
    const maxR = R - 9;
    const clamped = len > maxR;
    const px = clamped ? (pp.x / len) * maxR : pp.x;
    const py = clamped ? (pp.y / len) * maxR : pp.y;

    // Remote jet heading relative to player
    radarEnemyFwd.set(0, 0, -1).applyQuaternion(r.group.quaternion);
    const enemyYaw = Math.atan2(radarEnemyFwd.x, -radarEnemyFwd.z);
    const relHeading = enemyYaw - yaw;

    const isLocked = state.lockedTarget && state.lockedTarget.kind === 'player' && state.lockedTarget.id === r.meta.id;
    const col = !enemy ? '#38bdf8' : '#ff3b5c';

    hudCtx.save();
    hudCtx.translate(px, py);

    // Pulsing ring if locked or off-range enemy
    if (isLocked) {
      hudCtx.strokeStyle = '#ffd166';
      hudCtx.lineWidth = 1.6;
      hudCtx.beginPath();
      hudCtx.arc(0, 0, 9, 0, Math.PI * 2);
      hudCtx.stroke();
    }

    hudCtx.save();
    hudCtx.rotate(relHeading);
    hudCtx.fillStyle = col;
    hudCtx.beginPath();
    hudCtx.moveTo(0, -6.5);
    hudCtx.lineTo(5, 5.5);
    hudCtx.lineTo(0, 2.5);
    hudCtx.lineTo(-5, 5.5);
    hudCtx.closePath();
    hudCtx.fill();
    hudCtx.restore();

    // Relative altitude indicator (+ above / - below)
    const dy = r.group.position.y - state.pos.y;
    if (Math.abs(dy) > 45 && !clamped) {
      hudCtx.fillStyle = col;
      hudCtx.font = 'bold 8px ui-monospace, Menlo, monospace';
      hudCtx.textAlign = 'left';
      hudCtx.fillText(dy > 0 ? '▲' : '▼', 7, 3);
    }
    hudCtx.restore();
  }

  // Own Raptor Icon at Dead Center (always pointing UP)
  hudCtx.fillStyle = '#e8fff2';
  hudCtx.beginPath();
  hudCtx.moveTo(0, -7);
  hudCtx.lineTo(5.5, 5);
  hudCtx.lineTo(0, 2);
  hudCtx.lineTo(-5.5, 5);
  hudCtx.closePath();
  hudCtx.fill();

  hudCtx.restore(); // end clip

  // Rotating Cardinal N/E/S/W Compass Labels around rim
  hudCtx.font = 'bold 9px ui-monospace, Menlo, monospace';
  hudCtx.textAlign = 'center';
  hudCtx.textBaseline = 'middle';
  [
    { lbl: 'N', ang: -yaw },
    { lbl: 'E', ang: Math.PI / 2 - yaw },
    { lbl: 'S', ang: Math.PI - yaw },
    { lbl: 'W', ang: -Math.PI / 2 - yaw },
  ].forEach(({ lbl, ang }) => {
    const cxL = Math.sin(ang) * (R + 10);
    const cyL = -Math.cos(ang) * (R + 10);
    hudCtx.fillStyle = lbl === 'N' ? '#ff6b6b' : 'rgba(154, 255, 200, 0.72)';
    hudCtx.fillText(lbl, cxL, cyL);
  });

  // Radar Range Readout Tag (bottom-left of bezel)
  const kmText = `${(range / 1000).toFixed(range % 1000 === 0 ? 0 : 1)} KM`;
  hudCtx.fillStyle = 'rgba(154, 255, 200, 0.85)';
  hudCtx.font = 'bold 9px ui-monospace, Menlo, monospace';
  hudCtx.textAlign = 'center';
  hudCtx.fillText(`RADAR ${kmText}`, 0, R + 16);

  hudCtx.restore();
}

function handleResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  const dpr = Math.min(window.devicePixelRatio, 2);
  hudCanvas.width = window.innerWidth * dpr;
  hudCanvas.height = window.innerHeight * dpr;
  hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', handleResize);
handleResize();

// ============================================================================
// 10. MAIN SIMULATION LOOP
// ============================================================================
const clock = new THREE.Clock();
const tmpForward = new THREE.Vector3();
const tmpRight = new THREE.Vector3();
const tmpUp = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpTipW = new THREE.Vector3();

function updateTrail(trail, localTip, active) {
  if (active) {
    tmpTipW.copy(localTip).applyMatrix4(jetGroup.matrixWorld);
    trail.history.unshift(tmpTipW.clone());
    if (trail.history.length > TRAIL_POINTS) trail.history.pop();
    trail.mat.opacity = Math.min(0.45, trail.mat.opacity + 0.04);
  } else {
    trail.mat.opacity = Math.max(0, trail.mat.opacity - 0.025);
    if (trail.mat.opacity <= 0.01) trail.history.length = 0;
  }
  const arr = trail.positions;
  for (let i = 0; i < TRAIL_POINTS; i++) {
    const pt = trail.history[Math.min(i, Math.max(0, trail.history.length - 1))];
    if (pt) { arr[i * 3] = pt.x; arr[i * 3 + 1] = pt.y; arr[i * 3 + 2] = pt.z; }
    else { arr[i * 3] = state.pos.x; arr[i * 3 + 1] = state.pos.y; arr[i * 3 + 2] = state.pos.z; }
  }
  trail.line.geometry.attributes.position.needsUpdate = true;
}

function forwardAngle(a, b) {
  return Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1));
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.elapsedTime;
  const syncSec = (performance.now() + net.serverTimeOffsetMs) / 1000;
  pollGamepad(dt);

  towerBeacons.forEach((b) => b.scale.setScalar(0.85 + Math.sin(elapsed * 5.0) * 0.28));

  // Animate retractable landing gear smoothly (0 = stowed inside belly, 1 = locked down)
  state.gearDeploy = THREE.MathUtils.lerp(state.gearDeploy, state.gearDown ? 1 : 0, 1 - Math.exp(-7 * dt));
  const gearVisible = state.gearDeploy > 0.03;
  gearPivots.forEach((piv) => {
    piv.visible = gearVisible;
    piv.rotation.x = -(1 - state.gearDeploy) * (Math.PI * 0.52);
    piv.scale.setScalar(0.4 + 0.6 * state.gearDeploy);
  });

  // Stunt Replay Studio takes full control of scene & camera while open!
  if (studio.active) {
    updateReplayStudio(dt, elapsed);
    renderer.render(scene, camera);
    hudCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    return;
  }

  // Interpolate Remote LAN Jets (skipped while killcam is posing replay actors)
  if (!killcam.active) {
    for (const r of remoteJets.values()) {
      if (!r.alive) continue;
      r.group.position.lerp(r.targetPos, 1 - Math.exp(-14 * dt));
      r.group.quaternion.slerp(r.targetQuat, 1 - Math.exp(-14 * dt));
      const ab = r.boosting ? 1.0 : 0.35;
      const flick = 0.9 + Math.sin(elapsed * 50 + r.meta.id) * 0.1;
      r.plumes.forEach((p) => {
        p.group.scale.set(0.75 + ab * 0.4, 0.75 + ab * 0.4, (0.35 + ab * 1.4) * flick);
        p.outerMat.opacity = 0.25 + ab * 0.55;
        p.innerMat.opacity = 0.35 + ab * 0.65;
      });
    }
  }

  // Synchronized Rogue Drone orbits
  for (const d of drones) {
    if (net.soloMode && !d.alive) {
      d.respawnTimer -= dt;
      if (d.respawnTimer <= 0) { d.alive = true; d.mesh.visible = true; }
    }
    if (!d.alive) continue;
    const ang = d.baseAngle + syncSec * d.orbitSpeed;
    const nx = d.orbitCenter.x + Math.cos(ang) * d.orbitRadius;
    const nz = d.orbitCenter.z + Math.sin(ang) * d.orbitRadius;
    const ny = Math.max(d.orbitCenter.y + Math.sin(ang * 2) * 24, getTerrainHeight(nx, nz) + 65);
    const nextAng = ang + d.orbitSpeed * 0.05;
    const tx = d.orbitCenter.x + Math.cos(nextAng) * d.orbitRadius;
    const tz = d.orbitCenter.z + Math.sin(nextAng) * d.orbitRadius;
    const ty = Math.max(d.orbitCenter.y + Math.sin(nextAng * 2) * 24, getTerrainHeight(tx, tz) + 65);
    d.mesh.position.set(nx, ny, nz);
    d.mesh.lookAt(tx, ty, tz);
  }

  // Sky Rings animation
  rings.forEach((r, idx) => {
    const isActive = idx === net.activeRingIdx;
    r.group.rotation.z += dt * (isActive ? 1.4 : 0.4);
    if (isActive) {
      r.mat.color.setHex(0xffd166);
      r.mat.emissive.setHex(0xff9f1c);
      r.mat.emissiveIntensity = 1.7 + Math.sin(elapsed * 7) * 0.4;
      r.group.scale.setScalar(1.0 + Math.sin(elapsed * 5) * 0.04);
    } else {
      r.mat.color.setHex(0x38e8ff);
      r.mat.emissive.setHex(0x0088aa);
      r.mat.emissiveIntensity = 0.65;
      r.group.scale.setScalar(1.0);
    }
  });

  // Lobby / Match-Over Showcase Orbit around your Raptor!
  const inOverlay = !overlay.classList.contains('hidden');
  if (inOverlay) {
    jetGroup.visible = true;
    jetGroup.position.set(0, 125, -40);
    jetGroup.rotation.set(0.06, Math.sin(elapsed * 0.25) * 0.15, Math.sin(elapsed * 0.6) * 0.08);
    const orbitAng = elapsed * 0.32;
    camera.position.set(Math.sin(orbitAng) * 24, 131 + Math.sin(elapsed * 0.5) * 2.5, -40 + Math.cos(orbitAng) * 24);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 125, -40);
    plumePairs.forEach((p) => p.group.scale.set(0.85, 0.85, 0.7 + Math.sin(elapsed * 28) * 0.08));
    renderer.render(scene, camera);
    hudCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    return;
  }

  // Solo Mode Timer & Respawn
  if (net.soloMode && net.phase === 'playing') {
    if (net.durationSec > 0) {
      net.timeRemaining = Math.max(0, net.timeRemaining - dt);
      matchClock.textContent = formatClock(net.timeRemaining);
      if (net.timeRemaining <= 0) {
        net.phase = 'ended';
        showMatchOver({
          winnerText: `SORTIE COMPLETE — ${state.score.toLocaleString()} PTS`,
          teamScores: { alpha: 0, bravo: 0 },
          roster: [{
            id: net.myId, name: net.myName, team: 'alpha', color: '#38bdf8',
            score: state.score, kills: state.kills, deaths: state.deaths,
            rings: state.ringsPassed, drones: state.dronesDestroyed,
          }],
        });
      }
    }
    if (!state.alive) {
      state.soloRespawnTimer -= dt;
      if (state.soloRespawnTimer <= 0) {
        if (net.spawnMode === 'runway') applySpawn([0, 10.6, 155], 0, true);
        else applySpawn([0, 115, 160], 0, false);
      }
    }
  }

  // Local Flight Physics (Runway Ground Roll / Takeoff OR Airborne 6-DOF Flight)
  if (net.phase === 'playing' && state.alive) {
    // Also guard against snapshots arriving while in Replay Studio
    if (studio.active) return;
    const kbPitch = (keys['KeyS'] || keys['ArrowDown'] ? 1 : 0) - (keys['KeyW'] || keys['ArrowUp'] ? 1 : 0);
    const pitchIn = THREE.MathUtils.clamp(kbPitch + pad.pitch, -1, 1) * (invertPitch ? -1 : 1);
    const kbRoll = (keys['KeyA'] || keys['ArrowLeft'] ? 1 : 0) - (keys['KeyD'] || keys['ArrowRight'] ? 1 : 0);
    const rollIn = THREE.MathUtils.clamp(kbRoll + pad.roll, -1, 1);
    const kbYaw = (keys['KeyQ'] ? 1 : 0) - (keys['KeyE'] ? 1 : 0);
    const yawIn = THREE.MathUtils.clamp(kbYaw + pad.yaw, -1, 1);
    const thrUpAmt = Math.max((keys['KeyR'] || keys['Equal'] || keys['NumpadAdd']) ? 1 : 0, pad.thrUp);
    const thrDownAmt = Math.max((keys['KeyF'] || keys['Minus'] || keys['NumpadSubtract']) ? 1 : 0, pad.thrDown);
    const shiftHeld = !!(keys['ShiftLeft'] || keys['ShiftRight'] || pad.boost);
    const boosting = shiftHeld && (state.grounded || state.boost > 2);
    const braking = !!(keys['ControlLeft'] || keys['ControlRight'] || keys['KeyX'] || pad.brake);

    // Incremental 0%..100% keyboard & analog trigger throttle adjustment
    if (thrUpAmt > 0) state.throttle = Math.min(1.0, state.throttle + 0.58 * thrUpAmt * dt);
    if (thrDownAmt > 0) state.throttle = Math.max(0.0, state.throttle - 0.58 * thrDownAmt * dt);
    if (shiftHeld && state.grounded) state.throttle = Math.min(1.0, state.throttle + 0.85 * dt);

    if (keys['Space'] || pad.fire) fireWeapon();
    state.fireCooldown = Math.max(0, state.fireCooldown - dt);
    state.takeoffGrace = Math.max(0, state.takeoffGrace - dt);
    state.landingCooldown = Math.max(0, state.landingCooldown - dt);
    state.towerBuzzCooldown = Math.max(0, state.towerBuzzCooldown - dt);

    let activeRunway = null;
    for (const rwy of RUNWAYS) {
      if (Math.abs(state.pos.x - rwy.x) <= rwy.halfW + 3 && state.pos.z >= rwy.zMin - 10 && state.pos.z <= rwy.zMax + 10) {
        activeRunway = rwy;
        break;
      }
    }

    if (state.grounded) {
      // ---- RUNWAY TAXI, TAKEOFF ROLL & ROTATION (0..100% Throttle Driven) ----
      setGear(true);
      state.boost = Math.min(100, state.boost + 18 * dt);
      const effectiveThr = shiftHeld ? 1.0 : state.throttle;
      if (braking) {
        state.speed = Math.max(0, state.speed - 68 * dt);
      } else if (effectiveThr > 0.01) {
        const targetGroundSpd = effectiveThr * (shiftHeld ? 190 : 165);
        const accel = shiftHeld ? 58 : (22 + effectiveThr * 34);
        if (state.speed < targetGroundSpd) {
          state.speed = Math.min(targetGroundSpd, state.speed + accel * dt);
        } else {
          state.speed = Math.max(targetGroundSpd, state.speed - 16 * dt);
        }
        state.shake = Math.max(state.shake, state.speed > 55 ? 0.12 : 0.03);
      } else {
        state.speed = Math.max(0, state.speed - 12 * dt);
      }

      // Nosewheel steering on runway
      const steer = (rollIn + yawIn) * (state.speed > 5 ? 0.72 : 0.25);
      state.groundYaw += steer * dt;

      // Rotate nose up when speed >= 75 m/s (~145 KTS) and pulling back,
      // OR auto-lift once aerodynamic wing lift peaks (~128 m/s at high throttle)
      const canRotate = state.speed >= 75;
      const autoLift = effectiveThr >= 0.85 && state.speed >= 128;
      const pitchVisual = canRotate && (pitchIn > 0 || autoLift) ? 0.22 : 0;
      state.quat.setFromEuler(new THREE.Euler(pitchVisual, state.groundYaw, 0, 'YXZ'));

      tmpForward.set(-Math.sin(state.groundYaw), 0, -Math.cos(state.groundYaw));
      state.pos.addScaledVector(tmpForward, state.speed * dt);
      state.pos.y = 10.6;
      state.gLoad = 1.0;

      // Lift off!
      const leavingRunwayFast = !activeRunway && state.speed >= 72;
      if ((canRotate && pitchIn > 0.2) || autoLift || leavingRunwayFast) {
        state.grounded = false;
        state.takeoffGrace = 1.5;
        state.throttle = Math.max(state.throttle, 0.7);
        state.speed = Math.max(state.speed, 124);
        state.pos.y = 13.0;
        state.quat.setFromEuler(new THREE.Euler(0.24, state.groundYaw, 0, 'YXZ'));
        ilsBanner.classList.add('hidden');
        if (!state.takeoffAwarded) {
          state.takeoffAwarded = true;
          awardStunt('SCRAMBLE TAKEOFF', 150, '#4ade80');
        } else {
          showToast('AIRBORNE — PRESS [G] TO RETRACT GEAR', 2.0);
        }
      } else if (!activeRunway && state.speed < 72) {
        const nearest = Math.abs(state.pos.z - RUNWAYS[0].zCenter) < Math.abs(state.pos.z - RUNWAYS[1].zCenter) ? RUNWAYS[0] : RUNWAYS[1];
        state.pos.x = THREE.MathUtils.clamp(state.pos.x, nearest.x - nearest.halfW, nearest.x + nearest.halfW);
        state.pos.z = THREE.MathUtils.clamp(state.pos.z, nearest.zMin, nearest.zMax);
        state.speed *= 0.85;
      }

      // Live Takeoff Prompt Banner
      const ktsNow = Math.round(state.speed * 1.94384);
      const thrPct = Math.round(state.throttle * 100);
      ilsBanner.classList.remove('hidden');
      if (state.speed < 75) {
        ilsBanner.textContent = `RUNWAY (${ktsNow} KTS · THR ${thrPct}%) · [R]/[F] THROTTLE OR HOLD [SHIFT] · [CTRL] BRAKE`;
      } else {
        ilsBanner.textContent = `V-ROTATE REACHED (${ktsNow} KTS) · PULL BACK [S / ↓] TO LIFT OFF!`;
      }
      alertBanner.classList.add('hidden');
    } else {
      // ---- AIRBORNE 6-DOF FLIGHT PHYSICS (0..100% Throttle + Afterburner) ----
      state.pitchRate = THREE.MathUtils.lerp(state.pitchRate, pitchIn * 1.48, 1 - Math.exp(-8.5 * dt));
      state.rollRate = THREE.MathUtils.lerp(state.rollRate, rollIn * 2.45, 1 - Math.exp(-9.0 * dt));
      state.yawRate = THREE.MathUtils.lerp(state.yawRate, yawIn * 0.85, 1 - Math.exp(-7.0 * dt));

      tmpQ.setFromEuler(new THREE.Euler(state.pitchRate * dt, state.yawRate * dt, state.rollRate * dt, 'YXZ'));
      state.quat.multiply(tmpQ).normalize();

      tmpRight.set(1, 0, 0).applyQuaternion(state.quat);
      const bankSin = THREE.MathUtils.clamp(tmpRight.y, -1, 1);
      state.quat.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), bankSin * 0.62 * dt)).normalize();

      tmpForward.set(0, 0, -1).applyQuaternion(state.quat);
      const gearDrag = state.gearDown ? 24 : 0;
      const brakeDrag = braking ? 55 : 0;
      // 0% throttle -> 52 m/s idle glide; 100% throttle -> 270 m/s mil power; Shift -> 390 m/s AB
      let targetSpeed = THREE.MathUtils.lerp(state.minSpeed, state.maxMilSpeed, state.throttle) - gearDrag - brakeDrag;
      if (boosting) {
        targetSpeed = state.maxSpeed - gearDrag * 1.5;
        state.boost = Math.max(0, state.boost - 24 * dt);
        state.shake = Math.max(state.shake, 0.22);
      } else {
        state.boost = Math.min(100, state.boost + 11 * dt);
      }
      targetSpeed = Math.max(state.minSpeed, targetSpeed);

      state.speed = THREE.MathUtils.lerp(state.speed, targetSpeed, 1 - Math.exp(-2.1 * dt)) - tmpForward.y * 42 * dt;
      state.speed = THREE.MathUtils.clamp(state.speed, state.minSpeed, state.maxSpeed + 40);
      state.pos.addScaledVector(tmpForward, state.speed * dt);
      // Slight glide sink when flying at very low idle speed
      if (state.speed < 66) {
        state.pos.y -= (66 - state.speed) * 0.22 * dt;
      }

      // Arena return boundary
      if (Math.hypot(state.pos.x, state.pos.z + 1000) > 6200) {
        showToast('RETURNING TO COMBAT AREA', 1.1);
        const toCenter = new THREE.Vector3(-state.pos.x, 0, -1000 - state.pos.z).normalize();
        state.quat.slerp(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), toCenter), dt * 1.5);
      }
      if (state.pos.y > 2400) state.pos.y = 2400;

      state.gLoad = THREE.MathUtils.lerp(state.gLoad, Math.min(1.0 + Math.abs(state.pitchRate) * (state.speed / 55) + Math.abs(bankSin) * 1.2, 9.5), 1 - Math.exp(-6 * dt));

      // ---- ILS APPROACH PROMPT & RUNWAY TOUCHDOWN CHECK (re-evaluated at NEW state.pos!) ----
      let landingRunway = null;
      let nearRunway = null;
      for (const rwy of RUNWAYS) {
        if (Math.abs(state.pos.x - rwy.x) <= rwy.halfW + 26 && state.pos.z >= rwy.zMin - 40 && state.pos.z <= rwy.zMax + 40) {
          landingRunway = rwy;
        }
        if (Math.abs(state.pos.x - rwy.x) < 130 && state.pos.z > rwy.zMin - 650 && state.pos.z < rwy.zMax + 650 && state.pos.y < 160) {
          nearRunway = rwy;
        }
      }
      if (nearRunway) {
        const ktsNow = Math.round(state.speed * 1.94384);
        const gearTxt = state.gearDown ? 'GEAR DOWN ✓' : 'PRESS [G] FOR GEAR!';
        const spdTxt = state.speed < 260 ? `SPEED OK (${ktsNow} KTS)` : `SLOW DOWN [CTRL] (${ktsNow} KTS)`;
        ilsBanner.textContent = `ILS ${nearRunway.name} · ${gearTxt} · ${spdTxt}`;
        ilsBanner.classList.remove('hidden');
      } else {
        ilsBanner.classList.add('hidden');
      }

      // Check Runway Touchdown vs Crash (touchdown threshold y<=13.8 is checked BEFORE agl<4.5!)
      const groundY = Math.max(0, getTerrainHeight(state.pos.x, state.pos.z));
      const agl = state.pos.y - groundY;
      const eulerNow = new THREE.Euler().setFromQuaternion(state.quat, 'YXZ');
      const rollDegAbs = Math.abs(THREE.MathUtils.radToDeg(eulerNow.z));
      const pitchDegNow = THREE.MathUtils.radToDeg(eulerNow.x);

      // Gentle ground-effect flare assist when coming in low over runway with gear down
      if (landingRunway && state.gearDown && state.pos.y < 26 && pitchDegNow < -4 && pitchDegNow > -32) {
        const levelQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.03, eulerNow.y, 0, 'YXZ'));
        state.quat.slerp(levelQ, 1 - Math.exp(-3.5 * dt));
      }

      const inTouchdownHeight = landingRunway && state.takeoffGrace <= 0 && tmpForward.y <= 0.04 && state.pos.y <= landingRunway.y + 5.3;
      const gearReady = state.gearDown && state.gearDeploy > 0.35;
      if (inTouchdownHeight && gearReady && state.speed < 275 && rollDegAbs < 50 && pitchDegNow > -35) {
        // SAFE LANDING TOUCHDOWN!
        state.grounded = true;
        state.throttle = 0.0;
        state.pos.y = 10.6;
        state.groundYaw = Math.atan2(-tmpForward.x, -tmpForward.z);
        state.quat.setFromEuler(new THREE.Euler(0, state.groundYaw, 0, 'YXZ'));
        state.speed = Math.min(state.speed, 135);
        state.shake = 0.24;
        audio.playTouchdown();
        pulseRumble(0.55, 0.35, 190);
        if (state.landingCooldown <= 0) {
          state.landingCooldown = 20;
          state.takeoffAwarded = false;
          awardStunt(`TOUCHDOWN ${landingRunway.name}`, 500, '#38bdf8', true);
        } else {
          showToast('TOUCHDOWN — HOLD [CTRL] TO STOP OR [SHIFT] FOR TOUCH-AND-GO', 2.0);
        }
      } else if (agl < 4.5) {
        let reason = groundY <= 0.5 ? 'WATER IMPACT' : 'TERRAIN IMPACT';
        if (landingRunway) {
          if (!state.gearDown) reason = 'GEAR-UP BELLY CRASH (PRESS [G])';
          else if (state.speed >= 275) reason = 'TOO FAST TO LAND (USE [CTRL])';
          else if (pitchDegNow <= -35) reason = 'NOSE-DIVE LANDING IMPACT';
          else if (rollDegAbs >= 50) reason = 'WING-STRIKE LANDING CRASH';
        }
        state.alive = false;
        jetGroup.visible = false;
        spawnExplosion(state.pos, 2.2);
        pulseRumble(1.0, 0.8, 450);
        audio.updateEngine(0, 0);
        alertBanner.classList.add('hidden');
        ilsBanner.classList.add('hidden');
        if (net.soloMode) {
          state.deaths++;
          state.score = Math.max(0, state.score - 150);
          state.soloRespawnTimer = 5.1;
          updateHUDNumbers();
        } else {
          sendWS({ type: 'crash' });
        }
        startKillcam({ crashReason: reason, duration: 5.0 });
      } else if (agl < 38 && !nearRunway) {
        alertBanner.textContent = 'PULL UP // LOW ALTITUDE';
        alertBanner.classList.remove('hidden');
      } else {
        alertBanner.classList.add('hidden');
      }

      // ---- STUNT OBSTACLES & AERIAL CHALLENGES DETECTION ----
      if (state.alive && !state.grounded) {
        // 1. Arch Bridge Threading (fly UNDER deck!)
        for (const b of stuntBridges) {
          b.cooldown = Math.max(0, b.cooldown - dt);
          const side = state.pos.z >= b.z ? 1 : -1;
          if (b.prevSide !== 0 && side !== b.prevSide && b.cooldown <= 0) {
            if (Math.abs(state.pos.x - b.x) < b.clearHalfX && state.pos.y < b.deckY - 4) {
              b.cooldown = 8;
              awardStunt('BRIDGE THREAD', 400, '#c084fc');
            }
          }
          b.prevSide = side;
        }

        // 2. Mountain Blast Tunnel Run
        stuntTunnel.cooldown = Math.max(0, stuntTunnel.cooldown - dt);
        const inTunnelXY = Math.abs(state.pos.x - stuntTunnel.x) < stuntTunnel.halfW - 2 &&
          state.pos.y > stuntTunnel.yFloor + 2 && state.pos.y < stuntTunnel.yFloor + stuntTunnel.height - 2;
        if (inTunnelXY && state.pos.z >= stuntTunnel.zMin && state.pos.z <= stuntTunnel.zMax) {
          if (!stuntTunnel.entered && stuntTunnel.cooldown <= 0) {
            stuntTunnel.entered = true;
          }
          if (stuntTunnel.entered && Math.abs(state.pos.z - (stuntTunnel.zMin + stuntTunnel.zMax) / 2) < 35 && stuntTunnel.cooldown <= 0) {
            stuntTunnel.cooldown = 10;
            stuntTunnel.entered = false;
            awardStunt('TUNNEL RUN', 600, '#38e8ff');
          }
        } else if (!inTunnelXY) {
          stuntTunnel.entered = false;
        }

        // 3. Slalom Pylon Gates (+ Knife-Edge Bonus if banked > 50 deg!)
        for (const p of stuntPylons) {
          p.cooldown = Math.max(0, p.cooldown - dt);
          const side = state.pos.z >= p.z ? 1 : -1;
          if (p.prevSide !== 0 && side !== p.prevSide && p.cooldown <= 0) {
            if (Math.abs(state.pos.x - p.x) < p.halfGap - 2 && state.pos.y > p.baseY && state.pos.y < p.baseY + p.height) {
              p.cooldown = 7;
              if (Math.abs(bankSin) > 0.76) {
                awardStunt('KNIFE-EDGE PYLON', 550, '#f472b6');
              } else {
                awardStunt('PYLON GATE', 350, '#fb7185');
              }
            }
          }
          p.prevSide = side;
        }

        // 4. Control Tower Buzz (Top Gun style!)
        if (state.towerBuzzCooldown <= 0 && state.speed > 165) {
          for (const rwy of RUNWAYS) {
            if (state.pos.distanceTo(rwy.tower) < 62) {
              state.towerBuzzCooldown = 12;
              awardStunt('TOWER BUZZ', 300, '#fbbf24');
              break;
            }
          }
        }

        // 5. Barrel Roll (330+ deg continuous roll within 4.5s)
        if (Math.abs(state.rollRate) > 1.2) {
          state.rollAccum += state.rollRate * dt;
          state.rollTimer = 0.65;
          if (Math.abs(state.rollAccum) >= 5.75) {
            state.rollAccum = 0;
            awardStunt('BARREL ROLL', 250, '#6ee7b7');
          }
        } else {
          state.rollTimer -= dt;
          if (state.rollTimer <= 0) state.rollAccum = 0;
        }

        // 6. Inverted Flight (upside down for 2.4s)
        tmpUp.set(0, 1, 0).applyQuaternion(state.quat);
        if (tmpUp.y < -0.72) {
          state.invertedTimer += dt;
          if (state.invertedTimer >= 2.4) {
            state.invertedTimer = 0;
            awardStunt('INVERTED FLIGHT', 300, '#a78bfa');
          }
        } else {
          state.invertedTimer = Math.max(0, state.invertedTimer - dt * 2);
        }

        // 7. High-Speed Deck Skim (< 26m AGL at > 170 m/s for 2.4s)
        if (agl < 26 && agl > 4.5 && state.speed > 170 && !activeRunway) {
          state.skimTimer += dt;
          if (state.skimTimer >= 2.4) {
            state.skimTimer = 0;
            awardStunt('DECK SKIM', 250, '#38bdf8');
          }
        } else {
          state.skimTimer = Math.max(0, state.skimTimer - dt * 2);
        }
      }
    }

    jetGroup.position.copy(state.pos);
    jetGroup.quaternion.copy(state.quat);
    jetGroup.updateMatrixWorld();
    sunLight.position.copy(state.pos).addScaledVector(sunDir, 900);
    sunLight.target.position.copy(state.pos);

    // Afterburner & Audio (scales dynamically with 0..100% throttle + AB)
    const abLevel = boosting ? 1.0 : (0.04 + state.throttle * 0.55);
    const flicker = 0.9 + Math.sin(elapsed * 55) * 0.1 + Math.random() * 0.08;
    plumePairs.forEach((p) => {
      p.group.scale.set(0.65 + abLevel * 0.5, 0.65 + abLevel * 0.5, (0.12 + abLevel * 1.55) * flicker);
      p.outerMat.opacity = 0.12 + abLevel * 0.65;
      p.innerMat.opacity = 0.18 + abLevel * 0.75;
    });
    abLight.intensity = 0.8 + abLevel * 8.2 * flicker;
    abMaterials.forEach((m) => (m.emissiveIntensity = 0.8 + abLevel * 3.8));
    audio.updateEngine(Math.max(0.03, state.throttle * 0.8 + (state.speed / state.maxSpeed) * 0.2), boosting ? 1.0 : 0.0);

    const showTrails = !state.grounded && (state.gLoad > 1.85 || boosting);
    updateTrail(leftTrail, leftTipLocal, showTrails);
    updateTrail(rightTrail, rightTipLocal, showTrails);

    // Sky Ring Capture
    const activeRing = rings[net.activeRingIdx];
    if (activeRing && state.pos.distanceTo(activeRing.group.position) < RING_RADIUS + 8) {
      state.boost = Math.min(100, state.boost + 40);
      audio.playRing(2);
      if (net.soloMode) {
        state.ringsPassed++;
        state.score += 200;
        net.activeRingIdx = (net.activeRingIdx + 1) % rings.length;
        showToast('RING CLEARED +200', 1.3);
        updateHUDNumbers();
      } else {
        sendWS({ type: 'ring_pass', ringIdx: net.activeRingIdx });
        showToast('RING CLEARED +200', 1.3);
      }
    }

    // Target Lock Acquisition (Tight skill-based 7.5-deg cone, ~2.2s lock time, decays off-target!)
    let bestTarget = null;
    let bestMetric = Infinity;
    if (!net.soloMode) {
      for (const r of remoteJets.values()) {
        if (!r.alive || !isEnemyPlayer(r)) continue;
        const toR = r.group.position.clone().sub(state.pos);
        const dist = toR.length();
        if (dist > 1350 || dist < 35) continue;
        const ang = forwardAngle(tmpForward, toR.normalize());
        if (ang < 0.13 && dist * 0.7 < bestMetric) {
          bestMetric = dist * 0.7;
          bestTarget = { kind: 'player', id: r.meta.id, posObj: r.group.position };
        }
      }
    }
    for (const d of drones) {
      if (!d.alive) continue;
      const toD = d.mesh.position.clone().sub(state.pos);
      const dist = toD.length();
      if (dist > 1250 || dist < 35) continue;
      const ang = forwardAngle(tmpForward, toD.normalize());
      if (ang < 0.15 && dist < bestMetric) {
        bestMetric = dist;
        bestTarget = { kind: 'drone', id: d.id, posObj: d.mesh.position };
      }
    }

    if (bestTarget) {
      if (!state.lockedTarget || state.lockedTarget.kind !== bestTarget.kind || state.lockedTarget.id !== bestTarget.id) {
        state.lockedTarget = bestTarget;
        state.lockProgress = 0.0;
      } else {
        state.lockProgress = Math.min(1.0, state.lockProgress + dt * 0.44);
      }
      audio.playLockBeep(state.lockProgress >= 0.98);
    } else if (state.lockedTarget) {
      // Rapidly lose lock if opponent maneuvers out of your tight reticle cone!
      state.lockProgress = Math.max(0, state.lockProgress - dt * 0.9);
      if (state.lockProgress <= 0.01) state.lockedTarget = null;
    }

    // Record frame into 5s replay ring buffer
    recordReplayFrame(performance.now(), boosting);

    // Send 25 Hz state packet to LAN server
    const nowMs = performance.now();
    if (!net.soloMode && net.connected && nowMs - net.lastSendMs >= 40) {
      net.lastSendMs = nowMs;
      sendWS({
        type: 'state',
        pos: [+state.pos.x.toFixed(2), +state.pos.y.toFixed(2), +state.pos.z.toFixed(2)],
        quat: [+state.quat.x.toFixed(4), +state.quat.y.toFixed(4), +state.quat.z.toFixed(4), +state.quat.w.toFixed(4)],
        speed: Math.round(state.speed),
        boosting,
      });
    }

    // Update Telemetry Gauges
    const thrPctNow = Math.round(state.throttle * 100);
    throttlePctEl.textContent = boosting ? 'AB' : `${thrPctNow}%`;
    machVal.textContent = `M ${(state.speed / 343).toFixed(2)}`;
    boostVal.textContent = `${Math.round(state.boost)}%`;
    gloadVal.textContent = `${state.gLoad.toFixed(1)} G`;
    throttleBar.style.width = `${boosting ? 100 : Math.max(0, thrPctNow)}%`;
    boostBar.style.width = `${state.boost}%`;
    gloadBar.style.width = `${THREE.MathUtils.clamp((state.gLoad / 9.0) * 100, 8, 100)}%`;

    // Camera Follow
    state.shake = Math.max(0, state.shake - dt * 1.4);
    const shakeAmt = state.shake * 0.55;
    const shakeVec = new THREE.Vector3((Math.random() - 0.5) * shakeAmt, (Math.random() - 0.5) * shakeAmt, (Math.random() - 0.5) * shakeAmt);
    tmpUp.set(0, 1, 0).applyQuaternion(state.quat);

    if (camMode === 2) {
      camera.position.copy(new THREE.Vector3(0, 1.52, -3.55)).applyMatrix4(jetGroup.matrixWorld).add(shakeVec.multiplyScalar(0.18));
      camera.quaternion.copy(state.quat);
      camera.fov = THREE.MathUtils.lerp(camera.fov, boosting ? 76 : 66, 1 - Math.exp(-5 * dt));
    } else {
      const offsetLocal = camMode === 0
        ? new THREE.Vector3(0, 6.2, 26.5 + (boosting ? 3.5 : 0))
        : new THREE.Vector3(10.5, 4.0, 16.5);
      camSmoothPos.lerp(offsetLocal.applyMatrix4(jetGroup.matrixWorld), 1 - Math.exp(-7.5 * dt));
      camSmoothLook.lerp(new THREE.Vector3(0, 1.5, -45).applyMatrix4(jetGroup.matrixWorld), 1 - Math.exp(-11.0 * dt));
      camera.position.copy(camSmoothPos).add(shakeVec);
      camera.up.lerp(tmpUp, 1 - Math.exp(-5.0 * dt)).normalize();
      camera.lookAt(camSmoothLook);
      camera.fov = THREE.MathUtils.lerp(camera.fov, boosting ? 80 : 62, 1 - Math.exp(-4.5 * dt));
    }
    camera.updateProjectionMatrix();
  } else if (killcam.active) {
    updateKillcam(dt, elapsed);
  }

  if (state.toastTimer > 0) {
    state.toastTimer -= dt;
    if (state.toastTimer <= 0) toastBanner.classList.add('hidden');
  }
  if (state.missileWarnTimer > 0) {
    state.missileWarnTimer -= dt;
    if (state.missileWarnTimer <= 0) missileBanner.classList.add('hidden');
  }

  // Update Projectiles (Homing + PvP / Drone Hit Registration)
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    p.life -= dt;
    if (p.isMissile) {
      let targetPos = null;
      if (p.targetPlayerId != null) {
        if (p.targetPlayerId === net.myId && state.alive) targetPos = state.pos;
        else {
          const r = remoteJets.get(p.targetPlayerId);
          if (r && r.alive) targetPos = r.group.position;
        }
      } else if (p.targetDroneId != null && drones[p.targetDroneId]?.alive) {
        targetPos = drones[p.targetDroneId].mesh.position;
      }
      if (targetPos) {
        const toT = targetPos.clone().sub(p.mesh.position).normalize();
        const curDir = p.vel.clone().normalize();
        // Missile breaks lock if target pulls a hard break (>68 deg off missile nose!)
        if (forwardAngle(curDir, toT) > 1.18) {
          p.targetPlayerId = null;
          p.targetDroneId = null;
        } else {
          const spd = p.vel.length();
          p.vel.normalize().lerp(toT, 1 - Math.exp(-3.4 * dt)).normalize().multiplyScalar(spd);
          p.mesh.lookAt(p.mesh.position.clone().add(p.vel));
        }
      }
    }
    p.mesh.position.addScaledVector(p.vel, dt);

    let hit = false;
    if (p.isLocal) {
      // Check hit against enemy LAN players (tighter skill-based hitboxes)
      if (!net.soloMode) {
        for (const r of remoteJets.values()) {
          if (!r.alive || !isEnemyPlayer(r)) continue;
          if (p.mesh.position.distanceTo(r.group.position) < (p.isMissile ? 12 : 9)) {
            sendWS({ type: 'hit_player', victimId: r.meta.id, weapon: p.isMissile ? 'missile' : 'cannon' });
            spawnExplosion(p.mesh.position, p.isMissile ? 1.1 : 0.45);
            hit = true;
            break;
          }
        }
      }
      // Check hit against rogue drones
      if (!hit) {
        for (const d of drones) {
          if (!d.alive) continue;
          if (p.mesh.position.distanceTo(d.mesh.position) < (p.isMissile ? 14 : 11)) {
            d.alive = false;
            d.mesh.visible = false;
            d.respawnTimer = 11.0;
            spawnExplosion(d.mesh.position, 1.35);
            if (net.soloMode) {
              state.dronesDestroyed++;
              state.score += 350;
              showToast('DRONE DESTROYED +350', 1.4);
              updateHUDNumbers();
            } else {
              sendWS({ type: 'drone_kill', droneId: d.id, pos: [d.mesh.position.x, d.mesh.position.y, d.mesh.position.z] });
            }
            hit = true;
            break;
          }
        }
      }
    }

    if (hit || p.life <= 0) {
      scene.remove(p.mesh);
      projectiles.splice(i, 1);
    }
  }

  // Update Explosions
  for (let i = explosions.length - 1; i >= 0; i--) {
    const ex = explosions[i];
    ex.life -= dt;
    if (ex.life <= 0) {
      scene.remove(ex.mesh);
      explosions.splice(i, 1);
      continue;
    }
    ex.mesh.position.addScaledVector(ex.vel, dt);
    ex.vel.multiplyScalar(0.96);
    const t = ex.life / ex.maxLife;
    ex.mesh.scale.setScalar((1.6 - t) * 2.2 * ex.scale);
    ex.mat.opacity = t;
  }

  renderer.render(scene, camera);
  drawHUD();
}

animate();
