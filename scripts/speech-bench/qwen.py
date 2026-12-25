"""Qwen3-ASR and its aligner (env/q): qwen.py <kind> <hear|known> <system>"""
import sys, time
import torch
from common import ROOT, run
t = time.time()
if sys.argv[2] == "hear":
    from qwen_asr import Qwen3ASRModel
    m = Qwen3ASRModel.from_pretrained(str(ROOT / "models/qwen3-asr"), dtype=torch.bfloat16, device_map="cuda:0", max_new_tokens=1024,
                                      forced_aligner=str(ROOT / "models/qwen3-fa"), forced_aligner_kwargs=dict(dtype=torch.bfloat16, device_map="cuda:0"))
    fn = lambda x: [dict(w=w.text, s=w.start_time, e=w.end_time) for w in m.transcribe(audio=(x, 16000), language="English", return_time_stamps=True)[0].time_stamps]
else:
    from qwen_asr import Qwen3ForcedAligner
    m = Qwen3ForcedAligner.from_pretrained(str(ROOT / "models/qwen3-fa"), dtype=torch.bfloat16, device_map="cuda:0")
    fn = lambda x, text: [dict(w=w.text, s=w.start_time, e=w.end_time) for w in m.align(audio=(x, 16000), text=text, language="English")[0]]
run(sys.argv[3], sys.argv[1], fn, time.time() - t, known=sys.argv[2] == "known")
