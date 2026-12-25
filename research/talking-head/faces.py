"""faces.py <video> <out.npy>: MediaPipe's 478 face points per frame, in pixels, lightly smoothed over time for steady crops by the caller."""
import sys
import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python
from mediapipe.tasks.python import vision
from common import TH, read
frames = read(sys.argv[1]); h, w = frames.shape[1:3]; out = []; last = None
det = mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.4)
o = vision.FaceLandmarkerOptions(base_options=python.BaseOptions(model_asset_path=str(TH / "models/ampixa/common/face_landmarker.task"), delegate=python.BaseOptions.Delegate.CPU), num_faces=1)
with vision.FaceLandmarker.create_from_options(o) as lm:
    for f in frames:
        d = det.process(cv2.resize(f, (min(w, 960), round(h * min(w, 960) / w)))).detections; p = None
        if d:
            b = d[0].location_data.relative_bounding_box; s = max(b.width * w, b.height * h) * 1.7; x, y = (b.xmin + b.width / 2) * w - s / 2, (b.ymin + b.height / 2) * h - s / 2
            m = np.array([[s / 512, 0, x], [0, s / 512, y]], np.float32)
            c = cv2.warpAffine(f, m, (512, 512), flags=cv2.INTER_AREA | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
            r = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=c)).face_landmarks
            if r: p = np.array([[q.x * s + x, q.y * s + y] for q in r[0]], np.float32)
        out.append(p); 
good = [i for i, p in enumerate(out) if p is not None]
assert good, "no face"
a = np.stack([out[min(good, key=lambda g: abs(g - i))] for i in range(len(out))]); np.save(sys.argv[2], a)
print(f"faces: {len(good)} of {len(out)} frames")
