/**
 * auto_scorer_client.js
 * ---------------------
 * Browser client for the local real-time Semantic Fluency auto-scorer
 * running on ws://localhost:5002 (python_scripts/auto_scorer.py).
 *
 * Non-breaking design:
 *  - Existing .webm MediaRecorder recording and Firebase/LocalSink/DiskWriter
 *    uploads remain completely untouched.
 *  - If ws://localhost:5002 is unreachable or disconnects mid-trial,
 *    automatically falls back to MANUAL mode so the manual '1' key stays
 *    immediately active with zero interruption.
 *  - Renders an unobtrusive experimenter HUD showing AUTO / MANUAL status
 *    and mic activity without displaying individual scored words.
 *  - Press Ctrl+Shift+M at any time to manually toggle AUTO / MANUAL override.
 */

(function () {
    'use strict';

    var WS_URL = 'ws://localhost:5002';
    var RECONNECT_BASE_MS = 1500;
    var RECONNECT_MAX_MS = 10000;

    var ws = null;
    var wsConnected = false;
    var manualOverride = false;
    var reconnectDelay = RECONNECT_BASE_MS;
    var reconnectTimer = null;

    // Audio streaming state
    var audioContext = null;
    var mediaSource = null;
    var workletNode = null;
    var fallbackProcessor = null;
    var silentGain = null;

    // Current category session state
    var sessionActive = false;
    var currentCategory = '';
    var currentMeta = null;
    var onScoreCallback = null;
    var acceptedWords = [];
    var trialUsedAuto = false;
    var trialUsedManual = false;
    var lastLatencyMs = null;

    // Experimenter HUD DOM elements
    var hudRoot = null;
    var hudBadge = null;
    var hudLatency = null;
    var hudMicBar = null;
    var hudCategory = null;
    var lastMicUiUpdate = 0;

    // -----------------------------------------------------------------------
    // Experimenter HUD (Compact status indicator — no word-level display)
    // -----------------------------------------------------------------------

    function ensureHUD() {
        if (hudRoot) return;
        if (!document.body) return;

        hudRoot = document.createElement('div');
        hudRoot.id = 'auto-scorer-hud';
        hudRoot.style.cssText = [
            'position: fixed',
            'left: 14px',
            'bottom: 14px',
            'width: 240px',
            'background: rgba(20, 24, 31, 0.86)',
            'color: #f3f4f6',
            'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
            'font-size: 12px',
            'border-radius: 8px',
            'padding: 8px 10px',
            'box-shadow: 0 4px 14px rgba(0,0,0,0.22)',
            'z-index: 9999',
            'display: none',
            'pointer-events: auto',
            'user-select: none',
        ].join(';');

        var header = document.createElement('div');
        header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:6px;';

        hudBadge = document.createElement('span');
        hudBadge.style.cssText = 'font-weight:700;padding:2px 7px;border-radius:4px;font-size:11px;letter-spacing:0.4px;cursor:pointer;';
        hudBadge.title = 'Click or press Ctrl+Shift+M to toggle AUTO / MANUAL';
        hudBadge.addEventListener('click', function () {
            setManualOverride(!manualOverride);
        });

        hudLatency = document.createElement('span');
        hudLatency.style.cssText = 'font-size:11px;color:#9ca3af;';
        hudLatency.textContent = '';

        header.appendChild(hudBadge);
        header.appendChild(hudLatency);

        hudCategory = document.createElement('div');
        hudCategory.style.cssText = 'font-size:11px;color:#d1d5db;margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

        var micWrap = document.createElement('div');
        micWrap.style.cssText = 'height:4px;background:rgba(255,255,255,0.12);border-radius:2px;overflow:hidden;';
        hudMicBar = document.createElement('div');
        hudMicBar.style.cssText = 'height:100%;width:0%;background:#22c55e;transition:width 60ms linear;';
        micWrap.appendChild(hudMicBar);

        hudRoot.appendChild(header);
        hudRoot.appendChild(hudCategory);
        hudRoot.appendChild(micWrap);
        document.body.appendChild(hudRoot);

        updateHUDHeader();
    }

    function isAutoActive() {
        return wsConnected && !manualOverride;
    }

    function updateHUDHeader() {
        if (!hudRoot) return;
        if (isAutoActive()) {
            hudBadge.textContent = 'AUTO';
            hudBadge.style.background = '#15803d';
            hudBadge.style.color = '#ffffff';
            hudLatency.textContent = lastLatencyMs !== null ? (Math.round(lastLatencyMs) + ' ms') : 'ws:5002';
        } else {
            hudBadge.textContent = manualOverride ? 'MANUAL (OVERRIDE)' : 'MANUAL';
            hudBadge.style.background = '#b45309';
            hudBadge.style.color = '#ffffff';
            hudLatency.textContent = wsConnected ? '1-key active' : 'server offline';
        }
        if (currentCategory) {
            hudCategory.textContent = currentCategory + ' (' + acceptedWords.length + ' credited)';
        } else {
            hudCategory.textContent = 'Waiting for category...';
        }
    }

    function showHUD(visible) {
        ensureHUD();
        if (hudRoot) {
            hudRoot.style.display = visible ? 'block' : 'none';
            if (visible) updateHUDHeader();
        }
    }

    function clearWordTicker() {
        acceptedWords = [];
        updateHUDHeader();
    }

    function setManualOverride(enabled) {
        manualOverride = !!enabled;
        if (manualOverride && sessionActive) {
            trialUsedManual = true;
        }
        updateHUDHeader();
        console.log('[auto scorer] manual override:', manualOverride ? 'ON (MANUAL)' : 'OFF (AUTO when connected)');
    }

    // Keyboard shortcut: Ctrl+Shift+M toggles manual override
    document.addEventListener('keydown', function (ev) {
        if (ev.ctrlKey && ev.shiftKey && (ev.key === 'M' || ev.key === 'm')) {
            ev.preventDefault();
            setManualOverride(!manualOverride);
        }
    });

    // -----------------------------------------------------------------------
    // WebSocket Connection Management
    // -----------------------------------------------------------------------

    function scheduleReconnect() {
        if (reconnectTimer) return;
        reconnectTimer = setTimeout(function () {
            reconnectTimer = null;
            connect();
        }, reconnectDelay);
        reconnectDelay = Math.min(RECONNECT_MAX_MS, Math.round(reconnectDelay * 1.5));
    }

    function sendJSON(payload) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(JSON.stringify(payload));
                return true;
            } catch (e) {
                return false;
            }
        }
        return false;
    }

    function connect() {
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            return;
        }
        try {
            ws = new WebSocket(WS_URL);
            ws.binaryType = 'arraybuffer';
        } catch (err) {
            wsConnected = false;
            updateHUDHeader();
            scheduleReconnect();
            return;
        }

        ws.onopen = function () {
            wsConnected = true;
            reconnectDelay = RECONNECT_BASE_MS;
            console.log('[auto scorer] connected to ' + WS_URL);
            updateHUDHeader();

            // If a category is already active when reconnecting, sync it
            if (sessionActive && currentMeta) {
                sendJSON({
                    type: 'start_category',
                    category: currentMeta.category,
                    subject_id: currentMeta.subjectId,
                    block: currentMeta.blockNumber,
                    trial: currentMeta.trialNum,
                    is_practice: !!currentMeta.isPractice,
                });
            }
        };

        ws.onmessage = function (event) {
            if (typeof event.data !== 'string') return;
            var msg;
            try {
                msg = JSON.parse(event.data);
            } catch (e) {
                return;
            }

            if (msg.type === 'score') {
                if (!sessionActive) return;
                if (typeof msg.total_ms === 'number') {
                    lastLatencyMs = msg.total_ms;
                }
                if (msg.score === 1) {
                    if (isAutoActive()) {
                        trialUsedAuto = true;
                        acceptedWords.push(msg.word);
                        updateHUDHeader();
                        if (typeof onScoreCallback === 'function') {
                            try {
                                onScoreCallback(msg);
                            } catch (cbErr) {
                                console.error('[auto scorer] onScoreCallback error:', cbErr);
                            }
                        }
                    } else {
                        updateHUDHeader();
                    }
                } else {
                    updateHUDHeader();
                    if (isAutoActive() && typeof onScoreCallback === 'function') {
                        try {
                            onScoreCallback(msg);
                        } catch (cbErr) {
                            console.error('[auto scorer] onScoreCallback error:', cbErr);
                        }
                    }
                }
            } else if (msg.type === 'error') {
                console.warn('[auto scorer] server error:', msg.message);
            }
        };

        ws.onclose = function () {
            var wasConnected = wsConnected;
            wsConnected = false;
            ws = null;
            if (wasConnected) {
                console.warn('[auto scorer] disconnected — falling back to MANUAL (1 key)');
                if (sessionActive) {
                    trialUsedManual = true;
                }
            }
            updateHUDHeader();
            scheduleReconnect();
        };

        ws.onerror = function () {
            // onclose handles cleanup and reconnect silently
        };
    }

    // -----------------------------------------------------------------------
    // 16 kHz PCM AudioWorklet Streaming (reuses existing MediaStream)
    // -----------------------------------------------------------------------

    function stopAudioPipeline() {
        try { if (workletNode) workletNode.disconnect(); } catch (e) {}
        try { if (fallbackProcessor) fallbackProcessor.disconnect(); } catch (e) {}
        try { if (mediaSource) mediaSource.disconnect(); } catch (e) {}
        try { if (silentGain) silentGain.disconnect(); } catch (e) {}
        workletNode = null;
        fallbackProcessor = null;
        mediaSource = null;
        silentGain = null;
        if (audioContext) {
            var ctx = audioContext;
            audioContext = null;
            ctx.close().catch(function () {});
        }
    }

    function sendPCMBuffer(arrayBuffer) {
        if (!sessionActive || !isAutoActive()) return;
        // Update live mic activity bar in HUD (throttled ~12 Hz)
        var now = Date.now();
        if (hudMicBar && now - lastMicUiUpdate > 80) {
            lastMicUiUpdate = now;
            var samples = new Int16Array(arrayBuffer);
            var sumSq = 0;
            for (var i = 0; i < samples.length; i += 4) {
                var v = samples[i] / 32768.0;
                sumSq += v * v;
            }
            var rms = Math.sqrt(sumSq / Math.max(1, samples.length / 4));
            var pct = Math.min(100, Math.round(rms * 500));
            hudMicBar.style.width = pct + '%';
        }
        if (ws && ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(arrayBuffer);
            } catch (e) {
                // ignore transient send errors; onclose will handle fallback
            }
        }
    }

    function startAudioPipeline(stream) {
        stopAudioPipeline();
        if (!stream) return;

        var AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;

        try {
            audioContext = new AudioCtx();
            if (audioContext.state === 'suspended') {
                audioContext.resume().catch(function () {});
            }
            mediaSource = audioContext.createMediaStreamSource(stream);
            silentGain = audioContext.createGain();
            silentGain.gain.value = 0; // mute local monitor so there's no echo
            silentGain.connect(audioContext.destination);

            if (audioContext.audioWorklet) {
                var workletUrl = new URL('pcm_worklet.js', window.location.href).href;
                audioContext.audioWorklet.addModule(workletUrl)
                    .then(function () {
                        if (!audioContext || !sessionActive) return;
                        if (audioContext.state === 'suspended') {
                            audioContext.resume().catch(function () {});
                        }
                        workletNode = new AudioWorkletNode(audioContext, 'pcm-16k-worklet');
                        workletNode.port.onmessage = function (ev) {
                            if (ev.data) sendPCMBuffer(ev.data);
                        };
                        mediaSource.connect(workletNode);
                        workletNode.connect(silentGain);
                        console.log('[auto scorer] AudioWorklet streaming 16 kHz PCM (ctx state: ' + audioContext.state + ')');
                    })
                    .catch(function (err) {
                        console.warn('[auto scorer] AudioWorklet failed, using ScriptProcessor fallback:', err);
                        attachScriptProcessorFallback();
                    });
            } else {
                attachScriptProcessorFallback();
            }
        } catch (err) {
            console.warn('[auto scorer] audio pipeline setup failed:', err);
        }
    }

    function attachScriptProcessorFallback() {
        if (!audioContext || !mediaSource || !silentGain) return;
        try {
            var inputRate = audioContext.sampleRate;
            var targetRate = 16000;
            var ratio = inputRate / targetRate;
            fallbackProcessor = audioContext.createScriptProcessor(4096, 1, 1);
            fallbackProcessor.onaudioprocess = function (ev) {
                if (!sessionActive || !isAutoActive()) return;
                var input = ev.inputBuffer.getChannelData(0);
                var outLen = Math.floor(input.length / ratio);
                var out = new Int16Array(outLen);
                for (var i = 0; i < outLen; i++) {
                    var s = input[Math.floor(i * ratio)];
                    var c = Math.max(-1, Math.min(1, s));
                    out[i] = c < 0 ? c * 0x8000 : c * 0x7FFF;
                }
                sendPCMBuffer(out.buffer);
            };
            mediaSource.connect(fallbackProcessor);
            fallbackProcessor.connect(silentGain);
        } catch (err) {
            console.warn('[auto scorer] ScriptProcessor fallback failed:', err);
        }
    }

    // -----------------------------------------------------------------------
    // Public API (window.AutoScorer)
    // -----------------------------------------------------------------------

    function startCategory(opts) {
        opts = opts || {};
        currentCategory = String(opts.category || '').trim().toUpperCase();
        currentMeta = {
            category: currentCategory,
            subjectId: opts.subjectId || 'unknown',
            blockNumber: opts.blockNumber || 1,
            trialNum: opts.trialNum || 0,
            isPractice: !!opts.isPractice,
        };
        onScoreCallback = typeof opts.onScore === 'function' ? opts.onScore : null;
        sessionActive = true;
        trialUsedAuto = isAutoActive();
        trialUsedManual = !isAutoActive();

        clearWordTicker();
        showHUD(true);

        if (wsConnected) {
            sendJSON({
                type: 'start_category',
                category: currentMeta.category,
                subject_id: currentMeta.subjectId,
                block: currentMeta.blockNumber,
                trial: currentMeta.trialNum,
                is_practice: currentMeta.isPractice,
            });
        }

        if (opts.stream) {
            startAudioPipeline(opts.stream);
        }
    }

    function stopCategory() {
        if (!sessionActive) return;
        sessionActive = false;
        stopAudioPipeline();
        if (wsConnected) {
            sendJSON({ type: 'stop_category' });
        }
        showHUD(false);
    }

    function recordManualScore() {
        if (!sessionActive) return;
        trialUsedManual = true;
        acceptedWords.push('[manual 1-key]');
        updateHUDHeader();
    }

    function getScoringMode() {
        if (trialUsedAuto && trialUsedManual) return 'mixed';
        if (trialUsedAuto) return 'auto';
        return 'manual';
    }

    // Attempt initial background connection on load (never blocks page load)
    connect();

    window.AutoScorer = {
        startCategory: startCategory,
        stopCategory: stopCategory,
        recordManualScore: recordManualScore,
        isAutoActive: isAutoActive,
        isConnected: function () { return wsConnected; },
        getScoringMode: getScoringMode,
        getAcceptedWords: function () { return acceptedWords.slice(); },
        setManualOverride: setManualOverride,
    };
}());
