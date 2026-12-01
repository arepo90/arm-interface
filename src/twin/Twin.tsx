// The digital twin: the hand at the measured angles (solid), a ghost at the targets theta_d (faded
// in with the gap), the fingertips coloured by the torque on the object. Loaded lazily (three.js is
// most of the bundle); it renders only while on screen and the page is visible. Drag sideways to
// turn it.
import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import { Component, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { FingerConfig, HandConfig } from "./config";
import { type ServoFrame, jointAngles, servoFrame, torqueRgb } from "./servos";

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const cssColor = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

const solidMaterial = () => new THREE.MeshStandardMaterial({ color: "#c7ced8", roughness: 0.5, metalness: 0.04 });
const ghostMaterial = () => {
  const c = cssColor("--accent", "#5ac8fa");
  return new THREE.MeshStandardMaterial({
    color: c, emissive: c, emissiveIntensity: 0.4, transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.4,
  });
};

// The finger's frame in the hand: x the joint axis, y along the open finger, z the way it curls.
function fingerQuaternion(f: FingerConfig) {
  const y = new THREE.Vector3(...f.points).normalize();
  const c = new THREE.Vector3(...f.curls);
  const z = c.sub(y.clone().multiplyScalar(c.dot(y))).normalize();
  const x = new THREE.Vector3().crossVectors(y, z).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

// Per frame: each servo's state once, shared by the fingers it drives.
function frames(config: HandConfig) {
  const out = new Map<number, ServoFrame>();
  for (const f of config.fingers) if (!out.has(f.servo)) out.set(f.servo, servoFrame(config, f.servo));
  return out;
}

// The ghost shows where a finger is going, so it fades in only once the target is a few degrees away.
const ghostFade = (s: ServoFrame | undefined) => clamp((Math.abs(s?.gap ?? 0) - 3) / 8, 0, 1);

function setTip(m: THREE.MeshStandardMaterial, nm: number, max: number) {
  const [r, g, b] = torqueRgb(nm, max);
  m.color.setRGB(r, g, b, THREE.SRGBColorSpace);
  m.emissive.setRGB(r, g, b, THREE.SRGBColorSpace).multiplyScalar(nm > 0.05 ? 0.3 : 0);
}

// One finger: nested joint groups, a capsule per segment (its round ends make the knuckles).
function Finger({ f, body, tip, joints }: { f: FingerConfig; body: THREE.Material; tip: THREE.Material; joints: (THREE.Group | null)[] }) {
  const q = useMemo(() => fingerQuaternion(f), [f]);
  const chain = (k: number): ReactNode => {
    const j = f.joints[k];
    if (!j) return null;
    const r = f.radius * (1 - 0.1 * k);
    return (
      <group ref={(g) => { joints[k] = g; }}>
        <mesh material={k === f.joints.length - 1 ? tip : body} position={[0, j.length / 2, 0]}>
          <capsuleGeometry args={[r, j.length, 6, 18]} />
        </mesh>
        <group position={[0, j.length, 0]}>{chain(k + 1)}</group>
      </group>
    );
  };
  return <group position={f.base} quaternion={q}>{chain(0)}</group>;
}

// The stylized hand from the config (until the CAD comes).
function ProceduralHand({ config, ghost }: { config: HandConfig; ghost: boolean }) {
  const body = useMemo(() => solidMaterial(), []);
  const mats = useMemo(() => config.fingers.map(() => (ghost ? ghostMaterial() : solidMaterial())), [config, ghost]);
  const joints = useMemo(() => config.fingers.map(() => [] as (THREE.Group | null)[]), [config]);
  const palm = useMemo(() => {
    const [w, h, d] = config.palm.size;
    return new RoundedBoxGeometry(w, h, d, 4, config.palm.radius ?? 0.01);
  }, [config]);

  useFrame(() => {
    const servos = frames(config);
    config.fingers.forEach((f, n) => {
      const s = servos.get(f.servo);
      const a = jointAngles(f, s ? (ghost ? s.target : s.closure) : 0);
      joints[n].forEach((g, k) => g && (g.rotation.x = a[k] ?? 0));
      const m = mats[n];
      if (ghost) {
        const fade = ghostFade(s);
        m.opacity = 0.32 * fade;
        m.visible = fade > 0;
      } else setTip(m, s?.object ?? 0, config.colors.fingertipMaxNm);
    });
  });

  return (
    <group renderOrder={ghost ? 2 : 0}>
      {!ghost && (
        <>
          <mesh geometry={palm} material={body} position={config.palm.center} />
          <mesh material={body} position={[0, -0.035, 0]}>
            <cylinderGeometry args={[0.03, 0.033, 0.07, 32]} />
          </mesh>
        </>
      )}
      {config.fingers.map((f, n) => (
        <Finger key={f.name} f={f} body={ghost ? mats[n] : body} tip={mats[n]} joints={joints[n]} />
      ))}
    </group>
  );
}

// The CAD as a GLB: one node per link, its origin on its joint, named in config.model.links; each
// turns about `axis` by its joint's angle on top of its pose in the file (the open hand).
function ModelHand({ config }: { config: HandConfig }) {
  const model = config.model!;
  const gltf = useLoader(GLTFLoader, model.url);
  const rig = useMemo(() => {
    const axis = new THREE.Vector3(...(model.axis ?? [1, 0, 0])).normalize();
    const real = gltf.scene.clone(true);
    const ghost = gltf.scene.clone(true);
    const nodes = (root: THREE.Object3D) =>
      config.fingers.map((f) => (model.links[f.name] ?? []).map((name) => root.getObjectByName(name) ?? null));
    const realNodes = nodes(real);
    const ghostNodes = nodes(ghost);
    ghost.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.visible = false;
    });
    const ghostMats = config.fingers.map(() => ghostMaterial());
    ghostNodes.forEach((list, n) =>
      list[0]?.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          (o as THREE.Mesh).material = ghostMats[n];
          o.visible = true;
          o.renderOrder = 2;
        }
      }));
    const rest = realNodes.map((list) => list.map((o) => o?.quaternion.clone() ?? new THREE.Quaternion()));
    const tips = realNodes.map((list) => {
      const mats: THREE.MeshStandardMaterial[] = [];
      list[list.length - 1]?.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh && (mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          mesh.material = (mesh.material as THREE.MeshStandardMaterial).clone();
          mats.push(mesh.material as THREE.MeshStandardMaterial);
        }
      });
      return mats;
    });
    const missing = config.fingers.flatMap((f, n) => (model.links[f.name] ?? []).filter((_, k) => !realNodes[n][k]));
    if (missing.length) console.warn(`${model.url}: nodes not found: ${missing.join(", ")}`);
    return { axis, real, ghost, realNodes, ghostNodes, ghostMats, rest, tips };
  }, [gltf, config, model]);

  const q = useMemo(() => new THREE.Quaternion(), []);
  useFrame(() => {
    const servos = frames(config);
    config.fingers.forEach((f, n) => {
      const s = servos.get(f.servo);
      const real = jointAngles(f, s?.closure ?? 0);
      const ghost = jointAngles(f, s?.target ?? 0);
      rig.realNodes[n].forEach((o, k) => o?.quaternion.copy(rig.rest[n][k]).multiply(q.setFromAxisAngle(rig.axis, real[k] ?? 0)));
      rig.ghostNodes[n].forEach((o, k) => o?.quaternion.copy(rig.rest[n][k]).multiply(q.setFromAxisAngle(rig.axis, ghost[k] ?? 0)));
      const fade = ghostFade(s);
      rig.ghostMats[n].opacity = 0.32 * fade;
      rig.ghostMats[n].visible = fade > 0;
      for (const m of rig.tips[n]) setTip(m, s?.object ?? 0, config.colors.fingertipMaxNm);
    });
  });

  return (
    <group scale={model.scale ?? 1}>
      <primitive object={rig.real} />
      <primitive object={rig.ghost} />
    </group>
  );
}

