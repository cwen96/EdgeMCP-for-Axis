/* Kokoro-82M in the browser tab, served by the camera.
 * ---------------------------------------------------------------------------
 *
 * The system voice was the honest first answer -- local, free, zero payload --
 * and on a Mac with the Enhanced voices installed it is fine. The problem is
 * that it is fine on ONE machine: on stock Windows, on a fresh laptop, on the
 * shared PC in a guard hut, `speechSynthesis` hands back whatever shipped in
 * the box, which is where "it sounds ugly" comes from. This module removes the
 * operator's machine from the equation: the same 82M-parameter model, the same
 * voice, on every browser that opens the console.
 *
 * The bargain: ~111 MB downloaded once (by the CAMERA, then served
 * same-origin), a few seconds to load the model into the tab, and roughly
 * real-time synthesis on a laptop CPU. Speed matters here in a way it does not
 * for the transcriber -- nobody minds waiting for text to appear, everybody
 * minds a sentence that starts a second late -- so the first sentence is
 * synthesised and played while the rest are still being generated.
 *
 * THE AIR GAP IS ENFORCED, NOT ASSUMED.  kokoro-js hard-codes
 * `https://huggingface.co/.../voices/<name>.bin`, and its bundled
 * transformers.js defaults `allowRemoteModels` to true and reaches for
 * jsDelivr when it wants the ONNX Runtime wasm. Neither is configurable
 * through what the bundle exports. So this module installs a fetch shim: any
 * request the library makes to Hugging Face is rewritten to the camera's
 * /speech/kokoro/ path, and any OTHER off-origin request it attempts is
 * REJECTED with a named error rather than quietly succeeding on a site that
 * happens to have internet. A silent CDN fetch is the exact failure the
 * offline mode exists to prevent, and it would only show up at the customer's
 * air-gapped site, months later.
 */
