/* Iberian Admin: interfaz. Toda la red pasa por los comandos de Rust (connect / api / disconnect); aquí no hay fetch ni token.
   Los datos del servidor (User-Agent, usuarios que alguien teclea en el login…) los controla un atacante: por eso TODO lo que
   se pinta pasa por h`...` (escapa HTML automáticamente) y nunca se concatena a mano. */
'use strict';
(function () {
  // ---------------------------------------------------------------- utilidades
  const $ = (s, el) => (el || document).querySelector(s);
  class Raw { constructor(s) { this.s = s; } }
  const raw = s => new Raw(s);
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ESC[c]);
  const part = v => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v));
  function h(strings, ...vals) {
    let out = strings[0];
    vals.forEach((v, i) => { out += part(v) + strings[i + 1]; });
    return new Raw(out);
  }
  const setHTML = (el, r) => { el.innerHTML = part(r); };

  const T = window.__TAURI__;
  const invoke = (cmd, args) => T.core.invoke(cmd, args);
  const URL_KEY = 'iberian_admin_url';   // solo la dirección del servidor; el token NUNCA se guarda
  const IDLE_MS = 15 * 60 * 1000;

  function parseErr(e) {
    const s = String(e && e.message ? e.message : e);
    const m = s.match(/^(\d+)\|([\s\S]*)$/);
    const er = new Error(m ? m[2] : s);
    er.status = m ? +m[1] : 0;
    return er;
  }
  async function api(method, path, body) {
    try {
      return await invoke('api', { method, path, body: body === undefined ? null : body });
    } catch (e) {
      const er = parseErr(e);
      if (er.status === 401) lockScreen(er.message || 'Token no válido.');
      throw er;
    }
  }

  const REASON = { bad_password: 'Contraseña incorrecta', unknown_user: 'Usuario inexistente', inactive: 'Cuenta desactivada',
    expired: 'Licencia caducada', locked: 'Cuenta bloqueada', rate_limited: 'Demasiados intentos' };
  const pad = n => String(n).padStart(2, '0');
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts * 1000);
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function ago(ts) {
    if (!ts) return '—';
    const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
    if (s < 60) return `hace ${s} s`;
    if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
    if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
    return `hace ${Math.floor(s / 86400)} d`;
  }
  function dur(s) {
    const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d} d ${hh} h` : hh ? `${hh} h ${m} min` : `${m} min`;
  }
  const nf = n => Number(n || 0).toLocaleString('es-ES');
  const place = r => (r.country ? r.country + (r.city ? ', ' + r.city : '') : 'Resolviendo…');
  const where = r => h`<div class="cut w" title="${place(r)}"><span class="cc">${r.country_code || '··'}</span>${place(r)}</div>`;

  // ---------------------------------------------------------------- avisos y diálogos
  function toast(msg, kind) {
    const t = document.createElement('div');
    t.className = 'toast ' + (kind || '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3500);
  }
  const fail = e => { if (e && e.status !== 401) toast(e.message || String(e), 'err'); };

  function modal(o) {
    const ov = document.createElement('div');
    ov.className = 'ov';
    const md = document.createElement('div');
    md.className = 'md' + (o.wide ? ' wide' : '');
    md.setAttribute('role', 'dialog');
    md.setAttribute('aria-modal', 'true');
    setHTML(md, h`<h3>${o.title}</h3>${o.body}<div class="ma"></div>`);
    const ma = $('.ma', md);
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    (o.actions || [{ label: 'Cerrar', cls: 'ghost' }]).forEach(a => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = a.cls || 'ghost'; b.textContent = a.label;
      b.addEventListener('click', async () => {
        if (!a.onClick) return close();
        b.disabled = true;
        try { if ((await a.onClick(md)) !== false) close(); } catch (e) { fail(e); } finally { b.disabled = false; }
      });
      ma.appendChild(b);
    });
    ov.addEventListener('mousedown', e => { if (e.target === ov) close(); });
    document.addEventListener('keydown', onKey);
    ov.appendChild(md);
    $('#modalRoot').appendChild(ov);
    const first = $('input,select', md) || $('button', md);
    if (first) first.focus();
    if (o.onOpen) o.onOpen(md, close);
    return close;
  }
  const confirmBox = (title, text, okLabel, danger) => new Promise(res => {
    let done = false;
    const fin = v => { if (!done) { done = true; res(v); } };
    modal({ title, body: h`<p class="muted">${text}</p>`, actions: [
      { label: 'Cancelar', cls: 'ghost', onClick: () => { fin(false); } },
      { label: okLabel || 'Aceptar', cls: danger ? 'danger' : 'btn', onClick: () => { fin(true); } }] });
    // cerrar con Esc / clic fuera cuenta como cancelar
    const iv = setInterval(() => { if (!$('#modalRoot').firstChild) { clearInterval(iv); fin(false); } }, 200);
  });

  function genPass() {   // 18 caracteres, sin símbolos ambiguos; muestreo sin sesgo
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const out = []; const lim = 256 - (256 % A.length);
    while (out.length < 18) {
      const b = crypto.getRandomValues(new Uint8Array(32));
      for (const x of b) { if (x < lim && out.length < 18) out.push(A[x % A.length]); }
    }
    return out.join('');
  }
  function every(fn, ms) {
    let stop = false, t;
    const run = async () => {
      if (stop) return;
      if (!document.hidden) { try { await fn(); } catch (e) { /* los errores puntuales no paran el refresco */ } }
      if (!stop) t = setTimeout(run, ms);
    };
    t = setTimeout(run, ms);
    return () => { stop = true; clearTimeout(t); };
  }

  // ---------------------------------------------------------------- vistas
  const views = {};

  // ===== Monitor de accesos =====
  views.monitor = el => {
    let rows = [], seen = 0, live = true, sig = '', busy = false;
    const f = { event: 'all', success: '', q: '' };
    setHTML(el, h`
      <div class="vh"><div><h2>Monitor de accesos</h2><p>Quién intenta entrar en la web del bot, en tiempo real.</p></div>
        <div class="tools">
          <select id="fEv" aria-label="Evento"><option value="all">Todos los eventos</option><option value="login">Solo logins</option><option value="visit">Solo visitas</option></select>
          <select id="fOk" aria-label="Resultado"><option value="">Éxito y fallo</option><option value="1">Solo éxito</option><option value="0">Solo fallos</option></select>
          <input id="fQ" type="search" placeholder="Buscar IP, usuario, país…" aria-label="Buscar">
          <button class="ghost" id="bBl" type="button">IPs bloqueadas <span class="badge" id="bBlN">0</span></button>
          <button class="live" id="bLive" type="button" title="Pausar o reanudar la actualización"><i></i><span>En directo</span></button>
        </div></div>
      <div class="tw"><table><thead><tr><th>Fecha y hora</th><th>IP</th><th>Ubicación</th><th>Dispositivo</th><th>Usuario</th><th>Resultado</th><th class="r">Acción</th></tr></thead><tbody id="tb"></tbody></table></div>
      <div style="text-align:center;margin-top:14px"><button class="ghost" id="bMore" type="button">Cargar más antiguos</button></div>`);
    const tb = $('#tb', el);
    const qs = extra => {
      const p = new URLSearchParams(extra);
      if (f.event !== 'all') p.set('event', f.event);
      if (f.success !== '') p.set('success', f.success);
      if (f.q) p.set('q', f.q);
      return p.toString();
    };
    function render(newFrom) {
      const fails = {};
      rows.forEach(r => { if (r.event === 'login' && r.success === 0) fails[r.ip] = (fails[r.ip] || 0) + 1; });
      if (!rows.length) { setHTML(tb, h`<tr><td colspan="7" class="empty">Todavía no hay accesos con estos filtros.</td></tr>`); return; }
      setHTML(tb, rows.map(r => {
        const state = r.event !== 'login' ? h`<span class="badge vio">Visita web</span>`
          : r.success ? h`<span class="badge ok">Éxito</span>`
          : h`<span class="badge fail">Fallo · ${REASON[r.reason] || r.reason || ''}</span>`;
        const n = fails[r.ip] || 0;
        const act = r.blocked ? h`<span class="badge warn">Bloqueada</span>`
          : h`<button class="${n >= 3 ? 'danger' : 'ghost'} sm" type="button" data-act="block" data-ip="${r.ip}" data-n="${n}">Bloquear</button>`;
        return h`<tr class="${r.id > newFrom ? 'new' : ''} ${r.success === 0 ? 'bad' : ''}">
          <td class="num">${fmtTime(r.ts)}</td>
          <td class="mono">${r.ip}${n >= 3 ? h` <span class="badge fail" title="Intentos fallidos desde esta IP">⚠ ${n}</span>` : ''}</td>
          <td>${where(r)}</td>
          <td><div class="ua" title="${r.ua}">${r.device}</div></td>
          <td><div class="cut u" title="${r.username || ''}">${r.username || '—'}</div></td><td>${state}</td><td class="acts">${act}</td></tr>`;
      }));
    }
    async function refresh() {
      if (busy) return; busy = true;
      try {
        const it = (await api('GET', '/api/admin/access?' + qs({ limit: 100 }))).items;
        const minId = it.length ? it[it.length - 1].id : 0;
        const s = it.map(r => r.id + (r.country || '') + (r.blocked ? 'b' : '')).join();
        const prev = seen;
        if (it.length) seen = Math.max(seen, it[0].id);
        rows = it.length >= 100 ? it.concat(rows.filter(x => x.id < minId)) : it;
        if (s !== sig || !prev) { sig = s; render(prev || Infinity); }
      } finally { busy = false; }
    }
    async function blockedCount() {
      try { $('#bBlN', el).textContent = (await api('GET', '/api/admin/ips/blocked')).items.length; } catch (e) { /* */ }
    }
    function resetAndLoad() { rows = []; seen = 0; sig = ''; return refresh().catch(fail); }
    $('#fEv', el).onchange = e => { f.event = e.target.value; resetAndLoad(); };
    $('#fOk', el).onchange = e => { f.success = e.target.value; resetAndLoad(); };
    let qt; $('#fQ', el).oninput = e => { clearTimeout(qt); qt = setTimeout(() => { f.q = e.target.value.trim(); resetAndLoad(); }, 300); };
    $('#bLive', el).onclick = e => { live = !live; e.currentTarget.classList.toggle('off', !live); $('span', e.currentTarget).textContent = live ? 'En directo' : 'Pausado'; };
    $('#bMore', el).onclick = async () => {
      try {
        const last = rows.length ? rows[rows.length - 1].id : 0;
        const it = (await api('GET', '/api/admin/access?' + qs({ limit: 100, before_id: last }))).items;
        if (!it.length) return toast('No hay más registros.');
        rows = rows.concat(it); render(Infinity);
      } catch (e) { fail(e); }
    };
    tb.onclick = e => {
      const b = e.target.closest('[data-act="block"]'); if (!b) return;
      const ip = b.dataset.ip, n = +b.dataset.n;
      modal({ title: 'Bloquear IP', body: h`<p>Se bloqueará <b class="mono">${ip}</b> en <b>toda la web</b> (también el login) y se cerrarán sus sesiones abiertas.</p>
          <label for="mReason">Motivo (opcional)</label><input id="mReason" type="text" maxlength="200" value="${n >= 3 ? 'Intentos de acceso fallidos (' + n + ')' : ''}">`,
        actions: [{ label: 'Cancelar', cls: 'ghost' }, { label: 'Bloquear', cls: 'danger', onClick: async md => {
          const r = await api('POST', '/api/admin/ips/block', { ip, reason: $('#mReason', md).value });
          toast(`IP bloqueada${r.sessions_closed ? ' · ' + r.sessions_closed + ' sesión(es) cerrada(s)' : ''}`, 'ok');
          sig = ''; refresh().catch(fail); blockedCount();
        } }] });
    };
    $('#bBl', el).onclick = async () => {
      try {
        const list = (await api('GET', '/api/admin/ips/blocked')).items;
        const body = list.length ? h`<div class="tw" style="max-height:50vh"><table><thead><tr><th>IP</th><th>Ubicación</th><th>Motivo</th><th>Desde</th><th></th></tr></thead><tbody>
          ${list.map(b => h`<tr><td class="mono">${b.ip}</td><td>${b.country ? b.country + (b.city ? ', ' + b.city : '') : '—'}</td><td>${b.reason || '—'}</td><td class="num">${fmtTime(b.blocked_at)}</td>
          <td class="acts"><button class="ghost sm" type="button" data-un="${b.ip}">Desbloquear</button></td></tr>`)}</tbody></table></div>` : h`<p class="muted">No hay ninguna IP bloqueada.</p>`;
        modal({ title: 'IPs bloqueadas', wide: true, body, onOpen: (md, close) => {
          md.addEventListener('click', async ev => {
            const u = ev.target.closest('[data-un]'); if (!u) return;
            try { await api('DELETE', '/api/admin/ips/block/' + encodeURIComponent(u.dataset.un)); toast('IP desbloqueada', 'ok'); close(); sig = ''; refresh().catch(fail); blockedCount(); } catch (e) { fail(e); }
          });
        } });
      } catch (e) { fail(e); }
    };
    refresh().catch(fail); blockedCount();
    const stop = every(() => (live ? refresh() : null), 4000);
    return stop;
  };

  // ===== Sesiones activas =====
  views.sessions = el => {
    let rows = [], sig = '';
    setHTML(el, h`
      <div class="vh"><div><h2>Sesiones activas</h2><p>Usuarios conectados ahora mismo. Cerrar una sesión los echa de la web al instante (≤5 s).</p></div>
        <div class="tools"><span class="badge info" id="sN">0 sesiones</span></div></div>
      <div class="tw"><table><thead><tr><th>Usuario</th><th>IP</th><th>Ubicación</th><th>Dispositivo</th><th>Inicio</th><th>Última actividad</th><th class="r">Acciones</th></tr></thead><tbody id="tb"></tbody></table></div>`);
    const tb = $('#tb', el);
    async function load() {
      const it = (await api('GET', '/api/admin/sessions')).items;
      const s = it.map(r => r.sid + r.last_seen + (r.country || '')).join();
      $('#sN', el).textContent = it.length + (it.length === 1 ? ' sesión' : ' sesiones');
      if (s === sig) return; sig = s; rows = it;
      setHTML(tb, !rows.length ? h`<tr><td colspan="7" class="empty">No hay nadie conectado.</td></tr>` : rows.map(r => h`<tr>
        <td><b>${r.email}</b></td><td class="mono">${r.ip}</td><td>${where(r)}</td><td>${r.device}</td>
        <td class="num">${fmtTime(r.created_at)}</td><td>${ago(r.last_seen)}</td>
        <td class="acts"><button class="danger sm" type="button" data-act="kill" data-sid="${r.sid}" data-who="${r.email}">Cerrar sesión</button>
        <button class="ghost sm" type="button" data-act="all" data-uid="${r.user_id}" data-who="${r.email}">Cerrar todas</button></td></tr>`));
    }
    tb.onclick = async e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const all = b.dataset.act === 'all';
      if (!(await confirmBox(all ? 'Cerrar todas las sesiones' : 'Cerrar sesión',
        all ? `Se cerrarán todas las sesiones abiertas de «${b.dataset.who}».` : `Se echará a «${b.dataset.who}» de esta sesión. Podrá volver a entrar con su contraseña.`, 'Cerrar', true))) return;
      try {
        if (all) await api('POST', `/api/admin/users/${+b.dataset.uid}/logout`);
        else await api('DELETE', '/api/admin/sessions/' + encodeURIComponent(b.dataset.sid));
        toast('Sesión cerrada', 'ok'); sig = ''; await load();
      } catch (er) { fail(er); }
    };
    load().catch(fail);
    return every(load, 5000);
  };

  // ===== Gestión de usuarios =====
  const LIC = { free: ['Free', 'badge'], pro: ['Pro', 'badge info'], vip: ['VIP', 'badge vio'] };
  const PERMS = [['simplefx', 'SimpleFX'], ['bingx', 'BingX']];
  const permBoxes = (sel, pre) => PERMS.map(([k, l]) => h`<label class="chk"><input type="checkbox" data-perm="${k}" ${sel.includes(k) ? raw('checked') : ''}> ${l}</label>`);
  const readPerms = root => [...root.querySelectorAll('[data-perm]')].filter(x => x.checked).map(x => x.dataset.perm);
  const licSelect = (id, v) => h`<select id="${id}">${['free', 'pro', 'vip'].map(k => h`<option value="${k}" ${k === v ? raw('selected') : ''}>${LIC[k][0]}</option>`)}</select>`;

  views.users = el => {
    let rows = [];
    setHTML(el, h`
      <div class="vh"><div><h2>Gestión de usuarios</h2><p>Crea cuentas, cambia licencias y permisos, y activa o desactiva el acceso.</p></div></div>
      <form class="card" id="nu" autocomplete="off" style="margin-bottom:18px">
        <h3>Nuevo usuario</h3>
        <div class="fgrid">
          <div><label for="nuE">Usuario</label><input id="nuE" type="text" maxlength="80" autocapitalize="off" spellcheck="false" placeholder="nombre o correo"></div>
          <div><label for="nuP">Contraseña (mín. 10)</label><div class="pwrow"><input id="nuP" type="password" maxlength="200" autocomplete="new-password"><button class="ghost" id="nuG" type="button">Generar</button></div></div>
          <div><label for="nuL">Licencia</label>${licSelect('nuL', 'free')}</div>
          <div><label for="nuX">Caduca (opcional)</label><input id="nuX" type="date"></div>
          <div><label>Permisos</label><div class="chks">${permBoxes(['simplefx', 'bingx'])}</div></div>
          <div><button class="btn" type="submit" style="width:100%">Crear usuario</button></div>
        </div>
        <p class="err" id="nuErr" role="alert"></p>
      </form>
      <div class="tw"><table><thead><tr><th>Usuario</th><th>Estado</th><th>Licencia</th><th>Caduca</th><th>Permisos</th><th>Bots</th><th>Último acceso</th><th class="r">Acciones</th></tr></thead><tbody id="tb"></tbody></table></div>`);
    const tb = $('#tb', el);
    async function load() {
      rows = (await api('GET', '/api/admin/users')).items;
      setHTML(tb, !rows.length ? h`<tr><td colspan="8" class="empty">No hay usuarios.</td></tr>` : rows.map(u => {
        const st = !u.active ? h`<span class="badge fail">Desactivado</span>` : u.expired ? h`<span class="badge warn">Licencia caducada</span>` : h`<span class="badge ok">Activo</span>`;
        const l = LIC[u.license] || [u.license, 'badge'];
        return h`<tr><td><b>${u.email}</b><div class="tiny muted">#${u.id}${u.sessions ? ' · ' + u.sessions + ' sesión(es)' : ''}</div></td><td>${st}</td>
          <td><span class="${l[1]}">${l[0]}</span></td><td class="num">${u.license_expires || '—'}</td>
          <td>${u.permissions.length ? u.permissions.map(p => h`<span class="badge" style="margin-right:4px">${(PERMS.find(x => x[0] === p) || [0, p])[1]}</span>`) : h`<span class="muted">ninguno</span>`}</td>
          <td><span class="dot ${u.bots.simplefx ? 'on' : ''}"></span>SFX <span class="dot ${u.bots.bingx ? 'on' : ''}" style="margin-left:8px"></span>BX</td>
          <td class="tiny">${u.last_login_at ? h`${fmtTime(u.last_login_at)}<div class="mono muted">${u.last_login_ip || ''}</div>` : h`<span class="muted">nunca</span>`}</td>
          <td class="acts"><button class="ghost sm" type="button" data-act="edit" data-id="${u.id}">Editar</button>
            <button class="ghost sm" type="button" data-act="pw" data-id="${u.id}">Clave</button>
            <button class="${u.active ? 'danger' : 'btn'} sm" type="button" data-act="toggle" data-id="${u.id}">${u.active ? 'Desactivar' : 'Activar'}</button>
            <button class="danger sm" type="button" data-act="del" data-id="${u.id}" title="Eliminar usuario">Eliminar</button></td></tr>`;
      }));
    }
    $('#nuG', el).onclick = () => { const p = $('#nuP', el); p.type = 'text'; p.value = genPass(); };
    $('#nu', el).onsubmit = async ev => {
      ev.preventDefault(); const err = $('#nuErr', el); err.textContent = '';
      try {
        await api('POST', '/api/admin/users', { email: $('#nuE', el).value, password: $('#nuP', el).value, license: $('#nuL', el).value,
          license_expires: $('#nuX', el).value || null, permissions: readPerms($('#nu', el)) });
        toast('Usuario creado', 'ok'); $('#nuE', el).value = ''; $('#nuP', el).value = ''; $('#nuP', el).type = 'password'; $('#nuX', el).value = ''; await load();
      } catch (e) { err.textContent = e.message; }
    };
    tb.onclick = async e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const u = rows.find(x => x.id === +b.dataset.id); if (!u) return;
      if (b.dataset.act === 'toggle') {
        const to = !u.active;
        if (!(await confirmBox(to ? 'Activar usuario' : 'Desactivar usuario',
          to ? `«${u.email}» podrá volver a entrar.` : `Se cerrarán las sesiones de «${u.email}» y se pararán sus bots. No podrá entrar hasta que lo actives.`, to ? 'Activar' : 'Desactivar', !to))) return;
        try { const r = await api('PATCH', `/api/admin/users/${u.id}`, { active: to }); toast(to ? 'Usuario activado' : `Usuario desactivado${r.sessions_closed ? ' · ' + r.sessions_closed + ' sesión(es) cerrada(s)' : ''}`, 'ok'); await load(); } catch (er) { fail(er); }
      } else if (b.dataset.act === 'edit') {
        modal({ title: 'Editar «' + u.email + '»', body: h`<div class="row2"><div><label for="eL">Licencia</label>${licSelect('eL', u.license)}</div>
            <div><label for="eX">Caduca</label><input id="eX" type="date" value="${u.license_expires || ''}"></div></div>
            <label>Permisos</label><div id="eP">${permBoxes(u.permissions)}</div>
            <p class="tiny muted">Si quitas un permiso, se para el bot de ese módulo. Una licencia caducada impide el acceso.</p>`,
          actions: [{ label: 'Cancelar', cls: 'ghost' }, { label: 'Guardar', cls: 'btn', onClick: async md => {
            await api('PATCH', `/api/admin/users/${u.id}`, { license: $('#eL', md).value, license_expires: $('#eX', md).value || null, permissions: readPerms($('#eP', md)) });
            toast('Cambios guardados', 'ok'); await load();
          } }] });
      } else if (b.dataset.act === 'del') {
        modal({ title: 'Eliminar «' + u.email + '»', body: h`<p>Se borrará la cuenta de forma <b>definitiva</b>: se cerrarán sus sesiones, se pararán sus bots y se eliminarán sus claves de broker guardadas y su histórico de saldo.</p>
            <p class="tiny muted">Si solo quieres que no pueda entrar, usa «Desactivar», que se puede deshacer.</p>
            <label for="dC">Para confirmar, escribe su correo</label><input id="dC" type="text" autocomplete="off" spellcheck="false" placeholder="${u.email}">`,
          actions: [{ label: 'Cancelar', cls: 'ghost' }, { label: 'Eliminar', cls: 'danger', onClick: async md => {
            const c = $('#dC', md).value.trim();
            if (c.toLowerCase() !== u.email.toLowerCase()) throw new Error('El correo no coincide.');
            await api('POST', `/api/admin/users/${u.id}/delete`, { confirm: c });
            toast('Usuario eliminado', 'ok'); await load();
          } }] });
      } else if (b.dataset.act === 'pw') {
        modal({ title: 'Cambiar contraseña de «' + u.email + '»', body: h`<label for="pN">Nueva contraseña (mín. 10)</label>
            <div class="pwrow"><input id="pN" type="text" maxlength="200" autocomplete="off" spellcheck="false"><button class="ghost" id="pG" type="button">Generar</button></div>
            <p class="tiny muted">Se cerrarán todas sus sesiones abiertas. Cópiala antes de guardar: no se vuelve a mostrar.</p>`,
          onOpen: md => { $('#pG', md).onclick = () => { $('#pN', md).value = genPass(); }; },
          actions: [{ label: 'Cancelar', cls: 'ghost' }, { label: 'Cambiar', cls: 'btn', onClick: async md => {
            const r = await api('PUT', `/api/admin/users/${u.id}/password`, { password: $('#pN', md).value });
            toast(`Contraseña cambiada${r.sessions_closed ? ' · ' + r.sessions_closed + ' sesión(es) cerrada(s)' : ''}`, 'ok'); await load();
          } }] });
      }
    };
    load().catch(fail);
    return () => { };
  };

  // ===== Estado del bot / visitas =====
  views.status = el => {
    setHTML(el, h`<div class="vh"><div><h2>Estado y visitas</h2><p>Tráfico de la web y estado del servicio. Se actualiza solo cada 10 s.</p></div></div><div id="st"><div class="empty">Cargando…</div></div>`);
    const kpi = (cls, k, v, s) => h`<div class="kpi ${cls}"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s || ''}</div></div>`;
    function chart(hourly) {
      const W = 720, H = 210, L = 34, B = 24, T0 = 10, n = hourly.length, bw = (W - L) / n;
      const tot = x => x.visitas + x.login_ok + x.login_fail;
      let max = Math.max(4, ...hourly.map(tot)); max = Math.ceil(max / 4) * 4;
      const y = v => T0 + (H - B - T0) * (1 - v / max);
      const grid = [0, .25, .5, .75, 1].map(g => { const v = max * g; return h`<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="#1E2940" stroke-width="1"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" fill="#8794AD" font-size="10">${Math.round(v)}</text>`; });
      const bars = hourly.map((x, i) => {
        const hr = new Date(x.h * 1000).getHours(); let acc = 0; const bx = L + i * bw + bw * .18, w = bw * .64;
        const seg = (v, c) => { if (!v) return ''; const y1 = y(acc + v), y0 = y(acc); acc += v; return h`<rect x="${bx}" y="${y1}" width="${w}" height="${Math.max(1, y0 - y1)}" rx="2" fill="${c}"/>`; };
        return h`<g><title>${pad(hr)}:00 · visitas ${x.visitas}, logins OK ${x.login_ok}, fallidos ${x.login_fail}</title>${seg(x.visitas, '#38D6FF')}${seg(x.login_ok, '#21E6A1')}${seg(x.login_fail, '#FF5577')}
          ${i % 3 === 0 ? h`<text x="${bx + w / 2}" y="${H - 7}" text-anchor="middle" fill="#8794AD" font-size="10">${pad(hr)}h</text>` : ''}</g>`;
      });
      return h`<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Actividad de las últimas 24 horas">${grid}${bars}</svg>
        <div class="legend"><span><i style="background:#38D6FF"></i>Visitas</span><span><i style="background:#21E6A1"></i>Logins correctos</span><span><i style="background:#FF5577"></i>Logins fallidos</span></div></div>`;
    }
    async function load() {
      const s = await api('GET', '/api/admin/status');
      const maxC = Math.max(1, ...s.top_countries.map(c => c.n));
      setHTML($('#st', el), h`
        <div class="kpis">
          ${kpi('a', 'Visitas hoy', nf(s.visits.today), 'IPs distintas')}${kpi('a', 'Visitas 24 h', nf(s.visits.h24), 'IPs distintas')}
          ${kpi('a', 'Visitas 7 días', nf(s.visits.d7), 'IPs distintas')}${kpi('g', 'En línea ahora', nf(s.visits.online_5min), 'últimos 5 min')}
          ${kpi('g', 'Logins correctos', nf(s.logins.ok_24h), 'últimas 24 h')}${kpi(s.logins.fail_24h ? 'l' : '', 'Logins fallidos', nf(s.logins.fail_24h), 'últimas 24 h')}
          ${kpi('v2', 'Sesiones activas', nf(s.sessions_active), 'ahora mismo')}${kpi(s.blocked_ips ? 'w' : '', 'IPs bloqueadas', nf(s.blocked_ips), 'en toda la web')}
          ${kpi(s.bots.simplefx ? 'g' : '', 'Bots SimpleFX', nf(s.bots.simplefx), 'en marcha')}${kpi(s.bots.bingx ? 'g' : '', 'Bots BingX', nf(s.bots.bingx), 'en marcha')}
          ${kpi('', 'Usuarios', `${s.users.active}/${s.users.total}`, 'activos / total')}${kpi('', 'Servidor', dur(s.server.uptime_s), 'encendido desde hace')}
        </div>
        <div class="grid2">
          <div class="card"><h3>Actividad de las últimas 24 horas</h3>${chart(s.hourly)}</div>
          <div class="card"><h3>Países (7 días)</h3>${s.top_countries.length ? s.top_countries.map(c => h`<div class="bar"><span>${c.country}</span><div><i style="width:${Math.max(4, Math.round(c.n / maxC * 100))}%"></i></div><b class="num">${c.n}</b></div>`) : h`<p class="muted">Aún sin visitas.</p>`}
            <h3 style="margin-top:22px">Servidor</h3>
            <div class="srv"><span>Versión</span><b>${s.server.version}</b><i></i><span>Entorno</span><b>${s.server.prod ? 'Producción' : 'Desarrollo'}</b><i></i><span>Base de datos</span><b>${nf(s.server.db_kb)} KB</b><i></i></div></div>
        </div>`);
    }
    load().catch(fail);
    return every(load, 10000);
  };

  // ===== Aviso web (banner) =====
  views.aviso = el => {
    setHTML(el, h`<div class="vh"><div><h2>Aviso web</h2><p>Un banner que verán todos los visitantes arriba de la web, durante el tiempo que elijas.</p></div></div>
      <div class="card"><div id="avNow" class="empty">Cargando…</div></div>
      <div class="card" style="margin-top:14px"><h3 style="margin:0 0 12px">Publicar aviso</h3>
        <label for="avTxt">Texto del aviso <span class="muted tiny" id="avCnt">0/280</span></label>
        <textarea id="avTxt" rows="3" maxlength="280" placeholder="Ej.: Mantenimiento esta noche a las 22:00. La web puede no estar disponible unos minutos."></textarea>
        <div class="fgrid" style="margin-top:10px"><div><label for="avN">Se mostrará durante</label>
          <div class="pwrow"><input id="avN" type="number" min="1" max="43200" value="2" inputmode="numeric" style="max-width:110px">
            <select id="avU"><option value="1">minutos</option><option value="60" selected>horas</option><option value="1440">días</option></select></div></div></div>
        <div class="pwrow" style="margin-top:14px"><button class="btn" id="avGo" type="button">Publicar</button><button class="ghost" id="avPrev" type="button">Vista previa</button></div>
        <div class="tiny muted" id="avErr" style="margin-top:8px;color:var(--loss)"></div></div>`);
    const fmt = ts => new Date(ts * 1000).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const left = s => { const m = Math.max(0, Math.round(s / 60)); return m >= 1440 ? Math.floor(m / 1440) + ' d ' + Math.floor(m % 1440 / 60) + ' h' : m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
    async function load() {
      const a = await api('GET', '/api/admin/aviso');
      setHTML($('#avNow', el), a.active
        ? h`<div style="text-align:left"><div class="tiny muted">AVISO ACTIVO</div><p style="margin:6px 0 10px;font-size:1.02rem">${a.text}</p>
            <div class="tiny muted">Publicado ${fmt(a.created_at)} · caduca ${fmt(a.expires_at)} (quedan ${left(a.expires_at - a.now)})</div>
            <div style="margin-top:12px"><button class="danger sm" id="avDel" type="button">Retirar ahora</button></div></div>`
        : h`<span class="muted">No hay ningún aviso publicado.</span>`);
      const d = $('#avDel', el); if (d) d.onclick = async () => {
        if (!(await confirmBox('Retirar aviso', 'El banner desaparecerá de la web (los visitantes lo pierden en menos de un minuto).', 'Retirar', true))) return;
        try { await api('DELETE', '/api/admin/aviso'); toast('Aviso retirado', 'ok'); await load(); } catch (e) { fail(e); }
      };
    }
    const txt = $('#avTxt', el), cnt = $('#avCnt', el);
    txt.oninput = () => { cnt.textContent = txt.value.length + '/280'; };
    $('#avPrev', el).onclick = () => modal({ title: 'Así se verá', body: h`<div style="background:linear-gradient(135deg,#38D6FF,#5B8CFF);color:#04101c;font-weight:600;padding:12px 16px;border-radius:10px;text-align:center">${txt.value.trim() || '(escribe un texto)'}</div>` });
    $('#avGo', el).onclick = async () => {
      const err = $('#avErr', el); err.textContent = '';
      const mins = Math.round(+$('#avN', el).value * +$('#avU', el).value);
      if (!txt.value.trim()) { err.textContent = 'Escribe el texto del aviso.'; return; }
      if (!(mins >= 1)) { err.textContent = 'Indica cuánto tiempo se mostrará.'; return; }
      try { await api('PUT', '/api/admin/aviso', { text: txt.value, minutes: mins }); toast('Aviso publicado', 'ok'); txt.value = ''; cnt.textContent = '0/280'; await load(); }
      catch (e) { err.textContent = e.message; }
    };
    load().catch(fail);
    return () => { };
  };

  // ---------------------------------------------------------------- navegación (sin recargar la app)
  let cleanup = null, current = null;
  function go(name) {
    if (cleanup) { try { cleanup(); } catch (e) { /* */ } cleanup = null; }
    current = name;
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === name));
    const v = $('#view'); v.replaceChildren(); v.style.animation = 'none'; void v.offsetWidth; v.style.animation = '';
    cleanup = views[name](v) || null;
    $('.main').scrollTop = 0;
  }
  $('#nav').addEventListener('click', e => { const b = e.target.closest('button[data-view]'); if (b && b.dataset.view !== current) go(b.dataset.view); });

  // ---------------------------------------------------------------- conexión, bloqueo e inactividad
  let hb = null, idle = null, lastAct = Date.now();
  const bump = () => { lastAct = Date.now(); };
  ['pointerdown', 'keydown', 'wheel'].forEach(ev => window.addEventListener(ev, bump, { passive: true }));

  function lockScreen(msg) {
    if (cleanup) { try { cleanup(); } catch (e) { /* */ } cleanup = null; }
    clearInterval(hb); clearInterval(idle); current = null;
    invoke('disconnect').catch(() => { });
    $('#view').replaceChildren(); $('#modalRoot').replaceChildren();
    $('#app').classList.add('hidden'); $('#lock').classList.remove('hidden');
    $('#tok').value = ''; $('#lockErr').textContent = msg || '';
    $('#tok').focus();
  }
  async function heartbeat() {
    const t0 = performance.now();
    try { await invoke('api', { method: 'GET', path: '/api/admin/ping', body: null }); $('#connDot').className = ''; $('#connInfo').textContent = `en línea · ${Math.round(performance.now() - t0)} ms`; }
    catch (e) { const er = parseErr(e); if (er.status === 401) return lockScreen(er.message); $('#connDot').className = 'bad'; $('#connInfo').textContent = 'sin respuesta'; }
  }
  function showApp(url) {
    $('#lock').classList.add('hidden'); $('#app').classList.remove('hidden');
    try { $('#connHost').textContent = new URL(url).host; } catch (e) { $('#connHost').textContent = url; }
    $('#connInfo').textContent = 'en línea'; lastAct = Date.now();
    hb = setInterval(heartbeat, 15000);
    idle = setInterval(() => { if (Date.now() - lastAct > IDLE_MS) lockScreen('Bloqueada por inactividad (15 min). Vuelve a introducir el token.'); }, 15000);
    go('monitor');
  }
  $('#btnLock').addEventListener('click', () => lockScreen(''));

  $('#lockForm').addEventListener('submit', async ev => {
    ev.preventDefault();
    const url = $('#srv').value.trim(), btn = $('#lockGo'), err = $('#lockErr');
    err.textContent = ''; btn.disabled = true; btn.textContent = 'Conectando…';
    try {
      await invoke('connect', { base: url, token: $('#tok').value });
      try { localStorage.setItem(URL_KEY, url); } catch (e) { /* */ }
      $('#tok').value = '';
      showApp(url);
    } catch (e) {
      const er = parseErr(e); err.textContent = er.message;
      if (er.status === 401) { $('#tok').value = ''; $('#tok').focus(); }
    } finally { btn.disabled = false; btn.textContent = 'Conectar'; }
  });

  if (!T || !T.core) {
    $('#lockErr').textContent = 'Esta pantalla solo funciona dentro de la app Iberian Admin (Tauri).';
    $('#lockGo').disabled = true;
  }
  try { $('#srv').value = localStorage.getItem(URL_KEY) || ''; } catch (e) { /* */ }
  ($('#srv').value ? $('#tok') : $('#srv')).focus();
})();
