/**
 * VideoEdit — mini video editor for Marketing posts (v1287)
 * Drag the ends of a clip to change its length, drag a clip to move it, split, mute, remove, add.
 * Everything runs in the browser: frames are drawn to a canvas, encoded with WebCodecs (H.264 + AAC)
 * and written to a plain (non-fragmented, index-first) MP4, which is what Instagram and Facebook want.
 *
 * VideoEdit.open({ clips: [{src,in,out,mute}], onSave: function(blob, clips) -> Promise })
 */
var VideoEdit = {
  MIN: 0.4,          // shortest clip, seconds
  FPS: 30,
  MAX_BYTES: 9.4e6,  // the post storage refuses files over about 10 MB
  MIN_SECONDS: 3,    // Instagram and Facebook refuse anything shorter
  MAX_SECONDS: 90,
  _s: null,

  supported: function() {
    return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
  },

  // ── pure timeline helpers ──
  total: function(clips) { return clips.reduce(function(a, c) { return a + (c.out - c.in); }, 0); },
  locate: function(clips, t) {
    var at = 0;
    for (var i = 0; i < clips.length; i++) {
      var d = clips[i].out - clips[i].in;
      if (t < at + d || i === clips.length - 1) return { i: i, start: at, t: Math.min(clips[i].out, Math.max(clips[i].in, clips[i].in + t - at)) };
      at += d;
    }
    return null;
  },
  trim: function(clip, side, delta, dur) {
    var c = Object.assign({}, clip), M = VideoEdit.MIN;
    if (side === 'in') c.in = Math.min(c.out - M, Math.max(0, clip.in + delta));
    else c.out = Math.max(c.in + M, Math.min(dur, clip.out + delta));
    return c;
  },
  split: function(clips, t) {
    var p = VideoEdit.locate(clips, t); if (!p) return null;
    var c = clips[p.i];
    if (p.t - c.in < VideoEdit.MIN || c.out - p.t < VideoEdit.MIN) return null;
    var out = clips.slice();
    out.splice(p.i, 1, Object.assign({}, c, { out: p.t }), Object.assign({}, c, { in: p.t }));
    return out;
  },
  move: function(clips, from, to) {
    var out = clips.slice(), c = out.splice(from, 1)[0];
    out.splice(Math.max(0, Math.min(out.length, to)), 0, c);
    return out;
  },

  _CSS: '#ve{position:fixed;inset:0;z-index:10001;background:#14181a;color:#fff;display:flex;flex-direction:column;font-family:inherit;-webkit-user-select:none;user-select:none;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}'
    + '#ve button{font:inherit;font-size:14px;font-weight:600;color:#fff;background:#2b3236;border:1px solid #414b50;border-radius:8px;padding:10px 13px;min-height:44px;cursor:pointer}#ve button:disabled{opacity:.4;cursor:default}#ve button:focus-visible,#ve .h:focus-visible,#ve .c:focus-visible{outline:3px solid #8fd3ff;outline-offset:1px}'
    + '#ve .go{background:#2f8a1f;border-color:#2f8a1f}#ve .bar{display:flex;align-items:center;gap:8px;padding:10px 14px;flex:none}#ve .bar b{flex:1;font-size:16px}'
    + '#ve .stage{flex:1;min-height:120px;position:relative;overflow:hidden;background:#000}#ve .stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;visibility:hidden}#ve .stage video.on{visibility:visible}'
    + '#ve .tools{display:flex;gap:8px;padding:10px 14px;flex-wrap:wrap;justify-content:center;flex:none}#ve .time{min-width:104px;text-align:center;font-variant-numeric:tabular-nums;align-self:center;font-size:14px}'
    + '#ve .tl{flex:none;overflow-x:auto;overflow-y:hidden;padding:26px 40px 14px;background:#1d2326;-webkit-overflow-scrolling:touch}#ve .row{position:relative;display:flex;height:76px;width:max-content}'
    + '#ve .c{position:relative;flex:none;height:76px;box-sizing:border-box;border-radius:8px;background:#3a4449 repeat-x;background-size:auto 76px;border:2px solid #14181a;cursor:grab;touch-action:pan-x}#ve .c.sel{border-color:#ffc93c;z-index:2}#ve .c.drag{opacity:.75;z-index:5;cursor:grabbing}'
    + '#ve .c span{position:absolute;left:50%;bottom:4px;transform:translateX(-50%);background:rgba(0,0,0,.72);border-radius:5px;padding:2px 6px;font-size:12px;white-space:nowrap;pointer-events:none}'
    + '#ve .h{position:absolute;top:-2px;bottom:-2px;width:22px;background:#ffc93c;display:none;align-items:center;justify-content:center;cursor:ew-resize;touch-action:none;color:#14181a;font-weight:800}#ve .h.l{left:-2px;border-radius:8px 0 0 8px}#ve .h.r{right:-2px;border-radius:0 8px 8px 0}#ve .c.sel .h{display:flex}#ve .h:after{content:"";width:3px;height:26px;border-radius:2px;background:#14181a}'
    + '#ve .ph{position:absolute;top:-16px;bottom:-8px;width:2px;background:#fff;z-index:6;pointer-events:none}#ve .ph:before{content:"";position:absolute;top:-4px;left:-6px;width:14px;height:14px;border-radius:50%;background:#fff}'
    + '#ve .tip{text-align:center;font-size:13px;color:#c3ccd0;padding:0 14px 12px;flex:none}#ve .busy{position:absolute;inset:0;background:rgba(10,13,14,.92);z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font-size:16px;text-align:center;padding:20px}#ve .busy progress{width:min(320px,80vw);height:12px}'
    + '@media(hover:none){#ve .kb{display:none}}'
    + '@media(max-width:600px){#ve button{padding:9px 10px;font-size:13px}#ve .tl{padding-left:20px;padding-right:20px}}',

  open: function(opts) {
    if (VideoEdit._s) return;
    if (!VideoEdit.supported()) { UI.toast('This browser can\u2019t edit video. Use Chrome on your computer.', 'error'); return; }
    if (!document.getElementById('ve-css')) { var st = document.createElement('style'); st.id = 've-css'; st.textContent = VideoEdit._CSS; document.head.appendChild(st); }
    var el = document.createElement('div');
    el.id = 've'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Edit video');
    el.innerHTML = '<div class="bar"><b>Edit video</b><button data-a="close">Cancel</button><button class="go" data-a="save">Save video</button></div>'
      + '<div class="stage"></div>'
      + '<div class="tools"><button data-a="play">Play</button><span class="time" aria-live="off"></span><button data-a="split">Split here</button><button data-a="left" aria-label="Move clip earlier">\u2190 Move</button><button data-a="right" aria-label="Move clip later">Move \u2192</button><button data-a="mute">Mute clip</button><button data-a="del">Delete clip</button><button data-a="add">+ Add clip</button><button data-a="undo">Undo</button><button data-a="out" aria-label="Zoom out">\u2212</button><button data-a="zin" aria-label="Zoom in">+</button></div>'
      + '<div class="tl"><div class="row"></div></div>'
      + '<div class="tip">Tap a clip, then drag its yellow ends to make it longer or shorter.<span class="kb"><br><b>Space</b> plays and stops. <b>\u2191 \u2193</b> move between clips. <b>\u2190 \u2192</b> nudge. <b>Delete</b> removes a clip.</span></div>'
      + '<input type="file" accept="video/*" multiple hidden>';
    document.body.appendChild(el);
    var s = VideoEdit._s = { el: el, clips: [], media: {}, sel: 0, t: 0, pps: 40, undo: [], playing: false, onSave: opts.onSave, dirty: false, prevFocus: document.activeElement };
    el.addEventListener('click', VideoEdit._click);
    el.addEventListener('pointerdown', VideoEdit._down);
    document.addEventListener('keydown', VideoEdit._key, true);   // on the page, not the editor: redrawing a clip drops focus
    document.addEventListener('keyup', VideoEdit._keyUp, true);
    el.querySelector('input').onchange = function(e) { VideoEdit._addFiles(e.target.files); e.target.value = ''; };
    VideoEdit._busy('Loading clips\u2026');
    var loads = opts.clips.map(function(c) { return VideoEdit._load(c.src, c.file).then(function(m) { return { src: c.src, in: Math.min(c.in || 0, Math.max(0, m.dur - VideoEdit.MIN)), out: Math.min(c.out || m.dur, m.dur), mute: !!c.mute }; }, function() { return null; }); });
    return Promise.all(loads).then(function(list) {
      if (VideoEdit._s !== s) return;
      s.clips = list.filter(Boolean);
      if (!s.clips.length) { UI.toast('That video couldn\u2019t be opened.', 'error'); VideoEdit._destroy(); return; }
      if (s.clips.length < list.length) UI.toast((list.length - s.clips.length) + ' clip couldn\u2019t be opened and was left out.', 'warn');
      VideoEdit._busy(null);
      s.pps = Math.max(14, Math.min(70, (el.clientWidth - 90) / VideoEdit.total(s.clips)));
      VideoEdit._draw(); VideoEdit._seek(0);
      el.querySelector('[data-a=play]').focus();
    });
  },

  _busy: function(text, frac) {
    var s = VideoEdit._s, b = s.el.querySelector('.busy');
    if (!text) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement('div'); b.className = 'busy'; b.setAttribute('role', 'status'); b.innerHTML = '<div></div><progress max="1"></progress>'; s.el.appendChild(b); }
    b.firstChild.textContent = text;
    var p = b.querySelector('progress'); if (frac == null) p.removeAttribute('value'); else p.value = frac;
  },

  _load: function(src, file) {
    var s = VideoEdit._s;
    if (s.media[src]) return s.media[src].ready;
    var v = document.createElement('video'), m = s.media[src] = { v: v, file: file || null, dur: 0, strip: '' };
    v.crossOrigin = 'anonymous'; v.playsInline = true; v.preload = 'auto'; v.src = src;
    s.el.querySelector('.stage').appendChild(v);
    m.ready = new Promise(function(ok, no) {
      var to = setTimeout(function() { no(new Error('timeout')); }, 30000);
      v.onloadeddata = function() { clearTimeout(to); m.dur = v.duration; if (!isFinite(m.dur) || m.dur < VideoEdit.MIN) no(new Error('bad length')); else { ok(m); VideoEdit._strip(src); } };
      v.onerror = function() { clearTimeout(to); no(new Error('load')); };
    });
    m.ready.catch(function() { delete s.media[src]; v.remove(); });
    return m.ready;
  },

  // One picture strip per source: a frame every STEP seconds, shared by every clip cut from it.
  _strip: function(src) {
    var s = VideoEdit._s, m = s.media[src], step = Math.max(1, m.dur / 40), n = Math.ceil(m.dur / step);
    var v = document.createElement('video'); v.crossOrigin = 'anonymous'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src;
    var cv = document.createElement('canvas'), W = 60, H = 76; cv.width = n * W; cv.height = H; var g = cv.getContext('2d');
    m.step = step; m.n = n;
    v.onloadeddata = function() {
      var i = 0;
      var next = function() {
        if (VideoEdit._s !== s || i >= n) { m.strip = cv.toDataURL('image/jpeg', .6); v.removeAttribute('src'); v.load(); if (VideoEdit._s === s) VideoEdit._paintStrips(); return; }
        VideoEdit._seekTo(v, Math.min(m.dur - .05, i * step + .05)).then(function() {
          var k = Math.max(W / v.videoWidth, H / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
          g.save(); g.beginPath(); g.rect(i * W, 0, W, H); g.clip(); g.drawImage(v, i * W + (W - w) / 2, (H - h) / 2, w, h); g.restore();
          i++; next();
        });
      };
      next();
    };
  },
  _seekTo: function(v, t) {
    return new Promise(function(ok) {
      if (Math.abs(v.currentTime - t) < 0.001 && v.readyState >= 2 && !v.seeking) return ok();
      var to, done = function() { clearTimeout(to); v.removeEventListener('seeked', done); ok(); };
      v.addEventListener('seeked', done); to = setTimeout(done, 4000); v.currentTime = t;
    });
  },
  _paintStrips: function() {
    var s = VideoEdit._s;
    s.el.querySelectorAll('.c').forEach(function(d) {
      var c = s.clips[+d.dataset.i], m = c && s.media[c.src]; if (!m || !m.strip) return;
      d.style.backgroundImage = 'url(' + m.strip + ')'; d.style.backgroundRepeat = 'no-repeat';
      d.style.backgroundSize = (m.n * m.step * s.pps) + 'px 76px'; d.style.backgroundPosition = (-c.in * s.pps - 2) + 'px 0';
    });
  },

  _draw: function() {
    var s = VideoEdit._s, row = s.el.querySelector('.row');
    s.sel = Math.max(0, Math.min(s.sel, s.clips.length - 1));
    row.innerHTML = s.clips.map(function(c, i) {
      var len = (c.out - c.in).toFixed(1);
      return '<div class="c' + (i === s.sel ? ' sel' : '') + '" tabindex="0" role="group" aria-label="Clip ' + (i + 1) + ', ' + len + ' seconds" data-i="' + i + '" style="width:' + ((c.out - c.in) * s.pps) + 'px"><span>' + (c.mute ? '\ud83d\udd07 ' : '') + len + 's</span>'
        + '<div class="h l" data-h="in" role="slider" tabindex="0" aria-label="Clip start" aria-valuemin="0" aria-valuemax="' + c.out.toFixed(1) + '" aria-valuenow="' + c.in.toFixed(1) + '"></div><div class="h r" data-h="out" role="slider" tabindex="0" aria-label="Clip end" aria-valuemin="' + c.in.toFixed(1) + '" aria-valuemax="' + s.media[c.src].dur.toFixed(1) + '" aria-valuenow="' + c.out.toFixed(1) + '"></div></div>';
    }).join('') + '<div class="ph"></div>';
    VideoEdit._paintStrips(); VideoEdit._ui();
  },
  _ui: function() {
    var s = VideoEdit._s, q = function(a) { return s.el.querySelector('[data-a=' + a + ']'); }, f = function(t) { return Math.floor(t / 60) + ':' + ('0' + (t % 60).toFixed(1)).slice(-4); };
    s.t = Math.max(0, Math.min(s.t, VideoEdit.total(s.clips)));
    s.el.querySelector('.ph').style.left = (s.t * s.pps) + 'px';
    s.el.querySelector('.time').textContent = f(s.t) + ' / ' + f(VideoEdit.total(s.clips));
    q('play').textContent = s.playing ? 'Pause' : 'Play';
    q('undo').disabled = !s.undo.length; q('del').disabled = s.clips.length < 2; q('left').disabled = s.sel === 0; q('right').disabled = s.sel >= s.clips.length - 1;
    q('mute').textContent = s.clips[s.sel] && s.clips[s.sel].mute ? 'Unmute clip' : 'Mute clip';
    q('split').disabled = !VideoEdit.split(s.clips, s.t);
  },
  _change: function(clips) { var s = VideoEdit._s; s.undo.push(s.clips); if (s.undo.length > 50) s.undo.shift(); s.clips = clips; s.dirty = true; },
  _show: function(src, t) {
    var s = VideoEdit._s;
    Object.keys(s.media).forEach(function(k) { s.media[k].v.classList.toggle('on', k === src); if (k !== src) s.media[k].v.pause(); });
    if (t != null && Math.abs(s.media[src].v.currentTime - t) > .02) s.media[src].v.currentTime = t;
  },
  _seek: function(t) {
    var s = VideoEdit._s; s.t = Math.max(0, Math.min(t, VideoEdit.total(s.clips)));
    var p = VideoEdit.locate(s.clips, s.t); VideoEdit._show(s.clips[p.i].src, Math.min(p.t, s.media[s.clips[p.i].src].dur - .03)); VideoEdit._ui();
  },

  _play: function() {
    var s = VideoEdit._s; if (s.playing) return VideoEdit._pause();
    if (s.t >= VideoEdit.total(s.clips) - .05) s.t = 0;
    s.playing = true;
    var p = VideoEdit.locate(s.clips, s.t), i = p.i;
    var start = function(t) { var c = s.clips[i], v = s.media[c.src].v; VideoEdit._show(c.src, t); v.muted = c.mute; var r = v.play(); if (r) r.catch(function() {}); };
    start(p.t);
    var tick = function() {
      if (VideoEdit._s !== s || !s.playing) return;
      var c = s.clips[i], v = s.media[c.src].v;
      if (!v.seeking) {
        if (v.currentTime >= c.out - .01 || v.ended) {
          i++; if (i >= s.clips.length) { s.t = VideoEdit.total(s.clips); VideoEdit._pause(); return; }
          start(s.clips[i].in);
        } else {
          s.t = VideoEdit.total(s.clips.slice(0, i)) + Math.max(0, v.currentTime - c.in);
          s.el.querySelector('.ph').style.left = (s.t * s.pps) + 'px'; VideoEdit._ui(); VideoEdit._follow(); VideoEdit._reveal();
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick); VideoEdit._ui();
  },
  _follow: function() {
    var s = VideoEdit._s, i = VideoEdit.locate(s.clips, s.t).i; if (i === s.sel) return;
    s.sel = i; s.el.querySelectorAll('.c').forEach(function(d, n) { d.classList.toggle('sel', n === i); }); VideoEdit._ui();
  },
  _pause: function() { var s = VideoEdit._s; s.playing = false; Object.keys(s.media).forEach(function(k) { s.media[k].v.pause(); }); VideoEdit._ui(); },

  _click: function(e) {
    var b = e.target.closest('[data-a]'); if (!b || b.disabled) return;
    var s = VideoEdit._s, a = b.dataset.a, r;
    if (a === 'play') return VideoEdit._play();
    if (a === 'close') return VideoEdit.close();
    VideoEdit._pause();
    if (a === 'save') return VideoEdit._save();
    if (a === 'add') return s.el.querySelector('input').click();
    if (a === 'zin' || a === 'out') s.pps = Math.max(8, Math.min(200, s.pps * (a === 'zin' ? 1.5 : 1 / 1.5)));
    if (a === 'undo') { s.clips = s.undo.pop(); s.dirty = true; }
    if (a === 'split') { r = VideoEdit.locate(s.clips, s.t).i; VideoEdit._change(VideoEdit.split(s.clips, s.t)); s.sel = r + 1; }
    if (a === 'del') { VideoEdit._change(s.clips.filter(function(c, i) { return i !== s.sel; })); }
    if (a === 'mute') { VideoEdit._change(s.clips.map(function(c, i) { return i === s.sel ? Object.assign({}, c, { mute: !c.mute }) : c; })); }
    if (a === 'left' || a === 'right') { r = s.sel + (a === 'left' ? -1 : 1); VideoEdit._change(VideoEdit.move(s.clips, s.sel, r)); s.sel = r; }
    VideoEdit._draw(); VideoEdit._seek(s.t);
  },

  _down: function(e) {
    var s = VideoEdit._s, d = e.target.closest('.c'), tl = e.target.closest('.tl');
    if (!tl || e.button) return;
    VideoEdit._pause();
    var row = s.el.querySelector('.row');
    var timeAt = function(x) { return (x - row.getBoundingClientRect().left) / s.pps; };
    if (!d) { VideoEdit._seek(timeAt(e.clientX)); return; }
    var i = +d.dataset.i, side = e.target.dataset.h, x0 = e.clientX, sc0 = tl.scrollLeft, orig = s.clips[i], moved = false;
    if (side) {
      e.preventDefault();
      var h = e.target; h.setPointerCapture(e.pointerId);
      var cur = orig;
      var mv = function(ev) {
        moved = true; cur = VideoEdit.trim(orig, side, (ev.clientX - x0) / s.pps, s.media[orig.src].dur);
        d.style.width = ((cur.out - cur.in) * s.pps) + 'px';
        if (side === 'in') d.style.marginLeft = ((cur.in - orig.in) * s.pps) + 'px';
        d.style.backgroundPosition = (-cur.in * s.pps - 2) + 'px 0';
        d.querySelector('span').textContent = (cur.mute ? '\ud83d\udd07 ' : '') + (cur.out - cur.in).toFixed(1) + 's';
        VideoEdit._show(cur.src, side === 'in' ? cur.in : Math.min(cur.out, s.media[cur.src].dur) - .04);
      };
      var up = function() {
        h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
        if (moved) { VideoEdit._change(s.clips.map(function(c, k) { return k === i ? cur : c; })); var at = VideoEdit.total(s.clips.slice(0, i)); VideoEdit._draw(); VideoEdit._seek(side === 'in' ? at : at + cur.out - cur.in - .05); }
      };
      h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      return;
    }
    var finish = function() { document.removeEventListener('pointermove', drag); document.removeEventListener('pointerup', drop); document.removeEventListener('pointercancel', cancel); };
    var drag = function(ev) {
      if (ev.pointerType === 'touch') return;        // fingers scroll the strip; use the Move buttons
      var dx = ev.clientX - x0 + tl.scrollLeft - sc0; if (!moved && Math.abs(dx) < 6) return;
      moved = true; d.classList.add('drag'); d.style.transform = 'translateX(' + dx + 'px)';
    };
    var cancel = function() { finish(); if (VideoEdit._s === s) VideoEdit._draw(); };
    var drop = function(ev) {
      finish(); if (VideoEdit._s !== s) return;
      if (!moved) { if (ev.pointerType === 'touch' && Math.abs(tl.scrollLeft - sc0) > 4) return; s.sel = i; VideoEdit._draw(); VideoEdit._seek(timeAt(ev.clientX)); return; }
      var mid = timeAt(ev.clientX), to = 0, at = 0;
      s.clips.forEach(function(c, k) { if (k !== i && mid > at + (c.out - c.in) / 2) to++; at += c.out - c.in; });
      if (to !== i) VideoEdit._change(VideoEdit.move(s.clips, i, to));
      s.sel = to; VideoEdit._draw(); VideoEdit._seek(VideoEdit.total(s.clips.slice(0, to)));
    };
    document.addEventListener('pointermove', drag); document.addEventListener('pointerup', drop); document.addEventListener('pointercancel', cancel);
  },

  // Space buttons are pressed on key-up, so that has to be stopped too.
  _keyUp: function(e) { if (VideoEdit._s && e.key === ' ') { e.preventDefault(); e.stopPropagation(); } },

  // Up / Down: jump to the start of the clip before / after. Keeps playing if it was playing.
  _jump: function(by) {
    var s = VideoEdit._s, was = s.playing, here = VideoEdit.locate(s.clips, s.t).i, to = Math.max(0, Math.min(s.clips.length - 1, here + by));
    if (was) VideoEdit._pause();
    s.sel = to; VideoEdit._draw(); VideoEdit._seek(VideoEdit.total(s.clips.slice(0, to)) + .001); VideoEdit._reveal();
    if (was) VideoEdit._play();
  },
  _reveal: function() {
    var s = VideoEdit._s, tl = s.el.querySelector('.tl'), x = s.el.querySelector('.row').offsetLeft + s.t * s.pps;
    if (x < tl.scrollLeft + 30 || x > tl.scrollLeft + tl.clientWidth - 60) tl.scrollLeft = x - 80;
  },

  _key: function(e) {
    var s = VideoEdit._s; if (!s) return;
    var t = e.target, inside = t && t.closest && s.el.contains(t), h = inside && t.dataset.h, c = inside && t.closest('.c'), k = e.key, cmd = e.metaKey || e.ctrlKey;
    e.stopPropagation();                                   // the app's own shortcuts stay off while editing
    if (s.el.querySelector('.busy')) { if (k === 'Tab' || k === ' ') e.preventDefault(); return; }
    var press = function(a) { var b = s.el.querySelector('[data-a=' + a + ']'); if (!b.disabled) b.click(); };
    if (cmd && !e.shiftKey && k.toLowerCase() === 'z') { e.preventDefault(); return press('undo'); }
    if (cmd || e.altKey) return;
    if (k === 'Escape') { e.preventDefault(); return VideoEdit.close(); }
    if (k === ' ') { e.preventDefault(); if (!e.repeat) VideoEdit._play(); return; }
    if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); return VideoEdit._jump(k === 'ArrowUp' ? -1 : 1); }
    if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); if (!e.repeat) press('del'); return; }
    if (h && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      e.preventDefault(); VideoEdit._pause(); var i = +c.dataset.i;
      VideoEdit._change(s.clips.map(function(x, n) { return n === i ? VideoEdit.trim(x, h, k === 'ArrowLeft' ? -.1 : .1, s.media[x.src].dur) : x; }));
      VideoEdit._draw(); s.el.querySelectorAll('.c')[i].querySelector('[data-h=' + h + ']').focus(); return;
    }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      e.preventDefault(); VideoEdit._pause(); VideoEdit._seek(s.t + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : .1)); VideoEdit._follow(); VideoEdit._reveal(); return;
    }
    if (c && !h && k === 'Enter') { e.preventDefault(); s.sel = +c.dataset.i; VideoEdit._draw(); VideoEdit._seek(VideoEdit.total(s.clips.slice(0, s.sel))); s.el.querySelectorAll('.c')[s.sel].focus(); return; }
    if (k === 'Tab') {
      var f = Array.prototype.filter.call(s.el.querySelectorAll('button:not(:disabled),.c,.c.sel .h'), function(x) { return x.offsetParent; }), a = document.activeElement;
      if (e.shiftKey && a === f[0]) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  },

  _addFiles: function(files) {
    var s = VideoEdit._s, list = Array.prototype.slice.call(files || []); if (!list.length) return;
    VideoEdit._busy('Adding clip\u2026');
    Promise.all(list.map(function(f) { var u = URL.createObjectURL(f); return VideoEdit._load(u, f).then(function(m) { return { src: u, in: 0, out: m.dur, mute: false }; }, function() { UI.toast(f.name + ' couldn\u2019t be opened.', 'error'); return null; }); })).then(function(add) {
      if (VideoEdit._s !== s) return;
      VideoEdit._busy(null); add = add.filter(Boolean); if (!add.length) return;
      VideoEdit._change(s.clips.concat(add)); s.sel = s.clips.length - add.length; VideoEdit._draw(); VideoEdit._seek(VideoEdit.total(s.clips.slice(0, s.sel)));
    });
  },

  close: function() {
    var s = VideoEdit._s; if (!s) return;
    if (s.saving) return;
    if (s.dirty && !confirm('Leave without saving your changes?')) return;
    VideoEdit._destroy();
  },
  _destroy: function() {
    var s = VideoEdit._s; if (!s) return; VideoEdit._s = null; s.playing = false;
    document.removeEventListener('keydown', VideoEdit._key, true); document.removeEventListener('keyup', VideoEdit._keyUp, true);
    Object.keys(s.media).forEach(function(k) { var v = s.media[k].v; v.pause(); v.removeAttribute('src'); v.load(); if (/^blob:/.test(k)) URL.revokeObjectURL(k); });
    s.el.remove(); if (s.prevFocus && s.prevFocus.focus) s.prevFocus.focus();
  },

  _save: function() {
    var s = VideoEdit._s, tot = VideoEdit.total(s.clips);
    if (tot > VideoEdit.MAX_SECONDS) { UI.toast('Keep it under ' + VideoEdit.MAX_SECONDS + ' seconds. It is ' + Math.round(tot) + ' now.', 'error'); return; }
    if (tot < VideoEdit.MIN_SECONDS) { UI.toast('Make it at least 3 seconds. It is ' + tot.toFixed(1) + ' now.', 'error'); return; }
    s.saving = true; VideoEdit._busy('Making your video\u2026 keep this page open', 0);
    var prog = function(f) { if (VideoEdit._s === s) VideoEdit._busy('Making your video\u2026 keep this page open', f); };
    return VideoEdit.render(s.clips, s.media, prog).then(function(blob) {
      VideoEdit._busy('Saving\u2026');
      return s.onSave(blob, s.clips.map(function(c) { return { src: c.src, in: c.in, out: c.out, mute: c.mute, file: s.media[c.src].file }; }));
    }).then(function() { VideoEdit._destroy(); }).catch(function(err) {
      console.warn('[VideoEdit]', err); s.saving = false;
      if (VideoEdit._s === s) { VideoEdit._busy(null); VideoEdit._seek(0); }
      UI.toast('Couldn\u2019t save the video: ' + (err.message || err), 'error');
    });
  },

  // ── render: clips -> MP4 Blob ──
  render: async function(clips, media, prog, rate) {
    var FPS = VideoEdit.FPS, tot = VideoEdit.total(clips), first = media[clips[0].src].v;
    var land = first.videoWidth > first.videoHeight, W = land ? 1920 : 1080, H = land ? 1080 : 1920;
    var audio = await VideoEdit._mixAudio(clips, media);
    var budget = (VideoEdit.MAX_BYTES * 8 - (audio ? 128000 * tot : 0)) / tot;
    var bitrate = Math.round(Math.min(8e6, budget * .92) * (rate || 1));
    var vs = [], vcfg = null, fail = null;
    var enc = new VideoEncoder({ output: function(ch, md) { if (md && md.decoderConfig && md.decoderConfig.description) vcfg = VideoEdit._bytes(md.decoderConfig.description); var b = new Uint8Array(ch.byteLength); ch.copyTo(b); vs.push({ d: b, key: ch.type === 'key', ts: ch.timestamp }); }, error: function(e) { fail = e; } });
    var conf = { codec: 'avc1.640028', width: W, height: H, bitrate: bitrate, framerate: FPS, avc: { format: 'avc' } };
    if (!(await VideoEncoder.isConfigSupported(conf)).supported) { conf.codec = 'avc1.4d0028'; if (!(await VideoEncoder.isConfigSupported(conf)).supported) throw new Error('this browser can\u2019t make the video. Use Chrome on your computer.'); }
    enc.configure(conf);
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H; var g = cv.getContext('2d', { alpha: false });
    var n = 0, N = Math.max(1, Math.round(tot * FPS)), at = 0;
    for (var i = 0; i < clips.length; i++) {
      var c = clips[i], m = media[c.src], v = m.v, end = i === clips.length - 1 ? N : Math.round((at + c.out - c.in) * FPS);
      var k = Math.min(W / v.videoWidth, H / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
      for (; n < end; n++) {
        if (fail) throw fail;
        await VideoEdit._seekTo(v, Math.max(0, Math.min(m.dur - .04, c.in + n / FPS - at + .002)));
        g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.drawImage(v, (W - w) / 2, (H - h) / 2, w, h);
        var fr = new VideoFrame(cv, { timestamp: Math.round(n * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
        enc.encode(fr, { keyFrame: n % (FPS * 2) === 0 }); fr.close();
        while (enc.encodeQueueSize > 8) await new Promise(function(r) { setTimeout(r, 4); });
        if (n % 5 === 0 && prog) prog(n / N);
      }
      at += c.out - c.in;
    }
    await enc.flush(); enc.close(); if (fail) throw fail;
    if (!vs.length || !vcfg) throw new Error('no video came out');
    for (var q = 1; q < vs.length; q++) if (vs[q].ts <= vs[q - 1].ts) throw new Error('this browser wrote frames out of order. Use Chrome on your computer.');
    var blob = VideoEdit.mux({ w: W, h: H, fps: FPS, avcC: vcfg, samples: vs }, audio);
    if (blob.size > 9.8e6 && !(rate < .6)) return VideoEdit.render(clips, media, prog, (rate || 1) * VideoEdit.MAX_BYTES / blob.size * .93);
    return blob;
  },

  _bytes: function(x) { return x instanceof ArrayBuffer ? new Uint8Array(x.slice(0)) : new Uint8Array(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength)); },

  // iPhones can record 4 or 5 sound channels; Instagram only takes 1 or 2. Fold the extras in.
  _stereo: function(b) {
    var n = b.numberOfChannels, ch = function(i) { return b.getChannelData(i); };
    if (n === 1) return [ch(0), ch(0)];
    if (n === 2) return [ch(0), ch(1)];
    var L = new Float32Array(b.length), R = new Float32Array(b.length), l = ch(0), r = ch(1), c = n === 4 ? null : ch(2), sl = ch(n === 3 ? 0 : n - 2), sr = ch(n === 3 ? 1 : n - 1), k = n === 3 ? 0 : .7;
    for (var i = 0; i < b.length; i++) { var m = c ? c[i] * .7 : 0; L[i] = Math.max(-1, Math.min(1, l[i] + m + sl[i] * k)); R[i] = Math.max(-1, Math.min(1, r[i] + m + sr[i] * k)); }
    return [L, R];
  },

  _mixAudio: async function(clips, media) {
    if (typeof AudioEncoder === 'undefined') throw new Error('this browser can\u2019t save sound. Use Chrome on your computer.');
    var SR = 48000, len = Math.round(VideoEdit.total(clips) * SR), L = new Float32Array(len), R = new Float32Array(len), any = false, ac = new OfflineAudioContext(2, 1, SR), bufs = {}, at = 0;
    for (var i = 0; i < clips.length; i++) {
      var c = clips[i], dur = c.out - c.in;
      if (!c.mute) {
        if (!(c.src in bufs)) {
          var raw = media[c.src].file ? await media[c.src].file.arrayBuffer() : await (await fetch(c.src)).arrayBuffer();
          try { bufs[c.src] = await ac.decodeAudioData(raw); } catch (e) { bufs[c.src] = null; }   // a clip with no sound track
        }
        var b = bufs[c.src];
        if (b) {
          any = true;
          var lr = VideoEdit._stereo(b), l = lr[0], r = lr[1], s0 = Math.round(c.in * SR), d0 = Math.round(at * SR), cnt = Math.min(Math.round(dur * SR), len - d0, l.length - s0), F = 480;
          for (var j = 0; j < cnt; j++) { var f = Math.min(1, j / F, (cnt - 1 - j) / F); L[d0 + j] = l[s0 + j] * f; R[d0 + j] = r[s0 + j] * f; }   // 10 ms fades: no clicks at the cuts
        }
      }
      at += dur;
    }
    if (!any) return null;
    var out = [], asc = null, fail = null;
    var enc = new AudioEncoder({ output: function(ch, md) { if (md && md.decoderConfig && md.decoderConfig.description) asc = VideoEdit._bytes(md.decoderConfig.description); var d = new Uint8Array(ch.byteLength); ch.copyTo(d); out.push({ d: d, key: true }); }, error: function(e) { fail = e; } });
    enc.configure({ codec: 'mp4a.40.2', sampleRate: SR, numberOfChannels: 2, bitrate: 128000 });
    for (var p = 0; p < len; p += 4800) {
      var z = Math.min(4800, len - p), data = new Float32Array(z * 2); data.set(L.subarray(p, p + z), 0); data.set(R.subarray(p, p + z), z);
      var ad = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: z, numberOfChannels: 2, timestamp: Math.round(p * 1e6 / SR), data: data });
      enc.encode(ad); ad.close();
    }
    await enc.flush(); enc.close(); if (fail) throw fail;
    return { sr: SR, asc: asc || new Uint8Array([0x11, 0x90]), samples: out.slice(0, Math.ceil(len / 1024)) };
  },

  // ── tiny MP4 writer (index first, no edit lists, no fragments) ──
  mux: function(V, A) {
    var u8 = function(a) { return a instanceof Uint8Array ? a : new Uint8Array(a); };
    var cat = function(list) { var n = 0, o = 0; list = list.map(u8); list.forEach(function(x) { n += x.length; }); var r = new Uint8Array(n); list.forEach(function(x) { r.set(x, o); o += x.length; }); return r; };
    var u32 = function(n) { return [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255]; }, u16 = function(n) { return [n >> 8 & 255, n & 255]; }, str = function(t) { return t.split('').map(function(c) { return c.charCodeAt(0); }); }, zero = function(n) { return new Uint8Array(n); };
    var box = function(t) { var b = cat(Array.prototype.slice.call(arguments, 1)); return cat([u32(b.length + 8), str(t), b]); };
    var full = function(t, fl) { return box.apply(null, [t, u32(fl)].concat(Array.prototype.slice.call(arguments, 2))); };
    var nums = function(a) { var r = new Uint8Array(a.length * 4), d = new DataView(r.buffer); a.forEach(function(x, i) { d.setUint32(i * 4, x); }); return r; };
    var matrix = nums([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]), TS = 1000;
    var tracks = [{ id: 1, v: true, ts: 30000, d: Math.round(30000 / V.fps), s: V.samples, per: Math.round(V.fps / 2) }];
    if (A && A.samples.length) tracks.push({ id: 2, v: false, ts: A.sr, d: 1024, s: A.samples, per: Math.round(A.sr / 1024 / 2) });
    // half-second chunks, alternating picture and sound
    var order = [], sizes = [];
    tracks.forEach(function(t) { t.chunks = []; for (var i = 0; i < t.s.length; i += t.per) t.chunks.push(t.s.slice(i, i + t.per)); t.dur = t.s.length * t.d; });
    for (var i = 0; tracks.some(function(t) { return i < t.chunks.length; }); i++) tracks.forEach(function(t) { if (t.chunks[i]) order.push({ t: t, c: t.chunks[i] }); });
    var movie = Math.max.apply(null, tracks.map(function(t) { return Math.round(t.dur / t.ts * TS); }));
    var build = function(base) {
      tracks.forEach(function(t) { t.off = []; }); var o = base;
      order.forEach(function(x) { x.t.off.push(o); x.c.forEach(function(s) { o += s.d.length; }); });
      var traks = tracks.map(function(t) {
        var entry = t.v
          ? box('avc1', zero(6), u16(1), zero(16), u16(V.w), u16(V.h), u32(0x480000), u32(0x480000), u32(0), u16(1), zero(32), u16(24), [255, 255], box('avcC', V.avcC), box('colr', str('nclx'), u16(1), u16(1), u16(1), [0]))
          : box('mp4a', zero(6), u16(1), zero(8), u16(2), u16(16), zero(4), u32(A.sr * 65536), full('esds', 0, [3, 23 + A.asc.length, 0, 0, 0, 4, 15 + A.asc.length, 0x40, 0x15, 0, 0, 0], u32(128000), u32(128000), [5, A.asc.length], A.asc, [6, 1, 2]));
        var last = t.chunks[t.chunks.length - 1].length, runs = t.chunks.length > 1 && last !== t.per ? [1, t.per, 1, t.chunks.length, last, 1] : [1, t.chunks.length > 1 ? t.per : last, 1];
        var keys = []; t.s.forEach(function(s, n) { if (s.key) keys.push(n + 1); });
        var stbl = box('stbl', full('stsd', 0, u32(1), entry), full('stts', 0, nums([1, t.s.length, t.d])), t.v ? full('stss', 0, u32(keys.length), nums(keys)) : [], full('stsc', 0, u32(runs.length / 3), nums(runs)), full('stsz', 0, nums([0, t.s.length]), nums(t.s.map(function(s) { return s.d.length; }))), full('stco', 0, u32(t.off.length), nums(t.off)));
        return box('trak',
          full('tkhd', 3, nums([0, 0, t.id, 0, Math.round(t.dur / t.ts * TS), 0, 0]), u16(0), u16(0), u16(t.v ? 0 : 0x100), u16(0), matrix, u32(t.v ? V.w * 65536 : 0), u32(t.v ? V.h * 65536 : 0)),
          box('mdia', full('mdhd', 0, nums([0, 0, t.ts, t.dur]), u16(0x55c4), u16(0)), full('hdlr', 0, u32(0), str(t.v ? 'vide' : 'soun'), zero(12), str(t.v ? 'Video' : 'Sound'), [0]),
            box('minf', t.v ? full('vmhd', 1, zero(8)) : full('smhd', 0, zero(4)), box('dinf', full('dref', 0, u32(1), full('url ', 1))), stbl)));
      });
      return box.apply(null, ['moov', full('mvhd', 0, nums([0, 0, TS, movie]), u32(0x10000), u16(0x100), zero(10), matrix, zero(24), u32(tracks.length + 1))].concat(traks));
    };
    var ftyp = box('ftyp', str('isom'), u32(512), str('isomiso2avc1mp41')), size = 0;
    order.forEach(function(x) { x.c.forEach(function(s) { size += s.d.length; }); });
    var moov = build(0); moov = build(ftyp.length + moov.length + 8);
    var parts = [ftyp, moov, new Uint8Array(u32(size + 8).concat(str('mdat')))];
    order.forEach(function(x) { x.c.forEach(function(s) { parts.push(s.d); }); });
    return new Blob(parts, { type: 'video/mp4' });
  }
};
