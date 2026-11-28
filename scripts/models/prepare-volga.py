"""Bake the archived GAZ-24 into one traffic GLB with three paint variants.

blender -b --factory-startup --python-exit-code 1 -P scripts/models/prepare-volga.py
"""
from copy import deepcopy
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory

import bpy
import numpy as np


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'asset-library/traffic/volga/volga.glb'
OUTPUT = ROOT / 'public/models/traffic/volga.glb'
LENGTH = 4.735
ATLAS_SIZE = 1024
VARIANTS = {'white': (232, 230, 223), 'gray': (116, 121, 124)}
VARIANT_EXTENSION = 'KHR_materials_variants'


def read_source():
    glb = SOURCE.read_bytes()
    size = struct.unpack_from('<I', glb, 12)[0]
    doc = json.loads(glb[20:20 + size])
    binary = memoryview(glb)[28 + size:]

    def view(index):
        view = doc['bufferViews'][index]
        offset = view.get('byteOffset', 0)
        return binary[offset:offset + view['byteLength']]

    def accessor(index, dtype, width):
        item = doc['accessors'][index]
        return np.frombuffer(view(item['bufferView']), dtype, offset=item.get('byteOffset', 0)).reshape(-1, width)

    primitive, = doc['meshes'][0]['primitives']
    points, normals, uv = [accessor(primitive['attributes'][key], '<f4', width)
                          for key, width in [('POSITION', 3), ('NORMAL', 3), ('TEXCOORD_0', 2)]]
    faces = accessor(primitive['indices'], '<u4', 3)
    images = [view(image['bufferView']) for image in doc['images']]
    return points, normals, uv, faces, images


def connected_faces(points, faces):
    # Weld for classification only. The export keeps the original UV and hard-normal seams.
    _, weld = np.unique(points.round(6), axis=0, return_inverse=True)
    triangles = weld[faces]
    parent = list(range(weld.max() + 1))

    def root(vertex):
        while vertex != parent[vertex]:
            parent[vertex] = parent[parent[vertex]]
            vertex = parent[vertex]
        return vertex

    for a, b, c in triangles:
        anchor = root(a)
        parent[root(b)] = anchor
        parent[root(c)] = anchor
    return np.array([root(a) for a in triangles[:, 0]])


def split_wheels(points, faces):
    components = connected_faces(points, faces)
    wheels = {}
    rolling = np.zeros(len(faces), dtype=bool)
    for component, count in zip(*np.unique(components, return_counts=True)):
        if not 1000 < count < 2000:
            continue
        mask = components == component
        vertices = points[np.unique(faces[mask])]
        low, high = vertices.min(0), vertices.max(0)
        if low[1] > .01 or high[1] > .17 or high[0] - low[0] > .08:
            continue
        center = (low + high) / 2
        # Fit the tread envelope, using one outermost point per sector so dense hub geometry
        # and uneven tessellation do not bias the rolling axis.
        yz = vertices[:, 1:] - center[1:]
        sectors = np.floor((np.arctan2(yz[:, 1], yz[:, 0]) + np.pi) * (24 / (2 * np.pi))).astype(int)
        radii2 = (yz**2).sum(1)
        ring = np.array([yz[sectors == sector][radii2[sectors == sector].argmax()] for sector in np.unique(sectors)])
        offset_y, offset_z, _ = np.linalg.lstsq(np.c_[2 * ring, np.ones(len(ring))], (ring**2).sum(1), rcond=None)[0]
        center[1:] += [offset_y, offset_z]
        end = 'Front' if center[2] > 0 else 'Rear'
        side = 'Left' if center[0] > 0 else 'Right'
        name = f'Wheel_{end}_{side}'
        if name in wheels:
            raise ValueError(f'Duplicate {name}')
        wheels[name] = (center, center[1] - low[1], faces[mask])
        rolling |= mask
    if len(wheels) != 4:
        raise ValueError('Expected all four original wheel components')
    return wheels, rolling


def read_atlas(payload, path):
    path.write_bytes(payload)
    image = bpy.data.images.load(str(path))
    image.colorspace_settings.name = 'Non-Color'
    width, height = image.size
    block = width // ATLAS_SIZE
    if (width, height) != (ATLAS_SIZE * block,) * 2 or not block:
        raise ValueError(f'Unexpected atlas dimensions: {width} x {height}')
    pixels = np.empty(width * height * 4, np.float32)
    image.pixels.foreach_get(pixels)
    bpy.data.images.remove(image)
    rgba = pixels.reshape(ATLAS_SIZE, block, ATLAS_SIZE, block, 4).mean(axis=(1, 3))
    # Blender exposes rows bottom-up. glTF samples its atlas from the top.
    return rgba[::-1, :, :3]


