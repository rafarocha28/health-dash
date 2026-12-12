/**
 * Sky Tear procedural header (zero external images).
 * WebGL1 shader with automatic Canvas 2D fallback if WebGL is disabled in the browser.
 * Daytime cloudy sky tears open along a ragged paper edge into a starry night sky,
 * reacting to cursor / touch movement with holes that slowly heal.
 */
(function initSkyTear() {
  const canvas = document.getElementById("sky-tear-canvas");
  if (!canvas) return;

  const host = canvas.parentElement || canvas;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const gl =
    canvas.getContext("webgl", { alpha: false, antialias: false }) ||
    canvas.getContext("experimental-webgl", { alpha: false, antialias: false });

  if (gl && initWebGL(canvas, host, gl, reducedMotion)) {
    return;
  }

  // Fallback em Canvas 2D (funciona mesmo com aceleração de hardware / WebGL desligado)
  initCanvas2DFallback(canvas, host, reducedMotion);
})();

function isDarkMode() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function initWebGL(canvas, host, gl, reducedMotion) {
  const VERT = `
    attribute vec2 a_pos;
    varying vec2 v_uv;
    void main() {
      v_uv = a_pos * 0.5 + 0.5;
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;

  const FRAG = `
    precision mediump float;
    varying vec2 v_uv;

    uniform vec2 u_res;
    uniform float u_time;
    uniform float u_sweep;
    uniform float u_dark;
    uniform vec2 u_cursor;
    uniform float u_cursorActive;
    uniform vec4 u_tears[16];

    float hash(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash(i);
      float b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0));
      float d = hash(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float amp = 0.5;
      mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
      for (int i = 0; i < 4; i++) {
        v += amp * noise(p);
        p = rot * p * 2.03 + 17.1;
        amp *= 0.5;
      }
      return v;
    }

    float smin(float a, float b, float k) {
      float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
      return mix(b, a, h) - k * h * (1.0 - h);
    }

    float smax(float a, float b, float k) {
      return -smin(-a, -b, k);
    }

    vec3 renderDaySky(vec2 uv, float t) {
      vec2 drift = vec2(sin(t * 0.05) * 0.03 + t * 0.004, cos(t * 0.04) * 0.01);
      vec2 p = uv + drift;

      vec3 zenith = mix(vec3(0.11, 0.45, 0.90), vec3(0.10, 0.34, 0.72), u_dark * 0.35);
      vec3 horizon = mix(vec3(0.52, 0.78, 0.98), vec3(0.32, 0.56, 0.84), u_dark * 0.35);
      vec3 sky = mix(horizon, zenith, smoothstep(0.0, 1.0, uv.y));

      float c1 = fbm(vec2(p.x * 3.4, p.y * 2.6 + 0.3));
      float c2 = fbm(vec2(p.x * 6.8 + 4.1, p.y * 5.2 - 1.2));
      float cloud = smoothstep(0.46, 0.78, c1 * 0.72 + c2 * 0.28);
      float highlight = smoothstep(0.52, 0.88, c1 * 0.6 + c2 * 0.4 + uv.y * 0.14);

      vec3 cloudShadow = mix(vec3(0.76, 0.85, 0.94), vec3(0.56, 0.68, 0.82), u_dark * 0.3);
      vec3 cloudBright = mix(vec3(0.99, 0.99, 1.0), vec3(0.88, 0.92, 0.98), u_dark * 0.25);
      vec3 cloudCol = mix(cloudShadow, cloudBright, highlight);

      return mix(sky, cloudCol, cloud * 0.92);
    }

    vec3 renderNightSky(vec2 uv, float t) {
      vec3 topCol = vec3(0.03, 0.06, 0.14);
      vec3 botCol = vec3(0.08, 0.14, 0.28);
      vec3 col = mix(botCol, topCol, smoothstep(0.0, 1.0, uv.y));

      float band = exp(-pow((uv.y - 0.35 - uv.x * 0.35) * 3.2, 2.0));
      float mist = fbm(uv * vec2(5.0, 3.0) + vec2(2.3, 1.1));
      col += vec3(0.09, 0.14, 0.24) * band * mist * 0.85;

      for (int layer = 0; layer < 2; layer++) {
        float scale = layer == 0 ? 75.0 : 140.0;
        vec2 grid = uv * vec2(scale * (u_res.x / max(u_res.y, 1.0)), scale);
        vec2 id = floor(grid);
        vec2 f = fract(grid) - 0.5;
        float rnd = hash(id + float(layer) * 31.7);
        if (rnd > 0.955) {
          vec2 off = (vec2(hash(id + 3.1), hash(id + 9.7)) - 0.5) * 0.55;
          float d = length(f - off);
          float twinkle = 0.72 + 0.28 * sin(t * (1.8 + rnd * 4.0) + rnd * 40.0);
          float star = (1.0 - smoothstep(0.0, 0.14, d)) * twinkle;
          vec3 tint = mix(vec3(0.82, 0.90, 1.0), vec3(1.0, 0.96, 0.86), hash(id + 5.2));
          col += tint * star * (layer == 0 ? 1.15 : 0.7);
        }
      }
      return col;
    }

    void main() {
      float aspect = u_res.x / max(u_res.y, 1.0);
      vec2 p = (v_uv - 0.5) * vec2(aspect, 1.0);

      float splitX = mix(aspect * 0.65, aspect * 0.08, u_sweep);
      float slant = p.y * 0.22;
      float macroNoise = (fbm(vec2(p.y * 2.8, 1.4)) - 0.5) * 0.28;
      float field = (p.x - splitX - slant) + macroNoise;

      if (u_cursorActive > 0.01) {
        float dCur = (0.12 * u_cursorActive) - length(p - u_cursor);
        field = smax(field, dCur, 0.055);
      }

      for (int i = 0; i < 16; i++) {
        vec4 tr = u_tears[i];
        if (tr.w > 0.001) {
          float d = (tr.z * tr.w) - length(p - tr.xy);
          field = smax(field, d, 0.055);
        }
      }

      float edgeNoise =
        (noise(p * 13.0) - 0.5) * 0.048 +
        (noise(p * 42.0) - 0.5) * 0.022 +
        (noise(p * 115.0) - 0.5) * 0.007;
      field += edgeNoise;

      vec2 parallax = u_cursorActive > 0.01 ? u_cursor * 0.008 : vec2(0.0);
      vec3 dayCol = renderDaySky(v_uv + parallax * 0.5, u_time);
      vec3 nightCol = renderNightSky(v_uv - parallax * 1.1, u_time);

      float innerShade = mix(0.42, 1.0, smoothstep(0.0, 0.075, field));
      nightCol *= innerShade;

      float coreWidth = mix(0.009, 0.024, noise(p * 26.0 + 3.0));
      float fibre = noise(p * 180.0);
      vec3 paperCore = mix(vec3(0.985, 0.980, 0.965), vec3(0.84, 0.85, 0.87), u_dark * 0.35);
      paperCore *= mix(0.90, 1.0, fibre);
      paperCore *= mix(0.88, 1.0, smoothstep(0.0, coreWidth, -field));

      float lipDist = -field - coreWidth;
      float lipShadow = mix(0.87, 1.0, smoothstep(0.0, 0.055, lipDist));
      float lipHighlight = (1.0 - smoothstep(0.0, 0.012, abs(lipDist))) * 0.06;
      dayCol = dayCol * lipShadow + lipHighlight;

      vec3 col = dayCol;
      float coreMask = 1.0 - smoothstep(coreWidth - 0.004, coreWidth + 0.004, -field);
      col = mix(col, paperCore, coreMask);
      float holeMask = smoothstep(-0.003, 0.004, field);
      col = mix(col, nightCol, holeMask);

      float grain = (hash(gl_FragCoord.xy + fract(u_time) * 100.0) - 0.5) * 0.016;
      col += grain;

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn("sky-tear shader error:", gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return false;

  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn("sky-tear link error:", gl.getProgramInfoLog(prog));
    return false;
  }
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const locPos = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(locPos);
  gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

  const uRes = gl.getUniformLocation(prog, "u_res");
  const uTime = gl.getUniformLocation(prog, "u_time");
  const uSweep = gl.getUniformLocation(prog, "u_sweep");
  const uDark = gl.getUniformLocation(prog, "u_dark");
  const uCursor = gl.getUniformLocation(prog, "u_cursor");
  const uCursorActive = gl.getUniformLocation(prog, "u_cursorActive");
  const uTears = gl.getUniformLocation(prog, "u_tears");

  const MAX_TEARS = 16;
  const tears = [];
  const tearArray = new Float32Array(MAX_TEARS * 4);

  let width = 1;
  let height = 1;
  let cursorX = 0;
  let cursorY = 0;
  let cursorActive = 0;
  let cursorTarget = 0;
  let lastAddX = 999;
  let lastAddY = 999;
  let hintHidden = false;
  let onScreen = true;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = Math.max(1, Math.round(rect.width * dpr));
    height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
  }

  function toAspectCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const uvx = (clientX - rect.left) / Math.max(rect.width, 1);
    const uvy = 1 - (clientY - rect.top) / Math.max(rect.height, 1);
    const aspect = rect.width / Math.max(rect.height, 1);
    return [(uvx - 0.5) * aspect, uvy - 0.5];
  }

  function addTear(x, y, radius, lifeMs) {
    tears.push({ x, y, radius, born: performance.now(), life: lifeMs });
    if (tears.length > MAX_TEARS) tears.shift();
  }

  function hideHint() {
    if (hintHidden) return;
    hintHidden = true;
    const hint = document.getElementById("tear-hint");
    if (hint) hint.classList.add("faded");
  }

  host.addEventListener("pointermove", (e) => {
    const [x, y] = toAspectCoords(e.clientX, e.clientY);
    cursorX = x;
    cursorY = y;
    cursorTarget = 1;
    hideHint();
    const dist = Math.hypot(x - lastAddX, y - lastAddY);
    if (dist > 0.055) {
      addTear(x, y, 0.11 + Math.random() * 0.035, 3200);
      lastAddX = x;
      lastAddY = y;
    }
  });

  host.addEventListener("pointerleave", () => {
    cursorTarget = 0;
  });

  host.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a, select, input")) return;
    const [x, y] = toAspectCoords(e.clientX, e.clientY);
    addTear(x, y, 0.2, 4200);
    hideHint();
  });

  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => {
      onScreen = entries[0]?.isIntersecting ?? true;
    }).observe(host);
  }

  const startMs = performance.now();

  function frame(now) {
    requestAnimationFrame(frame);
    if (!onScreen) return;
    resize();

    const elapsed = (now - startMs) / 1000;
    const sweepT = reducedMotion ? 1 : Math.min(1, Math.max(0, (elapsed - 0.15) / 1.35));
    const sweep = 1 - Math.pow(1 - sweepT, 4);

    cursorActive += (cursorTarget - cursorActive) * 0.16;

    for (let i = tears.length - 1; i >= 0; i--) {
      if (now - tears[i].born > tears[i].life) tears.splice(i, 1);
    }

    tearArray.fill(0);
    for (let i = 0; i < tears.length; i++) {
      const tr = tears[i];
      const age = (now - tr.born) / tr.life;
      const grow = Math.min(1, age / 0.08);
      const fade = 1 - (age * age * (3 - 2 * age));
      tearArray[i * 4] = tr.x;
      tearArray[i * 4 + 1] = tr.y;
      tearArray[i * 4 + 2] = tr.radius;
      tearArray[i * 4 + 3] = Math.max(0, grow * fade);
    }

    gl.uniform2f(uRes, width, height);
    gl.uniform1f(uTime, reducedMotion ? 0 : elapsed);
    gl.uniform1f(uSweep, sweep);
    gl.uniform1f(uDark, isDarkMode() ? 1 : 0);
    gl.uniform2f(uCursor, cursorX, cursorY);
    gl.uniform1f(uCursorActive, cursorActive);
    gl.uniform4fv(uTears, tearArray);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  resize();
  requestAnimationFrame(frame);
  return true;
}

