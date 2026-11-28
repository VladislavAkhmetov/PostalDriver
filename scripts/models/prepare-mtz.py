"""Prepare the two MTZ scans with Blender's bundled Python (NumPy and OpenImageIO).

Run from the repository root:
  blender -b --factory-startup --python-exit-code 1 -P scripts/models/prepare-mtz.py
"""
import copy
import json
import math
import struct
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import OpenImageIO as oi


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'asset-library/traffic/mtz80'
OUTPUT = ROOT / 'public/models/traffic'
# Wheel centres from an outlier-rejected tread circle fit in scan coordinates.
TRACTOR_Z = (.333155, -.283031)
TRACTOR_X = ((-.18571, .18267), (-.20162, .19806))
TRACTOR_R = (.122, .202)
TRACTOR_SCALE = 2.37 / (TRACTOR_Z[0] - TRACTOR_Z[1])
# Centre the footprint between the nose and the new clevis's rear edge.
TRACTOR_ORIGIN = np.array([-.00171, 0, (.4573275745-.52054-.022)*.5])
HITCH = np.array([TRACTOR_ORIGIN[0], .151, -.52054])
TRAILER_Z = (.202519, -.237430)
TRAILER_X = ((-.14603, .16513), (-.1523, .1714))
TRAILER_R = (.07935, .07949)
TRAILER_SCALE = 2.25 / (.2183008194 - (-.2013076395))
TRAILER_ORIGIN = np.array([.00955, TRAILER_R[0], TRAILER_Z[0]])
SOURCE_EYE = np.array([.00968, .15010, .61965])


def read_glb(path):
    data = path.read_bytes()
    size = struct.unpack_from('<I', data, 12)[0]
    return json.loads(data[20:20 + size]), data[28 + size:]


def blob(doc, data, index):
    view = doc['bufferViews'][index]
    start = view.get('byteOffset', 0)
    return data[start:start + view['byteLength']]


def accessor(doc, binary, index, dtype, width):
    desc = doc['accessors'][index]
    return np.frombuffer(blob(doc, binary, desc['bufferView']), dtype).reshape(-1, width)


def scan(doc, binary, trailer):
    primitive = doc['meshes'][0]['primitives'][0]
    attributes = primitive['attributes']
    p = accessor(doc, binary, attributes['POSITION'], '<f4', 3)
    n = accessor(doc, binary, attributes['NORMAL'], '<f4', 3)
    uv = accessor(doc, binary, attributes['TEXCOORD_0'], '<f4', 2)
    if trailer:
        # Source drawbar extends along -X. This proper rotation preserves winding.
        p = p[:, [2, 1, 0]] * [1, 1, -1]
        n = n[:, [2, 1, 0]] * [1, 1, -1]
    faces = accessor(doc, binary, primitive['indices'], '<u4', 3)
    return np.column_stack((p, n, uv))[faces].astype(np.float64)


def split(tris, distances):
    """Split at a linearly interpolated plane or radial boundary, preserving UV seams."""
    positive = distances >= 0
    inside = np.all(positive, axis=1)
    outside = ~np.any(positive, axis=1)
    inner, outer = [tris[inside]], [tris[outside]]
    for tri, d, flags in zip(tris[~(inside | outside)], distances[~(inside | outside)], positive[~(inside | outside)]):
        a, b = [], []
        for i in range(3):
            if flags[i] != flags[i-1]:
                point = (d[i-1] * tri[i] - d[i] * tri[i-1]) / (d[i-1] - d[i])
                a.append(point)
                b.append(point)
            (a if flags[i] else b).append(tri[i])
        for polygon, out in ((a, inner), (b, outer)):
            out.extend(np.asarray([[polygon[0], polygon[i], polygon[i+1]]])
                       for i in range(1, len(polygon)-1))
    return np.concatenate(inner), np.concatenate(outer)


def region(tris, *planes):
    rejected = []
    for plane in planes:
        tris, other = split(tris, plane(tris[:, :, :3]))
        rejected.append(other)
    return tris, np.concatenate(rejected)


def bound(axis, value, sign=1):
    return lambda p: sign * (p[:, :, axis] - value)


def radial(y, z, r):
    return lambda p: r - np.hypot(p[:, :, 1]-y, p[:, :, 2]-z)


def edges(tris):
    points = np.rint(tris[:, :, :3] * 1e7).astype(np.int64)
    keys = [tuple(v) for v in points.reshape(-1, 3)]
    return [(keys[3*i+a], keys[3*i+b], i, a, b)
            for i in range(len(tris)) for a, b in ((0, 1), (1, 2), (2, 0))]


