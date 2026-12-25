"""photo.py <video> <out.png>: the square around the head and shoulders from the calmest frame: mouth closed, eyes open, head straight."""
import sys
import numpy as np
from PIL import Image
from common import *
f, p = read(sys.argv[1]), landmarks(sys.argv[1]); H, W = f.shape[1:3]; d = lambda a, b: np.linalg.norm(p[:, a] - p[:, b], axis=1); e = d(33, 263)
lips, eyes = d(13, 14) / e, (d(159, 145) + d(386, 374)) / e; turn = np.abs(d(1, 33) - d(1, 263)) / e; c = p.mean(1); move = np.linalg.norm(np.gradient(c, axis=0), axis=1) / e
i = int(np.argmin(lips * 6 - np.clip(eyes, 0, np.percentile(eyes, 70)) * 2 + turn + move * 4)); x = int(np.clip(c[i, 0] - H / 2, 0, W - H)) // 2 * 2
Image.fromarray(f[i][:, x:x + H]).save(sys.argv[2]); Image.fromarray(f[i]).save(sys.argv[2].replace(".png", "-whole.png")); Path(sys.argv[2] + ".json").write_text(json.dumps({"x": x, "frame": i})); print(i, x, lips[i], eyes[i])
