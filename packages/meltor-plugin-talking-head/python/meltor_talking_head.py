"""Draws the clips of a job file: a real take of a person, whose mouth says another sound. One JSON object per line goes to stdout.

Everything runs as a stream, so a long clip needs no more memory than a short one:
take (25 fps) → square around the face → TBDub, in windows of 72 frames → back into the frame → RIFE → FFmpeg.
"""
import json
import os
import queue
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction

import cv2
import numpy as np

FPS = 25                    # of TBDub
FACE = 512
GPU, RAM = 5.4, 9.5         # GiB that have to be free


def tell(**what):
    print(json.dumps(what), flush=True)


def back_and_forth(n, length):
    """Numbers of n frames, forwards and backwards, until there are enough."""
    period = max(1, 2 * (n - 1))
    return [i % period if i % period < n else period - i % period for i in range(length)]


def windows(order, lengths, size, before):
    """What to draw, from `order`, a list of (take, frame): (take, from, to, first, frames) for each window. `from` and `to` are the time
    the take is on without a cut, `first` is the window's first new frame in it. The window also has `before` frames of the one before."""
    out, a = [], 0
    while a < len(order):
        t, first = order[a]
        b = next((i for i in range(a, len(order)) if order[i][0] != t), len(order))
        n = lengths[t]
        period = max(1, 2 * (n - 1))
        begin = first if b - a < 2 or order[a + 1][1] > first else period - first
        place = [(begin + max(0, k)) % period for k in range(-before, b - a + size)]
        place = [i if i < n else period - i for i in place]
        out += [(t, a, b, c, place[c:c + size]) for c in range(0, b - a, size - before)]
        a = b
    return out