def encode_atlas(rgb, path):
    height, width, _ = rgb.shape
    image = bpy.data.images.new(path.stem, width, height, alpha=False, is_data=True)
    rgba = np.ones((height, width, 4), np.float32)
    rgba[:, :, :3] = rgb[::-1]
    image.pixels.foreach_set(rgba.ravel())
    image.filepath_raw = str(path)
    image.file_format = 'PNG' if path.suffix == '.png' else 'JPEG'
    image.save(quality=93)
    bpy.data.images.remove(image)
    return path.read_bytes()


def ramp(low, high, values):
    return np.clip((values - low) / (high - low), 0, 1)


def sample(atlas, uv):
    x, y = np.floor(uv * ATLAS_SIZE).astype(int).T
    return atlas[y % ATLAS_SIZE, x % ATLAS_SIZE]


def texel_coverage(uv_triangles):
    """Locate specific mesh surfaces in the authored atlas down to their UV islands."""
    covered = np.zeros((ATLAS_SIZE, ATLAS_SIZE), dtype=bool)
    for triangle in uv_triangles * ATLAS_SIZE:
        a, b, c = triangle
        u, v = b - a, c - a
        det = u[0] * v[1] - u[1] * v[0]
        if abs(det) < 1e-6:
            continue
        x0, y0 = np.floor(triangle.min(0)).astype(int)
        x1, y1 = np.ceil(triangle.max(0)).astype(int)
        y, x = np.ogrid[y0:y1, x0:x1]
        x = x + .5 - a[0]
        y = y + .5 - a[1]
        s = (x * v[1] - y * v[0]) / det
        t = (u[0] * y - u[1] * x) / det
        hits = (s >= 0) & (t >= 0) & (s + t <= 1)
        covered[y0:y1, x0:x1] |= hits
    return covered


def pad_one_texel(mask):
    return np.logical_or.reduce([np.roll(mask, (dy, dx), axis=(0, 1)) for dy in (-1, 0, 1) for dx in (-1, 0, 1)])


def masks(points, uv, faces, rolling, stock):
    x, y, z = points[faces].mean(1).T
    corners = uv[faces]
    red, green, blue = stock.transpose(2, 0, 1)
    red_lens = (red > .28) & (red - green > .11) & (green - blue < (red - blue) * .22)
    rear_lens_area = (z < -.50) & (abs(x) > .164) & (y > .164) & (y < .207)
    probes = np.concatenate((corners, corners.mean(1, keepdims=True)), axis=1)
    sees_red = sample(red_lens, probes.reshape(-1, 2)).reshape(-1, 4).any(1)
    brake = rear_lens_area & sees_red
    if not 50 < brake.sum() < 300:
        raise ValueError('Unexpected stop-lamp mesh')
    emission = red_lens & pad_one_texel(texel_coverage(corners[brake]))

    # The paint is sand-beige (#a79372 in broad, evenly lit panels). Require the
    # beige chroma and hue, leaving neutral glass, chrome, rubber and seams intact.
    chroma = red - blue
    hue = (red - green) / np.maximum(chroma, .01)
    paint = ramp(.07, .13, chroma) * ramp(.02, .045, green - blue)
    paint *= ramp(.14, .30, hue) * (1 - ramp(.50, .64, hue))
    # Amber lenses can share the body's hue, but have much stronger red-green contrast.
    paint *= 1 - ramp(.13, .18, red - green)
    paint[pad_one_texel(texel_coverage(corners[rolling]))] = 0
    return paint, emission, brake


