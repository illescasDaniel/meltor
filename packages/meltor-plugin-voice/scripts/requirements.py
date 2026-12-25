"""Writes python/requirements.txt: the packages of the environment this runs in, each with the sha256 of its one wheel.

For newer versions: make an environment by hand, try it, and run this with its Python. `voxcpm` lists more packages than it needs
here (a web page, training, a denoiser), so it goes in with `uv pip install --no-deps`:

    uv venv -p 3.12 env
    uv pip install -p env torch torchaudio transformers einops librosa soundfile safetensors pydantic tqdm huggingface-hub sentencepiece faster-whisper
    uv pip install -p env --no-deps voxcpm
    env/bin/python scripts/requirements.py
"""
import concurrent.futures
import importlib.metadata
import json
import pathlib
import urllib.request

from packaging.tags import sys_tags
from packaging.utils import parse_wheel_filename

RANK = {tag: i for i, tag in reversed(list(enumerate(sys_tags())))}


def wheel(d):
    with urllib.request.urlopen(f"https://pypi.org/pypi/{d.name}/{d.version}/json", timeout=30) as r:
        files = [f for f in json.load(r)["urls"] if f["packagetype"] == "bdist_wheel"]
    best = min(files, key=lambda f: min((RANK.get(t, 1e9) for t in parse_wheel_filename(f["filename"])[3]), default=1e9))
    return f"{d.name.lower().replace('_', '-')}=={d.version} --hash=sha256:{best['digests']['sha256']}", best["size"]


found = sorted(concurrent.futures.ThreadPoolExecutor(8).map(wheel, importlib.metadata.distributions()))
size = sum(s for _, s in found)
out = pathlib.Path(__file__).parent.parent / "python/requirements.txt"
out.write_text(f"# Made by scripts/requirements.py. Python 3.12 on Linux x86-64; {size} bytes to download.\n" + "".join(f"{line}\n" for line, _ in found))
print(f"{len(found)} packages, {size / 1e9:.2f} GB")
