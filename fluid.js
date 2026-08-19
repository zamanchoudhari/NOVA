/**
 * NOVA — True GPU Navier-Stokes Ink-in-Water Simulation
 *
 * Pipeline (per frame):
 *   1. Apply user splats  (velocity impulse + density deposit)
 *   2. Curl of velocity field
 *   3. Vorticity confinement  → amplifies rotation → tendrils, swirls
 *   4. Divergence of velocity
 *   5. Jacobi pressure solve (50 iters)
 *   6. Gradient subtract  → makes velocity divergence-free
 *   7. Advect velocity    (RK2 semi-Lagrangian)
 *   8. Advect density / ink
 *
 * Rendering (FS_COMPOSITE):
 *   - Density field thresholded with a narrow smoothstep → sharp ink edges
 *   - Velocity drives chromatic aberration + lens distortion at boundaries
 *   - Edge glow computed from density gradient magnitude × local speed
 */
class FluidSimulation {

    constructor(canvas, gl) {
        this.canvas = canvas;
        this.gl     = gl;

        // --- Simulation grid resolution ---
        this.SIM_W = 256;
        this.SIM_H = 256;

        // --- Solver settings ---
        this.JACOBI     = 50;     // Pressure solver iterations
        this.CURL_EPS   = 22.0;   // Vorticity confinement strength (higher = more tendrils)

        this.splatQueue = [];
        this.programs   = {};
        this.buffers    = {};
        this.quadVao    = null;
        this._prog      = null;   // currently bound program
    }

    // =========================================================
    //  INIT
    // =========================================================

    init() {
        const gl = this.gl;
        gl.getExtension('EXT_color_buffer_float');

        const V = this.VS;
        this.programs.advect     = this.compile(V, this.FS_ADVECT);
        this.programs.divergence = this.compile(V, this.FS_DIVERGENCE);
        this.programs.jacobi     = this.compile(V, this.FS_JACOBI);
        this.programs.gradSub    = this.compile(V, this.FS_GRAD_SUB);
        this.programs.splatVel   = this.compile(V, this.FS_SPLAT_VEL);
        this.programs.splatDen   = this.compile(V, this.FS_SPLAT_DEN);
        this.programs.curlProg   = this.compile(V, this.FS_CURL);
        this.programs.vorticity  = this.compile(V, this.FS_VORTICITY);
        this.programs.clear      = this.compile(V, this.FS_CLEAR);
        this.programs.composite  = this.compile(V, this.FS_COMPOSITE);

        this._initQuad();
        this._createBuffers();
        this.reset();
    }

    _initQuad() {
        const gl = this.gl;
        const v  = new Float32Array([-1,-1, 1,-1, -1,1, -1,1, 1,-1, 1,1]);
        const b  = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
        this.quadVao = gl.createVertexArray();
        gl.bindVertexArray(this.quadVao);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindVertexArray(null);
    }

    _createBuffers() {
        const gl = this.gl;
        const W = this.SIM_W, H = this.SIM_H;

        // Probe RGBA16F render-target support; fall back to RGBA8
        let ifmt = gl.RGBA16F, type = gl.HALF_FLOAT;
        if (!this._probeFbo(ifmt, gl.RGBA, type)) {
            console.warn('RGBA16F FBOs unsupported — falling back to RGBA8');
            ifmt = gl.RGBA8; type = gl.UNSIGNED_BYTE;
        }
        this._fmtInfo = { ifmt, fmt: gl.RGBA, type };

        // Ping-pong buffers
        this.buffers.vel  = this._pingPong(W, H, gl.LINEAR);   // velocity (RG)
        this.buffers.den  = this._pingPong(W, H, gl.LINEAR);   // ink density (R)
        this.buffers.prs  = this._pingPong(W, H, gl.NEAREST);  // pressure (R)
        // Single-write buffers
        this.buffers.div  = this._singleFbo(W, H, gl.NEAREST); // divergence
        this.buffers.curl = this._singleFbo(W, H, gl.NEAREST); // curl
    }

