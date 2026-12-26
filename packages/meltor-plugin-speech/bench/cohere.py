"""Cohere Transcribe 2 in Transformers, the reference: cohere.py <kind> <system[;style=clean][;known=1]> ...
known=1: no recognition, the times of the true text (forced alignment)."""
import sys, time
import torch
from common import ROOT, run
from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
t = time.time()
P = str(ROOT / "models/cohere2")
proc = AutoProcessor.from_pretrained(P)
model = AutoModelForSpeechSeq2Seq.from_pretrained(P, device_map="cuda", dtype=torch.bfloat16)
load = time.time() - t


def words(chunks):
    return [dict(w=c["text"].strip(), s=round(c["timestamp"][0], 3), e=round(c["timestamp"][1], 3)) for c in chunks]


@torch.inference_mode()
def hear(x, style):
    i = proc.apply_transcription_request(x, language="en", transcript_mode=style).to("cuda", dtype=model.dtype)
    o = model.generate(**i, return_alignment_logits=True)
    text = proc.decode(o.sequences, skip_special_tokens=True)
    return words(proc.align_word_timestamps(text, o.alignment_logits, i["attention_mask"], language="en", audio_chunk_index=i["audio_chunk_index"])[0]["chunks"])


@torch.inference_mode()
def align(x, text):
    i = proc.apply_transcription_request(x, language="en").to("cuda", dtype=model.dtype)
    enc = model.model.encoder(i["input_features"], attention_mask=i["attention_mask"], output_hidden_states=True)
    logits = model.get_alignment_logits(enc, i["input_features"], i["attention_mask"])
    r = proc.align_word_timestamps(text, logits, i["attention_mask"], language="en", audio_chunk_index=i["audio_chunk_index"])
    if r.get("unaligned_words"):
        print("not aligned:", r["unaligned_words"], r.get("alignment_error"))
    return words(r["chunks"])


for spec in sys.argv[2:]:
    system, *opts = spec.split(";")
    o = dict(a.split("=") for a in opts)
    if "known" in o:
        run(system, sys.argv[1], align, load, known=True)
    else:
        run(system, sys.argv[1], lambda x: hear(x, o.get("style", "verbatim")), load)
