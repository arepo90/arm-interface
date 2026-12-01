#!/usr/bin/env python3
# The hand's CAD (the SolidWorks STEP assembly, hand open) -> public/hand.glb, the twin's model.
#
#   ~/.cache/brazo-cad-venv/bin/python tools/cad_to_glb.py ~/brazo/arm_cad/Assem1.STEP
#
# Needs cascadio, trimesh, fast_simplification and python-fcl (the venv has them). It prints the
# frame it found, each joint's bend before its segments touch, the triangle counts, and the numbers
# for hand.config.json's fingers. README.md, "The twin", explains the frame and the joint rules.
import json
import os
import struct
import sys
import tempfile
import warnings

warnings.filterwarnings("ignore")  # the system's scipy warns about numpy's version
import cascadio
import fast_simplification
import numpy as np
import trimesh
from trimesh.collision import CollisionManager
from trimesh.intersections import slice_faces_plane

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "hand.glb")

# Each finger's parts: segments F{k}-{k+1} (proximal) and F{k+1} (distal); hinges HF{k} (palm to
# proximal) and HF{k+1} (proximal to distal).
FINGERS = {"thumb": 1, "index": 3, "middle": 5, "ring": 7, "little": 9}

TOL_MM = 0.3  # tessellation: the largest distance from the true surface
TOL_RAD = 0.5  # and the largest angle between neighbouring facets
PALM_TRIS = 26000  # the palm is cut down to about this many triangles
SEGMENT_TRIS = 4000  # and each finger segment
CREASE_DEG = 40  # edges sharper than this stay sharp, the rest is shaded smooth
COLOR = [0.571, 0.617, 0.686, 1]  # #c7ced8, the drawn hand's grey, as linear RGB


def unit(v):
    return v / np.linalg.norm(v)


def load_parts(step):
    """Every part placed as in the assembly, in millimetres, by its name ("Palm", "F3-4", "HF3")."""
    with tempfile.TemporaryDirectory() as tmp:
        glb = os.path.join(tmp, "assembly.glb")
        cascadio.step_to_glb(step, glb, TOL_MM, TOL_RAD)
        scene = trimesh.load(glb)
    parts, poses = {}, {}
    for node in scene.graph.nodes_geometry:
        pose, geometry = scene.graph[node]
        name = geometry.split()[0]  # "HF3 RH100%.step" -> "HF3"
        local = scene.geometry[geometry].copy()
        local.apply_scale(1000)  # cascadio writes metres
        pose = pose.copy()
        pose[:3, 3] *= 1000
        poses[name] = pose
        parts[name] = local
    return parts, poses


def hinge_joint(local, pose, toward):
    """A hinge part -> its joint: (pivot, along, palmar), in the assembly's frame.

    The hinge is an H-shaped flexure: two legs along the finger, held in both segments, joined by a
    cross bar in the gap between them; on the back of the finger the bar grows into a half disc
    (the stop that keeps the finger from bending backwards). The part's own axes (from its STEP
    file) are its box's edges: "along" is the one nearest the finger's direction (`toward`); of the
    other two the thinner is the thickness and the wider runs across the finger (the joint axis).
    The pivot starts on the legs' middle plane at the middle of the cross bar."""
    lo, hi = local.bounds
    size = hi - lo
    rot = pose[:3, :3]
    along = int(np.argmax(np.abs(rot.T @ toward)))
    thick = min((i for i in range(3) if i != along), key=lambda i: size[i])
    centre = (lo + hi) / 2
    v = local.vertices
    legs = v[np.abs(v[:, along] - centre[along]) > 0.25 * size[along]]  # leave out the cross bar
    legs_mid = (legs[:, thick].min() + legs[:, thick].max()) / 2
    pivot = centre.copy()
    pivot[thick] = legs_mid
    y = rot[:, along] * np.sign(rot[:, along] @ toward)
    palmar = -rot[:, thick] * np.sign(centre[thick] - legs_mid)  # away from the half disc
    return rot @ pivot + pose[:3, 3], y, palmar


def contact_height(segment, pivot, y, palmar):
    """How far toward the palm side of the legs the segment's end face reaches. As the finger
    bends, the gap closes there first and the segments then roll on that edge, so the joint turns
    about it (about the legs, they would run into each other at ~40 deg)."""
    e = segment.vertices - pivot
    a = e @ y
    end = a < a.min() + 0.5
    return (e[end] @ palmar).max()


def turn(axis, deg, pivot):
    return trimesh.transformations.rotation_matrix(np.radians(deg), axis, pivot)


def contact_angle(static, moving, pivot, axis):
    """The bend (deg) at which `moving`, turning about `axis` through `pivot`, first touches `static`."""
    a, b = CollisionManager(), CollisionManager()
    a.add_object("static", static)
    b.add_object("moving", moving)
    deg = 0
    while deg < 180:
        b.set_transform("moving", turn(axis, deg + 4, pivot))
        if a.in_collision_other(b):
            break
        deg += 4
    while deg < 180:
        b.set_transform("moving", turn(axis, deg + 1, pivot))
        if a.in_collision_other(b):
            break
        deg += 1
    return deg + 1


