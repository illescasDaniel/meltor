"""The Python side without its models or a graphics card, on generated media. Run by worker.test.ts: python worker.py <ffmpeg> <empty folder>"""
import os
import subprocess
import sys
import unittest
from fractions import Fraction

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "../python"))
import meltor_talking_head as m

FFMPEG, DIR = sys.argv[1:3]


def ffmpeg(*args):
    return subprocess.run([FFMPEG, "-nostdin", "-v", "error", "-y", *args], check=True, stdout=subprocess.PIPE).stdout


def ramp(name, rate, seconds, *encode):
    """A film whose grey says the time: 35 levels a second."""
    path = os.path.join(DIR, name)
    ffmpeg("-f", "lavfi", "-i", f"color=black:s=192x160:r={rate}:d={seconds},format=gray,geq=lum='16+floor(T*35)',format=yuv420p", "-c:v", "ffv1", *encode, path)
    return path


class Order(unittest.TestCase):
    def test_back_and_forth(self):
        self.assertEqual(m.back_and_forth(4, 9), [0, 1, 2, 3, 2, 1, 0, 1, 2])
        self.assertEqual(m.back_and_forth(1, 3), [0, 0, 0])

    def test_windows_are_the_order_in_pieces(self):
        for lengths in ([400], [30], [100, 7, 60], [1], [90, 1]):
            places = [(t, i) for t, n in enumerate(lengths) for i in range(n)]
            order = [places[i] for i in m.back_and_forth(len(places), 700)]
            got = []
            for t, a, b, first, frames in m.windows(order, lengths, 77, 5):
                self.assertEqual(len(frames), 77)
                self.assertTrue(all(0 <= i < lengths[t] for i in frames) and max(abs(np.diff(frames)), default=0) <= 1)
                got += [(t, i) for i in frames[5:5 + min(72, b - a - first)]]
            self.assertEqual(got, order)


class Takes(unittest.TestCase):
    def test_frames_are_the_same_wherever_a_part_starts(self):
        for name, rate in (("a.mkv", "30000/1001"), ("b.mkv", "60"), ("c.mkv", "25")):
            take = m.Take(FFMPEG, ramp(name, rate, 6), 0.52, 5, 192, 160, "bt709", False, False)
            all_ = [int(f[80, 96, 0]) for f in take.pipe(0, 120, (192, 160))]
            wanted = [16 + (0.52 + i / 25) * 35 for i in range(120)]
            self.assertLess(np.abs(np.array(all_) - wanted).max(), 2)
            for a in (0, 1, 13, 70):
                self.assertEqual([int(f[80, 96, 0]) for f in take.pipe(a, 20, (192, 160))], all_[a:a + 20])
            self.assertEqual([int(f[80, 96, 0]) for f in take.read([5, 4, 3, 4], (192, 160))], [all_[i] for i in (5, 4, 3, 4)])

    def test_past_the_end(self):
        take = m.Take(FFMPEG, ramp("d.mkv", "25", 2), 0, 2, 192, 160, "bt709", False, False)
        self.assertEqual(len(list(take.pipe(40, 12, (192, 160)))), 12)  # two more than there are
        with self.assertRaisesRegex(SystemExit, "d.mkv: no picture at"):
            list(take.pipe(40, 40, (192, 160)))


class Faces(unittest.TestCase):
    take = m.Take("", "/x/me.mp4", 10, 4, 100, 100, "bt709", False, False)

    def test_messages_have_the_time(self):
        face = np.zeros((478, 2))
        with self.assertRaisesRegex(SystemExit, "me.mp4: no face between 11.0 s and 12.0 s"):
            m.check_faces(self.take, [face] * 25 + [None] * 25 + [face] * 50, [False] * 100)
        with self.assertRaisesRegex(SystemExit, "me.mp4: a second face between 10.4 s and 10.8 s"):
            m.check_faces(self.take, [face] * 100, [10 <= i < 20 for i in range(100)])
        with self.assertRaisesRegex(SystemExit, "no face"):
            m.check_faces(self.take, [None] * 3, [False] * 3)

    def test_short_gaps_are_filled(self):
        points = m.check_faces(self.take, [np.full((478, 2), 1.0), None, None, np.full((478, 2), 4.0)], [False, True, False, False])
        self.assertEqual(points[:, 0, 0].tolist(), [1, 2, 3, 4])

    def test_view(self):
        take = m.Take("", "x", 0, 4, 1920, 1080, "bt709", False, False)
        face = np.array([[[1000, 300], [1200, 500]]], float)
        self.assertEqual(m.view(take, face, 1280, 720, 1), (0, 0, 1920, 1080))
        x, y, w, h = m.view(take, face, 720, 1280, 1)
        self.assertEqual((y, w, h), (0, 608, 1080))
        self.assertAlmostEqual(x + w / 2, 1100, delta=2)
        self.assertEqual(m.view(take, face, 1280, 720, 2)[2:], (960, 540))


