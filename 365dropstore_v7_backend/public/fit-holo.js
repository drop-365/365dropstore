/* Fit Hologram: jeans woven from threads, drawn from measurements in inches.
   The surface exists twice, in GLSL and in JS (labels, 2D fallback): change both together.
   v: 0 waist, 1 crotch, 2 hem. u: 0 inseam, .25 front, .5 outseam, .75 back. s: 1 is the viewer's right. */
(() => {
'use strict';
const { PI, sin, cos, abs, min, max, pow, exp, round, ceil } = Math;
const TAU = 2 * PI, BAND = .135, CT = .99156, ST = .12963, DIST = 120, BASE = -.42, SWAY = .384, SCAN = 1100;
const mix = (a, b, k) => a + (b - a) * k, clamp = (x, a, b) => min(b, max(a, x));
const run = (n, g) => [...Array(n + 1)].map((_, i) => g(i / n));
const ss = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };

// hip ease, thigh, knee minus hem, hem, length, rise
const CUTS = {
  'Wide-Leg': [8.5, 25.6, .4, 23, 43, 11.3],
  'Straight': [7.6, 22.9, 1.3, 17, 41, 10.7],
  'Comfort': [9.4, 26, 3.6, 15.5, 40.5, 11.4],
  'Baggy': [11, 28, 3.4, 21, 43, 12.2]
};
function shapeFor(fit, m) {
  const c = CUTS[fit] || CUTS[fit = 'Straight'], num = (x, d, a, b) => (x = parseFloat(x)) > 0 ? clamp(x, a, b) : d;
  m = m || {};
  const waist = num(m.waist, 30, 22, 54), hem = num(m.hem, c[3], 10, 34), length = num(m.length, c[4], 26, 50);
  const g = waist - 30, thigh = max(c[1] + g * .55, hem + 1.5);
  return { fit, waist, hip: waist + c[0], thigh, knee: min(hem + c[2] + g * .12, thigh), hem, length, rise: c[5] + g * .08 };
}
// waist and hip half-widths, leg radii, length, rise, hem centre
const pack = s => new Float32Array([s.waist / 5.3, s.hip / 5.62, s.thigh / TAU, s.knee / TAU, s.hem / TAU, s.length, s.rise, max(s.hem / 5.7 + 1.35, 4.8)]);

function surf(u, v, s, p) {
  const t = max(v - 1, 0), m = min(v, 1), a = TAU * u, ca = cos(a), sa = sin(a), b = 1.1 * t * t / (t + .1), q = 1 - b, wd = ss(2.9, 3.6, p[4]), g = ss(-.15, .8, m);
  const X = mix(p[0], p[1], g), h = PI * u - .11 * sa, ch = cos(h), kn = (t - .47) / .13;
  const hz = X * ch * (ch > 0 ? mix(.68, .57, g) : mix(.68, .93, ss(.05, .62, m)));
  const r = q * q * p[2] + 2 * b * q * (2 * p[3] - (p[2] + p[4]) / 2) + b * b * p[4]
    + .13 * exp(-kn * kn) * (.3 + .7 * abs(sa)) * sin(t * 36 + 2.2 * ca + s)
    + t * t * (.05 + .3 * wd) * cos(3 * a + .9 + s * .4) + (1 - wd) * .12 * ss(.72, .97, t) * sin(t * 70 + 2 * sa);
  const gx = mix(p[2] * .95, p[7], t) - r * mix(.95, 1.1, t) * ca, gz = r * mix(1.06, .9, t) * sa - .3 + .9 * sin(3 * t) * (1 - .6 * t);
  const o = 1 - clamp((1 - m) / (u < .5 ? .55 : .7), 0, 1), k = mix(ss(.45, 1.25, v), pow(o, 1.7), pow(abs(cos(PI * u)), 5)), z = mix(hz, gz, k);
  return [mix(X * sin(h), gx, k) * s, -p[6] * m - (p[5] - p[6]) * t - .13 * z * (1 - ss(0, .9, m)) + pow(t, 5) * wd * (.24 * sa + .17 * sin(3 * a + .6 * s)), z];
}
const COMMON = `precision highp float;
uniform vec4 A[2],B[2],cam,view;uniform float scan,bias;varying vec4 col;varying float d;
#define PI 3.14159265
#define ss smoothstep
vec3 S(float u,float v,float s,vec4 p,vec4 q){
float t=max(v-1.,0.),m=min(v,1.),a=2.*PI*u,ca=cos(a),sa=sin(a),b=1.1*t*t/(t+.1),n=1.-b,wd=ss(2.9,3.6,q.x),g=ss(-.15,.8,m);
float X=mix(p.x,p.y,g),h=PI*u-.11*sa,ch=cos(h),kn=(t-.47)/.13;
float hz=X*ch*(ch>0.?mix(.68,.57,g):mix(.68,.93,ss(.05,.62,m)));
float r=n*n*p.z+2.*b*n*(2.*p.w-(p.z+q.x)*.5)+b*b*q.x
+.13*exp(-kn*kn)*(.3+.7*abs(sa))*sin(t*36.+2.2*ca+s)
+t*t*(.05+.3*wd)*cos(3.*a+.9+s*.4)+(1.-wd)*.12*ss(.72,.97,t)*sin(t*70.+2.*sa);
float gx=mix(p.z*.95,q.w,t)-r*mix(.95,1.1,t)*ca,gz=r*mix(1.06,.9,t)*sa-.3+.9*sin(3.*t)*(1.-.6*t);
float o=1.-clamp((1.-m)/(u<.5?.55:.7),0.,1.),k=mix(ss(.45,1.25,v),pow(o,1.7),pow(abs(cos(PI*u)),5.)),z=mix(hz,gz,k);
return vec3(mix(X*sin(h),gx,k)*s,-q.z*m-(q.y-q.z)*t-.13*z*(1.-ss(0.,.9,m))+pow(t,5.)*wd*(.24*sa+.17*sin(3.*a+.6*s)),z);}
vec3 M(float u,float v,float s){vec3 b=S(u,v,s,B[0],B[1]);return scan>50.?b:mix(S(u,v,s,A[0],A[1]),b,ss(scan-1.4,scan+1.4,b.y));}
vec3 turn(vec3 p){return vec3(cam.x*p.x+cam.y*p.z,p.y,cam.x*p.z-cam.y*p.x);}
vec4 proj(vec3 p){p=turn(p);p.y-=cam.z;float w=${DIST}.-p.y*${ST}-p.z*${CT};
return vec4(p.x*view.x,(p.y*${CT}-p.z*${ST})*view.y,(3.-bias)*w-320.,w);}
vec3 nrm(float u,float v,float s,vec3 p){float d=u>.5?-.012:.012;return turn(normalize(cross(M(u,v+.012,s)-p,M(u+d,v,s)-p))*sign(d)*s);}
const vec3 EYE=vec3(0.,.13,.99);
`;
// Cloth: a dark opaque body (bias 0) with lit threads over it
const VS = COMMON + `attribute vec4 a;
void main(){vec3 p=M(a.x,a.y,a.z),n=nrm(a.x,a.y,a.z,p);gl_Position=proj(p);
float f=dot(n,EYE),y=a.y,l=max(dot(n,vec3(-.5,.36,.79)),0.),F=(a.x-.24)/.1,K=(a.x-.76)/.12,Y=(y-.72)/.3;
float wash=exp(-F*F)*ss(.3,.95,y)*ss(1.85,1.05,y)+.7*exp(-K*K-Y*Y);
float ao=1.-.55*pow(abs(cos(PI*a.x)),6.)*ss(.55,1.,y)*ss(1.8,1.,y),e=l*l*ao;
float near=scan>50.?0.:exp(-abs(p.y-scan)*1.3);
d=0.;if(bias>0.)col=vec4(mix(mix(vec3(.13,.17,.25),vec3(.63,.72,.86),f<0.?.2+.18*a.w:(.05+.78*e+.32*wash*ao)*(.55+.6*a.w)),vec3(.97,.62,.56),near*.75),1.)*ss(-.02,.5,abs(f));
else col=vec4(mix(vec3(.05,.061,.088),vec3(.12,.155,.225),f<0.?0.:e+.4*wash*ao)+vec3(.3,.07,.05)*near*.5,1.);}`;
// kind: 0 stitch, 1 waist, 2 hem, 3 outseam, 4 scan ring on the cloth, 5 scan hoop, 6 solid detail
const VL = COMMON + `attribute vec3 a,c;attribute vec2 b;uniform vec4 ring,px;uniform vec2 hi;
vec3 at(vec2 q,float s,float k){if(k==5.)return vec3(cos(q.x)*ring.z,ring.x,sin(q.x)*ring.w);
vec3 p=M(q.x,k==4.?ring.y:q.y,s);if(k==4.)p.y=ring.x;return p;}
void main(){float k=c.z,s=a.z;vec3 p=at(a.xy,s,k);vec4 P=proj(p),Q=proj(at(b,s,k));
bool on=hi.x>.5&&k==hi.x&&(k<2.||s*hi.y>0.),scn=k==4.||k==5.,red=on||scn;
float f=k==5.?1.:dot(nrm(a.x,k==4.?ring.y:a.y,s,p),EYE);
vec2 e=(Q.xy/Q.w-P.xy/P.w)*px.xy;e/=max(length(e),1e-4);
P.xy+=vec2(-e.y,e.x)*c.x*px.z*(on?1.9:scn?1.:k>5.?.9:1.)/px.xy*P.w;gl_Position=P;d=red||k>5.?0.:c.y;
col=vec4(red?vec3(.878,.263,.184):vec3(.973,.969,.957),1.)*(red?px.w*(on?1.:view.z):(.2+.8*ss(0.,.55,f))*(f<0.?.5:.92)*step(.5,px.w));}`;
const FS = 'precision mediump float;varying vec4 col;varying float d;void main(){if(fract(d)>.62)discard;gl_FragColor=col;}';

let GEO; // built once, shared by every instance
function geometry() {
  if (GEO) return GEO;
  const N = 132, tv = [], lv = [], ix = [[], [], [], []], paths = [], NOM = pack(shapeFor());
  // Twill: strand i passes i/N at depth v0 and moves du by v1, cut at the seam
  const strand = (s, i, v0, v1, du) => {
    const u0 = i / N, a = -u0 / du, b = (1 - u0) / du, q0 = max(0, min(a, b)), q1 = min(1, max(a, b)), h = sin((i + 3 * N) % N * 127.1 + 3.7) * 43758.5;
    if (q1 - q0 < .002) return;
    const n = ceil((q1 - q0) * abs(v1 - v0) * 34);
    for (let j = 0; j <= n; j++) {
      const q = mix(q0, q1, j / n), o = tv.length / 4; if (j) ix[i & 1].push(o - 1, o);
      tv.push(clamp(u0 + du * q, 0, 1), mix(v0, v1, q), s, pow(h - Math.floor(h), 1.4));
    }
  };
  // f(0..1) -> [u, v], as quads
  const line = (s, n, f, kind = 0) => {
    const P = run(n, f); let d = 0;
    if (kind < 4 || kind > 5) paths.push({ s, P, kind });
    for (let i = 0; i < n; i++) {
      const p = P[i], q = P[i + 1], a = surf(...p, 1, NOM), b = surf(...q, 1, NOM), l = kind < 4 ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / .42 : 0, o = lv.length / 8;
      for (const [x, y, e, g] of [[p, q, d, 1], [p, q, d, -1], [q, p, d + l, -1], [q, p, d + l, 1]]) lv.push(...x, s, ...y, g, e, kind);
      ix[3].push(o, o + 1, o + 2, o + 1, o + 3, o + 2); d += l;
    }
  };
  const poly = (s, kind, ...P) => P.slice(1).forEach((b, i) => line(s, 16, t => P[i].map((a, j) => mix(a, b[j], t)), kind));
  const oval = (s, u, v, a, b) => line(s, 12, t => [u + a * cos(t * TAU), v + b * sin(t * TAU)], 6);
  for (const s of [-1, 1]) {
    for (let i = -N * 2; i < N * 3; i++) { strand(s, i, 1, BAND, s * .5); strand(s, i, 1, 2, -s * 1.35); if (!(i & 1)) strand(s, i, 0, BAND, s * .08); }
    const o = tv.length / 4;
    for (let j = 0; j < 67; j++) for (let i = 0; i < 45; i++) {
      tv.push(i / 44, j / 33, s, 0);
      const q = o + j * 45 + i; if (i < 44 && j < 66) ix[2].push(q, q + 1, q + 45, q + 1, q + 46, q + 45);
    }
    line(s, 40, t => [t, .004], 1); line(s, 40, t => [t, BAND], 1); // waistband
    for (const u of [.17, .5, .8]) poly(s, 6, ...[[-1, -.012], [-1, .155], [1, .155], [1, -.012], [-1, -.012]].map(([a, b]) => [u + a * .014, b])); // loops
    for (const k of [0, 1]) {
      line(s, 18, t => [.245 + k * .016 + (.255 - k * .016) * (1 - cos(t * PI / 2)), BAND + (.33 - k * .03) * sin(t * PI / 2)]); // scoop pocket
      line(s, 18, t => [.5 + .5 * t, .31 + .13 * ss(0, 1, t) + k * .03]); // yoke
    }
    poly(s, 0, [.845, .565], [.655, .53], [.668, .865], [.748, .985], [.835, .9], [.845, .565]); poly(s, 0, [.655, .575], [.845, .61]); // patch pocket
    line(s, 90, t => [.5, mix(BAND, 2, t)], 3); line(s, 60, t => [.004, 1.01 + .99 * t]); // outseam, inseam
    line(s, 56, t => [t, 1.999], 2); line(s, 56, t => [t, 1.972]); // hem
    line(s, 40, t => [t, 0], 4); oval(s, .262, BAND + .045, .006, .011); oval(s, .462, .432, .006, .011); // scan ring, rivets
  }
  poly(1, 6, [0, 0], [0, .6], [0, 1]); poly(-1, 0, [.999, BAND], [.999, .99]); // centre front, seat seam
  for (const k of [.083, .069]) line(1, 30, t => { const b = max(0, (t - .66) / .34) * PI / 2; return [k * cos(b), BAND + min(t, .66) + .13 * sin(b)]; }); // fly
  oval(1, .022, .068, .02, .036); line(1, 96, t => [t * TAU, 0], 5); // button, scan hoop
  return GEO = { tv: new Float32Array(tv), lv: new Float32Array(lv), ix: ix.map(a => new Uint16Array(a)), paths }; // ix: threads, more threads, body, lines
}

let ok;
function supported() {
  if (ok === undefined) {
    const g = document.createElement('canvas').getContext('webgl'), x = g && g.getExtension('WEBGL_lose_context');
    ok = !!g; if (x) x.loseContext();
  }
  return ok;
}
function renderer(gl) {
  const G = geometry(), { ARRAY_BUFFER: AB, ELEMENT_ARRAY_BUFFER: EB } = gl;
  const prog = vs => {
    const p = gl.createProgram(), u = {}, sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); };
    sh(gl.VERTEX_SHADER, vs); sh(gl.FRAGMENT_SHADER, FS);
    ['a', 'b', 'c'].forEach((n, i) => gl.bindAttribLocation(p, i, n)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw Error(gl.getProgramInfoLog(p));
    for (const n of 'A B cam view scan bias ring px hi'.split(' ')) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  };
  const buf = (t, d) => { const b = gl.createBuffer(); gl.bindBuffer(t, b); gl.bufferData(t, d, gl.STATIC_DRAW); return b; };
  const T = prog(VS), L = prog(VL), tv = buf(AB, G.tv), lv = buf(AB, G.lv), ib = G.ix.map(d => buf(EB, d));
  gl.enable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const show = i => { gl.bindBuffer(EB, ib[i]); gl.drawElements(i < 2 ? gl.LINES : gl.TRIANGLES, G.ix[i].length, gl.UNSIGNED_SHORT, 0); };
  const attr = (i, n, st, o) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, st, o); };
  return f => {
    const use = ({ p, u }) => {
      gl.useProgram(p); gl.uniform4fv(u.A, f.A); gl.uniform4fv(u.B, f.B);
      gl.uniform4f(u.cam, cos(f.yaw), sin(f.yaw), f.cy, 0); gl.uniform4f(u.view, f.sx, f.sy, f.ring, 0); gl.uniform1f(u.scan, f.scanning ? f.y : 99); return u;
    };
    gl.viewport(0, 0, f.W, f.H); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    let u = use(T); gl.disableVertexAttribArray(1); gl.disableVertexAttribArray(2);
    gl.bindBuffer(AB, tv); attr(0, 4, 16, 0); gl.uniform1f(u.bias, 0); show(2);
    gl.depthMask(false); gl.uniform1f(u.bias, .009); show(0); if (f.ppi > 15) show(1);
    u = use(L); gl.bindBuffer(AB, lv); attr(0, 3, 32, 0); attr(1, 2, 32, 12); attr(2, 3, 32, 20);
    gl.uniform1f(u.bias, .012); gl.uniform4f(u.ring, f.y, f.v, 12.2, 9.4); gl.uniform2f(u.hi, f.hi, f.near);
    const lines = al => { gl.uniform4f(u.px, f.W / 2, f.H / 2, f.lw, al); show(3); };
    if (f.hi || f.ring) { gl.disable(gl.DEPTH_TEST); lines(.28); gl.enable(gl.DEPTH_TEST); } // red shows faintly through
    lines(1);
  };
}

