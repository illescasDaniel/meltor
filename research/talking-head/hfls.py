"""Licence, date and big files of Hugging Face models: python3 hfls.py <owner/name>..."""
import json, sys, urllib.request
for r in sys.argv[1:]:
    try:
        m = json.load(urllib.request.urlopen(f"https://huggingface.co/api/models/{r}?blobs=true"))
        print("##", r, "licence:", (m.get("cardData") or {}).get("license"), "gated:", m.get("gated"), "changed:", m.get("lastModified", "")[:10])
        for s in m["siblings"]:
            z = s.get("size") or 0
            if z > 1e6 or "icen" in s["rfilename"]: print("   ", round(z / 1e6), "MB", s["rfilename"])
    except Exception as e: print("##", r, e)
