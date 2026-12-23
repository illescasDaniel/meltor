import * as THREE from "three";
import type { Scene } from "meltor-plugin-threejs";

export const meta = { duration: 10 };

/** Meltor's play button as molten metal. One shader draws all of it: every pixel marches a ray through a distance field. */
const scene: Scene = ({ canvas, width, height }) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setSize(width, height, false);
  const uniforms = { t: { value: 0 }, size: { value: new THREE.Vector2(width, height) } };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms, vertexShader: "void main() { gl_Position = vec4(position.xy, 0., 1.); }", fragmentShader }));
  const world = new THREE.Scene(), camera = new THREE.Camera();
  world.add(quad);
  return (t) => { uniforms.t.value = t; renderer.render(world, camera); };
};
export default scene;

const fragmentShader = /* glsl */ `
uniform float t;
uniform vec2 size;
const float POOL = -1.42;

float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * h * k / 6.; }
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

// A play triangle with round corners.
float triangle(vec2 p) {
  vec2 a = vec2(-.62, .86), b = vec2(-.62, -.86), c = vec2(.92, 0.);
  vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
  vec2 q0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0., 1.), q1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0., 1.), q2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0., 1.);
  float s = sign(e0.x * e2.y - e0.y * e2.x);
  vec2 d = min(min(vec2(dot(q0, q0), s * (v0.x * e0.y - v0.y * e0.x)), vec2(dot(q1, q1), s * (v1.x * e1.y - v1.y * e1.x))), vec2(dot(q2, q2), s * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}

float drip(vec3 p, float x, float top, float len, float r) {
  p.x -= x;
  float y = clamp(p.y, top - len, top), k = (top - y) / max(len, .01);
  return length(p - vec3(0., y, 0.)) - r * mix(1., .55, sin(k * 3.14159)) * mix(.9, 1.15, k);
}

// Drop number i: hangs, falls on the beat, and leaves rings in the pool.
float beat(int i) { return mod(t + float(i) * .5, 2.); }
float dropX(int i) { return i == 0 ? -.46 : i == 1 ? .13 : i == 2 ? .47 : -.17; }

float map(vec3 p) {
  vec3 q = p;
  q.xz *= turn(.38 * sin(t * .55));
  q.y -= .32 + .03 * sin(t * 1.7);
  float wob = .018 * sin(q.x * 5. + t * 2.) * sin(q.y * 4. - t * 1.6);
  float flat2 = triangle(q.xy), d = length(max(vec2(flat2 + .06, abs(q.z) - .14), 0.)) + min(max(flat2 + .06, abs(q.z) - .14), 0.) - .2 + wob;
  float grow = smoothstep(0., 5., t);
  d = smin(d, drip(q, -.5, -.6, .34 + .36 * grow + .1 * sin(t * 1.3), .15), .3);
  d = smin(d, drip(q, -.18, -.5, .2 + .14 * sin(t * 1.1 + 2.), .12), .3);
  d = smin(d, drip(q, .14, -.32, .46 + .44 * grow + .12 * sin(t * .9 + 1.), .14), .3);
  d = smin(d, drip(q, .5, -.12, .28 + .16 * sin(t * 1.2 + 4.), .11), .26);
  float pool = p.y - POOL;
  for (int i = 0; i < 4; i++) {
    float a = beat(i), fall = max(a - .7, 0.), x = dropX(i);
    float y = -.5 - 3.4 * fall * fall;
    if (a > .35) d = smin(d, length(p - vec3(x, max(y, POOL - .4), 0.)) - .125 * smoothstep(.35, .7, a), .16);
    float since = mod(a - 1.22 + 2., 2.), r = length(p.xz - vec2(x, 0.));
    pool -= .05 * sin(r * 15. - since * 13.) * exp(-r * 1.1 - since * 2.) * smoothstep(since * 1.9 + .25, since * 1.9 - .1, r);
  }
  pool -= .012 * sin(p.x * 2.1 + t) * sin(p.z * 2.7 - t * .8);
  return smin(d, pool * .85, .3);
}

vec3 normal(vec3 p) {
  vec2 e = vec2(.0012, -.0012);
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}

float box(vec3 rd, vec3 to, vec2 s, float soft) {
  to = normalize(to);
  vec3 u = normalize(cross(to, vec3(0., 1., .01))), w = cross(u, to);
  float k = dot(rd, to);
  if (k <= 0.) return 0.;
  vec2 q = abs(vec2(dot(rd, u), dot(rd, w)) / k) - s;
  return smoothstep(soft, -soft, max(q.x, q.y));
}

// The studio: a petrol room, a warm light above, a tall teal one at each side.
vec3 studio(vec3 rd) {
  vec3 c = mix(vec3(.004, .022, .032), vec3(.018, .085, .11), smoothstep(-.5, .9, rd.y));
  c += vec3(1., .87, .68) * 5.5 * box(rd, vec3(.3, 1., .45), vec2(.75, .3), .06);
  c += vec3(.06, .85, .75) * 2.6 * box(rd, vec3(-1., .12, .25), vec2(.16, .95), .05);
  c += vec3(.95, .97, 1.) * 1.7 * box(rd, vec3(1., .3, .5), vec2(.1, .8), .04);
  return c;
}

float march(vec3 ro, vec3 rd, float far, int steps) {
  float s = 0.;
  for (int i = 0; i < 160; i++) {
    if (i >= steps) break;
    float d = map(ro + rd * s);
    if (d < .0006 * (1. + s)) return s;
    s += d * .8;
    if (s > far) break;
  }
  return -1.;
}

vec3 metal(vec3 p) {
  float h = p.y + .1 * sin(p.x * 3. + t);
  vec3 c = mix(vec3(.8, .06, .02), vec3(1., .24, .012), smoothstep(-1.45, -.5, h));
  c = mix(c, vec3(1., .35, .02), smoothstep(-.3, 1., h));
  // The pool is dark glass, with a puddle of metal under the button.
  float r = length(p.xz * vec2(.8, 1.)) + .16 * sin(atan(p.z, p.x) * 5. + t * .7) + .1 * sin(atan(p.z, p.x) * 3. - t * .5);
  return mix(c, vec3(.004, .018, .024), smoothstep(1.06, 1.13, r) * smoothstep(-1.0, -1.3, p.y));
}

vec3 shade(vec3 p, vec3 rd, vec3 n, vec3 mirror) {
  float f = pow(1. - max(dot(n, -rd), 0.), 5.), sun = max(dot(n, normalize(vec3(.3, 1., .45))), 0.);
  float ao = clamp(map(p + n * .16) / .16, 0., 1.) * .6 + .4;
  vec3 c = metal(p);
  vec3 body = c * (.05 + .42 * sun) * ao + c * .17;
  return body + mirror * mix(c * .85 + .05, vec3(1.), f);
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2. - size) / size.y;
  float a = -.35 + .09 * t, far = mix(3.3, 4.5, smoothstep(0., 3.2, t));
  vec3 ro = vec3(sin(a) * far, .28 + .06 * t, cos(a) * far), at = vec3(0., -.2, 0.) - vec3(cos(a), 0., -sin(a)) * .6;
  vec3 w = normalize(at - ro), u = normalize(cross(w, vec3(0., 1., 0.))), v = cross(u, w), rd = normalize(uv.x * u + uv.y * v + 2.1 * w);
  vec3 col = studio(rd) * .8 + vec3(.012, .06, .075) * exp(-2. * dot(uv, uv));
  float s = march(ro, rd, 22., 160);
  if (s > 0.) {
    vec3 p = ro + rd * s, n = normal(p), r = reflect(rd, n), mirror = studio(r);
    float s2 = march(p + n * .01, r, 7., 70);
    if (s2 > 0.) { vec3 p2 = p + n * .01 + r * s2, n2 = normal(p2); mirror = shade(p2, r, n2, studio(reflect(r, n2))); }
    vec3 lit = shade(p, rd, n, mirror);
    col = mix(col, lit, exp(-max(s - 5., 0.) * .2));
  }
  col = (col * (2.51 * col + .03)) / (col * (2.43 * col + .59) + .14);
  col = pow(clamp(col, 0., 1.), vec3(1. / 2.2));
  col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
  gl_FragColor = vec4(col * smoothstep(0., .35, t), 1.);
}`;
