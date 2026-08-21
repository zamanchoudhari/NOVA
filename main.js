/**
 * NOVA Fluid Simulation Application Entry Point
 * Handles media loading, user input events, UI bindings, and the WebGL loop.
 */

window.addEventListener('DOMContentLoaded', () => {
    // 1. DOM Elements
    const canvas = document.getElementById('webglCanvas');
    const videoAsset = document.getElementById('videoAsset');
    const loader = document.getElementById('loader');
    const loaderStatus = document.getElementById('loaderStatus');
    const preloaderVideo = document.getElementById('preloaderVideo');

    // 2. State Variables
    let gl = null;
    let simulation = null;
    let imageTexture = null;
    let videoTexture = null;
    
    // Preloader state variables
    let isPageReady = false;
    let isVideoFinished = false;
    let isPreloaderHidden = false;

    // Touch/Mouse interaction state
    let lastMouseX = 0;
    let lastMouseY = 0;
    let mouseMoved = false;

    // Fallback states (in case video asset fails to load)
    let fallbackCanvasVideo = null;
    let isVideoFallback = false;
    let fallbackVideoAngle = 0;

    // Preloader Video & Page Load Synchronization
    function checkPreloaderCompletion() {
        if (isPageReady && isVideoFinished && !isPreloaderHidden) {
            isPreloaderHidden = true;
            if (loader) {
                loader.style.opacity = '0';
                setTimeout(() => {
                    loader.style.display = 'none';
                    loader.style.pointerEvents = 'none';
                    if (preloaderVideo) {
                        preloaderVideo.pause();
                    }
                }, 800);
            }
        }
    }

    function initPreloaderVideo() {
        if (!preloaderVideo) {
            isVideoFinished = true;
            checkPreloaderCompletion();
            return;
        }

        const onVideoEnd = () => {
            if (!isVideoFinished) {
                isVideoFinished = true;
                checkPreloaderCompletion();
            }
        };

        preloaderVideo.addEventListener('ended', onVideoEnd);
        preloaderVideo.addEventListener('error', () => {
            console.warn('Preloader video encountered an error, falling through.');
            onVideoEnd();
        });

        const playPromise = preloaderVideo.play();
        if (playPromise !== undefined) {
            playPromise.catch(err => {
                console.warn('Preloader video autoplay deferred or blocked:', err);
            });
        }

        // Safety timeout in case video gets stuck or fails to fire ended
        setTimeout(() => {
            if (!isVideoFinished) {
                onVideoEnd();
            }
        }, 12000);
    }

    initPreloaderVideo();





    // WebGL Settings Structure — PRESERVED EXACTLY AS SPECIFIED
    const settings = {
        renderMode: 0,
        dissipation: 0.990,
        viscosity: 0.880,
        distortionStrength: 0.0,
        chromaticAberration: 2.5,
        brushRadius: 0.0140,
        edgeGlowStrength: 0.0,
        edgeGlowColor: [0.0, 1.0, 0.8]
    };

    // 3. Initialize WebGL Context
    function initWebGL() {
        const options = {
            alpha: true,
            depth: false,
            stencil: false,
            antialias: false,
            premultipliedAlpha: false,
            preserveDrawingBuffer: false,
            powerPreference: "high-performance"
        };

        gl = canvas.getContext('webgl2', options);
        if (!gl) {
            if (loaderStatus) {
                loaderStatus.innerHTML = '<span style="color:#ff3366">WebGL 2 not supported by your browser or hardware.</span>';
            }
            return false;
        }

        // Setup clear color and disable depth test
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        gl.disable(gl.DEPTH_TEST);

        // Instantiate simulation solver
        simulation = new FluidSimulation(canvas, gl);
        simulation.init();
        
        return true;
    }

    // Convert hex color string to normalized RGB array
    function hexToRgb(hex) {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result ? [
            parseInt(result[1], 16) / 255,
            parseInt(result[2], 16) / 255,
            parseInt(result[3], 16) / 255
        ] : [0.0, 1.0, 0.8];
    }

    // 4. Procedural Fallback for Video Asset
    function createProceduralVideoFallback() {
        isVideoFallback = true;
        fallbackCanvasVideo = document.createElement('canvas');
        fallbackCanvasVideo.width = 1280;
        fallbackCanvasVideo.height = 720;
        console.warn('Video "nova.mp4" failed to load. Initialized procedural fallback.');
    }

    function drawVideoFallbackFrame() {
        const ctx = fallbackCanvasVideo.getContext('2d');
        const w = 1280;
        const h = 720;

        // Draw dark colorful background
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, '#001a33');
        grad.addColorStop(0.5, '#1a0033');
        grad.addColorStop(1, '#33001a');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        // Draw swirling glowing particle structures
        fallbackVideoAngle += 0.015;
        ctx.shadowBlur = 20;
        ctx.fillStyle = 'rgba(0, 255, 204, 0.8)';
        ctx.shadowColor = 'rgba(0, 255, 204, 0.4)';

        for (let i = 0; i < 60; i++) {
            const angleVal = fallbackVideoAngle + (i * Math.PI * 2 / 60);
            const radius = 200 + Math.sin(fallbackVideoAngle * 3 + i) * 60;
            const x = w/2 + Math.cos(angleVal) * radius;
            const y = h/2 + Math.sin(angleVal) * radius * 0.8;
            
            ctx.beginPath();
            ctx.arc(x, y, 6 + Math.cos(i) * 3, 0, Math.PI * 2);
            ctx.fill();
        }

        // Draw brand placeholder title
        ctx.shadowBlur = 30;
        ctx.shadowColor = 'rgba(255, 255, 255, 0.5)';
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 80px "Space Grotesk", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('NOVA VIDEO STREAM', w / 2, h / 2 - 20);

        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
        ctx.font = '400 24px "Outfit", sans-serif';
        ctx.fillText('(PLACEHOLDER VIDEO: place "nova.mp4" in directory)', w / 2, h / 2 + 60);
    }

    // 5. Procedural NOVA Wordmark Texture Generation with Thin Translucent Sheet Effect
    /**
     * Generates a custom geometric NOVA wordmark texture:
     * - Vector geometry replicated from reference image (N, O, V, A)
     * - Background: Solid White #FFFFFF
     * - Wordmark original: Pure Black #000000
     * - Overlay: Thin translucent white sheet (~85% opacity) over the wordmark
     * - Result at rest: Black letters appear physically softened to a pale off-white / light gray #D9D9D9
     * - When fluid animation passes over: Fluid distorts & reveals the deep black contrast underneath
     */
    function generateNovaWordmarkCanvas(viewportWidth, viewportHeight) {
        const offscreen = document.createElement('canvas');
        const dpr = Math.max(window.devicePixelRatio || 1, 2);
        const w = Math.max(viewportWidth * dpr, 1024);
        const h = Math.max(viewportHeight * dpr, 1024);
        offscreen.width = w;
        offscreen.height = h;

        const ctx = offscreen.getContext('2d');

        // Solid white background
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);

        // NOVA wordmark footprint: clamp(320px, 72vw, 980px)
        const cssWidth = Math.min(980, Math.max(320, viewportWidth * 0.72));
        const cssHeight = cssWidth * (240 / 1000);

        const wordmarkW = (cssWidth / viewportWidth) * w;
        const wordmarkH = wordmarkW * (240 / 1000);

        // Center wordmark in the Hero section (top 50% of the 200vh continuous canvas)
        const wordmarkX = (w - wordmarkW) / 2;
        const wordmarkY = (h * 0.5 - wordmarkH) / 2;

        ctx.save();
        ctx.translate(wordmarkX, wordmarkY);
        ctx.scale(wordmarkW / 1000, wordmarkH / 240);

        ctx.fillStyle = '#000000';

        // Exact requested NOVA typography paths
        ctx.fill(new Path2D("M 65,0 H 99 V 240 H 65 Z M 241,0 H 275 V 240 H 241 Z M 65,0 H 99 L 275,240 H 241 Z"));
        ctx.fill(new Path2D("M 420,0 A 120,120 0 1,0 420,240 A 120,120 0 1,0 420,0 Z M 420,34 A 86,86 0 1,1 420,206 A 86,86 0 1,1 420,34 Z"));
        ctx.fill(new Path2D("M 532,0 H 566 L 637,162 L 708,0 H 742 L 637,240 Z"));
        ctx.fill(new Path2D("M 726,240 H 760 L 830,78 L 900,240 H 934 L 830,0 Z"));

        ctx.restore();

        return offscreen;
    }

    function setupImageTexture() {
        const wordmarkCanvas = generateNovaWordmarkCanvas(canvas.width, canvas.height);
        imageTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, imageTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, wordmarkCanvas);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }

    function updateImageTexture() {
        if (!gl || !imageTexture) return;
        const wordmarkCanvas = generateNovaWordmarkCanvas(canvas.width, canvas.height);
        gl.bindTexture(gl.TEXTURE_2D, imageTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, wordmarkCanvas);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }

    function setupVideoTexture() {
        videoTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, videoTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        
        // Initial dry upload
        if (isVideoFallback) {
            drawVideoFallbackFrame();
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fallbackCanvasVideo);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
        }
    }

    // 6. Media Loader Coordination
    function loadAssets() {
        if (loaderStatus) {
            loaderStatus.textContent = 'Initializing NOVA visual wordmark engine...';
        }
        
        let videoLoaded = false;

        function checkLoadComplete() {
            if (videoLoaded && !isPageReady) {
                // Compile WebGL Textures
                setupImageTexture();
                setupVideoTexture();

                // Start video playback if available
                if (!isVideoFallback) {
                    videoAsset.play().catch(err => {
                        console.log("Autoplay blocked or unavailable.", err);
                    });
                }
                
                // Launch Animation loop
                requestAnimationFrame(tick);

                // Mark page / WebGL engine ready
                isPageReady = true;
                checkPreloaderCompletion();
            }
        }

        // Video loading hooks
        function onVideoLoadSuccess() {
            if (!videoLoaded) {
                console.log("Video loaded successfully. ReadyState: " + videoAsset.readyState);
                videoLoaded = true;
                checkLoadComplete();
            }
        }

        videoAsset.onloadedmetadata = onVideoLoadSuccess;
        videoAsset.onloadeddata = onVideoLoadSuccess;
        videoAsset.oncanplay = onVideoLoadSuccess;
        videoAsset.oncanplaythrough = onVideoLoadSuccess;

        videoAsset.onerror = () => {
            const mediaErr = videoAsset.error;
            const errMsg = mediaErr ? `code=${mediaErr.code}, message=${mediaErr.message}` : "unknown error";
            console.error('Video Asset Load Error: ' + errMsg);
            createProceduralVideoFallback();
            videoLoaded = true;
            checkLoadComplete();
        };

        if (videoAsset.readyState >= 2) {
            console.log("Video already cached/loaded. ReadyState: " + videoAsset.readyState);
            videoLoaded = true;
        }
        
        checkLoadComplete();
        
        // Timeout safety: if video loading takes > 4s, proceed with video fallback
        setTimeout(() => {
            if (!videoLoaded) {
                createProceduralVideoFallback();
                videoLoaded = true;
            }
            checkLoadComplete();
        }, 4000);
    }

    // 7. Viewport Resizing
    function resizeCanvas() {
        const displayWidth = canvas.clientWidth || window.innerWidth;
        const displayHeight = canvas.clientHeight || (window.innerHeight * 2);
        
        if (canvas.width !== displayWidth || canvas.height !== displayHeight) {
            canvas.width = displayWidth;
            canvas.height = displayHeight;
            updateImageTexture();
        }
    }

    // 8. User Interaction listeners — CONTINUOUS TOP REGION UP TO PICTURE ADDED
    function initInteraction() {
        const getCanvasMousePos = (e) => {
            const rect = canvas.getBoundingClientRect();
            const clientX = e.touches ? e.touches[0].clientX : e.clientX;
            const clientY = e.touches ? e.touches[0].clientY : e.clientY;

            // Confine interaction strictly to when cursor is inside continuous top canvas area
            if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
                return null;
            }

            return {
                x: (clientX - rect.left) / rect.width,
                y: 1.0 - (clientY - rect.top) / rect.height
            };
        };

        const handleMove = (x, y) => {
            if (!mouseMoved) {
                lastMouseX = x;
                lastMouseY = y;
                mouseMoved = true;
                return;
            }

            const dx = x - lastMouseX;
            const dy = y - lastMouseY;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist < 0.0004) return;

            const speed = Math.min(dist * 180.0, 18.0);
            const forceX = dx * speed;
            const forceY = dy * speed;
            const radius = settings.brushRadius * (1.0 + Math.min(speed, 10.0) * 0.08);
            const steps = Math.max(1, Math.floor(dist / (settings.brushRadius * 0.2)));

            for (let s = 0; s <= steps; s++) {
                const t = s / steps;
                const ix = lastMouseX + dx * t;
                const iy = lastMouseY + dy * t;
                simulation.queueSplat(ix, iy, forceX, forceY, radius);
            }

            lastMouseX = x;
            lastMouseY = y;
        };

        window.addEventListener('mousemove', (e) => {
            const pos = getCanvasMousePos(e);
            if (pos) {
                handleMove(pos.x, pos.y);
            } else {
                mouseMoved = false;
            }
        });

        window.addEventListener('touchmove', (e) => {
            if (e.touches.length > 0) {
                const pos = getCanvasMousePos(e);
                if (pos) {
                    handleMove(pos.x, pos.y);
                } else {
                    mouseMoved = false;
                }
            }
        }, { passive: true });

        window.addEventListener('touchstart', () => {
            mouseMoved = false;
        }, { passive: true });

        window.addEventListener('mousedown', () => {
            mouseMoved = false;
        });

        window.addEventListener('mouseleave', () => {
            mouseMoved = false;
        });
    }

    // 9. Main Animation Loop tick
    let lastTime = performance.now();

    function tick(now) {
        let dt = (now - lastTime) / 1000;
        lastTime = now;
        dt = Math.min(dt, 0.033);

        resizeCanvas();

        // Step 1: Advance fluid simulation solver
        simulation.step(dt, settings.viscosity, settings.dissipation);

        // Step 2: Bind and update the Video Texture
        let videoAR = 16 / 9;
        gl.bindTexture(gl.TEXTURE_2D, videoTexture);
        if (isVideoFallback) {
            drawVideoFallbackFrame();
            const canvasSource = fallbackCanvasVideo;
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvasSource);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            videoAR = 16 / 9;
        } else {
            if (videoAsset.readyState >= videoAsset.HAVE_CURRENT_DATA) {
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, videoAsset);
                gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                videoAR = (videoAsset.videoWidth && videoAsset.videoHeight) ? (videoAsset.videoWidth / videoAsset.videoHeight) : (16 / 9);
            }
        }

        // Step 3: Draw final scene composite with correct video aspect ratio
        simulation.render(imageTexture, videoTexture, canvas.width, canvas.height, settings, videoAR);

        requestAnimationFrame(tick);
    }

    const menuButton = document.getElementById('menuButton');
    const menuPanel = document.getElementById('menuPanel');

    function closeMenu() {
        if (!menuButton || !menuPanel) return;
        menuButton.setAttribute('aria-expanded', 'false');
        menuPanel.classList.remove('open');
    }

    function openMenu() {
        if (!menuButton || !menuPanel) return;
        if (!menuPanel.classList.contains('open')) {
            menuPanel.classList.add('open');
        }
        menuButton.setAttribute('aria-expanded', 'true');
    }

    if (menuButton && menuPanel) {
        menuButton.addEventListener('mouseenter', () => {
            openMenu();
        });

        menuPanel.addEventListener('mouseenter', () => {
            openMenu();
        });

        menuButton.addEventListener('mouseleave', (event) => {
            const nextTarget = event.relatedTarget;
            if (nextTarget && menuPanel.contains(nextTarget)) {
                return;
            }
            closeMenu();
        });

        menuPanel.addEventListener('mouseleave', (event) => {
            const nextTarget = event.relatedTarget;
            if (nextTarget && menuButton.contains(nextTarget)) {
                return;
            }
            closeMenu();
        });

        menuPanel.querySelectorAll('a').forEach((link) => {
            link.addEventListener('click', () => {
                const href = link.getAttribute('href');
                if (href === '#works') {
                    const works = document.getElementById('works');
                    if (works) {
                        works.scrollIntoView({ behavior: 'smooth' });
                    }
                } else if (href === '#footer') {
                    const footer = document.getElementById('footer');
                    if (footer) {
                        footer.scrollIntoView({ behavior: 'smooth' });
                    }
                }
                closeMenu();
            });
        });

        document.addEventListener('click', (event) => {
            if (!menuButton.contains(event.target) && !menuPanel.contains(event.target)) {
                closeMenu();
            }
        });

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                closeMenu();
            }
        });
    }

    // 10. Execute Initialization
    if (initWebGL()) {
        initInteraction();
        loadAssets();
    }

