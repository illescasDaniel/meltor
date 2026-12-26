/** What the voice needs besides Node: a Python of its own with fixed packages, its model at a fixed revision, and the ears of meltor-plugin-speech. */
import { fileURLToPath } from "node:url";
import { type Model, PythonSetup } from "@danielxir96/meltor/python";
import { downloadSize, installed as heard, type ModelName, setup as setupSpeech } from "meltor-plugin-speech";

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

/** What checks the sentences: the large model if it is there, for the captions, else the small one. */
function ears(): ModelName | undefined {
  return (["large", "small"] as const).find((m) => { try { return heard(m); } catch { return false; } });
}

export const tools = new PythonSetup({
  command: "meltor-plugin-voice", what: "the voice", folder: "voice", variable: "MELTOR_VOICE_PYTHON",
  python: "3.12.13", requirements: fileURLToPath(new URL("../python/requirements.txt", import.meta.url)), disk: 7_225_000_000, test: "import torch, voxcpm",
  models: [SPEAKER],
  also: {
    what: "Cohere Transcribe 2, small, which checks what was said (Apache-2.0)", there: () => !!ears(), size: () => downloadSize("small"),
    setup: (log) => setupSpeech({ model: "small", yes: true, log }),
    stays: "the model that checks what was said is also for captions. To delete it: npx meltor-plugin-speech remove",
  },
  // Environments from before the first release: this list of packages, and the one that had Whisper too.
  before: { mark: "meltor-plugin-voice.txt", texts: ["9cabcff5c238097ebf0efe24938009563335f1b7fe174e5036b3c91ffc9687d9", "019aeaa1b337fe0808620e16694a05ad1f82f720e5f2630d337bf242940f3711"] },
  notice: "Clone only your own voice, or one you have permission for, and say that the speech is made by AI. The model's authors forbid impersonation, fraud and disinformation.",
  stays: "Finished sentences stay in the work folders of your videos.",
});

/** What a sentence is made with. MELTOR_VOICE_PYTHON is another Python that has the packages. */
export function installed(): { python: string; model: string; ears: ModelName } {
  const { python, models: [model] } = tools.installed();
  return { python, model: model!, ears: ears()! };
}
