// Standalone port of the mountain background from terrain.js, rendered with WebGL2.
// Pass 1 draws the mountains in a fragment shader into an offscreen framebuffer
// (optionally at a coarser pixel size); pass 2 applies CRT post-processing.
(function () {
	'use strict';

	var MAX_LAYERS = 8;
	var TEX_W = 4096; // Row width of the height texture; long strips wrap onto several rows.

	// Defaults mirror G.ui.terrain.init() in terrain.js, expressed as fractions of the view height.
	var DEFAULTS = {
		seed: 1,
		fps: 20,
		frames: 5,
		skyColor: '#EEEEEE',
		ground: { enabled: true, top: 0.88, colorTop: '#AAAA88', colorBottom: '#666633' },
		render: { pixelSize: 1, smooth: true },
		crt: {
			enabled: false, curvature: 0.15, scanlines: 0.35, scanlineSize: 3, mask: 0.2,
			aberration: 1.5, glow: 0.15, vignette: 0.4, noise: 0.06, flicker: 0.03, brightness: 1.0
		},
		layers: [
			{ enabled: true, start: 0.4, displace: 1 / 1.2, roughness: 0.63, delta: 1 / 3, speed: 0.9, gradTop: 0.73, gradBottom: 0.75, colorTop: '#DDDD88', colorBottom: '#FFFFFF' },
			{ enabled: true, start: 0.6, displace: 0.5, roughness: 0.52, delta: 1 / 4, speed: 0.6, gradTop: 0.5, gradBottom: 1, colorTop: '#888888', colorBottom: '#AABB55' },
			{ enabled: true, start: 0.7, displace: 0.5, roughness: 0.30, delta: 1 / 6, speed: 1.5, gradTop: 0.75, gradBottom: 1, colorTop: '#EEEEAA', colorBottom: '#888855' }
		]
	};

	// Parameters that change the generated points (need a regenerate) vs. those applied live.
	var GLOBAL_PARAMS = [
		{ key: 'seed', label: 'Seed', type: 'number', min: 0, max: 4294967295, step: 1, regen: true },
		{ key: 'frames', label: 'Loop length', type: 'range', min: 1, max: 20, step: 1, regen: true, unit: '× w' },
		{ key: 'fps', label: 'Speed scale', type: 'range', min: 0, max: 120, step: 1, unit: 'fps' },
		{ key: 'skyColor', label: 'Sky', type: 'color' }
	];
	var RENDER_PARAMS = [
		{ key: 'pixelSize', label: 'Pixel size', type: 'range', min: 1, max: 16, step: 1, unit: 'px', resize: true },
		{ key: 'smooth', label: 'Smooth edges', type: 'checkbox' }
	];
	var CRT_PARAMS = [
		{ key: 'enabled', label: 'Enabled', type: 'checkbox' },
		{ key: 'curvature', label: 'Curvature', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'scanlines', label: 'Scanlines', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'scanlineSize', label: 'Scanline size', type: 'range', min: 1, max: 12, step: 1, unit: 'px' },
		{ key: 'mask', label: 'RGB mask', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'aberration', label: 'Aberration', type: 'range', min: 0, max: 10, step: 0.1 },
		{ key: 'glow', label: 'Glow', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'vignette', label: 'Vignette', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'noise', label: 'Noise', type: 'range', min: 0, max: 0.5, step: 0.01 },
		{ key: 'flicker', label: 'Flicker', type: 'range', min: 0, max: 0.3, step: 0.01 },
		{ key: 'brightness', label: 'Brightness', type: 'range', min: 0.5, max: 2, step: 0.01 }
	];
	var GROUND_PARAMS = [
		{ key: 'enabled', label: 'Visible', type: 'checkbox' },
		{ key: 'top', label: 'Horizon', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'colorTop', label: 'Color top', type: 'color' },
		{ key: 'colorBottom', label: 'Color bottom', type: 'color' }
	];
	var LAYER_PARAMS = [
		{ key: 'enabled', label: 'Visible', type: 'checkbox' },
		{ key: 'start', label: 'Base height', type: 'range', min: 0, max: 1, step: 0.01, regen: true },
		{ key: 'displace', label: 'Displacement', type: 'range', min: 0, max: 2, step: 0.01, regen: true },
		{ key: 'roughness', label: 'Roughness', type: 'range', min: 0, max: 1, step: 0.01, regen: true },
		{ key: 'delta', label: 'Clamp range', type: 'range', min: 0, max: 1, step: 0.01, regen: true },
		{ key: 'speed', label: 'Speed', type: 'range', min: 0, max: 10, step: 0.05 },
		{ key: 'gradTop', label: 'Gradient start', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'gradBottom', label: 'Gradient end', type: 'range', min: 0, max: 1, step: 0.01 },
		{ key: 'colorTop', label: 'Color top', type: 'color' },
		{ key: 'colorBottom', label: 'Color bottom', type: 'color' }
	];

	// ---------- Shaders ----------

	var VS = [
		'#version 300 es',
		'in vec2 aPos;',
		'out vec2 vUv;',
		'void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }'
	].join('\n');

	var SCENE_FS = [
		'#version 300 es',
		'precision highp float;',
		'precision highp int;',
		'#define MAX_LAYERS ' + MAX_LAYERS,
		'#define TEX_W ' + TEX_W,
		'uniform highp sampler2D uHeights;', // R32F, one value per CSS pixel column, in CSS px from the top
		'uniform vec2 uView;',               // view size in CSS px
		'uniform float uPx;',                // CSS px per scene pixel
		'uniform bool uSmooth;',
		'uniform vec3 uSky;',
		'uniform int uCount;',
		'uniform bool uEnabled[MAX_LAYERS];',
		'uniform float uPos[MAX_LAYERS];',
		'uniform int uPeriod[MAX_LAYERS];',
		'uniform int uRow[MAX_LAYERS];',
		'uniform vec2 uGrad[MAX_LAYERS];',   // gradient top/bottom in CSS px
		'uniform vec3 uColTop[MAX_LAYERS];',
		'uniform vec3 uColBot[MAX_LAYERS];',
		'uniform bool uGround;',
		'uniform vec2 uGroundGrad;',
		'uniform vec3 uGroundTop;',
		'uniform vec3 uGroundBot;',
		'out vec4 outColor;',
		'float fetchH(int row, int i) {',
		'  return texelFetch(uHeights, ivec2(i % TEX_W, row + i / TEX_W), 0).r;',
		'}',
		'vec3 grad(float y, vec2 g, vec3 a, vec3 b) {',
		'  float t = g.y > g.x ? clamp((y - g.x) / (g.y - g.x), 0.0, 1.0) : step(g.x, y);',
		'  return mix(a, b, t);',
		'}',
		'float cover(float d) {', // d = distance below the edge in CSS px
		'  return uSmooth ? clamp(d / uPx + 0.5, 0.0, 1.0) : step(0.0, d);',
		'}',
		'void main() {',
		'  float x = (gl_FragCoord.x - 0.5) * uPx;',
		'  float y = uView.y - gl_FragCoord.y * uPx + 0.5 * uPx;', // canvas-style y: 0 at top
		'  vec3 col = uSky;',
		'  for (int i = 0; i < MAX_LAYERS; i++) {',
		'    if (i >= uCount) break;',
		'    if (!uEnabled[i]) continue;',
		'    float fx = x + uPos[i];',
		'    float i0 = floor(fx);',
		'    int p = uPeriod[i];',
		'    int a = int(mod(i0, float(p)));',
		'    float h = mix(fetchH(uRow[i], a), fetchH(uRow[i], (a + 1) % p), fx - i0);',
		'    col = mix(col, grad(y, uGrad[i], uColTop[i], uColBot[i]), cover(y - h));',
		'  }',
		'  if (uGround) col = mix(col, grad(y, uGroundGrad, uGroundTop, uGroundBot), cover(y - uGroundGrad.x));',
		'  outColor = vec4(col, 1.0);',
		'}'
	].join('\n');

	var POST_FS = [
		'#version 300 es',
		'precision highp float;',
		'uniform sampler2D uScene;',
		'uniform vec2 uRes;',      // output size in device px
		'uniform float uTime;',
		'uniform bool uCrt;',
		'uniform float uCurvature, uScanlines, uScanSize, uMask, uAberration, uGlow, uVignette, uNoise, uFlicker, uBrightness;',
		'in vec2 vUv;',
		'out vec4 outColor;',
		'float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }',
		'vec3 sampleRGB(vec2 uv, vec2 off) {',
		'  return vec3(texture(uScene, uv + off).r, texture(uScene, uv).g, texture(uScene, uv - off).b);',
		'}',
		'void main() {',
		'  if (!uCrt) { outColor = texture(uScene, vUv); return; }',
		'  vec2 uv = vUv * 2.0 - 1.0;',
		'  uv *= 1.0 + uCurvature * 0.25 * dot(uv, uv);',
		'  uv = uv * 0.5 + 0.5;',
		'  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }',
		'  vec2 px = 1.0 / uRes;',
		'  vec2 off = vec2(uAberration * px.x, 0.0);',
		'  vec3 col = sampleRGB(uv, off);',
		'  if (uGlow > 0.0) {',
		'    vec3 blur = vec3(0.0);',
		'    for (int j = -2; j <= 2; j++) for (int k = -2; k <= 2; k++)',
		'      blur += texture(uScene, uv + vec2(float(j), float(k)) * px * 3.0).rgb;',
		'    col += blur / 25.0 * uGlow;',
		'  }',
		'  float scan = 0.5 + 0.5 * cos(6.2831853 * gl_FragCoord.y / uScanSize);',
		'  col *= 1.0 - uScanlines * scan;',
		'  int m = int(mod(gl_FragCoord.x, 3.0));',
		'  vec3 mask = m == 0 ? vec3(1.0, 0.0, 0.0) : m == 1 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);',
		'  col *= mix(vec3(1.0), mask * 1.5 + 0.25, uMask);',
		'  vec2 v = uv * (1.0 - uv);',
		'  col *= mix(1.0, clamp(pow(v.x * v.y * 16.0, 0.35), 0.0, 1.0), uVignette);',
		'  col += (hash(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * uNoise;',
		'  col *= 1.0 - uFlicker * (0.5 + 0.5 * sin(uTime * 110.0));',
		'  outColor = vec4(clamp(col * uBrightness, 0.0, 1.0), 1.0);',
		'}'
	].join('\n');

	// ---------- State ----------

	var canvas = document.getElementById('canvas');
	var gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
	var cfg = clone(DEFAULTS);
	var state = { w: 0, h: 0, dpr: 1, layers: [], playing: true, last: 0 };

	if (!gl) {
		document.getElementById('view').innerHTML = '<p style="padding:20px">WebGL2 is not available in this browser.</p>';
		return;
	}

	function clone(o) { return JSON.parse(JSON.stringify(o)); }

	function compile(type, src) {
		var s = gl.createShader(type);
		gl.shaderSource(s, src);
		gl.compileShader(s);
		if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
		return s;
	}

	function program(fs) {
		var p = gl.createProgram();
		gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
		gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
		gl.bindAttribLocation(p, 0, 'aPos');
		gl.linkProgram(p);
		if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
		var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
		for (var i = 0; i < n; i++) {
			var name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, '');
			u[name] = gl.getUniformLocation(p, name);
		}
		return { prog: p, u: u };
	}

	var sceneProg = program(SCENE_FS);
	var postProg = program(POST_FS);

	// Full-screen triangle pair.
	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

	function makeTex(filter) {
		var t = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, t);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		return t;
	}

	var heightTex = makeTex(gl.NEAREST);
	var sceneTex = makeTex(gl.NEAREST); // NEAREST keeps big pixels crisp
	var fbo = gl.createFramebuffer();
	var sceneSize = [1, 1];

	// Seeded PRNG (mulberry32) so a configuration is reproducible.
	function rng(seed) {
		var a = seed >>> 0;
		return function () {
			a = (a + 0x6D2B79F5) >>> 0;
			var t = a;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	// Midpoint displacement, as in G.ui.terrain.generate. Returns power+1 points where
	// points[power] === points[0], so the strip loops seamlessly with period `power`.
	function generate(width, displace, roughness, start, delta, random) {
		var power = Math.pow(2, Math.ceil(Math.log(Math.max(2, width)) / Math.log(2)));
		var yMin = start - delta, yMax = start + delta;
		var points = new Float32Array(power + 1);
		points[0] = points[power] = start;
		displace *= roughness;
		for (var i = 1; i < power; i *= 2) {
			var seg = power / i, half = seg / 2;
			for (var j = half; j < power; j += seg) {
				var p = (points[j - half] + points[j + half]) / 2 + (random() * displace * 2) - displace;
				// Same asymmetric clamp as the game: reflect off the peak limit, flatten at the valley limit.
				if (p < yMin) p = yMin + (yMin - p);
				else if (p > yMax) p = yMax;
				points[j] = p;
			}
			displace *= roughness;
		}
		return points;
	}

	function regenerate() {
		var random = rng(cfg.seed);
		var h = state.h, len = state.w * cfg.frames;
		var old = state.layers, row = 0;
		state.layers = cfg.layers.map(function (l, i) {
			var pts = generate(len, l.displace * h, l.roughness, l.start * h, l.delta * h, random);
			var period = pts.length - 1, prev = old[i];
			var d = { pts: pts, period: period, row: row, pos: prev ? prev.pos % period : 0 };
			row += Math.ceil(period / TEX_W);
			return d;
		});
		// Pack every layer's strip into one R32F texture, TEX_W wide.
		var data = new Float32Array(TEX_W * Math.max(1, row));
		state.layers.forEach(function (d) { data.set(d.pts.subarray(0, d.period), d.row * TEX_W); });
		gl.bindTexture(gl.TEXTURE_2D, heightTex);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, TEX_W, Math.max(1, row), 0, gl.RED, gl.FLOAT, data);
	}

	function resizeScene() {
		var px = cfg.render.pixelSize;
		sceneSize = [Math.max(1, Math.ceil(canvas.width / px)), Math.max(1, Math.ceil(canvas.height / px))];
		gl.bindTexture(gl.TEXTURE_2D, sceneTex);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sceneSize[0], sceneSize[1], 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	}

	function resize() {
		var rect = canvas.getBoundingClientRect();
		var dpr = window.devicePixelRatio || 1;
		var w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
		state.dpr = dpr;
		if (w !== state.w || h !== state.h) {
			state.w = w; state.h = h;
			regenerate();
		}
		resizeScene();
	}

	function rgb(hex) {
		hex = toHex(hex);
		return [parseInt(hex.substr(1, 2), 16) / 255, parseInt(hex.substr(3, 2), 16) / 255, parseInt(hex.substr(5, 2), 16) / 255];
	}

	function draw(time) {
		var h = state.h, n = Math.min(cfg.layers.length, MAX_LAYERS);
		var u = sceneProg.u;

		// Pass 1: mountains into the scene framebuffer.
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.viewport(0, 0, sceneSize[0], sceneSize[1]);
		gl.useProgram(sceneProg.prog);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, heightTex);
		gl.uniform1i(u.uHeights, 0);
		gl.uniform2f(u.uView, state.w, h);
		gl.uniform1f(u.uPx, cfg.render.pixelSize / state.dpr);
		gl.uniform1i(u.uSmooth, cfg.render.smooth ? 1 : 0);
		gl.uniform3fv(u.uSky, rgb(cfg.skyColor));
		gl.uniform1i(u.uCount, n);
		var en = new Int32Array(MAX_LAYERS), pos = new Float32Array(MAX_LAYERS), per = new Int32Array(MAX_LAYERS), row = new Int32Array(MAX_LAYERS);
		var grad = new Float32Array(MAX_LAYERS * 2), ct = new Float32Array(MAX_LAYERS * 3), cb = new Float32Array(MAX_LAYERS * 3);
		for (var i = 0; i < n; i++) {
			var l = cfg.layers[i], d = state.layers[i];
			if (!d) continue;
			en[i] = l.enabled ? 1 : 0;
			pos[i] = d.pos; per[i] = d.period; row[i] = d.row;
			grad[i * 2] = l.gradTop * h; grad[i * 2 + 1] = l.gradBottom * h;
			ct.set(rgb(l.colorTop), i * 3); cb.set(rgb(l.colorBottom), i * 3);
		}
		gl.uniform1iv(u.uEnabled, en);
		gl.uniform1fv(u.uPos, pos);
		gl.uniform1iv(u.uPeriod, per);
		gl.uniform1iv(u.uRow, row);
		gl.uniform2fv(u.uGrad, grad);
		gl.uniform3fv(u.uColTop, ct);
		gl.uniform3fv(u.uColBot, cb);
		var g = cfg.ground;
		gl.uniform1i(u.uGround, g.enabled ? 1 : 0);
		gl.uniform2f(u.uGroundGrad, g.top * h, h);
		gl.uniform3fv(u.uGroundTop, rgb(g.colorTop));
		gl.uniform3fv(u.uGroundBot, rgb(g.colorBottom));
		gl.drawArrays(gl.TRIANGLES, 0, 6);

		// Pass 2: CRT post-processing to the screen.
		var c = cfg.crt, p = postProg.u;
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, canvas.width, canvas.height);
		gl.useProgram(postProg.prog);
		gl.bindTexture(gl.TEXTURE_2D, sceneTex);
		gl.uniform1i(p.uScene, 0);
		gl.uniform2f(p.uRes, canvas.width, canvas.height);
		gl.uniform1f(p.uTime, time / 1000);
		gl.uniform1i(p.uCrt, c.enabled ? 1 : 0);
		gl.uniform1f(p.uCurvature, c.curvature);
		gl.uniform1f(p.uScanlines, c.scanlines);
		gl.uniform1f(p.uScanSize, c.scanlineSize * state.dpr);
		gl.uniform1f(p.uMask, c.mask);
		gl.uniform1f(p.uAberration, c.aberration * state.dpr);
		gl.uniform1f(p.uGlow, c.glow);
		gl.uniform1f(p.uVignette, c.vignette);
		gl.uniform1f(p.uNoise, c.noise);
		gl.uniform1f(p.uFlicker, c.flicker);
		gl.uniform1f(p.uBrightness, c.brightness);
		gl.drawArrays(gl.TRIANGLES, 0, 6);
	}

	function tick(t) {
		var dt = state.last ? Math.min(0.1, (t - state.last) / 1000) : 0;
		state.last = t;
		if (state.playing) {
			cfg.layers.forEach(function (l, i) {
				var d = state.layers[i];
				if (d) d.pos = (d.pos + l.speed * cfg.fps * dt) % d.period;
			});
		}
		draw(t); // keep drawing while paused so CRT noise/flicker stay live
		requestAnimationFrame(tick);
	}

	// ---------- UI ----------

	function fmt(p, v) {
		if (p.step >= 1) return String(v) + (p.unit ? ' ' + p.unit : '');
		return Number(v).toFixed(p.step < 0.1 ? 2 : 1);
	}

	function toHex(c) {
		// <input type=color> only accepts #rrggbb.
		if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
		return c;
	}

	function control(obj, p) {
		var row = document.createElement('div');
		row.className = 'row';
		var label = document.createElement('label');
		label.textContent = p.label;
		var input = document.createElement('input');
		input.type = p.type;
		var out = document.createElement('output');
		if (p.type === 'checkbox') {
			input.checked = !!obj[p.key];
			input.style.justifySelf = 'start';
		} else if (p.type === 'color') {
			input.value = toHex(obj[p.key]);
		} else {
			input.min = p.min; input.max = p.max; input.step = p.step;
			input.value = obj[p.key];
			if (p.type === 'range') out.textContent = fmt(p, obj[p.key]);
		}
		label.title = p.label + (p.regen ? ' (regenerates terrain)' : '');
		input.addEventListener('input', function () {
			var v = p.type === 'checkbox' ? input.checked : p.type === 'color' ? input.value : Number(input.value);
			if (typeof v === 'number' && isNaN(v)) return;
			obj[p.key] = v;
			if (p.type === 'range') out.textContent = fmt(p, v);
			if (p.regen) regenerate();
			if (p.resize) resizeScene();
			updateJSON();
		});
		row.appendChild(label); row.appendChild(input); row.appendChild(out);
		return row;
	}

	function fieldset(title, obj, params) {
		var fs = document.createElement('fieldset');
		var lg = document.createElement('legend');
		lg.textContent = title;
		fs.appendChild(lg);
		params.forEach(function (p) { fs.appendChild(control(obj, p)); });
		return fs;
	}

	function button(text, title, fn) {
		var b = document.createElement('button');
		b.className = 'small';
		b.textContent = text;
		b.title = title;
		b.addEventListener('click', fn);
		return b;
	}

	function buildUI() {
		var g = document.getElementById('global');
		g.innerHTML = '';
		g.appendChild(fieldset('Global', cfg, GLOBAL_PARAMS));
		g.appendChild(fieldset('Rendering', cfg.render, RENDER_PARAMS));
		g.appendChild(fieldset('CRT effect', cfg.crt, CRT_PARAMS));
		g.appendChild(fieldset('Ground', cfg.ground, GROUND_PARAMS));

		var full = cfg.layers.length >= MAX_LAYERS;
		document.getElementById('btnAdd').disabled = full;
		var ls = document.getElementById('layers');
		ls.innerHTML = '';
		cfg.layers.forEach(function (l, i) {
			var fs = document.createElement('fieldset');
			var head = document.createElement('div');
			head.className = 'layer-head';
			var h2 = document.createElement('h2');
			h2.textContent = 'Layer ' + (i + 1) + (i === 0 ? ' (back)' : i === cfg.layers.length - 1 ? ' (front)' : '');
			head.appendChild(h2);
			if (i > 0) head.appendChild(button('↑', 'Move back', function () { move(i, -1); }));
			if (i < cfg.layers.length - 1) head.appendChild(button('↓', 'Move forward', function () { move(i, 1); }));
			var dup = button('⧉', 'Duplicate', function () {
				cfg.layers.splice(i + 1, 0, clone(l));
				state.layers.splice(i + 1, 0, null);
				rebuild();
			});
			dup.disabled = full;
			head.appendChild(dup);
			head.appendChild(button('✕', 'Remove', function () {
				cfg.layers.splice(i, 1);
				state.layers.splice(i, 1);
				rebuild();
			}));
			fs.appendChild(head);
			LAYER_PARAMS.forEach(function (p) { fs.appendChild(control(l, p)); });
			ls.appendChild(fs);
		});
		updateJSON();
	}

	function move(i, dir) {
		var j = i + dir;
		var t = cfg.layers[i]; cfg.layers[i] = cfg.layers[j]; cfg.layers[j] = t;
		var s = state.layers[i]; state.layers[i] = state.layers[j]; state.layers[j] = s;
		rebuild();
	}

	function rebuild() {
		regenerate();
		resizeScene();
		buildUI();
	}

	var jsonTimer = 0;
	function updateJSON() {
		clearTimeout(jsonTimer);
		jsonTimer = setTimeout(function () {
			document.getElementById('json').value = JSON.stringify(cfg, function (k, v) {
				return typeof v === 'number' ? Math.round(v * 1000) / 1000 : v;
			}, 1);
		}, 100);
	}

	document.getElementById('btnPlay').addEventListener('click', function () {
		state.playing = !state.playing;
		this.textContent = state.playing ? 'Pause' : 'Play';
	});
	document.getElementById('btnRegen').addEventListener('click', function () {
		cfg.seed = Math.floor(Math.random() * 4294967296);
		rebuild();
	});
	document.getElementById('btnAdd').addEventListener('click', function () {
		if (cfg.layers.length >= MAX_LAYERS) return;
		var last = cfg.layers[cfg.layers.length - 1] || DEFAULTS.layers[2];
		var l = clone(last);
		l.start = Math.min(1, l.start + 0.05);
		l.speed = l.speed * 1.5;
		cfg.layers.push(l);
		rebuild();
	});
	document.getElementById('btnReset').addEventListener('click', function () {
		cfg = clone(DEFAULTS);
		state.layers = [];
		rebuild();
	});
	document.getElementById('btnCopy').addEventListener('click', function () {
		var ta = document.getElementById('json');
		ta.select();
		if (navigator.clipboard) navigator.clipboard.writeText(ta.value).catch(function () { document.execCommand('copy'); });
		else document.execCommand('copy');
	});
	document.getElementById('btnLoad').addEventListener('click', function () {
		try {
			var c = JSON.parse(document.getElementById('json').value);
			if (!c || !Array.isArray(c.layers)) throw new Error('Missing "layers" array');
			cfg = Object.assign(clone(DEFAULTS), c);
			['ground', 'render', 'crt'].forEach(function (k) { cfg[k] = Object.assign(clone(DEFAULTS[k]), c[k] || {}); });
			cfg.layers = c.layers.slice(0, MAX_LAYERS).map(function (l) { return Object.assign(clone(DEFAULTS.layers[0]), l); });
			state.layers = [];
			rebuild();
		} catch (e) {
			alert('Invalid JSON: ' + e.message);
		}
	});

	// Draggable split-pane divider.
	(function () {
		var divider = document.getElementById('divider'), panel = document.getElementById('panel');
		divider.addEventListener('pointerdown', function (e) {
			divider.setPointerCapture(e.pointerId);
			divider.classList.add('drag');
			function onMove(ev) {
				panel.style.width = Math.max(220, Math.min(window.innerWidth - 200, ev.clientX)) + 'px';
			}
			function onUp() {
				divider.classList.remove('drag');
				divider.removeEventListener('pointermove', onMove);
				divider.removeEventListener('pointerup', onUp);
			}
			divider.addEventListener('pointermove', onMove);
			divider.addEventListener('pointerup', onUp);
		});
	})();

	new ResizeObserver(resize).observe(canvas);
	buildUI();
	resize();
	requestAnimationFrame(tick);
})();