def largest_shell(tris):
    """Pick the tread/hub shell, ignoring isolated fender fragments."""
    parents = list(range(len(tris)))
    first = {}

    def root(i):
        while i != parents[i]:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i

    for a, b, i, _, _ in edges(tris):
        key = tuple(sorted((a, b)))
        parents[root(i)] = root(first.setdefault(key, i))
    _, labels, counts = np.unique([root(i) for i in range(len(tris))], return_inverse=True, return_counts=True)
    return labels == np.argmax(counts)


def compact(tris):
    area = np.linalg.norm(np.cross(tris[:, 1, :3]-tris[:, 0, :3], tris[:, 2, :3]-tris[:, 0, :3]), axis=1)
    return tris[area > 1e-12]


def close_cuts(inner, outer):
    """Close the new seams only. Leave authored glass, rim and grille openings intact."""
    def boundary(tris):
        one, many = {}, set()
        for a, b, i, j, k in edges(tris):
            key = tuple(sorted((a, b)))
            if key in many or a == b:
                continue
            if key in one:
                one.pop(key)
                many.add(key)
            else:
                one[key] = (a, b, tris[i, j], tris[i, k])
        return one

    a, b = boundary(inner), boundary(outer)
    shared = a.keys() & b.keys()
    results = []
    for tris, side in ((inner, a), (outer, b)):
        remaining = {edge: side[edge] for edge in shared}
        adjacency = {}
        for key in remaining:
            for point in key:
                adjacency.setdefault(point, set()).add(key)
        caps = []
        while remaining:
            pending = [next(iter(remaining))]
            chain = []
            while pending:
                edge = pending.pop()
                if edge in remaining:
                    chain.append(remaining.pop(edge))
                    pending.extend(adjacency[edge[0]] | adjacency[edge[1]])
            if len(chain) < 3:
                continue
            rim = np.array([(end, start) for _, _, start, end in chain])
            center = np.broadcast_to(rim.mean(axis=(0, 1)), (len(rim), 1, 8)).copy()
            cap = np.concatenate((rim, center), axis=1)
            normal = np.cross(cap[:, 1, :3]-cap[:, 0, :3], cap[:, 2, :3]-cap[:, 0, :3])
            cap[:, :, 3:6] = normal[:, None] / np.maximum(np.linalg.norm(normal, axis=1)[:, None, None], 1e-14)
            # If the seam spans UV islands, sample the neighbouring face on each cap sector.
            cap[:, 2, 6:] = rim[:, :, 6:].mean(axis=1)
            caps.append(cap)
        results.append(compact(np.concatenate([tris, *caps])))
    return results


def separate(tris, *planes, shell=False):
    selected, remaining = region(tris, *planes)
    if shell:
        main = largest_shell(selected)
        remaining = np.concatenate((remaining, selected[~main]))
        selected = selected[main]
    return close_cuts(compact(selected), compact(remaining))


def wheel(tris, x, z, radius, height, scale):
    # Keep each tire's measured tread profile. Correct only the scan's uneven ground plane.
    tris[:, :, 1] += height - radius - tris[:, :, 1].min()
    return (tris, np.array([x, height, z]), {'radius': radius * scale})


def flat_mesh(positions, uv):
    q = np.zeros((*positions.shape[:2], 8))
    q[:, :, :3] = positions
    normal = np.cross(positions[:, 1]-positions[:, 0], positions[:, 2]-positions[:, 0])
    q[:, :, 3:6] = normal[:, None] / np.linalg.norm(normal, axis=1)[:, None, None]
    q[:, :, 6:8] = uv
    return q


def hitch_hardware(uv):
    # A two-jaw clevis replaces the scan's lateral eye. The trailer's original eye
    # remains between the jaws and the pin passes vertically through its opening.
    x, y, z = HITCH
    shape = np.array([[-.015, .033], [-.020, -.012], [-.013, -.022], [.013, -.022],
                      [.020, -.012], [.015, .033]]) + [x, z]
    circle = np.arange(12) * math.tau / 12
    pin = np.stack((x + np.cos(circle)*.0068, z + np.sin(circle)*.0068), axis=1)
    triangles = []
    for outline, bottom, top in ((shape, y-.014, y-.008), (shape, y+.008, y+.014),
                                  (pin, y-.018, y+.019)):
        lo = np.column_stack((outline[:, 0], np.full(len(outline), bottom), outline[:, 1]))
        hi = lo.copy()
        hi[:, 1] = top
        for i in range(len(outline)):
            j = (i+1) % len(outline)
            triangles.extend([[lo[i], hi[i], hi[j]], [lo[i], hi[j], lo[j]]])
        for i in range(1, len(outline)-1):
            triangles.extend([[lo[0], lo[i], lo[i+1]], [hi[0], hi[i+1], hi[i]]])
    return flat_mesh(np.array(triangles), uv)