class Take:
    """Part of a video, as frames at 25 fps."""
    def __init__(self, ffmpeg, path, start, duration, width, height, matrix, full, hlg):
        self.ffmpeg, self.path, self.start, self.frames = ffmpeg, path, start, max(1, int(duration * FPS + 0.01))
        self.width, self.height, self.matrix, self.full, self.hlg = width, height, matrix, full, hlg
        self.view = (0, 0, width, height)
        self.kind, self.most = (np.uint16, 4095) if hlg else (np.uint8, 255)

    @property
    def name(self):
        return os.path.basename(self.path)

    def pipe(self, a, count, size, view=None):
        """Frames a, a + 1, ... as [height, width, RGB]."""
        (w, h), (x, y, vw, vh), at = size, view or (0, 0, self.width, self.height), self.start + a / FPS
        vf = f"fps={FPS}:start_time={at:.6f}:round=near,crop={vw}:{vh}:{x}:{y}:exact=1,setparams=colorspace={self.matrix}:range={'pc' if self.full else 'tv'}"
        vf += f":color_primaries={'bt2020:color_trc=arib-std-b67' if self.hlg else 'bt709:color_trc=bt709'},zscale=w={w}:h={h}:f=lanczos:m=gbr:r=pc:d=ordered,format={'gbrp12le' if self.hlg else 'gbrp'}"
        # By the file's own times, a second early: the same frame comes out wherever a part starts.
        p = subprocess.Popen([self.ffmpeg, "-nostdin", "-v", "error", "-copyts", "-start_at_zero", "-ss", f"{max(0, at - 1):.6f}", "-i", self.path, "-map", "0:v:0", "-vf", vf,
                              "-frames:v", str(count), "-fps_mode", "passthrough", "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        said = []
        threading.Thread(target=lambda: said.append(p.stderr.read()), daemon=True).start()
        n, last = w * h * 3 * self.kind().nbytes, None
        try:
            for i in range(count):
                b = p.stdout.read(n)
                if len(b) < n:
                    if last is None or count - i > 3:  # the length of a file is often a frame or two off
                        p.wait()
                        raise SystemExit(f"{self.name}: no picture at {at + i / FPS:.2f} s. {b''.join(said).decode(errors='replace').strip()[-300:]}")
                else:
                    last = np.frombuffer(b, self.kind).reshape(3, h, w)[[2, 0, 1]].transpose(1, 2, 0)
                yield last
        finally:
            p.kill()
            p.wait()
            p.stdout.close()

    def read(self, numbers, size):
        a, b = min(numbers), max(numbers)
        frames = [np.ascontiguousarray(f) for f in self.pipe(a, b - a + 1, size, self.view)]
        return [frames[i - a] for i in numbers]


# HLG (BT.2020) and SDR (Rec.709, white at 203 nits, as in Meltor). Tensors of [..., 3, height, width] from 0 to 1.

A, B, C = 0.17883277, 0.28466892, 0.55991073
TO_709 = [[1.660491, -0.587641, -0.072850], [-0.124550, 1.132900, -0.008349], [-0.018151, -0.100579, 1.118730]]
TO_2020 = [[0.627404, 0.329283, 0.043313], [0.069097, 0.919540, 0.011362], [0.016391, 0.088013, 0.895595]]


def _mix(x, matrix):
    import torch
    return torch.einsum("ij,...jhw->...ihw", torch.tensor(matrix, dtype=x.dtype, device=x.device), x)


def _light(x):
    return (x * x.new_tensor([0.2627, 0.6780, 0.0593])[:, None, None]).sum(-3, keepdim=True).clamp(min=1e-9)


def hlg_to_sdr(x, soft=False):
    """`soft`: what is brighter than white fades into it instead of being cut off."""
    import torch
    scene = torch.where(x <= 0.5, x * x / 3, (torch.exp((x - C) / A) + B) / 12)
    y = _mix(scene * _light(scene) ** 0.2 * (1000 / 203), TO_709).clamp(min=0)
    if soft:
        top, knee = y.amax(-3, keepdim=True).clamp(min=1e-9), 0.7
        y = y * torch.where(top > knee, (knee + (1 - knee) * (1 - torch.exp((knee - top) / (1 - knee)))) / top, 1)
    return y.clamp(0, 1) ** (1 / 2.4)


def sdr_to_hlg(x):
    import torch
    nits = _mix(x.clamp(0, 1) ** 2.4, TO_2020) * (203 / 1000)
    scene = (nits * _light(nits) ** (-1 / 6)).clamp(0, 1)
    return torch.where(scene <= 1 / 12, (3 * scene).sqrt(), A * torch.log((12 * scene - B).clamp(min=1e-9)) + C)


def clock(seconds):
    return f"{seconds:.1f} s"


def runs(flags, least):
    """[from, to) of every run of at least `least` true values."""
    edges = np.flatnonzero(np.diff(np.concatenate([[0], np.asarray(flags, int), [0]])))
    return [(a, b) for a, b in zip(edges[::2], edges[1::2]) if b - a >= least]


def check_faces(take, points, second):
    """Every frame's points, or an error that says where there is no face, or another one. A miss of up to half a second is filled in."""
    lost, crowd = runs([p is None for p in points], FPS // 2), runs(second, 5)
    if lost or all(p is None for p in points):
        a, b = (lost or [(0, len(points))])[0]
        raise SystemExit(f"{take.name}: no face between {clock(take.start + a / FPS)} and {clock(take.start + b / FPS)}. It needs one face towards the camera all the time: use `from` and `duration` to leave that part out")
    if crowd:
        a, b = crowd[0]
        raise SystemExit(f"{take.name}: a second face between {clock(take.start + a / FPS)} and {clock(take.start + b / FPS)}. It needs a take with one person: use `from` and `duration` to leave that part out")
    good = np.array([i for i, p in enumerate(points) if p is not None])
    flat = np.stack([points[i] for i in good]).reshape(len(good), -1)
    return np.stack([np.interp(np.arange(len(points)), good, column) for column in flat.T], 1).reshape(len(points), -1, 2)


def find_faces(take, count, models):
    """478 points of the face for the first `count` frames, in pixels of the take."""
    from mediapipe import Image, ImageFormat
    from mediapipe.tasks.python import BaseOptions, vision
    k = min(1, 1280 / max(take.width, take.height))
    size, small = (round(take.width * k), round(take.height * k)), min(1, 960 / max(take.width * k, take.height * k))
    local, open_ = threading.local(), []

    def tools():
        if not hasattr(local, "tools"):
            on = lambda f: BaseOptions(model_asset_path=models[f], delegate=BaseOptions.Delegate.CPU)
            local.tools = (vision.FaceDetector.create_from_options(vision.FaceDetectorOptions(base_options=on("detector"), min_detection_confidence=0.4)),
                           vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=on("landmarks"), num_faces=1)))
            open_.extend(local.tools)
        return local.tools

    def look(frame):
        detector, landmarks = tools()
        if take.hlg:
            frame = (frame >> 4).astype(np.uint8)
        frame = np.ascontiguousarray(frame)
        picture = lambda x: Image(image_format=ImageFormat.SRGB, data=x)
        faces = [d.bounding_box for d in detector.detect(picture(cv2.resize(frame, None, fx=small, fy=small, interpolation=cv2.INTER_AREA))).detections]
        faces = sorted(((max(b.width, b.height) / small, (b.origin_x + b.width / 2) / small, (b.origin_y + b.height / 2) / small) for b in faces), reverse=True)
        if not faces:
            return None, False
        side, x, y = faces[0]
        two = any(s > side * 0.4 and max(abs(x - u), abs(y - v)) > side * 0.6 for s, u, v in faces[1:])
        side *= 1.7
        m = np.array([[side / FACE, 0, x - side / 2], [0, side / FACE, y - side / 2]], np.float32)
        found = landmarks.detect(picture(cv2.warpAffine(frame, m, (FACE, FACE), flags=cv2.INTER_AREA | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE))).face_landmarks
        return (np.array([[(q.x * side + x - side / 2) / k, (q.y * side + y - side / 2) / k] for q in found[0]]), two) if found else (None, two)

    with ThreadPoolExecutor(6) as pool:
        waiting, out = [], []
        for frame in take.pipe(0, count, size):
            waiting.append(pool.submit(look, frame))
            if len(waiting) > 24:
                out.append(waiting.pop(0).result())
        out += [w.result() for w in waiting]
    for t in open_:
        t.close()
    return check_faces(take, [p for p, _ in out], [two for _, two in out])


def view(take, points, width, height, zoom):
    """The part of the take that is shown: as large as it can be, with the face in the middle, a little above it."""
    k = min(take.width / width, take.height / height) / zoom
    even = lambda n: int(n) // 2 * 2
    w, h = even(min(take.width, round(width * k))), even(min(take.height, round(height * k)))
    x, y = np.median((points.min(1) + points.max(1)) / 2, 0)
    return (even(np.clip(x - w / 2, 0, take.width - w)), even(np.clip(y - h * 0.45, 0, take.height - h)), w, h)


def alike(new, old):
    """The colours of `new` as those of `old`. Both are 8-bit RGB; the result is from 0 to 1."""
    lab = lambda x: cv2.cvtColor(x.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)
    a, b = lab(new), lab(old)
    a = (a - a.mean((0, 1))) * (b.std((0, 1)) / np.maximum(a.std((0, 1)), 1e-3)) + b.mean((0, 1))
    return cv2.cvtColor(a.astype(np.float32), cv2.COLOR_LAB2RGB).clip(0, 1)


def soft_edge():
    k = np.zeros((FACE, FACE), np.float32)
    k[40:-40, 40:-40] = 1
    return cv2.GaussianBlur(k, (0, 0), 12)


class Film:
    """Takes the frames at 25 fps and writes the clip at its own rate."""
    def __init__(self, job, rife):
        self.job, self.rife, self.fps = job, rife, Fraction(*job["fps"])
        self.n = self.k = 0                       # frames that came, frames that were written
        self.before = None
        self.pipe = subprocess.Popen([job["ffmpeg"], "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gbrp12le", "-s", f"{job['width']}x{job['height']}", "-r", f"{self.fps}", "-i", "-", *job["encode"], job["out"]], stdin=subprocess.PIPE)
        self.queue, self.failed = queue.Queue(8), False
        self.thread = threading.Thread(target=self._write, daemon=True)
        self.thread.start()

    def _write(self):
        while (frame := self.queue.get()) is not None:
            try:
                if not self.failed:
                    self.pipe.stdin.write(frame.numpy().tobytes())
            except BrokenPipeError:
                self.failed = True

    def _put(self, frame):
        import torch
        if self.failed:
            raise SystemExit("FFmpeg stopped while it wrote the clip")
        self.queue.put((frame[[1, 2, 0]].clamp(0, 1) * 4095).round().to(torch.int16).cpu())
        self.k += 1

    def add(self, frame, cut):
        """`frame`: [3, height, width] from 0 to 1. `cut`: another take starts here, so nothing is drawn between the two."""
        while self.k < self.job["frames"]:
            at = self.k * FPS / self.fps - self.n  # 0: this frame; -1: the one before
            if at > 0:
                break
            self._put(frame if at == 0 else self.before if cut else self.rife.between(self.before, frame, float(at + 1)))
        self.before, self.n = frame, self.n + 1

    def close(self):
        while self.k < self.job["frames"]:
            self._put(self.before)
        self.queue.put(None)
        self.thread.join()
        self.pipe.stdin.close()
        if self.pipe.wait() or self.failed:
            raise SystemExit("FFmpeg could not write the clip")


def memory():
    """GiB of RAM that are free, also in the group of processes Meltor may have put this one into."""
    with open("/proc/meminfo") as f:
        free = [int(line.split()[1]) / 2**20 for line in f if line.startswith("MemAvailable")][0]
    try:
        with open("/proc/self/cgroup") as f:
            here = "/sys/fs/cgroup" + f.read().strip().rpartition("::")[2]
        read = lambda name: open(f"{here}/{name}").read().strip()
        if read("memory.max") != "max":
            cache = [int(line.split()[1]) for line in read("memory.stat").split("\n") if line.startswith("file ")][0]
            free = min(free, (int(read("memory.max")) - int(read("memory.current")) + cache) / 2**30)
    except (OSError, ValueError, IndexError):
        pass
    return free


def sound_of(job):
    s = job["sound"]
    r = subprocess.run([job["ffmpeg"], "-nostdin", "-v", "error", "-i", s["path"], "-map", "0:a:0", "-af", f"aresample=16000:async=1:first_pts=0,atrim=start={s['from']},asetpts=PTS-STARTPTS", "-t", f"{s['duration']:.6f}", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True)
    if r.returncode or not r.stdout:
        raise SystemExit(f"{os.path.basename(s['path'])}: its sound could not be read. {r.stderr.decode(errors='replace').strip()[-300:]}")
    x = np.frombuffer(r.stdout, np.float32)
    x = (x - x.mean()) / np.sqrt(x.var() + 1e-7)  # HuBERT's way, without the silence around it
    return np.concatenate([np.zeros(round(s["before"] * 16000), np.float32), x])


def main(job):
    import torch
    began, models, size = time.time(), job["models"], (job["width"], job["height"])
    if not torch.cuda.is_available():
        raise SystemExit("it needs an NVIDIA graphics card, and there is none to use")
    free = torch.cuda.mem_get_info()[0] / 2**30
    if free < GPU:
        raise SystemExit(f"it needs {GPU} GiB of free graphics memory and {free:.1f} are free. Close programs that use the graphics card")
    if memory() < RAM:
        raise SystemExit(f"it needs {RAM:.0f} GiB of free RAM and {memory():.1f} are free. Close other programs, or give Meltor more with --memory-max")
    torch.set_grad_enabled(False)

    takes = [Take(job["ffmpeg"], **t) for t in job["takes"]]
    need = int((job["frames"] - 1) * FPS / Fraction(*job["fps"])) + 2
    places = [(t, i) for t, take in enumerate(takes) for i in range(take.frames)]
    order = [places[i] for i in back_and_forth(len(places), need)]
    import tbdub
    boxes = {}
    for t in sorted({t for t, _ in order}):
        take = takes[t]
        points = find_faces(take, min(take.frames, max(i for u, i in order if u == t) + 1 + tbdub.STRIDE), models)  # the last window looks further
        take.frames = len(points)
        x, y, w, h = take.view = view(take, points, *size, job["zoom"])
        boxes[t] = tbdub.squares((points - [x, y]) * [size[0] / w, size[1] / h], *size)
        side = int(np.median(boxes[t][:, 2] - boxes[t][:, 0]))
        if side > FACE * 1.4:
            tell(log=f"{take.name}: the face is drawn with {FACE} pixels and shown with {side}, so it will look soft. A smaller height is sharper, and quicker")
        if w < size[0] * 0.8:
            tell(log=f"{take.name}: {w}x{h} pixels of it are enlarged to {size[0]}x{size[1]}")
    seconds = {"faces": time.time() - began}

    from rife import Rife
    from taehv import Decoder, Encoder
    t0, sound = time.time(), sound_of(job)
    end = np.linspace(float(sound[-1]), 0, 161, dtype=np.float32)[1:]  # then silence, so that the mouth closes
    rest = max(0, (need + tbdub.FRAMES) * 16000 // FPS - len(sound) - len(end))
    heard = tbdub.hear(models["hubert"], np.concatenate([sound, end, np.zeros(rest, np.float32)]))
    torch.cuda.empty_cache()
    student, encode, decode = tbdub.Student(models["student"], models["prompt"]), Encoder(models["encoder"]), Decoder(models["decoder"])
    film = Film(job, Rife(models["rife_param"], models["rife_bin"]))
    seconds["load"] = time.time() - t0
    tell(log=f"faces found in {seconds['faces']:.0f} s, model loaded in {seconds['load']:.0f} s")

    edge, native, shown = soft_edge(), job["color"] == "hlg", 0

    def prepare(t, numbers):
        """The frames of a window, and its faces as 8-bit SDR."""
        take, frames, faces = takes[t], takes[t].read(numbers, size), []
        for i, f in zip(numbers, frames):
            x0, y0, x1, y1 = boxes[t][i]
            c = cv2.resize(f[y0:y1, x0:x1], (FACE, FACE), interpolation=cv2.INTER_AREA if x1 - x0 > FACE else cv2.INTER_CUBIC)
            if take.hlg:
                c = (hlg_to_sdr(torch.from_numpy(c.astype(np.float32) / 4095).permute(2, 0, 1), soft=not native) * 255).round().byte().permute(1, 2, 0).numpy()
            faces.append(c)
        return frames, np.stack(faces)

    def paste(t, i, frame, new, old):
        """The drawn face in its frame, on the card, in the colours of the clip."""
        take, (x0, y0, x1, y1) = takes[t], boxes[t][i]
        inside = (x1 - x0, y1 - y0)
        way = cv2.INTER_CUBIC if inside[0] > FACE else cv2.INTER_AREA
        face = torch.from_numpy(cv2.resize(alike(new, old), inside, interpolation=way)).permute(2, 0, 1).cuda()
        k = torch.from_numpy(cv2.resize(edge, inside)).cuda()
        whole = torch.from_numpy(frame.astype(np.float32) / take.most).permute(2, 0, 1).cuda()
        if take.hlg and not native:
            whole = hlg_to_sdr(whole, soft=True)
        elif native:
            face = sdr_to_hlg(face)
        whole[:, y0:y1, x0:x1] = face * k + whole[:, y0:y1, x0:x1] * (1 - k)
        return whole

    t0 = time.time()
    with ThreadPoolExecutor(1) as reader, ThreadPoolExecutor(6) as pool:
        plan = windows(order, [take.frames for take in takes], tbdub.FRAMES, tbdub.MOTION)
        coming = reader.submit(prepare, plan[0][0], plan[0][4])
        for w, (t, a, b, c, numbers) in enumerate(plan):
            frames, faces = coming.result()
            if w + 1 < len(plan):
                coming = reader.submit(prepare, plan[w + 1][0], plan[w + 1][4])
            real = encode(torch.from_numpy(faces).permute(0, 3, 1, 2).float() / 255)
            if c == 0:
                motion = encode(torch.from_numpy(faces[:tbdub.MOTION]).permute(0, 3, 1, 2).float() / 255)
                decode.reset()
            x = student.draw(real, motion, tbdub.moments(heard, a + c - tbdub.MOTION), job["seed"] + w)
            motion = x[:, :, -2:].clone()
            drawn = [(f * 255).round().byte().permute(1, 2, 0).cpu().numpy() for f in decode(x if c == 0 else x[:, :, 2:])][-tbdub.STRIDE:]
            count = min(tbdub.STRIDE, b - a - c)
            m = tbdub.MOTION
            for i, frame in enumerate(pool.map(lambda i: paste(t, numbers[m + i], frames[m + i], drawn[i], faces[m + i]), range(count))):
                film.add(frame, cut=i == 0 and c == 0 and a > 0)
            done = (a + c + count) / need
            if int(done * 10) > shown:
                shown = int(done * 10)
                tell(log=f"{shown * 10} % drawn")
    film.close()
    seconds["draw"] = time.time() - t0
    import resource
    tell(done={k: round(v, 1) for k, v in seconds.items()}, ram=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 2**20, 2), gpu=round(torch.cuda.max_memory_reserved() / 2**30, 2), windows=len(plan))


if __name__ == "__main__":
    try:
        with open(sys.argv[1]) as f:
            main(json.load(f))
    except SystemExit as e:
        tell(error=str(e.code))
        raise SystemExit(1)
    except Exception as e:
        if type(e).__name__ == "OutOfMemoryError":
            tell(error="the graphics memory was full: another program took some of it meanwhile. Close it and run Meltor again")
            raise SystemExit(1)
        raise