(function (global) {
  'use strict';

  var MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
  var HF_RE = new RegExp('^https?://huggingface\\.co/' + MODEL.replace('/', '\\/') + '/resolve/[^/]+/(.*)$');

  var state = {
    base: null,      // e.g. '/local/needle_mcp/speech/'
    tts: null,       // the loaded KokoroTTS
    loading: null,   // in-flight load promise, so two clicks load once
    ctx: null,       // AudioContext, created on the first user gesture
    stop: null,      // cancels whatever is currently speaking
    onstate: null,   // optional (msg, isError) reporter
  };

  function say(msg, bad) {
    if (state.onstate) { try { state.onstate(msg, bad); } catch (e) { /* reporting must not throw */ } }
  }

  /**
   * Route the library's hard-coded URLs at the camera, and refuse the rest.
   *
   * Installed once, permanently, and deliberately narrow: it only touches
   * huggingface.co and cdn.jsdelivr.net. Every other request on the page --
   * needle_ask.cgi, the overlay, the status polls -- passes through untouched,
   * so this cannot break the console if the voice is never used.
   */
  function installShim() {
    if (global.__needleFetchShim) return;
    global.__needleFetchShim = true;
    var real = global.fetch.bind(global);
    global.fetch = function (input, init) {
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      var m = HF_RE.exec(url);
      if (m) return real(new URL(state.base + 'kokoro/' + m[1], location.href).href, init);
      if (/^https?:\/\/(cdn\.jsdelivr\.net|huggingface\.co|.*\.hf\.co)\//.test(url)) {
        // Loud on purpose. See the header.
        return Promise.reject(new Error(
          'blocked an off-origin request to ' + url +
          ' — the voice model must be served by the camera, not a CDN'));
      }
      return real(input, init);
    };
  }

  /**
   * Load the model. Idempotent, and safe to call from a click handler.
   *
   * `base` is the console's API prefix plus 'speech/', the same path the
   * transcriber's assets come from.
   */
  function load(base, opts) {
    if (state.tts) return Promise.resolve(state.tts);
    if (state.loading) return state.loading;
    state.base = base;
    installShim();
    var voice = (opts && opts.voice) || 'af_heart';
    say('Loading the voice model (~111 MB, once)…');
    // Absolute URL, deliberately. A dynamic import() specifier that does not
    // begin with './', '/' or a scheme is a BARE specifier — a package name —
    // and the browser refuses it outright ("Failed to resolve module specifier").
    // The camera's base happens to start with '/', so this only bites the
    // audition page, which is exactly the place a relative base is natural.
    var mod_url = new URL(base + 'kokoro/kokoro.web.js', location.href).href;
    state.loading = import(mod_url).then(function (mod) {
      // Point ONNX Runtime at the camera's copy. Without this the bundle asks
      // jsDelivr for the wasm and the shim above rejects it -- which is the
      // correct outcome, but a confusing one to debug, so set it properly.
      // Same reasoning: ONNX Runtime joins this against its own worker URL, so
      // hand it something absolute rather than hoping the base resolves.
      try { mod.env.wasmPaths = new URL(base + 'kokoro/', location.href).href; }
      catch (e) { /* older bundle */ }
      return mod.KokoroTTS.from_pretrained(MODEL, {
        // q8 on wasm. webgpu would be faster where it exists, but it is not
        // universal, its wasm fallback path is quietly different, and this runs
        // on whatever laptop the operator has.
        dtype: 'q8',
        device: 'wasm',
      });
    }).then(function (tts) {
      state.tts = tts;
      state.voice = voice;
      say('Voice model ready.');
      return tts;
    }).catch(function (e) {
      state.loading = null;
      say('Voice model failed: ' + (e && e.message ? e.message : e), true);
      throw e;
    });
    return state.loading;
  }

  function ctx() {
    if (!state.ctx) {
      var C = global.AudioContext || global.webkitAudioContext;
      state.ctx = new C();
    }
    if (state.ctx.state === 'suspended') state.ctx.resume();
    return state.ctx;
  }

  /** Cancel anything queued or playing. Mirrors speechSynthesis.cancel(). */
  function cancel() {
    if (state.stop) { try { state.stop(); } catch (e) { /* already gone */ } }
    state.stop = null;
  }

  /**
   * Speak sentences one at a time, playing each as the next is generated.
   *
   * Generating the whole answer before playing any of it would add the sum of
   * every sentence to the delay before the first word. The queue below plays
   * sentence N while sentence N+1 is still in the model, so the wait is only
   * ever for the first one.
   */
  function speak(chunks, opts) {
    cancel();
    var cancelled = false;
    var current = null;
    state.stop = function () {
      cancelled = true;
      if (current) { try { current.stop(); } catch (e) { /* not started */ } }
    };
    var voice = (opts && opts.voice) || state.voice || 'af_heart';
    var speed = (opts && opts.speed) || 1.0;

    var play = function (audio) {
      return new Promise(function (done) {
        if (cancelled) return done();
        var ac = ctx();
        var buf = ac.createBuffer(1, audio.audio.length, audio.sampling_rate);
        buf.getChannelData(0).set(audio.audio);
        var src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(ac.destination);
        src.onended = function () { done(); };
        current = src;
        src.start();
      });
    };

    // One generation in flight ahead of playback: enough to hide the gap
    // between sentences, not so much that cancelling wastes a lot of work.
    var next = state.tts.generate(chunks[0], { voice: voice, speed: speed });
    var chain = Promise.resolve();
    chunks.forEach(function (_, i) {
      chain = chain.then(function () {
        if (cancelled) return;
        var pending = next;
        if (i + 1 < chunks.length) {
          next = state.tts.generate(chunks[i + 1], { voice: voice, speed: speed });
        }
        return pending.then(play);
      });
    });
    return chain.catch(function (e) {
      if (!cancelled) say('Voice failed: ' + (e && e.message ? e.message : e), true);
      throw e;
    });
  }

  global.NeuralVoice = {
    load: load,
    speak: speak,
    cancel: cancel,
    ready: function () { return !!state.tts; },
    onstate: function (fn) { state.onstate = fn; },
  };
})(window);