def tractor(asset, tris):
    origin, scale = TRACTOR_ORIGIN, TRACTOR_SCALE
    body = tris
    front_z, rear_z = TRACTOR_Z
    result = {}
    for i, side in enumerate(('L', 'R')):
        sign = (-1, 1)[i]
        carrier, body = separate(body, bound(0, origin[0]+sign*.108, sign),
                                 bound(2, .165), bound(1, .273, -1))
        tread, carrier = separate(carrier, bound(0, origin[0]+sign*.149, sign),
                                  radial(.1206, front_z, .1272), shell=True)
        x = TRACTOR_X[0][i]
        joint = np.array([origin[0]+sign*.126, TRACTOR_R[0], front_z])
        result[f'Knuckle_{side}'] = (carrier, joint)
        result[f'Wheel_F{side}'] = wheel(tread, x, front_z, TRACTOR_R[0], TRACTOR_R[0], scale)
        tread, body = separate(body, bound(0, origin[0]+sign*.122, sign),
                               bound(2, -.077, -1), radial(.2041, rear_z, .208), shell=True)
        x = TRACTOR_X[1][i]
        result[f'Wheel_R{side}'] = wheel(tread, x, rear_z, TRACTOR_R[1], TRACTOR_R[1], scale)
    front_beam, body = separate(body, bound(2, .297), bound(2, .369, -1), bound(1, .194, -1))
    rear_beam, body = separate(body, bound(2, rear_z-.036), bound(2, rear_z+.036, -1),
                               bound(1, .239, -1), bound(1, .165))
    tip, body = separate(body, bound(2, -.488, -1), bound(0, -.027), bound(0, .024, -1))
    uv = tip[np.argmin(np.linalg.norm(tip[:, 0, :3] - [HITCH[0], .168, -.510], axis=1)), 0, 6:]
    hitch = hitch_hardware(uv)
    result.update(Body=(body, origin), FrontAxle=(front_beam, origin),
                  RearAxle=(rear_beam, origin), HitchHardware=(hitch, origin))
    for name, spec in result.items():
        asset.mesh(name, *spec)
    for side in ('L', 'R'):
        asset.parent(f'Wheel_F{side}', f'Knuckle_{side}')
    asset.anchor('MtzHitch', HITCH)
    local_hitch = (HITCH-origin)*scale
    bounds = np.concatenate([part[0][:, :, :3].reshape(-1, 3) for part in result.values()])
    return dict(hitch=local_hitch.tolist(), tractorWheelbase=(front_z-rear_z)*scale,
                tractorWidth=np.ptp(bounds[:, 0])*scale, tractorLength=np.ptp(bounds[:, 2])*scale)


def trailer(asset, tris):
    origin, scale = TRAILER_ORIGIN, TRAILER_SCALE
    front_z, rear_z = TRAILER_Z
    front, body = separate(tris, bound(2, .077), bound(1, .1749, -1))
    wheels = {}
    for i, side in enumerate(('L', 'R')):
        sign = (-1, 1)[i]
        tread, front = separate(front, bound(0, origin[0]+sign*.1195, sign),
                                radial(.07935, front_z, .0812), shell=True)
        wheels[f'Wheel_F{side}'] = wheel(tread, TRAILER_X[0][i], front_z, TRAILER_R[0], TRAILER_R[0], scale)
        tread, body = separate(body, bound(0, origin[0]+sign*.124, sign),
                               radial(.07949, rear_z, .0813), shell=True)
        wheels[f'Wheel_R{side}'] = wheel(tread, TRAILER_X[1][i], rear_z, TRAILER_R[1], TRAILER_R[1], scale)
    rear_beam, body = separate(body, bound(2, rear_z-.030), bound(2, rear_z+.030, -1),
                               bound(1, .103, -1))
    tongue, front = separate(front, bound(2, .320))
    # Lower the usable eye to the clevis at level rest. The hinge end stays put.
    eye = np.array([origin[0], HITCH[1] * TRACTOR_SCALE / scale, SOURCE_EYE[2]])
    amount = np.clip((tongue[:, :, 2]-.320) / (.584-.320), 0, 1)
    tongue[:, :, :2] += amount[:, :, None] * (eye-SOURCE_EYE)[:2]
    # Reorient normals on the sloping portion using the shear's inverse transpose.
    sloped = (amount > 0) & (amount < 1)
    tongue[:, :, 5] -= sloped * (tongue[:, :, 3:5] @ (eye-SOURCE_EYE)[:2]) / (.584-.320)
    for name, spec in dict(Body=(body, origin), FrontAxle=(front, origin), RearAxle=(rear_beam, origin),
                           Drawbar=(tongue, origin), **wheels).items():
        asset.mesh(name, *spec)
    asset.anchor('Turntable', origin)
    asset.anchor('MtzTowEye', eye)
    for name in ('FrontAxle', 'Drawbar', 'Wheel_FL', 'Wheel_FR', 'MtzTowEye'):
        asset.parent(name, 'Turntable')
    bounds = tris[:, :, :3][tris[:, :, 1] > .225]
    return dict(towEye=((eye-origin)*scale).tolist(), trailerWheelbase=(front_z-rear_z)*scale,
                trailerWidth=np.ptp(bounds[:, 0])*scale, trailerLength=np.ptp(bounds[:, 2])*scale,
                trailerRearZ=(bounds[:, 2].min()-front_z)*scale)