class TrafficGlb:
    def __init__(self):
        self.binary = bytearray()
        self.doc = {
            'asset': {'version': '2.0', 'generator': 'Village Post prepare-volga.py'},
            'extensionsUsed': [VARIANT_EXTENSION],
            'extensions': {VARIANT_EXTENSION: {'variants': [{'name': name} for name in VARIANTS]}},
            'bufferViews': [], 'accessors': [], 'meshes': [], 'nodes': [],
            'images': [], 'textures': [], 'materials': [], 'scene': 0,
            'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
        }

    def add(self, key, item):
        items = self.doc[key]
        items.append(item)
        return len(items) - 1

    def view(self, payload, **options):
        self.binary.extend(b'\0' * (-len(self.binary) % 4))
        index = self.add('bufferViews', {'buffer': 0, 'byteOffset': len(self.binary),
                                          'byteLength': len(payload), **options})
        self.binary.extend(payload)
        return index

    def accessor(self, values, kind, component, target, **options):
        return self.add('accessors', {
            'bufferView': self.view(values.tobytes(), target=target),
            'count': len(values), 'type': kind, 'componentType': component, **options,
        })

    def texture(self, rgb, path):
        mime = 'image/png' if path.suffix == '.png' else 'image/jpeg'
        image = self.add('images', {'name': path.stem, 'mimeType': mime,
                                    'bufferView': self.view(encode_atlas(rgb, path))})
        return self.add('textures', {'source': image, 'sampler': 0})

    def part(self, name, points, normals, uv, faces, material, translation=None, radius=None, variants=None):
        used, remap = np.unique(faces, return_inverse=True)
        position = (points[used] if translation is None else points[used] - translation).astype('<f4')
        attributes = {
            'POSITION': self.accessor(position, 'VEC3', 5126, 34962,
                                      min=position.min(0).tolist(), max=position.max(0).tolist()),
            'NORMAL': self.accessor(normals[used].astype('<f4'), 'VEC3', 5126, 34962),
            'TEXCOORD_0': self.accessor(np.rint(uv[used] * 65535).astype('<u2'), 'VEC2', 5123, 34962,
                                        normalized=True),
        }
        primitive = {'attributes': attributes, 'material': material,
                     'indices': self.accessor(remap.reshape(-1).astype('<u2'), 'SCALAR', 5123, 34963)}
        if variants:
            primitive['extensions'] = {VARIANT_EXTENSION: {'mappings': [
                {'material': index, 'variants': [variant]} for variant, index in enumerate(variants)
            ]}}
        node = {'name': name, 'mesh': self.add('meshes', {'primitives': [primitive]})}
        if translation is not None:
            node.update(translation=translation.tolist(), extras={'radius': radius})
        self.add('nodes', node)

    def write(self, path):
        self.binary.extend(b'\0' * (-len(self.binary) % 4))
        self.doc['buffers'] = [{'byteLength': len(self.binary)}]
        self.doc['scenes'] = [{'nodes': list(range(len(self.doc['nodes'])))}]
        encoded = json.dumps(self.doc, separators=(',', ':')).encode()
        encoded += b' ' * (-len(encoded) % 4)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(
            struct.pack('<4sII', b'glTF', 2, 28 + len(encoded) + len(self.binary))
            + struct.pack('<I4s', len(encoded), b'JSON') + encoded
            + struct.pack('<I4s', len(self.binary), b'BIN\0') + self.binary
        )


def prepare(scratch):
    points, normals, uv, faces, images = read_source()
    wheels, rolling = split_wheels(points, faces)
    stock, pbr, normal = [read_atlas(payload, scratch / f'original-{i}.jpg') for i, payload in enumerate(images)]
    paint, emission, brake = masks(points, uv, faces, rolling, stock)

    glb = TrafficGlb()
    stock_map = glb.texture(stock, scratch / 'Volga-stock.png')
    surface_map = glb.texture(pbr, scratch / 'Volga-metal-rough.jpg')
    normal_map = glb.texture(normal, scratch / 'Volga-normal.jpg')
    base = {
        'name': 'stock',
        'normalTexture': {'index': normal_map},
        'pbrMetallicRoughness': {'baseColorTexture': {'index': stock_map},
                                 'metallicRoughnessTexture': {'index': surface_map}},
    }
    stock_material = glb.add('materials', base)
    variants = []
    shade = (stock.mean(2, keepdims=True) - 149 / 255) * .94
    for name, rgb in VARIANTS.items():
        tint = np.clip(np.asarray(rgb) / 255 + shade, 0, 1)
        recolored = stock + (tint - stock) * paint[..., None]
        material = deepcopy(base)
        material['name'] = name
        material['pbrMetallicRoughness']['baseColorTexture']['index'] = glb.texture(
            recolored, scratch / f'Volga-{name}.png',
        )
        variants.append(glb.add('materials', material))

    lens = deepcopy(base)
    lens['name'] = 'Brake lenses'
    lens['emissiveTexture'] = {'index': glb.texture(
        np.repeat(emission[..., None], 3, axis=2), scratch / 'Volga-stop-mask.png',
    )}
    lens['emissiveFactor'] = [0, 0, 0]
    lens_material = glb.add('materials', lens)

    low, high = points.min(0), points.max(0)
    scale = LENGTH / float(high[2] - low[2])
    origin = (low + high) / 2
    origin[1] = low[1]
    game_points = (points - origin) * scale
    glb.part('Body', game_points, normals, uv, faces[~(rolling | brake)], stock_material, variants=variants)
    glb.part('Brake_Lenses', game_points, normals, uv, faces[brake], lens_material)
    for name, (center, radius, triangles) in sorted(wheels.items()):
        # Keep the authored shape and place each tire's lowest point on the road.
        pivot = (center - origin) * scale
        position = pivot.copy()
        position[1] = radius * scale
        fitted_points = game_points + (position - pivot)
        glb.part(name, fitted_points, normals, uv, triangles, stock_material, position, float(radius * scale))
        print(name, [round(float(v), 6) for v in position])
    glb.write(OUTPUT)
    print(f'{OUTPUT.name}: {OUTPUT.stat().st_size:,} bytes, {len(faces):,} triangles, width {(high[0] - low[0]) * scale:.6f} m')


if __name__ == '__main__':
    with TemporaryDirectory(prefix='prepare-volga-') as directory:
        prepare(Path(directory))
