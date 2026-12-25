"""Convolutions of a video VAE in horizontal strips: the same numbers, but the work space of a large convolution stays small."""
import torch, torch.nn as nn, torch.nn.functional as F
def in_strips(module, cls=nn.Conv3d, limit=8 << 20):
    """Every convolution of class cls runs in strips when its input has more than limit values."""
    def conv(self, x, weight, bias):
        if self.padding_mode != "zeros" or isinstance(self.padding, str) or x.numel() <= limit: return plain(self, x, weight, bias)
        t, v, h = self.padding; k, s = self.kernel_size[1], self.stride[1]
        if v: x = F.pad(x, (0, 0, v, v))
        rows = (x.shape[3] - k) // s + 1; parts = min(rows, -(-x.numel() // limit)); cut = [rows * i // parts for i in range(parts + 1)]
        return torch.cat([F.conv3d(x[:, :, :, a * s:(b - 1) * s + k], weight, bias, self.stride, (t, 0, h), self.dilation, self.groups) for a, b in zip(cut, cut[1:])], 3)
    plain = nn.Conv3d._conv_forward
    for m in module.modules():
        if isinstance(m, cls): m._conv_forward = conv.__get__(m)