// 2D fallback: one still front view from the same surface
function flat(ctx, f) {
  const G = geometry(), V = G.tv, inch = f.ppi / f.dpr, tone = ['#2c384f', '#3e4e6b', '#5a6d90', '#768cb0', '#8fa6c9'];
  const path = (P, s) => { ctx.beginPath(); P.forEach(q => { const p = project(surf(...q, s, f.B), f); ctx.lineTo(p.x, p.y); }); };
  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0); ctx.clearRect(0, 0, f.W, f.H); ctx.lineJoin = 'round';
  for (const s of [-1, 1]) {
    ctx.save(); path([...run(60, t => [.5, 2 * t]), ...run(60, t => [.5 - .5 * t, 2]), ...run(60, t => [0, 2 - 2 * t])], s);
    ctx.fillStyle = '#171d2a'; ctx.fill(); ctx.clip(); ctx.lineWidth = .6;
    for (const e of G.ix.slice(0, f.ppi > 24 ? 2 : 1)) for (let i = 0; i < e.length; i += 2) { // lit front to dark edge
      const a = e[i] * 4, b = e[i + 1] * 4, x = (V[a] - .27) / .2; if (V[a + 2] !== s || V[a] + V[b] > 1) continue;
      path([[V[a], V[a + 1]], [V[b], V[b + 1]]], s); ctx.strokeStyle = tone[clamp(round(exp(-x * x) * 3.2 + V[a + 3] * 1.4 - .4), 0, 4)]; ctx.stroke();
    }
    ctx.restore();
  }
  for (const { s, P, kind } of G.paths) {
    const on = kind && kind === f.hi && (kind < 2 || s > 0);
    path(P.filter(p => p[0] <= .515), s); ctx.setLineDash(kind > 5 || on ? [] : [inch * .3, inch * .19]);
    ctx.lineWidth = on ? 2.2 : 1.1; ctx.strokeStyle = on ? '#E0432F' : 'rgba(248,247,244,.82)'; ctx.stroke();
  }
}
function project(p, f) {
  const c = cos(f.yaw), s = sin(f.yaw), z = c * p[2] - s * p[0], y = p[1] - f.cy, w = DIST - y * ST - z * CT;
  return { x: ((c * p[0] + s * p[2]) * f.sx / w + 1) * f.W / f.dpr / 2, y: (1 - (y * CT - z * ST) * f.sy / w) * f.H / f.dpr / 2 };
}