    _probeFbo(ifmt, fmt, type) {
        const gl = this.gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, 4, 4, 0, fmt, type, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteTexture(tex); gl.deleteFramebuffer(fbo);
        return ok;
    }

    _singleFbo(w, h, filter) {
        const gl = this.gl;
        const { ifmt, fmt, type } = this._fmtInfo;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
            console.error('FBO incomplete');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { fbo, texture: tex };
    }

    _pingPong(w, h, filter) {
        const a = this._singleFbo(w, h, filter);
        const b = this._singleFbo(w, h, filter);
        return { read: a, write: b,
            swap() { const t = this.read; this.read = this.write; this.write = t; } };
    }

    // =========================================================
    //  PUBLIC API
    // =========================================================

    /**
     * Queue an ink splat.
     * @param {number} x   Cursor X in normalized UV [0,1]
     * @param {number} y   Cursor Y in normalized UV [0,1] (WebGL, 0=bottom)
     * @param {number} fx  Velocity force X  (UV / second)
     * @param {number} fy  Velocity force Y  (UV / second)
     * @param {number} r   Splat radius in UV space (e.g. 0.004)
     */
    queueSplat(x, y, fx, fy, r) {
        this.splatQueue.push({ x, y, fx, fy, r });
    }

    reset() {
        const gl = this.gl;
        this._use('clear'); this._f('u_val', 0.0);
        gl.bindVertexArray(this.quadVao);
        for (const k of ['vel','den','prs']) {
            this._blit(this.buffers[k].read.fbo);
            this._blit(this.buffers[k].write.fbo);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // =========================================================
    //  SIMULATION STEP
    // =========================================================

    step(dt, velDiss, denDiss) {
        const gl = this.gl;
        if (dt <= 0) dt = 0.016;
        dt = Math.min(dt, 0.033);

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, this.SIM_W, this.SIM_H);
        gl.bindVertexArray(this.quadVao);

        const tx = 1.0 / this.SIM_W;
        const ty = 1.0 / this.SIM_H;
        const ar = this.SIM_W / this.SIM_H;

        // ---- 1. Apply splats ----
        for (const s of this.splatQueue) {
            const rr = s.r * s.r; // radius²  for Gaussian denominator

            // Velocity impulse
            this._use('splatVel');
            this._i('u_src', 0); this._2f('u_point', s.x, s.y);
            this._2f('u_force', s.fx, s.fy);
            this._f('u_radius', rr); this._f('u_ar', ar);
            this._tex(0, this.buffers.vel.read.texture);
            this._blit(this.buffers.vel.write.fbo);
            this.buffers.vel.swap();

            // Ink density deposit (smaller radius = focused droplet)
            this._use('splatDen');
            this._i('u_src', 0); this._2f('u_point', s.x, s.y);
            this._f('u_radius', rr * 0.5); this._f('u_ar', ar);
            this._tex(0, this.buffers.den.read.texture);
            this._blit(this.buffers.den.write.fbo);
            this.buffers.den.swap();
        }
        this.splatQueue = [];

        // ---- 2. Curl (vorticity scalar field) ----
        this._use('curlProg');
        this._i('u_vel', 0); this._2f('u_ts', tx, ty);
        this._tex(0, this.buffers.vel.read.texture);
        this._blit(this.buffers.curl.fbo);

        // ---- 3. Vorticity confinement (tendrils!) ----
        this._use('vorticity');
        this._i('u_vel', 0); this._i('u_curl', 1);
        this._2f('u_ts', tx, ty);
        this._f('u_eps', this.CURL_EPS);
        this._f('u_dt', dt);
        this._tex(0, this.buffers.vel.read.texture);
        this._tex(1, this.buffers.curl.texture);
        this._blit(this.buffers.vel.write.fbo);
        this.buffers.vel.swap();

        // ---- 4. Divergence ----
        this._use('divergence');
        this._i('u_vel', 0); this._2f('u_ts', tx, ty);
        this._tex(0, this.buffers.vel.read.texture);
        this._blit(this.buffers.div.fbo);

        // ---- 5. Clear pressure ----
        this._use('clear'); this._f('u_val', 0.0);
        this._blit(this.buffers.prs.read.fbo);
        this._blit(this.buffers.prs.write.fbo);

        // ---- 6. Jacobi pressure solve ----
        this._use('jacobi');
        this._i('u_div', 0); this._i('u_prs', 1);
        this._2f('u_ts', tx, ty);
        this._tex(0, this.buffers.div.texture);
        for (let i = 0; i < this.JACOBI; i++) {
            this._tex(1, this.buffers.prs.read.texture);
            this._blit(this.buffers.prs.write.fbo);
            this.buffers.prs.swap();
        }

        // ---- 7. Gradient subtract (project to divergence-free) ----
        this._use('gradSub');
        this._i('u_prs', 0); this._i('u_vel', 1);
        this._2f('u_ts', tx, ty);
        this._tex(0, this.buffers.prs.read.texture);
        this._tex(1, this.buffers.vel.read.texture);
        this._blit(this.buffers.vel.write.fbo);
        this.buffers.vel.swap();

        // ---- 8. Advect velocity (RK2) ----
        this._use('advect');
        this._i('u_vel', 0); this._i('u_src', 1);
        this._2f('u_ts', tx, ty); this._f('u_dt', dt); this._f('u_diss', velDiss);
        this._tex(0, this.buffers.vel.read.texture);
        this._tex(1, this.buffers.vel.read.texture);
        this._blit(this.buffers.vel.write.fbo);
        this.buffers.vel.swap();

        // ---- 9. Advect ink density ----
        this._f('u_diss', denDiss);
        this._tex(0, this.buffers.vel.read.texture); // freshly advected velocity
        this._tex(1, this.buffers.den.read.texture);
        this._blit(this.buffers.den.write.fbo);
        this.buffers.den.swap();
    }

    // =========================================================
    //  RENDER
    // =========================================================

    render(imgTex, vidTex, rW, rH, settings, videoAspectRatio) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, rW, rH);
        gl.bindVertexArray(this.quadVao);

