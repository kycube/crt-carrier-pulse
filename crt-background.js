// CRT Carrier Pulse — live WebGL2 background.
// CPU: synthetic voice, signal condition and event timing (once per frame, cheap).
// GPU: one fragment shader draws the tube; a one-time pass bakes the static glass (haze, dust, purity).
(function () {
  'use strict';

  // ---------------------------------------------------------------- shared maths (mirrors the shader)
  const PI = Math.PI, TAU6 = 2 * Math.PI * 6;
  const gs = (v) => Math.exp(-v * v);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  function hash(a, b, c) {
    let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function vnoise(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, seed), b = hash(xi + 1, yi, seed), c = hash(xi, yi + 1, seed), d = hash(xi + 1, yi + 1, seed);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  // ---------------------------------------------------------------- synthetic voice
  const SYL = 0.28, SP = 0.15, KOFF = 40, NK = 81;
  const talkGate = (tt) => sstep(0.36, 0.5, vnoise(tt * 0.24, 0.5, 901));

  function voiceAt(t, kicks, duck) {
    const j = Math.floor(t / SYL);
    let E = 0, sib = 0, atk = 0;
    const syl = (dt, g, loud, n) => {
      const a = 1 - Math.exp(-dt / 0.06);
      E += g * loud * a * Math.exp(-dt / 0.3);
      if (dt < 0.14) atk = Math.max(atk, g * loud * a * (1 - dt / 0.14) * (hash(n, 3, 909) > 0.6 ? 1 : 0.2));
      const sh = hash(n, 2, 904);
      if (sh > 0.45) sib += g * (sh - 0.45) * 2 * a * Math.exp(-dt / 0.18);
    };
    for (let n = j - 7; n <= j; n++) {
      const dt = t - n * SYL; if (dt < 0) continue;
      const g = talkGate(n * SYL); if (g <= 0) continue;
      syl(dt, g, 0.3 + 0.7 * Math.pow(hash(n, 1, 902), 0.7), n);
    }
    // page interactions inject a short burst of "speech"
    for (const k of kicks) {
      for (let s = 0; s < k.n; s++) {
        const dt = t - (k.t + s * SYL * 0.85); if (dt < 0 || dt > 2) continue;
        const id = (k.seed + s) | 0;
        syl(dt, 1, (s === 0 ? 1 : 0.45 + 0.55 * hash(id, 1, 912)) * k.amp, id);
      }
    }
    const fj = sstep(0, 1, t / SYL - j);
    const F = (n, s, lo, hi) => lo + (hi - lo) * hash(n, s, 905);
    const d = 1 - 0.45 * duck;
    return {
      E: Math.min(1.2, E * 0.95) * d, sib: Math.min(1.1, sib) * d, atk: atk * d,
      f1: F(j - 1, 1, 0.1, 0.55) + (F(j, 1, 0.1, 0.55) - F(j - 1, 1, 0.1, 0.55)) * fj,
      f2: F(j - 1, 2, 0.45, 0.95) + (F(j, 2, 0.45, 0.95) - F(j - 1, 2, 0.45, 0.95)) * fj,
    };
  }
  function bandLevel(k, t, V, ex, b0) {
    const xk = (k + 0.5) * SP, fr = clamp((xk - b0 + 0.24) / (ex - b0 + 0.24), 0, 1);
    const form = 0.35 + 0.9 * gs((fr - V.f1) / 0.24) + 0.6 * gs((fr - V.f2) / 0.16);
    const flick = 0.45 + 1.1 * vnoise(t * 5, k, 903);
    const room = 0.6 + 0.8 * vnoise(t * 0.5, 0.5, 972);
    const hiss = 0.04 + room * (0.15 * Math.pow(vnoise(t * 3.5, k, 970), 1.5) + 0.12 * Math.pow(vnoise(t * 9, k, 971), 3));
    return hiss + V.E * form * flick * 0.8;
  }
  function spikeLevel(k, t, V) {
    const on = 0.15 + 0.85 * sstep(0.35, 0.6, vnoise(t / SYL * 0.8, k, 907));
    return 0.03 * hash(k, 5, 908) + 0.16 * Math.pow(vnoise(t * 2.5, k, 973), 3) + (0.45 * V.E + V.sib) * on * (0.2 + 0.8 * vnoise(t * 6, k, 906));
  }

  // One event per time slot, placed at a random moment inside it (deterministic in t).
  function slotEvent(t, slot, seed, chance, durLo, durHi) {
    const s = Math.floor(t / slot);
    for (let q = s; q >= s - 1; q--) {
      if (hash(q, 0, seed) > chance) continue;
      const st = q * slot + slot * (0.15 + 0.7 * hash(q, 1, seed));
      const dur = durLo + (durHi - durLo) * hash(q, 2, seed);
      const p = (t - st) / dur;
      if (p >= 0 && p <= 1) return { p, dur, r: hash(q, 3, seed), r2: hash(q, 4, seed) };
    }
    return null;
  }

  // ---------------------------------------------------------------- shaders
  const VERT = `#version 300 es
in vec2 aP; void main(){ gl_Position = vec4(aP, 0.0, 1.0); }`;

  const COMMON = `#version 300 es
precision highp float; precision highp int;
const float PI = 3.14159265, TAU = 6.28318531, SP = 0.15;
float gs(float v){ return exp(-v*v); }
float sst(float a, float b, float x){ float t = clamp((x-a)/(b-a), 0.0, 1.0); return t*t*(3.0-2.0*t); }
float hash(int a, int b, int c){
  uint h = (uint(a)*374761393u) ^ (uint(b)*668265263u) ^ (uint(c)*1274126177u);
  h = (h ^ (h >> 13u)) * 1274126177u; h ^= h >> 16u;
  return float(h) * (1.0/4294967296.0);
}
float vnoise(float x, float y, int s){
  float fx = floor(x), fy = floor(y); int xi = int(fx), yi = int(fy);
  float xf = x-fx, yf = y-fy, u = xf*xf*(3.0-2.0*xf), v = yf*yf*(3.0-2.0*yf);
  float a = hash(xi,yi,s), b = hash(xi+1,yi,s), c = hash(xi,yi+1,s), d = hash(xi+1,yi+1,s);
  return a + (b-a)*u + (c-a)*v + (a-b-c+d)*u*v;
}
float fbm(float x, float y, int s){ return 0.5*vnoise(x,y,s) + 0.3*vnoise(2.03*x,2.03*y,s+1) + 0.2*vnoise(4.1*x,4.1*y,s+2); }
`;

  // Static glass, baked once per resize: R haze, G dust/fibre, B/A colour-purity axes.
  const GLASS = COMMON + `
uniform vec2 uRes; uniform float uK; uniform vec4 uTube;
out vec4 o;
void main(){
  vec2 f = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float X = (f.x - uTube.x)/uK, Y = (f.y - uTube.y)/uK;          // CSS px from tube centre
  float haze = fbm(X/240.0 + 3.1, Y/240.0, 991);
  float dc = floor(X/9.0), dr = floor(Y/9.0); int ic = int(dc), ir = int(dr);
  float mote = 0.0;
  if (hash(ic, ir, 993) > 0.993) {
    vec2 c = vec2((dc + hash(ic,ir,994))*9.0, (dr + hash(ic,ir,995))*9.0);
    mote = gs(length(vec2(X,Y) - c) / (0.6 + 1.6*hash(ic,ir,996)));
  }
  float fb = fbm(X/60.0, Y/60.0, 997);
  float fiber = pow(sst(0.47,0.5,fb)*sst(0.53,0.5,fb), 2.0) * sst(0.6,0.8,fbm(X/300.0, Y/300.0, 998));
  float p1 = fbm(X/500.0, Y/500.0, 1010)*2.0 - 1.0, p2 = fbm(X/500.0 + 5.0, Y/500.0, 1020)*2.0 - 1.0;
  o = vec4(haze, clamp((1.1*mote + 0.14*fiber)/1.3, 0.0, 1.0), 0.5 + 0.5*p1, 0.5 + 0.5*p2);
}`;

  const FRAG = COMMON + `
uniform vec2 uRes; uniform float uT; uniform int uFrame;
uniform vec4 uTube;          // centre x, y, half w, half h (render px)
uniform float uS, uP, uK;    // scale unit, phosphor pitch (px), render px per CSS px
uniform int uVert, uQ;
uniform vec4 uLV[81];        // per band: live level, afterglow peak, spike, spike peak
uniform vec4 uA;             // E, attack, dip, gain
uniform vec4 uB;             // drift, ghost amount, ghost offset, bend
uniform vec4 uC;             // ex, lobe/spike boundary, ey, flash
uniform vec4 uD;             // hum pos, shutter pos, warm-up, extra jitter
uniform vec4 uPow;           // h size, v size, HV raster flash, snow
uniform vec4 uPow2;          // defocus, afterglow ghost, persistence tint, collapsed-line halo
uniform vec2 uPowC;          // spot drift while collapsing
uniform vec4 uRoll;          // offset, blank height, shear, hook
uniform vec4 uMag2;          // stray-field amount, degauss amplitude, degauss time, roll unlock
uniform vec4 uDimR[4]; uniform int uDimN; uniform float uDimAmt;
uniform highp sampler2D uGlass;
out vec4 o;

vec4 lvAt(float kc){ float k0 = floor(kc); float f = sst(0.0, 1.0, kc-k0);
  return mix(uLV[clamp(int(k0)+40, 0, 80)], uLV[clamp(int(k0)+41, 0, 80)], f); }
vec3 spec(float nm){
  nm = clamp(nm, 380.0, 700.0); vec3 c;
  if (nm < 440.0) c = vec3(-(nm-440.0)/60.0, 0.0, 1.0);
  else if (nm < 490.0) c = vec3(0.0, (nm-440.0)/50.0, 1.0);
  else if (nm < 510.0) c = vec3(0.0, 1.0, -(nm-510.0)/20.0);
  else if (nm < 580.0) c = vec3((nm-510.0)/70.0, 1.0, 0.0);
  else if (nm < 645.0) c = vec3(1.0, -(nm-645.0)/65.0, 0.0);
  else c = vec3(1.0, 0.0, 0.0);
  return pow(max(c, vec3(1e-6)), vec3(0.8));
}
float lum(vec3 c){ return 0.3*c.r + 0.59*c.g + 0.11*c.b; }
float mx3(vec3 c){ return max(c.r, max(c.g, c.b)); }
vec3 spindle(float Hv, float dy, float dx, float bl){
  float Hk = (0.06 + 0.9*Hv)*(1.0 + 0.15*bl);
  float taper = max(0.0, 1.0 - abs(dy)/Hk*(dy > 0.0 ? 1.25 : 1.0));
  float w = 0.003 + 0.024*pow(taper, 1.4)*min(1.0, 0.4 + Hv), sw = 0.003 + 0.012*bl;
  return vec3(sst(w+sw, w-sw*0.5, dx)*(0.35 + 0.65*taper)*sst(0.0, 0.12, taper), w, Hk);
}

vec3 pulse(float x, float y, float bl){
  float t = uT, E = uA.x, atk = uA.y, b0 = uC.y;
  float yc = 0.015*sin(0.5*x + 0.25*t), dy = y - yc, u = -dy;
  float s = abs(sin(x/SP*PI)), kc = x/SP - 0.5, k = floor(kc + 0.5);
  vec4 lv = lvAt(kc); float L = lv.x, Pk = lv.y;
  float lobeAmt = sst(b0 - 0.25, b0 + 0.2, x), soft = 0.014 + 0.06*bl;
  vec3 col = vec3(0.0);
  if (lobeAmt > 0.0) {
    float mL = sst(0.5, 1.0, L)*0.7, mP = sst(0.5, 1.0, Pk)*0.7;
    if (u > -0.05) {                                                   // warm lobes above
      float dome = 1.0 - pow(1.0 - s, 1.8);
      float rag = 0.86 + 0.28*vnoise(x*55.0, t*5.0, 980) + 0.1*(vnoise(x*160.0, t*11.0, 981) - 0.5);
      float top = (0.004 + 0.4*L)*(dome*(1.0-mL) + mL)*rag, topP = (0.004 + 0.4*Pk)*(dome*(1.0-mP) + mP);
      float base = sst(-0.006 - soft, 0.0, u);
      float live = sst(top + soft, top - soft, u)*base;
      float gh = max(0.0, sst(topP + soft, topP - soft, u)*base - live);
      float hn = clamp(u/max(top, 1e-3), 0.0, 1.0);
      vec3 c = mix(spec(606.0 + 44.0*hn), vec3(1.0, 0.8, 0.52), gs(u/(0.014 + 0.6*soft))*0.4);
      col += c*lobeAmt*live*(0.65 + 0.35*(1.0-hn))*(0.45 + 0.7*L);
      col += spec(652.0)*lobeAmt*gh*0.32;
    }
    if (dy > -0.05) {                                                  // cool lobes below
      float sd = pow(s, 0.22);
      float rag = 0.86 + 0.28*vnoise(x*50.0, t*5.0, 982) + 0.1*(vnoise(x*150.0, t*11.0, 983) - 0.5);
      float bot = (0.004 + 0.44*L)*(sd*(1.0-mL) + mL)*rag, botP = (0.004 + 0.44*Pk)*(sd*(1.0-mP) + mP);
      float base = sst(-0.006 - soft, 0.0, dy);
      float live = sst(bot + soft + 0.3*bot, bot - soft - 0.3*bot, dy)*base;
      float gh = max(0.0, sst(botP + soft, botP - soft, dy)*base - live);
      float hn = clamp(dy/max(bot, 1e-3), 0.0, 1.0);
      vec3 c = mix(spec(458.0 + 8.0*hn), vec3(1.0, 0.35, 0.75), gs(dy/(0.06 + soft))*0.75);
      col += c*lobeAmt*live*(0.6 + 0.4*(1.0-hn))*(0.45 + 0.75*L);
      col += spec(448.0)*lobeAmt*gh*0.3;
      col += spec(540.0)*lobeAmt*0.16*min(1.0, L*1.5)*gs((dy - bot)/(0.012 + soft))*sst(0.3, 0.8, s);
    }
  }
  float spikeAmt = 1.0 - sst(b0 - 0.15, b0 + 0.25, x);
  if (spikeAmt > 0.001) {                                              // sibilant spindles
    float dx = abs(x - (k + 0.5)*SP);
    vec4 lk = uLV[clamp(int(k)+40, 0, 80)];
    vec3 s1 = spindle(lk.z, dy, dx, bl), s2 = spindle(lk.w, dy, dx, bl);
    float core = gs(dx/(0.35*s1.y + 0.003 + 0.012*bl))*gs(dy/(0.18*s1.z));
    col += mix(spec(462.0), vec3(1.0, 0.82, 0.86), core*0.8)*spikeAmt*s1.x*1.1;
    col += spec(452.0)*spikeAmt*max(0.0, s2.x - s1.x)*0.3;
    col += vec3(1.0, 0.55, 0.2)*spikeAmt*(0.4 + lk.z)*gs(dx/(0.022 + 0.012*bl))*gs(dy/0.02);
  }
  // carrier: uneven width, travelling hot knots, warm-to-white across its thickness
  float cw = (0.006 + 0.03*bl)*(0.75 + 0.5*vnoise(x*18.0 - t*0.7, t*1.3, 975));
  float knots = 0.78 + 0.44*vnoise(x*9.0 + t*1.1, 3.0, 976);
  float ci = gs(dy/cw)*(0.55 + 0.5*E)*(0.88 + 0.24*vnoise(x*3.0 + t*2.0, t*7.0, 974))*knots;
  col += mix(spec(618.0), spec(598.0), gs(dy/(cw*0.45))) * ci;
  col += vec3(1.0, 0.45, 0.15)*(gs(dy/0.018)*(0.07 + 0.1*atk) + gs(dy/0.28)*0.05*(0.3 + E));
  return col;
}

vec3 picture(float x, float y, float bl){
  float t = uT, dip = uA.z;
  y += uB.x;
  x += (vnoise(y*70.0, t*9.0, 954) - 0.5)*(0.005 + 0.035*dip + uD.w)
     + 0.05*uB.w*sin(y*7.0 + t*3.1)*gs((y + 0.15)/0.6);
  int row = int(floor(y/0.04)), gt = int(floor(t*5.0));
  if (hash(row, gt, 11) > 0.988 - 0.04*uA.y - 0.06*dip) x += (hash(row, gt, 12) - 0.5)*0.22;
  x += 0.0025*sin(y*90.0 + 5.0*t) + 0.006*(fbm(x*4.0, y*7.0 + t*0.4, 31) - 0.5);
  vec3 c = pulse(x, y, bl);
  float m = 0.8 + 0.4*fbm(x*9.0, y*9.0 - 0.15*t, 41)/(1.0 + bl);
  float drop = (hash(int(floor(y/0.011)), int(floor(t*4.0)), 21) > 0.988 - 0.03*dip ? 0.55 : 1.0)*uA.w;
  return c*m*drop;
}

// Tube coordinates → picture coordinates: stray field, degauss, vertical roll, horizontal-hold shear, power collapse.
vec2 toPic(vec2 p, out float vis, out float vbi){
  // stray magnetic field: slow, smooth displacement of the whole raster
  p += uMag2.x*vec2(vnoise(p.x*1.1 + uT*0.04, p.y*1.1, 1301) - 0.5, vnoise(p.x*1.1, p.y*1.1 - uT*0.04, 1302) - 0.5);
  // degauss: the raster rings and settles
  float dg = uMag2.y, dt = uMag2.z;
  p += dg*vec2(0.06*sin(p.y*3.0 + dt*52.0) + 0.03*sin(p.y*7.0 - dt*71.0), 0.035*sin(p.x*2.5 + dt*47.0));
  // vertical hold: the frame slides, the blanking interval shows between frames
  float ey = uC.z, Fh = 2.0*ey + uRoll.y;
  float yy = mod(p.y + ey + uRoll.x, Fh) - ey;
  vis = 1.0; vbi = 0.0;
  if (uRoll.y > 0.0 && yy > ey) { vis = 0.0; vbi = (yy - ey)/uRoll.y; }
  // lines just after the interval hook sideways while horizontal sync recovers
  p.x += uRoll.w*exp(-(yy + ey)/0.1)*(1.0 + 0.4*sin(yy*45.0));
  p.y = yy;
  p.x += uRoll.z*(p.y + ey);
  // power: deflection size. A collapsing frame is not a clean line: thickness and height wander along it.
  float cl = sst(0.5, 0.03, uPow.y);
  p -= uPowC;
  p.y -= cl*(0.012*sin(p.x*1.9 + 0.6) + 0.006*(vnoise(p.x*5.0, uT*1.7, 1312) - 0.5));
  float vs = uPow.y*(1.0 + cl*1.3*(vnoise(p.x*2.6 + uT*0.6, 0.5, 1311) - 0.45));
  p.x /= max(uPow.x, 1e-3); p.y /= max(vs, 1e-3);
  vis *= sst(uC.x + 0.02, uC.x - 0.1, abs(p.x)) * sst(ey*1.4, ey*1.1, abs(p.y));
  return p;
}

void main(){
  vec2 f = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float t = uT; int frame = uFrame;
  float X = f.x - uTube.x, Y = f.y - uTube.y, hw = uTube.z, hh = uTube.w, mn = min(hw, hh);
  float rad = 0.2*mn, feather = 0.28*mn;
  vec2 q = vec2(abs(X) - (hw - rad), abs(Y) - (hh - rad));
  float sdf = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
  float edge = sst(0.0, -feather, sdf);
  float pool = sst(1.02, 0.25, length(vec2(X/hw, Y/hh)));            // oval falloff: power-up glow and snow never trace the tube outline
  float pon = sst(0.0, 0.15, uPow.z + uPow.w);                         // 1 while the set is powering up
  if (edge <= 0.0) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  float S = uS, P = uP, K = uK, E = uA.x, dip = uA.z, ex = uC.x;
  float TX = uVert == 1 ? Y : X, TY = uVert == 1 ? -X : Y;            // tube space (px)
  float Lp = P*0.27, line = floor(TY/Lp), lph = TY/Lp - line - 0.5;
  float comb = (((int(line) + frame) & 1) != 0 ? 1.0 : -1.0)*(0.0012 + 0.0028*E + 0.006*dip);
  vec2 tp = vec2(TX/S, TY/S);
  float vis, vbi; vec2 pp = toPic(tp + vec2(comb, 0.0), vis, vbi);
  float soften = sst(0.25, 1.0, uPow2.x)*sst(0.5, 0.03, uPow.y);      // collapsed and out of focus: no crisp core
  vis *= 1.0 - 0.9*soften;
  float dfo = clamp(1.0 - gs((tp.y - 0.3 - 0.1*tp.x)/0.26) + 0.55*uPow2.x, 0.0, 1.0);   // depth of field (camera) + cold-cathode defocus

  // irregular phosphor speckle (fixed to the glass)
  float a = P*0.6, h = a*0.8660254, soft = 0.45*K + dfo*0.25*P;
  float best = 1e9, bd = 0.0, br = 1.0; vec2 bc = vec2(0.0); int bi = 0, bj = 0;
  int j0 = int(floor(TY/h + 0.5));
  for (int dj = -1; dj <= 1; dj++) {
    int j = j0 + dj; float off = (j & 1) != 0 ? 0.5 : 0.0; int i0 = int(floor(TX/a - off + 0.5));
    for (int di = -1; di <= 1; di++) {
      int i = i0 + di;
      vec2 c = vec2((float(i) + off + (hash(i,j,1) - 0.5)*0.5)*a, (float(j) + (hash(i,j,2) - 0.5)*0.5)*h);
      float dd = length(vec2(TX - c.x, (TY - c.y)*0.78)), rr = a*(0.2 + 0.14*hash(i,j,3)), sd = dd - rr;
      if (sd < best) { best = sd; bc = c; bi = i; bj = j; bd = dd; br = rr; }
    }
  }
  float ap = sst(soft, -soft, best), core = 0.7 + 0.6*gs(clamp(bd/br, 0.0, 1.5)*1.3);
  float hg = hash(bi, bj, 4), gain = hg < 0.06 ? 0.15 : 0.6 + 0.7*hg;
  vec3 tint = vec3(0.88 + 0.24*hash(bi,bj,5), 0.88 + 0.24*hash(bi,bj,6), 0.88 + 0.24*hash(bi,bj,7));

  float streak = 0.8 + 0.4*vnoise(pp.x*7.0 - t*0.9, line*0.55, 44);
  float dv, dvb; vec2 dpp = toPic(bc/S, dv, dvb); dv *= 1.0 - 0.9*soften;
  vec3 dotc = picture(dpp.x, dpp.y, 0.0)*dv;
  vec3 base = picture(pp.x, pp.y, 0.15 + 1.6*dfo + uPow2.x)*vis;
  vec3 bloom = picture(pp.x, pp.y, 5.0)*vis;
  vec3 ghost = uQ >= 2 ? picture(pp.x - uB.z, pp.y, 0.5 + 1.2*dfo)*vis : vec3(0.0);
  float lb = lum(base);
  if (uQ >= 1) {                                                       // chroma lags luma
    vec3 cs = picture(pp.x - 0.028, pp.y, 0.9 + 1.6*dfo)*vis;
    float kk = (lb + 0.015)/(lum(cs) + 0.015);
    base = base*0.5 + cs*kk*0.5 + (cs - base)*0.08;
  }
  vec4 gl = texelFetch(uGlass, ivec2(gl_FragCoord.xy), 0);
  float haze = 0.55 + 0.9*gl.r;
  float bw = 0.2 + 0.22*min(1.0, lb*1.4);
  float scan = mix(1.0 - 0.5*(1.0 - dfo*0.8)*(1.0 - gs(lph/bw)), 1.0, sst(0.3, 0.03, uPow.y));   // collapsed: every line lands on the same rows
  float stri = 1.0 + 0.14*(1.0 - dfo)*sin(TAU*TX/(2.6*K));
  float dk = ap*core*gain*(1.0 - dfo)*1.25*(0.55 + 0.45*scan);
  float fillK = (0.42 + 0.58*dfo)*stri*scan;
  float sparkle = pow(hash(int(bc.x), int(bc.y), frame), 30.0)*0.8*ap*(1.0 - dfo)*sst(0.05, 0.4, mx3(base));
  vec3 col = (base*streak + ghost*uB.y)*fillK + dotc*tint*dk*streak + bloom*0.32*haze + sparkle + lum(bloom)*gl.g*1.3*vec3(1.0, 0.9, 0.8);

  // blanking interval while rolling: black, serrated sync band, and the data lines that ride in it
  if (vbi > 0.0) {
    float ln = vbi*24.0, li = floor(ln), thin = gs((ln - li - 0.5)/0.24), xr = tp.x + ex;
    float vb = 0.06*sst(0.2, 0.24, vbi)*sst(0.46, 0.42, vbi)*step(0.5, fract(xr*9.0));      // equalising / sync serrations
    if (li == 15.0) vb += 0.45*thin*step(0.5, hash(int(floor(xr*55.0)), int(t*3.0), 1402));   // teletext-like dots
    if (li == 18.0) vb += 0.3*thin*step(0.0, sin(xr*60.0))*sst(0.1, 0.25, xr)*sst(0.9, 0.7, xr/(2.0*ex));  // clock run-in
    if (li == 20.0 || li == 21.0) vb += 0.6*thin*step(0.42, hash(int(floor(xr*13.0)), int(li), 1401))*sst(0.2, 0.35, xr); // caption bits
    col += vec3(0.85, 0.88, 0.95)*vb*(0.5 + 0.5*scan)*1.8*mix(1.0, pool, pon);
  }
  // vertical retrace lines show faintly while sync is lost
  float rtr = max(0.05*uMag2.w*mix(1.0, pool, pon), 0.16*uPow.z*pool);
  if (rtr > 0.0) {
    float ru = (pp.y + uC.z)/(2.0*uC.z), rph = ru*13.0 + (tp.x + ex)/(2.0*ex);
    col += vec3(0.8, 0.85, 0.9)*rtr*gs((fract(rph) - 0.5)/0.035)*(0.5 + 0.5*scan);
  }
  // phosphor burn-in where the carrier always sits (glass-fixed)
  float burn = 0.05*gs(tp.y/0.035)*sst(1.05, 0.85, abs(tp.x/ex))*sst(0.3, 1.0, uPow.x*uPow.y);   // only visible while the raster is lit
  col += burn*vec3(1.0, 0.55, 0.3);
  // power: beam energy squeezed into a smaller raster gets brighter; the cathode sets overall emission
  float squeeze = min(5.0, 1.0/(0.15 + 0.85*uPow.x*uPow.y));
  col *= squeeze*uD.z;
  float speck = 0.45 + 0.75*ap*core*gain;
  // HV comes up before the cathode: an empty raster glows grey for a moment
  if (uPow.z > 0.0) {
    float rb = sst(ex*uPow.x + 0.06, ex*uPow.x - 0.04, abs(tp.x))*sst(uC.z*uPow.y + 0.05, uC.z*uPow.y - 0.05, abs(tp.y));
    col += uPow.z*rb*pool*vec3(0.5, 0.56, 0.62)*(0.35 + 0.65*scan)*(0.7 + 0.3*speck)*(0.75 + 0.5*fbm(tp.x*1.5, tp.y*1.5 + t*0.5, 1330))*0.42;
  }
  // collapsed beam: defocused glow around the line/smudge, sitting in the phosphor
  if (uPow2.w > 0.0) {
    vec2 hq = tp - uPowC;
    float hx = ex*uPow.x, wq = 0.03 + 0.1*uPow2.x, th = uC.z*uPow.y + 0.012 + 0.05*uPow2.x;
    float hl = gs(hq.y/th)*sst(hx + wq, max(hx - wq, 0.0), abs(hq.x));
    float hc = gs(hq.y/(th*0.35))*sst(hx + wq*0.4, max(hx - wq*0.6, 0.0), abs(hq.x));
    col += uPow2.w*uD.z*(vec3(1.0, 0.66, 0.42)*hl*0.6 + vec3(1.0, 0.84, 0.68)*hc*(1.6 + 2.6*soften))*speck;
  }
  // afterglow: the last full picture hangs in the phosphor for a moment
  if (uPow2.y > 0.0) col += uPow2.y*picture(tp.x, tp.y, 1.2)*speck*vec3(0.85, 1.0, 0.7);
  // persistence: the green phosphor outlasts red and blue
  col = mix(col, lum(col)*vec3(0.78, 1.05, 0.5), uPow2.z);
  col += max(0.0, mx3(col) - 1.35)*0.35*vec3(1.0, 0.9, 0.8);
  // colour purity: magnetised patches near the corners, and the degauss swirl
  float pw = sst(0.5, 1.05, length(vec2(X/hw, Y/hh)))*(0.4 + 0.9*gl.r)*0.5;
  vec2 pa = gl.ba*2.0 - 1.0;
  vec3 pur = pw*0.9*vec3(pa.x, pa.y, -0.5*(pa.x + pa.y));
  float blot = fbm(tp.x*2.2 + 4.0, tp.y*2.2, 1305);
  float phd = atan(tp.y, tp.x + 1e-5)*2.0 + length(tp)*4.0 + 2.0*blot - uMag2.z*22.0;   // degauss: screen-wide swirl as it settles
  pur += uMag2.y*0.6*vec3(cos(phd), 0.75*cos(phd + 2.094), cos(phd + 4.189))*(0.6 + 0.8*blot);
  col *= max(vec3(0.0), 1.0 + pur);

  // display-space modulation: hum bar, RF interference, camera-shutter beat, plosive flash, text dimming
  float hum = 1.0 + 0.12*gs((Y/S - uD.x)/0.3);
  float intf = 1.0 + 0.05*sin(TAU*(f.y + 0.18*f.x)/(2.7*K) + t*16.0);
  float shut = 1.0 - 0.08*gs((Y/S - uD.y)/0.2)*(0.8 + 0.2*sin(f.y*0.9/K));
  float dim = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uDimN) break;
    vec4 rr = uDimR[i]; vec2 c = (rr.xy + rr.zw)*0.5, hs = (rr.zw - rr.xy)*0.5;
    vec2 qq = abs(f - c) - hs + 24.0*K;
    float sdr = length(max(qq, 0.0)) + min(max(qq.x, qq.y), 0.0) - 24.0*K;
    dim = max(dim, sst(70.0*K, -10.0*K, sdr));
  }
  float kx = edge*hum*intf*shut*uC.w*(1.0 - uDimAmt*dim);

  // tone map: partly hue-preserving so hot regions keep colour and only the very core goes white
  vec3 c = col*kx;
  vec3 per = max(vec3(0.0), (pow(1.0 - exp(-1.5*c), vec3(1.2)) - 0.01)/0.99);
  float m = mx3(c), tm = max(0.0, (pow(1.0 - exp(-1.5*m), 1.2) - 0.01)/0.99);
  vec3 hp = c*(tm/max(m, 1e-5));
  vec3 outc = mix(per, hp, 0.6);
  // raster survives in the highlights
  outc *= 1.0 - 0.3*(1.0 - gs(lph/0.3))*sst(0.45, 0.9, lum(outc))*(1.0 - dfo*0.6);

  // film grain, snow and streaks, sensor row noise, glass black
  int ix = int(f.x), iy = int(f.y);
  float lumo = (outc.r + outc.g + outc.b)/3.0, snowAmt = mix(dip, min(dip, 0.3) + max(dip - 0.3, 0.0)*pool, pon) + uPow.w*pool;
  float gn = (hash(ix, iy, frame + 3) + hash(ix, iy, frame + 4) - 1.0)*(0.018 + 0.1*sqrt(lumo)*(1.0 - lumo*0.5))*edge*(1.0 + 1.6*snowAmt);
  int sx = int(floor(f.x/(2.0*K))), sy = int(floor(f.y/(2.0*K)));
  float dash = hash(int(floor(f.x/(5.0 + 9.0*hash(sy, frame, 961))/K)), sy, frame + 11);
  float snow = snowAmt*edge*(0.05*pow(hash(sx, sy, frame + 9), 3.0) + 0.28*sst(0.9984, 0.9996, dash));
  snow += uPow.w*edge*pool*sqrt(uD.z)*(0.16*pow(hash(sx, sy, frame + 13), 2.0) + 0.05*hash(int(floor(f.x/(3.0*K))), sy, frame + 14));
  float rowN = (hash(iy, frame, 992) - 0.5)*0.012*edge, glass = 0.011*edge*(0.7 + 0.6*gl.r);
  outc += vec3(glass*0.8, glass, glass*0.95) + rowN + snow*vec3(1.0, 1.0, 1.05) + gn
        + vec3((hash(ix, iy, frame + 7) - 0.5)*0.018, 0.0, (hash(ix, iy, frame + 8) - 0.5)*0.018)*edge;
  outc *= sst(0.0, 0.08, max(max(uD.z, uPow.z*4.0), uPow2.y*3.0));          // a switched-off tube is dark glass, no grain
  o = vec4(clamp(outc, 0.0, 1.0), 1.0);
}`;

  // ---------------------------------------------------------------- engine
  class CRTBackground {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.o = Object.assign({ fps: 30, pitch: 12, marginFrac: 0.04, maxScale: 2, startScale: 1.25,
        dimSelector: '[data-crt-dim]', dimAmount: 0.55, timeOffset: 2, autoPower: true }, opts);
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!opts.preserve });
      if (!gl) throw new Error('WebGL2 unavailable');
      this.gl = gl;
      this.prog = this._program(VERT, FRAG);
      this.glassProg = this._program(VERT, GLASS);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      this.u = this._uniforms(this.prog, ['uRes', 'uT', 'uFrame', 'uTube', 'uS', 'uP', 'uK', 'uVert', 'uQ', 'uLV', 'uA', 'uB', 'uC', 'uD', 'uPow', 'uPow2', 'uPowC', 'uRoll', 'uMag2', 'uDimR', 'uDimN', 'uDimAmt', 'uGlass']);
      this.ug = this._uniforms(this.glassProg, ['uRes', 'uK', 'uTube']);
      this.lv = new Float32Array(NK * 4);
      this.dims = new Float32Array(16);
      this.K = Math.min(this.o.startScale, window.devicePixelRatio || 1, this.o.maxScale);
      this.Q = 2;
      this.kicks = []; this.hitUntil = -1; this.manual = {}; this.scrollV = 0; this.duck = 0;
      this.power = { state: this.o.autoPower ? 'on' : 'stable', t0: 0 };
      this.frame = 0; this.running = false; this.t0 = performance.now();
      this.perf = { acc: 0, n: 0, last: 0, lastAdjust: 0, fps: 0 };
      this.reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      this._insetProbe();
      this._resize = () => { this.needsLayout = true; };
      window.addEventListener('resize', this._resize);
      this.needsLayout = true;
    }

    _program(vs, fs) {
      const gl = this.gl, p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.bindAttribLocation(p, 0, 'aP'); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      return p;
    }
    _uniforms(p, names) { const u = {}; for (const n of names) u[n] = this.gl.getUniformLocation(p, n); return u; }
    _insetProbe() {
      const d = document.createElement('div');
      d.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
      document.body.appendChild(d); this.probe = d;
    }

    _layout() {
      const gl = this.gl, K = this.K;
      const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
      const W = Math.max(1, Math.round(cw * K)), H = Math.max(1, Math.round(ch * K));
      this.canvas.width = W; this.canvas.height = H; this.W = W; this.H = H;
      const cs = getComputedStyle(this.probe), ins = ['Top', 'Right', 'Bottom', 'Left'].map((s) => parseFloat(cs['padding' + s]) || 0);
      const m = this.o.marginFrac * Math.min(cw, ch);
      const L = ins[3] + m, R = cw - ins[1] - m, T = ins[0] + m, B = ch - ins[2] - m;
      const hw = (R - L) / 2 * K, hh = (B - T) / 2 * K;
      this.tube = [(L + R) / 2 * K, (T + B) / 2 * K, hw, hh];
      this.S = Math.min(hw, hh); this.vert = hh > hw * 1.15;
      this.ex = (this.vert ? hh : hw) / this.S; this.ey = (this.vert ? hw : hh) / this.S;
      // bake the glass
      if (this.glassTex) gl.deleteTexture(this.glassTex);
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.viewport(0, 0, W, H); gl.useProgram(this.glassProg);
      gl.uniform2f(this.ug.uRes, W, H); gl.uniform1f(this.ug.uK, K); gl.uniform4fv(this.ug.uTube, this.tube);
      this._draw();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
      this.glassTex = tex; this.needsLayout = false;
    }
    _draw() {
      const gl = this.gl;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // ---- public controls
    excite(amp = 1) { const t = this.now(); this.kicks.push({ t, n: 2 + Math.floor(Math.random() * 4), amp, seed: (Math.random() * 1e6) | 0 }); if (this.kicks.length > 8) this.kicks.shift(); }
    hit(dur = 0.14) { this.hitUntil = this.now() + dur; }
    trigger(kind) { this.manual[kind] = { t: this.now(), r: Math.random(), r2: Math.random() }; }
    powerOn() { this.power = { state: 'on', t0: this.now() }; if (!this.running) this.start(); }
    powerOff() { this.power = { state: 'off', t0: this.now() }; return new Promise((r) => setTimeout(r, 2200)); }
    setScroll(v, duck) { this.scrollV = v; this.duck = duck; }
    now() { return this.fixedT != null ? this.fixedT : (performance.now() - this.t0) / 1000 + this.o.timeOffset; }

    _manualP(kind, dur) { const m = this.manual[kind]; if (!m) return null; const p = (this.now() - m.t) / dur; return p >= 0 && p <= 1 ? { p, dur, r: m.r, r2: m.r2 } : null; }

    _state(t) {
      const ex = this.ex, ey = this.ey, b0 = -ex + 0.6 * ex;
      this.kicks = this.kicks.filter((k) => t - k.t < 4);
      const lags = [0, 0.08, 0.18, 0.32, 0.5], wts = [1, 0.82, 0.62, 0.42, 0.24];
      const Vs = lags.map((l) => voiceAt(t - l, this.kicks, this.duck));
      for (let i = 0; i < NK; i++) {
        const k = i - KOFF; let P = 0, HP = 0;
        for (let n = 0; n < lags.length; n++) {
          P = Math.max(P, wts[n] * bandLevel(k, t - lags[n], Vs[n], ex, b0));
          HP = Math.max(HP, wts[n] * spikeLevel(k, t - lags[n], Vs[n]));
        }
        this.lv[i * 4] = bandLevel(k, t, Vs[0], ex, b0); this.lv[i * 4 + 1] = P;
        this.lv[i * 4 + 2] = spikeLevel(k, t, Vs[0]); this.lv[i * 4 + 3] = HP;
      }
      // reception
      const weak = sstep(0.66, 0.86, vnoise(t * 0.3, 0.5, 950));
      const hb = Math.floor(t * 7);
      let hit = hash(hb, 1, 951) > 0.965 ? 0.5 + 0.5 * hash(hb, 2, 951) : 0;
      if (t < this.hitUntil) hit = Math.max(hit, 0.8);
      const scrollJ = Math.min(0.5, Math.abs(this.scrollV) / 2500);
      const floor = 0.2 + 0.12 * vnoise(t * 0.8, 0.5, 958);
      // ---- power. On: HV comes up (raster flash), cathode warms (picture fades in soft and oversized),
      // size breathes while the supply regulates, frame rolls into vertical lock, degauss thunk.
      // Off: vertical deflection dies first (uneven line), then horizontal (short soft smudge, off-centre),
      // the smudge and a ghost of the last picture fade through phosphor persistence.
      let hO = 1, vO = 1, flash = 0, snowP = 0, warm = 1, focus = 0, pGhost = 0, tint = 0, halo = 0, pcx = 0, pcy = 0, pDip = 0, pGain = 1, pRoll = null;
      const pw = this.power, pt = t - pw.t0, pseed = Math.floor(pw.t0 * 13) & 1023;
      if (pw.state === 'on') {
        const a = Math.max(0, pt - 0.35), b = Math.max(0, pt - 0.45);
        hO = 1 + 0.11 * Math.exp(-a / 0.45) * Math.cos(a * 7.5);
        vO = 1 + 0.15 * Math.exp(-b / 0.55) * Math.cos(b * 6.3);
        flash = sstep(0.05, 0.1, pt) * (1 - sstep(0.14, 0.42, pt));
        warm = Math.pow(sstep(0.12, 1.5, pt), 1.2);
        focus = 1.6 * (1 - sstep(0.35, 2.2, pt));
        snowP = sstep(0.2, 0.4, pt) * (1 - sstep(0.9, 1.9, pt));
        pDip = 0.7 * (1 - sstep(0.6, 2.0, pt));
        pGain = 0.1 + 0.9 * sstep(0.4, 1.3, pt);
        const q = (pt - 0.45) / 1.1;
        if (q > 0 && q < 1) pRoll = { p: 0.16 + 0.84 * q, dur: 1.1, r: 0.2, r2: 0.9 };
        if (pt > 3.5) this.power = { state: 'stable', t0: 0 };
      } else if (pw.state === 'off') {
        vO = 0.008 + 0.992 * (1 - sstep(0, 0.11, pt));
        hO = 0.035 + 0.965 * (1 - sstep(0.1, 0.38, pt)) - 0.015 * sstep(0.38, 1.2, pt);
        warm = (pt < 0.38 ? 1 : Math.exp(-(pt - 0.38) / 0.42)) * (1 - sstep(1.6, 2.15, pt));
        focus = 1.2 * sstep(0.05, 0.5, pt);
        pGhost = 0.3 * sstep(0, 0.04, pt) * Math.exp(-pt / 0.3) * (1 - sstep(1.4, 2.0, pt));
        tint = 0.8 * sstep(0.3, 1.0, pt);
        halo = 0.5 * sstep(0.03, 0.12, pt);
        const dr = sstep(0.08, 0.6, pt);
        pcx = dr * 0.09 * (vnoise(pt * 1.3, 0.5, 1320 + pseed) - 0.5);
        pcy = dr * 0.05 * (vnoise(pt * 1.1, 2.5, 1321 + pseed) - 0.5);
        pDip = 0.3 * (1 - sstep(0, 0.3, pt));
      }
      // vertical roll (channel slip) and horizontal-hold shear
      const auto = !this.noAuto;
      const roll = this._manualP('roll', 2.6) || pRoll || auto && slotEvent(t, 19, 1101, 0.75, 1.8, 3.4);
      const slip = this._manualP('slip', 0.6) || auto && slotEvent(t, 23, 1102, 0.6, 0.35, 0.7);
      const dgE = this._manualP('degauss', 2.4);
      // Vertical hold failure: bob while losing lock → slide at an uneven speed → snap back with a bounce.
      const barH = 0.17 * ey, Fh = 2 * ey + barH, fr = this.frame;
      let rollOff = 0, rollJ = 0, hook = 0, unlock = 0;
      if (roll) {
        const { p, dur, r, r2 } = roll, n = r > 0.8 ? 3 : r > 0.45 ? 2 : 1, dir = r2 > 0.35 ? 1 : -1, A = 0.16, B = 0.8;
        if (p < A) {
          unlock = p / A;
          rollOff = Fh * unlock * (0.05 * (vnoise(t * 14, 1, 1111) - 0.5) + 0.035 * (hash(fr, 1, 1112) - 0.5));
        } else if (p < B) {
          const v = (p - A) / (B - A);
          rollOff = Fh * (n * Math.pow(v, 1.35) + 0.04 * Math.sin(v * 17 + r * 9) * v * (1 - v) + 0.012 * (hash(fr, 2, 1112) - 0.5));
          unlock = 1;
        } else {
          const tau = (p - B) * dur;
          rollOff = Fh * (n + 0.08 * Math.exp(-tau / 0.09) * Math.sin(tau * TAU6) + (tau < 0.12 ? 0.02 * (hash(fr, 3, 1112) - 0.5) : 0));
          unlock = Math.exp(-tau / 0.15);
        }
        rollOff *= dir; rollJ = 0.55 * unlock; hook = 0.09 * unlock;
      }
      const shear = slip ? (slip.r - 0.5) * 0.7 * Math.sin(PI * slip.p) * (1 + 0.3 * Math.sin(slip.p * 30)) : 0;
      const dip = Math.max(floor, weak, hit, rollJ, Math.abs(shear) * 2, scrollJ, pDip);
      // Degauss: on power-up, or on demand. Strong ring that decays in about a second.
      let dgA = 0, dgT = 0;
      if (dgE) { dgT = dgE.p * dgE.dur; dgA = Math.exp(-dgT / 0.42) * sstep(0, 0.05, dgT); }
      if (pw.state === 'on') {
        const tau = pt - 0.8;
        if (tau > 0 && tau < 2.5) { const a = 0.75 * Math.exp(-tau / 0.42) * sstep(0, 0.05, tau); if (a > dgA) { dgA = a; dgT = tau; } }
      }
      return {
        A: [Vs[0].E, Vs[0].atk, dip, pGain * (1 - 0.28 * weak - 0.45 * hit + 0.1 * (vnoise(t * 2.2, 0.5, 953) - 0.5))],
        B: [0.035 * (vnoise(t * 0.35, 0.5, 952) - 0.5) + 0.01 * dip * Math.sin(t * 21) + (hit ? 0.025 * (hash(hb, 3, 951) - 0.5) : 0),
            0.12 + 0.22 * weak, 0.045 + 0.03 * vnoise(t * 0.2, 0.5, 956), Math.max(0, dip - 0.1) * (0.6 + 0.8 * vnoise(t * 1.5, 0.5, 957))],
        C: [ex, b0, ey, 1 + 0.25 * Vs[0].atk],
        D: [((0.04 * t + 0.3) % 1) * 3 - 1.5, 1.5 - ((0.023 * t + 0.7) % 1) * 3, warm, scrollJ * 0.03],
        Pow: [hO, vO, flash, snowP], Pow2: [focus, pGhost, tint, halo], PowC: [pcx, pcy], Roll: [rollOff, roll ? barH : 0, shear, hook], 
        Mag2: [0.008 + 0.014 * dip, dgA, dgT, unlock],
        off: pw.state === 'off' && pt > 2.2,
      };
    }

    _collectDims() {
      if (!this.o.dimSelector) return 0;
      const K = this.K, vh = innerHeight, els = document.querySelectorAll(this.o.dimSelector);
      let n = 0;
      for (const el of els) {
        if (n >= 4) break;
        const r = el.getBoundingClientRect();
        if (r.bottom < -50 || r.top > vh + 50 || r.width === 0) continue;
        this.dims.set([r.left * K, r.top * K, r.right * K, r.bottom * K], n * 4); n++;
      }
      return n;
    }

    render(t) {
      if (this.needsLayout) this._layout();
      const gl = this.gl, u = this.u, st = this._state(t);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.W, this.H); gl.useProgram(this.prog);
      gl.uniform2f(u.uRes, this.W, this.H); gl.uniform1f(u.uT, t); gl.uniform1i(u.uFrame, this.frame);
      gl.uniform4fv(u.uTube, this.tube); gl.uniform1f(u.uS, this.S); gl.uniform1f(u.uP, this.o.pitch * this.K); gl.uniform1f(u.uK, this.K);
      gl.uniform1i(u.uVert, this.vert ? 1 : 0); gl.uniform1i(u.uQ, this.Q);
      gl.uniform4fv(u.uLV, this.lv);
      gl.uniform4fv(u.uA, st.A); gl.uniform4fv(u.uB, st.B); gl.uniform4fv(u.uC, st.C); gl.uniform4fv(u.uD, st.D);
      gl.uniform4fv(u.uPow, st.Pow); gl.uniform4fv(u.uPow2, st.Pow2); gl.uniform2fv(u.uPowC, st.PowC); gl.uniform4fv(u.uRoll, st.Roll); gl.uniform4fv(u.uMag2, st.Mag2);
      const n = this._collectDims(); gl.uniform4fv(u.uDimR, this.dims); gl.uniform1i(u.uDimN, n); gl.uniform1f(u.uDimAmt, this.o.dimAmount);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.glassTex); gl.uniform1i(u.uGlass, 0);
      this._draw();
      return st;
    }

    // Single still frame (used for reduced motion and for review captures).
    renderStill(t, frame = 0) { this.fixedT = t; this.frame = frame; this.power = { state: 'stable', t0: 0 }; this.render(t); }

    start() {
      if (this.reduced) { this.renderStill(this.o.stillTime || 13.1); return; }
      if (this.running) return;
      this.running = true;
      if (this.power.state === 'on') this.power.t0 = this.now();
      let lastDraw = -1e9;
      const loop = (ms) => {
        if (!this.running) return;
        this.raf = requestAnimationFrame(loop);
        // adaptive resolution: watch the real frame interval
        const pf = this.perf;
        if (pf.last) { pf.acc += ms - pf.last; pf.n++; }
        pf.last = ms;
        if (pf.n >= 40) {
          const avg = pf.acc / pf.n; pf.fps = 1000 / Math.max(avg, 1000 / this.o.fps);
          const budget = 1000 / this.o.fps;
          if (ms - pf.lastAdjust > 1500) {
            if (avg > Math.max(24, budget * 0.72)) { this._degrade(); pf.lastAdjust = ms; }
            else if (avg < 1000 / 58 && ms - pf.lastAdjust > 6000) { this._upgrade(); pf.lastAdjust = ms; }
          }
          pf.acc = 0; pf.n = 0;
        }
        if (ms - lastDraw < 1000 / this.o.fps - 4) return;
        lastDraw = ms; this.frame++;
        const st = this.render(this.now());
        if (st.off) this.stop();
      };
      this.raf = requestAnimationFrame(loop);
    }
    stop() { this.running = false; cancelAnimationFrame(this.raf); }
    _degrade() {
      if (this.K > 0.95) this.K = Math.max(0.9, this.K * 0.8);
      else if (this.Q > 1) this.Q--;
      else if (this.K > 0.55) this.K = Math.max(0.55, this.K * 0.85);
      else if (this.Q > 0) this.Q--;
      this.needsLayout = true;
    }
    _upgrade() {
      const max = Math.min(this.o.maxScale, window.devicePixelRatio || 1);
      if (this.Q < 2) this.Q++; else if (this.K < max) { this.K = Math.min(max, this.K * 1.15); this.needsLayout = true; }
    }
  }

  window.CRTBackground = CRTBackground;
})();
