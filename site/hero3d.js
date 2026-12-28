// Full-Bleed 3D Cartographic Code Atlas powered by Three.js
// Physically demonstrates CodeMap's 4-altitude zoom: World -> District -> Internals -> Logic
import * as THREE from "./vendor/three.module.min.js";

const canvas = document.getElementById("hero-3d-canvas");
const telemetryEl = document.getElementById("hero-telemetry");
const altButtons = [...document.querySelectorAll("[data-altitude]")];

if (canvas) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x05070c, 0.032);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 140);
  camera.position.set(0, 8.6, 15.2);

  // Subtle architectural lighting
  scene.add(new THREE.AmbientLight(0x94a3b8, 0.8));
  const keyLight = new THREE.DirectionalLight(0x38bdf8, 1.9);
  keyLight.position.set(8, 16, 10);
  scene.add(keyLight);

  const backLight = new THREE.DirectionalLight(0x10b981, 1.1);
  backLight.position.set(-10, 9, -8);
  scene.add(backLight);

  const world = new THREE.Group();
  world.position.y = -2.05;
  scene.add(world);

  // 1. Cartographic Dot-Matrix Terrain Plane (echoes the dotted blueprint ground)
  const dotPositions = [];
  const gridExtent = 18;
  const step = 0.85;
  for (let x = -gridExtent; x <= gridExtent; x += step) {
    for (let z = -gridExtent; z <= gridExtent; z += step) {
      const dist = Math.hypot(x, z);
      if (dist > 17.5) continue;
      dotPositions.push(x, 0, z);
    }
  }
  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute("position", new THREE.Float32BufferAttribute(dotPositions, 3));
  const terrainMat = new THREE.PointsMaterial({
    color: 0x3b82f6,
    size: 0.065,
    transparent: true,
    opacity: 0.34,
  });
  world.add(new THREE.Points(terrainGeo, terrainMat));

  // Subtle concentric radar coordinate rings on terrain
  for (const radius of [4.2, 8.4, 12.8]) {
    const ringGeo = new THREE.RingGeometry(radius - 0.014, radius + 0.014, 96);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: radius === 4.2 ? 0.14 : 0.07,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    world.add(ring);
  }

  // 2. Four Architectural Folder Districts (Foundation -> Engine -> Services -> Surface)
  const districts = [
    {
      id: "core",
      center: [-6.4, 0, 0.8],
      w: 3.4,
      d: 4.8,
      color: 0x38bdf8,
      towers: [
        [-7.1, 1.35, -0.5, 0.85, 0x38bdf8],
        [-5.7, 1.9, 0.3, 1.0, 0x38bdf8],
        [-6.6, 0.95, 1.9, 0.72, 0x60a5fa],
      ],
    },
    {
      id: "services",
      center: [-1.7, 0, -0.6],
      w: 4.2,
      d: 5.4,
      color: 0x3b82f6,
      towers: [
        [-2.7, 1.5, -2.0, 0.88, 0x3b82f6],
        [-1.1, 2.35, -0.5, 1.08, 0x38bdf8],
        [-2.4, 1.2, 0.9, 0.8, 0x3b82f6],
        [-0.5, 1.65, 1.1, 0.82, 0x10b981],
      ],
    },
    {
      id: "api",
      center: [3.1, 0, 0.5],
      w: 3.6,
      d: 4.8,
      color: 0x60a5fa,
      towers: [
        [2.5, 1.55, -0.8, 0.88, 0x60a5fa],
        [3.8, 2.05, 0.7, 0.96, 0x38bdf8],
        [2.4, 1.05, 1.8, 0.78, 0xf59e0b],
      ],
    },
    {
      id: "surface",
      center: [7.2, 0, -0.4],
      w: 3.2,
      d: 4.2,
      color: 0x10b981,
      towers: [
        [6.8, 1.8, -1.2, 0.88, 0x10b981],
        [7.5, 2.65, 0.4, 1.06, 0x10b981],
      ],
    },
  ];

  const towerMeshes = [];
  const districtFrames = [];

  for (const d of districts) {
    // Glowing district boundary perimeter frame on the ground
    const hw = d.w / 2;
    const hd = d.d / 2;
    const cx = d.center[0];
    const cz = d.center[2];
    const pts = [
      new THREE.Vector3(cx - hw, 0.03, cz - hd),
      new THREE.Vector3(cx + hw, 0.03, cz - hd),
      new THREE.Vector3(cx + hw, 0.03, cz + hd),
      new THREE.Vector3(cx - hw, 0.03, cz + hd),
      new THREE.Vector3(cx - hw, 0.03, cz - hd),
    ];
    const borderGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const borderMat = new THREE.LineBasicMaterial({
      color: d.color,
      transparent: true,
      opacity: 0.42,
    });
    const border = new THREE.Line(borderGeo, borderMat);
    world.add(border);

    // Subtle translucent district ground pad
    const padGeo = new THREE.PlaneGeometry(d.w, d.d);
    const padMat = new THREE.MeshBasicMaterial({
      color: d.color,
      transparent: true,
      opacity: 0.045,
      side: THREE.DoubleSide,
    });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(cx, 0.015, cz);
    world.add(pad);
    districtFrames.push({ id: d.id, borderMat, padMat });

    // Architectural module pillars inside each district
    for (const [tx, th, tz, footprint, col] of d.towers) {
      const group = new THREE.Group();
      group.position.set(tx, 0, tz);

      const boxGeo = new THREE.BoxGeometry(footprint, th, footprint);
      const boxMat = new THREE.MeshPhysicalMaterial({
        color: 0x0c1527,
        emissive: col,
        emissiveIntensity: 0.14,
        roughness: 0.28,
        metalness: 0.3,
        transparent: true,
        opacity: 0.92,
      });
      const mesh = new THREE.Mesh(boxGeo, boxMat);
      mesh.position.y = th / 2;
      group.add(mesh);

      // Luminous wireframe edges on every architectural block
      const edgeGeo = new THREE.EdgesGeometry(boxGeo);
      const edgeMat = new THREE.LineBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.62,
      });
      const wire = new THREE.LineSegments(edgeGeo, edgeMat);
      wire.position.y = th / 2;
      group.add(wire);

      // Crisp illuminated roof cap
      const capGeo = new THREE.PlaneGeometry(footprint * 0.86, footprint * 0.86);
      const capMat = new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.34,
        side: THREE.DoubleSide,
      });
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.rotation.x = -Math.PI / 2;
      cap.position.y = th + 0.015;
      group.add(cap);

      world.add(group);
      towerMeshes.push({ district: d.id, group, boxMat, edgeMat, baseH: th, phase: tx * 0.5 + tz });
    }
  }

  // 3. Sweeping 3D Supply-Flow Arcs + Traveling Energy Pulses (Foundation -> Surface)
  const arcSpecs = [
    { from: [-5.7, 1.9, 0.3], to: [-2.7, 1.5, -2.0], color: 0x38bdf8 },
    { from: [-5.7, 1.9, 0.3], to: [-1.1, 2.35, -0.5], color: 0x38bdf8 },
    { from: [-6.6, 0.95, 1.9], to: [-2.4, 1.2, 0.9], color: 0x60a5fa },
    { from: [-7.1, 1.35, -0.5], to: [-1.1, 2.35, -0.5], color: 0x38bdf8 },
    { from: [-1.1, 2.35, -0.5], to: [2.5, 1.55, -0.8], color: 0x3b82f6 },
    { from: [-1.1, 2.35, -0.5], to: [3.8, 2.05, 0.7], color: 0x38bdf8 },
    { from: [-0.5, 1.65, 1.1], to: [3.8, 2.05, 0.7], color: 0x10b981 },
    { from: [-2.4, 1.2, 0.9], to: [2.4, 1.05, 1.8], color: 0xf59e0b },
    { from: [2.5, 1.55, -0.8], to: [6.8, 1.8, -1.2], color: 0x10b981 },
    { from: [3.8, 2.05, 0.7], to: [7.5, 2.65, 0.4], color: 0x10b981 },
    { from: [-5.7, 1.9, 0.3], to: [7.5, 2.65, 0.4], color: 0x38bdf8 },
  ];

  const arcs = [];
  const pulseGeo = new THREE.SphereGeometry(0.085, 12, 12);

  for (let i = 0; i < arcSpecs.length; i++) {
    const spec = arcSpecs[i];
    const start = new THREE.Vector3(spec.from[0], spec.from[1] + 0.06, spec.from[2]);
    const end = new THREE.Vector3(spec.to[0], spec.to[1] + 0.06, spec.to[2]);
    const dist = start.distanceTo(end);
    const mid = start.clone().lerp(end, 0.5);
    mid.y = Math.max(start.y, end.y) + Math.min(2.6, 0.7 + dist * 0.16);

    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    const lineGeo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(44));
    const lineMat = new THREE.LineBasicMaterial({
      color: spec.color,
      transparent: true,
      opacity: 0.44,
    });
    world.add(new THREE.Line(lineGeo, lineMat));

    const pulseMat = new THREE.MeshBasicMaterial({ color: spec.color });
    const pulse = new THREE.Mesh(pulseGeo, pulseMat);
    world.add(pulse);

    arcs.push({
      curve,
      lineMat,
      pulse,
      offset: (i * 0.17) % 1,
      speed: 0.2 + (i % 3) * 0.05,
    });
  }

  // 4. Street-level Logic Circuit Motif (lights up when zooming to Internals / Logic altitude)
  const logicGroup = new THREE.Group();
  logicGroup.position.set(-1.1, 2.55, -0.5);
  const diamondPts = [
    new THREE.Vector3(0, 0, -0.45),
    new THREE.Vector3(0.45, 0, 0),
    new THREE.Vector3(0, 0, 0.45),
    new THREE.Vector3(-0.45, 0, 0),
    new THREE.Vector3(0, 0, -0.45),
  ];
  const diamondMat = new THREE.LineBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0,
  });
  logicGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(diamondPts), diamondMat));
  const branchPts = [
    new THREE.Vector3(0.45, 0, 0),
    new THREE.Vector3(1.15, 0, 0),
    new THREE.Vector3(1.15, 0, 0.5),
  ];
  const branchMat = new THREE.LineBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0,
  });
  logicGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(branchPts), branchMat));
  world.add(logicGroup);

  // 5. Four-Altitude Interactive Camera Presets
  const presets = {
    world: {
      cam: new THREE.Vector3(0, 8.6, 15.2),
      look: new THREE.Vector3(0, -0.4, 0),
      label: "WORLD ALTITUDE",
      detail: "4 districts · 12 modules · live supply flow",
    },
    district: {
      cam: new THREE.Vector3(-2.6, 5.4, 7.6),
      look: new THREE.Vector3(-1.7, 0.2, -0.4),
      label: "FOLDER DISTRICT",
      detail: "services/ · cohesion 94% · 4 modules",
    },
    internals: {
      cam: new THREE.Vector3(1.8, 4.1, 5.2),
      look: new THREE.Vector3(-1.0, 1.2, -0.4),
      label: "FILE INTERNALS",
      detail: "billing/checkout.py · 6 symbols · 4 supply arcs",
    },
    logic: {
      cam: new THREE.Vector3(-1.1, 5.8, 1.4),
      look: new THREE.Vector3(-0.8, 1.4, -0.4),
      label: "PLAIN-ENGLISH LOGIC",
      detail: "chargeOrder() · guard branch → create invoice",
    },
  };

  let altitude = "world";
  const currentLook = presets.world.look.clone();
  let pointerX = 0;
  let pointerY = 0;
  let dragYaw = 0;
  let isDragging = false;
  let dragStartX = 0;

  function setAltitude(next) {
    if (!presets[next]) return;
    altitude = next;
    for (const btn of altButtons) {
      btn.classList.toggle("active", btn.getAttribute("data-altitude") === next);
    }
    if (telemetryEl) {
      telemetryEl.innerHTML = "";
      const dot = document.createElement("span");
      dot.className = "telemetry-dot";
      const strong = document.createElement("strong");
      strong.textContent = presets[next].label;
      telemetryEl.append(dot, strong, document.createTextNode(` · ${presets[next].detail}`));
    }
  }

  for (const btn of altButtons) {
    btn.addEventListener("click", () => setAltitude(btn.getAttribute("data-altitude") || "world"));
  }

  canvas.addEventListener("pointerdown", (e) => {
    isDragging = true;
    dragStartX = e.clientX;
  });
  window.addEventListener("pointerup", () => {
    isDragging = false;
  });
  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    if (isDragging) {
      const dx = e.clientX - dragStartX;
      dragStartX = e.clientX;
      dragYaw = Math.max(-0.8, Math.min(0.8, dragYaw + dx * 0.005));
    }
  });
  canvas.addEventListener("pointerleave", () => {
    pointerX = 0;
    pointerY = 0;
  });

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(460, Math.floor(rect.height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  const clock = new THREE.Clock();
  const desiredCam = new THREE.Vector3();

  function animate() {
    requestAnimationFrame(animate);
    const t = clock.getElapsedTime();
    const p = presets[altitude];

    // Smooth cinematic camera flight to chosen altitude
    desiredCam.copy(p.cam);
    desiredCam.x += pointerX * 0.9;
    desiredCam.y += pointerY * 0.35;
    camera.position.lerp(desiredCam, 0.055);
    currentLook.lerp(p.look, 0.06);
    camera.lookAt(currentLook);

    const idleYaw = reducedMotion ? 0 : Math.sin(t * 0.22) * 0.08;
    world.rotation.y += (dragYaw + idleYaw - world.rotation.y) * 0.05;

    // Emphasize active district / logic circuit cleanly per altitude
    for (const df of districtFrames) {
      const focused = altitude === "world" || df.id === "services";
      df.borderMat.opacity += ((focused ? 0.58 : 0.14) - df.borderMat.opacity) * 0.08;
      df.padMat.opacity += ((focused ? 0.075 : 0.015) - df.padMat.opacity) * 0.08;
    }

    for (const tw of towerMeshes) {
      const focused = altitude === "world" || tw.district === "services";
      const targetIntensity = focused ? 0.22 + Math.sin(t * 1.6 + tw.phase) * 0.05 : 0.04;
      tw.boxMat.emissiveIntensity += (targetIntensity - tw.boxMat.emissiveIntensity) * 0.08;
      tw.edgeMat.opacity += ((focused ? 0.72 : 0.18) - tw.edgeMat.opacity) * 0.08;
    }

    const showLogic = altitude === "logic" || altitude === "internals";
    diamondMat.opacity += ((showLogic ? 0.95 : 0) - diamondMat.opacity) * 0.08;
    branchMat.opacity += ((showLogic ? 0.9 : 0) - branchMat.opacity) * 0.08;
    if (!reducedMotion) logicGroup.rotation.y = Math.sin(t * 0.8) * 0.12;

    // Animate traveling luminous supply pulses
    for (const a of arcs) {
      a.pulse.visible = !reducedMotion;
      if (a.pulse.visible) {
        const u = (t * a.speed + a.offset) % 1;
        a.curve.getPointAt(u, a.pulse.position);
      }
    }

    renderer.render(scene, camera);
  }

  setAltitude("world");
  animate();
}
