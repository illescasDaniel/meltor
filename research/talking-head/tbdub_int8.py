"""tbdub_int8.py <in.safetensors> <out.safetensors>: the weights of the 30 blocks as int8 with one scale per row; the rest stays bfloat16."""
import sys, torch
from safetensors import safe_open
from safetensors.torch import save_file
out = {}
with safe_open(sys.argv[1], "pt") as f:
    for k in f.keys():
        t = f.get_tensor(k)
        if k.startswith("blocks.") and k.endswith("weight") and t.ndim == 2:
            w = t.float(); s = w.abs().amax(1, keepdim=True).clamp_min(1e-12) / 127
            out[k + ".q"] = (w / s).round().clamp(-127, 127).to(torch.int8); out[k + ".s"] = s
        else: out[k] = t.clone()
save_file(out, sys.argv[2])
