"""Prepare the supplied VAZ-2107 for the game.

blender -b --factory-startup --python-exit-code 1 --python scripts/models/prep-semerka.py -- INPUT.glb OUTPUT.glb
"""

import sys
from pathlib import Path

import bpy
from mathutils import Vector

source, output = (str(Path(arg).resolve()) for arg in sys.argv[sys.argv.index("--") + 1:])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=source)
(car,) = (obj for obj in bpy.context.scene.objects if obj.type == "MESH")
car.name = "Semerka"
bpy.context.view_layer.objects.active = car
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# The source nose is -Y in Blender, which exports as +Z in glTF.
# Keep the welded wheels and their original tread and hub textures on the parked car.
decimate = car.modifiers.new("Game mesh", "DECIMATE")
decimate.ratio = 0.24
decimate.use_collapse_triangulate = True
bpy.ops.object.modifier_apply(modifier=decimate.name)
mesh = car.data
vertices = mesh.vertices
low = Vector(tuple(min(v.co[axis] for v in vertices) for axis in range(3)))
high = Vector(tuple(max(v.co[axis] for v in vertices) for axis in range(3)))
origin = Vector(((low.x + high.x) / 2, (low.y + high.y) / 2, low.z))
scale = 4.1 / (high.y - low.y)
for vertex in vertices:
    vertex.co = (vertex.co - origin) * scale
mesh.update()

(material,) = mesh.materials
material.name = "Semerka exterior"
for node in material.node_tree.nodes:
    if node.type == "TEX_IMAGE":
        size = 1024 if node.image.colorspace_settings.name == "sRGB" else 512
        node.image.scale(size, size)

bpy.ops.export_scene.gltf(
    filepath=output,
    export_format="GLB",
    export_yup=True,
    export_image_format="JPEG",
    export_image_quality=92,
)
print(f"{len(mesh.polygons):,} faces; size in metres (width, length, height): {(high - low) * scale}")
