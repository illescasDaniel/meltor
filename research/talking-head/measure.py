"""measure.py <results.json> [--truth clip] <video>...: numbers for generated talking pictures, on the processor.
sync_c / sync_d: SyncNet's confidence (higher is better) and distance (lower) between mouth and sound, as in the papers; offset in frames.
like: cosine between the face and the real clip (OpenCV SFace); sharp: detail around the mouth against the real clip (1 = the same); jitter: how much the mouth area shakes from frame to frame against the real clip.
open_r: with --truth, correlation of the mouth's opening with the real one, frame by frame."""
import sys
import numpy as np, cv2, torch
import torch.nn.functional as F, python_speech_features
from common import *
sys.path.insert(0, str(TH / "src/syncnet_python"))
from SyncNetModel import S
torch.set_grad_enabled(False); torch.set_num_threads(12)
args = sys.argv[2:]; truth = args[args.index("--truth") + 1] if "--truth" in args else None
if truth: i = args.index("--truth"); del args[i:i + 2]
net = S(); net.load_state_dict(torch.load(TH / "models/latentsync16/auxiliary/syncnet_v2.model", map_location="cpu", weights_only=True)); net.eval()
face = cv2.FaceRecognizerSF.create(str(TH / "models/sface/face_recognition_sface_2021dec.onnx"), "")
def look(path):
    f, p = read(path), landmarks(path); p = p[:len(f)]; mid = p.mean(1); lo, hi = p.min(1), p.max(1); half = np.median(np.maximum(hi - lo, 0).max(1)) / 2; ker = np.ones(13) / 13
    c = np.stack([np.convolve(np.pad((lo + hi)[:, k] / 2, 6, "edge"), ker, "valid") for k in (0, 1)], 1); big, mouth, vec = [], [], []
    for i, x in enumerate(f):
        s = half * 2.8; m = np.array([[224 / s, 0, 112 - c[i, 0] * 224 / s], [0, 224 / s, 112 * (1 + .4) / 1.4 - (c[i, 1] + half * .4) * 224 / s]], np.float32); big.append(cv2.warpAffine(x, m, (224, 224), flags=cv2.INTER_AREA)[..., ::-1])
        e = np.linalg.norm(p[i, 33] - p[i, 263]); s = e * 1.1; o = p[i, [61, 291]].mean(0); m = np.array([[128 / s, 0, 64 - o[0] * 128 / s], [0, 128 / s, 64 - o[1] * 128 / s]], np.float32); mouth.append(cv2.cvtColor(cv2.warpAffine(x, m, (128, 128), flags=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY).astype(np.float32))
        if i % 10 == 0:
            five = p[i, [[33, 133], [362, 263], [1, 1], [61, 61], [291, 291]]].mean(1).astype(np.float32); y = np.concatenate([lo[i], hi[i] - lo[i], five.ravel(), [1]]).astype(np.float32)[None]; vec.append(face.feature(face.alignCrop(x[..., ::-1].copy(), y)).ravel())
    e = np.linalg.norm(p[:, 33] - p[:, 263], axis=1); mouth = np.stack(mouth); v = np.stack(vec); v /= np.linalg.norm(v, axis=1, keepdims=True)
    return dict(big=np.stack(big), open=np.linalg.norm(p[:, 13] - p[:, 14], axis=1) / e, wide=np.linalg.norm(p[:, 61] - p[:, 291], axis=1) / e, vec=v.mean(0), sharp=np.mean([cv2.Laplacian(m, cv2.CV_32F).var() for m in mouth]), jitter=np.abs(mouth[2:] - 2 * mouth[1:-1] + mouth[:-2]).mean(), p=p)
def sync(big, wav):
    n = min(len(big), len(wav) // 640) - 5; m = torch.from_numpy(np.stack(list(zip(*python_speech_features.mfcc((wav * 32767).astype(np.int16), 16000)))).astype(np.float32)); v = torch.from_numpy(big).permute(0, 3, 1, 2).float()
    ve = torch.cat([net.forward_lip(torch.stack([v[j:j + 5].transpose(0, 1) for j in range(i, min(n, i + 20))])) for i in range(0, n, 20)]); ae = torch.cat([net.forward_aud(torch.stack([m[None, :, j * 4:j * 4 + 20] for j in range(i, min(n, i + 20))])) for i in range(0, n, 20)])
    ap = F.pad(ae, (0, 0, 15, 15)); d = torch.stack([F.pairwise_distance(ve[i][None].repeat(31, 1), ap[i:i + 31]) for i in range(n)], 1).mean(1); k = int(d.argmin()); return round(float(d.median() - d[k]), 2), round(float(d[k]), 2), 15 - k
real = look(truth) if truth else None; real = real or look(TH / "clips/truth25.mkv"); all_ = json.loads(Path(sys.argv[1]).read_text()) if Path(sys.argv[1]).exists() else {}
for path in args:
    x = look(path); c, d, off = sync(x["big"], sound(path)); r = dict(sync_c=c, sync_d=d, offset=off, like=round(float(x["vec"] @ real["vec"] / np.linalg.norm(x["vec"]) / np.linalg.norm(real["vec"])), 3), sharp=round(float(x["sharp"] / real["sharp"]), 2), jitter=round(float(x["jitter"] / real["jitter"]), 2), frames=len(x["open"]))
    if truth: k = min(len(x["open"]), len(real["open"])); r |= dict(open_r=round(float(np.corrcoef(x["open"][:k], real["open"][:k])[0, 1]), 3), wide_r=round(float(np.corrcoef(x["wide"][:k], real["wide"][:k])[0, 1]), 3))
    all_[Path(path).stem] = r; print(Path(path).stem, r, flush=True)
Path(sys.argv[1]).write_text(json.dumps(all_, indent=1))