        // Clear to fully transparent so areas with no fluid show the page beneath
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        // Enable alpha blending for the composite pass so transparent fragments
        // (alpha = 0 where no ink is present) let the HTML page show through
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(
            gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA,  // RGB: standard over-compositing
            gl.ONE,       gl.ONE_MINUS_SRC_ALPHA    // Alpha: accumulate correctly
        );

        this._use('composite');
        this._i('u_image', 0); this._i('u_video', 1);
        this._i('u_den',   2); this._i('u_vel',   3);
        this._tex(0, imgTex); this._tex(1, vidTex);
        this._tex(2, this.buffers.den.read.texture);
        this._tex(3, this.buffers.vel.read.texture);
        this._f('u_distortion', settings.distortionStrength);
        this._f('u_edgeGlow',   settings.edgeGlowStrength);
        this._3fv('u_glowColor', settings.edgeGlowColor);
        this._i('u_mode',    settings.renderMode);
        this._f('u_chromatic', settings.chromaticAberration);

        // Compute aspect-ratio-correct COVER sizing for video inside top 50% (Hero section).
        // UV transform: videoUv = heroUv * scale + offset
        // scale < 1 = center-crop (zoom in = cover fill); scale > 1 = show more (zoom out)
        const videoAR = videoAspectRatio || (16 / 9);
        const heroH = rH / 2;
        const heroAR = rW / heroH;

        let scaleX = 1.0;
        let scaleY = 1.0;

        if (heroAR > videoAR) {
            // Hero wider: fill width, center-crop height
            scaleX = 1.0;
            scaleY = videoAR / heroAR;   // < 1, correct cover crop
        } else {
            // Hero taller: fill height, center-crop width
            scaleX = heroAR / videoAR;   // < 1, correct cover crop
            scaleY = 1.0;
        }

        // Match video to NOVA typography footprint.
        // #novaText = clamp(320px, 72vw, 980px). Zoom video out by the same fraction
        // so the video letterforms align with the foreground SVG letters.
        const novaFrac = Math.min(1.2, 1180 / rW);  // fraction of canvas width NOVA occupies
        scaleX /= novaFrac;  // divide by <1 fraction to zoom out and match scale
        scaleY /= novaFrac;

