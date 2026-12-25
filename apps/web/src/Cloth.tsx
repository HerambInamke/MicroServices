import { useEffect, useRef } from 'react';
import { draft, paintSwatch, type Band } from './weave';

const VERT = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

// One quad; every thread is shaded in the fragment shader. tex: rgb = thread colour, a = 1 when the weft passes on top.
const FRAG = `#version 300 es
precision highp float;
uniform sampler2D tex; uniform sampler2D info; uniform vec2 res, grid, ptr; uniform float cell, woven, pull, time, bandRows;
out vec4 o;
float rnd(vec2 v){ return fract(sin(dot(v, vec2(12.9898,78.233)))*43758.5453); }
void main(){
  vec2 px = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y);
  // The pointer tugs nearby threads toward it.
  vec2 d = px - ptr; float r = length(d)/ (cell*16.);
  px -= d * pull * .35 * exp(-r*r);
  px.y += sin(px.x/res.x*6.283 + time*.6) * cell*.25;
  vec2 g = px / cell; vec2 id = floor(g); vec2 f = fract(g);
  if(id.y >= grid.y || id.y < 0.){ o = vec4(0.); return; }
  vec2 uv = (vec2(mod(id.x, grid.x), id.y) + .5) / grid;
  vec4 t = texture(tex, uv);
  vec4 b = texture(info, vec2((floor(id.y/bandRows)+.5) * bandRows / grid.y, .5)); // rgb warp colour, a = broken
  bool weft = t.a > .5; bool done = id.y < woven;
  // A broken link frays: weft threads go missing, most in the middle of the band.
  if(b.a > .5 && done){
    float m = 1. - abs(fract(id.y/bandRows)-.5)*2.;
    if(rnd(vec2(floor(id.x/5.), id.y)) < m*1.15) { done = false; }
    px.x += (rnd(vec2(id.x, 3.))-.5)*cell*1.4*m;
  }
  if(!done){ // bare warp, still on the loom
    float w = abs(f.x-.5); if(w > .16) { o = vec4(0.); return; }
    o = vec4(mix(b.rgb, vec3(1.), .25) * (1.-w*2.), 1.) * .55; return;
  }
  float across = weft ? f.y : f.x, along = weft ? f.x : f.y;
  float a = (across-.5)*2.; float body = sqrt(max(0., 1.-a*a));
  float bow = sin(3.1416*along);
  vec3 n = normalize(weft ? vec3(-(along-.5)*.9, a*.8, 1.) : vec3(a*.8, -(along-.5)*.9, 1.));
  vec3 l = normalize(vec3((ptr-px)/res.y*1.6, .55));
  float diff = max(dot(n,l),0.); float spec = pow(max(dot(reflect(-l,n), vec3(0.,0.,1.)),0.), 14.);
  vec3 c = t.rgb;
  float gold = step(.75, t.r) * step(t.b, .6);
  o = vec4(c * (.42 + .72*diff) * (.55+.45*body) * (.8+.2*bow) + spec*mix(vec3(.12), vec3(.75,.55,.2), gold)*bow, 1.);
}`;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * Cloth woven from a custody record: one equal-height band per entry, first at the top. It fills its parent (give the
 * parent a size) and weaves itself in once, on mount. A `broken` band frays. Decorative: the same facts must be in the
 * text beside it. Use at most one or two per page.
 */
