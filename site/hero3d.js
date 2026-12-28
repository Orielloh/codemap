// Interactive 3D Architectural Blueprint Diorama powered by Three.js
import * as THREE from "./vendor/three.module.min.js";

const canvas = document.getElementById("hero-3d-canvas");
const labelLayer = document.getElementById("hero-3d-labels");
const captionEl = document.getElementById("hero-3d-caption");
const modeButtons = [...document.querySelectorAll("[data-scene-mode]")];

if (canvas && labelLayer) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  camera.position.set(0.15, 6.2, 13.0);
  camera.lookAt(0.05, 0.1, -0.1);

  // Clean studio architectural lighting
  scene.add(new THREE.AmbientLight(0xffffff, 1.35));
  const keyLight = new THREE.DirectionalLight(0xf0f6ff, 1.45);
  keyLight.position.set(6, 11, 7);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x265cf5, 0.55);
  rimLight.position.set(-7, 5, -5);
  scene.add(rimLight);

  const world = new THREE.Group();
  scene.add(world);

  // Subtle blueprint floor grid
  const grid = new THREE.GridHelper(16, 20, 0xc4d3ea, 0xdfe8f5);
  grid.position.y = -1.15;
  world.add(grid);

  // Architectural nodes (Foundations on left -> User Surface on right)
  const nodes = [
    {
      id: "types",
      label: "core/types.ts",
      layer: "Foundation",
      langColor: "#265cf5",
      pos: [-3.35, 0.05, 1.45],
      size: [1.55, 0.34, 1.0],
      status: "implemented",
    },
    {
      id: "ledger",
      label: "ledger/balance.rs",
      layer: "Foundation",
      langColor: "#d97706",
      pos: [-3.15, 0.25, -1.75],
      size: [1.55, 0.34, 1.0],
      status: "implemented",
    },
    {
      id: "auth",
      label: "auth/jwt.go",
      layer: "Services",
      langColor: "#0284c7",
      pos: [-0.75, 0.65, -1.7],
      size: [1.6, 0.38, 1.02],
      status: "implemented",
    },
    {
      id: "billing",
      label: "billing/checkout.py",
      layer: "Services",
      langColor: "#059669",
      pos: [-0.75, 0.38, 1.4],
      size: [1.75, 0.4, 1.05],
      status: "implemented",
    },
    {
      id: "worker",
      label: "notify/worker.ts",
      layer: "Planned",
      langColor: "#265cf5",
      pos: [1.55, 0.2, -1.85],
      size: [1.55, 0.3, 0.98],
      status: "planned",
    },
    {
      id: "api",
      label: "api/routes.ts",
      layer: "Interface",
      langColor: "#265cf5",
      pos: [1.55, 0.78, 1.25],
      size: [1.55, 0.38, 1.0],
      status: "implemented",
    },
    {
      id: "surface",
      label: "web/billing/page.ts",
      layer: "Surface",
      langColor: "#059669",
      pos: [3.45, 1.15, -0.15],
      size: [1.6, 0.42, 1.08],
      status: "implemented",
    },
  ];

  const links = [
    { from: "types", to: "billing", status: "implemented" },
    { from: "ledger", to: "billing", status: "implemented" },
    { from: "ledger", to: "auth", status: "implemented" },
    { from: "auth", to: "api", status: "implemented" },
    { from: "billing", to: "api", status: "implemented" },
    { from: "billing", to: "worker", status: "planned" },
    { from: "api", to: "surface", status: "implemented" },
    { from: "types", to: "surface", status: "implemented" },
  ];

  const nodeMap = new Map();
  const labelEls = new Map();
  const hitMeshes = [];

  for (const n of nodes) {
    const group = new THREE.Group();
    group.position.set(n.pos[0], n.pos[1], n.pos[2]);

    const geom = new THREE.BoxGeometry(n.size[0], n.size[1], n.size[2]);
    const isPlanned = n.status === "planned";
    const mat = new THREE.MeshPhysicalMaterial({
      color: isPlanned ? 0xe8f0ff : 0xffffff,
      roughness: isPlanned ? 0.45 : 0.2,
      metalness: 0.05,
      transmission: isPlanned ? 0.35 : 0.06,
      transparent: true,
      opacity: isPlanned ? 0.72 : 0.96,
    });
    const slab = new THREE.Mesh(geom, mat);
    slab.userData = { nodeId: n.id };
    group.add(slab);
    hitMeshes.push(slab);

    // Crisp architectural wireframe edge highlight
    const edges = new THREE.EdgesGeometry(geom);
    const edgeMat = new THREE.LineBasicMaterial({
      color: isPlanned ? 0x265cf5 : n.id === "surface" ? 0x059669 : 0x8ea6cf,
      transparent: true,
      opacity: isPlanned ? 0.9 : 0.65,
    });
    const wireframe = new THREE.LineSegments(edges, edgeMat);
    group.add(wireframe);

    // Subtle glowing top accent bar
    const stripGeom = new THREE.BoxGeometry(n.size[0] * 0.88, 0.035, 0.09);
    const stripMat = new THREE.MeshBasicMaterial({
      color: isPlanned ? 0x265cf5 : n.id === "surface" ? 0x059669 : 0x3b82f6,
    });
    const strip = new THREE.Mesh(stripGeom, stripMat);
    strip.position.set(0, n.size[1] / 2 + 0.02, n.size[2] / 2 - 0.14);
    group.add(strip);

    // Pedestal drop-line onto the blueprint floor
    const pillarPoints = [
      new THREE.Vector3(0, -n.size[1] / 2, 0),
      new THREE.Vector3(0, -1.15 - n.pos[1], 0),
    ];
    const pillarGeom = new THREE.BufferGeometry().setFromPoints(pillarPoints);
    const pillarMat = new THREE.LineBasicMaterial({
      color: 0xc5d4eb,
      transparent: true,
      opacity: 0.55,
    });
    group.add(new THREE.Line(pillarGeom, pillarMat));

    world.add(group);
    nodeMap.set(n.id, { def: n, group, slab, mat, edgeMat, baseY: n.pos[1] });

    // Razor-sharp HTML label synced to 3D projection
    const tag = document.createElement("div");
    tag.className = `stage-tag${isPlanned ? " planned" : ""}`;
    const dot = document.createElement("span");
    dot.className = "lang-dot";
    dot.style.background = n.langColor;
    tag.append(dot, document.createTextNode(n.label));
    labelLayer.append(tag);
    labelEls.set(n.id, tag);
  }

  // Curved 3D supply conduits + live traveling energy pulses
  const conduits = [];
  const pulseGeom = new THREE.SphereGeometry(0.068, 12, 12);

  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    const a = nodeMap.get(l.from);
    const b = nodeMap.get(l.to);
    if (!a || !b) continue;

    const start = new THREE.Vector3(
      a.def.pos[0] + a.def.size[0] / 2 - 0.05,
      a.def.pos[1],
      a.def.pos[2],
    );
    const end = new THREE.Vector3(
      b.def.pos[0] - b.def.size[0] / 2 + 0.05,
      b.def.pos[1],
      b.def.pos[2],
    );
    const midX = (start.x + end.x) / 2;
    const midY = Math.max(start.y, end.y) + 0.34;
    const midZ = (start.z + end.z) / 2;
    const curve = new THREE.CatmullRomCurve3([start, new THREE.Vector3(midX, midY, midZ), end]);

    const tubeGeom = new THREE.TubeGeometry(
      curve,
      32,
      l.status === "planned" ? 0.018 : 0.025,
      8,
      false,
    );
    const tubeMat = new THREE.MeshBasicMaterial({
      color: l.status === "planned" ? 0x93b5f8 : 0x265cf5,
      transparent: true,
      opacity: l.status === "planned" ? 0.55 : 0.72,
    });
    const tube = new THREE.Mesh(tubeGeom, tubeMat);
    world.add(tube);

    const pulseMat = new THREE.MeshBasicMaterial({
      color: l.status === "planned" ? 0x60a5fa : 0x059669,
    });
    const pulse = new THREE.Mesh(pulseGeom, pulseMat);
    world.add(pulse);

    conduits.push({
      link: l,
      curve,
      tube,
      tubeMat,
      pulse,
      offset: (i * 0.19) % 1,
      speed: 0.22 + (i % 3) * 0.04,
    });
  }

  // Interactive camera & mode controls
  let mode = "supply";
  let hoveredId = null;
  let pointerX = 0;
  let pointerY = 0;
  let dragYaw = 0;
  let isDragging = false;
  let dragStartX = 0;
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  function setMode(next) {
    mode = next;
    for (const btn of modeButtons) {
      btn.classList.toggle("active", btn.getAttribute("data-scene-mode") === next);
    }
    if (captionEl) {
      captionEl.textContent =
        next === "supply"
          ? "Drag to orbit"
          : next === "blueprint"
            ? "Green = built · dashed = planned"
            : "Isolated billing chain";
    }
  }

  for (const btn of modeButtons) {
    btn.addEventListener("click", () => setMode(btn.getAttribute("data-scene-mode") || "supply"));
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
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    pointerX = nx;
    pointerY = ny;
    pointerNdc.set(nx, ny);

    if (isDragging) {
      const dx = e.clientX - dragStartX;
      dragStartX = e.clientX;
      dragYaw = Math.max(-0.75, Math.min(0.75, dragYaw + dx * 0.006));
    }

    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(hitMeshes, false);
    hoveredId = hits[0]?.object?.userData?.nodeId ?? null;
  });
  canvas.addEventListener("pointerleave", () => {
    hoveredId = null;
    pointerX = 0;
    pointerY = 0;
  });

  function resize() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(300, Math.floor(rect.height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  const featureSet = new Set(["types", "ledger", "billing", "api", "surface"]);
  const clock = new THREE.Clock();
  const projVec = new THREE.Vector3();

  function animate() {
    requestAnimationFrame(animate);
    const t = clock.getElapsedTime();

    // Smooth camera orbit & parallax
    const targetRotY = dragYaw + pointerX * 0.16 + (reducedMotion ? 0 : Math.sin(t * 0.25) * 0.07);
    const targetRotX = pointerY * -0.07;
    world.rotation.y += (targetRotY - world.rotation.y) * 0.06;
    world.rotation.x += (targetRotX - world.rotation.x) * 0.06;

    // Gentle floating & mode emphasis
    const rect = canvas.getBoundingClientRect();
    for (const [id, entry] of nodeMap) {
      const isHovered = hoveredId === id;
      const inFeature = featureSet.has(id);
      const dimmed =
        (mode === "feature" && !inFeature) ||
        (hoveredId !== null &&
          !isHovered &&
          !links.some(
            (l) => (l.from === hoveredId && l.to === id) || (l.to === hoveredId && l.from === id),
          ));

      const bob = reducedMotion ? 0 : Math.sin(t * 1.4 + entry.def.pos[0]) * 0.045;
      entry.group.position.y = entry.baseY + bob + (isHovered ? 0.12 : 0);

      if (mode === "blueprint") {
        const isPlan = entry.def.status === "planned";
        entry.mat.color.setHex(isPlan ? 0xe5efff : 0xeafaf3);
        entry.edgeMat.color.setHex(isPlan ? 0x265cf5 : 0x059669);
      } else {
        entry.mat.color.setHex(entry.def.status === "planned" ? 0xe8f0ff : 0xffffff);
        entry.edgeMat.color.setHex(
          isHovered
            ? 0x265cf5
            : entry.def.status === "planned"
              ? 0x265cf5
              : entry.def.id === "surface"
                ? 0x059669
                : 0x8ea6cf,
        );
      }
      entry.mat.opacity = dimmed ? 0.34 : entry.def.status === "planned" ? 0.78 : 0.96;

      // Sync projected HTML label
      projVec.set(0, entry.def.size[1] / 2 + 0.26, 0);
      entry.group.localToWorld(projVec);
      projVec.project(camera);
      const sx = (projVec.x * 0.5 + 0.5) * rect.width;
      const sy = (-projVec.y * 0.5 + 0.5) * rect.height;
      const el = labelEls.get(id);
      if (el) {
        el.style.left = `${sx}px`;
        el.style.top = `${sy}px`;
        el.style.opacity = dimmed ? "0.35" : "1";
        el.classList.toggle("active", isHovered || (mode === "feature" && id === "surface"));
      }
    }

    // Animate glowing supply pulses along 3D conduits
    for (const c of conduits) {
      const relevant =
        (mode !== "feature" || (featureSet.has(c.link.from) && featureSet.has(c.link.to))) &&
        (hoveredId === null || c.link.from === hoveredId || c.link.to === hoveredId);
      c.tubeMat.opacity = relevant ? (c.link.status === "planned" ? 0.62 : 0.78) : 0.14;
      c.pulse.visible = relevant && !reducedMotion;
      if (c.pulse.visible) {
        const u = (t * c.speed + c.offset) % 1;
        c.curve.getPointAt(u, c.pulse.position);
      }
    }

    renderer.render(scene, camera);
  }

  setMode("supply");
  animate();
}
