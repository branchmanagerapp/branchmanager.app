/**
 * Branch Manager — SocialBranch
 * Native social-media suite. Replaces SocialPilot.
 *
 * Backends (auto-selected per account):
 *   • Zapier/Make webhook (works today, any plan)
 *   • Direct network APIs (GMB OAuth, Meta Graph — wired as OAuth completes)
 *
 * Data:
 *   localStorage 'bm-social-posts' (array of post objects)
 *   Post: { id, caption, media, networks, scheduledAt, status, postedAt, results, createdAt }
 */
var SocialBranch = {
  // v1227: the posting webhook is a TENANT setting (tenant_settings 'bm-socialpilot-webhook', what the hourly runner uses),
  // not a per-device localStorage value. Read it from the server once and cache it so every device shows the same state.
  _webhook: function() {
    var w = localStorage.getItem('bm-socialpilot-webhook') || '';
    if (w) return w;
    if (SocialBranch._webhookFetched) return '';
    SocialBranch._webhookFetched = true;
    try {
      if (typeof SupabaseDB !== 'undefined' && SupabaseDB.client) {
        SupabaseDB.client.from('tenant_settings').select('value').eq('key', 'bm-socialpilot-webhook').limit(1).then(function(r) {
          var v = r && r.data && r.data[0] && r.data[0].value;
          if (v) { try { localStorage.setItem('bm-socialpilot-webhook', v); } catch (e) {} if (window._currentPage === 'socialbranch') { try { loadPage('socialbranch'); } catch (e) {} } }
        });
      }
    } catch (e) {}
    return '';
  },
  _tab: 'calendar',   // v1283: Marketing opens on the calendar (Doug, Dec 19 2026)
  STATUS: { DRAFT: 'draft', SCHEDULED: 'scheduled', POSTING: 'posting', POSTED: 'posted', FAILED: 'failed' },
  // accepts: 'image' | 'video' | 'both'. icon = Lucide icon name rendered via <i data-lucide="...">.
  NETWORKS: [
    { id: 'gmb',       name: 'Google Business', icon: 'store',     color: '#4285F4', accepts: 'image' },
    { id: 'facebook',  name: 'Facebook',        icon: 'facebook',  color: '#1877F2', accepts: 'both'  },
    { id: 'instagram', name: 'Instagram',       icon: 'instagram', color: '#E4405F', accepts: 'both'  },
    { id: 'youtube',   name: 'YouTube',         icon: 'youtube',   color: '#FF0000', accepts: 'video' },
    { id: 'linkedin',  name: 'LinkedIn',        icon: 'linkedin',  color: '#0A66C2', accepts: 'both'  },
    { id: 'tiktok',    name: 'TikTok',          icon: 'music',     color: '#000000', accepts: 'video' },
    { id: 'x',         name: 'X (Twitter)',     icon: 'twitter',   color: '#000000', accepts: 'both'  }
  ],

  // Helper: render a network icon (inline svg via Lucide)
  _netIcon: function(name, size) {
    size = size || 14;
    return '<i data-lucide="' + name + '" style="width:' + size + 'px;height:' + size + 'px;display:inline-block;vertical-align:middle;"></i>';
  },

  // Detect media type from a data URL or http URL extension
  _detectMediaType: function(src) {
    if (!src) return 'none';
    if (/^data:video\//i.test(src)) return 'video';
    if (/^data:image\//i.test(src)) return 'image';
    if (/\.(mp4|mov|webm|m4v)($|\?)/i.test(src)) return 'video';
    if (/\.(jpe?g|png|webp|gif|heic)($|\?)/i.test(src)) return 'image';
    return 'image'; // default
  },
  // v1248: iPhones paint NOTHING for a <video> with no poster until it plays,
  // so clip tiles showed as black boxes. A #t=0.1 media fragment makes Safari
  // load and paint the first frame. Render-only — stored URLs are unchanged.
  _vidSrc: function(src) {
    return (!src || /^data:/i.test(src) || src.indexOf('#') >= 0) ? src : src + '#t=0.1';
  },
  // v1248: tiles have no controls (tapping did nothing on a phone) — tap opens
  // a full-screen player with real controls instead.
  _playClip: function(src) {
    var old = document.getElementById('sb-clip-player');
    if (old) old.remove();
    var ov = document.createElement('div');
    ov.id = 'sb-clip-player';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#000;display:flex;align-items:center;justify-content:center;';
    ov.innerHTML = '<video src="' + UI.esc(src) + '" controls autoplay playsinline style="width:100%;height:100%;object-fit:contain;"></video>'
      + '<button type="button" aria-label="Close" style="position:absolute;top:calc(12px + env(safe-area-inset-top));right:12px;width:44px;height:44px;border-radius:22px;border:0;background:rgba(255,255,255,.9);color:#000;font-size:22px;font-weight:700;">✕</button>';
    ov.querySelector('button').onclick = function() { ov.remove(); };
    document.body.appendChild(ov);
  },
  _detectBatchMediaType: function(list) {
    if (!list || !list.length) return 'none';
    var types = list.map(SocialBranch._detectMediaType);
    if (types.some(function(t){ return t === 'video'; })) return 'video';
    return 'image';
  },

  render: function() {
    var self = SocialBranch;
    SocialBranch._reconcileFromCloud();
    SocialBranch._refreshSignedMedia();
    // v1221: OAuth return (?social=…) + refresh native connection status once per load.
    if (!SocialBranch._nativeChecked) {
      SocialBranch._nativeChecked = true;
      if (!SocialBranch._handleConnectReturn()) {
        SocialBranch._fetchNativeStatus(function(j) {
          if (j && window._currentPage === 'socialbranch') loadPage('socialbranch');
        });
      }
    }
    var tab = self._tab || 'calendar';
    var html = '';

    // Header
    html += '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:16px;">'
      +   '<div><h2 style="margin:0;font-size:24px;font-weight:800;">Marketing</h2>'
      +   '<div style="font-size:13px;color:var(--text-light);margin-top:2px;">Lead sources, social, reviews, campaigns — all in one place</div></div>'
      +   '<button onclick="SocialBranch._newPost()" class="btn btn-primary" style="font-size:14px;">New Post</button>'
      + '</div>';

    // Tabs
    var nDrafts = self._getPosts().filter(function(p) { return p.status === 'draft' || p.status === 'approved'; }).length;
    var tabs = [
      { id:'calendar',  label:'Calendar',   icon:'calendar' },
      { id:'drafts',    label:'Drafts' + (nDrafts ? ' (' + nDrafts + ')' : ''), icon:'file-text' },
      { id:'dashboard', label:'Dashboard',  icon:'layout-dashboard' },
      { id:'emails',    label:'Customer Emails', icon:'mail' },
      { id:'compose',   label:'Compose',    icon:'pencil' },
      { id:'bulk',      label:'Bulk',       icon:'upload' },
      { id:'library',   label:'Media',      icon:'camera' },
      { id:'accounts',  label:'Accounts',   icon:'link' },
      { id:'analytics', label:'Analytics',  icon:'bar-chart-3' },
      { id:'inbox',     label:'Inbox',      icon:'inbox' },
      // v384: Marketing-area pages folded in as tabs
      { id:'campaigns', label:'Campaigns',    icon:'megaphone' },
      { id:'reviews',   label:'Reviews',      icon:'star' },
      { id:'referrals', label:'Referrals',    icon:'users-round' },
      { id:'leads',     label:'Lead Sources', icon:'pie-chart' }
    ];
    // v1286: five tabs Doug uses, the rest under More. Compose has the New Post button.
    var MAIN = ['calendar', 'drafts', 'emails', 'reviews', 'accounts'];
    var more = tabs.filter(function(t) { return MAIN.indexOf(t.id) < 0 && t.id !== 'compose'; });
    html += '<div style="display:flex;gap:4px;border-bottom:2px solid var(--border);margin-bottom:18px;overflow-x:auto;white-space:nowrap;align-items:center;">';
    tabs.filter(function(t) { return MAIN.indexOf(t.id) >= 0; }).forEach(function(t) {
      var active = tab === t.id;
      html += '<button onclick="SocialBranch._goTab(\'' + t.id + '\')" style="background:none;border:none;padding:10px 16px;font-size:13px;font-weight:' + (active ? '700' : '500') + ';color:' + (active ? 'var(--green-dark)' : 'var(--text-light)') + ';cursor:pointer;border-bottom:3px solid ' + (active ? 'var(--green-dark)' : 'transparent') + ';margin-bottom:-2px;transition:color .15s;display:inline-flex;align-items:center;gap:6px;">' + SocialBranch._netIcon(t.icon) + t.label + '</button>';
    });
    html += '<select onchange="if(this.value){SocialBranch._goTab(this.value);}" style="margin-left:auto;border:none;background:none;font-size:13px;color:' + (MAIN.indexOf(tab) < 0 ? 'var(--green-dark)' : 'var(--text-light)') + ';font-weight:' + (MAIN.indexOf(tab) < 0 ? '700' : '500') + ';padding:8px;">'
      + '<option value="">' + (MAIN.indexOf(tab) < 0 ? (tabs.find(function(t){ return t.id === tab; }) || {}).label : 'More \u2026') + '</option>'
      + more.map(function(t) { return '<option value="' + t.id + '">' + t.label + '</option>'; }).join('') + '</select>';
    html += '</div>';

    // Tab body
    switch (tab) {
      case 'compose':   html += self._renderCompose();   break;
      case 'bulk':      html += self._renderBulk();      break;
      case 'calendar':  html += self._renderCalendar();  break;
      case 'drafts':    html += self._draftsPanelHtml(self._getPosts()); self._ensureWorkDays(self._getPosts()); break;
      case 'library':   html += (typeof MediaCenter !== 'undefined' ? MediaCenter.render() : '<div style="padding:40px;text-align:center;color:var(--text-light);">Media library unavailable.</div>'); break;
      case 'accounts':  html += self._renderAccounts();  break;
      case 'analytics': html += self._renderAnalytics(); break;
      case 'inbox':     html += self._renderInbox();     break;
      // v384: Marketing-area tabs delegate to their existing page modules.
      case 'campaigns': html += (typeof Campaigns       !== 'undefined' ? Campaigns.render()       : '<div style="padding:40px;text-align:center;color:var(--text-light);">Campaigns module unavailable.</div>'); break;
      case 'reviews':   html += (typeof ReviewsPage     !== 'undefined' ? ReviewsPage.render()     : '<div style="padding:40px;text-align:center;color:var(--text-light);">Reviews module unavailable.</div>')
                              + (typeof ReviewTools     !== 'undefined' ? ReviewTools.render()     : ''); break;
      case 'referrals': html += (typeof Referrals       !== 'undefined' ? Referrals.render()       : '<div style="padding:40px;text-align:center;color:var(--text-light);">Referrals module unavailable.</div>'); break;
      case 'emails':    html += (typeof MarketingPage   !== 'undefined' ? MarketingPage.renderDraftsToReview() : '<div style="padding:40px;text-align:center;color:var(--text-light);">Customer emails unavailable.</div>'); break;
      case 'leads':     html += (typeof MarketingPage   !== 'undefined' ? MarketingPage.render()   : '<div style="padding:40px;text-align:center;color:var(--text-light);">Lead-source analytics unavailable.</div>'); break;
      default:          html += self._renderDashboard();
    }

    // Post-render hooks (Lucide + DnD) — fire after DOM paints.
    setTimeout(function() {
      if (typeof lucide !== 'undefined') lucide.createIcons();
      if (self._tab === 'calendar') self._initCalendarDnD();
      self._loadVidThumbs();
    }, 80);

    return html;
  },

  // Always a blank post. Without this, New Post reopened whatever post was last clicked on the calendar.
  _newPost: function() {
    SocialBranch._editingPost = null;
    SocialBranch._draftMedia = [];
    SocialBranch._goTab('compose');
  },

  _goTab: function(id) {
    SocialBranch._tab = id;
    loadPage('socialbranch');
    setTimeout(function() {
      if (typeof lucide !== 'undefined') lucide.createIcons();
      // Wire drag-to-reschedule after calendar renders
      if (id === 'calendar' && SocialBranch._initCalendarDnD) SocialBranch._initCalendarDnD();
    }, 80);
  },

  // ─────────────────────────────────────────────────────────
  // DASHBOARD
  // ─────────────────────────────────────────────────────────
  _renderDashboard: function() {
    var posts = SocialBranch._getPosts();
    var now = Date.now();
    var scheduled = posts.filter(function(p){ return p.status === 'scheduled'; }).sort(function(a,b){ return new Date(a.scheduledAt) - new Date(b.scheduledAt); });
    var recent = posts.filter(function(p){ return p.status === 'posted' || p.status === 'failed'; }).sort(function(a,b){ return new Date(b.postedAt || b.createdAt) - new Date(a.postedAt || a.createdAt); }).slice(0, 8);
    // Only accounts really signed in. The webhook alone used to count as all 7 networks.
    var native = SocialBranch._nativeStatus();
    var nConnected = SocialBranch.NETWORKS.filter(function(n) { return !!native[n.id]; }).length;

    // v655: Website Visitors widget at top of Marketing dashboard.
    // Uses shared AnalyticsWidget module — single source of truth.
    // Click-through expands the full chart in-page (set the tab to
    // 'analytics' if it exists, otherwise stay here — the full widget
    // renders below the dashboard tabs separately).
    var html = '';
    if (typeof AnalyticsWidget !== 'undefined') {
      html += AnalyticsWidget.renderCompact({
        subId: 'sb-aw-sub',
        miniId: 'sb-aw-mini',
        ctaText: 'Full chart →',
        onClickFull: "SocialBranch._goTab('analytics')"
      });
    }

    html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:20px;">';
    html += SocialBranch._statCard('Scheduled',  scheduled.length,                'calendar', 'var(--accent)');
    html += SocialBranch._statCard('Posted (all-time)', posts.filter(function(p){return p.status==='posted';}).length, 'check-circle', 'var(--green-dark)');
    html += SocialBranch._statCard('Drafts',     posts.filter(function(p){return p.status==='draft' || p.status==='approved';}).length,   'file-text', 'var(--text-light)');
    html += SocialBranch._statCard('Connected',  nConnected ? nConnected + ' network' + (nConnected === 1 ? '' : 's') : (SocialBranch._webhook() ? 'Through Make' : 'None'),  'link', '#8b5cf6');
    html += '</div>';

    // Upcoming queue
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:16px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">'
      + '<h3 style="margin:0;font-size:16px;">Upcoming Queue</h3>'
      + '<button onclick="SocialBranch._goTab(\'calendar\')" style="background:none;border:none;color:var(--accent);font-size:12px;cursor:pointer;">View calendar →</button>'
      + '</div>';
    if (scheduled.length === 0) {
      html += '<div style="padding:20px;text-align:center;color:var(--text-light);font-size:14px;">No scheduled posts. <a href="#" onclick="SocialBranch._goTab(\'compose\');return false;" style="color:var(--accent);">Create your first</a> →</div>';
    } else {
      scheduled.slice(0, 5).forEach(function(p) { html += SocialBranch._postRow(p); });
    }
    html += '</div>';

    // Recent activity (capped; the full history is in the Calendar tab)
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;">'
      + '<h3 style="margin:0 0 12px;font-size:16px;">Recent Activity</h3>';
    if (recent.length === 0) {
      html += '<div style="padding:20px;text-align:center;color:var(--text-light);font-size:14px;">Nothing posted yet.</div>';
    } else {
      recent.slice(0, 8).forEach(function(p) { html += SocialBranch._postRow(p); });
      if (recent.length > 8) html += '<div style="padding:10px 0 0;font-size:12px;color:var(--text-light);">+ ' + (recent.length - 8) + ' older — Calendar tab.</div>';
    }
    html += '</div>';

    return html;
  },

  // v655: _fillAnalyticsWidget removed — moved to shared AnalyticsWidget
  // module (src/pages/analytics-widget.js).

  _statCard: function(label, value, icon, color) {
    return '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:16px;">'
      + '<div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">'
      + '<div style="width:32px;height:32px;border-radius:8px;background:' + color + '20;color:' + color + ';display:flex;align-items:center;justify-content:center;"><i data-lucide="' + icon + '" style="width:16px;height:16px;"></i></div>'
      + '<div style="font-size:12px;font-weight:600;color:var(--text-light);text-transform:uppercase;letter-spacing:.4px;">' + label + '</div>'
      + '</div>'
      + '<div style="font-size:24px;font-weight:800;color:var(--text);">' + value + '</div>'
      + '</div>';
  },

  // v1229: draft row with its own actions (dashboard). Thumb + caption + networks + Schedule / Post now.
  // v1232: the day cards (Doug, Sept 20 2026: "have the day's jobs load with photos and videos, captions
  // pre-populated; approve the thing, then you can schedule it"). One card per nightly work day: date · town ·
  // client/job, every photo AND video, the AI caption in Doug's voice. Step 1 Approve → the day goes on the public
  // Recent Work map (DB trigger → work-days fn). Step 2 Schedule / Post now → socials. Nothing leaves without a tap.
  _workDays: {},
  // v1249: nightly work-day media are SIGNED links into the private work-drafts bucket and expire after 7 days.
  // A device's saved copy of a post kept the old links, so every photo went blank ("no photos in any post").
  // On each SocialBranch load, re-sign any link that is expired or within 12 h of expiring and save it back.
  _refreshingMedia: false,
  _refreshSignedMedia: function() {
    if (SocialBranch._refreshingMedia || typeof SupabaseDB === 'undefined' || !SupabaseDB.client || !SupabaseDB.client.storage) return;
    var re = /\/storage\/v1\/object\/sign\/work-drafts\/([^?]+)\?token=[^.]+\.([^.]+)\./;
    var soon = Date.now() / 1000 + 12 * 3600, stale = {};
    var posts = SocialBranch._getPosts();
    posts.forEach(function(p) {
      (p.media || []).forEach(function(m) {
        var mm = typeof m === 'string' && m.match(re); if (!mm) return;
        var exp = 0; try { var b = mm[2].replace(/-/g, '+').replace(/_/g, '/'); exp = JSON.parse(atob(b + '==='.slice((b.length + 3) % 4))).exp || 0; } catch (e) {}
        if (exp < soon) stale[decodeURIComponent(mm[1])] = true;
      });
    });
    var paths = Object.keys(stale); if (!paths.length) return;
    SocialBranch._refreshingMedia = true;
    SupabaseDB.client.storage.from('work-drafts').createSignedUrls(paths, 7 * 86400).then(function(r) {
      SocialBranch._refreshingMedia = false;
      if (r.error || !r.data) { console.warn('[SocialBranch] re-sign failed:', r.error && r.error.message); return; }
      var fresh = {};
      r.data.forEach(function(x) { if (x.signedUrl && x.path) fresh[x.path] = x.signedUrl; });
      var all = SocialBranch._getPosts(), n = 0;
      all.forEach(function(p) {
        p.media = (p.media || []).map(function(m) {
          var mm = typeof m === 'string' && m.match(re); var f = mm && fresh[decodeURIComponent(mm[1])];
          if (f) { n++; return f; } return m;
        });
      });
      if (!n) return;
      localStorage.setItem('bm-social-posts', JSON.stringify(all));
      if (window._currentPage === 'socialbranch') loadPage('socialbranch');
    }).catch(function() { SocialBranch._refreshingMedia = false; });
  },
  _ensureWorkDays: function(posts) {
    var ids = posts.filter(function(p){ return p.workDayId && !SocialBranch._workDays[p.workDayId]; }).map(function(p){ return p.workDayId; });
    if (!ids.length || typeof SupabaseDB === 'undefined' || !SupabaseDB.client) return;
    SupabaseDB.client.from('work_days').select('id,client_name,town,work_date,job_number,status,photo_count,photos,reel_stale,clips_reviewed_at').in('id', ids).then(function(r) {
      (r && r.data || []).forEach(function(w) { SocialBranch._workDays[w.id] = w; });
      ids.forEach(function(id) { if (!SocialBranch._workDays[id]) SocialBranch._workDays[id] = { id: id, missing: true }; });
      var panel = document.getElementById('sb-drafts-panel');
      if (panel) { var tmp = document.createElement('div'); tmp.innerHTML = SocialBranch._draftsPanelHtml(SocialBranch._getPosts()); panel.replaceWith(tmp.firstChild); }
    });
  },
  _draftsMax: 12,
  _draftsPanelHtml: function(posts) {
    var drafts = posts.filter(function(p){ return p.status === 'draft' || p.status === 'approved'; }).sort(function(a,b){ return new Date(b.updatedAt || b.createdAt || 0) - new Date(a.updatedAt || a.createdAt || 0); });
    var html = '<div id="sb-drafts-panel" style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:16px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">'
      + '<h3 style="margin:0;font-size:16px;">Days from the field \u2014 waiting on you <span style="font-size:12px;font-weight:600;color:var(--text-light);">(' + drafts.length + ')</span></h3>'
      + '<button onclick="SocialBranch._goTab(\'calendar\')" style="background:none;border:none;color:var(--accent);font-size:12px;cursor:pointer;">Calendar \u2192</button>'
      + '</div>'
      + '<div style="font-size:12px;color:var(--text-light);margin-bottom:8px;">Tap a day to open it in the Schedule: go through the clips and photos, fix the caption, put it on the map, post. Nothing goes out until you tap.</div>';
    if (drafts.length === 0) {
      html += '<div style="padding:16px;text-align:center;color:var(--text-light);font-size:14px;">Nothing waiting. Tonight\'s photos and videos land here with a caption, ready to approve.</div>';
    } else {
      drafts.slice(0, SocialBranch._draftsMax).forEach(function(p) { html += SocialBranch._draftRow(p); });
      if (drafts.length > SocialBranch._draftsMax) html += '<button onclick="SocialBranch._moreDrafts()" style="width:100%;margin-top:10px;padding:10px;background:var(--white);border:1px solid var(--border);border-radius:8px;font-size:13px;cursor:pointer;">Show more (' + (drafts.length - SocialBranch._draftsMax) + ' left)</button>';
    }
    return html + '</div>';
  },
  _moreDrafts: function() {
    SocialBranch._draftsMax += 12;
    var panel = document.getElementById('sb-drafts-panel'); if (!panel) return;
    var tmp = document.createElement('div'); tmp.innerHTML = SocialBranch._draftsPanelHtml(SocialBranch._getPosts()); panel.replaceWith(tmp.firstChild);
    if (typeof lucide !== 'undefined') lucide.createIcons();
  },
  // Small square picture for a post. Videos load their first frame only once on screen (the strip can hold dozens).
  _thumb: function(m, px) {
    if (!m || !/^https?:|^data:(image|video)/.test(m)) return '';
    var css = 'width:' + px + 'px;height:' + px + 'px;border-radius:6px;object-fit:cover;flex-shrink:0;background:var(--border);';
    return SocialBranch._detectMediaType(m) === 'video'
      ? '<video data-thumb-src="' + UI.esc(SocialBranch._vidSrc(m)) + '" muted playsinline preload="none" style="' + css + 'pointer-events:none;"></video>'
      : '<img src="' + UI.esc(m) + '" alt="" loading="lazy" draggable="false" style="' + css + '">';
  },
  _loadVidThumbs: function() {
    var vids = document.querySelectorAll('video[data-thumb-src]');
    var go = function(v) { var s = v.getAttribute('data-thumb-src'); if (!s) return; v.removeAttribute('data-thumb-src'); v.preload = 'metadata'; v.src = s; };
    if (typeof IntersectionObserver === 'undefined') { Array.prototype.forEach.call(vids, go); return; }
    var io = new IntersectionObserver(function(es) { es.forEach(function(e) { if (e.isIntersecting) { io.unobserve(e.target); go(e.target); } }); });
    Array.prototype.forEach.call(vids, function(v) { io.observe(v); });
  },
  // ── v1236 MORNING CLIP PASS ──────────────────────────────────────────────
  // One clip at a time (autoplay, muted, loop) → Keep / Drop. Dropped clips leave the day (work_days.photos) and the
  // draft; if clips remain the reel is flagged stale and the laptop/mini rebuilds it (photo-ingest.py --reels, every
  // 30 min in the morning). Approve waits for that rebuild so the public day never carries a dropped clip.
  _cp: null,
  _clipPass: function(postId) {
    var p = SocialBranch._getPosts().find(function(x){ return x.id === postId; });
    var w = p && p.workDayId ? SocialBranch._workDays[p.workDayId] : null;
    if (!w || !w.photos) { UI.toast('Loading the day \u2014 try again in a second', 'error'); return; }
    var clips = w.photos.filter(function(x){ return x.kind === 'video'; }).sort(function(a, b){ return (a.taken_at || '') < (b.taken_at || '') ? -1 : 1; });
    if (!clips.length) { UI.toast('No clips on this day'); return; }
    if (!SupabaseDB.client) { UI.toast('Cloud not ready', 'error'); return; }
    UI.toast('Loading ' + clips.length + ' clip' + (clips.length === 1 ? '' : 's') + '\u2026');
    SupabaseDB.client.storage.from('work-drafts').createSignedUrls(clips.map(function(c){ return c.path; }), 7 * 86400).then(function(r) {
      var urls = (r && r.data) || [];
      clips.forEach(function(c, i) { c._url = (urls[i] && urls[i].signedUrl) || null; });
      SocialBranch._cp = { postId: postId, wid: w.id, clips: clips, i: 0, keep: [] };
      SocialBranch._cpShow();
    }).catch(function(e) { UI.toast('Could not load clips: ' + (e && e.message || e), 'error'); });
  },
  _cpShow: function() {
    var st = SocialBranch._cp; if (!st) return;
    var c = st.clips[st.i], n = st.clips.length;
    var when = c.taken_at ? new Date(c.taken_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
    var dots = st.clips.map(function(x, k) {
      var col = k < st.i ? (st.keep.indexOf(k) >= 0 ? '#16a34a' : '#dc2626') : (k === st.i ? 'var(--accent)' : 'var(--border)');
      return '<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + col + ';margin:0 3px;"></span>';
    }).join('');
    var html = '<div style="text-align:center;">'
      + '<div style="font-size:13px;color:var(--text-light);margin-bottom:8px;">Clip ' + (st.i + 1) + ' of ' + n + (when ? ' \u00b7 ' + when : '') + '</div>'
      + (c._url ? '<video id="cp-video" src="' + UI.esc(c._url) + '" autoplay muted loop playsinline controls style="width:100%;max-height:52vh;background:#000;border-radius:12px;object-fit:contain;"></video>'
                : '<div style="padding:40px 0;color:var(--text-light);">Could not load this clip</div>')
      + '<div style="margin:12px 0 4px;">' + dots + '</div>'
      + '<div style="display:flex;gap:12px;margin-top:10px;">'
      + '<button onclick="SocialBranch._cpNext(false)" style="flex:1;padding:16px 0;border-radius:12px;border:2px solid #dc2626;background:var(--white);color:#dc2626;font-size:17px;font-weight:800;">\u2715 Drop</button>'
      + '<button onclick="SocialBranch._cpNext(true)" style="flex:1;padding:16px 0;border-radius:12px;border:none;background:#16a34a;color:#fff;font-size:17px;font-weight:800;">\u2713 Keep</button>'
      + '</div>'
      + '<div style="font-size:11px;color:var(--text-light);margin-top:10px;">Dropped clips leave the day and the post. The reel rebuilds from what you keep.</div>'
      + '</div>';
    var footer = '<button class="btn btn-outline" onclick="SocialBranch._cp=null;UI.closeModal()">Stop \u2014 keep as is</button>';
    var existing = document.getElementById('cp-body');
    if (existing) { existing.innerHTML = html; return; }
    UI.showModal('\ud83c\udfac Go through the clips', '<div id="cp-body">' + html + '</div>', { keepModal: true, footer: footer });
  },
  _cpNext: function(keep) {
    var st = SocialBranch._cp; if (!st) return;
    if (keep) st.keep.push(st.i);
    st.i++;
    if (st.i < st.clips.length) { SocialBranch._cpShow(); return; }
    SocialBranch._cpFinish();
  },
  _cpFinish: function() {
    var st = SocialBranch._cp; SocialBranch._cp = null;
    UI.closeModal();
    var w = SocialBranch._workDays[st.wid]; if (!w) return;
    var dropPaths = st.clips.filter(function(c, k){ return st.keep.indexOf(k) < 0; }).map(function(c){ return c.path; });
    var keptClips = st.clips.length - dropPaths.length;
    var photos = (w.photos || []).filter(function(x){ return dropPaths.indexOf(x.path) < 0; });
    var stale = false;
    if (dropPaths.length) {
      photos = photos.filter(function(x){ return x.kind !== 'reel'; });   // old reel contains dropped clips
      stale = keptClips >= 2;                                                // fewer than 2 clips = no reel at all
    }
    var patch = { photos: photos, photo_count: photos.length, reel_stale: stale, clips_reviewed_at: new Date().toISOString() };
    // v1252: dropped clips (and the old reel) go to work_days.hidden so the day page can bring them back.
    // Read the row's current hidden list first — this screen's cache doesn't carry it.
    var outItems = (w.photos || []).filter(function(x){ return dropPaths.indexOf(x.path) >= 0 || (dropPaths.length && x.kind === 'reel'); });
    SupabaseDB.client.from('work_days').select('hidden').eq('id', st.wid).maybeSingle().then(function(h) {
      var now = new Date().toISOString();
      patch.hidden = ((h && h.data && h.data.hidden) || []).concat(outItems.map(function(x){ return Object.assign({}, x, { hidden_at: now }); }));
      return SupabaseDB.client.from('work_days').update(patch).eq('id', st.wid);
    }).then(function(r) {
      if (r.error) { UI.toast('Could not save: ' + r.error.message, 'error'); return; }
      w.photos = photos; w.photo_count = photos.length; w.reel_stale = stale; w.clips_reviewed_at = patch.clips_reviewed_at;
      // Mirror onto the draft post's media: drop the dropped clips (+ the stale reel).
      var p = SocialBranch._getPosts().find(function(x){ return x.id === st.postId; });
      if (p) {
        p.media = (p.media || []).filter(function(u) {
          var m = /work-drafts\/([^?]+)/.exec(u); var path = m ? decodeURIComponent(m[1]) : '';
          if (dropPaths.indexOf(path) >= 0) return false;
          if (dropPaths.length && /reel\.mp4/.test(u)) return false;
          return true;
        });
        SocialBranch._upsertPost(p);
      }
      UI.toast(dropPaths.length ? ('Kept ' + keptClips + ' of ' + st.clips.length + (stale ? ' \u2014 reel rebuilds in the background' : '')) : 'All ' + st.clips.length + ' clips kept', 'success');
      if (window._currentPage === 'socialbranch') loadPage('socialbranch');
    });
  },

  _approvePost: function(id, quiet) {
    var p = SocialBranch._getPosts().find(function(x){ return x.id === id; });
    if (!p) return;
    if (!confirm('Put this day on the public Recent Work map? Its photos, clips and reel go public now. Posting to the socials is the next step.')) return;
    p.status = 'approved';
    p.approvedAt = new Date().toISOString();
    SocialBranch._upsertPost(p);
    UI.toast('\u2705 Publishing the day to the map\u2026', 'success');
    if (!quiet) loadPage('socialbranch');
    // The trigger swaps the post's media to the public copies within a few seconds; adopt them so the
    // next mirror doesn't overwrite them with the expiring signed URLs.
    if (p.workDayId && typeof SupabaseDB !== 'undefined' && SupabaseDB.client) {
      // v1234: poll a few times — mirror (≤2.5 s) + trigger + copy can take longer than one fixed wait.
      var tries = 0;
      var adopt = function() {
        tries++;
        SupabaseDB.client.from('social_posts').select('media_urls').eq('id', id).maybeSingle().then(function(r) {
          var m = r && r.data && r.data.media_urls;
          if (!m || !m.length || !/job-photos\/work\//.test(m[0])) { if (tries < 6) setTimeout(adopt, 5000); return; }
          var q = SocialBranch._getPosts().find(function(x){ return x.id === id; });
          if (q) { q.media = m; SocialBranch._upsertPost(q); if (!quiet && window._currentPage === 'socialbranch') loadPage('socialbranch'); }
        }).catch(function() { if (tries < 6) setTimeout(adopt, 5000); });
      };
      setTimeout(adopt, 4000);
    }
  },
  _draftRow: function(p) {
    var nets = (p.networks || []).map(function(n) {
      var net = SocialBranch.NETWORKS.find(function(x){ return x.id === n; });
      return net ? '<span title="' + net.name + '" style="margin-right:4px;color:' + net.color + ';">' + SocialBranch._netIcon(net.icon, 12) + '</span>' : '';
    }).join('');
    var cap = (p.caption || '').split('\n').filter(function(l){ return l.trim() && !/^#/.test(l.trim()); }).join(' ');
    var preview = cap.substring(0, 220) + (cap.length > 220 ? '\u2026' : '');
    var media = (p.media || []);
    var nPhoto = media.filter(function(m){ return SocialBranch._detectMediaType(m) !== 'video'; }).length, nReel = media.filter(function(m){ return /reel\.mp4/i.test(m); }).length, nVid = media.length - nPhoto - nReel;
    var strip = '';
    if (media.length) {
      strip = '<div style="display:flex;gap:6px;overflow-x:auto;-webkit-overflow-scrolling:touch;padding:8px 0 4px;">';
      media.slice(0, 8).forEach(function(m) {
        var v = SocialBranch._detectMediaType(m) === 'video';
        var isReel = /reel\.mp4/i.test(m);   // v1235: the nightly reel (all the day's clips, cut + stitched) leads the strip
        strip += '<div' + (v ? ' data-src="' + UI.esc(m) + '" onclick="event.stopPropagation();SocialBranch._playClip(this.dataset.src)"' : '') + ' style="position:relative;flex:none;width:' + (isReel ? '96' : '72') + 'px;height:72px;border-radius:8px;overflow:hidden;background:#000;' + (v ? 'cursor:pointer;' : '') + '">'
          + (v ? '<video src="' + UI.esc(SocialBranch._vidSrc(m)) + '" muted playsinline preload="metadata" style="width:100%;height:100%;object-fit:cover;pointer-events:none;"></video><span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fff;font-size:22px;text-shadow:0 1px 4px rgba(0,0,0,.7);">\u25b6</span>' + (isReel ? '<span style="position:absolute;left:0;right:0;bottom:0;background:rgba(0,0,0,.65);color:#fff;font-size:9px;font-weight:800;letter-spacing:.08em;text-align:center;padding:2px 0;">REEL</span>' : '')
               : '<img src="' + UI.esc(m) + '" loading="lazy" style="width:100%;height:100%;object-fit:cover;">')
          + '</div>';
      });
      if (media.length > 8) strip += '<div style="flex:none;width:72px;height:72px;border-radius:8px;background:var(--bg);display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--text-light);">+' + (media.length - 8) + '</div>';
      strip += '</div>';
    } else {
      strip = '<div style="font-size:12px;color:var(--text-light);padding:6px 0;">No photo yet</div>';
    }
    var w = p.workDayId ? SocialBranch._workDays[p.workDayId] : null;
    var head = '';
    if (w && !w.missing) {
      var d = w.work_date ? new Date(w.work_date + 'T12:00:00') : null;
      head = '<div style="font-size:14px;font-weight:800;color:var(--text);">' + (d ? d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : '') + (w.town ? ' \u00b7 ' + UI.esc(w.town) : '') + '</div>'
        + '<div style="font-size:12px;color:var(--text-light);margin-top:1px;">' + UI.esc(w.client_name || 'Client TBD') + (w.job_number ? ' \u00b7 Job #' + UI.esc(String(w.job_number)) : ' \u00b7 no job record') + '</div>';
    } else if (p.workDayId) {
      head = '<div style="font-size:12px;color:var(--text-light);">Loading the day\u2026</div>';
    }
    var approved = p.status === 'approved';
    var counts = (nReel ? 'reel + ' : '') + (nPhoto ? nPhoto + ' photo' + (nPhoto === 1 ? '' : 's') : '') + (nVid ? (nPhoto ? ' + ' : '') + nVid + ' clip' + (nVid === 1 ? '' : 's') : '');
    var stop = 'event.stopPropagation();';
    var actions = '';
    var nClips = (w && w.photos) ? w.photos.filter(function(x){ return x.kind === 'video'; }).length : 0;
    var reviewed = !!(w && w.clips_reviewed_at), stale = !!(w && w.reel_stale);
    if (stale) head += '<div style="font-size:11px;color:#92400e;margin-top:3px;">\u23f3 Reel rebuilding from the clips you kept \u2014 usually under 30 min</div>';
    else if (reviewed && nClips) head += '<div style="font-size:11px;color:#166534;margin-top:3px;">\u2714 Clips reviewed ' + SocialBranch._formatWhen(w.clips_reviewed_at) + '</div>';
    if (p.workDayId && !approved) {
      // v1236: morning clip pass (Doug: "go through the clips better to start each day") — keep/drop each clip, then approve.
      if (nClips && !reviewed) {
        actions = '<button onclick="' + stop + 'SocialBranch._clipPass(\'' + p.id + '\')" class="btn btn-primary" style="font-size:13px;padding:9px 14px;">\ud83c\udfac Go through clips (' + nClips + ')</button>'
          + '<button onclick="' + stop + 'SocialBranch._approvePost(\'' + p.id + '\')" style="background:var(--white);border:1px solid var(--border);padding:9px 12px;border-radius:8px;font-size:13px;cursor:pointer;">\u2705 Approve</button>';
      } else if (stale) {
        actions = '<button disabled style="background:var(--bg);border:1px solid var(--border);padding:9px 14px;border-radius:8px;font-size:13px;color:var(--text-light);">\u2705 Approve \u2014 after the reel rebuilds</button>';
      } else {
        actions = '<button onclick="' + stop + 'SocialBranch._approvePost(\'' + p.id + '\')" class="btn btn-primary" style="font-size:13px;padding:9px 14px;">\u2705 Approve</button>'
          + (nClips ? '<button onclick="' + stop + 'SocialBranch._clipPass(\'' + p.id + '\')" style="background:var(--white);border:1px solid var(--border);padding:9px 12px;border-radius:8px;font-size:13px;cursor:pointer;">\ud83c\udfac Clips</button>' : '')
          + '<button onclick="' + stop + 'SocialBranch._editPost(\'' + p.id + '\')" style="background:var(--white);border:1px solid var(--border);padding:9px 12px;border-radius:8px;font-size:13px;cursor:pointer;">Edit</button>';
      }
    } else {
      actions = '<button onclick="' + stop + 'SocialBranch._rescheduleInline(\'' + p.id + '\')" style="background:var(--white);border:1px solid var(--border);padding:9px 12px;border-radius:8px;font-size:13px;cursor:pointer;">\ud83d\udcc5 Schedule</button>'
        + '<button onclick="' + stop + 'SocialBranch._postNow(\'' + p.id + '\')" class="btn btn-primary" style="font-size:13px;padding:9px 14px;">Post now</button>';
    }
    var open = (w && w.work_date) ? 'SchedulePage.openDay(\'' + w.work_date + '\')' : 'SocialBranch._editPost(\'' + p.id + '\')';
    return '<div onclick="' + open + '" style="padding:12px 0;border-top:1px solid var(--border);cursor:pointer;">'
      + '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;"><div>' + head + '</div>' + (approved ? SocialBranch._statusBadge('approved') : '') + '</div>'
      + strip
      + '<div style="font-size:13.5px;color:var(--text);line-height:1.4;">' + UI.esc(preview || '(no caption yet \u2014 tap to write one)') + '</div>'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap;">'
      + '<div style="font-size:11px;color:var(--text-light);">' + counts + (counts ? ' \u00b7 ' : '') + nets + (p.scheduledAt ? ' \u00b7 was set for ' + SocialBranch._formatWhen(p.scheduledAt) : '') + '</div>'
      + '<div style="display:flex;gap:6px;flex:none;">' + actions + '</div>'
      + '</div></div>';
  },
  _postNow: function(id) {
    var p = SocialBranch._getPosts().find(function(x){ return x.id === id; });
    if (!p) return;
    var nets = (p.networks && p.networks.length) ? p.networks.join(', ') : 'the connected networks';
    if (!confirm('Post this now to ' + nets + '?')) return;
    SocialBranch._editingPost = p; SocialBranch._draftMedia = (p.media || []).slice();
    SocialBranch._goTab('compose');
    setTimeout(function() { SocialBranch._savePost('post'); }, 350);   // same real path as the Publish button (native → webhook)
  },

  _postRow: function(p) {
    var when = p.status === 'scheduled'
      ? 'Scheduled ' + SocialBranch._formatWhen(p.scheduledAt)
      : (p.postedAt ? 'Posted ' + SocialBranch._formatWhen(p.postedAt) : 'Draft');
    var statusBadge = SocialBranch._statusBadge(p.status);
    var nets = (p.networks || []).map(function(n) {
      var net = SocialBranch.NETWORKS.find(function(x){ return x.id === n; });
      return net ? '<span title="' + net.name + '" style="margin-right:4px;color:' + net.color + ';">' + SocialBranch._netIcon(net.icon, 12) + '</span>' : '';
    }).join('');
    var preview = (p.caption || '').substring(0, 80) + ((p.caption || '').length > 80 ? '…' : '');
    var thumb = SocialBranch._thumb((p.media || [])[0], 42) ? SocialBranch._thumb(p.media[0], 42) : '<div style="width:42px;height:42px;border-radius:6px;background:var(--bg);display:flex;align-items:center;justify-content:center;color:var(--text-light);"><i data-lucide="file-text" style="width:18px;height:18px;"></i></div>';
    return '<div onclick="SocialBranch._editPost(\'' + p.id + '\')" style="display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--border);cursor:pointer;">'
      + thumb
      + '<div style="flex:1;min-width:0;">'
      + '<div style="font-size:13px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + UI.esc(preview || '(no caption)') + '</div>'
      + '<div style="font-size:11px;color:var(--text-light);margin-top:2px;">' + when + '</div>'
      + '</div>'
      + '<div style="font-size:14px;">' + nets + '</div>'
      + statusBadge
      + '</div>';
  },

  _statusBadge: function(status) {
    var map = {
      draft:     { bg:'#f3f4f6', color:'#6b7280', label:'Draft' },
      approved:  { bg:'#dcfce7', color:'#166534', label:'Approved \u00b7 ready to post' },
      scheduled: { bg:'#dbeafe', color:'#1e40af', label:'Queued' },
      posting:   { bg:'#fef3c7', color:'#92400e', label:'Posting…' },
      posted:    { bg:'#dcfce7', color:'#166534', label:'Posted' },
      failed:    { bg:'#fee2e2', color:'#991b1b', label:'Failed' }
    };
    var s = map[status] || map.draft;
    return '<span style="background:' + s.bg + ';color:' + s.color + ';font-size:10px;font-weight:700;padding:3px 8px;border-radius:10px;text-transform:uppercase;letter-spacing:.3px;">' + s.label + '</span>';
  },

  _formatWhen: function(iso) {
    if (!iso) return '';
    var d = new Date(iso), now = new Date();
    var diffMin = Math.round((d - now) / 60000);
    if (Math.abs(diffMin) < 60) return (diffMin < 0 ? Math.abs(diffMin) + 'm ago' : 'in ' + diffMin + 'm');
    var sameDay = d.toDateString() === now.toDateString();
    var opts = sameDay ? { hour:'numeric', minute:'2-digit' } : { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' };
    return d.toLocaleString('en-US', opts);
  },

  // ─────────────────────────────────────────────────────────
  // COMPOSE
  // ─────────────────────────────────────────────────────────
  // v1228: Compose rebuilt (Doug, Sept 20 2026: "make the page look just like it would for the social sites").
  // Phone-first single column: networks → caption → media → REAL previews (Instagram / Facebook / Google cards,
  // same mock styling as Social HQ) → schedule → actions. Desktop: editor left, sticky previews right.
  _previewNet: 'instagram',
  _MOCK_CSS: '.sb-mock{max-width:470px;margin:0 auto}'
    + '.sb-mock .ptabs{display:flex;gap:6px;margin:0 0 12px}.sb-mock .ptabs button{flex:1;border:1px solid var(--border);background:var(--white);border-radius:999px;padding:8px 0;font-weight:600;font-size:13px;color:var(--text-light);cursor:pointer}.sb-mock .ptabs button.on{background:var(--text);color:var(--white);border-color:var(--text)}'
    + '.sb-mock .ig{background:#fff;border:1px solid #dbdbdb;border-radius:8px;overflow:hidden;color:#262626}.sb-mock .ig .hd{display:flex;align-items:center;gap:10px;padding:10px 12px}.sb-mock .av{width:32px;height:32px;border-radius:50%;background:#fff;border:1px solid #ddd;object-fit:contain;padding:2px}.sb-mock .ig .un{font-weight:600;font-size:14px}.sb-mock .ig .dots{margin-left:auto;font-weight:700}'
    + '.sb-mock .ph{display:block;width:100%;aspect-ratio:1/1;object-fit:cover;background:#eee}.sb-mock .ph.empty{display:flex;align-items:center;justify-content:center;color:#9a9a9a;font-size:13px}'
    + '.sb-mock .ig .acts{padding:8px 12px 0;font-size:20px;letter-spacing:8px}.sb-mock .ig .likes{padding:6px 12px 0;font-size:14px;font-weight:600}.sb-mock .ig .cap{padding:4px 12px 12px;font-size:14px;white-space:pre-wrap;word-break:break-word}.sb-mock .ig .cap b{font-weight:600}.sb-mock .ig .when{padding:0 12px 12px;font-size:11px;color:#8e8e8e;text-transform:uppercase}'
    + '.sb-mock .fb{background:#fff;border-radius:10px;box-shadow:0 1px 2px rgba(0,0,0,.15);overflow:hidden;color:#050505}.sb-mock .fb .hd{display:flex;align-items:center;gap:10px;padding:12px}.sb-mock .fb .av{width:40px;height:40px;padding:3px}.sb-mock .fb .pg{font-weight:600;font-size:15px}.sb-mock .fb .meta{font-size:12px;color:#65676b}.sb-mock .fb .txt{padding:0 12px 10px;font-size:15px;white-space:pre-wrap;word-break:break-word}.sb-mock .fb .ph{aspect-ratio:auto;max-height:520px}.sb-mock .fb .bar{display:flex;justify-content:space-around;border-top:1px solid #e4e6eb;padding:8px 0;font-size:14px;color:#65676b;font-weight:600}'
    + '.sb-mock .gb{background:#fff;border:1px solid #dadce0;border-radius:12px;overflow:hidden}.sb-mock .gb .ph{aspect-ratio:4/3}.sb-mock .gb .in{padding:12px}.sb-mock .gb .nm{font-weight:600;font-size:15px;color:#202124}.sb-mock .gb .dt{font-size:12px;color:#5f6368;margin-bottom:6px}.sb-mock .gb .txt{font-size:14px;color:#3c4043;white-space:pre-wrap;word-break:break-word}.sb-mock .gb .cta{display:inline-block;margin-top:10px;color:#1a73e8;font-weight:600;font-size:14px}'
    + '.sb-mock video.ph{background:#000}.sb-mock .note{font-size:11px;color:var(--text-light);margin-top:8px;line-height:1.5}'
    + '.sb-netchip{display:inline-flex;align-items:center;gap:8px;padding:10px 14px;border-radius:999px;border:2px solid var(--border);background:var(--white);font-size:14px;font-weight:600;cursor:pointer;user-select:none}.sb-netchip input{margin:0;width:16px;height:16px}.sb-netchip.on{border-color:var(--net)}.sb-netchip.off{opacity:.55;cursor:not-allowed}.sb-netchip small{font-weight:400;font-size:11px;color:var(--text-light)}'
    + '.sb-compose-grid{display:grid;grid-template-columns:1fr 470px;gap:16px;align-items:start}.sb-compose-grid .sb-side{position:sticky;top:12px}'
    + '#sb-walk{position:sticky;bottom:0;z-index:40;display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:14px;padding:10px 14px;background:var(--white);border:1px solid var(--border);border-radius:12px;box-shadow:0 -2px 12px rgba(0,0,0,.08)}#sb-walk button,#sb-walk span{white-space:nowrap}#sb-walk button{min-height:46px}@media(max-width:480px){#sb-walk{padding:8px 10px;gap:6px}#sb-walk button{padding:12px 11px !important;font-size:14px !important}}'
    + 'html.bm-bottom-nav #sb-walk{bottom:calc(66px + env(safe-area-inset-bottom,0px))}html.bm-bottom-nav:has(#sb-walk) #bm-fab{display:none !important}'
    + '@media(max-width:900px){.sb-compose-grid{grid-template-columns:1fr !important}.sb-compose-grid .sb-side{position:static}}',
  _ensureMockCss: function() {
    if (document.getElementById('sb-mock-css')) return;
    var st = document.createElement('style'); st.id = 'sb-mock-css'; st.textContent = SocialBranch._MOCK_CSS; document.head.appendChild(st);
  },
  _mockWhen: function(iso) {
    var d = iso ? new Date(iso) : new Date();
    try { return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); } catch (e) { return ''; }
  },
  _mockMedia: function(cls) {
    var m = (SocialBranch._draftMedia || [])[0];
    if (!m) return '<div class="ph empty ' + cls + '">Add a photo to see it here</div>';
    var isVid = SocialBranch._detectMediaType(m) === 'video';
    return isVid ? '<video class="ph ' + cls + '" src="' + UI.esc(SocialBranch._vidSrc(m)) + '" muted playsinline controls preload="metadata"></video>' : '<img class="ph ' + cls + '" src="' + UI.esc(m) + '" alt="">';
  },
  _renderMockPreview: function() {
    var ta = document.getElementById('sb-caption');
    var cap = ta ? ta.value : ((SocialBranch._editingPost || {}).caption || '');
    var sch = document.getElementById('sb-schedule'); var when = SocialBranch._mockWhen(sch && sch.value ? sch.value : '');
    var logo = 'apple-touch-icon.png';
    var net = SocialBranch._previewNet || 'instagram';
    var capHtml = UI.esc(cap || 'Your caption will appear here…');
    var tabs = '<div class="ptabs">'
      + ['instagram|Instagram', 'facebook|Facebook', 'gmb|Google'].map(function(x) { var id = x.split('|')[0], lab = x.split('|')[1]; return '<button type="button" class="' + (net === id ? 'on' : '') + '" onclick="SocialBranch._previewNet=\'' + id + '\';SocialBranch._updateMockPreview()">' + lab + '</button>'; }).join('')
      + '</div>';
    var card;
    if (net === 'facebook') {
      card = '<article class="fb"><div class="hd"><img class="av" src="' + logo + '" alt=""><div><div class="pg">Second Nature Tree, Peekskill NY</div><div class="meta">' + UI.esc(when) + ' · 🌐</div></div></div>'
        + '<div class="txt">' + capHtml + '</div>' + SocialBranch._mockMedia('') + '<div class="bar"><span>👍 Like</span><span>💬 Comment</span><span>↗ Share</span></div></article>'
        + '<div class="note">Facebook shows the full caption. Photos keep their shape; the first one is the cover.</div>';
    } else if (net === 'gmb') {
      var gcap = cap.replace(/#\w+/g, '').replace(/\n{3,}/g, '\n\n').trim();
      card = '<article class="gb">' + SocialBranch._mockMedia('') + '<div class="in"><div class="nm">Second Nature Tree LLC</div><div class="dt">' + UI.esc(when) + '</div><div class="txt">' + UI.esc(gcap || 'Your caption will appear here…') + '</div><span class="cta">Learn more</span></div></article>'
        + '<div class="note">Google Business: photo only (no video), hashtags are dropped, ~1,500 characters max, "Learn more" points to peekskilltree.com.</div>';
    } else {
      var first = cap.length > 125 ? UI.esc(cap.slice(0, 125)) + '… <span style="color:#8e8e8e">more</span>' : capHtml;
      card = '<article class="ig"><div class="hd"><img class="av" src="' + logo + '" alt=""><div class="un">secondnaturetree</div><div class="dots">···</div></div>'
        + SocialBranch._mockMedia('') + '<div class="acts">♡ ○ ▷</div><div class="likes">Liked by neighbors</div>'
        + '<div class="cap"><b>secondnaturetree</b> ' + first + '</div><div class="when">' + UI.esc(when) + '</div></article>'
        + '<div class="note">Instagram crops to a square and shows the first 125 characters before "more". Needs a photo or video.</div>';
    }
    return '<div class="sb-mock">' + tabs + card + '</div>';
  },
  _updateMockPreview: function() {
    var host = document.getElementById('sb-preview'); if (host) host.innerHTML = SocialBranch._renderMockPreview();
    SocialBranch._walkLabel();
  },
  // datetime-local boxes show and read LOCAL time. Filling them from toISOString() (UTC) moved a
  // post 4-5 hours later every time it was opened and saved.
  _localInput: function(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d.getTime())) return '';
    var z = function(n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) + 'T' + z(d.getHours()) + ':' + z(d.getMinutes());
  },
  _renderCompose: function() {
    SocialBranch._ensureMockCss();
    var draft = SocialBranch._editingPost || { id:'', caption:'', media:[], networks:[], scheduledAt:'', status:'draft' };
    var lbl = function(t) { return '<label style="display:block;font-size:12px;font-weight:700;color:var(--text-light);text-transform:uppercase;letter-spacing:.4px;margin-bottom:8px;">' + t + '</label>'; };
    SocialBranch._composeBase = null;
    var html = '<div class="sb-compose-grid" oninput="SocialBranch._walkLabel()" onchange="SocialBranch._walkLabel()">';

    // ── Left: editor ──
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:16px;">' + SocialBranch._mateSwitch(draft);

    // 1. Networks — big tappable chips; the three that post today first, the rest behind "More"
    var connected = SocialBranch._getConnectedNetworks();
    var draftMediaType = SocialBranch._detectBatchMediaType(draft.media || []);
    // Brand-new post: Facebook, Instagram and Google start checked. Saved posts keep their own choices.
    var isNewPost = !draft.id && !(draft.networks || []).length;
    var startOn = isNewPost ? ['facebook', 'instagram', 'gmb'] : (draft.networks || []);
    var chip = function(n) {
      var isConnected = connected.indexOf(n.id) >= 0;
      var checked = startOn.indexOf(n.id) >= 0;
      var compat = n.accepts === 'both' || draftMediaType === 'none' || n.accepts === draftMediaType;
      var disabled = !isConnected || !compat;
      var reason = !isConnected ? 'not connected' : (!compat ? (n.accepts === 'video' ? 'needs video' : 'photo only') : '');
      return '<label class="sb-netchip ' + (disabled ? 'off' : (checked ? 'on' : '')) + '" data-net="' + n.id + '" data-accepts="' + n.accepts + '" style="--net:' + n.color + '">'
        + '<input type="checkbox" value="' + n.id + '" ' + (checked && !disabled ? 'checked' : '') + ' ' + (disabled ? 'disabled' : '') + ' onchange="this.parentNode.classList.toggle(\'on\',this.checked)">'
        + SocialBranch._netIcon(n.icon, n.color) + ' ' + n.name + (reason ? ' <small>' + reason + '</small>' : '') + '</label>';
    };
    var primary = ['facebook', 'instagram', 'gmb'], more = [];
    html += lbl('Post to') + '<div id="sb-networks" style="display:flex;flex-wrap:wrap;gap:8px;">';
    SocialBranch.NETWORKS.forEach(function(n) { if (primary.indexOf(n.id) >= 0) html += chip(n); else more.push(chip(n)); });
    html += '<details style="width:100%;margin-top:2px;"><summary style="font-size:12px;color:var(--text-light);cursor:pointer;">More networks</summary><div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">' + more.join('') + '</div></details>'
      + '</div>'
      + '<div id="sb-media-type-hint" style="font-size:11px;color:var(--text-light);margin-top:6px;">' + (draftMediaType === 'video' ? 'Video attached — Google Business is excluded (photo only).' : (connected.length ? '' : 'Nothing connected yet — Accounts tab.')) + '</div>';

    // 2. Caption
    html += '<div style="margin-top:16px;">' + lbl('Caption')
      + '<textarea id="sb-caption" rows="6" placeholder="What happened on the job today?" style="width:100%;padding:12px;border:1px solid var(--border);border-radius:10px;font-size:16px;line-height:1.45;font-family:inherit;resize:vertical;box-sizing:border-box;background:var(--white);color:var(--text);">' + UI.esc(draft.caption || '') + '</textarea>'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;font-size:11px;color:var(--text-light);"><span>#PeekskillNY #TreeService go a long way on Instagram</span><span id="sb-charcount">0 / 2200</span></div></div>';

    // 3. Media
    html += '<div style="margin-top:16px;">' + lbl('Photos & video')
      + '<div id="sb-media-preview" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px;min-height:60px;"></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;">'
      +   '<button type="button" onclick="SocialBranch._pickFromMediaCenter()" style="background:var(--bg);border:1px dashed var(--border);padding:12px 14px;border-radius:10px;font-size:14px;cursor:pointer;">📷 Pick from Media Center</button>'
      +   '<label style="background:var(--bg);border:1px dashed var(--border);padding:12px 14px;border-radius:10px;font-size:14px;cursor:pointer;display:inline-block;">⬆️ Upload<input type="file" accept="image/*,video/*" multiple onchange="SocialBranch._uploadMedia(event)" style="display:none;"></label>'
      + '</div></div>';

    // 4. Preview on the phone goes right here (full width); on desktop the same block is the sticky right column
    html += '<div class="sb-preview-inline" style="margin-top:18px;">' + lbl('How it will look') + '<div id="sb-preview"></div></div>';

    // 5. Schedule + tools + actions
    html += '<div style="margin-top:16px;">' + lbl('When')
      + '<input type="datetime-local" id="sb-schedule" value="' + (draft.scheduledAt ? SocialBranch._localInput(draft.scheduledAt) : '') + '" onchange="SocialBranch._updateMockPreview()" style="padding:10px 12px;border:1px solid var(--border);border-radius:8px;font-size:15px;font-family:inherit;background:var(--white);color:var(--text);max-width:100%;">'
      + '<div style="font-size:11px;color:var(--text-light);margin-top:4px;">' + (draft.status === 'scheduled' ? 'It goes out at this time. Save keeps it scheduled.' : 'Pick a time, then Schedule. Nothing goes out before then.') + '</div></div>';
    var isSched = draft.status === 'scheduled';
    var hgroups = SocialBranch._getHashtagGroups();
    html += '<div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">'
      + '<button id="sb-ai-btn" type="button" onclick="SocialBranch._aiCaption()" style="background:var(--white);border:1px solid var(--border);padding:8px 14px;border-radius:8px;font-size:13px;cursor:pointer;">✨ AI caption</button>'
      + '<button type="button" onclick="SocialBranch._saveToContentLib()" style="background:var(--white);border:1px solid var(--border);padding:8px 14px;border-radius:8px;font-size:13px;cursor:pointer;">Save to library</button>'
      + (hgroups.length ? hgroups.map(function(g, gi){ return '<button type="button" onclick="SocialBranch._insertHashtagGroup(\'' + g.id + '\')" title="Insert ' + UI.esc(g.tags) + '" style="background:var(--bg);border:1px solid var(--border);padding:6px 10px;border-radius:14px;font-size:12px;cursor:pointer;' + (gi === 0 ? 'border-color:var(--green-dark);color:var(--green-dark);font-weight:700;' : '') + '">' + (gi === 0 ? '\u2728 Suggested \u00b7 ' : '#') + UI.esc(g.name) + '</button>'; }).join('') : '')
      + '<button type="button" onclick="SocialBranch._createHashtagGroup()" style="background:none;border:1px dashed var(--border);padding:6px 10px;border-radius:14px;font-size:12px;cursor:pointer;color:var(--text-light);">+ hashtag set</button>'
      + '</div>';
    html += '<div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap;">'
      + '<button onclick="SocialBranch._savePost(\'post\')" class="btn btn-primary" style="font-size:15px;padding:12px 18px;">' + (isSched ? 'Save' : 'Schedule') + '</button>'
      + '<button onclick="SocialBranch._savePost(\'draft\')" style="background:var(--white);border:1px solid var(--border);padding:12px 16px;border-radius:8px;font-size:15px;cursor:pointer;">' + (isSched ? 'Take off schedule' : 'Save draft') + '</button>'
      + (isSched ? '' : '<button onclick="SocialBranch._savePost(\'now\')" style="background:var(--white);border:1px solid var(--border);padding:12px 16px;border-radius:8px;font-size:15px;cursor:pointer;">Post now</button>')
      + '<button onclick="SocialBranch._clearDraft()" style="background:none;border:none;color:var(--text-light);padding:12px;cursor:pointer;font-size:13px;">Cancel</button>'
      + '</div>';
    html += '</div>';

    // ── Right: sticky preview holder (desktop). The inline preview moves here at wide widths via JS below. ──
    html += '<div class="sb-side"><div id="sb-preview-side" style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:16px;display:none;">' + lbl('How it will look') + '<div id="sb-preview-side-host"></div></div></div>';
    html += '</div>' + SocialBranch._walkBar();

    setTimeout(function() {
      var ta = document.getElementById('sb-caption'), cc = document.getElementById('sb-charcount');
      if (ta) { var upd = function() { if (cc) cc.textContent = ta.value.length + ' / 2200'; SocialBranch._updateMockPreview(); }; ta.addEventListener('input', upd); upd(); }
      SocialBranch._renderMediaPreview(draft.media || []);
      SocialBranch._composeBase = SocialBranch._composeState();
      // Wide screens: move the preview into the sticky right column
      var place = function() {
        var pv = document.getElementById('sb-preview'), side = document.getElementById('sb-preview-side'), host = document.getElementById('sb-preview-side-host'), inl = document.querySelector('.sb-preview-inline');
        if (!pv || !side || !host || !inl) return;
        if (window.innerWidth > 900) { if (pv.parentNode !== host) host.appendChild(pv); side.style.display = ''; inl.style.display = 'none'; }
        else { if (pv.parentNode !== inl) inl.appendChild(pv); side.style.display = 'none'; inl.style.display = ''; }
      };
      place(); window.addEventListener('resize', place);
    }, 50);
    return html;
  },

  _renderMediaPreview: function(media) {
    var host = document.getElementById('sb-media-preview');
    if (!host) return;
    SocialBranch._draftMedia = media.slice();
    setTimeout(SocialBranch._updateMockPreview, 0);
    if (media.length === 0) { host.innerHTML = '<div style="color:var(--text-light);font-size:12px;padding:12px;">No media attached yet.</div>'; return; }
    host.innerHTML = media.map(function(src, i) {
      var type = SocialBranch._detectMediaType(src);
      var preview = type === 'video'
        ? '<video src="' + UI.esc(SocialBranch._vidSrc(src)) + '" data-src="' + UI.esc(src) + '" onclick="SocialBranch._playClip(this.dataset.src)" style="width:100%;height:100%;object-fit:cover;cursor:pointer;" muted playsinline preload="metadata"></video><div style="position:absolute;left:4px;bottom:4px;background:rgba(0,0,0,.7);color:#fff;font-size:10px;padding:1px 5px;border-radius:3px;letter-spacing:.5px;font-weight:700;">VIDEO</div>'
        : '<img src="' + UI.esc(src) + '" style="width:100%;height:100%;object-fit:cover;">';
      var canEdit = type === 'video' && typeof VideoEdit !== 'undefined';
      return '<div style="width:96px;"><div style="position:relative;width:96px;height:96px;border-radius:8px;overflow:hidden;background:var(--bg);">'
        + preview
        + '<button onclick="SocialBranch._removeMedia(' + i + ')" style="position:absolute;top:2px;right:2px;background:rgba(0,0,0,.6);color:#fff;border:none;width:20px;height:20px;border-radius:50%;cursor:pointer;font-size:12px;line-height:1;">×</button>'
        + '</div>' + (canEdit ? '<button type="button" onclick="SocialBranch._editVideo(' + i + ')" class="btn btn-primary" style="width:96px;margin-top:6px;padding:9px 0;font-size:13px;">✂️ Edit video</button>' : '') + '</div>';
    }).join('');
    // Update network compat in place (don't full-page-reload or we lose caption scroll/cursor)
    if (document.getElementById('sb-networks') && SocialBranch._tab === 'compose') {
      var mediaType = SocialBranch._detectBatchMediaType(media);
      document.querySelectorAll('#sb-networks label[data-net]').forEach(function(lbl) {
        var accepts = lbl.getAttribute('data-accepts') || 'both';
        var compat = accepts === 'both' || mediaType === 'none' || accepts === mediaType;
        var cb = lbl.querySelector('input[type="checkbox"]');
        var isConnected = SocialBranch._getConnectedNetworks().indexOf(lbl.getAttribute('data-net')) >= 0;
        var disabled = !isConnected || !compat;
        if (cb) { cb.disabled = disabled; if (disabled) cb.checked = false; lbl.classList.toggle('on', cb.checked); }
        lbl.style.opacity = disabled ? 0.45 : 1;
        lbl.style.cursor = disabled ? 'not-allowed' : 'pointer';
      });
      var hint = document.getElementById('sb-media-type-hint');
      if (hint) hint.textContent = mediaType === 'video' ? 'Video detected — GMB excluded (no video support).' : mediaType === 'image' ? 'Photo detected — YouTube/TikTok hidden.' : 'Attach media to enable more networks.';
    }
  },

  // v1287: mini video editor. The clip list (source, start, end, sound) is kept with the post in results.edits,
  // keyed by the finished video's link, so opening it again gives the separate clips back.
  _edits: {},
  _editVideo: function(i) {
    var url = (SocialBranch._draftMedia || [])[i]; if (!url) return;
    var ep = SocialBranch._editingPost || {};
    var saved = SocialBranch._edits[url] || (ep.results && ep.results.edits && ep.results.edits[url]);
    var clips = (saved && saved.length) ? saved : [{ src: url }];
    if (!saved && /^data:/i.test(url)) {
      var m = /^data:([^;,]+)[^,]*;base64,(.+)$/.exec(url), bin = atob(m[2]), b = new Uint8Array(bin.length);
      for (var j = 0; j < bin.length; j++) b[j] = bin.charCodeAt(j);
      var f = new Blob([b], { type: m[1] });
      clips = [{ src: URL.createObjectURL(f), file: f }];
    }
    VideoEdit.open({ clips: clips, onSave: function(blob, list) {
      return new Promise(function(ok, no) { var r = new FileReader(); r.onload = function() { ok(r.result); }; r.onerror = function() { no(new Error('read failed')); }; r.readAsDataURL(blob); })
        .then(function(d) { return SocialBranch._uploadMediaToPublicUrls([d]); })
        .then(function(u) {
          var out = u[0], at = (SocialBranch._draftMedia || []).indexOf(url);
          if (at < 0) throw new Error('the post was closed');
          if (list.every(function(c) { return /^https?:/i.test(c.src); })) SocialBranch._edits[out] = list.map(function(c) { return { src: c.src, in: c.in, out: c.out, mute: c.mute }; });
          var media = SocialBranch._draftMedia.slice(); media[at] = out;
          // A post that is already saved gets the new video right away, so a scheduled one can't go out with the old cut.
          var p = ep.id ? SocialBranch._getPosts().find(function(x) { return x.id === ep.id; }) : null, msg = 'Video saved.';
          if (p && (p.status === 'draft' || p.status === 'approved' || p.status === 'scheduled')) {
            p = Object.assign({}, p, { media: media }); SocialBranch._keepEdits(p);
            SocialBranch._upsertPost(p); ep.results = p.results; ep.media = media;
            if (p.status === 'scheduled') msg = 'Video saved. It still goes out ' + SocialBranch._formatWhen(p.scheduledAt) + '.';
          } else if (p) msg = 'Saved, but this post already went out with the earlier video.';
          SocialBranch._renderMediaPreview(media);
          UI.toast(msg, 'success');
        });
    } });
  },
  _keepEdits: function(post) {
    var old = (post.results && post.results.edits) || {}, keep = {};
    (post.media || []).forEach(function(u) { var e = SocialBranch._edits[u] || old[u]; if (e) keep[u] = e; });
    if (Object.keys(keep).length) post.results = Object.assign({}, post.results, { edits: keep });
    else if (post.results && post.results.edits) { post.results = Object.assign({}, post.results); delete post.results.edits; }
  },

  _removeMedia: function(i) {
    SocialBranch._draftMedia.splice(i, 1);
    SocialBranch._renderMediaPreview(SocialBranch._draftMedia);
  },

  _uploadMedia: function(e) {
    var files = e.target.files; if (!files || !files.length) return;
    var existing = SocialBranch._draftMedia || [];
    Array.prototype.forEach.call(files, function(f) {
      var reader = new FileReader();
      reader.onload = function(evt) {
        existing.push(evt.target.result);
        SocialBranch._renderMediaPreview(existing);
      };
      reader.readAsDataURL(f);
    });
  },

  _pickFromMediaCenter: function() {
    // Pull from Media Center's stored photos
    var photos = [];
    try { photos = JSON.parse(localStorage.getItem('bm-media-library') || '[]'); } catch(e) {}
    if (photos.length === 0) { UI.toast('Media Center is empty — upload photos there first', 'warn'); return; }
    var overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;';
    var box = document.createElement('div');
    box.style.cssText = 'background:var(--white);border-radius:12px;max-width:640px;width:100%;max-height:80vh;overflow:auto;padding:20px;';
    var grid = photos.map(function(p, i) {
      var src = p.url || p.data || p;
      return '<div onclick="SocialBranch._addMediaFromLib(' + i + ');event.currentTarget.style.outline=\'3px solid var(--green-dark)\';" style="cursor:pointer;aspect-ratio:1;border-radius:6px;overflow:hidden;background:var(--bg);"><img src="' + UI.esc(src) + '" style="width:100%;height:100%;object-fit:cover;"></div>';
    }).join('');
    box.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;"><h3 style="margin:0;">Pick photos</h3><button onclick="this.closest(\'.sb-modal\').remove()" style="background:none;border:none;font-size:24px;cursor:pointer;">×</button></div>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;">' + grid + '</div>'
      + '<div style="margin-top:14px;text-align:right;"><button onclick="this.closest(\'.sb-modal\').remove()" class="btn btn-primary">Done</button></div>';
    overlay.className = 'sb-modal';
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    SocialBranch._libPhotos = photos;
  },

  _addMediaFromLib: function(i) {
    var p = (SocialBranch._libPhotos || [])[i]; if (!p) return;
    var src = p.url || p.data || p;
    var existing = SocialBranch._draftMedia || [];
    if (existing.indexOf(src) < 0) existing.push(src);
    SocialBranch._renderMediaPreview(existing);
  },

  // stay: save only and let the caller decide what to show next. Returns false when nothing was saved.
  _savePost: function(action, stay) {
    var caption = (document.getElementById('sb-caption') || {}).value || '';
    var schedule = (document.getElementById('sb-schedule') || {}).value || '';
    var networkInputs = document.querySelectorAll('#sb-networks input[type="checkbox"]:checked');
    var networks = Array.prototype.map.call(networkInputs, function(i) { return i.value; });

    if (action !== 'draft' && !networks.length) { UI.toast('Pick at least one network', 'error'); return false; }
    if (action !== 'draft' && !caption && !(SocialBranch._draftMedia || []).length) { UI.toast('Add a caption or media', 'error'); return false; }

    // v1290: only "Post now" sends right away, and it asks first. Saving or scheduling never does.
    if (action === 'post' && !(schedule && +new Date(schedule) > Date.now())) { UI.toast('Pick a time that is still ahead.', 'error'); return false; }
    if (action === 'now' && !confirm('Post this right now?')) return false;

    var post = SocialBranch._editingPost || {};
    // It went out while this page was open: saving now would put it back in line and post it twice.
    var stored = post.id && post.status === 'scheduled' ? SocialBranch._getPosts().find(function(x) { return x.id === post.id; }) : null;
    if (stored && /^(posting|posted)$/.test(stored.status)) { UI.toast('This post already went out, so the change was not saved.', 'error'); return false; }
    var mate = post.id && post.status === 'scheduled' ? SocialBranch._mate(post) : null;
    post.id = post.id || ('sbp_' + Date.now() + '_' + Math.random().toString(36).slice(2,8));
    post.caption = caption;
    post.media = (SocialBranch._draftMedia || []).slice();
    post.networks = networks;
    post.scheduledAt = schedule && action !== 'now' ? new Date(schedule).toISOString() : '';
    post.createdAt = post.createdAt || new Date().toISOString();
    SocialBranch._keepEdits(post);

    if (action === 'draft') {
      post.status = (post.status === 'approved') ? 'approved' : 'draft';   // v1232: editing never un-approves a day
    } else if (action === 'post') {
      post.status = 'scheduled';
    } else {
      post.status = 'posting';
    }

    SocialBranch._upsertPost(post);
    var moved = mate && post.status === 'scheduled' && SocialBranch._minute(mate) !== SocialBranch._minute(post) && SocialBranch._moveMate(mate, post.scheduledAt);
    SocialBranch._editingPost = null;
    SocialBranch._draftMedia = [];

    if (post.status === 'posting') {
      SocialBranch._publishNow(post);
    } else {
      UI.toast(post.status === 'scheduled' ? (moved ? 'Saved. Both posts moved together.' : 'Saved. It stays scheduled.') : 'Draft saved.');
      if (!stay) SocialBranch._goTab(post.status === 'scheduled' ? 'calendar' : (post.status === 'draft' ? 'drafts' : 'dashboard'));
    }
  },

  _clearDraft: function() {
    SocialBranch._editingPost = null;
    SocialBranch._draftMedia = [];
    SocialBranch._goTab('calendar');
  },

  // v1290: step through posts one at a time (Doug, Dec 19 2026). The order is fixed when a post is opened:
  // scheduled posts by date, drafts as the Drafts tab lists them, sent posts by date. A pair counts once.
  _walk: [],
  _walkIds: function(p) {
    var draft = function(x) { return x.status === 'draft' || x.status === 'approved'; };
    var t = function(v) { return v ? +new Date(v) : 0; };
    var all = SocialBranch._getPosts(), list;
    if (draft(p)) list = all.filter(draft).sort(function(a, b) { return t(b.updatedAt || b.createdAt) - t(a.updatedAt || a.createdAt); });
    else {
      var same = p.status === 'scheduled' ? function(x) { return x.status === 'scheduled' && x.scheduledAt; } : function(x) { return (x.status === 'posted' || x.status === 'failed') && (x.scheduledAt || x.postedAt); };
      list = SocialBranch._pairUp(all.filter(same).sort(function(a, b) { return t(a.scheduledAt || a.postedAt) - t(b.scheduledAt || b.postedAt); })).map(function(x) { return x.p; });
    }
    return list.map(function(x) { return x.id; });
  },
  _walkAt: function() {
    var p = SocialBranch._editingPost, w = SocialBranch._walk;
    if (!p || !p.id) return -1;
    var i = w.indexOf(p.id);
    if (i < 0) { var m = SocialBranch._mate(p); i = m ? w.indexOf(m.id) : -1; }
    return i;
  },
  _walkBar: function() {
    var i = SocialBranch._walkAt(), n = SocialBranch._walk.length;
    if (i < 0 || n < 2) return '';
    var btn = function(id, d, off, main, t) { return '<button type="button" id="' + id + '" onclick="SocialBranch._stepPost(' + d + ')"' + (off ? ' disabled' : '') + ' style="padding:12px 16px;border-radius:8px;font-size:15px;font-weight:700;border:1px solid ' + (main ? 'var(--green-dark)' : 'var(--border)') + ';background:' + (main ? 'var(--green-dark)' : 'var(--white)') + ';color:' + (main ? '#fff' : 'var(--text)') + ';cursor:' + (off ? 'default' : 'pointer') + ';opacity:' + (off ? '.4' : '1') + ';">' + t + '</button>'; };
    return '<div id="sb-walk">' + btn('sb-prev', -1, i === 0, false, '\u2190 Previous')
      + '<span style="font-size:13px;color:var(--text-light);font-weight:600;">' + (i + 1) + ' of ' + n + '</span>'
      + btn('sb-next', 1, i === n - 1, true, 'Next \u2192') + '</div>';
  },
  _canSaveStep: function() { return /^(scheduled|draft|approved)$/.test((SocialBranch._editingPost || {}).status || ''); },
  _walkLabel: function() {
    var b = document.getElementById('sb-next'); if (!b) return;
    var last = SocialBranch._walkAt() === SocialBranch._walk.length - 1;
    var save = SocialBranch._canSaveStep() && SocialBranch._composeChanged();
    b.textContent = save ? (last ? 'Save' : 'Save and next \u2192') : 'Next \u2192';
    b.disabled = last && !save; b.style.opacity = b.disabled ? '.4' : '1'; b.style.cursor = b.disabled ? 'default' : 'pointer';
  },
  _stepPost: function(dir) {
    var to = SocialBranch._walk[SocialBranch._walkAt() + dir], p = SocialBranch._editingPost;
    if (!p) return;
    if (SocialBranch._composeChanged()) {
      if (dir > 0 && SocialBranch._canSaveStep()) {
        if (SocialBranch._savePost(p.status === 'scheduled' ? 'post' : 'draft', true) === false) return;
        if (!to) to = p.id;
      } else if (!confirm('Your changes to this post are not saved. Leave it and lose them?')) return;
    }
    if (to) SocialBranch._editPost(to, true);
  },

  _editPost: function(id, keepWalk) {
    var p = SocialBranch._getPosts().find(function(x){ return x.id === id; });
    if (!p) return;
    if (!keepWalk) SocialBranch._walk = SocialBranch._walkIds(p);
    SocialBranch._editingPost = Object.assign({}, p);
    SocialBranch._draftMedia = (p.media || []).slice();
    if (SocialBranch._isGoogleOnly(p)) SocialBranch._previewNet = 'gmb';
    else if (SocialBranch._previewNet === 'gmb' && (p.networks || []).indexOf('gmb') < 0) SocialBranch._previewNet = 'instagram';
    SocialBranch._goTab('compose');
  },
  // Switch between the two halves of a pair; ask first if there are changes that were not saved.
  _composeState: function() {
    var c = document.getElementById('sb-caption'), w = document.getElementById('sb-schedule');
    if (!c) return null;
    var on = Array.prototype.map.call(document.querySelectorAll('#sb-networks input[type="checkbox"]:checked'), function(i) { return i.value; }).sort();
    return JSON.stringify([c.value, w ? w.value : '', on, SocialBranch._draftMedia || []]);
  },
  _composeBase: null,   // the page as it was when the post opened
  _composeChanged: function() {
    var now = SocialBranch._composeState();
    return !!SocialBranch._composeBase && !!now && now !== SocialBranch._composeBase;
  },
  _switchMate: function(id) {
    if (SocialBranch._composeChanged() && !confirm('Your changes to this post are not saved. Switch anyway and lose them?')) return;
    SocialBranch._editPost(id, true);
  },
  _mateSwitch: function(draft) {
    var m = draft.id ? SocialBranch._mate(draft) : null;
    if (!m) return '';
    var g = SocialBranch._isGoogleOnly(draft), other = g ? m : draft;
    var names = (other.networks || []).map(function(id) { var n = SocialBranch.NETWORKS.find(function(x) { return x.id === id; }); return n ? n.name : id; }).join(' + ');
    var btn = function(p, on, t) { return '<button type="button"' + (on ? ' aria-pressed="true"' : ' aria-pressed="false" onclick="SocialBranch._switchMate(\'' + p.id + '\')"') + ' style="flex:1;padding:10px 12px;border:none;font-size:14px;font-weight:700;cursor:' + (on ? 'default' : 'pointer') + ';background:' + (on ? 'var(--green-dark)' : 'var(--white)') + ';color:' + (on ? '#fff' : 'var(--text)') + ';">' + t + '</button>'; };
    return '<div style="margin-bottom:16px;"><div id="sb-mate" style="display:flex;border:1px solid var(--border);border-radius:10px;overflow:hidden;">'
      + btn(other, !g, UI.esc(names)) + btn(g ? draft : m, g, 'Google') + '</div>'
      + '<div style="font-size:12px;color:var(--text-light);margin-top:6px;">These go out together. Change the time on one and the other moves too.</div></div>';
  },

  // ─────────────────────────────────────────────────────────
  // PUBLISH — routes per network to the right backend
  // ─────────────────────────────────────────────────────────
  // Nov 14 2026: Google Business Profile rejects posts whose text contains a phone
  // number (posts content policy: use the Call button instead). Google gets the
  // caption with phone numbers removed; Facebook/Instagram keep the full caption.
  _gbpCaption: function(c) { return String(c || '').replace(/\s*(?:[·•|,–-]|\bor\b)?\s*\(?\d{3}\)?[ .-]?\d{3}[ .-]\d{4}/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1500); },

  _publishNow: function(post) {
    var webhook = SocialBranch._webhook();

    // Instagram/GMB/Meta APIs require PUBLIC image URLs, not base64. Upload any
    // data-URL media to Supabase Storage → public URL → send that to webhook.
    SocialBranch._uploadMediaToPublicUrls(post.media || []).then(function(publicMedia) {
      var mediaType = SocialBranch._detectBatchMediaType(publicMedia);
      var payload = {
        id: post.id,
        caption: post.caption,
        gbpCaption: SocialBranch._gbpCaption(post.caption),
        imageUrl: mediaType === 'image' ? (publicMedia[0] || '') : '',
        videoUrl: mediaType === 'video' ? (publicMedia[0] || '') : '',
        mediaUrl: publicMedia[0] || '',
        mediaType: mediaType,
        media: publicMedia,
        platforms: post.networks,
        scheduledAt: post.scheduledAt || '',
        // YouTube-specific: first 100 chars of caption as title
        youtubeTitle: (post.caption || '').substring(0, 100)
      };

      // v1221: native connections first (Facebook / Instagram / Google Business).
      var nativeNow = SocialBranch._nativeStatus();
      var nativeNets = (post.networks || []).filter(function(n) { return !!nativeNow[n]; });
      var tid = (typeof DB !== 'undefined' && DB.getTenantId) ? DB.getTenantId() : null;
      if (nativeNets.length && tid) {
        fetch(SocialBranch._SOCIAL_FN + '/social-publish', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tenant: tid, post: { id: post.id, caption: post.caption, networks: post.networks, media_urls: publicMedia, scheduled_at: post.scheduledAt || null } })
        }).then(function(r) { return r.json(); }).then(function(j) {
          var res = (j && j.results) || {};
          var okList = Object.keys(res).filter(function(k){ return res[k].ok; });
          var badList = Object.keys(res).filter(function(k){ return !res[k].ok; });
          post.status = okList.length ? 'posted' : 'failed';
          post.postedAt = okList.length ? new Date().toISOString() : '';
          post.results = { backend: 'native', results: res, unhandled: j.unhandled || [], publicMedia: publicMedia };
          post.media = publicMedia;
          SocialBranch._upsertPost(post);
          var msg = okList.length ? ('Posted to ' + okList.join(', ')) : 'Post failed';
          if (badList.length) msg += ' — ' + badList.map(function(k){ return k + ': ' + (res[k].error || 'failed'); }).join('; ');
          UI.toast(msg, okList.length && !badList.length ? 'success' : (okList.length ? 'warn' : 'error'));
          // Anything not natively connected still goes to the webhook if one exists.
          var rest = (j.unhandled || []).filter(function(n){ return n !== 'test'; });
          if (rest.length && webhook) {
            var p2 = Object.assign({}, payload, { platforms: rest });
            fetch(webhook, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(p2) }).catch(function(){});
          }
          SocialBranch._goTab('dashboard');
        }).catch(function(e) {
          post.status = 'failed';
          post.results = { error: String(e.message || e), backend: 'native' };
          SocialBranch._upsertPost(post);
          UI.toast('Network error publishing.', 'error');
          SocialBranch._goTab('dashboard');
        });
        return;
      }

      if (webhook) {
        fetch(webhook, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) })
          .then(function(r) {
            post.status = r.ok ? 'posted' : 'failed';
            post.postedAt = new Date().toISOString();
            post.results = { httpStatus: r.status, backend: 'webhook', publicMedia: publicMedia };
            SocialBranch._upsertPost(post);
            UI.toast(r.ok ? 'Post sent.' : 'Post failed — check webhook.', r.ok ? 'success' : 'error');
            SocialBranch._goTab('dashboard');
          })
          .catch(function(e) {
            post.status = 'failed';
            post.results = { error: String(e.message || e), backend: 'webhook' };
            SocialBranch._upsertPost(post);
            UI.toast('Network error.', 'error');
            SocialBranch._goTab('dashboard');
          });
        return;
      }

      // No webhook, no direct APIs yet — save as draft
      post.status = 'draft';
      post.results = { note: 'No backend configured. Connect a webhook in Accounts or wait for direct APIs.' };
      SocialBranch._upsertPost(post);
      UI.toast('Saved as draft — connect a backend in Accounts tab.', 'warn');
      SocialBranch._goTab('accounts');
    }).catch(function(err) {
      post.status = 'failed';
      post.results = { error: 'Media upload failed: ' + String(err.message || err) };
      SocialBranch._upsertPost(post);
      UI.toast('Couldn\'t upload media: ' + String(err.message || err), 'error');
      SocialBranch._goTab('dashboard');
    });
  },

  // Upload any base64/data-URL media to Supabase Storage and return an array
  // of public URLs. If an item is already a public URL, pass it through.
  _uploadMediaToPublicUrls: function(media) {
    if (!media || !media.length) return Promise.resolve([]);
    var url = localStorage.getItem('bm-supabase-url') || '';
    var key = localStorage.getItem('bm-supabase-key') || '';
    if (!url || !key) return Promise.reject(new Error('Supabase not configured'));
    var bucket = 'social-media';
    return Promise.all(media.map(function(src, i) {
      // Already a public URL? pass through.
      if (/^https?:\/\//i.test(src)) return Promise.resolve(src);
      if (!/^data:/.test(src)) return Promise.reject(new Error('Unsupported media source at index ' + i));
      // Parse data URL
      var match = /^data:([^;]+);base64,(.+)$/.exec(src);
      if (!match) return Promise.reject(new Error('Bad data URL at index ' + i));
      var contentType = match[1];
      var b64 = match[2];
      var ext = (contentType.split('/')[1] || 'bin').replace(/\+.+$/, '');
      var filename = 'sb_' + Date.now() + '_' + Math.random().toString(36).slice(2,8) + '.' + ext;
      // Decode base64 to Blob
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
      var blob = new Blob([bytes], { type: contentType });
      var uploadUrl = url.replace(/\/$/, '') + '/storage/v1/object/' + bucket + '/' + filename;
      return fetch(uploadUrl, {
        method: 'POST',
        headers: { 'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': contentType, 'x-upsert': 'true' },
        body: blob
      }).then(function(r) {
        if (!r.ok) return r.text().then(function(t) { throw new Error('Upload ' + r.status + ': ' + t.slice(0,120)); });
        return url.replace(/\/$/, '') + '/storage/v1/object/public/' + bucket + '/' + filename;
      });
    }));
  },

  // ─────────────────────────────────────────────────────────
  // CALENDAR
  // ─────────────────────────────────────────────────────────
  _calView: 'month',   // 'month' | 'week' | 'day'
  _calOffset: 0,       // months (if month view), weeks (if week), days (if day)

  _CAL_CSS: '<style>.sb-cal7{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}'
    + '.sb-ct{border:1px solid var(--border);border-radius:6px;background:var(--white);margin-bottom:4px;overflow:hidden;cursor:pointer}'
    + '.sb-ct .th{display:block;width:100%;height:64px;object-fit:cover;background:#111;pointer-events:none}'
    + '.sb-ct .bd{padding:4px 6px}.sb-ct .tm{font-size:12px;font-weight:700;color:var(--text);white-space:nowrap}'
    + '.sb-ct .nt{display:flex;gap:3px;flex-wrap:wrap;margin:3px 0}.sb-ct .nt b{font-size:10px;line-height:1;color:#fff;border-radius:4px;padding:3px 5px}'
    + '.sb-ct .cp{font-size:11px;color:var(--text-light);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.sb-ct .st{font-size:10px;font-weight:700}'
    + '@media(max-width:700px){.sb-cal7{gap:2px}.sb-cal7 [data-day-key]{padding:3px !important}.sb-ct .th{height:38px}.sb-ct .bd{padding:2px 3px}.sb-ct .tm{font-size:10px;line-height:1.15;white-space:normal}.sb-ct .cp{display:none}.sb-ct .nt{gap:2px}.sb-ct .nt b{font-size:9px;padding:2px 3px}}</style>',
  _NET_SHORT: { gmb: 'G', facebook: 'FB', instagram: 'IG', youtube: 'YT', linkedin: 'IN', tiktok: 'TT', x: 'X' },
  // Calendar day in LOCAL time. toISOString() put evening posts on the next day.
  _dayKey: function(d) { return SocialBranch._localInput(d).slice(0, 10); },
  // v1289: a Google-only photo set for the same minute as a Facebook/Instagram post is the same content.
  // The calendar shows the two as one tile; opening it gives a switch between them, and they move together.
  _isGoogleOnly: function(p) { return (p.networks || []).join() === 'gmb'; },
  _minute: function(p) { var w = p.scheduledAt || p.postedAt; return w ? Math.floor(+new Date(w) / 60000) : 0; },
  _mate: function(p, posts) {
    var t = SocialBranch._minute(p), g = SocialBranch._isGoogleOnly(p);
    if (!t || !(p.networks || []).length) return null;
    var same = (posts || SocialBranch._getPosts()).filter(function(x) {
      return (x.networks || []).length && /^(scheduled|posting|posted|failed)$/.test(x.status) && SocialBranch._minute(x) === t;
    });
    var gs = same.filter(SocialBranch._isGoogleOnly), os = same.filter(function(x) { return x.networks.indexOf('gmb') < 0; });
    if (gs.length !== 1 || os.length !== 1) return null;   // only when it is clear which two belong together
    return g ? (gs[0].id === p.id ? os[0] : null) : (os[0].id === p.id ? gs[0] : null);
  },
  // List of { p, g }: g is the Google half, when there is one.
  _pairUp: function(list) {
    return list.map(function(p) {
      var m = SocialBranch._mate(p, list);
      return m && SocialBranch._isGoogleOnly(p) ? null : { p: p, g: m };
    }).filter(Boolean);
  },
  _moveMate: function(mate, iso) {
    if (!mate || mate.status !== 'scheduled' || !iso) return false;
    SocialBranch._upsertPost(Object.assign({}, mate, { scheduledAt: iso }));
    return true;
  },
  _calTile: function(pair) {
    var p = pair.p, g = pair.g, both = g ? [p, g] : [p];
    var when = p.scheduledAt || p.postedAt, m = (p.media || [])[0], th = '';
    if (m && /^https?:|^data:(image|video)/.test(m)) {
      th = SocialBranch._detectMediaType(m) === 'video'
        ? '<video class="th" src="' + UI.esc(SocialBranch._vidSrc(m)) + '" muted playsinline preload="metadata"></video>'
        : '<img class="th" src="' + UI.esc(m) + '" alt="" loading="lazy" draggable="false">';
    }
    var nets = (p.networks || []).concat(g ? g.networks : []).map(function(id) {
      var n = SocialBranch.NETWORKS.find(function(x) { return x.id === id; });
      return n ? '<b title="' + n.name + '" style="background:' + (id === 'gmb' ? '#8a5a12' : n.color) + '">' + SocialBranch._NET_SHORT[id] + '</b>' : '';
    }).join('');
    var has = function(s) { return both.some(function(x) { return x.status === s; }); };
    var st = has('failed') ? '<div class="st" style="color:#991b1b">' + (g && g.status === 'failed' && p.status !== 'failed' ? 'Google failed' : 'Failed') + '</div>' : (both.every(function(x) { return x.status === 'posted'; }) ? '<div class="st" style="color:#166534">Posted</div>' : '');
    return '<div class="sb-ct"' + (p.status === 'scheduled' ? ' data-post-id="' + UI.esc(p.id) + '"' : '') + ' onclick="SocialBranch._editPost(\'' + p.id + '\')" title="' + UI.esc((p.caption || '').slice(0, 120)) + '">'
      + th + '<div class="bd"><div class="tm">' + new Date(when).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) + '</div>'
      + '<div class="nt">' + nets + '</div>' + st + '<div class="cp">' + UI.esc((p.caption || '(no caption)').slice(0, 60)) + '</div></div></div>';
  },
  // One line: how far ahead the schedule runs. Red under 2 weeks (Doug wants to be told when content runs low).
  _aheadHtml: function(posts) {
    var now = Date.now(), last = 0;
    posts.forEach(function(p) { var t = p.status === 'scheduled' && p.scheduledAt ? +new Date(p.scheduledAt) : 0; if (t > last) last = t; });
    var low = last - now < 14 * 86400000;
    var day = new Date(last).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    var msg = last <= now ? 'Nothing is scheduled. New photos and videos are needed.'
      : (low ? 'Posts run out ' + day + '. New photos and videos are needed now.' : 'Posts are scheduled through ' + day + '.');
    return '<div style="border-radius:10px;padding:10px 14px;font-size:14px;font-weight:600;background:' + (low ? '#fee2e2;color:#991b1b' : 'var(--green-bg);color:var(--green-dark)') + ';">' + msg + '</div>';
  },

  _renderCalendar: function() {
    var allPosts = SocialBranch._getPosts();
    var posts = allPosts.filter(function(p) { return p.status === 'scheduled' || p.status === 'posted' || p.status === 'failed'; });
    // Unscheduled = drafts + scheduled-with-no-date + SP imports with no date
    var unscheduled = allPosts.filter(function(p) {
      if (p.status === 'draft' || p.status === 'approved') return true;
      if (p.status === 'scheduled' && !p.scheduledAt) return true;
      return false;
    });
    var view = SocialBranch._calView || 'month';
    var now = new Date();
    var dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

    // Stacked layout (v382): Unscheduled tray on top + calendar below.
    // Was 2-column (260px | 1fr) — too narrow for the tray, ate calendar width.
    var html = '<div style="display:flex;flex-direction:column;gap:12px;" class="sb-cal-grid">' + SocialBranch._CAL_CSS;

    html += SocialBranch._aheadHtml(posts);
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;">';
    html += '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:8px;">';
    html += '<div style="display:flex;align-items:center;gap:8px;">'
      +   '<button onclick="SocialBranch._calOffset--;loadPage(\'socialbranch\');" style="background:var(--white);border:1px solid var(--border);width:32px;height:32px;border-radius:6px;cursor:pointer;">&larr;</button>'
      +   '<button onclick="SocialBranch._calOffset=0;loadPage(\'socialbranch\');" style="background:var(--white);border:1px solid var(--border);padding:6px 12px;border-radius:6px;cursor:pointer;font-size:12px;">Today</button>'
      +   '<button onclick="SocialBranch._calOffset++;loadPage(\'socialbranch\');" style="background:var(--white);border:1px solid var(--border);width:32px;height:32px;border-radius:6px;cursor:pointer;">&rarr;</button>'
      + '</div>';
    // View toggle
    html += '<div style="display:flex;gap:0;border:1px solid var(--border);border-radius:6px;overflow:hidden;">'
      +   ['day','week','month'].map(function(v) {
            var active = view === v;
            return '<button onclick="SocialBranch._calView=\'' + v + '\';SocialBranch._calOffset=0;loadPage(\'socialbranch\');" style="background:' + (active ? 'var(--green-dark)' : 'var(--white)') + ';color:' + (active ? '#fff' : 'var(--text)') + ';border:none;padding:6px 14px;font-size:12px;font-weight:' + (active ? '700' : '500') + ';cursor:pointer;text-transform:capitalize;">' + v + '</button>';
          }).join('')
      + '</div>';
    html += '</div>'; // close toolbar row

    function dayPostsFor(dateObj) {
      var key = SocialBranch._dayKey(dateObj);
      return posts.filter(function(p) {
        var when = p.scheduledAt || p.postedAt;
        return when && SocialBranch._dayKey(new Date(when)) === key;
      }).sort(function(a, b) { return new Date(a.scheduledAt || a.postedAt) - new Date(b.scheduledAt || b.postedAt); });
    }
    function renderDayCellContent(list) {
      var max = view === 'week' ? 20 : 3, dayPosts = SocialBranch._pairUp(list);
      var out = dayPosts.slice(0, max).map(SocialBranch._calTile).join('');
      if (dayPosts.length > max) out += '<div style="font-size:11px;color:var(--text-light);">+' + (dayPosts.length - max) + ' more</div>';
      return out;
    }

    if (view === 'month') {
      var year = now.getFullYear(), month = now.getMonth() + SocialBranch._calOffset;
      var first = new Date(year, month, 1);
      var daysInMonth = new Date(year, month+1, 0).getDate();
      var startDay = first.getDay();
      var title = first.toLocaleString('en-US', { month:'long', year:'numeric' });
      html += '<h3 style="margin:0 0 10px;font-size:18px;">' + title + '</h3>';
      html += '<div class="sb-cal7" style="font-size:11px;font-weight:700;color:var(--text-light);text-transform:uppercase;margin-bottom:6px;">'
        + dayNames.map(function(d){ return '<div style="text-align:center;padding:6px 0;">'+d+'</div>'; }).join('')
        + '</div>';
      html += '<div class="sb-cal7">';
      for (var i = 0; i < startDay; i++) html += '<div></div>';
      for (var d = 1; d <= daysInMonth; d++) {
        var dayDate = new Date(first.getFullYear(), first.getMonth(), d);
        var isToday = dayDate.toDateString() === now.toDateString();
        var dayKey = SocialBranch._dayKey(dayDate);
        html += '<div data-day-key="' + dayKey + '" style="min-height:80px;padding:6px;border:1px solid ' + (isToday ? 'var(--green-dark)' : 'var(--border)') + ';border-radius:6px;background:' + (isToday ? 'var(--green-bg)' : 'var(--white)') + ';">'
          + '<div style="font-size:11px;font-weight:700;color:' + (isToday ? 'var(--green-dark)' : 'var(--text-light)') + ';margin-bottom:4px;">' + d + '</div>'
          + renderDayCellContent(dayPostsFor(dayDate))
          + '</div>';
      }
      html += '</div>';
    } else if (view === 'week') {
      // Find Sunday of the target week
      var base = new Date(now.getTime() + SocialBranch._calOffset * 7 * 86400000);
      var weekStart = new Date(base); weekStart.setDate(base.getDate() - base.getDay()); weekStart.setHours(0,0,0,0);
      var weekEnd = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 6);
      var title = weekStart.toLocaleDateString('en-US',{month:'short',day:'numeric'}) + ' – ' + weekEnd.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
      html += '<h3 style="margin:0 0 10px;font-size:18px;">Week of ' + title + '</h3>';
      html += '<div class="sb-cal7">';
      for (var wd = 0; wd < 7; wd++) {
        var dayDate = new Date(weekStart); dayDate.setDate(weekStart.getDate() + wd);
        var isToday = dayDate.toDateString() === now.toDateString();
        var dayKey = SocialBranch._dayKey(dayDate);
        html += '<div data-day-key="' + dayKey + '" style="min-height:260px;padding:8px;border:1px solid ' + (isToday ? 'var(--green-dark)' : 'var(--border)') + ';border-radius:8px;background:' + (isToday ? 'var(--green-bg)' : 'var(--white)') + ';">'
          + '<div style="font-size:11px;font-weight:700;color:' + (isToday ? 'var(--green-dark)' : 'var(--text-light)') + ';text-transform:uppercase;margin-bottom:4px;">' + dayNames[dayDate.getDay()] + ' ' + dayDate.getDate() + '</div>'
          + renderDayCellContent(dayPostsFor(dayDate))
          + '</div>';
      }
      html += '</div>';
    } else { // day
      var dayDate = new Date(now.getTime() + SocialBranch._calOffset * 86400000);
      var title = dayDate.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'});
      html += '<h3 style="margin:0 0 10px;font-size:18px;">' + title + '</h3>';
      var dp = SocialBranch._pairUp(dayPostsFor(dayDate));
      if (dp.length === 0) {
        html += '<div style="padding:40px;text-align:center;color:var(--text-light);font-size:14px;">No posts scheduled or published on this day.</div>';
      } else {
        dp.forEach(function(pair) {
          var p = pair.p, g = pair.g;
          var t = p.scheduledAt || p.postedAt;
          var timeLabel = t ? new Date(t).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}) : '';
          var nets = (p.networks || []).concat(g ? g.networks : []).map(function(nId) {
            var n = SocialBranch.NETWORKS.find(function(x){ return x.id === nId; });
            return n ? '<span title="' + n.name + '" style="color:' + n.color + ';margin-right:6px;">' + SocialBranch._netIcon(n.icon, 14) + '</span>' : '';
          }).join('');
          html += '<div onclick="SocialBranch._editPost(\'' + p.id + '\')" style="display:flex;gap:12px;padding:12px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;cursor:pointer;">'
            +   '<div style="font-weight:700;color:var(--text-light);min-width:80px;">' + timeLabel + '</div>'
            +   '<div style="flex:1;">'
            +     '<div style="margin-bottom:4px;">' + nets + '</div>'
            +     '<div style="font-size:13px;">' + UI.esc((p.caption || '(no caption)').substring(0, 200)) + '</div>'
            +   '</div>'
            +   SocialBranch._statusBadge(g && g.status === 'failed' ? 'failed' : p.status)
            + '</div>';
        });
      }
    }
    html += '</div>'; // close right column (calendar)

    // BELOW the calendar — Unscheduled tray (draggable chips, horizontal scroll if many)
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:14px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
      +   '<h3 style="margin:0;font-size:14px;">Unscheduled (' + unscheduled.length + ')</h3>'
      +   '<button onclick="SocialBranch._newPost()" style="background:none;border:1px solid var(--border);padding:4px 8px;border-radius:4px;font-size:11px;cursor:pointer;">+ New</button>'
      + '</div>'
      + '<p style="font-size:11px;color:var(--text-light);margin:0 0 10px;">Drag any of these onto a date to schedule.</p>'
      + '<div style="display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;">';
    if (unscheduled.length === 0) {
      html += '<div style="padding:20px;text-align:center;color:var(--text-light);font-size:12px;">All caught up — no unscheduled posts.</div>';
    } else {
      unscheduled.forEach(function(p) {
        var nets = (p.networks || []).slice(0, 4).map(function(nId) {
          var n = SocialBranch.NETWORKS.find(function(x){ return x.id === nId; });
          return n ? '<span style="color:' + n.color + ';">' + SocialBranch._netIcon(n.icon, 10) + '</span>' : '';
        }).join('');
        var caption = UI.esc((p.caption || '(no caption)').substring(0, 90));
        var thumb = SocialBranch._thumb((p.media || [])[0], 48);
        // Horizontal card (v382): min-width keeps each chip readable in the strip.
        html += '<div data-post-id="' + UI.esc(p.id) + '" draggable="true" onclick="SocialBranch._editPost(\'' + p.id + '\')" style="display:flex;gap:8px;align-items:flex-start;padding:8px;background:var(--bg);border:1px solid var(--border);border-radius:6px;cursor:grab;font-size:12px;line-height:1.3;min-width:220px;max-width:260px;flex-shrink:0;">'
          + thumb
          + '<div style="flex:1;min-width:0;">'
          +   '<div style="display:flex;gap:4px;margin-bottom:2px;">' + nets + '</div>'
          +   '<div style="overflow:hidden;text-overflow:ellipsis;">' + caption + '</div>'
          + '</div>'
          + '</div>';
      });
    }
    html += '</div></div>'; // close horizontal-strip + tray

    html += '</div>'; // close two-column grid
    return html;
  },

  // ─────────────────────────────────────────────────────────
  // ACCOUNTS
  // ─────────────────────────────────────────────────────────
  _renderAccounts: function() {
    var connected = SocialBranch._getConnectedNetworks();
    var webhook = SocialBranch._webhook();
    var gmbToken = localStorage.getItem('bm-gmb-access-token') || '';

    var html = '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:14px;">'
      + '<h3 style="margin:0 0 8px;font-size:16px;">Backends</h3>'
      + '<p style="color:var(--text-light);font-size:13px;margin:0 0 16px;">SocialBranch routes posts through the first configured backend. Webhook works today on any plan; direct APIs come online as you connect OAuth per network.</p>';

    // Webhook row
    html += '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px;border:1px solid var(--border);border-radius:8px;margin-bottom:10px;">'
      + '<div><div style="font-weight:700;font-size:14px;">Zapier / Make Webhook</div>'
      + '<div style="font-size:12px;color:var(--text-light);">' + (webhook ? 'Configured: ' + webhook.substring(0, 50) + '…' : 'Not set') + '</div></div>'
      + '<button onclick="loadPage(\'settings\')" style="background:var(--white);border:1px solid var(--border);padding:8px 14px;border-radius:6px;font-size:12px;cursor:pointer;">Configure</button>'
      + '</div>';

    // GMB row
    html += '<div style="display:flex;align-items:center;justify-content:space-between;padding:12px;border:1px solid var(--border);border-radius:8px;margin-bottom:10px;">'
      + '<div><div style="font-weight:700;font-size:14px;">Google Business Profile</div>'
      + '<div style="font-size:12px;color:var(--text-light);">' + (gmbToken ? 'Connected' : 'Not connected') + '</div></div>'
      + '<button onclick="loadPage(\'settings\')" style="background:var(--white);border:1px solid var(--border);padding:8px 14px;border-radius:6px;font-size:12px;cursor:pointer;">Configure</button>'
      + '</div>';

    html += '</div>';

    // v1221 — Direct connections (server-side OAuth). One tap per provider;
    // Doug logs in on the provider's own page; tokens are stored server-side.
    var nat = SocialBranch._nativeStatus();
    var cfgd = SocialBranch._nativeConfigured();
    function natRow(title, sub, connectedInfo, net, connectNet, color) {
      var isOn = !!connectedInfo;
      var ready = net === 'gmb' ? cfgd.google !== false : cfgd.meta !== false;
      return '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px;border:1px solid ' + (isOn ? color : 'var(--border)') + ';border-radius:8px;margin-bottom:10px;background:' + (isOn ? color + '10' : 'var(--white)') + ';">'
        + '<div style="min-width:0;"><div style="font-weight:700;font-size:14px;">' + title + '</div>'
        + '<div style="font-size:12px;color:' + (isOn ? 'var(--green-dark)' : 'var(--text-light)') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'
        +   (isOn ? '✓ Connected · ' + UI.esc(connectedInfo.name || '') : (ready ? sub : 'Waiting on app credentials (Doug)')) + '</div></div>'
        + (isOn
            ? '<button onclick="SocialBranch._disconnectNative(\'' + net + '\')" style="background:var(--white);border:1px solid var(--border);padding:8px 12px;border-radius:6px;font-size:12px;cursor:pointer;white-space:nowrap;">Disconnect</button>'
            : '<button onclick="SocialBranch._connectNative(\'' + connectNet + '\')" ' + (ready ? '' : 'disabled') + ' style="background:' + (ready ? color : '#ccc') + ';color:#fff;border:none;padding:9px 14px;border-radius:6px;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap;">Connect</button>')
        + '</div>';
    }
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:14px;">'
      + '<h3 style="margin:0 0 4px;font-size:16px;">Direct connections</h3>'
      + '<p style="color:var(--text-light);font-size:13px;margin:0 0 14px;">Log in once on each network. After that, scheduled posts publish by themselves from the server. No SocialPilot, no Zapier.</p>'
      + natRow('Facebook Page', 'Log in with the Facebook account that admins the Second Nature Tree page', nat.facebook, 'facebook', 'meta', '#1877F2')
      + natRow('Instagram', 'Comes with the Facebook login when the Instagram professional account is linked to the Page', nat.instagram, 'instagram', 'meta', '#E4405F')
      + natRow('Google Business Profile', 'Log in with the Google account that owns the Second Nature Tree listing', nat.gmb, 'gmb', 'google', '#4285F4')
      + '</div>';

    // SocialPilot Import + Content Library panel
    var allPosts = SocialBranch._getPosts();
    var libItems = SocialBranch._getContentLib();
    var hGroups = SocialBranch._getHashtagGroups();
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:14px;">'
      + '<h3 style="margin:0 0 12px;font-size:16px;">Tools</h3>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;">'
      // Content Library summary
      +   '<div style="padding:12px;border:1px solid var(--border);border-radius:8px;">'
      +     '<div style="font-weight:700;font-size:14px;margin-bottom:4px;">Content Library</div>'
      +     '<div style="font-size:12px;color:var(--text-light);margin-bottom:8px;">' + libItems.length + ' saved caption' + (libItems.length === 1 ? '' : 's') + '. Use "Save to Library" in Compose to add.</div>'
      +     (libItems.length ? '<div style="max-height:140px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:4px;">' + libItems.map(function(it) { return '<div style="display:flex;gap:6px;align-items:center;padding:4px 6px;font-size:12px;"><button onclick="SocialBranch._insertFromContentLib(\'' + it.id + '\')" style="flex:1;text-align:left;background:none;border:none;cursor:pointer;font-size:12px;">' + UI.esc(it.label) + '</button><button onclick="SocialBranch._deleteFromContentLib(\'' + it.id + '\')" style="background:none;border:none;cursor:pointer;color:var(--red);font-size:11px;">remove</button></div>'; }).join('') + '</div>' : '')
      +   '</div>'
      // Hashtag Groups summary
      +   '<div style="padding:12px;border:1px solid var(--border);border-radius:8px;">'
      +     '<div style="font-weight:700;font-size:14px;margin-bottom:4px;">Hashtag Groups</div>'
      +     '<div style="font-size:12px;color:var(--text-light);margin-bottom:8px;">' + hGroups.length + ' group' + (hGroups.length === 1 ? '' : 's') + '. Insert with one click from Compose.</div>'
      +     (hGroups.length ? '<div style="display:flex;flex-wrap:wrap;gap:4px;">' + hGroups.map(function(g){ return '<span style="display:inline-flex;gap:4px;align-items:center;background:var(--bg);border-radius:12px;padding:3px 8px;font-size:11px;">' + UI.esc(g.name) + '<button onclick="SocialBranch._deleteHashtagGroup(\'' + g.id + '\')" style="background:none;border:none;cursor:pointer;color:var(--red);font-size:11px;">×</button></span>'; }).join('') + '</div>' : '')
      +     '<button onclick="SocialBranch._createHashtagGroup()" style="margin-top:6px;background:none;border:1px dashed var(--border);padding:4px 10px;border-radius:14px;font-size:11px;cursor:pointer;color:var(--text-light);">+ New group</button>'
      +   '</div>'
      + '</div>'
      + '</div>';

    // Native compose URLs — open the platform's "new post" UI in a new tab.
    // Used by the manual-post fallback when no backend is configured. Where a
    // network has no public web composer (Instagram, TikTok app-only), we
    // provide the closest workable surface or skip the link.
    var COMPOSE_URLS = {
      'gmb':       'https://business.google.com/posts/',
      'facebook':  'https://www.facebook.com/?ref=composer',
      'instagram': 'https://www.instagram.com/',
      'youtube':   'https://www.youtube.com/upload',
      'linkedin':  'https://www.linkedin.com/feed/?shareActive=true&mini=true',
      'tiktok':    'https://www.tiktok.com/upload',
      'x':         'https://twitter.com/intent/tweet'
    };

    // Network map — honest about what's working
    var native = SocialBranch._nativeStatus();
    var nativeCount = ['facebook','instagram','gmb'].filter(function(k){ return !!native[k]; }).length;
    var hasWebhook = !!webhook;
    var anyBackend = nativeCount > 0 || hasWebhook;
    var bannerColor = anyBackend ? '#16a34a' : '#d97706';
    var bannerBg    = anyBackend ? '#dcfce7' : '#fef3c7';
    var bannerMsg   = nativeCount
      ? nativeCount + ' network' + (nativeCount === 1 ? '' : 's') + ' connected directly — scheduled posts publish on their own, no third party.'
      : hasWebhook
        ? 'Webhook backend is configured — posts to checked networks route through Zapier/Make on schedule.'
        : 'Nothing connected yet — tap Connect above. Until then scheduled posts will NOT publish anywhere.';

    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">'
      +   '<h3 style="margin:0;font-size:16px;">Networks</h3>'
      +   '<span style="font-size:11px;color:var(--text-light);">Direct connections: Facebook, Instagram, Google Business. Others: webhook or manual.</span>'
      + '</div>'
      + '<div style="background:' + bannerBg + ';border:1px solid ' + bannerColor + ';border-radius:8px;padding:10px 14px;font-size:12px;color:#444;margin-bottom:14px;">'
      +   '<strong style="color:' + bannerColor + ';">' + (anyBackend ? 'Active' : 'Inactive') + '</strong> — ' + bannerMsg
      + '</div>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;">';
    SocialBranch.NETWORKS.forEach(function(n) {
      var isC = connected.indexOf(n.id) >= 0;
      var stateLabel, stateColor;
      if (native[n.id]) {
        stateLabel = '✓ Connected · ' + UI.esc(native[n.id].name || '');
        stateColor = 'var(--green-dark)';
      } else if (isC) {
        stateLabel = '✓ Direct OAuth';
        stateColor = 'var(--green-dark)';
      } else if (hasWebhook) {
        stateLabel = 'Routes via Webhook';
        stateColor = '#16a34a';
      } else {
        stateLabel = 'Manual posting';
        stateColor = 'var(--text-light)';
      }
      var composeUrl = COMPOSE_URLS[n.id] || '';
      html += '<div style="padding:14px;border:1px solid var(--border);border-radius:10px;background:' + (isC ? n.color + '10' : 'var(--white)') + ';">'
        + '<div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;"><span style="color:' + n.color + ';">' + SocialBranch._netIcon(n.icon, 20) + '</span><div style="font-weight:700;">' + n.name + '</div></div>'
        + '<div style="font-size:12px;color:' + stateColor + ';font-weight:600;margin-bottom:8px;">' + stateLabel + '</div>'
        + (composeUrl
            ? '<button onclick="SocialBranch._manualPost(\'' + n.id + '\',\'' + composeUrl + '\')" '
              +   'style="background:none;border:1px solid var(--border);padding:5px 10px;border-radius:6px;font-size:11px;cursor:pointer;color:var(--text);width:100%;" '
              +   'title="Copy your latest draft + open ' + n.name + ' compose">'
              + '📋 Copy & Open ' + n.name + ' →'
              + '</button>'
            : '<div style="font-size:11px;color:var(--text-light);font-style:italic;">No web composer — use the mobile app</div>')
        + '</div>';
    });
    html += '</div></div>';

    return html;
  },

  // v463: manual-post fallback — copy latest draft caption to clipboard then
  // open the network's native compose URL. For networks without OAuth or a
  // webhook configured, this is the realistic path: Doug copies the post,
  // pastes into Facebook/X/etc directly. Better than the old "Awaiting backend"
  // dead-end that left users not knowing posts wouldn't publish.
  _manualPost: function(networkId, composeUrl) {
    var posts = SocialBranch._getPosts();
    var draft = posts.filter(function(p) {
      return (p.status === 'draft' || p.status === 'approved' || p.status === 'scheduled') && p.caption;
    }).sort(function(a, b) {
      return new Date(b.scheduledAt || b.createdAt || 0) - new Date(a.scheduledAt || a.createdAt || 0);
    })[0];
    var caption = (draft && draft.caption) || '';
    if (caption && navigator.clipboard) {
      navigator.clipboard.writeText(caption).then(function() {
        UI.toast('📋 Copied latest draft to clipboard — paste into ' + networkId);
      }).catch(function() {
        UI.toast('Could not copy — opening compose blank');
      });
    } else if (!caption) {
      UI.toast('No draft caption found — opening blank compose');
    }
    setTimeout(function() { window.open(composeUrl, '_blank', 'noopener,noreferrer'); }, 250);
  },

  // ─────────────────────────────────────────────────────────
  // ANALYTICS (placeholder — real data once direct APIs connect)
  // ─────────────────────────────────────────────────────────
  _renderAnalytics: function() {
    var all = SocialBranch._getPosts();
    var posted = all.filter(function(p){ return p.status === 'posted'; });
    var scheduled = all.filter(function(p){ return p.status === 'scheduled'; });
    var failed = all.filter(function(p){ return p.status === 'failed'; });
    var drafts = all.filter(function(p){ return p.status === 'draft' || p.status === 'approved'; });
    var byNetwork = {};
    posted.forEach(function(p){ (p.networks||[]).forEach(function(n){ byNetwork[n]=(byNetwork[n]||0)+1; }); });

    // Day-of-week distribution for posted (when are you posting most?)
    var dayOfWeek = [0,0,0,0,0,0,0];
    posted.forEach(function(p) {
      var t = p.postedAt || p.scheduledAt; if (!t) return;
      dayOfWeek[new Date(t).getDay()]++;
    });
    var dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    var maxDay = Math.max.apply(null, dayOfWeek.concat([1]));

    // Hour of day distribution (clustered into 4-hr buckets)
    var buckets = [0,0,0,0,0,0];
    var bucketLabels = ['12a-4a','4a-8a','8a-12p','12p-4p','4p-8p','8p-12a'];
    posted.forEach(function(p) {
      var t = p.postedAt || p.scheduledAt; if (!t) return;
      buckets[Math.floor(new Date(t).getHours()/4)]++;
    });
    var maxBucket = Math.max.apply(null, buckets.concat([1]));

    var html = '';
    // v655: Website visitors full widget at the top of the Analytics tab
    // (separate from social-post analytics below). One Marketing page,
    // one Analytics tab — both website + social on one screen.
    if (typeof AnalyticsWidget !== 'undefined') {
      html += AnalyticsWidget.renderFull({ bodyId: 'sb-aw-full-body' });
      html += '<div style="font-size:12px;color:var(--text-light);text-transform:uppercase;letter-spacing:.05em;font-weight:700;margin:18px 0 8px;">Social posts</div>';
    }

    // Top KPI row (social posts)
    html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:14px;">'
      + SocialBranch._statCard('Posted', posted.length, 'check-circle', 'var(--green-dark)')
      + SocialBranch._statCard('Scheduled', scheduled.length, 'calendar', 'var(--accent)')
      + SocialBranch._statCard('Drafts', drafts.length, 'file-text', 'var(--text-light)')
      + SocialBranch._statCard('Failed', failed.length, 'alert-triangle', 'var(--red)')
      + '</div>';

    // Per-network
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:14px;">'
      + '<h3 style="margin:0 0 12px;font-size:16px;">Posts per network</h3>'
      + '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;">';
    SocialBranch.NETWORKS.forEach(function(n) {
      var c = byNetwork[n.id] || 0;
      html += '<div style="padding:14px;border:1px solid var(--border);border-radius:10px;">'
        + '<div style="font-size:12px;color:var(--text-light);display:flex;align-items:center;gap:6px;"><span style="color:' + n.color + ';">' + SocialBranch._netIcon(n.icon, 14) + '</span>' + n.name + '</div>'
        + '<div style="font-size:22px;font-weight:700;color:' + n.color + ';">' + c + '</div></div>';
    });
    html += '</div></div>';

    // Day-of-week bar chart
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:14px;">'
      + '<h3 style="margin:0 0 12px;font-size:16px;">Posts by day of week</h3>'
      + '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px;align-items:end;height:140px;">';
    dayOfWeek.forEach(function(n, i) {
      var h = Math.round((n / maxDay) * 100);
      html += '<div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;">'
        + '<div style="font-size:11px;font-weight:700;margin-bottom:4px;">' + n + '</div>'
        + '<div style="width:100%;background:var(--green-dark);height:' + h + '%;border-radius:4px 4px 0 0;min-height:2px;"></div>'
        + '<div style="font-size:11px;color:var(--text-light);margin-top:4px;">' + dayNames[i] + '</div>'
        + '</div>';
    });
    html += '</div></div>';

    // Hour-of-day bar chart
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:14px;">'
      + '<h3 style="margin:0 0 12px;font-size:16px;">Posts by time of day</h3>'
      + '<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px;align-items:end;height:120px;">';
    buckets.forEach(function(n, i) {
      var h = Math.round((n / maxBucket) * 100);
      html += '<div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;">'
        + '<div style="font-size:11px;font-weight:700;margin-bottom:4px;">' + n + '</div>'
        + '<div style="width:100%;background:var(--accent);height:' + h + '%;border-radius:4px 4px 0 0;min-height:2px;"></div>'
        + '<div style="font-size:10px;color:var(--text-light);margin-top:4px;">' + bucketLabels[i] + '</div>'
        + '</div>';
    });
    html += '</div></div>';

    html += '<div style="padding:12px;background:var(--bg);border-radius:8px;font-size:12px;color:var(--text-light);">Engagement metrics (likes, reach, clicks) require direct API access. They turn on once Meta + GMB API approvals complete (we already submitted GMB; Meta pending your sign-off on docs/meta-app-submission.md).</div>';
    return html;
  },

  _renderInbox: function() {
    // Pulls GMB reviews from the OAuth token we already have. FB/IG DMs + comments
    // require separate Meta Graph webhook infrastructure — deferred until Meta app
    // review is approved.
    var gmbToken = localStorage.getItem('bm-gmb-access-token') || '';
    var html = '<div style="display:grid;gap:12px;">';
    // GMB reviews column
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
      +   '<h3 style="margin:0;font-size:16px;">Google Business Profile — Reviews</h3>'
      +   '<button onclick="SocialBranch._refreshGmbReviews()" style="background:var(--white);border:1px solid var(--border);padding:6px 12px;border-radius:6px;font-size:12px;cursor:pointer;">Refresh</button>'
      + '</div>';
    if (!gmbToken) {
      html += '<div style="padding:20px;text-align:center;color:var(--text-light);font-size:13px;">GMB not connected. Go to Settings → Google Business Profile → Connect Google.</div>';
    } else {
      var cached = [];
      try { cached = JSON.parse(localStorage.getItem('bm-gmb-reviews-cache') || '[]'); } catch (e) {}
      if (!cached.length) {
        html += '<div style="padding:20px;text-align:center;color:var(--text-light);font-size:13px;">No reviews fetched yet. Click Refresh.</div>';
      } else {
        cached.slice(0, 20).forEach(function(r) {
          var stars = '\u2605'.repeat(r.rating || 0) + '\u2606'.repeat(5 - (r.rating || 0));
          html += '<div style="border-bottom:1px solid var(--border);padding:10px 0;">'
            + '<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px;">'
            +   '<strong>' + UI.esc(r.reviewer || 'Anonymous') + '</strong>'
            +   '<span style="color:#f59e0b;">' + stars + '</span>'
            + '</div>'
            + '<div style="font-size:13px;color:var(--text);line-height:1.4;">' + UI.esc(r.comment || '(no text)') + '</div>'
            + '<div style="font-size:11px;color:var(--text-light);margin-top:4px;">' + UI.esc(r.updateTime || '') + '</div>'
            + '</div>';
        });
      }
    }
    html += '</div>';

    // FB/IG placeholder with honest status
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;">'
      + '<h3 style="margin:0 0 8px;font-size:16px;">Facebook + Instagram DMs &amp; Comments</h3>'
      + '<p style="color:var(--text-light);font-size:13px;margin:0;">Needs Meta Graph webhook infrastructure + App Review approval (~2 weeks after submission). Currently: reply in the native FB/IG apps.</p>'
      + '</div>';
    html += '</div>';
    return html;
  },

  _refreshGmbReviews: function() {
    var token = localStorage.getItem('bm-gmb-access-token') || '';
    if (!token) { UI.toast('Connect Google Business Profile first.', 'warn'); return; }
    UI.toast('Fetching reviews\u2026');
    // Try a known location lookup first. GMB v4 endpoint:
    // accounts/{accountId}/locations/{locationId}/reviews
    // Account + location IDs are stored after Connect flow succeeds. If missing, guide user.
    var accountId = localStorage.getItem('bm-gmb-account-id') || '';
    var locationId = localStorage.getItem('bm-gmb-location-id') || '';
    if (!accountId || !locationId) {
      UI.toast('GMB account/location IDs not stored. Use Settings → Connect Google to complete the OAuth flow.', 'warn');
      return;
    }
    fetch('https://mybusiness.googleapis.com/v4/accounts/' + accountId + '/locations/' + locationId + '/reviews', {
      headers: { 'Authorization': 'Bearer ' + token }
    }).then(function(r) { return r.json(); })
      .then(function(d) {
        if (d.error) throw new Error(d.error.message || 'API error');
        var reviews = (d.reviews || []).map(function(r) {
          return {
            reviewer: (r.reviewer && r.reviewer.displayName) || '',
            rating: ['ZERO','ONE','TWO','THREE','FOUR','FIVE'].indexOf(r.starRating),
            comment: r.comment || '',
            updateTime: r.updateTime || ''
          };
        });
        localStorage.setItem('bm-gmb-reviews-cache', JSON.stringify(reviews));
        UI.toast('Loaded ' + reviews.length + ' reviews.');
        loadPage('socialbranch');
      })
      .catch(function(e) { UI.toast('Fetch failed: ' + String(e.message || e), 'error'); });
  },

  // ─────────────────────────────────────────────────────────
  // STORAGE
  // ─────────────────────────────────────────────────────────
  _getPosts: function() {
    try { return JSON.parse(localStorage.getItem('bm-social-posts') || '[]'); }
    catch (e) { return []; }
  },
  _setPosts: function(posts) {
    localStorage.setItem('bm-social-posts', JSON.stringify(posts));
    SocialBranch._mirrorToCloud(posts);
  },

  // ── CLOUD MIRROR (v1091) ─────────────────────────────────
  // localStorage stays the UI's source of truth; every save also mirrors a
  // lightweight copy (no data-URL blobs) to the social_posts table so the
  // social-post-runner edge fn can fire scheduled posts with the app closed
  // and the daily digest can recap them. Data-URL media on a scheduled post
  // is uploaded to storage here so the server has real URLs to publish.
  _mirrorTimer: null,
  _mirrorFirstReq: 0,
  _mirrorToCloud: function(posts) {
    if (typeof SupabaseDB === 'undefined' || !SupabaseDB.client || !SupabaseDB.ready) return;
    // v1233: debounce WITH a max wait. Something on the Marketing page saves posts ~6×/s while it's open
    // (measured Sept 20 2026), so a plain 800 ms debounce never fired and NOTHING Doug did in Marketing
    // (approve / schedule / edits) reached the cloud or the runner. Fire at most 2.5 s after the first request.
    var now = Date.now();
    if (!SocialBranch._mirrorFirstReq) SocialBranch._mirrorFirstReq = now;
    var wait = Math.max(0, Math.min(800, SocialBranch._mirrorFirstReq + 2500 - now));
    clearTimeout(SocialBranch._mirrorTimer);
    SocialBranch._mirrorTimer = setTimeout(function() {
      SocialBranch._mirrorFirstReq = 0;
      var tid = (typeof DB !== 'undefined' && DB.getTenantId) ? DB.getTenantId() : null;
      if (!tid) return;
      var pending = posts.filter(function(p) {
        return p.status === 'scheduled' && (p.media || []).some(function(m) { return /^data:/i.test(m); });
      });
      var chain = Promise.resolve();
      pending.forEach(function(p) {
        chain = chain.then(function() {
          return SocialBranch._uploadMediaToPublicUrls(p.media || []).then(function(pub) {
            var all = SocialBranch._getPosts();
            var i = all.findIndex(function(x) { return x.id === p.id; });
            if (i >= 0) { all[i].media = pub; localStorage.setItem('bm-social-posts', JSON.stringify(all)); }
          }).catch(function() { /* runner will flag device-only media */ });
        });
      });
      chain.then(function() {
        var fresh = SocialBranch._getPosts();
        if (!fresh.length) return; // never prune cloud from an empty device
        var rows = fresh.map(function(p) {
          var pub = (p.media || []).filter(function(m) { return !/^data:/i.test(m); });
          return {
            id: String(p.id), tenant_id: tid,
            caption: (p.caption || '').slice(0, 4000),
            networks: p.networks || [],
            media_urls: pub,
            has_local_media: (p.media || []).length > pub.length,
            scheduled_at: p.scheduledAt || null,
            status: p.status || 'draft',
            work_day_id: p.workDayId || undefined,
            posted_at: p.postedAt || null,
            results: p.results || null,
            updated_at: p.updatedAt || p.createdAt || new Date().toISOString()
          };
        });
        SupabaseDB.client.from('social_posts').upsert(rows).then(function(res) {
          if (res.error) { console.warn('[SocialBranch] cloud mirror failed:', res.error.message); return; }
          var ids = rows.map(function(r) { return '"' + r.id + '"'; }).join(',');
          // v1241: NEVER prune the nightly work-day posts (work_day_id set) — a device that hasn't pulled them yet
          // would delete them, and the DELETE trigger then marks the whole day skipped. Only device-made posts prune.
          SupabaseDB.client.from('social_posts').delete().eq('tenant_id', tid).is('work_day_id', null)
            .not('id', 'in', '(' + ids + ')')
            .then(function(res2) { if (res2.error) console.warn('[SocialBranch] mirror prune failed:', res2.error.message); });
        });
      });
    }, wait);
  },

  // Pull server outcomes (runner-fired posts) + posts from other devices.
  // Runs once per page load, before any local save can prune the cloud.
  _reconciledOnce: false,
  _reconcileFromCloud: function() {
    if (SocialBranch._reconciledOnce) return;
    if (typeof SupabaseDB === 'undefined' || !SupabaseDB.client || !SupabaseDB.ready) return;
    SocialBranch._reconciledOnce = true;
    SupabaseDB.client.from('social_posts').select('*').then(function(res) {
      // v1249: a device with no cloud session gets 0 rows (RLS) — don't lock out the retry after sign-in.
      if (res.error || !res.data || !res.data.length) { SocialBranch._reconciledOnce = false; return; }
      var posts = SocialBranch._getPosts();
      var changed = false;
      res.data.forEach(function(row) {
        var p = posts.find(function(x) { return String(x.id) === String(row.id); });
        if (!p) {
          // Post exists in cloud only (created on another device) — import lightweight.
          posts.push({
            id: row.id, caption: row.caption || '', media: row.media_urls || [],
            networks: row.networks || [], scheduledAt: row.scheduled_at,
            status: row.status, postedAt: row.posted_at, results: row.results,
            workDayId: row.work_day_id || null,
            createdAt: row.created_at
          });
          changed = true;
        } else if ((row.status === 'posted' || row.status === 'failed') && p.status === 'scheduled') {
          // Server runner outcome wins over a stale local 'scheduled'.
          p.status = row.status; p.postedAt = row.posted_at; p.results = row.results;
          changed = true;
        } else if ((p.status === 'draft' || p.status === 'approved' || p.status === 'scheduled') && row.updated_at
                   && (!p.updatedAt || row.updated_at > p.updatedAt)
                   && (row.status === 'draft' || row.status === 'approved' || row.status === 'scheduled')) {
          // v1221: a newer cloud edit (Claude drafting/rescheduling, another device)
          // wins over the stale local copy of an unpublished post.
          p.caption = row.caption || p.caption;
          p.networks = row.networks || p.networks;
          if (row.media_urls && row.media_urls.length) p.media = row.media_urls;
          p.scheduledAt = row.scheduled_at || '';
          p.status = row.status;
          if (row.work_day_id) p.workDayId = row.work_day_id;
          if (row.results) p.results = row.results;
          p.updatedAt = row.updated_at;
          changed = true;
        }
      });
      if (changed) {
        localStorage.setItem('bm-social-posts', JSON.stringify(posts));
        if (window._currentPage === 'socialbranch') loadPage('socialbranch');
      }
    });
  },
  _upsertPost: function(post) {
    var posts = SocialBranch._getPosts();
    var idx = posts.findIndex(function(p){ return p.id === post.id; });
    post.updatedAt = new Date().toISOString();
    if (idx >= 0) posts[idx] = post; else posts.unshift(post);
    SocialBranch._setPosts(posts);
  },

  // ─────────────────────────────────────────────────────────
  // DRAG-TO-RESCHEDULE on calendar (week + month views)
  // Attach after render. Dragging a post chip onto a day cell
  // updates its scheduledAt to that day (same time-of-day preserved).
  // ─────────────────────────────────────────────────────────
  _initCalendarDnD: function() {
    var chips = document.querySelectorAll('[data-post-id]');
    var cells = document.querySelectorAll('[data-day-key]');
    chips.forEach(function(chip) {
      chip.draggable = true;
      chip.addEventListener('dragstart', function(e) {
        e.dataTransfer.setData('text/plain', chip.getAttribute('data-post-id'));
        e.dataTransfer.effectAllowed = 'move';
        chip.style.opacity = '0.4';
      });
      chip.addEventListener('dragend', function() { chip.style.opacity = ''; });
    });
    cells.forEach(function(cell) {
      cell.addEventListener('dragover', function(e) { e.preventDefault(); cell.style.outline = '2px dashed var(--green-dark)'; });
      cell.addEventListener('dragleave', function() { cell.style.outline = ''; });
      cell.addEventListener('drop', function(e) {
        e.preventDefault(); cell.style.outline = '';
        var pid = e.dataTransfer.getData('text/plain'); if (!pid) return;
        var newDay = cell.getAttribute('data-day-key');
        if (!newDay) return;
        var posts = SocialBranch._getPosts();
        var p = posts.find(function(x){ return x.id === pid; });
        if (!p) return;
        var mate = p.status === 'scheduled' ? SocialBranch._mate(p, posts) : null;
        var nd = new Date(newDay + 'T00:00:00');
        if (p.status === 'scheduled' && p.scheduledAt) {
          // Preserve existing time-of-day when rescheduling
          var oldDate = new Date(p.scheduledAt);
          nd.setHours(oldDate.getHours(), oldDate.getMinutes(), 0, 0);
        } else {
          // Converting unscheduled → scheduled. Default 10am.
          nd.setHours(10, 0, 0, 0);
        }
        p.scheduledAt = nd.toISOString();
        p.status = 'scheduled';
        SocialBranch._upsertPost(p);
        SocialBranch._moveMate(mate, p.scheduledAt);
        UI.toast('Scheduled for ' + nd.toLocaleDateString('en-US',{month:'short',day:'numeric'}) + ' at ' + nd.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}));
        loadPage('socialbranch');
      });
    });
  },

  // ─────────────────────────────────────────────────────────
  // HASHTAG GROUPS — saved bundles you can insert into captions
  // ─────────────────────────────────────────────────────────
  // v1237: hashtag groups live in the CLOUD (tenant_settings 'bm-sb-hashtags') — the old localStorage-only copy was
  // per device and got wiped by every version refresh (Doug's five vanished). localStorage is just a cache now.
  // The first group is the SUGGESTED set: Compose offers it in one tap and the nightly AI captions end with it.
  _hashtagsFetched: false,
  _getHashtagGroups: function() {
    var cached = [];
    try { cached = JSON.parse(localStorage.getItem('bm-sb-hashtags') || '[]'); } catch(e) {}
    if (!SocialBranch._hashtagsFetched && typeof SupabaseDB !== 'undefined' && SupabaseDB.client) {
      SocialBranch._hashtagsFetched = true;
      SupabaseDB.client.from('tenant_settings').select('value').eq('key', 'bm-sb-hashtags').limit(1).then(function(r) {
        var v = r && r.data && r.data[0] && r.data[0].value;
        if (!v) return;
        var groups = null; try { groups = typeof v === 'string' ? JSON.parse(v) : v; } catch (e) {}
        if (!Array.isArray(groups)) return;
        var before = localStorage.getItem('bm-sb-hashtags') || '[]';
        try { localStorage.setItem('bm-sb-hashtags', JSON.stringify(groups)); } catch (e) {}
        if (JSON.stringify(groups) !== before && window._currentPage === 'socialbranch') { try { loadPage('socialbranch'); } catch (e) {} }
      });
    }
    return cached;
  },
  _setHashtagGroups: function(groups) {
    localStorage.setItem('bm-sb-hashtags', JSON.stringify(groups));
    try {
      var tid = (typeof DB !== 'undefined' && DB.getTenantId) ? DB.getTenantId() : null;
      if (tid && SupabaseDB.client) SupabaseDB.client.from('tenant_settings').upsert({ tenant_id: tid, key: 'bm-sb-hashtags', value: JSON.stringify(groups), updated_at: new Date().toISOString() }, { onConflict: 'tenant_id,key' }).then(function(r) { if (r.error) UI.toast('Hashtags saved on this device only: ' + r.error.message, 'error'); });
    } catch (e) {}
  },
  _suggestedTags: function() { var g = SocialBranch._getHashtagGroups(); return g.length ? (g[0].tags || '') : ''; },
  _createHashtagGroup: function() {
    var name = prompt('Hashtag group name (e.g. "Peekskill default"):'); if (!name) return;
    var tags = prompt('Paste hashtags (space or comma separated):\n\nExample: #treeservice #peekskill #arborist'); if (!tags) return;
    var groups = SocialBranch._getHashtagGroups();
    groups.push({ id: 'hg_' + Date.now(), name: name.trim(), tags: tags.trim() });
    SocialBranch._setHashtagGroups(groups);
    UI.toast('Hashtag group saved.');
    loadPage('socialbranch');
  },
  _deleteHashtagGroup: function(id) {
    if (!confirm('Delete this hashtag group?')) return;
    SocialBranch._setHashtagGroups(SocialBranch._getHashtagGroups().filter(function(g){ return g.id !== id; }));
    loadPage('socialbranch');
  },
  _insertHashtagGroup: function(id) {
    var g = SocialBranch._getHashtagGroups().find(function(x){ return x.id === id; });
    if (!g) return;
    var ta = document.getElementById('sb-caption'); if (!ta) return;
    ta.value = (ta.value ? ta.value.replace(/\s+$/, '') + '\n\n' : '') + g.tags;
    ta.dispatchEvent(new Event('input'));
    ta.focus();
  },

  // ─────────────────────────────────────────────────────────
  // CONTENT LIBRARY — saved captions for reuse
  // ─────────────────────────────────────────────────────────
  _getContentLib: function() {
    try { return JSON.parse(localStorage.getItem('bm-sb-content-lib') || '[]'); } catch(e){ return []; }
  },
  _setContentLib: function(items) { localStorage.setItem('bm-sb-content-lib', JSON.stringify(items)); },
  _saveToContentLib: function() {
    var cap = (document.getElementById('sb-caption') || {}).value || '';
    if (!cap.trim()) { UI.toast('Write a caption first.', 'warn'); return; }
    var label = prompt('Save caption as (short label):', cap.slice(0, 40)); if (!label) return;
    var items = SocialBranch._getContentLib();
    items.unshift({ id: 'cl_' + Date.now(), label: label.trim(), caption: cap, media: (SocialBranch._draftMedia || []).slice(), createdAt: new Date().toISOString() });
    SocialBranch._setContentLib(items);
    UI.toast('Saved to Content Library.');
  },
  _insertFromContentLib: function(id) {
    var it = SocialBranch._getContentLib().find(function(x){ return x.id === id; });
    if (!it) return;
    // Preserve any in-progress draft's id so we keep working on the same post
    // rather than spawning a new record on each library insert.
    var existing = SocialBranch._editingPost || {};
    SocialBranch._editingPost = Object.assign({}, existing, {
      id: existing.id || '',
      caption: it.caption,
      media: (it.media || []).slice()
    });
    SocialBranch._draftMedia = (it.media || []).slice();
    SocialBranch._goTab('compose');
  },
  _deleteFromContentLib: function(id) {
    if (!confirm('Delete this saved caption?')) return;
    SocialBranch._setContentLib(SocialBranch._getContentLib().filter(function(x){ return x.id !== id; }));
    loadPage('socialbranch');
  },

  // ─────────────────────────────────────────────────────────
  // BULK UPLOAD — drop a folder, AI captions everything,
  // review & schedule. Two-step wizard.
  // State lives on SocialBranch._bulk so it survives a re-render.
  // ─────────────────────────────────────────────────────────
  _bulk: { step: 1, files: [] },
  // file: { id, name, size, type ('image'|'video'), dataUrl, caption, captionLoading,
  //         captionError, networks, scheduledAt }

  _renderBulk: function() {
    var b = SocialBranch._bulk || (SocialBranch._bulk = { step: 1, files: [] });
    if (b.step === 2) return SocialBranch._renderBulkReview();
    return SocialBranch._renderBulkDrop();
  },

  _renderBulkDrop: function() {
    var b = SocialBranch._bulk;
    var has = b.files.length > 0;
    var html = '';

    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:16px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;">'
      + '<div><h3 style="margin:0;font-size:16px;display:flex;align-items:center;gap:8px;">' + SocialBranch._netIcon('upload', 16) + 'Bulk Upload</h3>'
      + '<div style="font-size:12px;color:var(--text-light);margin-top:4px;">Drop a folder of images or videos. AI writes captions. Review and schedule across networks.</div></div>'
      + '<div style="font-size:12px;color:var(--text-light);">Step 1 of 2</div>'
      + '</div>';

    // Drop zone
    html += '<div id="sb-bulk-drop" '
      + 'ondragover="event.preventDefault();this.style.borderColor=\'var(--accent)\';this.style.background=\'#f0f9ff\';" '
      + 'ondragleave="this.style.borderColor=\'var(--border)\';this.style.background=\'var(--bg)\';" '
      + 'ondrop="event.preventDefault();this.style.borderColor=\'var(--border)\';this.style.background=\'var(--bg)\';SocialBranch._bulkOnDrop(event);" '
      + 'style="border:2px dashed var(--border);border-radius:12px;padding:40px;text-align:center;background:var(--bg);cursor:pointer;transition:all .15s;" '
      + 'onclick="document.getElementById(\'sb-bulk-input\').click()">'
      + '<div style="font-size:36px;margin-bottom:8px;color:var(--text-light);">' + SocialBranch._netIcon('upload-cloud', 36) + '</div>'
      + '<div style="font-size:15px;font-weight:600;margin-bottom:4px;">Drop a folder or files here</div>'
      + '<div style="font-size:12px;color:var(--text-light);">or click to browse · images and videos · up to 10MB each</div>'
      + '<input id="sb-bulk-input" type="file" multiple accept="image/*,video/*" webkitdirectory directory style="display:none;" onchange="SocialBranch._bulkOnPick(event)">'
      + '<input id="sb-bulk-input-files" type="file" multiple accept="image/*,video/*" style="display:none;" onchange="SocialBranch._bulkOnPick(event)">'
      + '<div style="margin-top:14px;font-size:12px;"><a href="#" onclick="event.stopPropagation();document.getElementById(\'sb-bulk-input-files\').click();return false;" style="color:var(--accent);">Pick individual files instead</a></div>'
      + '</div>';

    html += '</div>';

    // Thumbnail strip
    if (has) {
      html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:16px;">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">'
        + '<h3 style="margin:0;font-size:14px;">' + b.files.length + ' file' + (b.files.length === 1 ? '' : 's') + ' ready</h3>'
        + '<button onclick="SocialBranch._bulkClear()" style="background:none;border:none;color:var(--text-light);font-size:12px;cursor:pointer;">Clear all</button>'
        + '</div>';
      html += '<div style="display:flex;flex-wrap:wrap;gap:8px;">';
      var visible = b.files.slice(0, 24);
      visible.forEach(function(f) {
        var thumb = f.type === 'video'
          ? '<div style="width:88px;height:88px;border-radius:8px;background:#000;display:flex;align-items:center;justify-content:center;color:#fff;">' + SocialBranch._netIcon('video', 28) + '</div>'
          : '<img src="' + UI.esc(f.dataUrl) + '" style="width:88px;height:88px;border-radius:8px;object-fit:cover;">';
        html += '<div style="position:relative;" title="' + UI.esc(f.name) + ' · ' + SocialBranch._fmtSize(f.size) + '">'
          + thumb
          + '<button onclick="SocialBranch._bulkRemove(\'' + f.id + '\')" style="position:absolute;top:-6px;right:-6px;width:22px;height:22px;border-radius:50%;background:#dc2626;color:#fff;border:none;cursor:pointer;font-size:14px;line-height:1;display:flex;align-items:center;justify-content:center;">×</button>'
          + '<div style="position:absolute;bottom:2px;left:2px;right:2px;font-size:10px;color:#fff;background:rgba(0,0,0,.6);padding:2px 4px;border-radius:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + UI.esc(f.name) + '</div>'
          + '</div>';
      });
      if (b.files.length > 24) {
        html += '<div style="width:88px;height:88px;border-radius:8px;background:var(--bg);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:var(--text-light);">+' + (b.files.length - 24) + '</div>';
      }
      html += '</div>';

      // v427: AI auto-runs on drop, no manual trigger needed. Single fallback button
      // for cases where the auto-fire didn't kick (e.g. mid-render edge case).
      html += '<div style="margin-top:18px;font-size:13px;color:var(--text-light);display:flex;align-items:center;gap:10px;">'
        + '<span style="display:inline-flex;align-items:center;gap:6px;">' + SocialBranch._netIcon('sparkles', 14) + 'AI is generating captions + scheduling…</span>'
        + '<button onclick="SocialBranch._bulkAiCaptionAll()" style="background:var(--white);border:1px solid var(--border);padding:6px 12px;border-radius:6px;font-size:12px;cursor:pointer;">Re-run AI</button>'
        + '</div>';
      html += '</div>';
    }

    return html;
  },

  _renderBulkReview: function() {
    var b = SocialBranch._bulk;
    var html = '';

    // Header + actions
    html += '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:16px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">'
      + '<div><h3 style="margin:0;font-size:16px;">Review &amp; schedule (' + b.files.length + ')</h3>'
      + '<div style="font-size:12px;color:var(--text-light);margin-top:4px;">Edit captions, pick networks, set times. Defaults: 1/day starting tomorrow 10am.</div></div>'
      + '<div style="font-size:12px;color:var(--text-light);">Step 2 of 2</div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;">'
      + '<button onclick="SocialBranch._bulkScheduleAll()" class="btn btn-primary" style="font-size:13px;">Schedule all (' + b.files.length + ')</button>'
      + '<button onclick="SocialBranch._bulkSaveAllDrafts()" style="background:var(--white);border:1px solid var(--border);padding:8px 14px;border-radius:8px;font-size:13px;cursor:pointer;">Save all as drafts</button>'
      + '<button onclick="SocialBranch._bulkBack()" style="background:none;border:none;color:var(--text-light);font-size:13px;cursor:pointer;">← Back to step 1</button>'
      + '</div>'
      + '</div>';

    // Rows
    html += '<div style="display:flex;flex-direction:column;gap:10px;">';
    b.files.forEach(function(f) {
      html += SocialBranch._renderBulkRow(f);
    });
    html += '</div>';

    return html;
  },

  _renderBulkRow: function(f) {
    var thumb = f.type === 'video'
      ? '<div style="width:120px;height:120px;border-radius:8px;background:#000;display:flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;">' + SocialBranch._netIcon('video', 36) + '</div>'
      : '<img src="' + UI.esc(f.dataUrl) + '" style="width:120px;height:120px;border-radius:8px;object-fit:cover;flex-shrink:0;">';

    // Networks chip row — default to networks that accept this media type
    var netChips = SocialBranch.NETWORKS.filter(function(n) {
      if (f.type === 'video') return n.accepts === 'video' || n.accepts === 'both';
      return n.accepts === 'image' || n.accepts === 'both';
    }).map(function(n) {
      var on = (f.networks || []).indexOf(n.id) >= 0;
      return '<button type="button" onclick="SocialBranch._bulkToggleNet(\'' + f.id + '\',\'' + n.id + '\')" style="padding:5px 10px;border-radius:14px;border:1px solid ' + (on ? n.color : 'var(--border)') + ';background:' + (on ? n.color + '20' : 'var(--white)') + ';color:' + (on ? n.color : 'var(--text-light)') + ';font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;font-weight:' + (on ? '700' : '500') + ';">' + SocialBranch._netIcon(n.icon, 11) + n.name + '</button>';
    }).join(' ');

    var dtVal = f.scheduledAt ? SocialBranch._localInput(f.scheduledAt) : '';

    var captionArea;
    if (f.captionLoading) {
      captionArea = '<div style="display:flex;align-items:center;gap:8px;padding:10px;background:var(--bg);border-radius:8px;font-size:12px;color:var(--text-light);">' + SocialBranch._netIcon('loader-2', 14) + 'Writing caption…</div>';
    } else {
      var placeholder = f.captionError ? 'AI failed — write manually' : 'Caption for this post…';
      captionArea = '<textarea oninput="SocialBranch._bulkSetCaption(\'' + f.id + '\',this.value)" placeholder="' + placeholder + '" style="width:100%;min-height:70px;padding:8px;border:1px solid var(--border);border-radius:8px;font-size:13px;font-family:inherit;resize:vertical;box-sizing:border-box;">' + UI.esc(f.caption || '') + '</textarea>';
    }

    return '<div style="background:var(--white);border:1px solid var(--border);border-radius:12px;padding:14px;display:flex;gap:14px;align-items:flex-start;">'
      + thumb
      + '<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;">'
      +   '<div style="font-size:11px;color:var(--text-light);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + UI.esc(f.name) + ' · ' + SocialBranch._fmtSize(f.size) + '</div>'
      +   captionArea
      +   '<div style="display:flex;flex-wrap:wrap;gap:4px;">' + netChips + '</div>'
      +   '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
      +     '<label style="font-size:11px;color:var(--text-light);">When:</label>'
      +     '<input type="datetime-local" value="' + dtVal + '" onchange="SocialBranch._bulkSetWhen(\'' + f.id + '\',this.value)" style="padding:5px 8px;border:1px solid var(--border);border-radius:6px;font-size:12px;">'
      +     '<button onclick="SocialBranch._bulkRemove(\'' + f.id + '\')" style="margin-left:auto;background:none;border:none;color:#dc2626;font-size:12px;cursor:pointer;">Remove</button>'
      +   '</div>'
      + '</div>'
      + '</div>';
  },

  _fmtSize: function(b) {
    if (b < 1024) return b + 'B';
    if (b < 1024*1024) return (b/1024).toFixed(0) + 'KB';
    return (b/1024/1024).toFixed(1) + 'MB';
  },

  // ── Drop / pick handlers ────────────────────────────────
  _bulkOnDrop: function(ev) {
    var dt = ev.dataTransfer;
    var files = [];
    // Prefer items API if folders dropped
    if (dt.items && dt.items.length) {
      var entries = [];
      for (var i = 0; i < dt.items.length; i++) {
        var entry = dt.items[i].webkitGetAsEntry && dt.items[i].webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      if (entries.length) {
        SocialBranch._bulkWalkEntries(entries).then(function(fs) { SocialBranch._bulkAddFiles(fs); });
        return;
      }
    }
    if (dt.files) for (var j = 0; j < dt.files.length; j++) files.push(dt.files[j]);
    SocialBranch._bulkAddFiles(files);
  },

  _bulkWalkEntries: function(entries) {
    var collected = [];
    function walk(entry) {
      return new Promise(function(resolve) {
        if (entry.isFile) {
          entry.file(function(f) { collected.push(f); resolve(); }, function(){ resolve(); });
        } else if (entry.isDirectory) {
          var reader = entry.createReader();
          reader.readEntries(function(children) {
            Promise.all(children.map(walk)).then(function(){ resolve(); });
          }, function(){ resolve(); });
        } else { resolve(); }
      });
    }
    return Promise.all(entries.map(walk)).then(function(){ return collected; });
  },

  _bulkOnPick: function(ev) {
    var files = [];
    for (var i = 0; i < ev.target.files.length; i++) files.push(ev.target.files[i]);
    SocialBranch._bulkAddFiles(files);
    ev.target.value = '';
  },

  _bulkAddFiles: function(rawFiles) {
    if (!rawFiles || !rawFiles.length) return;
    // Filter to images/videos only, drop oversized
    var MAX = 10 * 1024 * 1024;
    var keep = rawFiles.filter(function(f) {
      if (!f.type) return false;
      if (!/^(image|video)\//.test(f.type)) return false;
      if (f.size > MAX) { UI.toast('Skipped (>10MB): ' + f.name, 'error'); return false; }
      return true;
    });
    if (!keep.length) { UI.toast('No usable files.', 'error'); return; }
    // Read each as data URL
    var b = SocialBranch._bulk;
    var promises = keep.map(function(f) {
      return new Promise(function(resolve) {
        var reader = new FileReader();
        reader.onload = function() {
          resolve({
            id: 'bf_' + Date.now() + '_' + Math.random().toString(36).slice(2,8),
            name: f.name,
            size: f.size,
            type: /^video\//.test(f.type) ? 'video' : 'image',
            dataUrl: reader.result,
            caption: '',
            captionLoading: false,
            captionError: false,
            networks: [],
            scheduledAt: null
          });
        };
        reader.onerror = function(){ resolve(null); };
        reader.readAsDataURL(f);
      });
    });
    Promise.all(promises).then(function(items) {
      items.filter(Boolean).forEach(function(it) { b.files.push(it); });
      UI.toast('Added ' + items.filter(Boolean).length + ' file' + (items.length === 1 ? '' : 's') + ' — AI is captioning…');
      // v427: AI takes over — straight to Step 2 review with auto-captions, defaults, and stagger.
      // No intermediate button click required. Doug just uploads + audits.
      SocialBranch._bulkAiCaptionAll();
    });
  },

  _bulkRemove: function(id) {
    var b = SocialBranch._bulk;
    b.files = b.files.filter(function(f){ return f.id !== id; });
    if (b.step === 2 && !b.files.length) b.step = 1;
    loadPage('socialbranch');
  },

  _bulkClear: function() {
    if (!confirm('Clear all files?')) return;
    SocialBranch._bulk = { step: 1, files: [] };
    loadPage('socialbranch');
  },

  _bulkBack: function() {
    SocialBranch._bulk.step = 1;
    loadPage('socialbranch');
  },

  // Default each file: tomorrow 10am + index*1day, networks = those that accept its type
  _bulkApplyDefaults: function() {
    var b = SocialBranch._bulk;
    var base = new Date();
    base.setDate(base.getDate() + 1);
    base.setHours(10, 0, 0, 0);
    b.files.forEach(function(f, i) {
      if (!f.scheduledAt) {
        var d = new Date(base.getTime());
        d.setDate(d.getDate() + i);
        f.scheduledAt = d.toISOString();
      }
      if (!f.networks || !f.networks.length) {
        f.networks = SocialBranch.NETWORKS.filter(function(n) {
          if (f.type === 'video') return n.accepts === 'video' || n.accepts === 'both';
          return n.accepts === 'image' || n.accepts === 'both';
        }).map(function(n){ return n.id; });
      }
    });
  },

  _bulkProceed: function(_skipAi) {
    if (!SocialBranch._bulk.files.length) { UI.toast('Add some files first.', 'error'); return; }
    SocialBranch._bulkApplyDefaults();
    SocialBranch._bulk.step = 2;
    loadPage('socialbranch');
  },

  // ── Per-row state setters ───────────────────────────────
  _bulkSetCaption: function(id, val) {
    var f = SocialBranch._bulk.files.find(function(x){ return x.id === id; });
    if (f) { f.caption = val; f.captionError = false; }
  },
  _bulkSetWhen: function(id, val) {
    var f = SocialBranch._bulk.files.find(function(x){ return x.id === id; });
    if (!f) return;
    if (!val) { f.scheduledAt = null; return; }
    var d = new Date(val);
    if (!isNaN(d.getTime())) f.scheduledAt = d.toISOString();
  },
  _bulkToggleNet: function(id, netId) {
    var f = SocialBranch._bulk.files.find(function(x){ return x.id === id; });
    if (!f) return;
    f.networks = f.networks || [];
    var i = f.networks.indexOf(netId);
    if (i >= 0) f.networks.splice(i, 1); else f.networks.push(netId);
    loadPage('socialbranch');
  },

  // ── AI captioning ───────────────────────────────────────
  _bulkAiCaptionAll: function() {
    var b = SocialBranch._bulk;
    if (!b.files.length) return;
    SocialBranch._bulkApplyDefaults();
    b.step = 2;
    // Mark all loading and render
    b.files.forEach(function(f){ if (!f.caption) f.captionLoading = true; });
    loadPage('socialbranch');
    // Run with concurrency cap of 5
    var queue = b.files.filter(function(f){ return f.captionLoading; }).slice();
    var active = 0;
    function next() {
      if (!queue.length) return;
      while (active < 5 && queue.length) {
        var f = queue.shift();
        active++;
        SocialBranch._bulkAiCaptionOne(f).finally(function() {
          active--;
          // Re-render incrementally so spinners clear
          loadPage('socialbranch');
          next();
        });
      }
    }
    next();
  },

  _bulkAiCaptionOne: function(f) {
    var hint = f.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ');
    var promptText = 'Write a short, friendly social caption for a tree-service company\'s Facebook/Instagram post showing "' + hint + '". Include 2-3 relevant hashtags. 100-180 chars. No emojis. Return JUST the caption text, no preamble.';
    var url = (localStorage.getItem('bm-supabase-url') || '') + '/functions/v1/ai-chat';
    var key = localStorage.getItem('bm-supabase-key') || '';
    return fetch(url, {
      method: 'POST',
      headers: { 'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: promptText, max_tokens: 220 })
    }).then(function(r){ return r.json(); }).then(function(d) {
      var text = d.text || d.response || d.completion || (d.content && d.content[0] && d.content[0].text) || '';
      if (!text) throw new Error('no text');
      f.caption = String(text).trim().replace(/^["']|["']$/g,'');
      f.captionLoading = false;
      f.captionError = false;
    }).catch(function() {
      f.captionLoading = false;
      f.captionError = true;
      f.caption = '';
    });
  },

  // ── Schedule / save ─────────────────────────────────────
  _bulkScheduleAll: function() {
    var b = SocialBranch._bulk;
    if (!b.files.length) return;
    // Validate: each file needs at least 1 network and a date
    var missing = b.files.filter(function(f){ return !f.networks || !f.networks.length || !f.scheduledAt; });
    if (missing.length) {
      if (!confirm(missing.length + ' post(s) are missing networks or a date. Continue and skip those?')) return;
    }
    var ready = b.files.filter(function(f){ return f.networks && f.networks.length && f.scheduledAt; });
    if (!ready.length) { UI.toast('Nothing to schedule.', 'error'); return; }
    SocialBranch._bulkProcess(ready, 'scheduled');
  },

  _bulkSaveAllDrafts: function() {
    var b = SocialBranch._bulk;
    if (!b.files.length) return;
    SocialBranch._bulkProcess(b.files.slice(), 'draft');
  },

  _bulkProcess: function(files, status) {
    UI.toast('Uploading ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…');
    // Upload all media in parallel (already capped by Supabase API behavior)
    var uploads = files.map(function(f) {
      return SocialBranch._uploadMediaToPublicUrls([f.dataUrl]).then(function(urls) {
        return { f: f, url: urls[0] };
      });
    });
    Promise.all(uploads).then(function(results) {
      var posts = SocialBranch._getPosts();
      var added = 0;
      results.forEach(function(r) {
        var p = {
          id: 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2,8),
          caption: r.f.caption || '',
          media: [r.url],
          networks: r.f.networks || [],
          scheduledAt: r.f.scheduledAt || null,
          status: status,
          createdAt: new Date().toISOString()
        };
        posts.unshift(p);
        added++;
      });
      SocialBranch._setPosts(posts);
      UI.toast((status === 'scheduled' ? 'Scheduled ' : 'Saved ') + added + ' post' + (added === 1 ? '' : 's') + '.');
      // Reset + jump
      SocialBranch._bulk = { step: 1, files: [] };
      SocialBranch._tab = (status === 'scheduled' ? 'calendar' : 'dashboard');
      loadPage('socialbranch');
    }).catch(function(e) {
      UI.toast('Upload failed: ' + (e.message || e), 'error');
    });
  },

  // ─────────────────────────────────────────────────────────
  // AI CAPTION WRITER — uses existing AI integration
  // ─────────────────────────────────────────────────────────
  _aiCaption: function() {
    var ta = document.getElementById('sb-caption'); if (!ta) return;
    var seed = prompt('Describe the post in a few words (e.g. "80ft oak removal in Yorktown, crane, sunny day"):');
    if (!seed) return;
    var btn = document.getElementById('sb-ai-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Writing…'; }
    var prompt_ = 'Write a social-media caption for Second Nature Tree Service in Peekskill NY. The subject is: "' + seed + '". Tone: friendly, direct, local-pride. Under 200 words. End with: "Call for a free estimate: (914) 391-5233 · peekskilltree.com". No emojis. Two or three short paragraphs.';
    // Use bmAIKey helper (server-managed or local). Call AI provider via Supabase edge function if available, else direct.
    var edgeUrl = (localStorage.getItem('bm-supabase-url') || '') + '/functions/v1/ai-chat';
    var key = localStorage.getItem('bm-supabase-key') || '';
    fetch(edgeUrl, {
      method: 'POST',
      headers: { 'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: prompt_, max_tokens: 400 })
    }).then(function(r) { return r.json(); })
      .then(function(d) {
        var text = d.text || d.response || d.completion || (d.content && d.content[0] && d.content[0].text) || '';
        if (!text) throw new Error('No text in response');
        ta.value = text.trim();
        ta.dispatchEvent(new Event('input'));
        UI.toast('Caption written. Edit as needed.');
      })
      .catch(function(e) { UI.toast('AI caption failed: ' + String(e.message || e), 'error'); })
      .finally(function() { if (btn) { btn.disabled = false; btn.textContent = 'AI Caption'; } });
  },

  // ─────────────────────────────────────────────────────────
  // EDIT scheduled post — _editPost already exists.
  // Add _rescheduleInline for quick time tweak without opening compose.
  // ─────────────────────────────────────────────────────────
  _rescheduleInline: function(postId) {
    var p = SocialBranch._getPosts().find(function(x){ return x.id === postId; });
    if (!p) return;
    var current = p.scheduledAt ? SocialBranch._localInput(p.scheduledAt) : '';
    var v = prompt('New date/time (YYYY-MM-DDTHH:MM, 24h):\n\nExample: 2026-05-15T14:30', current);
    if (!v) return;
    var d = new Date(v);
    if (isNaN(d.getTime())) { UI.toast('Invalid date.', 'error'); return; }
    var mate = p.status === 'scheduled' ? SocialBranch._mate(p) : null;
    p.scheduledAt = d.toISOString();
    p.status = 'scheduled';
    SocialBranch._upsertPost(p);
    SocialBranch._moveMate(mate, p.scheduledAt);
    UI.toast('Rescheduled for ' + d.toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short'}));
    loadPage('socialbranch');
  },

  _getConnectedNetworks: function() {
    var connected = [];
    var webhook = (SocialBranch._webhook() || '').length > 10;
    var gmbToken = (localStorage.getItem('bm-gmb-access-token') || '').length > 20;
    // v1221: native server-side connections (Facebook / Instagram / Google Business)
    var native = SocialBranch._nativeStatus();
    Object.keys(native).forEach(function(k) { if (native[k] && connected.indexOf(k) < 0) connected.push(k); });
    // Webhook implicitly reaches every network you've wired in the Zap
    if (webhook) SocialBranch.NETWORKS.forEach(function(n) { if (connected.indexOf(n.id) < 0) connected.push(n.id); });
    if (gmbToken && connected.indexOf('gmb') < 0) connected.push('gmb');
    return connected;
  },

  // ── v1221 NATIVE CONNECTIONS (server-side OAuth; tokens never touch the browser) ──
  // Status cache: { facebook:{name,since}|null, instagram:…, gmb:… } from the
  // social-connect edge fn. Refreshed on every Marketing page load.
  _SOCIAL_FN: 'https://ltpivkqahvplapyagljt.supabase.co/functions/v1',
  _nativeStatus: function() {
    try { return JSON.parse(localStorage.getItem('bm-social-native') || '{}') || {}; } catch (e) { return {}; }
  },
  _nativeConfigured: function() {
    try { return JSON.parse(localStorage.getItem('bm-social-native-cfg') || '{}') || {}; } catch (e) { return {}; }
  },
  _fetchNativeStatus: function(cb) {
    var tid = (typeof DB !== 'undefined' && DB.getTenantId) ? DB.getTenantId() : null;
    if (!tid) { if (cb) cb(); return; }
    fetch(SocialBranch._SOCIAL_FN + '/social-connect?status=1&tenant=' + encodeURIComponent(tid))
      .then(function(r) { return r.json(); })
      .then(function(j) {
        if (j && j.status) {
          localStorage.setItem('bm-social-native', JSON.stringify(j.status));
          localStorage.setItem('bm-social-native-cfg', JSON.stringify(j.configured || {}));
        }
        if (cb) cb(j);
      })
      .catch(function() { if (cb) cb(); });
  },
  _connectNative: function(net) {
    var tid = (typeof DB !== 'undefined' && DB.getTenantId) ? DB.getTenantId() : null;
    if (!tid) { UI.toast('Sign in first', 'error'); return; }
    var ret = window.location.origin + window.location.pathname + '#socialbranch';
    window.location.href = SocialBranch._SOCIAL_FN + '/social-connect?net=' + encodeURIComponent(net)
      + '&tenant=' + encodeURIComponent(tid) + '&return=' + encodeURIComponent(ret);
  },
  _disconnectNative: function(network) {
    var tid = (typeof DB !== 'undefined' && DB.getTenantId) ? DB.getTenantId() : null;
    if (!tid) return;
    if (!confirm('Disconnect ' + network + '? Scheduled posts to it will stop.')) return;
    fetch(SocialBranch._SOCIAL_FN + '/social-connect', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant: tid, action: 'disconnect', network: network })
    }).then(function(r) { return r.json(); }).then(function(j) {
      if (j && j.status) localStorage.setItem('bm-social-native', JSON.stringify(j.status));
      UI.toast('Disconnected.');
      SocialBranch._tab = 'accounts'; loadPage('socialbranch');
    }).catch(function() { UI.toast('Could not disconnect — try again.', 'error'); });
  },
  // Handle the ?social=meta|google&ok=1|0&msg=… the OAuth callback appends.
  _handleConnectReturn: function() {
    var q = window.location.search || '';
    if (q.indexOf('social=') < 0) return false;
    var p = new URLSearchParams(q);
    var ok = p.get('ok') === '1';
    var msg = p.get('msg') || '';
    try { history.replaceState(null, '', window.location.pathname + '#socialbranch'); } catch (e) {}
    UI.toast(ok ? ('Connected — ' + msg) : ('Connection failed: ' + msg), ok ? 'success' : 'error');
    SocialBranch._tab = 'accounts';
    SocialBranch._fetchNativeStatus(function() { loadPage('socialbranch'); });
    return true;
  },

  // Fires scheduled posts that are due — call on app load
  runScheduler: function() {
    var posts = SocialBranch._getPosts();
    var now = Date.now();
    var due = posts.filter(function(p) {
      return p.status === 'scheduled' && p.scheduledAt && new Date(p.scheduledAt).getTime() <= now;
    });
    if (!due.length) return;
    due.forEach(function(p) {
      p.status = 'posting';
      SocialBranch._upsertPost(p);
      SocialBranch._publishNow(p);
    });
  }
};

// Kick the scheduler on app load + every 60s
if (typeof window !== 'undefined') {
  setTimeout(function() { try { SocialBranch.runScheduler(); } catch(e){} }, 5000);
  setInterval(function() { try { SocialBranch.runScheduler(); } catch(e){} }, 60000);
}