export function Cloth({ bands, cell = 5, seconds = 2.4 }: { bands: Band[]; cell?: number; seconds?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(bands);

  useEffect(() => {
    const canvas = ref.current!;
    const list: Band[] = JSON.parse(key);
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false });
    if (!gl || !list.length) return; // without WebGL the parent's background shows
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('cloth shader:', gl.getProgramInfoLog(prog));
      return;
    }
    gl.useProgram(prog);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const U = { res: u('res'), grid: u('grid'), ptr: u('ptr'), cell: u('cell'), woven: u('woven'), pull: u('pull'), time: u('time'), bandRows: u('bandRows') };
    gl.uniform1i(u('tex'), 0);
    gl.uniform1i(u('info'), 1);

    const upload = (unit: number, w: number, h: number, data: Uint8Array) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    };
    const textures = [gl.createTexture(), gl.createTexture()];
    let rows = 0;
    let dpr = 1;
    let start = still ? -1e9 : performance.now();
    let frame = 0;
    let visible = true;
    const ptr = { x: 0, y: 0, tx: 0, ty: 0, pull: 0, tpull: 0 };

    function resize() {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      dpr = Math.min(devicePixelRatio, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const bandRows = Math.max(8, Math.round(height / cell / list.length));
      const d = draft(Math.ceil(width / cell) + 2, bandRows, list);
      rows = d.rows;
      const tex = new Uint8Array(d.cols * d.rows * 4);
      d.cells.forEach((c, i) => {
        const x = i % d.cols;
        const y = Math.floor(i / d.cols);
        const [warp, weft] = d.grounds[Math.floor(y / bandRows)];
        const over = c > 0 || (x + y) % 2 === 0;
        const col = c === 1 ? [226, 176, 74] : c === 2 ? [246, 231, 196] : rgb(over ? weft : warp);
        tex.set([...col, over ? 255 : 0], i * 4);
      });
      upload(0, d.cols, d.rows, tex);
      upload(1, list.length, 1, new Uint8Array(d.grounds.flatMap(([warp], i) => [...rgb(warp), d.broken[i] ? 255 : 0])));
      gl!.viewport(0, 0, canvas.width, canvas.height);
      gl!.uniform2f(U.res, canvas.width, canvas.height);
      gl!.uniform2f(U.grid, d.cols, d.rows);
      gl!.uniform1f(U.bandRows, bandRows);
      gl!.uniform1f(U.cell, canvas.height / d.rows);
      if (!ptr.tx) Object.assign(ptr, { x: canvas.width * 0.7, y: canvas.height * 0.2, tx: canvas.width * 0.7, ty: canvas.height * 0.2 });
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    }

    function draw(now: number) {
      const t = Math.min(1, (now - start) / 1000 / seconds);
      ptr.x += (ptr.tx - ptr.x) * 0.12;
      ptr.y += (ptr.ty - ptr.y) * 0.12;
      ptr.pull += (ptr.tpull - ptr.pull) * 0.12;
      gl!.uniform2f(U.ptr, ptr.x, ptr.y);
      gl!.uniform1f(U.pull, still ? 0 : ptr.pull);
      gl!.uniform1f(U.time, still ? 0 : now / 1000);
      gl!.uniform1f(U.woven, rows * (1 - (1 - t) ** 3) + 0.5);
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);
      if (visible && !still) frame = requestAnimationFrame(draw);
    }

    const move = (e: PointerEvent) => {
      const b = canvas.getBoundingClientRect();
      ptr.tx = (e.clientX - b.left) * dpr;
      ptr.ty = (e.clientY - b.top) * dpr;
      ptr.tpull = ptr.tx >= 0 && ptr.ty >= 0 && ptr.tx <= canvas.width && ptr.ty <= canvas.height ? 1 : 0;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      cancelAnimationFrame(frame);
      if (visible) frame = requestAnimationFrame(draw);
    });
    io.observe(canvas);
    if (!still) addEventListener('pointermove', move, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      io.disconnect();
      removeEventListener('pointermove', move);
      // Keep the context: StrictMode re-runs this effect on the same canvas, and a lost context cannot come back.
      textures.forEach((x) => gl.deleteTexture(x));
      gl.deleteBuffer(quad);
      gl.deleteProgram(prog);
    };
  }, [key, cell, seconds]);

  return <canvas ref={ref} className="cloth" aria-hidden="true" />;
}

/** Point-paper pattern standing in for a missing photo; the same seed always gives the same pattern. */
export function Swatch({ seed }: { seed: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => paintSwatch(ref.current!, seed), [seed]);
  return <canvas ref={ref} className="swatch" aria-hidden="true" />;
}
