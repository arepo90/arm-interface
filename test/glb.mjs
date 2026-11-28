// A stand-in for the CAD: a blocky hand as a GLB (built by hand: glTF 2.0, one box mesh), in
// millimetres, with one node per finger link named <finger>_1.._3, each with its origin on its
// joint and the open finger along its +y, so the twin's config can drive it (README, "The twin").
const BOX = (() => {
  // A box from (-0.5, 0, -0.5) to (0.5, 1, 0.5): a link grows from its joint along +y.
  const faces = [
    [[1, 0, 0], [[0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5], [0.5, 0, 0.5]]],
    [[-1, 0, 0], [[-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5], [-0.5, 0, -0.5]]],
    [[0, 1, 0], [[-0.5, 1, -0.5], [-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, -0.5]]],
    [[0, -1, 0], [[-0.5, 0, 0.5], [-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5]]],
    [[0, 0, 1], [[0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5], [-0.5, 0, 0.5]]],
    [[0, 0, -1], [[-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5], [0.5, 0, -0.5]]],
  ];
  const pos = [];
  const nrm = [];
  const idx = [];
  faces.forEach(([n, quad], f) => {
    for (const p of quad) {
      pos.push(...p);
      nrm.push(...n);
    }
    idx.push(4 * f, 4 * f + 1, 4 * f + 2, 4 * f, 4 * f + 2, 4 * f + 3);
  });
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint16Array(idx) };
})();

// [name, base (mm), z rotation (deg), link lengths (mm), width (mm)]
const FINGERS = [
  ["thumb", [36, 26, 10], -40, [38, 32, 26], 21],
  ["index", [30, 93, 0], 0, [44, 26, 20], 19],
  ["middle", [10, 97, 0], 0, [48, 29, 21], 19.5],
  ["ring", [-10, 94, 0], 0, [45, 27, 20], 18.5],
  ["little", [-29, 88, 0], 0, [36, 21, 18], 16],
];

export function handGlb() {
  const nodes = [{ name: "hand", children: [] }];
  const add = (node, parent) => {
    nodes.push(node);
    (nodes[parent].children ??= []).push(nodes.length - 1);
    return nodes.length - 1;
  };
  const block = (name, parent, scale, translation = [0, 0, 0]) => add({ name, mesh: 0, scale, translation }, parent);
  block("palm", 0, [86, 95, 28]);
  block("wrist", 0, [60, 70, 60], [0, -70, 0]);
  const links = {};
  for (const [name, base, rz, lengths, w] of FINGERS) {
    let parent = 0;
    links[name] = [];
    lengths.forEach((len, k) => {
      const a = (rz * Math.PI) / 360;
      const link = add({ name: `${name}_${k + 1}`, translation: k ? [0, lengths[k - 1], 0] : base, ...(k || !rz ? {} : { rotation: [0, 0, Math.sin(a), Math.cos(a)] }) }, parent);
      block(`${name}_${k + 1}_shape`, link, [w * (1 - 0.08 * k), len - 1, w * (1 - 0.08 * k)]);
      links[name].push(`${name}_${k + 1}`);
      parent = link;
    });
  }
  const bin = Buffer.concat([Buffer.from(BOX.pos.buffer), Buffer.from(BOX.nrm.buffer), Buffer.from(BOX.idx.buffer)]);
  const gltf = {
    asset: { version: "2.0", generator: "brazo companion test/glb.mjs" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.78, 0.8, 0.85, 1], metallicFactor: 0, roughnessFactor: 0.55 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: BOX.pos.byteLength, target: 34962 },
      { buffer: 0, byteOffset: BOX.pos.byteLength, byteLength: BOX.nrm.byteLength, target: 34962 },
      { buffer: 0, byteOffset: BOX.pos.byteLength + BOX.nrm.byteLength, byteLength: BOX.idx.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
  };
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
  const json = pad(Buffer.from(JSON.stringify(gltf)), 0x20);
  const body = pad(bin, 0);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + json.length + 8 + body.length, 8);
  const chunk = (data, type) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(data.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, data]);
  };
  return { glb: Buffer.concat([head, chunk(json, 0x4e4f534a), chunk(body, 0x004e4942)]), links };
}