def decimate(mesh, target):
    """About `target` triangles. The CAD's faces come apart (one patch each): they are joined first,
    or their edges would pull apart."""
    mesh = mesh.copy()
    mesh.merge_vertices()
    if len(mesh.faces) <= target:
        return mesh
    points, faces = fast_simplification.simplify(mesh.vertices, mesh.faces, 1 - target / len(mesh.faces))
    return trimesh.Trimesh(points, faces)


def half(mesh, pivot, y, side):
    """The part of a hinge on one side of the plane across the finger through its pivot."""
    vertices, faces, _ = slice_faces_plane(mesh.vertices, mesh.faces, side * y, pivot)
    return trimesh.Trimesh(vertices, faces)


def write_glb(path, nodes, meshes):
    """glTF 2.0 binary: `nodes` as glTF nodes, `meshes` as (positions, normals, triangles) lists."""
    blob = bytearray()
    views, accessors, out = [], [], []

    def add(array, target, **extra):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": array.nbytes, "target": target})
        blob.extend(array.tobytes())
        accessors.append({"bufferView": len(views) - 1, "count": len(array), **extra})
        return len(accessors) - 1

    for prims in meshes:
        primitives = []
        for pos, nrm, tri in prims:
            pos = pos.astype(np.float32)
            idx = tri.astype(np.uint16 if len(pos) < 65536 else np.uint32).ravel()
            primitives.append({
                "attributes": {
                    "POSITION": add(pos, 34962, componentType=5126, type="VEC3", min=pos.min(0).tolist(), max=pos.max(0).tolist()),
                    "NORMAL": add(nrm.astype(np.float32), 34962, componentType=5126, type="VEC3"),
                },
                "indices": add(idx, 34963, componentType=5123 if idx.dtype == np.uint16 else 5125, type="SCALAR"),
                "material": 0,
            })
        out.append({"primitives": primitives})
    gltf = {
        "asset": {"version": "2.0", "generator": "brazo companion tools/cad_to_glb.py"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "meshes": out,
        "materials": [{
            "name": "part",
            "pbrMetallicRoughness": {"baseColorFactor": COLOR, "metallicFactor": 0.04, "roughnessFactor": 0.5},
            "doubleSided": True,  # the hinges are cut open at their pivots
        }],
        "buffers": [{"byteLength": len(blob)}],
        "bufferViews": views,
        "accessors": accessors,
    }
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    blob += b"\0" * (-len(blob) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(blob)))
        f.write(struct.pack("<II", len(text), 0x4E4F534A) + text)
        f.write(struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))


def quaternion(rot):
    w, x, y, z = trimesh.transformations.quaternion_from_matrix(rot)
    return [float(x), float(y), float(z), float(w)]


