// Standalone port of the mountain background from terrain.js,
// with every generation and rendering parameter exposed in a UI.
(function () {
	'use strict';

	// Defaults mirror G.ui.terrain.init() in terrain.js, expressed as fractions of the view height.
	var DEFAULTS = {
		seed: 1,
		fps: 20,
		frames: 5,
		skyColor: '#EEEEEE',
		ground: { enabled: true, top: 0.88, colorTop: '#AAAA88', colorBottom: '#666633' },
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

	var canvas = document.getElementById('canvas');
	var ctx = canvas.getContext('2d');
	var cfg = clone(DEFAULTS);
	var state = { w: 0, h: 0, layers: [], playing: true, last: 0 };

	function clone(o) { return JSON.parse(JSON.stringify(o)); }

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
	function generate(width, height, displace, roughness, start, delta, random) {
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
		var old = state.layers;
		state.layers = cfg.layers.map(function (l, i) {
			var pts = generate(len, h, l.displace * h, l.roughness, l.start * h, l.delta * h, random);
			var prev = old[i];
			// Keep scroll position so tweaking doesn't jump the view.
			return { pts: pts, period: pts.length - 1, pos: prev ? prev.pos % (pts.length - 1) : 0 };
		});
	}

	function resize() {
		var rect = canvas.getBoundingClientRect();
		var dpr = window.devicePixelRatio || 1;
		var w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		if (w !== state.w || h !== state.h) {
			state.w = w; state.h = h;
			regenerate();
		}
		if (!state.playing) draw();
	}

	function gradient(top, bottom, c1, c2) {
		var y1 = top * state.h, y2 = bottom * state.h;
		if (y2 === y1) y2 = y1 + 0.01;
		var g = ctx.createLinearGradient(0, y1, 0, y2);
		g.addColorStop(0, c1);
		g.addColorStop(1, c2);
		return g;
	}

	function drawLayer(l, data) {
		var pts = data.pts, period = data.period, w = state.w, h = state.h;
		var start = Math.floor(data.pos), frac = data.pos - start;
		ctx.fillStyle = gradient(l.gradTop, l.gradBottom, l.colorTop, l.colorBottom);
		ctx.beginPath();
		ctx.moveTo(-frac, h);
		for (var x = 0; x <= w + 1; x++) ctx.lineTo(x - frac, pts[(start + x) % period]);
		ctx.lineTo(w + 1, h);
		ctx.closePath();
		ctx.fill();
	}

	function draw() {
		var w = state.w, h = state.h;
		ctx.fillStyle = cfg.skyColor;
		ctx.fillRect(0, 0, w, h);
		cfg.layers.forEach(function (l, i) {
			if (l.enabled && state.layers[i]) drawLayer(l, state.layers[i]);
		});
		var g = cfg.ground;
		if (g.enabled) {
			ctx.fillStyle = gradient(g.top, 1, g.colorTop, g.colorBottom);
			ctx.fillRect(0, g.top * h, w, h);
		}
	}

	function tick(t) {
		var dt = state.last ? Math.min(0.1, (t - state.last) / 1000) : 0;
		state.last = t;
		if (state.playing) {
			cfg.layers.forEach(function (l, i) {
				var d = state.layers[i];
				if (d) d.pos = (d.pos + l.speed * cfg.fps * dt) % d.period;
			});
			draw();
		}
		requestAnimationFrame(tick);
	}

	// ---------- UI ----------

	function fmt(p, v) {
		if (p.step >= 1) return String(v) + (p.unit ? ' ' + p.unit : '');
		return Number(v).toFixed(2);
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
			changed(p.regen);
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
		g.appendChild(fieldset('Ground', cfg.ground, GROUND_PARAMS));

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
			head.appendChild(button('⧉', 'Duplicate', function () {
				cfg.layers.splice(i + 1, 0, clone(l));
				state.layers.splice(i + 1, 0, null);
				rebuild();
			}));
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
		buildUI();
		if (!state.playing) draw();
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

	function changed(regen) {
		if (regen) regenerate();
		if (!state.playing) draw();
		updateJSON();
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
			var d = clone(DEFAULTS);
			cfg = Object.assign(d, c);
			cfg.ground = Object.assign(clone(DEFAULTS.ground), c.ground || {});
			cfg.layers = c.layers.map(function (l) { return Object.assign(clone(DEFAULTS.layers[0]), l); });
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