// The model failing to load (a missing or bad hand.glb) leaves the drawn hand in its place.
class ModelBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: Error) {
    console.warn(`3D model: ${e.message}; drawing the hand instead`);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// The camera circles the hand at `yaw`, eased, framing config.view whatever the canvas' shape.
function CameraRig({ yaw, view }: { yaw: { current: number }; view: NonNullable<HandConfig["view"]> }) {
  const cur = useRef(yaw.current);
  useFrame(({ camera }) => {
    cur.current += (yaw.current - cur.current) * 0.14;
    const cam = camera as THREE.PerspectiveCamera;
    const tan = Math.tan((cam.fov * Math.PI) / 360);
    const half = view.size / 2;
    const r = Math.max(half / tan, (half * 0.86) / (tan * cam.aspect)) + 0.02;
    const a = cur.current;
    const [x, y, z] = view.center;
    cam.position.set(x + Math.sin(a) * r, y - 0.005 + r * 0.32, z + Math.cos(a) * r);
    cam.lookAt(x, y, z);
  });
  return null;
}

const VIEW = { center: [0, 0.075, 0] as [number, number, number], size: 0.29 };

export default function Twin({ config }: { config: HandConfig }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(true);
  const [pageVisible, setPageVisible] = useState(!document.hidden);
  const yaw = useRef(0.55);
  const drag = useRef<{ x: number; yaw: number } | null>(null);

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting));
    if (wrap.current) io.observe(wrap.current);
    const vis = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", vis);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  const rim = useMemo(() => cssColor("--accent", "#5ac8fa"), []);
  const drawn = (
    <>
      <ProceduralHand config={config} ghost={false} />
      <ProceduralHand config={config} ghost />
    </>
  );
  return (
    <div
      ref={wrap}
      className="twin"
      onPointerDown={(e) => (drag.current = { x: e.clientX, yaw: yaw.current })}
      onPointerMove={(e) => {
        if (drag.current) yaw.current = clamp(drag.current.yaw + (e.clientX - drag.current.x) * 0.012, -2.8, 2.8);
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onPointerLeave={() => (drag.current = null)}
      onDoubleClick={() => (yaw.current = 0.55)}
    >
      <Canvas
        frameloop={onScreen && pageVisible ? "always" : "never"}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
        camera={{ fov: 34, near: 0.01, far: 5, position: [0.2, 0.2, 0.35] }}
      >
        <hemisphereLight args={["#eef3ff", "#1b1f27", 1.15]} />
        <directionalLight position={[0.4, 0.9, 0.7]} intensity={1.9} />
        <directionalLight position={[-0.6, 0.3, -0.5]} intensity={1.1} color={rim} />
        <CameraRig yaw={yaw} view={config.view ?? VIEW} />
        <group rotation={[-0.12, 0, 0]}>
          {config.model ? (
            <ModelBoundary key={config.model.url} fallback={drawn}>
              <Suspense fallback={null}>
                <ModelHand config={config} />
              </Suspense>
            </ModelBoundary>
          ) : drawn}
        </group>
      </Canvas>
    </div>
  );
}
