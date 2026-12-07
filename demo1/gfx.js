// gfx.js: a tiny WebGL2 helper that hides the GL plumbing behind four ideas.
//
//   var gfx = Gfx.create(canvas);            // null if WebGL2 is unavailable
//   var shader = gfx.shader(fragmentSource);  // a per-pixel colour program
//   var image  = gfx.image();                 // an offscreen image to paint into
//   var data   = gfx.dataTexture();           // a grid of floats a shader can read
//   gfx.paint(shader, { uName: value, ... }, image);  // colour every pixel of `image`
//   gfx.paint(shader, { ... });                        // ...or of the canvas
//
// Every shader paints a full rectangle: its fragment shader runs once per pixel
// and receives `vUv` (0..1 across the target). Inputs are matched to the shader's
// uniforms by name and type, so callers pass plain numbers, booleans, arrays,
// images or data textures.
var Gfx = (function () {
	'use strict';

	var VERTEX_SHADER = [
		'#version 300 es',
		'in vec2 aPos;',
		'out vec2 vUv;',
		'void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }'
	].join('\n');

	function create(canvas) {
		var gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
		if (!gl) return null;

		// One rectangle (two triangles) covering the whole target, shared by every paint.
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
		gl.enableVertexAttribArray(0);
		gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

		function compile(type, src) {
			var s = gl.createShader(type);
			gl.shaderSource(s, src);
			gl.compileShader(s);
			if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
			return s;
		}

		function newTexture() {
			var t = gl.createTexture();
			gl.bindTexture(gl.TEXTURE_2D, t);
			// NEAREST: no blending between texels, which keeps big pixels crisp.
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			return t;
		}

		// A per-pixel colour program. Records each uniform's location and type so
		// paint() can set inputs without the caller naming GL functions.
		function shader(fragmentSource) {
			var p = gl.createProgram();
			gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX_SHADER));
			gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragmentSource));
			gl.bindAttribLocation(p, 0, 'aPos');
			gl.linkProgram(p);
			if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
			var inputs = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
			for (var i = 0; i < n; i++) {
				var info = gl.getActiveUniform(p, i), name = info.name.replace(/\[0\]$/, '');
				inputs[name] = { loc: gl.getUniformLocation(p, name), type: info.type };
			}
			return { program: p, inputs: inputs };
		}

		// An offscreen RGBA image that paint() can draw into and shaders can read.
		function image() {
			var img = { texture: newTexture(), fbo: gl.createFramebuffer(), width: 0, height: 0 };
			img.resize = function (w, h) {
				w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
				if (w === img.width && h === img.height) return;
				img.width = w; img.height = h;
				gl.bindTexture(gl.TEXTURE_2D, img.texture);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
				gl.bindFramebuffer(gl.FRAMEBUFFER, img.fbo);
				gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, img.texture, 0);
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			};
			img.resize(1, 1);
			return img;
		}

		// A width × height grid of single floats; shaders read it with texelFetch.
		function dataTexture() {
			var d = { texture: newTexture(), width: 0, height: 0 };
			d.set = function (w, h, floats) {
				d.width = w; d.height = h;
				gl.bindTexture(gl.TEXTURE_2D, d.texture);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, w, h, 0, gl.RED, gl.FLOAT, floats);
			};
			return d;
		}

		function flatten(v) {
			if (typeof v === 'boolean') return [v ? 1 : 0];
			if (typeof v === 'number') return [v];
			var out = [];
			for (var i = 0; i < v.length; i++) out.push.apply(out, flatten(v[i]));
			return out;
		}

		// Set one uniform from a plain JS value, choosing the GL call from its declared type.
		function setInput(input, value, unit) {
			var T = gl, loc = input.loc;
			switch (input.type) {
				case T.SAMPLER_2D:
					gl.activeTexture(gl.TEXTURE0 + unit.next);
					gl.bindTexture(gl.TEXTURE_2D, value.texture);
					gl.uniform1i(loc, unit.next++);
					return;
				case T.FLOAT: return gl.uniform1fv(loc, flatten(value));
				case T.FLOAT_VEC2: return gl.uniform2fv(loc, flatten(value));
				case T.FLOAT_VEC3: return gl.uniform3fv(loc, flatten(value));
				case T.FLOAT_VEC4: return gl.uniform4fv(loc, flatten(value));
				case T.INT: case T.BOOL: return gl.uniform1iv(loc, flatten(value));
				default: throw new Error('Unsupported uniform type ' + input.type);
			}
		}

		// Colour every pixel of `target` (an image(), or the canvas when omitted)
		// by running `shader` with the given named inputs.
		function paint(shader, inputs, target) {
			var w = target ? target.width : canvas.width, h = target ? target.height : canvas.height;
			gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
			gl.viewport(0, 0, w, h);
			gl.useProgram(shader.program);
			var unit = { next: 0 };
			Object.keys(inputs).forEach(function (name) {
				var input = shader.inputs[name], value = inputs[name];
				// Skip inputs the compiler optimised away, and empty arrays.
				if (!input || value == null || (value.length === 0 && !value.texture)) return;
				setInput(input, value, unit);
			});
			gl.drawArrays(gl.TRIANGLES, 0, 6);
		}

		return { shader: shader, image: image, dataTexture: dataTexture, paint: paint };
	}

	return { create: create };
})();
