"""RIFE 4.6 (https://github.com/hzwer/Practical-RIFE) from the files of rife-ncnn-vulkan (https://github.com/nihui/rife-ncnn-vulkan):
the pictures between two frames. This runs ncnn's description of the network with PyTorch."""
import struct

import numpy as np
import torch
import torch.nn.functional as F


def _numbers(text):
    out = {}
    for t in text:
        k, v = t.split("=", 1)
        number = lambda x: float(x) if "." in x or "e" in x else int(x)
        k = int(k)
        out[-k - 23300 if k <= -23300 else k] = [number(x) for x in v.split(",")[1:]] if k <= -23300 else number(v)
    return out


def warp(picture, flow):
    """Each pixel from where it was."""
    _, _, h, w = picture.shape  # 32 bits: with 16 a place near 2000 is off by a pixel
    y, x = torch.arange(h, device=flow.device, dtype=torch.float32)[None, :, None], torch.arange(w, device=flow.device, dtype=torch.float32)[None, None]
    grid = torch.stack([(x + flow[:, 0].float()) * (2 / max(w - 1, 1)) - 1, (y + flow[:, 1].float()) * (2 / max(h - 1, 1)) - 1], -1)
    return F.grid_sample(picture.float(), grid, mode="bilinear", padding_mode="border", align_corners=True).to(picture.dtype)


class Rife:
    def __init__(self, param, weights, device="cuda", dtype=torch.float16):
        self.device, self.dtype, self.layers = device, dtype, []
        with open(param) as f:
            lines = f.read().split("\n")[2:]
        for line in filter(str.strip, lines):
            kind, _, a, b, *rest = line.split()
            a, b = int(a), int(b)
            self.layers.append({"kind": kind, "in": rest[:a], "out": rest[a:a + b], **_numbers(rest[a + b:])})
        self._read(weights)
        made = {name: layer for layer in self.layers for name in layer["out"]}

        def source(name):
            return source(made[name]["in"][0]) if made[name]["kind"] == "Split" else name
        # The last two warps make the picture: this uses their flow, and the mask, for warps in the full size.
        self.flow = source(made[[x for x in self.layers if x["kind"] == "rife.Warp"][-1]["in"][1]]["in"][0])
        self.mask = [x for x in self.layers if x["kind"] == "Sigmoid"][-1]["in"][0]
        del self.layers[1 + max(i for i, x in enumerate(self.layers) if self.flow in x["out"] or self.mask in x["out"]):]
        self.last = {name: i for i, x in enumerate(self.layers) for name in x["in"]}

    def _read(self, path):
        with open(path, "rb") as f:
            data = f.read()
        at = 0

        def take(n, kind=np.float32):
            nonlocal at
            a = np.frombuffer(data, kind, n, at)
            at += -(-a.nbytes // 4) * 4
            return a.astype(np.float32)
        put = lambda a: torch.from_numpy(a.copy()).to(self.device, self.dtype)
        for x in self.layers:
            if x["kind"] in ("Convolution", "Deconvolution"):
                half = struct.unpack_from("<I", data, at)[0] == 0x01306B47
                at += 4
                w = take(x[6], np.float16 if half else np.float32).reshape(x[0], -1, x[1], x[1])
                x["w"], x["b"] = put(w.transpose(1, 0, 2, 3) if x["kind"] == "Deconvolution" else w), put(take(x[0])) if x.get(5) else None
        if at != len(data):
            raise ValueError("the files of RIFE don't fit together")

    def _layer(self, x, of):
        kind, a = x["kind"], of[0] if of else None
        if kind in ("Convolution", "Deconvolution"):
            y = F.conv2d(a, x["w"], x["b"], x.get(3, 1), x.get(4, 0), x.get(2, 1)) if kind == "Convolution" else F.conv_transpose2d(a, x["w"], x["b"], x.get(3, 1), x.get(4, 0), x.get(18, 0))
            return F.leaky_relu(y, x[10][0]) if x.get(9) == 2 else y
        if kind == "ReLU":
            return F.leaky_relu(a, x.get(0, 0.0))
        if kind == "Sigmoid":
            return torch.sigmoid(a)
        if kind == "Interp":
            return a if x.get(1, 1.0) == x.get(2, 1.0) == 1 else F.interpolate(a, scale_factor=(x.get(1, 1.0), x.get(2, 1.0)), mode="bilinear", align_corners=False)
        if kind == "PixelShuffle":
            return F.pixel_shuffle(a, x[0])
        if kind == "Concat":
            return torch.cat(of, 1)
        if kind == "Crop":
            for start, end, axis in zip(x[9], x[10], x[11]):
                a = a.narrow(axis + 1, start, min(end, a.shape[axis + 1]) - start)
            return a
        if kind == "BinaryOp":
            b, op = x.get(2, 0.0) if x.get(1) else of[1], x.get(0, 0)
            return a + b if op == 0 else a - b if op == 1 else a * b if op == 2 else a / b if op == 3 else b - a if op == 7 else b / a
        if kind == "Eltwise":
            return sum(c * v for c, v in zip(x.get(1, [1.0] * len(of)), of))
        if kind == "rife.Warp":
            return warp(a, of[1])
        raise ValueError(f"RIFE: unknown layer {kind}")

    def between(self, a, b, t, size=540):
        """The picture at `t` (0 to 1) between two of [3, height, width]. The movement is looked for in a picture at most `size` high."""
        _, h, w = a.shape
        scale = min(1, size / h)
        mh, mw = round(h * scale), round(w * scale)
        small = lambda x: F.pad(F.interpolate(x[None].float(), (mh, mw), mode="area") if scale < 1 else x[None].float(), (0, -mw % 64, 0, -mh % 64), mode="replicate").to(self.dtype)
        have = {"in0": small(a), "in1": small(b)}
        have["in2"] = torch.full_like(have["in0"][:, :1], t)
        for i, x in enumerate(self.layers):
            if x["kind"] == "Input":
                continue
            of = [have[k] for k in x["in"]]
            if x["kind"] == "Split":
                have.update((k, of[0]) for k in x["out"])
            else:
                have[x["out"][0]] = self._layer(x, of)
            for k in set(x["in"]):
                if self.last[k] == i and k not in (self.flow, self.mask):
                    del have[k]
        large = lambda x: F.interpolate(x[..., :mh, :mw].float(), (h, w), mode="bilinear", align_corners=False) if scale < 1 else x[..., :mh, :mw].float()
        flow, mask = large(have[self.flow]), torch.sigmoid(large(have[self.mask]))
        flow = flow * torch.tensor([w / mw, h / mh] * 2, device=flow.device).view(1, 4, 1, 1)
        return (warp(a[None], flow[:, :2]) * mask + warp(b[None], flow[:, 2:4]) * (1 - mask))[0]
