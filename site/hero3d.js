// Swiss Architectural Scale Model (White Maquette + Cobalt Conduit) in Three.js
// Crisp light-mode geometry: archival porcelain volumes, obsidian ink wireframes,
// orthogonal/arc cobalt supply beams, and live 4-altitude camera flight.
import * as THREE from "./vendor/three.module.min.js";

const canvas = document.getElementById("hero-3d-canvas");
const readEl = document.getElementById("stage-readout");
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
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  camera.position.set(11.8, 10.8, 15.8);

  // Clean architectural studio daylight (soft warm-white key + cool cobalt fill)
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const sun = new THREE.DirectionalLight(0xfffdf8, 1.25);
  sun.position.set(12, 18, 9);
  scene.add(sun);

  const fill = new THREE.DirectionalLight(0xdbeafe, 0.75);
  fill.position.set(-10, 8, -8);
  scene.add(fill);

  const world = new THREE.Group();
  world.position.y = -0.35;
  scene.add(world);

  // 1. Crisp Architectural Drafting Plinth & Coordinate Grid
  const plinthGeo = new THREE.BoxGeometry(14.8, 0.16, 10.6);
  const plinthMat = new THREE.MeshStandardMaterial({
    color: 0xf4f3ee,
    roughness: 0.92,
    metalness: 0.0,
  });
  const plinth = new THREE.Mesh(plinthGeo, plinthMat);
  plinth.position.y = -0.09;
  world.add(plinth);
  world.add(
    new THREE.LineSegments(
      new THREE.EdgesGeometry(plinthGeo),
      new THREE.LineBasicMaterial({ color: 0x0b0d12, transparent: true, opacity: 0.5 }),
    ),
  );

  // Precision drafting grid lines etched on the plinth
  const grid = new THREE.GridHelper(14, 14, 0xb8b4a8, 0xd9d6cc);
  grid.position.y = 0.005;
  grid.scale.z = 10 / 14;
  world.add(grid);

  // 2. Four Geometric Architectural Districts (Foundation -> Engine -> Services -> Surface)
  const districts = [
    {
      id: "core",
      cx: -4.8,
      cz: 0.5,
      w: 2.8,
      d: 5.4,
      accent: 0x1b4dff,
      blocks: [
        [-5.3, 1.25, -1.1, 0.95, 0.95, 0x1b4dff],
        [-4.2, 1.95, 0.4, 1.05, 1.05, 0x1b4dff],
        [-5.1, 0.85, 2.0, 0.85, 0.85, 0x0b0d12],
      ],
    },
    {
      id: "services",
      cx: -1.1,
      cz: -0.3,
      w: 3.4,
      d: 6.2,
      accent: 0x0b0d12,
      blocks: [
        [-2.0, 1.5, -1.9, 1.0, 1.0, 0x1b4dff],
        [-0.4, 2.55, -0.3, 1.2, 1.2, 0x1b4dff],
        [-1.8, 1.15, 1.4, 0.92, 0.92, 0x0b0d12],
        [-0.2, 1.75, 1.7, 0.95, 0.95, 0x0a7f53],
      ],
    },
    {
      id: "api",
      cx: 2.7,
      cz: 0.4,
      w: 2.9,
      d: 5.2,
      accent: 0xc96a00,
      blocks: [
        [2.2, 1.55, -1.0, 0.95, 0.95, 0x1b4dff],
        [3.3, 2.1, 0.8, 1.05, 1.05, 0x0a7f53],
        [2.1, 1.0, 2.1, 0.88, 0.88, 0xc96a00],
      ],
    },
    {
      id: "surface",
      cx: 5.6,
      cz: -0.4,
      w: 2.3,
      d: 4.4,
      accent: 0x0a7f53,
      blocks: [
        [5.4, 1.85, -1.3, 0.95, 0.95, 0x0a7f53],
        [5.8, 2.85, 0.5, 1.15, 1.15, 0x0a7f53],
      ],
    },
  ];

  const blocks = [];
  const frames = [];

  for (const d of districts) {
    const hw = d.w / 2;
    const hd = d.d / 2;
    const perimeter = [
      new THREE.Vector3(d.cx - hw, 0.02, d.cz - hd),
      new THREE.Vector3(d.cx + hw, 0.02, d.cz - hd),
      new THREE.Vector3(d.cx + hw, 0.02, d.cz + hd),
      new THREE.Vector3(d.cx - hw, 0.02, d.cz + hd),
      new THREE.Vector3(d.cx - hw, 0.02, d.cz - hd),
    ];
    const frameMat = new THREE.LineBasicMaterial({
      color: 0x0b0d12,
      transparent: true,
      opacity: 0.72,
    });
    world.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(perimeter), frameMat));

    const padMat = new THREE.MeshBasicMaterial({
      color: d.accent,
      transparent: true,
      opacity: 0.055,
      side: THREE.DoubleSide,
    });
    const pad = new THREE.Mesh(new THREE.PlaneGeometry(d.w, d.d), padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(d.cx, 0.012, d.cz);
    world.add(pad);
    frames.push({ id: d.id, frameMat, padMat });

    for (const [bx, bh, bz, bw, bd, accentCol] of d.blocks) {
      const grp = new THREE.Group();
      grp.position.set(bx, 0, bz);

      // Matte archival porcelain architectural prism
      const bodyGeo = new THREE.BoxGeometry(bw, bh, bd);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.65,
        metalness: 0.02,
      });
      const mesh = new THREE.Mesh(bodyGeo, bodyMat);
      mesh.position.y = bh / 2;
      grp.add(mesh);

      // Crisp obsidian ink blueprint edges
      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x0b0d12,
        transparent: true,
        opacity: 0.85,
      });
      const wire = new THREE.LineSegments(new THREE.EdgesGeometry(bodyGeo), edgeMat);
      wire.position.y = bh / 2;
      grp.add(wire);

      // Geometric solid accent roof plate
      const capGeo = new THREE.BoxGeometry(bw * 0.88, 0.08, bd * 0.88);
      const capMat = new THREE.MeshBasicMaterial({ color: accentCol });
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.y = bh + 0.04;
      grp.add(cap);

      world.add(grp);
      blocks.push({ district: d.id, grp, bodyMat, edgeMat, baseH: bh, phase: bx + bz });
    }
  }

  // 3. Precision Supply Conduits + Sharp Cubic Data Packets (Foundation -> Surface)
  const conduitSpecs = [
    { from: [-4.2, 2.0, 0.4], to: [-2.0, 1.55, -1.9], col: 0x1b4dff },
    { from: [-4.2, 2.0, 0.4], to: [-0.4, 2.6, -0.3], col: 0x1b4dff },
    { from: [-5.3, 1.3, -1.1], to: [-0.4, 2.6, -0.3], col: 0x1b4dff },
    { from: [-5.1, 0.9, 2.0], to: [-1.8, 1.2, 1.4], col: 0x0b0d12 },
    { from: [-0.4, 2.6, -0.3], to: [2.2, 1.6, -1.0], col: 0x1b4dff },
    { from: [-0.4, 2.6, -0.3], to: [3.3, 2.15, 0.8], col: 0x1b4dff },
    { from: [-0.2, 1.8, 1.7], to: [3.3, 2.15, 0.8], col: 0x0a7f53 },
    { from: [-1.8, 1.2, 1.4], to: [2.1, 1.05, 2.1], col: 0xc96a00 },
    { from: [2.2, 1.6, -1.0], to: [5.4, 1.9, -1.3], col: 0x0a7f53 },
    { from: [3.3, 2.15, 0.8], to: [5.8, 2.9, 0.5], col: 0x0a7f53 },
  ];

  const conduits = [];
  const packetGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);

  for (let i = 0; i < conduitSpecs.length; i++) {
    const s = conduitSpecs[i];
    const p0 = new THREE.Vector3(s.from[0], s.from[1], s.from[2]);
    const p2 = new THREE.Vector3(s.to[0], s.to[1], s.to[2]);
    const dist = p0.distanceTo(p2);
    const p1 = p0.clone().lerp(p2, 0.5);
    p1.y = Math.max(p0.y, p2.y) + 0.65 + dist * 0.14;

    const curve = new THREE.QuadraticBezierCurve3(p0, p1, p2);
    const tubeGeo = new THREE.TubeGeometry(curve, 36, 0.022, 4, false);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: s.col,
      transparent: true,
      opacity: 0.78,
    });
    world.add(new THREE.Mesh(tubeGeo, tubeMat));

    const packet = new THREE.Mesh(packetGeo, new THREE.MeshBasicMaterial({ color: 0x0b0d12 }));
    world.add(packet);

    conduits.push({
      curve,
      packet,
      offset: (i * 0.19) % 1,
      speed: 0.22 + (i % 3) * 0.04,
    });
  }

  // 4. Overhead Geometric Logic Diamond (visible when flying to Logic / Internals)
  const logicGroup = new THREE.Group();
  logicGroup.position.set(-0.4, 2.85, -0.3);
  const dPts = [
    new THREE.Vector3(0, 0, -0.5),
    new THREE.Vector3(0.5, 0, 0),
    new THREE.Vector3(0, 0, 0.5),
    new THREE.Vector3(-0.5, 0, 0),
    new THREE.Vector3(0, 0, -0.5),
  ];
  const dMat = new THREE.LineBasicMaterial({ color: 0xc96a00, transparent: true, opacity: 0 });
  logicGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(dPts), dMat));
  const bMat = new THREE.LineBasicMaterial({ color: 0x0a7f53, transparent: true, opacity: 0 });
  logicGroup.add(
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0.5, 0, 0),
        new THREE.Vector3(1.25, 0, 0),
        new THREE.Vector3(1.25, 0, 0.55),
      ]),
      bMat,
    ),
  );
  world.add(logicGroup);

  // 5. Four-Altitude Interactive Camera Presets
  const presets = {
    world: {
      cam: new THREE.Vector3(11.8, 10.8, 15.8),
      look: new THREE.Vector3(0.3, 0.55, 0.1),
      readout: "WORLD · 4 DISTRICTS · 12 MODULES · SUPPLY FLOW",
    },
    district: {
      cam: new THREE.Vector3(3.2, 6.4, 6.8),
      look: new THREE.Vector3(-1.1, 0.9, -0.2),
      readout: "DISTRICT · SERVICES/ · 94% COHESION · 4 MODULES",
    },
    internals: {
      cam: new THREE.Vector3(2.4, 4.4, 4.1),
      look: new THREE.Vector3(-0.4, 1.8, -0.2),
      readout: "INTERNALS · BILLING/CHECKOUT.PY · 6 SYMBOLS",
    },
    logic: {
      cam: new THREE.Vector3(-0.35, 6.4, 1.25),
      look: new THREE.Vector3(-0.2, 2.0, -0.25),
      readout: "LOGIC · CHARGEORDER() · GUARD BRANCH -> RETURN",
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
    if (readEl) readEl.textContent = presets[next].readout;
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
      dragYaw = Math.max(-0.85, Math.min(0.85, dragYaw + dx * 0.006));
    }
  });
  canvas.addEventListener("pointerleave", () => {
    pointerX = 0;
    pointerY = 0;
  });

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(380, Math.floor(rect.height));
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

    desiredCam.copy(p.cam);
    desiredCam.x += pointerX * 0.7;
    desiredCam.y += pointerY * 0.35;
    camera.position.lerp(desiredCam, 0.06);
    currentLook.lerp(p.look, 0.065);
    camera.lookAt(currentLook);

    const idleYaw = reducedMotion ? 0 : Math.sin(t * 0.28) * 0.06;
    world.rotation.y += (dragYaw + idleYaw - world.rotation.y) * 0.055;

    for (const f of frames) {
      const active = altitude === "world" || f.id === "services";
      f.frameMat.opacity += ((active ? 0.85 : 0.2) - f.frameMat.opacity) * 0.08;
      f.padMat.opacity += ((active ? 0.08 : 0.015) - f.padMat.opacity) * 0.08;
    }

    for (const b of blocks) {
      const active = altitude === "world" || b.district === "services";
      b.edgeMat.opacity += ((active ? 0.9 : 0.22) - b.edgeMat.opacity) * 0.08;
      b.bodyMat.color.setHex(active ? 0xffffff : 0xeae8e1);
    }

    const showLogic = altitude === "logic" || altitude === "internals";
    dMat.opacity += ((showLogic ? 1 : 0) - dMat.opacity) * 0.1;
    bMat.opacity += ((showLogic ? 1 : 0) - bMat.opacity) * 0.1;

    for (const c of conduits) {
      c.packet.visible = !reducedMotion;
      if (c.packet.visible) {
        const u = (t * c.speed + c.offset) % 1;
        c.curve.getPointAt(u, c.packet.position);
        c.packet.rotation.y = t * 1.6;
      }
    }

    renderer.render(scene, camera);
  }

  setAltitude("world");
  animate();
}
