"""Runs inside Manim (`manim render meltor_manim.py`): takes a scene's frames from Manim and hands them to ffmpeg.

Manim's own files would be lossy, untagged and, with transparency, too dark at the edges. So nothing is written by Manim:
this file asks for the frames directly. Several processes can draw one scene together. Each runs the whole scene, which is
quick, but draws only every n-th frame, which is not, and they take turns to write into one pipe.
"""
import json
import logging
import os
import queue
import random
import shutil
import struct
import sys
import threading
import traceback
import types
from time import perf_counter

with open(os.environ["MELTOR_MANIM_CONFIG"], encoding="utf8") as f:
    CONFIG = json.load(f)
TEMP, MEDIA, FILE = CONFIG["temp"], CONFIG["media"], CONFIG["file"]
opened = set()


def hook(event, args):
    """Python tells about every file it opens: that is how the images and data of a scene are found."""
    if event != "open" or not isinstance(args[0], (str, bytes)):
        return
    path, mode, flags = args
    if isinstance(mode, str) and any(c in mode for c in "wax+") or isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR):
        return
    opened.add(os.path.abspath(os.fsdecode(path)))


if CONFIG["mode"] == "info":
    sys.addaudithook(hook)

import manim  # noqa: E402
import numpy as np  # noqa: E402
from manim import config  # noqa: E402

LIBRARIES = tuple({os.path.join(os.path.realpath(p), "") for p in (sys.prefix, sys.base_prefix, sys.exec_prefix, os.path.dirname(manim.__file__), *(p for p in sys.path if os.path.basename(p) in ("site-packages", "dist-packages")))})
NOT_THE_SCENE = (*LIBRARIES, *(os.path.join(os.path.realpath(p), "") for p in (TEMP, MEDIA, "/proc", "/sys", "/dev", "/etc", "/usr", "/tmp/.X11-unix")))


def own(path):
    """Is this a file of the user's, and not of Python, a library or this plugin?"""
    real = os.path.realpath(path)
    return real != os.path.realpath(__file__) and not real.startswith(NOT_THE_SCENE) and not real.endswith(".pyc") and os.path.isfile(real)


def note(name, line):
    with open(os.path.join(TEMP, name), "a", encoding="utf8") as f:
        f.write(line + "\n")


class Done(BaseException):
    """The still is there: leave the scene."""


class Log(logging.Handler):
    """Manim's warnings, without the frame it draws around them."""

    def __init__(self):
        super().__init__(logging.WARNING)
        self.errors, self.quiet = [], True

    def emit(self, record):
        if self.quiet:
            return
        text = " ".join(record.getMessage().split())
        if record.levelno >= logging.ERROR:
            self.errors.append(text)
        else:
            note("log", f"warning: {text}")


class Printed:
    """What the scene prints, for the user. Only once: the processes that draw say the same again."""

    def __init__(self):
        self.line = ""

    def write(self, text):
        *lines, self.line = (self.line + text).split("\n")
        for line in lines:
            if line:
                note("log", f"[scene] {line}")
        return len(text)

    def flush(self):
        pass


class Pipe:
    """Writes this process's frames when it is their turn. A turn is the number of the next frame, passed on through FIFOs."""

    def __init__(self):
        self.worker, self.workers = CONFIG["worker"], CONFIG["workers"]
        self.turns = [os.open(t, os.O_RDWR) for t in CONFIG["turns"]]
        self.pipe = os.open(CONFIG["pipe"], os.O_RDWR)  # Meltor keeps it open too, so nobody sees its end too early
        try:
            import fcntl
            fcntl.fcntl(self.pipe, 1031, 1 << 20)  # F_SETPIPE_SZ
        except OSError:
            pass
        self.todo, self.error = queue.Queue(2), None
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()
        if self.worker == 0:
            self.give(0)

    def give(self, frame):
        os.write(self.turns[frame % self.workers], struct.pack("q", frame))

    def run(self):
        try:
            while (item := self.todo.get()) is not None:
                frame, repeat, pixels = item
                turn, = struct.unpack("q", os.read(self.turns[self.worker], 8))
                if turn != frame:
                    raise RuntimeError(DIFFERENT)
                for _ in range(repeat):
                    left = memoryview(pixels).cast("B")
                    while left:
                        left = left[os.write(self.pipe, left):]
                if frame % 10 == 0:
                    with open(os.path.join(TEMP, "progress"), "w") as f:
                        f.write(str(frame + repeat))
                self.give(frame + repeat)
        except BaseException as e:
            fail(e)

    def put(self, frame, repeat, pixels):
        self.todo.put((frame, repeat, pixels))

    def close(self):
        self.todo.put(None)
        self.thread.join()


