(function() {
  if (window.__BEAST_STRIKE_LOADED__) return;
  window.__BEAST_STRIKE_LOADED__ = true;

  const APP_PIN = "1234";
  let isUnlocked = sessionStorage.getItem("bsp_unlocked") === "true";

  // --- AUDIO ENGINE STATE ---
  let audioCtx = null;
  let micSource = null;
  let highPass = null;
  let bassFilter = null;
  let vocalFilter = null;
  let distortionNode = null;
  let delayNode = null;
  let delayFeedback = null;
  let mainGain = null;
  let compressor = null;
  let destinationNode = null;
  let videoSourceNode = null;
  let videoGainNode = null;

  let currentBoost = 1.5;
  let currentVoiceIndex = 0;
  let bgVideoEl = null;
  let isVideoMuted = false;

  // --- 16 VOICES + WAR FIGHT MODES ---
  const VOICES = [
    { name: "1. NORMAL", bass: 2, vocal: 2, filterFreq: 8000, dist: 0, delay: 0, pitchType: "normal" },
    { name: "2. DEEP MAFIA", bass: 14, vocal: 3, filterFreq: 900, dist: 0.1, delay: 0, pitchType: "deep" },
    { name: "3. CHIPMUNK", bass: -10, vocal: 12, filterFreq: 6000, dist: 0, delay: 0, pitchType: "high" },
    { name: "4. DEMON BEAST", bass: 18, vocal: -2, filterFreq: 650, dist: 0.55, delay: 0.04, pitchType: "deep" },
    { name: "5. CYBER ROBOT", bass: 4, vocal: 8, filterFreq: 2200, dist: 0.35, delay: 0.03, pitchType: "robot" },
    { name: "6. ALIEN", bass: -6, vocal: 10, filterFreq: 4200, dist: 0.15, delay: 0.06, pitchType: "high" },
    { name: "7. BABY TONE", bass: -12, vocal: 14, filterFreq: 6500, dist: 0, delay: 0, pitchType: "high" },
    { name: "8. OLD DON", bass: 8, vocal: 4, filterFreq: 1100, dist: 0.25, delay: 0, pitchType: "deep" },
    { name: "9. GHOST ECHO", bass: 5, vocal: 2, filterFreq: 1400, dist: 0.05, delay: 0.28, pitchType: "echo" },
    { name: "10. MONSTER", bass: 20, vocal: -4, filterFreq: 550, dist: 0.75, delay: 0.02, pitchType: "deep" },
    { name: "11. HELIUM", bass: -15, vocal: 15, filterFreq: 7200, dist: 0, delay: 0, pitchType: "high" },
    { name: "12. WALKIE RADIO", bass: -8, vocal: 12, filterFreq: 1600, dist: 0.3, delay: 0, pitchType: "radio" },
    { name: "13. PHONE CALL", bass: -5, vocal: 9, filterFreq: 1800, dist: 0.15, delay: 0, pitchType: "radio" },
    { name: "14. DARK CAVE", bass: 10, vocal: 3, filterFreq: 1500, dist: 0.05, delay: 0.35, pitchType: "echo" },
    { name: "15. VILLAIN", bass: 15, vocal: 6, filterFreq: 850, dist: 0.4, delay: 0.1, pitchType: "deep" },
    { name: "16. WAR GOD 🔥", bass: 12, vocal: 10, filterFreq: 4500, dist: 0.2, delay: 0, pitchType: "war" }
  ];

  function makeDistortionCurve(amount) {
    const k = amount * 100;
    const n_samples = 44100;
    const curve = new Float32Array(n_samples);
    const deg = Math.PI / 180;
    for (let i = 0; i < n_samples; ++i) {
      const x = (i * 2) / n_samples - 1;
      curve[i] = k === 0 ? x : ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  function initAudioContext() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume();
    }
  }

  function applyVoicePreset(index) {
    currentVoiceIndex = index;
    const v = VOICES[index] || VOICES[0];
    if (!audioCtx || !bassFilter) return;

    bassFilter.gain.value = v.bass;
    vocalFilter.gain.value = v.vocal;
    vocalFilter.frequency.value = v.pitchType === "high" ? 3800 : v.pitchType === "deep" ? 1200 : 2500;
    distortionNode.curve = makeDistortionCurve(v.dist);
    delayNode.delayTime.value = v.delay;
    delayFeedback.gain.value = v.delay > 0 ? 0.38 : 0;
  }

  function setGainBoost(multiplier) {
    currentBoost = multiplier;
    if (mainGain) {
      // Safe logarithmic scaling so 100x hits massive loudness without WhatsApp server mute/choke
      const scaledGain = multiplier <= 10 ? multiplier * 0.9 : 9 + (multiplier - 10) * 0.25;
      mainGain.gain.value = scaledGain;
    }
    const label = document.getElementById("bsp-gain-val");
    if (label) label.innerText = multiplier + "x";
  }

  function createBoostedStream(originalStream) {
    if (originalStream._bspProcessed) return originalStream;
    initAudioContext();

    micSource = audioCtx.createMediaStreamSource(originalStream);

    // 1. 80Hz High-Pass (Cuts wind/popping noise when shouting)
    highPass = audioCtx.createBiquadFilter();
    highPass.type = "highpass";
    highPass.frequency.value = 80;

    // 2. Bass Filter
    bassFilter = audioCtx.createBiquadFilter();
    bassFilter.type = "lowshelf";
    bassFilter.frequency.value = 220;

    // 3. Vocal Presence / Tone Filter
    vocalFilter = audioCtx.createBiquadFilter();
    vocalFilter.type = "peaking";
    vocalFilter.frequency.value = 2500;
    vocalFilter.Q.value = 1.2;

    // 4. Distortion / Aggression
    distortionNode = audioCtx.createWaveShaper();
    distortionNode.oversample = "4x";

    // 5. Echo / Delay
    delayNode = audioCtx.createDelay(1.0);
    delayFeedback = audioCtx.createGain();
    delayFeedback.gain.value = 0;

    // 6. Main Gain Boost
    mainGain = audioCtx.createGain();

    // 7. Hard Dynamics Compressor (Anti-Choke Limiter)
    compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 12;
    compressor.ratio.value = 12;
    compressor.attack.value = 0.002;
    compressor.release.value = 0.15;

    destinationNode = audioCtx.createMediaStreamDestination();

    // Connect Chain
    micSource.connect(highPass);
    highPass.connect(bassFilter);
    bassFilter.connect(vocalFilter);
    vocalFilter.connect(distortionNode);
    distortionNode.connect(mainGain);

    // Delay loop
    distortionNode.connect(delayNode);
    delayNode.connect(delayFeedback);
    delayFeedback.connect(delayNode);
    delayNode.connect(mainGain);

    mainGain.connect(compressor);
    compressor.connect(destinationNode);

    // Connect Gallery Video Audio into Call Stream if active
    routeVideoToCall();

    applyVoicePreset(currentVoiceIndex);
    setGainBoost(currentBoost);

    const outStream = destinationNode.stream;
    outStream._bspProcessed = true;
    return outStream;
  }

  function routeVideoToCall() {
    if (!bgVideoEl || !audioCtx || !compressor) return;
    try {
      if (!videoSourceNode) {
        videoSourceNode = audioCtx.createMediaElementSource(bgVideoEl);
        videoGainNode = audioCtx.createGain();
        videoGainNode.gain.value = 1.0;
        videoSourceNode.connect(videoGainNode);
        videoGainNode.connect(audioCtx.destination); // Hear locally
      }
      videoGainNode.connect(compressor); // Send into WhatsApp Call/Voice Note
    } catch (e) {}
  }

  // --- OVERRIDE getUserMedia ---
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async function(constraints) {
      if (constraints && constraints.audio) {
        if (typeof constraints.audio === "object") {
          constraints.audio.echoCancellation = false;
          constraints.audio.noiseSuppression = false;
          constraints.audio.autoGainControl = false;
        } else {
          constraints.audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
        }
      }
      const stream = await origGetUserMedia(constraints);
      if (stream && stream.getAudioTracks().length > 0) {
        return createBoostedStream(stream);
      }
      return stream;
    };
  }

  // --- OVERRIDE RTCPeerConnection ---
  if (window.RTCPeerConnection) {
    const OrigPC = window.RTCPeerConnection;
    window.RTCPeerConnection = function(...args) {
      const pc = new OrigPC(...args);
      const origAddTrack = pc.addTrack.bind(pc);
      pc.addTrack = function(track, ...streams) {
        if (track && track.kind === "audio" && !streams[0]?._bspProcessed) {
          const boosted = createBoostedStream(new MediaStream([track]));
          return origAddTrack(boosted.getAudioTracks()[0], boosted);
        }
        return origAddTrack(track, ...streams);
      };
      return pc;
    };
    window.RTCPeerConnection.prototype = OrigPC.prototype;
  }

  // --- OVERRIDE MediaRecorder (Voice Messages - Opus 64kbps) ---
  if (window.MediaRecorder) {
    const OrigMR = window.MediaRecorder;
    window.MediaRecorder = function(stream, options) {
      let finalStream = stream;
      if (stream && stream.getAudioTracks && stream.getAudioTracks().length > 0 && !stream._bspProcessed) {
        try {
          finalStream = createBoostedStream(stream);
        } catch (e) {}
      }
      const finalOpts = {
        mimeType: "audio/webm;codecs=opus",
        audioBitsPerSecond: 64000,
        ...options
      };
      try {
        return new OrigMR(finalStream, finalOpts);
      } catch (e) {
        return new OrigMR(finalStream, options);
      }
    };
    window.MediaRecorder.prototype = OrigMR.prototype;
  }

  // --- NEON CAGE UI & BACKGROUND VIDEO BUILDER ---
  function buildUI() {
    if (document.getElementById("bsp-root")) return;

    const style = document.createElement("style");
    style.innerHTML = `
      #bsp-bg-video {
        position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
        object-fit: cover; z-index: 999990; pointer-events: none;
        opacity: 0.32; display: none;
      }
      #bsp-float-btn {
        position: fixed; top: 14px; right: 14px; z-index: 999999;
        background: linear-gradient(135deg, #ff0055, #7000ff);
        color: #fff; border: 2px solid #00ff88; border-radius: 50px;
        padding: 10px 16px; font-family: sans-serif; font-weight: 900;
        font-size: 13px; box-shadow: 0 0 18px #ff0055, 0 0 10px #00ff88;
        cursor: pointer; letter-spacing: 0.5px;
      }
      #bsp-panel {
        position: fixed; top: 60px; right: 10px; left: 10px; max-width: 420px;
        margin: 0 auto; max-height: 82vh; overflow-y: auto; z-index: 999998;
        background: rgba(12, 6, 28, 0.92); backdrop-filter: blur(14px);
        border: 2px solid #00ff88; border-radius: 18px; padding: 14px;
        color: #fff; font-family: sans-serif; display: none;
        box-shadow: 0 0 30px rgba(255, 0, 85, 0.7), inset 0 0 15px rgba(0, 255, 136, 0.25);
      }
      .bsp-header {
        display: flex; justify-content: space-between; align-items: center;
        border-bottom: 1px solid rgba(0,255,136,0.3); padding-bottom: 8px; margin-bottom: 10px;
      }
      .bsp-title {
        font-size: 16px; font-weight: 900;
        background: linear-gradient(90deg, #00ff88, #00d4ff, #ff0055);
        -webkit-background-clip: text; -webkit-text-fill-color: transparent;
      }
      .bsp-box {
        background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(0, 255, 136, 0.35);
        border-radius: 12px; padding: 10px; margin-bottom: 10px;
      }
      .bsp-label { font-size: 11px; font-weight: bold; color: #00ff88; margin-bottom: 6px; display: flex; justify-content: space-between; }
      #bsp-slider { width: 100%; accent-color: #ff0055; height: 8px; }
      .bsp-jump-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-top: 8px; }
      .bsp-jump-btn {
        background: linear-gradient(135deg, #1f0036, #3d0026); color: #fff;
        border: 1.5px solid #ff0055; border-radius: 8px; padding: 8px 4px;
        font-weight: 900; font-size: 12px; cursor: pointer; text-align: center;
      }
      .bsp-jump-btn.war { background: linear-gradient(135deg, #ff0055, #ff7b00); border-color: #fff; box-shadow: 0 0 12px #ff0055; }
      .bsp-cage-grid {
        display: grid; grid-template-columns: repeat(2, 1fr); gap: 7px;
      }
      .bsp-voice-btn {
        background: repeating-linear-gradient(45deg, rgba(0,255,136,0.06), rgba(0,255,136,0.06) 4px, rgba(0,0,0,0.4) 4px, rgba(0,0,0,0.4) 8px);
        color: #e0ffe8; border: 1.5px solid #00d4ff; border-radius: 10px;
        padding: 9px 6px; font-size: 11px; font-weight: 800; cursor: pointer;
        text-shadow: 0 0 5px #000; box-shadow: inset 0 0 8px rgba(0, 212, 255, 0.3);
      }
      .bsp-voice-btn.active {
        background: linear-gradient(135deg, #00ff88, #00d4ff);
        color: #000; border-color: #fff; box-shadow: 0 0 14px #00ff88;
      }
      .bsp-vid-controls { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
      .bsp-vid-btn {
        flex: 1; background: #1a0b2e; color: #fff; border: 1px solid #00ff88;
        border-radius: 8px; padding: 7px 5px; font-size: 11px; font-weight: bold; cursor: pointer;
      }
      #bsp-lock-screen {
        position: fixed; inset: 0; z-index: 1000000;
        background: radial-gradient(circle, #1a0033 0%, #05000d 100%);
        display: flex; flex-direction: column; align-items: center; justify-content: center;
        color: #fff; font-family: sans-serif;
      }
      #bsp-pin-input {
        background: #111; border: 2px solid #00ff88; color: #00ff88;
        font-size: 22px; text-align: center; padding: 10px; border-radius: 12px;
        width: 180px; margin: 14px 0; letter-spacing: 6px;
      }
      #bsp-unlock-btn {
        background: linear-gradient(90deg, #00ff88, #ff0055); color: #000;
        font-weight: 900; border: none; padding: 12px 30px; border-radius: 50px; font-size: 15px;
      }
    `;
    document.head.appendChild(style);

    const root = document.createElement("div");
    root.id = "bsp-root";

    // Background Video Element
    bgVideoEl = document.createElement("video");
    bgVideoEl.id = "bsp-bg-video";
    bgVideoEl.loop = true;
    bgVideoEl.playsInline = true;
    root.appendChild(bgVideoEl);

    // Lock Screen
    if (!isUnlocked) {
      const lock = document.createElement("div");
      lock.id = "bsp-lock-screen";
      lock.innerHTML = `
        <div style="font-size:24px;font-weight:900;color:#00ff88;text-shadow:0 0 15px #00ff88;">🐯 BEAST STRIKE PRO</div>
        <div style="font-size:12px;color:#ff0055;margin-top:4px;">ENTER ACCESS PIN</div>
        <input type="password" id="bsp-pin-input" maxlength="6" placeholder="****" />
        <button id="bsp-unlock-btn">UNLOCK ENGINE</button>
      `;
      root.appendChild(lock);
    }

    // Floating Button
    const floatBtn = document.createElement("button");
    floatBtn.id = "bsp-float-btn";
    floatBtn.innerText = "🐯 BEAST PRO";
    root.appendChild(floatBtn);

    // Control Panel
    const panel = document.createElement("div");
    panel.id = "bsp-panel";
    panel.innerHTML = `
      <div class="bsp-header">
        <span class="bsp-title">🐯 BEAST STRIKE PRO v1.0</span>
        <button id="bsp-close-panel" style="background:#ff0055;color:#fff;border:none;border-radius:8px;padding:4px 10px;font-weight:bold;">X</button>
      </div>

      <div class="bsp-box">
        <div class="bsp-label">
          <span>🔥 FIGHT GAIN BOOST (1x - 100x)</span>
          <span id="bsp-gain-val" style="color:#ff0055;font-size:14px;">1.5x</span>
        </div>
        <input type="range" id="bsp-slider" min="1" max="10" step="0.5" value="1.5" />
        <div class="bsp-jump-row">
          <button class="bsp-jump-btn" data-boost="1">1x</button>
          <button class="bsp-jump-btn" data-boost="30">30x</button>
          <button class="bsp-jump-btn" data-boost="50">50x</button>
          <button class="bsp-jump-btn war" data-boost="100">100x WAR</button>
        </div>
      </div>

      <div class="bsp-box">
        <div class="bsp-label"><span>🎬 GALLERY VIDEO (BG + IN-CALL)</span></div>
        <input type="file" id="bsp-video-file" accept="video/*" style="display:none;" />
        <div class="bsp-vid-controls">
          <button class="bsp-vid-btn" id="bsp-pick-vid" style="background:#ff0055;">📂 Select Video</button>
          <button class="bsp-vid-btn" id="bsp-play-vid">▶ Play</button>
          <button class="bsp-vid-btn" id="bsp-pause-vid">⏸ Pause</button>
          <button class="bsp-vid-btn" id="bsp-mute-vid">🔊 Sound</button>
          <button class="bsp-vid-btn" id="bsp-stop-vid" style="border-color:#ff0055;">⏹ Stop</button>
        </div>
      </div>

      <div class="bsp-box">
        <div class="bsp-label"><span>🎭 16 NEON CAGE VOICES & FIGHT MODES</span></div>
        <div class="bsp-cage-grid" id="bsp-voice-grid"></div>
      </div>
    `;
    root.appendChild(panel);
    document.body.appendChild(root);

    // Populate 16 Voices
    const grid = document.getElementById("bsp-voice-grid");
    VOICES.forEach((v, idx) => {
      const btn = document.createElement("button");
      btn.className = "bsp-voice-btn" + (idx === 0 ? " active" : "");
      btn.innerText = v.name;
      btn.onclick = () => {
        initAudioContext();
        document.querySelectorAll(".bsp-voice-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        applyVoicePreset(idx);
      };
      grid.appendChild(btn);
    });

    // Event Listeners
    if (!isUnlocked) {
      document.getElementById("bsp-unlock-btn").onclick = () => {
        const val = document.getElementById("bsp-pin-input").value;
        if (val === APP_PIN) {
          sessionStorage.setItem("bsp_unlocked", "true");
          document.getElementById("bsp-lock-screen").remove();
        } else {
          alert("Wrong PIN! Default PIN is 1234");
        }
      };
    }

    floatBtn.onclick = () => {
      initAudioContext();
      panel.style.display = panel.style.display === "none" ? "block" : "none";
    };
    document.getElementById("bsp-close-panel").onclick = () => {
      panel.style.display = "none";
    };

    const slider = document.getElementById("bsp-slider");
    slider.oninput = () => setGainBoost(parseFloat(slider.value));

    document.querySelectorAll(".bsp-jump-btn").forEach(btn => {
      btn.onclick = () => {
        const val = parseFloat(btn.getAttribute("data-boost"));
        if (val <= 10) slider.value = val;
        setGainBoost(val);
      };
    });

    // Video Controls
    const fileInput = document.getElementById("bsp-video-file");
    document.getElementById("bsp-pick-vid").onclick = () => fileInput.click();
    fileInput.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      initAudioContext();
      const url = URL.createObjectURL(file);
      bgVideoEl.src = url;
      bgVideoEl.style.display = "block";
      bgVideoEl.play();
      routeVideoToCall();
    };

    document.getElementById("bsp-play-vid").onclick = () => {
      if (bgVideoEl.src) {
        bgVideoEl.style.display = "block";
        bgVideoEl.play();
      }
    };
    document.getElementById("bsp-pause-vid").onclick = () => bgVideoEl.pause();
    document.getElementById("bsp-mute-vid").onclick = (e) => {
      isVideoMuted = !isVideoMuted;
      bgVideoEl.muted = isVideoMuted;
      if (videoGainNode) videoGainNode.gain.value = isVideoMuted ? 0 : 1.0;
      e.target.innerText = isVideoMuted ? "🔇 Muted" : "🔊 Sound";
    };
    document.getElementById("bsp-stop-vid").onclick = () => {
      bgVideoEl.pause();
      bgVideoEl.currentTime = 0;
      bgVideoEl.style.display = "none";
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", buildUI);
  } else {
    buildUI();
  }
})();
     