def main(step):
    parts, poses = load_parts(step)
    world = {}
    for name, local in parts.items():
        world[name] = local.copy()
        world[name].apply_transform(poses[name])

    # The joints, in the assembly's frame (mm): pivot, along the finger, toward the palm side.
    joints = {}
    for f, k in FINGERS.items():
        c1, c2 = (world[f"HF{n}"].bounds.mean(0) for n in (k, k + 1))
        toward = unit(c2 - c1)
        joints[f] = [hinge_joint(parts[f"HF{n}"], poses[f"HF{n}"], toward) for n in (k, k + 1)]

    # The hand's frame: fingers along +y (the four fingers' first segments), palm facing +z
    # (their palm sides), x = y cross z (toward the thumb on a right hand).
    four = [f for f in FINGERS if f != "thumb"]
    Y = unit(sum(joints[f][0][1] for f in four))
    Z = sum(joints[f][0][2] for f in four)
    Z = unit(Z - Y * (Z @ Y))
    X = np.cross(Y, Z)
    rot = np.array([X, Y, Z])  # assembly -> hand
    knuckles = np.mean([joints[f][0][0] for f in four], axis=0)
    if (joints["thumb"][0][0] - knuckles) @ X < 0 or (joints["index"][0][0] - joints["little"][0][0]) @ X < 0:
        print("WARNING: the thumb is not toward +x: is this a left hand?")
    # The wrist: the middle of the palm's lowest end (along y).
    v = world["Palm"].vertices @ rot.T
    end = v[v[:, 1] < v[:, 1].min() + 3]
    wrist = np.array([(end[:, 0].min() + end[:, 0].max()) / 2, v[:, 1].min(), (end[:, 2].min() + end[:, 2].max()) / 2])
    origin = rot.T @ wrist

    # Everything in the hand's frame (still in mm; metres when written).
    to_hand = np.eye(4)
    to_hand[:3, :3] = rot
    to_hand[:3, 3] = -rot @ origin
    for m in world.values():
        m.apply_transform(to_hand)
    for f in FINGERS:
        joints[f] = [(rot @ (q - origin), rot @ y, rot @ p) for q, y, p in joints[f]]

    print(f"hand frame, its axes in the assembly's: x {np.round(X, 3)}, y {np.round(Y, 3)}, z {np.round(Z, 3)}")
    print(f"wrist (origin) at {np.round(origin, 1)} mm in the assembly")

    # Each joint turns about its hinge's across axis through the edge where the segments meet; its
    # frame: x the axis (a positive turn bends toward the palm), y along the segment, z its palm side.
    frames, limits, heights, config = {}, {}, {}, {}
    for f, k in FINGERS.items():
        frames[f], limits[f], heights[f] = [], [], []
        moving = [world[f"F{k}-{k + 1}"], world[f"F{k + 1}"]]
        for j, (q, y, p) in enumerate(joints[f]):
            heights[f].append(contact_height(moving[j], q, y, p))
            q = q + p * heights[f][j]
            x = np.cross(y, p)
            frames[f].append((q, np.column_stack([x, y, p])))
            static = world["Palm"] if j == 0 else world[f"F{k}-{k + 1}"]
            limits[f].append(contact_angle(static, trimesh.util.concatenate(moving[j:]), q, x))
        (q1, r1), (q2, r2) = frames[f]
        tip = ((world[f"F{k + 1}"].vertices - q2) @ r2[:, 1]).max()
        width = np.ptp((world[f"F{k}-{k + 1}"].vertices - q1) @ r1[:, 0])
        config[f] = {
            "base": np.round(q1 / 1000, 4).tolist(), "points": np.round(r1[:, 1], 3).tolist(), "curls": np.round(r1[:, 2], 3).tolist(),
            "radius": round(width / 2000 * 0.85, 4),
            "joints": [{"length": round(float(np.linalg.norm(q2 - q1)) / 1000, 4), "maxDeg": 5 * ((limits[f][0] - 3) // 5)},
                       {"length": round(float(tip) / 1000, 4), "maxDeg": 5 * ((limits[f][1] - 3) // 5)}],
        }
        for j, (q, r) in enumerate(frames[f]):
            print(f"{f:6s} joint {j + 1}: pivot {np.round(q, 1)} mm ({heights[f][j]:.1f} mm in front of the legs), "
                  f"axis {np.round(r[:, 0], 3)}, the segments touch at {limits[f][j]} deg")

    # The links: the palm keeps each first hinge's palm half; a link takes its segment, the far half
    # of the hinge it turns on and the near half of the next one.
    links = {"palm": [decimate(world["Palm"], PALM_TRIS)]}
    for f, k in FINGERS.items():
        (q1, r1), (q2, r2) = frames[f]
        h1, h2 = world[f"HF{k}"], world[f"HF{k + 1}"]
        links["palm"].append(half(h1, q1, r1[:, 1], -1))
        links[f"{f}_1"] = [decimate(world[f"F{k}-{k + 1}"], SEGMENT_TRIS), half(h1, q1, r1[:, 1], 1), half(h2, q2, r2[:, 1], -1)]
        links[f"{f}_2"] = [decimate(world[f"F{k + 1}"], SEGMENT_TRIS), half(h2, q2, r2[:, 1], 1)]

    # The nodes: hand > palm > <finger>_1 > <finger>_2, each link's origin on its pivot.
    nodes = [{"name": "hand", "children": [1]}, {"name": "palm", "mesh": 0, "children": []}]
    meshes, place = [], {"palm": np.eye(4)}
    for name in links:
        if name != "palm":
            f, j = name.split("_")
            q, r = frames[f][int(j) - 1]
            place[name] = np.eye(4)
            place[name][:3, :3] = r
            place[name][:3, 3] = q
            parent = "palm" if j == "1" else f"{f}_1"
            rel = np.linalg.inv(place[parent]) @ place[name]
            nodes.append({"name": name, "mesh": len(meshes), "translation": (rel[:3, 3] / 1000).tolist(), "rotation": quaternion(rel)})
            nodes[[n["name"] for n in nodes].index(parent)].setdefault("children", []).append(len(nodes) - 1)
        prims = []
        for m in links[name]:
            m = m.copy()
            m.apply_transform(np.linalg.inv(place[name]))
            m = trimesh.graph.smooth_shade(m, angle=np.radians(CREASE_DEG))
            prims.append((m.vertices / 1000, m.vertex_normals, m.faces))
        merged = (np.vstack([p[0] for p in prims]), np.vstack([p[1] for p in prims]),
                  np.vstack([p[2] + sum(len(q[0]) for q in prims[:i]) for i, p in enumerate(prims)]))
        meshes.append([merged])

    write_glb(OUT, nodes, meshes)
    tris = {n: sum(len(m.faces) for m in ms) for n, ms in links.items()}
    print("triangles:", ", ".join(f"{n} {t}" for n, t in tris.items()), f"; total {sum(tris.values())}")
    print(f"wrote {os.path.relpath(OUT)}: {os.path.getsize(OUT) / 1e6:.2f} MB")
    print("for hand.config.json (fingers; maxDeg: a few degrees short of where the segments touch):")
    for f, c in config.items():
        print(f'  "{f}":', json.dumps(c))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: cad_to_glb.py <assembly.STEP>")
    main(sys.argv[1])