DIFFERENT = "the scene is not the same every time it runs. If it uses the time or something else that changes, give manim() processes: 1"


class Film:
    """Stands between Manim's renderer and its output: decides which frames are drawn, and gets them."""

    def __init__(self, scene):
        self.scene, self.renderer, self.mode = scene, scene.renderer, CONFIG["mode"]
        self.fps = CONFIG["fps"][0] / CONFIG["fps"][1]
        self.frames, self.nominal = 0, 0.0
        self.took = []  # seconds to draw some of the frames, which decides how many processes are worth it
        self.pipe = Pipe() if self.mode == "render" else None
        r = self.renderer
        self.update_static, self.end = r.save_static_frame_data, r.file_writer.end_animation
        r.file_writer.end_animation = self.played
        r.save_static_frame_data, r.render, r.freeze_current_frame = self.static, self.render, self.freeze
        r.file_writer.add_sound = self.sound
        if CONFIG["alpha"]:
            r.camera.overlay_PIL_image = overlay

    def wants(self, count=1):
        if self.mode == "info":
            return False
        if self.mode == "still":
            return self.frames <= CONFIG["frame"] < self.frames + count
        return self.frames % CONFIG["workers"] == CONFIG["worker"]

    def static(self, scene, mobjects):
        """What doesn't move is drawn once per animation, by every process: each has some of its frames, unless it is very short."""
        self.renderer.static_image = None
        return None if self.mode == "info" else self.update_static(scene, mobjects)

    def render(self, scene, time, moving_mobjects=None):
        if self.renderer.skip_animations:
            return
        if self.wants():
            self.renderer.update_frame(scene, moving_mobjects)
            self.put(1)
        elif self.mode == "info" and self.frames % 20 == 0 and sum(self.took) < 1:
            start = perf_counter()
            self.renderer.update_frame(scene, moving_mobjects)
            self.took.append(perf_counter() - start)
        self.add(1)

    def freeze(self, duration):
        """A wait where nothing moves. Manim rounds down here, and up in animations: over a long scene, and at 59.94 fps, that is
        far from the time the scene's code says. So these waits end on the frame that is right for the whole scene."""
        r = self.renderer
        if r.skip_animations:
            return
        count = max(1, round((self.nominal + duration) * self.fps) - self.frames)
        if self.wants(count):
            r.update_frame(self.scene, mobjects=self.scene.moving_mobjects)
            self.put(count)
        self.add(count)

    def add(self, count):
        self.frames += count
        self.renderer.time += count / self.fps

    def played(self, *args, **kwargs):
        """After each play() and wait()."""
        if self.scene.stop_condition is not None:  # wait_until(): its duration is only the longest it may take
            self.nominal = self.frames / self.fps
        elif not self.renderer.skip_animations:
            self.nominal += self.scene.duration
        return self.end(*args, **kwargs)

    def put(self, count):
        pixels = self.renderer.get_frame()
        if pixels.shape != (CONFIG["height"], CONFIG["width"], 4):
            raise RuntimeError(f"the scene changed the size of its picture to {pixels.shape[1]}x{pixels.shape[0]}. Give manim() the width and height instead")
        if CONFIG["alpha"]:
            straight(pixels)
        if self.mode == "still":
            from PIL import Image
            Image.fromarray(pixels if CONFIG["alpha"] else pixels[:, :, :3]).save(CONFIG["still"], compress_level=1)
            raise Done
        self.pipe.put(self.frames, count, np.ascontiguousarray(pixels))

    def sound(self, file, *args, **kwargs):
        if self.mode == "info":
            note("log", f"warning: the clip has no sound. Put {file} on an audio track, {self.renderer.time:.2f} s after the clip's start")