function initCanvas2DFallback(canvas, host) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const tears = [];
  let cursor = null;
  let w = 1;
  let h = 1;

  const stars = Array.from({ length: 90 }, () => ({
    x: Math.random(),
    y: Math.random(),
    r: 0.6 + Math.random() * 1.4,
    a: 0.4 + Math.random() * 0.6,
  }));

  function resize() {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, Math.round(rect.width));
    h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  host.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    cursor = { x, y };
    tears.push({ x, y, r: 28, born: performance.now(), life: 2800 });
    if (tears.length > 24) tears.shift();
    document.getElementById("tear-hint")?.classList.add("faded");
  });

  host.addEventListener("pointerleave", () => {
    cursor = null;
  });

  function drawNight(c) {
    const g = c.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#081024");
    g.addColorStop(1, "#15254a");
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    for (const s of stars) {
      c.fillStyle = `rgba(230,240,255,${s.a})`;
      c.beginPath();
      c.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
      c.fill();
    }
  }

  function frame(now) {
    requestAnimationFrame(frame);
    resize();

    // Base daytime sky
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#1c73e6");
    g.addColorStop(1, "#84c6fa");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    // Clip to torn night area (right side + cursor tears)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(w * 0.56, 0);
    ctx.lineTo(w, 0);
    ctx.lineTo(w, h);
    ctx.lineTo(w * 0.5, h);
    ctx.closePath();

    for (let i = tears.length - 1; i >= 0; i--) {
      const t = tears[i];
      const age = (now - t.born) / t.life;
      if (age >= 1) {
        tears.splice(i, 1);
        continue;
      }
      const r = t.r * (1 - age);
      ctx.moveTo(t.x + r, t.y);
      ctx.arc(t.x, t.y, r, 0, Math.PI * 2);
    }
    if (cursor) {
      ctx.moveTo(cursor.x + 26, cursor.y);
      ctx.arc(cursor.x, cursor.y, 26, 0, Math.PI * 2);
    }

    ctx.strokeStyle = "#fbfaf6";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.clip();
    drawNight(ctx);
    ctx.restore();
  }

  resize();
  requestAnimationFrame(frame);
}