        const offsetX = 0.5 - 0.5 * scaleX;
        const offsetY = 0.5 - 0.5 * scaleY;

        const uTrans = this._prog.uniforms['u_video_transform'];
        if (uTrans != null) {
            gl.uniform4f(uTrans, scaleX, scaleY, offsetX, offsetY);
        }


        gl.drawArrays(gl.TRIANGLES, 0, 6);

        // Restore blending state for simulation passes
        gl.disable(gl.BLEND);
    }

    // =========================================================
    //  HELPERS
    // =========================================================

    _use(name) { this._prog = this.programs[name]; this.gl.useProgram(this._prog.program); }
    _blit(fbo) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.drawArrays(gl.TRIANGLES, 0, 6); }
    _tex(unit, tex) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); }
    _i(n, v)   { const l = this._prog.uniforms[n]; if (l != null) this.gl.uniform1i(l, v); }
    _f(n, v)   { const l = this._prog.uniforms[n]; if (l != null) this.gl.uniform1f(l, v); }
    _2f(n,x,y) { const l = this._prog.uniforms[n]; if (l != null) this.gl.uniform2f(l, x, y); }
    _3fv(n, a) { const l = this._prog.uniforms[n]; if (l != null) this.gl.uniform3fv(l, a); }

    compile(vsSrc, fsSrc) {
        const gl = this.gl;
        const mk = (type, src) => {
            const s = gl.createShader(type);
            gl.shaderSource(s, src);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
                console.error(type === gl.VERTEX_SHADER ? 'VS' : 'FS', gl.getShaderInfoLog(s));
            return s;
        };
        const p = gl.createProgram();
        gl.attachShader(p, mk(gl.VERTEX_SHADER, vsSrc));
        gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fsSrc));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error(gl.getProgramInfoLog(p));
        const uniforms = {};
        const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) {
            const info = gl.getActiveUniform(p, i);
            uniforms[info.name] = gl.getUniformLocation(p, info.name);
        }
        return { program: p, uniforms };
    }

    // =========================================================
    //  SHADERS
    // =========================================================

    get VS() { return `#version 300 es
        layout(location=0) in vec2 a_pos;
        out vec2 v_uv;
        void main() { v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }`; }

    // ----- Advection: RK2 semi-Lagrangian back-trace -----
    get FS_ADVECT() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_vel, u_src;
        uniform vec2 u_ts;
        uniform float u_dt, u_diss;
        void main() {
            vec2 v0 = texture(u_vel, v_uv).xy;
            vec2 p1 = clamp(v_uv - 0.5*u_dt*v0, u_ts, 1.0-u_ts);
            vec2 v1 = texture(u_vel, p1).xy;
            vec2 p  = clamp(v_uv - u_dt*v1, u_ts, 1.0-u_ts);
            o = u_diss * texture(u_src, p);
        }`; }

    // ----- Divergence: ∂u/∂x + ∂v/∂y -----
    get FS_DIVERGENCE() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_vel; uniform vec2 u_ts;
        void main() {
            float L = texture(u_vel, v_uv - vec2(u_ts.x, 0)).x;
            float R = texture(u_vel, v_uv + vec2(u_ts.x, 0)).x;
            float T = texture(u_vel, v_uv + vec2(0, u_ts.y)).y;
            float B = texture(u_vel, v_uv - vec2(0, u_ts.y)).y;
            o = vec4(0.5*(R-L + T-B), 0.0, 0.0, 1.0);
        }`; }

    // ----- Jacobi pressure iteration -----
    get FS_JACOBI() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_prs, u_div; uniform vec2 u_ts;
        void main() {
            float L = texture(u_prs, v_uv - vec2(u_ts.x, 0)).x;
            float R = texture(u_prs, v_uv + vec2(u_ts.x, 0)).x;
            float T = texture(u_prs, v_uv + vec2(0, u_ts.y)).x;
            float B = texture(u_prs, v_uv - vec2(0, u_ts.y)).x;
            float d = texture(u_div, v_uv).x;
            o = vec4(0.25*(L+R+T+B - d), 0.0, 0.0, 1.0);
        }`; }

    // ----- Gradient subtract: u -= ∇p -----
    get FS_GRAD_SUB() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_prs, u_vel; uniform vec2 u_ts;
        void main() {
            float L = texture(u_prs, v_uv - vec2(u_ts.x, 0)).x;
            float R = texture(u_prs, v_uv + vec2(u_ts.x, 0)).x;
            float T = texture(u_prs, v_uv + vec2(0, u_ts.y)).x;
            float B = texture(u_prs, v_uv - vec2(0, u_ts.y)).x;
            vec2 vel = texture(u_vel, v_uv).xy - 0.5*vec2(R-L, T-B);
            o = vec4(vel, 0.0, 1.0);
        }`; }

    // ----- Velocity splat: Gaussian impulse -----
    get FS_SPLAT_VEL() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_src;
        uniform vec2 u_point, u_force;
        uniform float u_radius, u_ar;
        void main() {
            vec2 p = v_uv - u_point; p.x *= u_ar;
            float g = exp(-dot(p,p) / u_radius);
            o = vec4(texture(u_src, v_uv).xy + u_force * g, 0.0, 1.0);
        }`; }

    // ----- Density splat: Gaussian ink deposit -----
    get FS_SPLAT_DEN() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_src;
        uniform vec2 u_point;
        uniform float u_radius, u_ar;
        void main() {
            vec2 p = v_uv - u_point; p.x *= u_ar;
            float g = exp(-dot(p,p) / u_radius);
            o = vec4(min(texture(u_src, v_uv).r + g, 1.0), 0.0, 0.0, 1.0);
        }`; }

    // ----- Curl: ω = ∂v/∂x − ∂u/∂y -----
    get FS_CURL() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_vel; uniform vec2 u_ts;
        void main() {
            float vL = texture(u_vel, v_uv - vec2(u_ts.x, 0)).y;
            float vR = texture(u_vel, v_uv + vec2(u_ts.x, 0)).y;
            float uT = texture(u_vel, v_uv + vec2(0, u_ts.y)).x;
            float uB = texture(u_vel, v_uv - vec2(0, u_ts.y)).x;
            o = vec4(0.5*(vR - vL - (uT - uB)), 0.0, 0.0, 1.0);
        }`; }

    // ----- Vorticity confinement: re-inject lost rotation energy -----
    get FS_VORTICITY() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform sampler2D u_vel, u_curl;
        uniform vec2 u_ts;
        uniform float u_eps, u_dt;
        void main() {
            // Gradient of |curl| magnitude
            float cL = abs(texture(u_curl, v_uv - vec2(u_ts.x, 0)).x);
            float cR = abs(texture(u_curl, v_uv + vec2(u_ts.x, 0)).x);
            float cT = abs(texture(u_curl, v_uv + vec2(0, u_ts.y)).x);
            float cB = abs(texture(u_curl, v_uv - vec2(0, u_ts.y)).x);
            vec2 grad = vec2(cR - cL, cT - cB) * 0.5;
            grad /= max(length(grad), 1e-5);
            // Confinement force = ε·curl·(N×ẑ)  perpendicular to gradient
            float cv = texture(u_curl, v_uv).x;
            vec2 force = u_eps * cv * vec2(grad.y, -grad.x);
            o = vec4(texture(u_vel, v_uv).xy + force * u_dt, 0.0, 1.0);
        }`; }

    // ----- Clear buffer -----
    get FS_CLEAR() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;
        uniform float u_val;
        void main() { o = vec4(u_val); }`; }

    // ----- Composite: sharp ink mask reveal -----
    get FS_COMPOSITE() { return `#version 300 es
        precision highp float;
        in vec2 v_uv; out vec4 o;

        uniform sampler2D u_image, u_video, u_den, u_vel;
        uniform float u_distortion, u_edgeGlow, u_chromatic;
        uniform vec3 u_glowColor;
        uniform int u_mode;   // 0: video over image  1: image over video  2: distort only
        uniform vec4 u_video_transform; // xy: scale, zw: offset

        void main() {
            // --- Velocity-driven lens distortion ---
            vec2 vel = texture(u_vel, v_uv).xy;
            float spd = length(vel);
            vec2 off  = vel * u_distortion * 0.004;

            // Chromatic aberration: R and B channels displaced differently
            vec2 offR = off * (1.0 + u_chromatic * 0.12);
            vec2 offB = off * (1.0 - u_chromatic * 0.12);

            vec2 uvR = clamp(v_uv - offR, 0.001, 0.999);
            vec2 uvG = clamp(v_uv - off,  0.001, 0.999);
            vec2 uvB = clamp(v_uv - offB, 0.001, 0.999);

            vec3 img = vec3(texture(u_image,uvR).r, texture(u_image,uvG).g, texture(u_image,uvB).b);

            // Map to Hero section (top 50% of screen) and apply aspect ratio cover scaling
            vec2 heroUvR = vec2(uvR.x, (uvR.y - 0.5) * 2.0);
            vec2 heroUvG = vec2(uvG.x, (uvG.y - 0.5) * 2.0);
            vec2 heroUvB = vec2(uvB.x, (uvB.y - 0.5) * 2.0);

            vec2 videoUvR = clamp(heroUvR * u_video_transform.xy + u_video_transform.zw, 0.001, 0.999);
            vec2 videoUvG = clamp(heroUvG * u_video_transform.xy + u_video_transform.zw, 0.001, 0.999);
            vec2 videoUvB = clamp(heroUvB * u_video_transform.xy + u_video_transform.zw, 0.001, 0.999);

            float rReveal = (uvR.y >= 0.5) ? texture(u_video, videoUvR).r : 0.0;
            float gReveal = (uvG.y >= 0.5) ? texture(u_video, videoUvG).g : 0.0;
            float bReveal = (uvB.y >= 0.5) ? texture(u_video, videoUvB).b : 0.0;
            vec3 vid = vec3(rReveal, gReveal, bReveal);

            // --- Sharp ink edge from density field ---
            // Sub-texel 4-sample average reduces staircase at the threshold
            float d0 = texture(u_den, v_uv).r;
            float dL = texture(u_den, v_uv - vec2(1.0/512.0, 0.0)).r;
            float dR = texture(u_den, v_uv + vec2(1.0/512.0, 0.0)).r;
            float dT = texture(u_den, v_uv + vec2(0.0, 1.0/512.0)).r;
            float dB = texture(u_den, v_uv - vec2(0.0, 1.0/512.0)).r;
            float den = (d0*2.0 + dL + dR + dT + dB) / 6.0;

            // Narrow smoothstep → sharp ink-like boundary with just a pixel of feathering
            float inkMask = smoothstep(0.04, 0.18, den);
            // No forced-minimum opacity — canvas is fully transparent where no fluid is active

            // Edge glow: peaks in the thin boundary zone
            float edgeLo = smoothstep(0.04, 0.10, den);
            float edgeHi = 1.0 - smoothstep(0.10, 0.18, den);
            float edge   = edgeLo * edgeHi;

            // Edge gradient magnitude — glows brighter near sharp boundary
            float edgeGrad = length(vec2(dR - dL, dT - dB)) * 8.0;
            float glow = edge * u_edgeGlow * (1.0 + spd * 6.0 + edgeGrad);

            // --- Composite layers ---
            vec3 baseColor;
            if (u_mode == 0) {
                baseColor = mix(img, vid, inkMask);
            } else if (u_mode == 1) {
                baseColor = mix(vid, img, inkMask);
            } else {
                baseColor = vid;
            }

            // Edge glow highlight along the fluid boundary
            vec3 comp = mix(baseColor, baseColor + u_glowColor * glow, edge);
            float alpha = (v_uv.y >= 0.5) ? 1.0 : clamp(inkMask * 1.2, 0.0, 1.0);
            o = vec4(comp, alpha);
        }`; }
}
