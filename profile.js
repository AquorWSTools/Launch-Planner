// Profile circle shown beside Sign out on every page: <lp-profile></lp-profile>.
// Hovering (or clicking) it opens a small menu with "Profile" (profile.html) and "Dashboard" (home.html).
// It also keeps everyone's profiles in window.LP_PROFILES and fires an "lp-profiles" window event
// when they change, so pages can show preferred names, roles and time off wherever a person is mentioned.
(function () {
  if (window.customElements.get('lp-profile')) return;
  window.LP_PROFILES = window.LP_PROFILES || {};
  var LOGIN_DOMAIN = 'aquorwatersystems.com';
  // Team sign-in names (the part before the @). Keep in sync with OWNER_KEYS in planner.html.
  var TEAM_KEYS = ['leif', 'cameron', 'ronan', 'bailey', 'kamil', 'megan', 'aiyoko'];
  // Product manager / admin: sees the Team page and sets the company-wide holidays.
  var ADMIN_KEYS = ['bailey'];
  var adminOf = function (email) { var e = String(email || '').toLowerCase().split('@'); return e[1] === LOGIN_DOMAIN && ADMIN_KEYS.indexOf(e[0]) >= 0; };
  window.lpIsAdmin = function () { return adminOf(window.LP_USER && window.LP_USER.email); };
  // Holidays that apply to every project. They are kept on the admin's own profile, which everyone can read
  // and only that admin can change. Each is { date, end?, name }.
  window.lpTeamHolidays = function () {
    var out = [];
    Object.keys(window.LP_PROFILES || {}).forEach(function (k) { if (adminOf(k)) (window.LP_PROFILES[k].teamHolidays || []).forEach(function (h) { if (h && h.date) out.push(h); }); });
    return out;
  };
  // "@meg" -> 'megan' when exactly one teammate matches by sign-in name or preferred name; '' when none or several.
  window.lpMatchTeammate = function (text) {
    var t = String(text || '').trim().replace(/^@+/, '').toLowerCase().split('@')[0];
    if (!t) return '';
    var names = function (k) { var p = window.lpProfile(k); return [k].concat(p && p.name ? [String(p.name).toLowerCase()] : []); };
    var exact = TEAM_KEYS.filter(function (k) { return names(k).indexOf(t) >= 0; });
    if (exact.length === 1) return exact[0];
    var pre = TEAM_KEYS.filter(function (k) { return names(k).some(function (n) { return n.indexOf(t) === 0; }); });
    return pre.length === 1 ? pre[0] : '';
  };
  // Look up a profile by sign-in email or by team key (the part before the @).
  window.lpProfile = function (who) {
    var k = String(who || '').trim().toLowerCase();
    if (!k) return null;
    return window.LP_PROFILES[k.indexOf('@') >= 0 ? k : k + '@' + LOGIN_DOMAIN] || null;
  };
  window.lpInitials = function (name, email) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length) return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
    return (String(email || '?')[0] || '?').toUpperCase();
  };
  // Square-crop and shrink a chosen image so it is small enough to store with the profile.
  window.lpShrinkImage = function (file, size) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('Choose an image file.'));
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var side = Math.min(img.naturalWidth, img.naturalHeight);
        var c = document.createElement('canvas'); c.width = size; c.height = size;
        c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That image could not be read.')); };
      img.src = url;
    });
  };
  // Time-off ranges ({start, end} as YYYY-MM-DD) of a person that touch the given date range.
  window.lpTimeOff = function (who, startISO, endISO) {
    var p = window.lpProfile(who);
    return ((p && p.ooo) || []).filter(function (x) { return x && x.start && (x.end || x.start) >= startISO && x.start <= endISO; });
  };
  function el(tag, style, text) { var e = document.createElement(tag); if (style) e.style.cssText = style; if (text != null) e.textContent = text; return e; }

  class LpProfile extends HTMLElement {
    connectedCallback() {
      if (this._ready) return;
      this._ready = true;
      this.s = { user: null, open: false };
      this.style.cssText = 'position:relative;display:inline-flex;flex-shrink:0;';
      this.addEventListener('mouseenter', () => { clearTimeout(this._t); this.setOpen(true); });
      this.addEventListener('mouseleave', () => { clearTimeout(this._t); this._t = setTimeout(() => this.setOpen(false), 180); });
      document.addEventListener('mousedown', (e) => { if (this.s.open && !this.contains(e.target)) this.setOpen(false); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.s.open) this.setOpen(false); });
      this.render();
      import('./firebase-db.js').then((db) => {
        db.watchAuth((user) => {
          this.s.user = user; window.LP_USER = user || null; this.render();
          if (user && !this._unsub && db.watchProfiles) {
            this._unsub = db.watchProfiles((list) => {
              var map = {}; list.forEach(function (p) { map[String(p.id).toLowerCase()] = p; });
              window.LP_PROFILES = map;
              // First sign-in: leave a small record so the rest of the tool knows this person has an account
              // (owner lists only offer people who do). Done once; nothing is sent to anyone.
              var me = String(user.email || '').toLowerCase();
              if (me && !map[me] && !this._joined && db.saveProfile) {
                this._joined = true;
                db.saveProfile(me, { joinedAt: new Date().toISOString() }).catch(function (err) { console.warn('Could not record first sign-in', err); });
              }
              window.dispatchEvent(new CustomEvent('lp-profiles'));
              this.render();
            }, function (err) { console.warn('Profiles could not be loaded', err); });
          }
        });
      });
      window.addEventListener('lp-profiles', () => this.render());
    }
    setOpen(open) { if (this.s.open === open) return; this.s.open = open; this.render(); }
    mine() { var u = this.s.user; return (u && window.LP_PROFILES[String(u.email || '').toLowerCase()]) || {}; }
    render() {
      var s = this.s, u = s.user;
      this.textContent = '';
      if (!u) return;
      var m = this.mine();
      var btn = el('button', 'width:36px;height:36px;padding:0;border:1px solid var(--border-default);border-radius:50%;background:var(--surface-page);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;');
      btn.type = 'button'; btn.setAttribute('aria-label', 'Profile menu'); btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', s.open ? 'true' : 'false');
      var a = el('span', 'width:30px;height:30px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;overflow:hidden;background:var(--water-blue);color:#fff;font-family:var(--font-body);font-weight:700;font-size:12px;line-height:1;');
      if (m.photo) { var im = el('img', 'width:100%;height:100%;object-fit:cover;display:block;'); im.src = m.photo; im.alt = ''; a.appendChild(im); }
      else a.textContent = window.lpInitials(m.name, u.email);
      btn.appendChild(a);
      btn.onclick = () => this.setOpen(!s.open);
      this.appendChild(btn);
      if (!s.open) return;

      // The wrapper's top padding bridges the gap to the circle so the menu stays open while the pointer moves down.
      var wrap = el('div', 'position:absolute;right:0;top:36px;padding-top:8px;z-index:60;');
      var menu = el('div', 'min-width:210px;background:var(--surface-page);border:1px solid var(--border-default);border-radius:var(--radius-md);box-shadow:0 4px 16px rgba(0,0,0,0.12);overflow:hidden;font-family:var(--font-body);text-align:left;');
      menu.setAttribute('role', 'menu');
      var head = el('div', 'padding:10px 14px;border-bottom:1px solid var(--border-default);display:flex;flex-direction:column;gap:2px;');
      head.appendChild(el('span', 'font-size:14px;font-weight:700;color:var(--text-primary);', m.name || String(u.email || '').split('@')[0]));
      head.appendChild(el('span', 'font-size:12px;color:var(--text-secondary);overflow-wrap:anywhere;', m.role || u.email || ''));
      menu.appendChild(head);
      [['Profile', 'profile.html'], ['Dashboard', 'home.html']].concat(window.lpIsAdmin() ? [['Team', 'team.html']] : []).forEach(function (it) {
        var link = el('a', 'display:block;padding:10px 14px;font-size:14px;font-weight:600;color:var(--text-primary);text-decoration:none;white-space:nowrap;', it[0]);
        link.href = it[1]; link.setAttribute('role', 'menuitem');
        link.onmouseenter = function () { link.style.background = 'var(--surface-sunken)'; };
        link.onmouseleave = function () { link.style.background = 'none'; };
        menu.appendChild(link);
      });
      wrap.appendChild(menu);
      this.appendChild(wrap);
    }
  }
  window.customElements.define('lp-profile', LpProfile);

  // Settings gear for pages without their own: <lp-settings></lp-settings>.
  // Same choices as the gear on All projects; each is saved in this browser and announced with an "lp-settings" window event.
  function pref(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function setPref(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  var GEAR = '<svg class="lp-ico" width="24" height="24" viewBox="4 4 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;display:block;"><g transform="translate(-203 -28)"><path d="M220.192 33C220.668 33.0002 221.078 33.3361 221.172 33.8027L221.496 35.4194C221.5 35.4395 221.515 35.4551 221.535 35.4609C221.55 35.4654 221.565 35.4701 221.58 35.4746C221.672 35.5025 221.763 35.5337 221.854 35.5645C221.896 35.5786 221.939 35.5916 221.98 35.6064C222.067 35.6371 222.152 35.6699 222.237 35.7031C222.297 35.7264 222.357 35.7498 222.416 35.7744C222.433 35.7815 222.451 35.7877 222.468 35.7949C222.522 35.8178 222.574 35.8433 222.628 35.8672C222.687 35.8933 222.746 35.9188 222.804 35.9463C222.868 35.9768 222.932 36.0091 222.995 36.041C223.066 36.0765 223.136 36.112 223.206 36.1494C223.259 36.1778 223.311 36.2079 223.363 36.2373C223.366 36.239 223.37 36.239 223.373 36.237L224.701 35.3115C225.099 35.0345 225.638 35.0822 225.98 35.4248L227.445 36.8896C227.785 37.229 227.835 37.7622 227.565 38.1592L226.769 39.3321C226.71 39.4191 226.704 39.5334 226.756 39.625C226.789 39.6833 226.822 39.7416 226.854 39.8008C226.885 39.8599 226.915 39.9198 226.945 39.9795C226.98 40.0487 227.015 40.1183 227.048 40.1885C227.075 40.2462 227.102 40.3041 227.128 40.3623C227.165 40.446 227.202 40.5301 227.237 40.6152C227.25 40.6463 227.262 40.6778 227.274 40.709C227.317 40.8159 227.359 40.9233 227.397 41.0322C227.406 41.0568 227.413 41.0818 227.422 41.1064C227.499 41.3315 227.687 41.5033 227.921 41.5473L229.184 41.7852C229.656 41.874 229.999 42.2875 229.999 42.7686V45.0605C229.999 45.5365 229.663 45.946 229.196 46.04L227.693 46.3426C227.627 46.3559 227.573 46.4051 227.555 46.4697C227.546 46.5006 227.538 46.5317 227.528 46.5625C227.504 46.6432 227.478 46.723 227.451 46.8027C227.429 46.8683 227.408 46.9339 227.385 46.999C227.361 47.0643 227.336 47.1288 227.312 47.1934C227.284 47.2651 227.257 47.3371 227.228 47.4082C227.209 47.4525 227.189 47.4961 227.17 47.54C227.128 47.6366 227.085 47.7328 227.04 47.8281C227.023 47.8632 227.005 47.8978 226.988 47.9326C226.939 48.0322 226.889 48.1314 226.836 48.2295C226.801 48.2937 226.805 48.3719 226.847 48.4317L227.715 49.6689C227.994 50.0665 227.947 50.6077 227.604 50.9512L226.19 52.3643C225.85 52.7044 225.316 52.7539 224.919 52.4824L223.66 51.6225C223.644 51.6116 223.623 51.611 223.606 51.6211C223.491 51.6909 223.374 51.7572 223.257 51.8213C223.251 51.8245 223.245 51.8279 223.239 51.8311C223.129 51.8907 223.018 51.9473 222.906 52.002C222.886 52.012 222.865 52.0223 222.845 52.0322C222.724 52.0899 222.603 52.1444 222.48 52.1963C222.473 52.1995 222.466 52.2029 222.458 52.2061C222.343 52.2545 222.227 52.3003 222.11 52.3438C222.084 52.3536 222.058 52.3635 222.031 52.373C221.92 52.4133 221.808 52.4507 221.695 52.4863C221.677 52.492 221.66 52.4983 221.642 52.5039C221.552 52.5318 221.484 52.6068 221.466 52.6992L221.172 54.1963C221.078 54.6629 220.668 54.9988 220.192 54.999H217.899C217.418 54.999 217.006 54.6563 216.917 54.1836L216.659 52.8188C216.632 52.672 216.523 52.5555 216.38 52.5117C216.341 52.4997 216.302 52.4861 216.264 52.4736C216.164 52.4414 216.064 52.4089 215.965 52.373C215.956 52.3697 215.946 52.3677 215.937 52.3643C215.892 52.348 215.849 52.3294 215.805 52.3125C215.726 52.2823 215.647 52.2513 215.569 52.2188C215.527 52.2012 215.486 52.1822 215.444 52.1641C215.352 52.1241 215.261 52.0833 215.17 52.04C215.133 52.0222 215.096 52.0037 215.059 51.9854C214.966 51.9395 214.873 51.8931 214.781 51.8438C214.742 51.8225 214.703 51.8001 214.664 51.7783C214.547 51.7132 214.402 51.7199 214.292 51.7952L213.158 52.5674C212.761 52.8366 212.229 52.7863 211.89 52.4473L210.424 50.9814C210.081 50.6388 210.034 50.0996 210.312 49.7021L211.217 48.4021C211.231 48.382 211.233 48.3555 211.221 48.334C211.195 48.2885 211.169 48.2433 211.145 48.1973C211.108 48.1285 211.073 48.0588 211.038 47.9893C211.016 47.9461 210.993 47.9039 210.972 47.8604C210.96 47.8356 210.949 47.8101 210.938 47.7852C210.914 47.7356 210.892 47.6856 210.87 47.6357C210.836 47.5604 210.803 47.4847 210.771 47.4082C210.744 47.3428 210.719 47.2769 210.693 47.2109C210.665 47.1368 210.636 47.0624 210.609 46.9873C210.593 46.9406 210.577 46.8936 210.562 46.8467C210.53 46.7525 210.498 46.6581 210.47 46.5625C210.46 46.5316 210.451 46.5007 210.442 46.4697C210.424 46.4052 210.372 46.3559 210.306 46.3427L208.803 46.04C208.336 45.946 208 45.5365 208 45.0605V42.7686C208 42.2875 208.343 41.874 208.815 41.7852L210.124 41.5386C210.329 41.4999 210.495 41.3493 210.562 41.1514C210.577 41.1045 210.593 41.0574 210.609 41.0107C210.636 40.9356 210.665 40.8613 210.693 40.7871C210.719 40.7212 210.744 40.6553 210.771 40.5898C210.803 40.5134 210.836 40.4377 210.87 40.3623C210.892 40.3125 210.914 40.2624 210.938 40.2129C210.974 40.1343 211.014 40.0568 211.053 39.9795C211.083 39.9198 211.113 39.8599 211.145 39.8008C211.176 39.7429 211.208 39.686 211.24 39.6289C211.269 39.5776 211.297 39.5255 211.327 39.4746L211.383 39.3818C211.389 39.3711 211.389 39.3576 211.382 39.3473L210.516 38.0801C210.244 37.683 210.294 37.1488 210.634 36.8086L212.048 35.3945C212.391 35.0514 212.932 35.0044 213.329 35.2832L214.526 36.1244C214.61 36.1833 214.719 36.1879 214.81 36.1396C214.867 36.109 214.925 36.0801 214.983 36.0508C215.056 36.0138 215.13 35.9774 215.204 35.9424C215.251 35.9201 215.299 35.8984 215.347 35.877C215.436 35.8369 215.525 35.7979 215.615 35.7607C215.65 35.7464 215.686 35.7327 215.721 35.7188C215.819 35.68 215.917 35.6428 216.017 35.6074C216.06 35.592 216.104 35.5772 216.147 35.5625C216.248 35.5286 216.348 35.4955 216.45 35.4652C216.451 35.4649 216.451 35.4647 216.452 35.4644C216.453 35.464 216.453 35.4638 216.454 35.4636C216.486 35.454 216.519 35.4457 216.551 35.4365C216.589 35.4255 216.619 35.3949 216.626 35.3554L216.917 33.8154C217.006 33.3427 217.418 33 217.899 33H220.192Z"></path><circle cx="219" cy="43.9991" r="3.69048"></circle></g></svg>';
  class LpSettings extends HTMLElement {
    connectedCallback() {
      // While the page is still being parsed this is the copy inside the page template, which the template
      // engine reads and replaces; drawing into it would leak a stray button into the template.
      if (this._ready || document.readyState === 'loading') return;
      this._ready = true; this.open = false;
      this.style.cssText = 'position:relative;display:inline-flex;flex-shrink:0;';
      document.addEventListener('mousedown', (e) => { if (this.open && !this.contains(e.target)) { this.open = false; this.render(); } });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open) { this.open = false; this.render(); } });
      this.render();
    }
    change(k, v) {
      setPref(k, v);
      if (k === 'lp-numeric-dates') window.__LP_NUMERIC = v === '1';
      window.dispatchEvent(new CustomEvent('lp-settings', { detail: { key: k, value: v } }));
      this.render();
    }
    render() {
      this.textContent = '';
      var btn = el('button', 'width:32px;height:32px;display:flex;align-items:center;justify-content:center;border:1px solid var(--border-default);background:var(--surface-page);border-radius:var(--radius-sm);padding:0;color:var(--text-secondary);cursor:pointer;');
      btn.type = 'button'; btn.title = 'Settings'; btn.setAttribute('aria-label', 'Settings'); btn.setAttribute('aria-expanded', this.open ? 'true' : 'false');
      btn.innerHTML = GEAR;
      btn.onclick = () => { this.open = !this.open; this.render(); };
      this.appendChild(btn);
      if (!this.open) return;
      var panel = el('div', 'position:absolute;right:0;top:40px;width:280px;max-width:calc(100vw - 32px);background:var(--surface-page);border:1px solid var(--border-default);border-radius:var(--radius-md);box-shadow:0 8px 24px rgba(0,0,0,0.14);z-index:60;padding:12px;display:flex;flex-direction:column;gap:8px;font-family:var(--font-body);text-align:left;');
      var first = true;
      var heading = (t) => { panel.appendChild(el('span', 'font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-secondary);' + (first ? 'padding:0 4px;' : 'padding:8px 4px 0;border-top:1px solid var(--border-default);margin-top:4px;'), t)); first = false; };
      var text = (label, desc) => { var w = el('span', 'display:flex;flex-direction:column;gap:2px;'); w.appendChild(el('span', 'font-size:14px;font-weight:700;color:var(--text-primary);', label)); w.appendChild(el('span', 'font-size:12px;color:var(--text-secondary);line-height:1.4;', desc)); return w; };
      var radio = (k, v, on, label, desc) => {
        var b = el('button', 'display:flex;gap:10px;align-items:flex-start;text-align:left;width:100%;padding:10px;border:1px solid ' + (on ? 'var(--water-blue)' : 'var(--border-default)') + ';background:' + (on ? '#E6F4FA' : 'var(--surface-page)') + ';border-radius:var(--radius-sm);cursor:pointer;font-family:var(--font-body);');
        b.type = 'button';
        var dot = el('span', 'width:16px;height:16px;flex-shrink:0;margin-top:1px;border-radius:50%;border:2px solid ' + (on ? 'var(--water-blue)' : 'var(--neutral-300)') + ';box-sizing:border-box;display:flex;align-items:center;justify-content:center;');
        dot.appendChild(el('span', 'width:6px;height:6px;border-radius:50%;background:' + (on ? 'var(--water-blue)' : 'transparent') + ';'));
        b.appendChild(dot); b.appendChild(text(label, desc));
        b.onclick = () => this.change(k, v);
        panel.appendChild(b);
      };
      var sw = (k, on, onV, offV, label, desc) => {
        var b = el('button', 'display:flex;justify-content:space-between;align-items:center;gap:12px;width:100%;padding:10px;border:1px solid var(--border-default);background:var(--surface-page);border-radius:var(--radius-sm);cursor:pointer;font-family:var(--font-body);text-align:left;');
        b.type = 'button'; b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', on ? 'true' : 'false');
        b.appendChild(text(label, desc));
        var track = el('span', 'position:relative;width:32px;height:18px;border-radius:9px;background:' + (on ? 'var(--water-blue)' : 'var(--neutral-300)') + ';flex-shrink:0;');
        track.appendChild(el('span', 'position:absolute;top:2px;left:' + (on ? '16px' : '2px') + ';width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,0.2);'));
        b.appendChild(track);
        b.onclick = () => this.change(k, on ? offV : onV);
        panel.appendChild(b);
      };
      var calm = pref('lp-view') === 'calm', chart = pref('lp-tl-default') === 'chart';
      heading('Display Preferences');
      radio('lp-view', 'standard', !calm, 'Standard', 'All deadline warnings, late tags and alerts.');
      radio('lp-view', 'calm', calm, 'Calm', 'Hides warning badges, late tags and alert banners.');
      heading('Date Format');
      sw('lp-numeric-dates', pref('lp-numeric-dates') === '1', '1', '0', 'Numeric dates', 'Show every date as MM.DD.YYYY.');
      heading('Home Page');
      sw('lp-home', pref('lp-home') === 'mywork', 'mywork', 'projects', 'Open on Dashboard', 'Start on your dashboard instead of All projects.');
      heading('Default View');
      radio('lp-tl-default', 'table', !chart, 'Table', 'Projected Timeline opens as a list of stages and dates.');
      radio('lp-tl-default', 'chart', chart, 'Visual', 'Projected Timeline opens as a bar chart.');
      heading('Backup');
      var bk = el('button', 'display:flex;gap:10px;align-items:flex-start;text-align:left;width:100%;padding:10px;border:1px solid var(--border-default);background:var(--surface-page);border-radius:var(--radius-sm);cursor:pointer;font-family:var(--font-body);');
      bk.type = 'button';
      bk.appendChild(text('Download Backup', 'Save a copy of every project to this computer.'));
      bk.onclick = () => window.lpDownloadBackup(bk);
      panel.appendChild(bk);
      this.appendChild(panel);
    }
  }
  window.customElements.define('lp-settings', LpSettings);

  window.lpDownloadBackup = async function (bk) {
        bk = bk || {};
        bk.disabled = true;
        try {
          var db = await import('./firebase-db.js');
          var data = await db.getBackup();
          var a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
          a.download = 'launch-planner-backup-' + new Date().toISOString().slice(0, 10) + '.json';
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
          if (window.lpToast) window.lpToast('Backup downloaded (' + data.projects.length + ' project' + (data.projects.length === 1 ? '' : 's') + ')');
        } catch (e) { if (window.lpToast) window.lpToast('Could not download the backup: ' + (e && e.message ? e.message : 'try again'), true); }
        bk.disabled = false;
  };
  document.addEventListener('click', function (e) { var b = e.target && e.target.closest ? e.target.closest('[data-lp-backup]') : null; if (b && !b.disabled) window.lpDownloadBackup(b); });

  // Slack bridge. The address of the Netlify site that runs netlify/functions/slack.mjs; while it is empty
  // nothing is sent to Slack and the rest of the tool works as before.
  window.LP_SLACK_URL = window.LP_SLACK_URL || 'https://productteamlaunchplanner.netlify.app';
  window.lpSlackOn = function () { return !!window.LP_SLACK_URL; };
  // lpSlack('dm', {...}) / lpSlack('share', {...}) -> { ok, error, skipped }. Never throws.
  window.lpSlack = async function (action, payload) {
    if (!window.LP_SLACK_URL) return { ok: false, skipped: true, error: 'Slack is not connected yet.' };
    try {
      var db = await import('./firebase-db.js');
      var token = db.getIdToken ? await db.getIdToken() : null;
      if (!token) return { ok: false, error: 'You are signed out.' };
      var me = window.LP_USER && window.lpProfile ? window.lpProfile(window.LP_USER.email) : null;
      var fromName = (me && me.name) || String((window.LP_USER && window.LP_USER.email) || '').split('@')[0].replace(/^./, function (c) { return c.toUpperCase(); });
      var r = await fetch(String(window.LP_SLACK_URL).replace(/\/+$/, '') + '/.netlify/functions/slack', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(Object.assign({ action: action, fromName: fromName }, payload || {})),
      });
      var data = await r.json().catch(function () { return null; });
      return data || { ok: false, error: 'Slack did not answer (' + r.status + ').' };
    } catch (e) { return { ok: false, error: 'Could not reach Slack.' }; }
  };
  // Has this person switched on a Slack notification in their profile? kind: assigned | late | ownerDone | ownerLate.
  window.lpWants = function (who, kind) { var p = window.lpProfile(who); return !!(p && p.notify && p.notify[kind]); };
  // Direct-message a teammate about something, but only if Slack is connected, they opted in to that kind,
  // and they are not the person doing it. `to` is a team key or email; o.due is YYYY-MM-DD; o.heading is the bold first line.
  // Resolves to { ok } / { ok:false, error } when a message was attempted, or { skipped:true } when none was due.
  window.lpNotify = function (to, kind, text, o) {
    var email = (String(to || '').indexOf('@') >= 0 ? String(to) : to + '@' + LOGIN_DOMAIN).toLowerCase();
    var me = String((window.LP_USER && window.LP_USER.email) || '').toLowerCase();
    if (!to || !window.lpSlackOn() || email === me || !window.lpWants(email, kind)) return Promise.resolve({ ok: false, skipped: true });
    // Automatic notices say on screen whether they went out, so a failed one is never silent.
    return window.lpSlackReminder(email, text, o).then(function (res) {
      if (res && !res.skipped) { var n = lpFirstName(email); window.lpToast(res.ok ? n + ' was notified in Slack' : 'Slack notice to ' + n + ' was not sent: ' + (res.error || 'unknown error'), !res.ok); }
      return res;
    });
  };
  function lpFirstName(email) { var pr = window.lpProfile ? window.lpProfile(email) : null; var n = (pr && pr.name) || String(email || '').split('@')[0]; n = String(n).trim().split(/\s+/)[0] || 'them'; return n.charAt(0).toUpperCase() + n.slice(1); }
  // The message itself. Use lpNotify, which checks the person's choices first.
  window.lpSlackReminder = function (to, text, o) {
    o = o || {};
    var email = String(to || '').indexOf('@') >= 0 ? to : to + '@' + LOGIN_DOMAIN;
    var d = o.due ? new Date(o.due + 'T00:00:00') : null;
    var link = o.projectId && /^https:/.test(location.href) ? new URL('planner.html?project=' + encodeURIComponent(o.projectId), location.href).href : '';
    return window.lpSlack('dm', { toEmail: email, text: text, heading: o.heading || '', project: o.projectName || '', stage: o.stage || '',
      due: d && !isNaN(d) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '', link: link });
  };
  // Small message that fades out, for "Sent to Slack" and its failures.
  window.lpToast = function (text, bad) {
    // Messages stack in one corner so several sends in a row can all be read.
    var box = document.getElementById('lp-toasts');
    if (!box) { box = el('div', 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:300;display:flex;flex-direction:column;align-items:center;gap:8px;max-width:calc(100vw - 32px);pointer-events:none;'); box.id = 'lp-toasts'; document.body.appendChild(box); }
    var t = el('div', 'display:flex;align-items:center;gap:10px;padding:10px 16px 10px 12px;border-radius:var(--radius-md);font-family:var(--font-body);font-size:14px;font-weight:600;box-shadow:0 6px 24px rgba(0,0,0,0.2);color:#fff;pointer-events:auto;background:' + (bad ? '#A8483F' : '#1E7B4B') + ';');
    t.appendChild(el('span', 'flex-shrink:0;width:20px;height:20px;border-radius:50%;background:rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;font-size:12px;line-height:1;', bad ? '!' : '\u2713'));
    t.appendChild(el('span', '', text));
    t.setAttribute('role', bad ? 'alert' : 'status'); box.appendChild(t);
    setTimeout(function () { t.remove(); }, bad ? 8000 : 4000);
  };

  // Confirm-and-comment pop-up before anything is posted to the team channel.
  // lpSlackShareDialog({ title, note, send: async (comment) => ({ ok, error }) })
  window.lpSlackShareDialog = function (o) {
    var prev = document.getElementById('lp-share'); if (prev) prev.remove();
    var btnCss = 'height:34px;padding:0 16px;border-radius:var(--radius-md);border:1px solid var(--border-default);background:var(--surface-page);font-family:var(--font-body);font-size:13px;font-weight:600;color:var(--text-primary);cursor:pointer;white-space:nowrap;';
    var overlay = el('div', 'position:fixed;inset:0;z-index:120;background:rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;padding:16px;font-family:var(--font-body);');
    overlay.id = 'lp-share'; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', o.title);
    var box = el('div', 'width:100%;max-width:440px;background:var(--surface-page);border-radius:var(--radius-lg);box-shadow:0 12px 40px rgba(0,0,0,0.25);padding:24px;display:flex;flex-direction:column;gap:12px;text-align:left;');
    box.appendChild(el('div', 'font-family:var(--font-display);font-weight:700;font-size:20px;color:var(--text-primary);', o.title));
    box.appendChild(el('div', 'font-size:13px;color:var(--text-secondary);margin-top:-6px;', o.note || ''));
    var msg = el('textarea', 'box-sizing:border-box;width:100%;min-height:80px;padding:10px;border:1px solid var(--neutral-300);border-radius:var(--radius-sm);background:var(--surface-page);font-family:var(--font-body);font-size:14px;color:var(--text-primary);resize:vertical;');
    msg.placeholder = 'Add a message (optional)'; msg.setAttribute('aria-label', 'Message');
    if (o.defaultMessage) msg.value = o.defaultMessage;
    var toIn = el('input', 'box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:1px solid var(--neutral-300);border-radius:var(--radius-sm);background:var(--surface-page);font-family:var(--font-body);font-size:14px;color:var(--text-primary);');
    toIn.type = 'text'; toIn.placeholder = o.personOnly ? 'Type @name' : 'Team channel, or type @name to send to one person'; toIn.setAttribute('aria-label', 'Send to'); toIn.autocomplete = 'off'; toIn.spellcheck = false;
    var toLab = el('label', 'display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:600;color:var(--text-primary);', 'Send to'); toLab.appendChild(toIn);
    var err = el('div', 'font-size:13px;color:var(--status-danger);');
    var actions = el('div', 'display:flex;justify-content:flex-end;gap:8px;');
    var cancel = el('button', btnCss, 'Cancel'); cancel.type = 'button';
    var ok = el('button', btnCss + 'background:var(--water-blue);border-color:var(--water-blue);color:#fff;', 'Post to channel'); ok.type = 'button';
    actions.appendChild(cancel); actions.appendChild(ok);
    // Optional choice of what to include (o.options: [{ value, label }]).
    var pick = null;
    if (o.options && o.options.length) {
      pick = el('select', 'box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:1px solid var(--neutral-300);border-radius:var(--radius-sm);background:var(--surface-page);font-family:var(--font-body);font-size:14px;color:var(--text-primary);cursor:pointer;');
      o.options.forEach(function (x) { var op = el('option', '', x.label); op.value = x.value; pick.appendChild(op); });
      var pickLab = el('label', 'display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:600;color:var(--text-primary);', o.optionsLabel || 'Include'); pickLab.appendChild(pick);
      box.appendChild(pickLab);
    }
    box.appendChild(toLab); box.appendChild(msg); box.appendChild(err); box.appendChild(actions); overlay.appendChild(box); document.body.appendChild(overlay);
    var toNote = el('span', 'font-size:12px;font-weight:600;');
    toLab.appendChild(toNote);
    // Says where it will go as you type: the channel, a recognised teammate, or nobody.
    var setOk = function () {
      var raw = toIn.value.trim(), k = window.lpMatchTeammate(raw), p = k ? window.lpProfile(k) : null;
      var name = k ? ((p && p.name) || k.replace(/^./, function (c) { return c.toUpperCase(); })) : '';
      if (!raw.replace(/^@+/, '') && o.personOnly) { toNote.textContent = 'Type a teammate\u2019s name, for example @megan'; toNote.style.color = 'var(--text-secondary)'; toIn.style.borderColor = 'var(--neutral-300)'; }
      else if (!raw.replace(/^@+/, '')) { toNote.textContent = '✓ Goes to the team channel'; toNote.style.color = 'var(--text-secondary)'; toIn.style.borderColor = 'var(--neutral-300)'; }
      else if (k) { toNote.textContent = '✓ Goes to ' + name + ' as a direct message'; toNote.style.color = 'var(--status-success)'; toIn.style.borderColor = 'var(--status-success)'; }
      else { toNote.textContent = '✗ No teammate matches “' + raw + '”'; toNote.style.color = 'var(--status-danger)'; toIn.style.borderColor = 'var(--status-danger)'; }
      ok.textContent = raw || o.personOnly ? 'Send' : 'Post to channel';
      ok.disabled = !k && (o.personOnly || !!raw.replace(/^@+/, '')); ok.style.opacity = ok.disabled ? '0.5' : '1';
    };
    toIn.oninput = setOk; setOk();
    var close = function () { overlay.remove(); document.removeEventListener('keydown', onKey); };
    var onKey = function (e) { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    cancel.onclick = close;
    ok.onclick = async function () {
      // A recognised teammate -> their team email; blank -> the team channel.
      var raw = toIn.value.trim().replace(/^@+/, ''), who = window.lpMatchTeammate(raw);
      if (raw && !who) { setOk(); return; }
      var toEmail = who ? who + '@' + LOGIN_DOMAIN : '';
      ok.disabled = true; cancel.disabled = true; ok.textContent = 'Sending…'; err.textContent = '';
      var res;
      // The pop-up is hidden while the picture is taken so it is not in the way.
      overlay.style.visibility = 'hidden';
      try { res = await o.send(msg.value.trim(), toEmail, pick ? pick.value : ''); } catch (e) { res = { ok: false, error: 'The picture could not be made.' }; }
      overlay.style.visibility = 'visible';
      if (res && res.ok) { close(); window.lpToast(toEmail ? 'Sent to ' + lpFirstName(toEmail) + ' in Slack' : 'Posted to the team channel in Slack'); }
      else { ok.disabled = false; cancel.disabled = false; setOk(); err.textContent = (res && res.error) || 'That could not be posted.'; window.lpToast('Not sent in Slack: ' + err.textContent, true); }
    };
    setTimeout(function () { msg.focus(); }, 0);
  };

  // Hover descriptions: a small dark box with a pointer, shown under (or above) any button after a short pause.
  // The words come from the button's title, else its aria-label, else its own text. The browser's plain
  // yellow tooltip is switched off for those elements so only one description shows.
  (function () {
    if (window.matchMedia && window.matchMedia('(hover: none)').matches) return; // touch screens have no hover
    var css = document.createElement('style');
    css.textContent = '#lp-tip{position:fixed;z-index:2147483000;left:0;top:0;pointer-events:none;opacity:0;transition:opacity .12s ease;'
      + 'background:#1E2228;color:#fff;font-family:var(--font-body);font-size:13px;font-weight:500;line-height:1.35;padding:6px 10px;border-radius:6px;'
      + 'max-width:260px;white-space:normal;text-align:left;box-shadow:0 4px 14px rgba(0,0,0,0.22);}'
      + '#lp-tip.on{opacity:1;}'
      + '#lp-tip i{position:absolute;width:10px;height:10px;background:#1E2228;transform:rotate(45deg);border-radius:2px;}';
    document.head.appendChild(css);
    var tip = null, arrow = null, cur = null, timer = 0;
    var SEL = 'button,[role="button"],summary,[title],[data-lp-tip]';
    function words(el) {
      if (el.hasAttribute('data-lp-notip')) return ''; // rows inside a menu that already say what they are
      var t = el.getAttribute('title');
      if (t) { // take over from the browser's own tooltip, keeping the name for screen readers
        el.setAttribute('data-lp-tip', t); el.removeAttribute('title');
        if (!el.getAttribute('aria-label') && !(el.textContent || '').trim()) el.setAttribute('aria-label', t);
      }
      t = el.getAttribute('data-lp-tip') || el.getAttribute('aria-label') || '';
      if (!t && (/^(BUTTON|SUMMARY)$/.test(el.tagName) || el.getAttribute('role') === 'button')) {
        // No description written for this button: fall back to its own label. Menu rows that already
        // carry a sentence of explanation are skipped, since repeating them adds nothing.
        t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t.length > 40) t = '';
      }
      return t.length > 140 ? '' : t;
    }
    function hide() { clearTimeout(timer); cur = null; if (tip) tip.className = ''; }
    function show(el, text) {
      if (!document.body.contains(el)) return;
      if (!tip) { tip = document.createElement('div'); tip.id = 'lp-tip'; tip.setAttribute('role', 'tooltip'); tip.setAttribute('data-png-skip', '1'); arrow = document.createElement('i'); document.body.appendChild(tip); }
      tip.textContent = text; tip.appendChild(arrow);
      var r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
      var below = r.bottom + 10 + h <= vh - 4 || r.top - 10 - h < 4;
      var cx = r.left + r.width / 2;
      var left = Math.max(8, Math.min(vw - w - 8, cx - w / 2));
      var top = below ? r.bottom + 10 : r.top - 10 - h;
      tip.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
      arrow.style.left = Math.max(8, Math.min(w - 18, cx - left - 5)) + 'px';
      arrow.style.top = below ? '-4px' : ''; arrow.style.bottom = below ? '' : '-4px';
      tip.className = 'on';
    }
    function target(e) { var t = e.target; return t && t.closest ? t.closest(SEL) : null; }
    function enter(e, wait) {
      var el = target(e);
      if (!el || el === cur) return;
      hide(); if (el.id === 'lp-tip') return;
      var text = words(el); if (!text) return;
      cur = el; timer = setTimeout(function () { if (cur === el) show(el, text); }, wait);
    }
    document.addEventListener('mouseover', function (e) { enter(e, 350); }, true);
    document.addEventListener('mouseout', function (e) { if (cur && (!e.relatedTarget || !cur.contains(e.relatedTarget))) hide(); }, true);
    document.addEventListener('focusin', function (e) { var t = e.target; if (t && t.matches && t.matches(':focus-visible')) enter(e, 150); }, true);
    document.addEventListener('focusout', hide, true);
    document.addEventListener('mousedown', hide, true);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hide(); }, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
  })();

  // Trash can delete icon: the lid lifts and tips when its button is hovered or focused.
  (function () {
    var css = document.createElement('style');
    css.textContent = '.lp-trash{overflow:visible;flex-shrink:0;color:var(--text-secondary);transition:color .15s ease;}'
      + 'button:hover .lp-trash,button:focus-visible .lp-trash{color:var(--status-danger);}'
      + '.lp-trash-lid{transform-box:fill-box;transform-origin:100% 100%;transition:transform .2s cubic-bezier(.3,1.4,.5,1);}'
      + 'button:hover .lp-trash-lid,button:focus-visible .lp-trash-lid{transform:translateY(-30px) rotate(15deg);}'
      + '@media (prefers-reduced-motion: reduce){.lp-trash-lid{transition:none;}}';
    document.head.appendChild(css);
  })();

  // Dropdowns: one look everywhere. The browser's own arrow sits tight against the edge, so it is replaced by a
  // drawn chevron set in from the right. A select marked data-noarrow (used while a picture is exported) is left plain.
  (function () {
    var chev = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8' fill='none' stroke='%239AA0A6' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M1.5 1.75 6 6.25l4.5-4.5'/%3E%3C/svg%3E\")";
    var css = document.createElement('style');
    css.textContent = 'select:not([data-noarrow]){-webkit-appearance:none !important;-moz-appearance:none !important;appearance:none !important;'
      + 'background-image:' + chev + ' !important;background-repeat:no-repeat !important;background-position:right 14px center !important;background-size:12px 8px !important;'
      + 'padding-right:38px !important;border-radius:var(--radius-md);text-overflow:ellipsis;}'
      + 'select:not([data-noarrow]):focus-visible{outline:none;border-color:var(--water-blue) !important;box-shadow:var(--focus-ring);}'
      + 'select:not([data-noarrow]):disabled{opacity:0.6;cursor:not-allowed;}';
    document.head.appendChild(css);
  })();

  // Three-dot export menus (<details class="lp-more">): same look everywhere, closed again after a choice
  // or a click elsewhere.
  (function () {
    var css = document.createElement('style');
    css.textContent = '.lp-more{position:relative;flex-shrink:0;display:inline-block;}'
      + '.lp-more>summary{list-style:none;width:32px;height:32px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;border:1px solid var(--border-default);background:var(--surface-page);border-radius:var(--radius-sm);font-size:16px;line-height:1;letter-spacing:1px;color:var(--text-secondary);font-family:var(--font-body);cursor:pointer;user-select:none;}'
      + '.lp-more>summary::-webkit-details-marker{display:none;}'
      + '.lp-more>summary:hover,.lp-more[open]>summary{background:var(--surface-sunken);color:var(--text-primary);}'
      + '.lp-more-menu{position:absolute;right:0;top:38px;background:var(--surface-page);border:1px solid var(--border-default);border-radius:var(--radius-md);box-shadow:0 4px 16px rgba(0,0,0,0.12);min-width:180px;z-index:40;overflow:hidden;text-align:left;}'
      + '.lp-more-menu button:hover{background:var(--surface-sunken) !important;}';
    document.head.appendChild(css);
    document.addEventListener('click', function (e) {
      var inside = e.target && e.target.closest ? e.target.closest('details.lp-more') : null;
      var picked = inside && e.target.closest('.lp-more-menu button');
      Array.prototype.forEach.call(document.querySelectorAll('details.lp-more[open]'), function (d) { if (d !== inside || picked) setTimeout(function () { d.removeAttribute('open'); }, 0); });
    });
    // The download menus that a page opens itself (marked data-dl-wrap) follow the same rule: only one menu is
    // open at a time, so a click anywhere outside an open one closes it by pressing its own button again.
    var closing = false;
    document.addEventListener('click', function (e) {
      if (closing) return;
      var here = e.target && e.target.closest ? e.target.closest('[data-dl-wrap]') : null;
      closing = true;
      try {
        Array.prototype.forEach.call(document.querySelectorAll('[data-dl-wrap]'), function (w) {
          if (w === here) return;
          var btns = w.querySelectorAll('button');
          if (btns.length > 1) btns[0].click();
        });
      } finally { closing = false; }
    });
  })();

  // "Send in Slack" for anything the tool can download. A button marked data-slack-send runs the very same
  // export as its Download twin; the file that export would have saved is caught here and offered to Slack instead.
  var armedUntil = 0;
  (function () {
    var css = document.createElement('style');
    // The rule lives in its own style tag and does not depend on a class on the page, because the page
    // template rewrites the page's classes when it redraws (which made these options vanish after one use).
    window.lpSlackRefresh = function () { css.textContent = window.lpSlackOn() ? '' : '[data-slack-send]{display:none !important;}'; };
    window.lpSlackRefresh();
    document.head.appendChild(css);
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-slack-send]') : null;
      if (b && window.lpSlackOn()) armedUntil = Date.now() + 20000;
    }, true);
    var realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && this.href && Date.now() < armedUntil) { armedUntil = 0; sendDownload(this.href, this.download); return; }
      return realClick.apply(this, arguments);
    };
    // PDF exports do not make a file: they open a print window (or print the page). When a Slack button
    // started the export, that content is turned into a real PDF here instead of going to the printer.
    var realOpen = window.open;
    window.open = function () {
      if (Date.now() >= armedUntil) return realOpen.apply(window, arguments);
      armedUntil = 0;
      var html = '';
      return { document: { write: function (h) { html += h; }, close: function () { var t = /<title>([^<]*)<\/title>/i.exec(html); openSend(cleanName(t ? t[1] : document.title) + '.pdf', pdfFromHtml(html)); } }, focus: function () {}, print: function () {}, close: function () {} };
    };
    var realPrint = window.print;
    window.print = function () {
      if (Date.now() >= armedUntil) return realPrint.apply(window, arguments);
      armedUntil = 0;
      openSend(cleanName(document.title || 'Launch Planner') + '.pdf', pdfFromElement(document.body));
    };
  })();
  function cleanName(n) { return (String(n || '').replace(/[^\w\- ]+/g, ' ').replace(/\s+/g, ' ').trim() || 'export').slice(0, 70); }
  function loadScript(src) { return new Promise(function (res, rej) { var x = document.createElement('script'); x.src = src; x.onload = res; x.onerror = function () { rej(new Error('Could not load ' + src)); }; document.head.appendChild(x); }); }
  async function pdfTools() {
    if (!window.html2canvas) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js');
    if (!window.jspdf) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
  }
  // A picture of the content, cut into US Letter pages. Returns a data: URL of the PDF.
  async function pdfFromCanvas(canvas) {
    var pdf = new window.jspdf.jsPDF({ unit: 'pt', format: 'letter', compress: true });
    var PW = 612, PH = 792, M = 28, w = PW - 2 * M, pagePx = Math.floor(canvas.width * (PH - 2 * M) / w);
    for (var y = 0, page = 0; y < canvas.height; y += pagePx, page++) {
      var h = Math.min(pagePx, canvas.height - y), slice = document.createElement('canvas');
      slice.width = canvas.width; slice.height = h;
      var ctx = slice.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, slice.width, h); ctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
      if (page) pdf.addPage();
      pdf.addImage(slice.toDataURL('image/jpeg', 0.82), 'JPEG', M, M, w, h * w / canvas.width);
    }
    return pdf.output('datauristring').replace(/^data:application\/pdf;[^,]*base64,/, 'data:application/pdf;base64,');
  }
  async function pdfFromHtml(html) {
    await pdfTools();
    var frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:1200px;border:0;visibility:hidden;';
    document.body.appendChild(frame);
    try {
      await new Promise(function (res) { frame.onload = res; frame.srcdoc = html; });
      var doc = frame.contentDocument;
      await Promise.all(Array.prototype.map.call(doc.images, function (im) { return im.complete ? null : new Promise(function (r) { im.onload = im.onerror = r; }); }));
      frame.style.height = Math.max(1200, doc.documentElement.scrollHeight) + 'px';
      return await pdfFromCanvas(await window.html2canvas(doc.body, { backgroundColor: '#ffffff', scale: 1.5, windowWidth: 900 }));
    } finally { frame.remove(); }
  }
  async function pdfFromElement(node) {
    await pdfTools();
    // The pages use newer CSS colours that html2canvas cannot read, so the live page is captured with the
    // same picture library the PNG exports use.
    if (!window.htmlToImage) await loadScript('https://cdn.jsdelivr.net/npm/html-to-image@1.11.11/dist/html-to-image.js');
    var skip = function (n) { return !(n.id === 'lp-share' || (n.dataset && (n.dataset.slackSend || n.dataset.pngSkip)) || (n.tagName && /^(LP-SETTINGS|LP-PROFILE)$/.test(n.tagName))); };
    return pdfFromCanvas(await window.htmlToImage.toCanvas(node, { pixelRatio: 1.5, backgroundColor: '#ffffff', filter: skip, width: node.scrollWidth, height: node.scrollHeight }));
  }
  // "Photo" and "PDF" for any card: a button marked data-slack-card="photo" or "pdf" inside a card's menu
  // sends a picture of that whole card. The open menu and other on-screen controls are left out, and tables
  // that scroll sideways on screen are widened first so no column is cut off or drawn over another.
  function cardRoot(b) {
    var n = b, passed = false;
    while (n && n !== document.body) {
      var cs = getComputedStyle(n);
      if (!passed) { if (cs.position === 'absolute' || (n.classList && n.classList.contains('lp-more-menu'))) passed = true; }
      else if (parseFloat(cs.borderTopLeftRadius) >= 8 && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent' && n.offsetWidth >= 320) return n;
      n = n.parentElement;
    }
    return null;
  }
  function cardTitle(root) {
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), t;
    while ((t = w.nextNode())) { var x = t.nodeValue.trim(); if (x.length > 2 && t.parentElement && parseInt(getComputedStyle(t.parentElement).fontWeight, 10) >= 700) return x; }
    return 'Launch Planner';
  }
  async function cardCanvas(root) {
    if (!window.htmlToImage) await loadScript('https://cdn.jsdelivr.net/npm/html-to-image@1.11.11/dist/html-to-image.js');
    var undo = [], extra = 0;
    var set = function (n, k, v) { var prev = n.style[k]; n.style[k] = v; undo.push(function () { n.style[k] = prev; }); };
    set(root, 'boxShadow', 'none');
    // On-screen controls are left out. Simply dropping them breaks tables laid out as a grid (every later cell
    // slides over by one and lands in the wrong column), so a control that is a table cell is handled with its table:
    // when the controls make up the last column that column is removed, otherwise the cell is kept but blank.
    var gridOf = function (n) { var p = n.parentElement; while (p && p !== root.parentElement && getComputedStyle(p).display === 'contents') p = p.parentElement; return p && /grid/.test(getComputedStyle(p).display) ? p : null; };
    var hidden = [], grids = [];
    Array.prototype.forEach.call(root.querySelectorAll('[data-png-skip], [data-slack-send], .lp-more-menu'), function (n) {
      if (hidden.some(function (h) { return h.contains(n); })) return;
      hidden.push(n);
      var g = gridOf(n);
      if (!g) { set(n, 'display', 'none'); return; }
      var e = grids.filter(function (x) { return x.g === g; })[0]; if (!e) { e = { g: g, cells: [] }; grids.push(e); }
      e.cells.push(n);
    });
    Array.prototype.forEach.call(root.querySelectorAll('*'), function (n) {
      if (n.querySelector('[data-slack-send]') && getComputedStyle(n).position === 'absolute' && !hidden.some(function (h) { return h.contains(n); })) set(n, 'display', 'none');
    });
    grids.forEach(function (e) {
      var tracks = getComputedStyle(e.g).gridTemplateColumns.split(/\s+(?![^(]*\))/).filter(Boolean);
      var lefts = []; var walk = function (p) { Array.prototype.forEach.call(p.children, function (c) { if (getComputedStyle(c).display === 'contents') walk(c); else lefts.push(c.getBoundingClientRect().left); }); }; walk(e.g);
      var maxLeft = Math.max.apply(null, lefts);
      var allLast = tracks.length > 1 && e.cells.every(function (c) { return c.getBoundingClientRect().left >= maxLeft - 2; });
      if (allLast) { e.cells.forEach(function (c) { set(c, 'display', 'none'); }); var kept = tracks.slice(0, -1);
        // Share the freed space across the remaining columns so the table still reaches the right edge.
        if (kept.every(function (t) { return /^[\d.]+px$/.test(t); })) kept = kept.map(function (t) { return 'minmax(0, ' + parseFloat(t) + 'fr)'; });
        set(e.g, 'gridTemplateColumns', kept.join(' ')); set(e.g, 'minWidth', '0'); }
      else e.cells.forEach(function (c) { set(c, 'visibility', 'hidden'); });
    });
    Array.prototype.forEach.call(root.querySelectorAll('*'), function (n) {
      if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll|hidden/.test(getComputedStyle(n).overflowX) && n.children.length && n.offsetWidth > 200) { extra = Math.max(extra, n.scrollWidth - n.clientWidth); set(n, 'overflow', 'visible'); }
    });
    if (extra > 0) { var wpx = (root.offsetWidth + extra + 8) + 'px'; set(root, 'width', wpx); set(root, 'minWidth', wpx); set(root, 'maxWidth', 'none'); set(root, 'boxSizing', 'border-box'); }
    try {
      await new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); });
      return await window.htmlToImage.toCanvas(root, { pixelRatio: 2, backgroundColor: '#ffffff', width: root.offsetWidth, height: root.offsetHeight });
    } finally { undo.reverse().forEach(function (f) { f(); }); }
  }
  window.lpCardCanvas = cardCanvas;
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-slack-card]') : null;
    if (!b || !window.lpSlackOn()) return;
    armedUntil = 0;
    var kind = b.getAttribute('data-slack-card'), root = cardRoot(b);
    if (!root) { window.lpToast('That could not be sent: nothing to capture.', true); return; }
    var c = window.LP_SLACK_CONTEXT || null, name = cleanName(((c && c.product) ? c.product + ' - ' : '') + cardTitle(root));
    var det = b.closest('details'); if (det) det.open = false;
    openSend(name + (kind === 'pdf' ? '.pdf' : '.png'), (async function () {
      var canvas = await cardCanvas(root);
      if (kind !== 'pdf') return canvas.toDataURL('image/png');
      await pdfTools(); return pdfFromCanvas(canvas);
    })());
  });
  // "PNG" in a card's download menu (a button marked data-dl-card="png"): saves a picture of that whole card.
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-dl-card]') : null;
    if (!b) return;
    var root = cardRoot(b);
    if (!root) { window.lpToast('That could not be saved: nothing to capture.', true); return; }
    var c = window.LP_SLACK_CONTEXT || null, name = cleanName(((c && c.product) ? c.product + ' - ' : '') + cardTitle(root));
    var det = b.closest('details'), wrap = b.closest('[data-dl-wrap]');
    if (det) det.open = false;
    cardCanvas(root).then(function (canvas) {
      var a = document.createElement('a'); a.href = canvas.toDataURL('image/png'); a.download = name + '.png';
      document.body.appendChild(a); a.click(); a.remove();
    }).catch(function (err) { console.warn('PNG export failed', err); window.lpToast('The PNG could not be made. Please try again.', true); })
      .then(function () { var t = wrap && wrap.querySelector('button'); if (t && t !== b && b.isConnected) t.click(); });
  });
  // Text that is normally copied or emailed (the packaging brief) goes to Slack as a small text file.
  window.lpSlackSendText = function (filename, text) {
    openSend(cleanName(filename) + '.txt', Promise.resolve('data:text/plain;base64,' + btoa(unescape(encodeURIComponent(String(text || ''))))));
  };
  function sendDownload(href, filename) {
    // Read the file now: some exports discard it as soon as the "download" has been clicked.
    openSend(filename, fetch(href).then(function (r) { return r.blob(); }).then(function (blob) {
      return new Promise(function (resolve, reject) { var fr = new FileReader(); fr.onload = function () { resolve(String(fr.result)); }; fr.onerror = reject; fr.readAsDataURL(blob); });
    }));
  }
  // The line that goes with a file by default, so the post says what it is: "Hose Reel Pro - Projected Timeline · Launch May 30, 2027".
  // A project page publishes its product and launch date in window.LP_SLACK_CONTEXT; elsewhere the file name is used.
  window.lpSlackDefaultMessage = function (filename) {
    var c = window.LP_SLACK_CONTEXT || null;
    var base = String(filename || '').replace(/\.[a-z0-9]{2,5}$/i, '');
    // Dashes become spaces only in dashed file names ("launch-plan"); names with spaces keep theirs ("Launch Status 2026-12-01").
    var words = function (x) { return (/\s/.test(x.trim()) ? x : x.replace(/[-_]+/g, ' ')).replace(/\s+/g, ' ').trim(); };
    if (c && c.product) {
      var slug = c.product.replace(/\s+/g, '-').toLowerCase();
      var rest = base.toLowerCase().indexOf(slug) === 0 ? base.slice(slug.length) : base.toLowerCase().indexOf(c.product.toLowerCase()) === 0 ? base.slice(c.product.length) : '';
      rest = words(rest.replace(/^[\s\-_]+/, ''));
      rest = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : '';
      return c.product + (rest ? ' - ' + rest : '') + (c.launch ? ' \u00b7 Launch ' + c.launch : '');
    }
    var parts = base.split(' - ');
    return parts.length > 1 ? parts[0] + ' - ' + parts.slice(1).join(' - ') : words(base);
  };
  // The "Send in Slack" pop-up for a file that is being prepared (reading is a promise of its data: URL).
  function openSend(filename, reading) {
    reading.catch(function (e) { console.warn('Slack export could not be prepared', e); });
    var pm = /[?&]project=([^&]+)/.exec(location.search);
    var link = pm && /^https:/.test(location.href) ? new URL('planner.html?project=' + pm[1], location.href).href : '';
    window.lpSlackShareDialog({ title: 'Send in Slack', note: filename, defaultMessage: window.lpSlackDefaultMessage(filename), send: async function (comment, toEmail) {
      var data; try { data = await reading; } catch (e) { return { ok: false, error: 'The export could not be prepared.' }; }
      if (data.length > 5200000) return { ok: false, error: 'That export is too large to send in Slack. Download it instead.' };
      return window.lpSlack('share', { file: data, filename: filename, title: filename.replace(/\.[a-z0-9]+$/i, ''), comment: comment, toEmail: toEmail, link: link });
    } });
  }

  // Pop-up for handing someone a reminder or a checklist task, opened by clicking an owner.
  // window.lpAssign({ ownerKey, ownerName, projectId, projectName, stages: [{ key, label, end }], stageKey, onTask })
  //   Reminder -> lands in that person's Reminders list on their dashboard.
  //   Task     -> added to the project's checklist for the chosen stage, assigned to them, with a due date.
  //   onTask(task, dueISO) lets a page that already holds the project (the planner) add the task itself.
  function isoDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  window.lpAssign = function (o) {
    var prev = document.getElementById('lp-assign'); if (prev) prev.remove();
    var kind = 'reminder', stages = o.stages || [];
    var projects = o.projects || null;
    if (projects && projects.length && !o.projectId) { o.projectId = projects[0].id; o.projectName = projects[0].name; stages = projects[0].stages || []; }
    var field = 'box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:1px solid var(--neutral-300);border-radius:var(--radius-sm);background:var(--surface-page);font-family:var(--font-body);font-size:14px;color:var(--text-primary);';
    var btnCss = 'height:34px;padding:0 16px;border-radius:var(--radius-md);border:1px solid var(--border-default);background:var(--surface-page);font-family:var(--font-body);font-size:13px;font-weight:600;color:var(--text-primary);cursor:pointer;white-space:nowrap;';
    var overlay = el('div', 'position:fixed;inset:0;z-index:120;background:rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;padding:16px;font-family:var(--font-body);');
    overlay.id = 'lp-assign'; overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', 'Assign to ' + o.ownerName);
    var box = el('div', 'width:100%;max-width:440px;background:var(--surface-page);border-radius:var(--radius-lg);box-shadow:0 12px 40px rgba(0,0,0,0.25);padding:24px;display:flex;flex-direction:column;gap:12px;text-align:left;');
    box.appendChild(el('div', 'font-family:var(--font-display);font-weight:700;font-size:20px;color:var(--text-primary);', 'Assign to ' + o.ownerName));
    if (projects && projects.length) {
      var projSel = el('select', field + 'cursor:pointer;');
      projects.forEach(function (p) { var op = el('option', '', p.name); op.value = p.id; projSel.appendChild(op); });
      projSel.value = o.projectId;
      var projLab = el('label', 'display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:600;color:var(--text-primary);', 'Project'); projLab.appendChild(projSel);
      box.appendChild(projLab);
      projSel.onchange = function () { var p = projects.filter(function (x) { return x.id === projSel.value; })[0]; o.projectId = p.id; o.projectName = p.name; stages = p.stages || []; o.stageKey = ''; stage.value = ''; fillStages(); defaultDue(); };
    } else box.appendChild(el('div', 'font-size:13px;color:var(--text-secondary);margin-top:-6px;', o.projectName || ''));
    var seg = el('div', 'display:flex;gap:6px;');
    var note = el('div', 'font-size:12px;color:var(--text-secondary);');
    var lab = function (t, node) { var l = el('label', 'display:flex;flex-direction:column;gap:5px;font-size:13px;font-weight:600;color:var(--text-primary);', t); l.appendChild(node); return l; };
    var text = el('input', field); text.type = 'text';
    var stage = el('select', field + 'cursor:pointer;');
    var due = el('input', field); due.type = 'date';
    var err = el('div', 'font-size:13px;color:var(--status-danger);min-height:0;');
    var fillStages = function () {
      var keep = stage.value || o.stageKey || '';
      stage.textContent = '';
      (kind === 'reminder' ? [{ key: '', label: 'No stage' }] : []).concat(stages).forEach(function (x) { var op = el('option', '', x.label); op.value = x.key; stage.appendChild(op); });
      stage.value = keep; if (stage.selectedIndex < 0) stage.selectedIndex = 0;
    };
    var defaultDue = function () {
      var x = stages.filter(function (q) { return q.key === stage.value; })[0], today = isoDay(new Date());
      due.value = x && x.end && x.end > today ? x.end : today;
    };
    var drawSeg = function () {
      seg.textContent = '';
      [['reminder', 'Reminder'], ['task', 'Task']].forEach(function (k) {
        var on = kind === k[0];
        var b = el('button', 'flex:1;height:34px;border-radius:var(--radius-md);font-family:var(--font-body);font-size:13px;font-weight:600;cursor:pointer;border:1px solid ' + (on ? 'var(--water-blue);background:var(--water-blue);color:#fff;' : 'var(--neutral-300);background:var(--surface-page);color:var(--text-primary);'), k[1]);
        b.type = 'button'; b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.onclick = function () { kind = k[0]; drawSeg(); fillStages(); };
        seg.appendChild(b);
      });
      text.placeholder = kind === 'task' ? 'What needs to be done?' : 'What should they remember?';
      note.textContent = kind === 'task' ? 'Adds a task to this project’s checklist for the chosen stage, assigned to ' + o.ownerName + '.' : 'Shows up in ' + o.ownerName + '’s Reminders on their dashboard.';
    };
    drawSeg(); fillStages(); defaultDue();
    stage.onchange = defaultDue;
    box.appendChild(seg); box.appendChild(note);
    box.appendChild(lab(kind === 'task' ? 'Details' : 'Details', text));
    var row = el('div', 'display:grid;grid-template-columns:1fr 1fr;gap:12px;');
    row.appendChild(lab('Stage', stage)); row.appendChild(lab('Due', due));
    box.appendChild(row); box.appendChild(err);
    var actions = el('div', 'display:flex;justify-content:flex-end;gap:8px;margin-top:4px;');
    var cancel = el('button', btnCss, 'Cancel'); cancel.type = 'button';
    var ok = el('button', btnCss + 'background:var(--water-blue);border-color:var(--water-blue);color:#fff;', 'Assign'); ok.type = 'button';
    actions.appendChild(cancel); actions.appendChild(ok); box.appendChild(actions);
    overlay.appendChild(box); document.body.appendChild(overlay);
    var close = function () { overlay.remove(); document.removeEventListener('keydown', onKey); };
    var onKey = function (e) { if (e.key === 'Escape') close(); else if (e.key === 'Enter' && e.target === text) submit(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) close(); });
    cancel.onclick = close;
    var submit = async function () {
      var t = text.value.trim(), d = due.value || isoDay(new Date());
      var st = stages.filter(function (q) { return q.key === stage.value; })[0] || null;
      if (!t) { err.textContent = 'Add a short description first.'; text.focus(); return; }
      if (kind === 'task' && !st) { err.textContent = 'Pick the stage this task belongs to.'; return; }
      ok.disabled = true; ok.textContent = 'Assigning…'; err.textContent = '';
      try {
        var db = await import('./firebase-db.js');
        var id = (kind === 'task' ? 'a' : 'r') + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        var meEmail = String((window.LP_USER && window.LP_USER.email) || '').toLowerCase();
        if (kind === 'reminder') {
          await db.saveReminder(id, { to: o.ownerKey + '@' + LOGIN_DOMAIN, from: meEmail, text: t, projectId: o.projectId || '', projectName: o.projectName || '', stage: st ? st.label : '', due: d, done: false, createdAt: new Date().toISOString() });
        } else {
          var task = { id: id, text: t, assignees: [o.ownerKey], stage: st.key };
          if (o.onTask) o.onTask(task, d);
          else {
            var proj = await db.getProject(o.projectId);
            if (!proj) throw new Error('project not found');
            var state = Object.assign({}, proj.state || {});
            // The checklist only exists once the project has been saved from the planner; adding to a missing list would replace the default tasks.
            if (!Array.isArray(state.customTasks)) throw new Error('open this project in the planner and save it once, then try again');
            state.customTasks = state.customTasks.concat([task]);
            state.taskDue = Object.assign({}, state.taskDue || {}); state.taskDue[id] = d;
            await db.saveProject(Object.assign({}, proj, { state: state, updatedAt: new Date().toISOString() }));
          }
        }
        close();
        // Tell them in Slack what they were given, if they asked for that. It is saved either way.
        window.lpNotify(o.ownerKey, 'assigned', t, { heading: (kind === 'task' ? 'New task' : 'New reminder') + ' from {from}', projectId: o.projectId, projectName: o.projectName, stage: st ? st.label : '', due: d })
          .then(function (res) { if (!res.skipped) window.lpToast(res.ok ? 'Sent to ' + o.ownerName + ' in Slack' : 'Saved, but not sent in Slack: ' + res.error, !res.ok); });
        if (o.onDone) o.onDone(kind);
      } catch (e) { ok.disabled = false; ok.textContent = 'Assign'; err.textContent = 'That could not be saved' + (e && e.message ? ': ' + e.message : '.'); }
    };
    ok.onclick = submit;
    setTimeout(function () { text.focus(); }, 0);
  };
})();
