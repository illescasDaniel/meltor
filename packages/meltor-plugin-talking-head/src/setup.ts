/** What the talking head needs besides Node: a Python of its own with fixed packages, and models at fixed revisions. */
import { fileURLToPath } from "node:url";
import { must } from "@danielxir96/meltor";
import { type Model, PythonSetup } from "@danielxir96/meltor/python";

const python = (name: string): string => fileURLToPath(new URL(`../python/${name}`, import.meta.url));

export const STUDENT: Model = {
  folder: "tbdub", repo: "TaoLiveAIGC/TBDub", revision: "b1ac43698859d35bca475301834be9d6133472e2", what: "TBDub Student, the model that draws the face (Apache-2.0)", files: [
    { name: "null_prompt_emb.pt", size: 4195524, sha256: "57d6955bbb65afb6f013189edc7db55dd4f55a9964d8d5fc2c77524147386cb1" },
  ],
  made: {
    name: "tbdub_student_int8.safetensors", size: 6558280928, // with 8 bits per number it fits in the memory, and looks the same
    from: { name: "tbdub_student.safetensors", size: 12591523048, sha256: "4e86900f9744b3650bfe58451ae89b3afba758233a3edf5947516268c1ea11e6" },
    make: async (program, from, to) => { await must("making the weights smaller", program, [python("tbdub.py"), from, to]); },
  },
};
export const EARS: Model = {
  folder: "hubert-large", repo: "facebook/hubert-large-ll60k", revision: "ff022d095678a2995f3c49bab18a96a9e553f782", what: "HuBERT, which hears the sound (Apache-2.0)", files: [
    { name: "config.json", size: 1600, sha256: "52e48f7f44bf7f1be327cc3e82368681acf0cc8c5538d757eae9e6685bfe2b16" },
    { name: "pytorch_model.bin", size: 1261920069, sha256: "45a299050945479a68cffe2ab7a63fd08931718ba18f05a42dbb86a5164178e0" },
  ],
};
const TAEHV = "9055eee0391548d1787938d040a161cbe396bf98", RIFE = "a7532fc3f9f8f008cd6eecd6f2ffe2a9698e0cf7", FACES = "https://storage.googleapis.com/mediapipe-models";
export const PICTURES: Model = {
  folder: "taehv", revision: TAEHV, what: "TAEHV, from pictures to the model's numbers and back (MIT)", files: [
    { name: "taew2_2.safetensors", size: 22848048, sha256: "b84609b2a133d48434bd9636bfcb44bf05168dc436e2d3cecf26256faa1f5325" },
    { name: "taew2_2_super.safetensors", size: 40986488, sha256: "06503c1f388993e5314e2d1c7ab1276af57b4adab2f467196ceff100d3a216c4" },
  ].map((f) => ({ ...f, url: `https://raw.githubusercontent.com/madebyollin/taehv/${TAEHV}/safetensors/${f.name}` })),
};
export const BETWEEN: Model = {
  folder: "rife-4.6", revision: RIFE, what: "RIFE 4.6, the frames in between (MIT)", files: [
    { name: "flownet.param", size: 16532, sha256: "724569596bcd1e7b9fa50455c604777ebed99746d2ef40aa86e31b5725f1053c" },
    { name: "flownet.bin", size: 10614320, sha256: "f334ed2260149ce0188a6dcf049844e8b0cdd912e01cbcfb63553157d2508958" },
  ].map((f) => ({ ...f, url: `https://raw.githubusercontent.com/nihui/rife-ncnn-vulkan/${RIFE}/models/rife-v4.6/${f.name}` })),
};
export const FACE: Model = {
  folder: "mediapipe", revision: "float16-1", what: "MediaPipe's models that find the face (Apache-2.0)", files: [
    { name: "blaze_face_full_range.tflite", size: 1083786, sha256: "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b", url: `${FACES}/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite` },
    { name: "face_landmarker.task", size: 3758596, sha256: "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff", url: `${FACES}/face_landmarker/face_landmarker/float16/1/face_landmarker.task` },
  ],
};

export const tools = new PythonSetup({
  command: "meltor-plugin-talking-head", what: "the talking head", folder: "talking-head", variable: "MELTOR_TALKING_HEAD_PYTHON",
  python: "3.12.13", requirements: python("requirements.txt"), disk: 7_100_000_000, test: "import torch, transformers, mediapipe, cv2",
  models: [STUDENT, EARS, PICTURES, BETWEEN, FACE],
  notice: "Use only your own face, or one you have permission for, and say that the picture is changed by AI.",
  stays: "Finished clips stay in the work folders of your videos.",
});