def straight(pixels):
    """Cairo's colours are multiplied by their alpha; video files want them without."""
    alpha = pixels[:, :, 3]
    where = np.nonzero((alpha > 0) & (alpha < 255))
    part = pixels[where].astype(np.uint16)
    a = part[:, 3:]
    part[:, :3] = np.minimum(255, (part[:, :3] * 255 + a // 2) // a)
    pixels[where] = part


def overlay(pixels, image):
    """Manim lays images over the picture as if its colours were not multiplied by alpha. With a background that is the same."""
    box = image.getbbox()
    if not box:
        return
    x0, y0, x1, y1 = box
    new, old = np.asarray(image.crop(box)).astype(np.uint16), pixels[y0:y1, x0:x1]
    a = new[:, :, 3:]
    new[:, :, :3] = (new[:, :, :3] * a + 127) // 255
    old[:] = new + (old * (255 - a) + 127) // 255


def settings():
    """What Meltor decides. Set again after the scene's file was read, which may set them too."""
    config.pixel_width, config.pixel_height = CONFIG["width"], CONFIG["height"]
    n, d = CONFIG["fps"]
    config.frame_rate = n if d == 1 else n / d
    config.media_dir, config.dry_run, config.disable_caching = MEDIA, True, True
    config.text_dir = os.path.join(TEMP, f"texts-{CONFIG['worker']}")  # written again when it is missing: not by two processes at once
    config.progress_bar, config.preview, config.write_all, config.save_sections = "none", False, False, False
    config.from_animation_number, config.upto_animation_number = 0, -1
    if CONFIG["alpha"]:
        config.background_opacity = 0.0


def private_svgs():
    """Manim writes a changed copy next to every SVG it reads, also next to the user's, and deletes it. Several processes would
    delete each other's, so each gets its own copy of the SVG first."""
    find, folder = manim.SVGMobject.get_file_path, os.path.join(TEMP, f"svg-{CONFIG['worker']}")
    os.makedirs(folder, exist_ok=True)

    def get_file_path(self):
        file = find(self)
        return type(file)(shutil.copyfile(file, os.path.join(folder, file.name)))
    manim.SVGMobject.get_file_path = get_file_path


def watch_fonts():
    """register_font() opens the file outside Python, where the hook sees nothing."""
    import manimpango
    register = manimpango.register_font

    def register_font(path, *args, **kwargs):
        opened.add(os.path.abspath(path))
        return register(path, *args, **kwargs)
    manimpango.register_font = register_font


def find_scene(module):
    """The scene class with this name, or the only one the file has."""
    scenes = {k: v for k, v in vars(module).items() if isinstance(v, type) and issubclass(v, manim.Scene) and v.__module__ == module.__name__ and "construct" in dir(v)}
    name = CONFIG.get("scene")
    file = os.path.basename(FILE)
    if name:
        if name not in scenes:
            raise LookupError(f'{file} has no scene "{name}"; it has {", ".join(scenes) or "none"}')
        return scenes[name]
    if len(scenes) != 1:
        raise LookupError(f'{file} has {len(scenes)} scenes ({", ".join(scenes)}): choose one with manim("{file}", {{ scene: "{next(iter(scenes))}" }})' if scenes else f"{file} has no scene: a class made from manim.Scene")
    return next(iter(scenes.values()))


def load():
    import importlib.util
    stage = types.ModuleType("meltor")
    stage.__dict__.update({k: CONFIG[k] for k in ("width", "height", "props")}, fps=CONFIG["fps"][0] / CONFIG["fps"][1])
    sys.modules["meltor"] = stage
    sys.path.insert(0, os.path.dirname(FILE))
    name = os.path.splitext(os.path.basename(FILE))[0]
    if name in sys.modules:  # a scene file called manim.py or random.py
        name = f"scene_{name}"
    spec = importlib.util.spec_from_file_location(name, FILE)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def same_numbers():
    """The same random numbers in every run. Manim seeds the two old generators with config.seed; this is for the rest."""
    if getattr(config, "seed", None) is None:
        config.seed = 0
    random.seed(config.seed)
    np.random.seed(config.seed)
    fresh = np.random.default_rng
    np.random.default_rng = lambda seed=None: fresh(config.seed if seed is None else seed)


def inputs():
    """Every file of the user's that this scene was made from."""
    found = {FILE, *opened, *(getattr(m, "__file__", None) or "" for m in list(sys.modules.values()))}
    found.update(os.path.abspath(p) for p in manim._config.utils.config_file_paths()[1:])
    return sorted({os.path.abspath(f) for f in found if f and own(f)})


def package():
    """A file that changes with Manim's version."""
    from importlib.metadata import files
    return next((str(f.locate()) for f in files("manim") or () if f.name == "METADATA"), manim.__file__)


def main():
    log = Log()
    for name in ("manim", "root"):
        logger = logging.getLogger(None if name == "root" else name)
        logger.handlers[:] = [log] if name == "manim" else []
    try:
        try:
            from manim.renderer.cairo_renderer import CairoRenderer  # noqa: F401
        except ImportError:
            raise RuntimeError(f"Manim {manim.__version__} is not supported: this plugin knows 0.18 to 0.22. Install another one, for example with: uv tool install 'manim<0.30'") from None
        config.renderer = "cairo"
        w, h = CONFIG["width"], CONFIG["height"]
        settings()
        config.frame_width = config.frame_height * w / h  # Manim's rule: the picture is 8 units high
        config.input_file = FILE
        same_numbers()
        private_svgs()
        watch_fonts()
        log.quiet = False
        if CONFIG["mode"] == "info":
            sys.stdout = Printed()
        module = load()
        log.quiet = True
        settings()
        log.quiet = False
        scene = find_scene(module)()
        film = Film(scene)
        try:
            scene.render()
        except Done:
            return
        if CONFIG["mode"] == "info":
            if not film.frames:
                raise RuntimeError(f"the scene {type(scene).__name__} has no length: it calls neither self.play() nor self.wait()")
            with open(CONFIG["info"], "w", encoding="utf8") as f:
                json.dump({"frames": film.frames, "draw": sum(film.took) / max(1, len(film.took)), "files": inputs(), "package": package()}, f)
        elif film.frames != CONFIG["frames"]:
            raise RuntimeError(DIFFERENT)
        if film.pipe:
            film.pipe.close()
    except Exception as e:
        fail(e, log)


def fail(error, log=None):
    """One message for the user, with the line of their code it comes from. The first process that fails writes it."""
    try:
        with open(os.path.join(TEMP, "error"), "x", encoding="utf8") as f:
            f.write(describe(error, log.errors if log else []))
    except FileExistsError:
        pass
    traceback.print_exception(error)
    leave(1)


def describe(error, logged):
    if isinstance(error, SyntaxError) and error.filename and own(error.filename):
        return f"{type(error).__name__}: {error.msg} ({os.path.basename(error.filename)} line {error.lineno})"
    lines = [f"{os.path.basename(f.filename)} line {f.lineno}" for f in traceback.extract_tb(error.__traceback__) if own(f.filename)]
    text = f"{type(error).__name__}: {str(error).strip()}"
    if isinstance(error, (LookupError, RuntimeError)) and not lines:
        text = str(error.args[0]) if error.args else text
    if isinstance(error, FileNotFoundError) and error.filename in ("latex", "pdflatex", "xelatex", "lualatex", "luatex", "dvisvgm"):
        text = f"{error.filename} was not found. MathTex and Tex need LaTeX with dvisvgm: https://docs.manim.community/en/stable/installation.html. Text works without it"
    if logged:
        text += "\n" + "\n".join(f"  {l}" for l in logged[-6:])
    return f"{text} ({lines[-1]})" if lines and not logged else f"{lines[-1]}: {text}" if lines else text


def leave(code):
    """Manim's command would go on: look for a new version, for example."""
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)


main()
leave(0)
