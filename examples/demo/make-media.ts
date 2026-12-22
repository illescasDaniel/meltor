// Generated media for the demo: an HLG "camera" clip with a moving pattern and a beep every second, and a voice stand-in.
import { mkdirSync } from "node:fs";
import { findEngine, must } from "@danielxir96/meltor";

const { ffmpeg } = findEngine();
mkdirSync("media", { recursive: true });
const beeps = "aevalsrc='0.35*sin(2*PI*(220+40*floor(t))*t)*lt(mod(t,1),0.35)*(0.6+0.4*sin(2*PI*3*t))':s=48000";
await must("making the camera clip", ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=3840x2160:r=60:d=12", "-f", "lavfi", "-i", `${beeps}:d=12`,
  "-vf", "format=gbrpf32le,zscale=tin=bt709:pin=bt709:min=bt709:rin=tv:t=arib-std-b67:p=bt2020:m=bt2020nc:r=tv:npl=203,format=p010le",
  "-c:v", "hevc_nvenc", "-cq", "18", "-tag:v", "hvc1", "-colorspace", "bt2020nc", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-color_range", "tv", "-c:a", "pcm_s24le", "media/camera.mov"]);
await must("making the voice", ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", `${beeps}:d=15`, "-af", "asetrate=48000*1.25,aresample=48000", "-c:a", "pcm_s24le", "media/voice.wav"]);
console.log("media/camera.mov, media/voice.wav");
