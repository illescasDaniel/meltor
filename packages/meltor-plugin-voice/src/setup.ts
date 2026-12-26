/** What the voice needs besides Node: a Python of its own with fixed packages, and two models at fixed revisions. */
import { fileURLToPath } from "node:url";
import { type Model, PythonSetup } from "@danielxir96/meltor/python";

export const SPEAKER: Model = {
  folder: "voxcpm2", repo: "openbmb/VoxCPM2", revision: "7936080b41163874f38610f46f438e2c0757f9fd", what: "VoxCPM2, the model that speaks (Apache-2.0)", files: [
    { name: "config.json", size: 4336, sha256: "405f0dcd92f7feba6011ed4eac5c8d4f74cba9712f07fd5cfa3063bbdd95402c" },
    { name: "special_tokens_map.json", size: 1632, sha256: "068594063e37662c02b21acf42ebb334ef6a74fb810e68a2368f88f08351de76" },
    { name: "tokenizer_config.json", size: 5059, sha256: "e78a3ebb48a0b9437efd1823b6b726c823da89e49dd8bcc90c02419d9baa772b" },
    { name: "tokenizer.json", size: 3676772, sha256: "f8984687e4a92a3503d521396d454b7d68e9fdaab2a0288eb3536c7c1aa4bc20" },
    { name: "audiovae.pth", size: 376951122, sha256: "94b5d51e107e0507d4acc976cfdadb64edd6fd06d1f751dadbf2fd1594274bf1" },
    { name: "model.safetensors", size: 4580080592, sha256: "f7f964cfa9da23653baec6e6f7750719977ad944ed9f95fe52fe3a620506891d" },
  ],
};
export const LISTENER: Model = {
  folder: "whisper-small", repo: "Systran/faster-whisper-small", revision: "536b0662742c02347bc0e980a01041f333bce120", what: "Whisper small, which checks what was said (MIT)", files: [
    { name: "config.json", size: 2370, sha256: "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828" },
    { name: "tokenizer.json", size: 2203239, sha256: "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab" },
    { name: "vocabulary.txt", size: 459861, sha256: "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913" },
    { name: "model.bin", size: 483546902, sha256: "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671" },
  ],
};

export const tools = new PythonSetup({
  command: "meltor-plugin-voice", what: "the voice", folder: "voice", variable: "MELTOR_VOICE_PYTHON",
  python: "3.12.13", requirements: fileURLToPath(new URL("../python/requirements.txt", import.meta.url)), disk: 7_500_000_000, test: "import torch, voxcpm, faster_whisper",
  models: [SPEAKER, LISTENER],
  notice: "Clone only your own voice, or one you have permission for, and say that the speech is made by AI. The model's authors forbid impersonation, fraud and disinformation.",
  stays: "Finished sentences stay in the work folders of your videos.",
});
