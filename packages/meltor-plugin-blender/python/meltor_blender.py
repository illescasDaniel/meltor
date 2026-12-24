# SPDX-License-Identifier: GPL-2.0-or-later
# Copyright (C) 2026 Daniel Illescas Romero. The text of the licence: LICENSE in this folder.
"""Runs inside Blender (blender -b --python): answers the scene's calls, draws the frames and hands them to ffmpeg.

The scene itself runs in Node (src/runner.ts). Each line it writes is one request in JSON and gets one line back.
"""
import array
import base64
import importlib
import json
import math
import os
import re
import runpy
import shutil
import subprocess
import sys
import textwrap
import traceback
import types

import bpy

with open(sys.argv[sys.argv.index("--") + 1], encoding="utf8") as f:
    CONFIG = json.load(f)
sys.dont_write_bytecode = True  # no __pycache__ next to the user's scripts


class Output:
    """The frames: one PNG at a time, written into ffmpeg, or a single one kept as a still."""

    def __init__(self):
        self.encoder, self.offset, self.done = None, 0, 0
        self.png = os.path.join(CONFIG["temp"], "frame.png")
        self.errors = os.path.join(CONFIG["temp"], "ffmpeg.log")

    def prepare(self):
        """What a scene finds before its own code runs, and may change."""
        self.format()
        scene = bpy.context.scene
        if engine := CONFIG.get("engine"):
            names = ["CYCLES"] if engine == "cycles" else ["BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"]  # the second: Blender 4.2 to 4.5
            for name in names:
                try:
                    scene.render.engine = name
                    break
                except TypeError:
                    pass
            else:
                raise RuntimeError(f"this Blender has no {engine}")
        if engine == "cycles" and CONFIG["mode"] != "blend":
            scene.render.use_persistent_data = True  # what stays the same is not loaded again for every frame
        if samples := CONFIG.get("samples"):
            if scene.render.engine == "CYCLES":
                scene.cycles.samples = samples
            else:
                scene.eevee.taa_render_samples = samples

    def format(self):
        """What Meltor decides. Set again after the scene's code, which may have loaded another file."""
        scene = bpy.context.scene
        r, image = scene.render, scene.render.image_settings
        r.resolution_x, r.resolution_y, r.resolution_percentage = CONFIG["width"], CONFIG["height"], 100
        r.use_crop_to_border, r.use_overwrite, r.use_file_extension = False, True, True
        if CONFIG["mode"] != "blend":
            n, d = CONFIG["fps"]
            r.fps, r.fps_base = (n, 1) if d == 1 else (round(n / d), round(n / d) * d / n)
            scene.frame_start, scene.frame_end = 0, CONFIG["frames"] - 1
        if CONFIG["alpha"]:
            r.film_transparent = True
        if hasattr(image, "media_type"):  # Blender 5
            image.media_type = "IMAGE"
        image.file_format, image.color_depth, image.compression = "PNG", "8", 10
        image.color_mode = "RGBA" if CONFIG["alpha"] else "RGB"

    def begin(self):
        self.format()
        scene = bpy.context.scene
        self.offset = scene.frame_start if CONFIG["mode"] == "blend" else 0
        if scene.render.engine == "CYCLES":
            self.cycles(scene.cycles)

    def cycles(self, settings):
        """Blender's preferences decide which cards Cycles may use, and it starts with factory settings here."""
        if not settings.is_property_set("tile_size"):
            settings.tile_size = 4096  # a 4K picture in one piece: with Blender's 2048 it is four, which takes longer
        if settings.is_property_set("device") and settings.device == "CPU":
            log("Cycles renders on the processor, because the scene says so (scene.cycles.device)")
            return
        preferences = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("OPTIX", "CUDA"):
            try:
                preferences.compute_device_type = kind
            except TypeError:
                continue
            preferences.get_devices()
            cards = [d for d in preferences.devices if d.type == kind]
            if not cards:
                continue
            for d in preferences.devices:
                d.use = d.type == kind
            settings.device = "GPU"
            if kind == "OPTIX" and not settings.is_property_set("denoiser"):
                settings.denoiser = "OPTIX"  # the default one can run on the processor, several times slower
            break
        else:
            raise RuntimeError("Cycles found no NVIDIA graphics card")

    def frame(self, index):
        bpy.context.scene.frame_set(self.offset + index)

    def render(self):
        r = bpy.context.scene.render
        r.filepath = self.png
        if "FINISHED" not in bpy.ops.render.render(write_still=True):
            raise RuntimeError("Blender cancelled the render")
        if not self.done and r.engine != "CYCLES" and not CONFIG.get("still"):
            import gpu
            card = gpu.platform.renderer_get()
            if any(s in card.lower() for s in ("llvmpipe", "softpipe", "swiftshader", "lavapipe")):
                raise RuntimeError(f"the scene was drawn without the graphics card ({card})")
        if CONFIG.get("still"):
            shutil.move(self.png, CONFIG["still"])
        else:
            self.encode()
        self.done += 1
        with open(os.path.join(CONFIG["temp"], "progress"), "w") as f:
            f.write(str(self.done))

    def encode(self):
        if not self.encoder:
            with open(self.errors, "wb") as f:
                self.encoder = subprocess.Popen(CONFIG["encoder"], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=f)
        with open(self.png, "rb") as f:
            try:
                shutil.copyfileobj(f, self.encoder.stdin)
            except BrokenPipeError:
                self.finish()
        os.remove(self.png)

    def finish(self):
        if not self.encoder:
            return
        try:
            self.encoder.stdin.close()
        except BrokenPipeError:
            pass
        if self.encoder.wait():
            with open(self.errors, encoding="utf8", errors="replace") as f:
                raise RuntimeError(f"encoding failed: {f.read().strip()}")

    def all(self):
        self.begin()
        for i in range(CONFIG["first"], CONFIG["first"] + CONFIG["count"]):
            self.frame(i)
            self.render()
        self.finish()