def image_pixels(path, data):
    path.write_bytes(data)
    return oi.ImageBuf(str(path)).get_pixels(oi.UINT8)


def encode_image(path, pixels):
    height, width, channels = pixels.shape
    spec = oi.ImageSpec(width, height, channels, oi.UINT8)
    if path.suffix == '.jpg':
        spec.attribute('CompressionQuality', 94)
    buffer = oi.ImageBuf(spec)
    buffer.set_pixels(oi.ROI(0, width, 0, height, 0, 1, 0, channels), pixels)
    if not buffer.write(str(path)):
        raise RuntimeError(buffer.geterror())
    return path.read_bytes()


def downsample(pixels, factor):
    h, w, c = pixels.shape
    return np.rint(pixels.reshape(h//factor, factor, w//factor, factor, c)
                   .mean((1, 3))).astype(np.uint8)


def smooth(low, high, x):
    t = np.clip((x-low)/(high-low), 0, 1)
    return t*t*(3-2*t)


def paint_mask(albedo, is_trailer):
    # Mesh UVs separate pigments. Hue bounds protect rubber, bare/rusted steel,
    # lights, glass and the trailer's yellow lettering even on the same islands.
    r, g, b = albedo.astype(np.float32).transpose(2, 0, 1)
    if is_trailer:
        paint = smooth(6, 17, g-r) * smooth(4, 12, g-b) * smooth(19, 31, g)
    else:
        paint = smooth(7, 19, g-r) * smooth(-1, 10, b-g) * smooth(25, 44, b)
    rgb = albedo[paint > .8].astype(np.float32)/255
    linear = np.where(rgb <= .04045, rgb/12.92, ((rgb+.055)/1.055)**2.4)
    reference = float(np.median(linear @ [.2126, .7152, .0722]))
    return np.rint(paint[:, :, None]*255).astype(np.uint8), reference


class Asset:
    def __init__(self, source, binary, origin, scale, is_trailer):
        self.origin = origin
        self.scale = scale
        self.binary = bytearray()
        self.nodes = {}
        self.doc = dict(asset=dict(version='2.0', generator='Village Post MTZ scan preparation'),
                        scenes=[dict(nodes=[])], scene=0, nodes=[], meshes=[], bufferViews=[],
                        accessors=[], images=[], textures=[], samplers=copy.deepcopy(source['samplers']),
                        materials=copy.deepcopy(source['materials']))
        self.doc['materials'][0]['name'] = 'Scan_Paint_Mask'
        with TemporaryDirectory() as directory:
            work = Path(directory)
            images = [blob(source, binary, image['bufferView']) for image in source['images']]
            albedo = image_pixels(work/'albedo.jpg', images[0])
            self.texture(encode_image(work/'color.jpg', downsample(albedo, 2)), 'image/jpeg', 'Scan albedo')
            for index, factor, name in ((1, 4, 'Metallic roughness'), (2, 4, 'Scan normal')):
                pixels = image_pixels(work/'input.jpg', images[index])
                self.texture(encode_image(work/'small.jpg', downsample(pixels, factor)), 'image/jpeg', name)
            mask, reference = paint_mask(albedo, is_trailer)
            texture = self.texture(encode_image(work/'mask.png', downsample(mask, 4)), 'image/png', 'Paint only')
            self.doc['materials'][0]['extras'] = {'paintMaskTexture': texture, 'paintLuminance': reference}
            metal = copy.deepcopy(self.doc['materials'][0])
            metal.pop('extras')
            metal['name'] = 'Hitch_Steel'
            metal['metallicFactor'] = .2
            metal.pop('normalTexture', None)
            self.doc['materials'].append(metal)

    def view(self, data, **extra):
        self.binary.extend(b'\0' * (-len(self.binary) % 4))
        view = dict(buffer=0, byteOffset=len(self.binary), byteLength=len(data), **extra)
        self.binary.extend(data)
        return self.append('bufferViews', view)

    def append(self, key, item):
        dest = self.doc[key]
        dest.append(item)
        return len(dest)-1

    def texture(self, data, mime_type, name):
        image = self.append('images', dict(bufferView=self.view(data), mimeType=mime_type, name=name))
        return self.append('textures', dict(sampler=0, source=image, name=name))

    def attribute(self, data, typ, component, **extra):
        index = self.view(data.tobytes(), target=34963 if typ == 'SCALAR' else 34962,
                          **({'byteStride': 4} if component == 5120 else {}))
        return self.append('accessors', dict(bufferView=index, componentType=component, count=len(data), type=typ, **extra))

    def anchor(self, name, position, extras=None):
        node = dict(name=name, translation=((position-self.origin)*self.scale).tolist())
        if extras:
            node['extras'] = extras
        index = self.append('nodes', node)
        self.doc['scenes'][0]['nodes'].append(index)
        self.nodes[name] = index
        return node

    def mesh(self, name, tris, position, extras=None):
        node = self.anchor(name, position, extras)
        vertices, inverse = np.unique(tris.reshape(-1, 8).astype('<f4'), axis=0, return_inverse=True)
        points = ((vertices[:, :3]-position)*self.scale).astype('<f4')
        normals = vertices[:, 3:6]
        unit = normals / np.maximum(np.linalg.norm(normals, axis=1)[:, None], 1e-10)
        packed = np.zeros((len(unit), 4), dtype='i1')
        packed[:, :3] = np.rint(unit*127)
        pos = self.attribute(points, 'VEC3', 5126, min=points.min(0).tolist(), max=points.max(0).tolist())
        normal = self.attribute(packed, 'VEC3', 5120, normalized=True)
        uv = self.attribute(vertices[:, 6:8].astype('<f4'), 'VEC2', 5126)
        indices = self.attribute(inverse.astype('<u2' if len(points)<65536 else '<u4'), 'SCALAR',
                                 5123 if len(points)<65536 else 5125)
        node['mesh'] = self.append('meshes', dict(name=name, primitives=[dict(
            attributes={'POSITION': pos, 'NORMAL': normal, 'TEXCOORD_0': uv},
            indices=indices, material=int(name == 'HitchHardware'))]))
        print(f'  {name:13} {len(tris):6} tris {node["translation"]} {extras or ""}')

    def parent(self, child, parent):
        nodes = self.doc['nodes']
        index = self.nodes[child]
        new_parent = nodes[self.nodes[parent]]
        new_parent.setdefault('children', []).append(index)
        self.doc['scenes'][0]['nodes'].remove(index)
        nodes[index]['translation'] = (np.array(nodes[index]['translation']) - new_parent['translation']).tolist()

    def save(self, path, metrics):
        self.doc['scenes'][0]['extras'] = metrics
        self.doc['buffers'] = [dict(byteLength=len(self.binary))]
        self.doc['extensionsUsed'] = ['KHR_mesh_quantization']
        self.doc['extensionsRequired'] = self.doc['extensionsUsed']
        encoded = json.dumps(self.doc, separators=(',', ':')).encode()
        encoded += b' ' * (-len(encoded) % 4)
        self.binary.extend(b'\0' * (-len(self.binary) % 4))
        path.write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(encoded) + len(self.binary)) +
                         struct.pack('<I4s', len(encoded), b'JSON') + encoded +
                         struct.pack('<I4s', len(self.binary), b'BIN\0') + self.binary)
        print(json.dumps(metrics, indent=2))


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for original, out, origin, scale, prepare in (
        ('traktor.glb', 'mtz80.glb', TRACTOR_ORIGIN, TRACTOR_SCALE, tractor),
        ('pricep.glb', 'mtz-trailer.glb', TRAILER_ORIGIN, TRAILER_SCALE, trailer),
    ):
        print(out)
        doc, data = read_glb(SOURCE/original)
        is_trailer = prepare is trailer
        asset = Asset(doc, data, origin, scale, is_trailer)
        metrics = prepare(asset, scan(doc, data, is_trailer))
        asset.save(OUTPUT/out, metrics)


if __name__ == '__main__':
    main()