/* =========================================================
   WORKS — EDITORIAL SCROLL ANIMATION
   ========================================================= */

function initWorksScroll() {
    const projects = document.querySelectorAll('.works-project');
    if (!projects.length) return;

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function smoothStep(value) {
        return value * value * (3 - 2 * value);
    }

    function updateWorks() {
        const viewportHeight = window.innerHeight;

        projects.forEach((project) => {
            const image = project.querySelector('.works-project-image');
            const imageElement = image.querySelector('img');
            const description = project.querySelector('.works-project-description');
            const rect = project.getBoundingClientRect();

            const animationDistance = viewportHeight * 0.5;
            let progress = (-rect.top) / animationDistance;
            progress = clamp(progress, 0, 1);

            let animationProgress;
            if (progress <= 0.10) {
                animationProgress = progress / 0.10;
            } else {
                animationProgress = 1;
            }
            const eased = smoothStep(animationProgress);

            const startWidth = 100;
            const endWidth = 50;
            const startHeight = 100;
            const endHeight = 50;

            const width = startWidth + (endWidth - startWidth) * eased;
            const height = startHeight + (endHeight - startHeight) * eased;

            const top = (100 - height);
            let left;

            if (project.classList.contains('works-project-right')) {
                left = 100 - width;
            } else {
                left = 0;
            }

            image.style.width = `${width}vw`;
            image.style.height = `${height}vh`;
            image.style.left = `${left}vw`;
            image.style.top = `${top}vh`;

            const radius = 2 + (eased * 3);
            image.style.borderRadius = `${radius}px`;

            const imageScale = 1.02 - (eased * 0.02);
            imageElement.style.transform = `scale(${imageScale})`;

            let descriptionProgress = progress;
            descriptionProgress = clamp(descriptionProgress, 0, 1);
            const descriptionEase = smoothStep(descriptionProgress);

            description.style.opacity = descriptionEase;

            const direction = project.classList.contains('works-project-right') ? -35 : 35;
            const translateX = direction * (1 - descriptionEase);
            description.style.transform = `translate(${translateX}px,0)`;
        });
    }

    window.addEventListener('scroll', updateWorks, { passive: true });
    window.addEventListener('resize', updateWorks);
    updateWorks();
}

initWorksScroll();
});