def log(line):
    with open(os.path.join(CONFIG["temp"], "log"), "a", encoding="utf8") as f:
        f.write(line + "\n")


class Bridge:
    """Python objects for JavaScript: simple values are copied, everything else gets a number and stays here."""

    def __init__(self, output):
        self.output, self.objects, self.last = output, {0: bpy}, 0

    def decode(self, v):
        if isinstance(v, list):
            return [self.decode(x) for x in v]
        if not isinstance(v, dict):
            return v
        kind, x = v["$"], v["v"]
        if kind == "object":
            return self.objects[x]
        if kind == "dict":
            return {k: self.decode(y) for k, y in x.items()}
        if kind == "set":
            return {self.decode(y) for y in x}
        if kind == "float":
            return float(x)
        return array.array(kind, base64.b64decode(x))  # a typed array; kind is its type code

    def encode(self, v):
        if v is None or isinstance(v, (bool, int, str)):
            return v
        if isinstance(v, float):
            return v if math.isfinite(v) else {"$": "float", "v": str(v)}
        if type(v) in (list, tuple):  # not their subclasses: bpy.app is one
            return [self.encode(x) for x in v]
        if isinstance(v, (set, frozenset)):
            return {"$": "set", "v": [self.encode(x) for x in v]}
        if isinstance(v, dict) and all(isinstance(k, str) for k in v):
            return {"$": "dict", "v": {k: self.encode(x) for k, x in v.items()}}
        self.last += 1
        self.objects[self.last] = v
        return {"$": "object", "v": self.last}

    def get(self, m):
        target, key = self.objects[m["t"]], m["k"]
        if isinstance(key, int):
            return target[key]
        try:
            return getattr(target, key)
        except AttributeError:
            if key == "length" and hasattr(target, "__len__"):
                return len(target)
            if not hasattr(target, "__getitem__"):
                raise
            try:
                return target[key]
            except KeyError:
                if isinstance(target, bpy.types.bpy_struct):
                    pass
                else:
                    raise
            except TypeError:
                pass
            raise

    def set(self, m):
        target, key, value = self.objects[m["t"]], m["k"], self.decode(m["v"])
        if isinstance(key, int):
            target[key] = value
        elif hasattr(target, key) or not hasattr(target, "keys"):
            setattr(target, key, value)
        elif key in target.keys():  # a custom property, such as an input of a Geometry Nodes modifier
            target[key] = value
        else:  # not created on the fly: it is far more often a typing error
            raise AttributeError(f"{type(target).__name__} has no \"{key}\". To make a custom property: python(\"o[k] = v\", {{ o, k: \"{key}\", v }})")

    def call(self, m):
        return self.objects[m["t"]](*self.decode(m["a"]), **{k: self.decode(v) for k, v in m["kw"].items()})

    def iter(self, m):
        return list(self.objects[m["t"]])

    def text(self, m):
        return repr(self.objects[m["t"]])

    def module(self, m):
        return importlib.import_module(m["name"])

    def python(self, m):
        space = {"bpy": bpy, **{k: self.decode(v) for k, v in m["vars"].items()}}
        exec(compile(textwrap.dedent(m["code"]), "<python>", "exec"), space)
        return space.get("result")

    def frame(self, m):
        self.output.frame(m["f"])

    def serve(self):
        output = self.output
        operations = {**{k: getattr(self, k) for k in ("get", "set", "call", "iter", "text", "module", "python", "frame")},
                      "begin": lambda m: output.begin(), "render": lambda m: output.render(), "finish": lambda m: output.finish()}
        with open(CONFIG["requests"], encoding="utf8") as requests, open(CONFIG["answers"], "w", encoding="utf8") as answers:
            for line in requests:
                m = json.loads(line)
                for old in m.get("free", ()):
                    self.objects.pop(old, None)
                try:
                    answer = {"v": self.encode(operations[m["op"]](m))}
                except Exception as e:
                    answer = {"error": describe(e, "<python>")}
                try:
                    answers.write(json.dumps(answer) + "\n")
                    answers.flush()
                except BrokenPipeError:
                    return