const LOST = new WeakMap(); // for reuse after destroy()
function create(el, opt) {
  opt = opt || {};
  const { reduce, onFrame } = opt, off = [], on = (o, ev, fn) => { o.addEventListener(ev, fn); off.push(() => o.removeEventListener(ev, fn)); };
  let shape = opt.shape || shapeFor(), A = pack(shape), B = A, queue, scan = -1, gl, draw, ctx, raf = 0, last = 0;
  let dead, paused, seen = true, dirty = true, W = 0, H = 0, dpr = 1, hi = 0;
  let fixed = null, turn = 0, goal = null, vel = 0, hold = 0, phase = 0, drag;

  function size() {
    dpr = min(window.devicePixelRatio || 1, 2);
    const w = round(el.clientWidth * dpr), h = round(el.clientHeight * dpr);
    if (w === W && h === H) return;
    W = w; H = h; dirty = true; if (w && h) { el.width = w; el.height = h; }
  }
  function view() {
    const scanning = scan >= 0, e = scanning ? ss(0, 1, scan) : 1;
    const L = mix(A[5], B[5], e), R = mix(A[6], B[6], e), y = mix(2.6, -L - 2.6, e), ih = max(49.8, L + 6.8, 25.4 * H / W), sy = DIST * 2 / ih;
    const yaw = ctx ? 0 : turn + (fixed ?? BASE + SWAY * sin(phase));
    return {
      A, B, W, H, dpr, yaw, y, hi, sy, sx: sy * H / W, cy: -L / 2 - .15, ppi: H / ih, lw: (.5 + min(.25, H / ih / dpr / 70)) * dpr, scanning,
      v: y > -R ? max(0, -y / R) : min(2, 1 + (-y - R) / (L - R)), near: cos(yaw) < 0 ? -1 : 1,
      ring: ss(0, .08, scan) * (1 - ss(.93, 1, scan))
    };
  }
  function anchors(f) {
    const at = (u, v, s) => {
      const a = surf(u, v, s, f.A), b = surf(u, v, s, f.B), k = f.scanning ? ss(f.y - 1.4, f.y + 1.4, b[1]) : 1;
      return project(b.map((x, i) => mix(a[i], x, k)), f);
    };
    const ends = (v, sides) => { const p = sides.flatMap(s => run(24, u => at(u, v, s))).sort((a, b) => a.x - b.x); return [p[0], p.pop()]; };
    const [waistL, waistR] = ends(.05, [-1, 1]), [hemL, hemR] = ends(2, [f.near]);
    const left = min(waistL.x, ends(1, [-1, 1])[0].x, ends(2, [-1, 1])[0].x);
    return { waistL, waistR, hemL, hemR, left, top: at(.5, 0, f.near), bottom: at(.5, 2, f.near) };
  }
  function render() {
    dirty = false; if (!W || !H || !(draw || ctx)) return;
    const f = view(); ctx ? flat(ctx, f) : draw(f); if (onFrame) onFrame(anchors(f));
  }

  const live = () => !dead && seen && !document.hidden && !paused && !reduce && !!draw && W > 0 && H > 0;
  const moving = () => scan >= 0 || fixed === null || drag || goal !== null || abs(vel) > .01 || turn;
  function tick(now) {
    raf = 0; if (dead) return;
    if (!live() || !moving()) { last = 0; if (dirty && seen) render(); return; } // one still frame
    const dt = min((now - (last || now - 16)) / 1000, .05); last = now;
    if (scan >= 0 && (scan += dt * 1000 / SCAN * (queue ? 2.6 : 1)) >= 1) { A = B; scan = -1; if (queue) { B = queue; queue = null; scan = 0; } }
    if (!drag) {
      if (goal !== null) { turn += (goal - turn) * min(1, dt * 11); if (abs(goal - turn) < .002) goal = null; }
      else if (abs(vel) > .02) { turn += vel * dt; vel *= exp(-dt * 2.4); }
      else if (now > hold) { const home = TAU * round(turn / TAU); turn = home + (turn - home) * exp(-dt * 1.5); if (abs(turn - home) < .002) turn = 0; }
      if (fixed === null) phase = (phase + dt * TAU / 9) % TAU;
    }
    render(); raf = requestAnimationFrame(tick);
  }
  function kick() { dirty = true; if (!raf && !dead && seen && !document.hidden) raf = requestAnimationFrame(tick); }
  function stop() { cancelAnimationFrame(raf); raf = last = 0; }
  function setShape(s, o) {
    if (dead || !s) return;
    const p = pack(s); shape = s; if ('' + p === '' + (queue || B)) return;
    if (!live() || (o && o.animate === false)) { A = B = p; scan = -1; queue = null; } else if (scan >= 0) queue = p; else { B = p; scan = 0; }
    kick();
  }
  function init() {
    gl = el.getContext('webgl', { antialias: true, powerPreference: 'low-power' });
    if (!gl) ctx = el.getContext('2d'); else if (!gl.isContextLost()) { draw = renderer(gl); LOST.set(el, gl.getExtension('WEBGL_lose_context')); }
  }
  const resize = () => { if (dead) return; size(); if (dirty) { if (seen) render(); kick(); } };

  init(); size();
  on(el, 'webglcontextlost', e => { e.preventDefault(); draw = null; stop(); });
  on(el, 'webglcontextrestored', () => { init(); kick(); });
  if (gl && !draw && LOST.get(el)) setTimeout(() => dead || LOST.get(el).restoreContext());
  on(document, 'visibilitychange', () => document.hidden ? stop() : kick());
  [new IntersectionObserver(es => { seen = es.pop().isIntersecting; seen ? kick() : stop(); }), new ResizeObserver(resize)].forEach(o => { o.observe(el); off.push(() => o.disconnect()); });

  if (opt.interactive !== false && gl) {
    el.style.touchAction = 'pan-y'; el.style.cursor = 'grab';
    el.tabIndex = 0; el.setAttribute('role', 'img');
    if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', '3D view of the jeans. Arrow keys turn it.');
    on(el, 'pointerdown', e => { if (!e.button) drag = { id: e.pointerId, x: e.clientX, t: e.timeStamp }; });
    on(el, 'pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!e.buttons) return up(e); // released outside the el
      const dx = e.clientX - drag.x, dt = max(e.timeStamp - drag.t, 1) / 1000;
      if (!drag.go) { if (abs(dx) < 4) return; drag.go = true; vel = 0; goal = null; el.setPointerCapture(drag.id); }
      else { const a = dx * 3.6 / max(el.clientWidth, 200); turn += a; vel = mix(vel, clamp(a / dt, -9, 9), .5); }
      drag.x = e.clientX; drag.t = e.timeStamp; kick();
    });
    const up = e => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.go) { if (e.timeStamp - drag.t > 90 || reduce) vel = 0; hold = performance.now() + 1600; }
      drag = null; kick();
    };
    on(el, 'pointerup', up); on(el, 'pointercancel', up);
    on(el, 'keydown', e => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault(); vel = 0; hold = performance.now() + 5000;
      const to = (goal === null ? turn : goal) + d * PI / 12; if (live()) goal = to; else turn = to; kick();
    });
  }
  kick();
  return {
    setShape, resize,
    setTurn(r) { fixed = r ?? null; turn = vel = 0; goal = null; kick(); },
    highlight(n) { hi = { waist: 1, hem: 2, length: 3 }[n] || 0; kick(); },
    pause() { paused = true; stop(); },
    resume() { paused = false; kick(); },
    destroy() {
      if (dead) return; dead = true; stop(); off.forEach(f => f()); draw = null;
      el.addEventListener('webglcontextlost', e => e.preventDefault(), { once: true }); // so it may be restored
      if (LOST.get(el)) LOST.get(el).loseContext();
    },
    get shape() { return shape; }
  };
}
window.FitHolo = { supported, shapeFor, create };
})();
