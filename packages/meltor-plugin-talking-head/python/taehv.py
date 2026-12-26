# SPDX-License-Identifier: MIT
# Adapted from TAEHV (https://github.com/madebyollin/taehv). Copyright (c) 2025 Ollin Boer Bohan
# Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
# files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
# modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
# Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice
# shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY
# OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
# PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
# THE USE OR OTHER DEALINGS IN THE SOFTWARE.
"""The small stand-in for the video autoencoder of Wan 2.2: pictures to latents and back, one frame after another."""
import torch
import torch.nn.functional as F
from torch import nn

conv = lambda a, b, **k: nn.Conv2d(a, b, 3, padding=1, **k)


class Memory(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.conv = nn.Sequential(conv(2 * n, n), nn.ReLU(), conv(n, n), nn.ReLU(), conv(n, n))

    def forward(self, x, past):
        return F.relu(self.conv(torch.cat([x, past], 1)) + x)


class WideMemory(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.conv = nn.Sequential(nn.Conv2d(2 * n, 2 * n, 7, padding=3, groups=2 * n, bias=False), nn.Conv2d(2 * n, 4 * n, 1), nn.ReLU(), nn.Conv2d(4 * n, n, 1, bias=False))

    def forward(self, x, past):
        return self.conv(torch.cat([x, past], 1)) + x


class Join(nn.Module):
    """`times` frames become one."""
    def __init__(self, n, times):
        super().__init__()
        self.times, self.conv = times, nn.Conv2d(n * times, n, 1, bias=False)


class Part(nn.Module):
    """One frame becomes `times`."""
    def __init__(self, n, times):
        super().__init__()
        self.times, self.conv = times, nn.Conv2d(n, n * times, 1, bias=False)


def encoder():
    layers = [conv(12, 64), nn.ReLU()]
    for times in (2, 2, 1):
        layers += [Join(64, times), conv(64, 64, stride=2, bias=False), Memory(64), Memory(64), Memory(64)]
    return nn.Sequential(*layers, conv(64, 48))


def decoder():
    layers = [nn.Conv2d(48, 512, 1, bias=False)]
    for a, b, times in ((512, 256, 1), (256, 128, 2), (128, 64, 2)):
        layers += [WideMemory(a), WideMemory(a), WideMemory(a), conv(a, 4 * b), nn.ReLU(), nn.PixelShuffle(2), Part(b, times)]
    return nn.Sequential(*layers, conv(64, 12))


class Stream:
    """One half of the model, with what it remembers of the frames before."""
    def __init__(self, net, path, prefix, device, dtype):
        from safetensors.torch import load_file
        weights, own = {k.removeprefix(prefix): v for k, v in load_file(path).items() if k.startswith(prefix)}, net.state_dict()
        # The file has the weights for two frames also where one is made: the last one counts.
        net.load_state_dict({k: v[-own[k].shape[0]:] for k, v in weights.items()})
        self.net = net.to(device, dtype).eval()
        self.reset()

    def reset(self):
        self.memory = [None] * len(self.net)

    def feed(self, x, i=0):
        """What comes out for one more frame: nothing, one or several."""
        for i in range(i, len(self.net)):
            m = self.net[i]
            if isinstance(m, (Memory, WideMemory)):
                past, self.memory[i] = self.memory[i], x
                x = m(x, torch.zeros_like(x) if past is None else past)
            elif isinstance(m, Join):
                kept = [*(self.memory[i] or []), x]
                self.memory[i] = kept if len(kept) < m.times else None
                if len(kept) < m.times:
                    return
                x = m.conv(torch.cat(kept, 1))
            elif isinstance(m, Part):
                for y in m.conv(x).chunk(m.times, 1):
                    yield from self.feed(y, i + 1)
                return
            else:
                x = m(x)
        yield x


class Encoder(Stream):
    def __init__(self, path, device="cuda", dtype=torch.bfloat16):
        super().__init__(encoder(), path, "encoder.", device, dtype)
        self.device, self.dtype = device, dtype

    def __call__(self, frames):
        """[time, 3, height, width] from 0 to 1 → [1, 48, latents, height / 16, width / 16]. The last frame fills up the last latent."""
        self.reset()
        n = len(frames)
        out = [y for i in range(n + -n % 4) for y in self.feed(F.pixel_unshuffle(frames[min(i, n - 1)][None].to(self.device).to(self.dtype), 2))]
        return torch.stack(out, 2)


class Decoder(Stream):
    def __init__(self, path, device="cuda", dtype=torch.bfloat16):
        super().__init__(decoder(), path, "decoder.", device, dtype)

    def reset(self):
        super().reset()
        self.skip = 3  # the first latent is one frame, not four

    def __call__(self, latents):
        """The frames of these latents, one by one: [3, height, width] from 0 to 1."""
        for z in latents.unbind(2):
            for y in self.feed(z):
                if self.skip:
                    self.skip -= 1
                else:
                    yield F.pixel_shuffle(y, 2)[0].float().clamp(0, 1)
