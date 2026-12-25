"""The kept takes and their true text as a corpus for MFA: spoken words, one file each."""
import re, wave
import numpy as np
from common import ROOT, items
out = ROOT / "data/mfa-corpus/daniel"
out.mkdir(parents=True, exist_ok=True)
for id, x, text in items("take"):
    _, s, name = id.split("/")
    with wave.open(str(out / f"{s}_{name}.wav"), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes((x * 32767).astype(np.int16).tobytes())
    (out / f"{s}_{name}.lab").write_text(re.sub(r"[^\w\s'’-]", " ", text).replace("’", "'"))
