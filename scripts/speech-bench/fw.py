"""faster-whisper: fw.py <kind> "<system>[;opt=val...]" ...   options: m ct beam cond vad names chunk batch dev"""
import os, sys, time
from common import ROOT, run
from faster_whisper import WhisperModel, BatchedInferencePipeline
NAMES = os.environ.get("SPEECH_NAMES", "OpenAI, Claude, ChatGPT, Codex, Cursor, Gemini, Opus, Sonnet, Astra, Mistral, DeepSeek, TikTok, GitHub, Micron, AMD, HDMI.")
MODELS = {"medium.en": "medium.en", "small": "small", "turbo": str(ROOT / "models/fw-turbo"), "large-v3": str(ROOT / "models/fw-large-v3")}
last = m = None
for spec in sys.argv[2:]:
    system, *opts = spec.split(";")
    o = dict(x.split("=") for x in opts)
    key = (o.get("m", system), o.get("ct", "float16"), o.get("dev", "cuda"))
    load = 0
    if key != last:
        m = None
        t = time.time()
        m, last = WhisperModel(MODELS[key[0]], device=key[2], compute_type=key[1]), key
        load = time.time() - t
    kw = dict(language="en", word_timestamps=True, beam_size=int(o.get("beam", 5)), condition_on_previous_text=o.get("cond") == "1")
    vad = o.get("vad", "tool")
    if vad == "tool":
        kw.update(vad_filter=True, vad_parameters=dict(threshold=0.35, min_silence_duration_ms=400, speech_pad_ms=300))
    elif vad == "default":
        kw.update(vad_filter=True)
    if o.get("names") == "prompt":
        kw["initial_prompt"] = NAMES
    if o.get("names") == "hot":
        kw["hotwords"] = NAMES
    if "chunk" in o:
        kw["chunk_length"] = int(o["chunk"])
    call = m.transcribe
    if "batch" in o:
        call = BatchedInferencePipeline(m).transcribe
        kw["batch_size"] = int(o["batch"])

    def fn(x):
        segs, _ = call(x, **kw)
        return [dict(w=w.word.strip(), s=round(w.start, 3), e=round(w.end, 3), p=round(w.probability, 3)) for s in segs for w in s.words]
    run(system, sys.argv[1], fn, load)
