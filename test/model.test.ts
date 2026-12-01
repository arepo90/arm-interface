// The CAD model (public/hand.glb, made by tools/cad_to_glb.py) against hand.config.json: every link
// named there exists, palm > <finger>_1 > <finger>_2; each joint sits where its two parts meet; a
// positive turn about the config's axis bends a finger toward the palm (+z), the thumb toward the
// fingers (+y); small enough for a phone.
import { readFileSync, statSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it } from "vitest";
import json from "../public/hand.config.json";
import type { HandConfig } from "../src/twin/config";

const config = json as unknown as HandConfig;
const model = config.model!;
const FILE = `public/${model.url}`;

async function load() {
  const data = readFileSync(FILE);
  const gltf = await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), "");
  gltf.scene.updateMatrixWorld(true);
  return gltf.scene;
}

// A link's own mesh (not its children's), its vertices in the hand's frame.
function points(o: THREE.Object3D): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const meshes = (o as THREE.Mesh).isMesh ? [o as THREE.Mesh] : o.children.filter((c) => (c as THREE.Mesh).isMesh && !model.links[c.name]) as THREE.Mesh[];
  for (const m of meshes) {
    const pos = m.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
  }
  return out;
}

const nearest = (p: THREE.Vector3, pts: THREE.Vector3[]) => Math.min(...pts.map((q) => q.distanceTo(p)));

// The fingertip: the distal link's point farthest along the link's own +y.
function tip(o: THREE.Object3D): THREE.Vector3 {
  const inv = o.matrixWorld.clone().invert();
  return points(o).reduce((a, b) => (b.clone().applyMatrix4(inv).y > a.clone().applyMatrix4(inv).y ? b : a));
}

describe("the CAD model", () => {
  it("is small enough for a phone", async () => {
    const scene = await load();
    let tris = 0;
    scene.traverse((o) => {
      const g = (o as THREE.Mesh).geometry;
      if (g) tris += (g.index?.count ?? g.getAttribute("position").count) / 3;
    });
    expect(statSync(FILE).size).toBeLessThan(4e6);
    expect(tris).toBeGreaterThan(30000);
    expect(tris).toBeLessThan(110000);
  });

  it("has every link of the config, palm > first > second", async () => {
    const scene = await load();
    const palm = scene.getObjectByName("palm")!;
    expect(palm).toBeTruthy();
    for (const f of config.fingers) {
      const [a, b] = model.links[f.name].map((n) => scene.getObjectByName(n));
      expect(a?.parent, f.name).toBe(palm);
      expect(b?.parent, f.name).toBe(a);
      expect(model.links[f.name].length).toBe(f.joints.length);
    }
  });

  it("has each joint where its two parts meet", async () => {
    const scene = await load();
    for (const f of config.fingers) {
      const chain = [scene.getObjectByName("palm")!, ...model.links[f.name].map((n) => scene.getObjectByName(n)!)];
      for (let k = 1; k < chain.length; k++) {
        const pivot = new THREE.Vector3().setFromMatrixPosition(chain[k].matrixWorld);
        expect(nearest(pivot, points(chain[k - 1])), `${f.name} joint ${k}: to the part before`).toBeLessThan(0.006);
        expect(nearest(pivot, points(chain[k])), `${f.name} joint ${k}: to its own part`).toBeLessThan(0.006);
      }
    }
  });

  it("bends the fingers toward the palm and the thumb toward the fingers", async () => {
    const scene = await load();
    const axis = new THREE.Vector3(...(model.axis ?? [1, 0, 0]));
    for (const f of config.fingers) {
      const links = model.links[f.name].map((n) => scene.getObjectByName(n)!);
      const before = tip(links[links.length - 1]);
      for (const o of links) o.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(axis, (20 * Math.PI) / 180));
      scene.updateMatrixWorld(true);
      const moved = tip(links[links.length - 1]).sub(before);
      expect(moved.length(), f.name).toBeGreaterThan(0.015);
      expect(f.name === "thumb" ? moved.y : moved.z, f.name).toBeGreaterThan(0.6 * moved.length());
    }
  });
});