def describe(error, file):
    """The error in one line, with the line of the user's code it comes from."""
    lines = [f.lineno for f in traceback.extract_tb(error.__traceback__) if f.filename == file]
    if isinstance(error, SyntaxError) and error.filename == file:
        lines = [error.lineno]
        error = SyntaxError(error.msg)
    text = f"{type(error).__name__}: {str(error).strip()}"
    return f"{text} ({file} line {lines[-1]})" if lines else text


def files():
    """Every file the .blend reads. Blender names only the first image of a sequence, and a pattern for the tiles of a texture."""
    found = set(bpy.utils.blend_paths(absolute=True, packed=False))
    for group in (bpy.data.images, bpy.data.movieclips, bpy.data.volumes):
        for o in group:
            tiled, packed = getattr(o, "source", "") == "TILED", getattr(o, "packed_file", None)
            if packed or not (tiled or getattr(o, "source", "") == "SEQUENCE" or getattr(o, "is_sequence", False)):
                continue
            path = os.path.normpath(bpy.path.abspath(o.filepath, library=o.library))
            folder, name = os.path.split(path)
            if tiled:
                pattern = re.escape(name).replace("<UDIM>", r"\d{4}").replace("<UVTILE>", r"u\d+_v\d+")
            else:
                pattern = numbered(name)
            if os.path.isdir(folder):
                found.update(os.path.join(folder, f) for f in os.listdir(folder) if re.fullmatch(pattern, f))
    return sorted(f for f in found if "<UDIM>" not in f and "<UVTILE>" not in f)


def numbered(name):
    """The pattern of a sequence's file names: any number in the place of the last one."""
    before, number, after = re.fullmatch(r"(.*?)(\d*)(\D*)", name, re.S).groups()
    return re.escape(before) + (r"\d+" if number else "") + re.escape(after)


def info():
    """Length, rate and other files of a .blend file."""
    scene = bpy.context.scene
    return {"first": scene.frame_start, "last": scene.frame_end, "fps": scene.render.fps, "base": scene.render.fps_base,
            "files": files()}


def main():
    mode, output = CONFIG["mode"], Output()
    if mode in ("blend", "info"):
        bpy.ops.wm.open_mainfile(filepath=CONFIG["file"], load_ui=False, use_scripts=False)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    if mode == "info":
        with open(CONFIG["info"], "w", encoding="utf8") as f:
            json.dump(info(), f)
        return
    output.prepare()
    if mode == "scene":
        Bridge(output).serve()
        return
    if mode == "python":
        files = dict(CONFIG["assets"])

        def asset(path):
            if path not in files:
                raise FileNotFoundError(f'asset "{path}" is not in the public folder')
            return files[path]

        stage = types.ModuleType("meltor")
        stage.__dict__.update({k: CONFIG[k] for k in ("width", "height", "frames", "duration", "props")}, fps=CONFIG["fps"][0] / CONFIG["fps"][1], asset=asset)
        sys.modules["meltor"] = stage
        sys.path.insert(0, os.path.dirname(CONFIG["file"]))
        runpy.run_path(CONFIG["file"], run_name="__main__")
    output.all()


try:
    main()
except Exception as e:
    with open(os.path.join(CONFIG["temp"], "error"), "w", encoding="utf8") as f:
        f.write(describe(e, CONFIG.get("file", "")))
    traceback.print_exc()
    sys.exit(1)