class Colour(unittest.TestCase):
    """White at 203 nits, as Meltor converts SDR. Greys are the same as zscale's; its saturated colours differ, because it takes each channel by itself."""
    def setUp(self):
        import torch
        self.torch = torch
        g = np.stack(np.meshgrid(*[np.linspace(0.02, 1, 9)] * 3), -1).reshape(27, 27, 3).astype(np.float32)
        self.rgb = g

    def zscale(self, x, options):
        planes = x[..., [1, 2, 0]].transpose(2, 0, 1).astype("<f4")
        path = os.path.join(DIR, "x.raw")
        planes.tofile(path)
        out = ffmpeg("-f", "rawvideo", "-pix_fmt", "gbrpf32le", "-s", "27x27", "-i", path, "-vf", f"zscale=min=gbr:m=gbr:rin=pc:r=pc:npl=203:{options},format=gbrpf32le", "-f", "rawvideo", "-")
        return np.frombuffer(out, "<f4").reshape(3, 27, 27)[[2, 0, 1]].transpose(1, 2, 0)

    def ours(self, f, x, **k):
        return f(self.torch.from_numpy(x).permute(2, 0, 1), **k).permute(1, 2, 0).numpy()

    def test_to_hlg(self):
        self.rgb[:] = self.rgb[..., :1]
        wanted = self.zscale(self.rgb, "tin=bt709:pin=bt709:t=arib-std-b67:p=bt2020")
        self.assertLess(np.abs(self.ours(m.sdr_to_hlg, self.rgb) - wanted).max(), 0.004)

    def test_there_and_back(self):
        hlg = self.ours(m.sdr_to_hlg, self.rgb)
        self.assertLess(np.abs(self.ours(m.hlg_to_sdr, hlg) - self.rgb).max(), 0.004)

    def test_highlights_fade_into_white(self):
        grey = np.linspace(0.02, 1, 27 * 27, dtype=np.float32).reshape(27, 27, 1).repeat(3, 2)
        soft, hard = self.ours(m.hlg_to_sdr, grey, soft=True)[..., 0].ravel(), self.ours(m.hlg_to_sdr, grey)[..., 0].ravel()
        self.assertTrue((np.diff(soft) > -1e-5).all() and soft.max() <= 1)
        self.assertLess(np.abs(soft - hard)[hard < 0.8].max(), 0.001)
        self.assertGreater((np.diff(soft) > 1e-5).sum(), (np.diff(hard) > 1e-5).sum())


class Rate(unittest.TestCase):
    def frames(self, fps, count, came, cut=None):
        """What the file has, when each frame's level is its number and RIFE's is the place between the two."""
        import torch

        class Between:
            def between(self, a, b, t):
                return a * (1 - t) + b * t
        out = os.path.join(DIR, "film.mkv")
        film = m.Film({"ffmpeg": FFMPEG, "width": 32, "height": 32, "fps": fps, "frames": count, "encode": ["-c:v", "ffv1"], "out": out}, Between())
        for i in range(came):
            film.add(torch.full((3, 32, 32), i / 100), cut=i == cut)
        film.close()
        raw = np.frombuffer(ffmpeg("-i", out, "-pix_fmt", "gbrp12le", "-f", "rawvideo", "-"), "<u2").reshape(-1, 3 * 32 * 32)
        return raw[:, 0] / 40.95

    def test_every_rate(self):
        for fps in ([25, 1], [60, 1], [30000, 1001], [24, 1], [50, 1]):
            count = int(2 * Fraction(*fps))
            got = self.frames(fps, count, 51)
            self.assertEqual(len(got), count)
            self.assertLess(np.abs(got - np.minimum(np.arange(count) * 25 / float(Fraction(*fps)), 50)).max(), 0.02)

    def test_nothing_between_two_takes(self):
        got = self.frames([50, 1], 20, 11, cut=5)
        self.assertLess(np.abs(got[8:12] - [4, 4, 5, 5.5]).max(), 0.02)


if __name__ == "__main__":
    unittest.main(argv=sys.argv[:1])
