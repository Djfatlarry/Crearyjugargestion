/* Pestaña "Asistente" de la app de gestión de Crear y Jugar.
 *
 * Llega a la app junto con la pestaña Pendientes (el servidor sirve los dos archivos en /pendientes/tab.js),
 * así que no hace falta tocar el index.html de Netlify.
 *
 * Primera acción: "Subir la lista de un proveedor". Lee el Excel, muestra qué es nuevo, qué cambia de precio
 * y qué es dudoso, y recién guarda cuando alguien toca "Guardar". La carga queda en el Historial de
 * Pendientes con quién la confirmó y se puede deshacer entera.
 *
 * Los botones viejos de "Catálogo proveedores" ("Subir y actualizar" y "Cargar nueva lista") también pasan
 * por esta vista previa.
 *
 * Solapa "Chat": se le escribe al asistente como en un chat ("¿cuánto vendimos ayer?"). Responde con los
 * datos de la app y, si piden un cambio, deja una tarjeta con Sí / No que usa el mismo "Sí" de Pendientes
 * (queda en el Historial con quién lo dio y se puede deshacer). La conversación se guarda en este dispositivo.
 */
(function () {
  if (window.__cyjAsistente) return;
  window.__cyjAsistente = true;

  const PERSONAS = ['María Elena', 'Carlos', 'Pablo'];
  const CFG_KEY = 'cyj_pendientes_cfg_v1'; // la misma persona y clave que Pendientes
  const ORIGEN_SCRIPT = (() => { try { return new URL(document.currentScript.src).origin; } catch { return ''; } })();
  const MOSTRAR_DE_A = 40;
  const CHAT_KEY = 'cyj_asistente_chat_v1';     // la conversación, en este dispositivo
  const SOLAPA_KEY = 'cyj_asistente_solapa_v1'; // última solapa usada: chat o acciones
  const MAX_GUARDADOS = 60;
  const SUGERENCIAS = ['¿Cuánto vendimos ayer?', '¿Qué fue lo más vendido este mes?', '¿Qué productos se quedaron sin stock?', 'Quiero subir la lista de un proveedor'];

  const leerCfg = () => { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; } };
  const guardarCfg = (c) => { try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch {} };
  const servidor = () => (localStorage.getItem('cyj_backend_url_v2') || localStorage.getItem('cyj_backend_url_v1') || ORIGEN_SCRIPT || '').replace(/\/$/, '');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pesos = (n) => (n === null || n === undefined || n === '' ? '—' : '$' + Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 }));
  const cuando = (iso) => (iso ? new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const leerPrecio = (v) => {
    let s = String(v || '').replace(/[^0-9.,]/g, '');
    if (!s) return null;
    if (s.includes('.') && s.includes(',')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (s.includes(',')) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    const n = parseFloat(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  let cfg = leerCfg();
  let pantalla = 'inicio';
  let carga = null;        // vista previa actual
  let elecciones = {};     // { [i]: { incluir, como, producto_id, precio } }
  let abiertas = {};       // secciones con "ver todos"
  let ultimas = [];        // últimas cargas
  let resultado = null;
  let ocupado = false;
  let solapa = (() => { try { return localStorage.getItem(SOLAPA_KEY) === 'acciones' ? 'acciones' : 'chat'; } catch { return 'chat'; } })();
  let conversacion = (() => { try { const c = JSON.parse(localStorage.getItem(CHAT_KEY)); return Array.isArray(c) ? c : []; } catch { return []; } })();
  let esperando = false;   // el asistente está pensando
  let borrador = '';       // lo que está escrito en el campo del chat
  let tarjetasAlDia = false;
  const guardarChat = () => { try { localStorage.setItem(CHAT_KEY, JSON.stringify(conversacion.slice(-MAX_GUARDADOS))); } catch {} };

  async function api(ruta, { metodo = 'GET', body, form } = {}) {
    const headers = { 'x-admin-key': cfg.clave || '' };
    if (body) headers['Content-Type'] = 'application/json';
    let r;
    try { r = await fetch(servidor() + ruta, { method: metodo, headers, body: form || (body ? JSON.stringify(body) : undefined) }); }
    catch { throw new Error('No pude conectarme con el servidor. Probá de nuevo en un rato.'); }
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) { const e = new Error('La clave no es correcta.'); e.clave = true; throw e; }
    if (!r.ok || data.ok === false) throw new Error(data.error || 'El servidor no respondió bien. Probá de nuevo en un rato.');
    return data;
  }
  const aviso = (msg) => (typeof window.showToast === 'function' ? window.showToast(msg) : alert(msg));

  // ── Estilos ──
  const css = document.createElement('style');
  css.textContent = `
    #page-asistente .as-card{background:var(--surface,#fff);border:1px solid var(--line,#E4E0F0);border-radius:var(--radius-lg,var(--r-lg,18px));padding:1.1rem 1.2rem;margin-bottom:12px;box-shadow:var(--shadow-card,var(--shadow,none));}
    #page-asistente .as-tit{font-weight:800;font-size:16px;color:var(--purple-dark,var(--pd,#52486C));margin-bottom:4px;}
    #page-asistente .as-det{font-size:13.5px;color:var(--ink-soft,var(--soft,#6B6478));line-height:1.5;}
    #page-asistente .as-accion{display:flex;gap:14px;align-items:center;width:100%;text-align:left;background:var(--surface,#fff);border:1.5px solid var(--line,#E4E0F0);border-radius:var(--radius-lg,var(--r-lg,18px));padding:1rem 1.2rem;cursor:pointer;font-family:inherit;margin-bottom:12px;}
    #page-asistente .as-accion:hover{border-color:var(--purple-dark,var(--pd,#52486C));}
    #page-asistente .as-ico{width:44px;height:44px;border-radius:12px;background:var(--purple-light,var(--pl,#EFEDF8));display:flex;align-items:center;justify-content:center;flex-shrink:0;color:var(--purple-dark,var(--pd,#52486C));}
    #page-asistente .as-ico svg{width:22px;height:22px;}
    #page-asistente label.as-campo{display:block;font-size:13px;font-weight:700;color:var(--purple-dark,var(--pd,#52486C));margin-top:12px;}
    #page-asistente input[type=text],#page-asistente input[type=password],#page-asistente input[type=file],#page-asistente select{width:100%;padding:10px 12px;font-size:14.5px;border-radius:var(--radius-md,var(--r-md,12px));border:1.5px solid var(--line,#E4E0F0);font-family:inherit;margin-top:6px;background:#fff;box-sizing:border-box;}
    #page-asistente .as-btns{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;}
    #page-asistente .as-btn{flex:1;min-width:110px;padding:12px 10px;font-size:15px;font-weight:800;border:none;border-radius:var(--radius-md,var(--r-md,12px));cursor:pointer;font-family:inherit;}
    #page-asistente .as-si{background:var(--mint-dark,var(--mintdark,#3D7E73));color:#fff;}
    #page-asistente .as-gris{background:var(--purple-light,var(--pl,#EFEDF8));color:var(--purple-dark,var(--pd,#52486C));}
    #page-asistente .as-no{background:var(--peach,#F7D5C4);color:var(--coral-dark,var(--coraldark,#A8543B));}
    #page-asistente .as-btn:disabled{opacity:.5;cursor:default;}
    #page-asistente .as-chips{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 4px;}
    #page-asistente .as-chip{background:var(--purple-light,var(--pl,#EFEDF8));color:var(--purple-dark,var(--pd,#52486C));border-radius:20px;padding:6px 12px;font-size:13px;font-weight:800;}
    #page-asistente .as-chip.warn{background:var(--yellow,#FFF0B3);color:var(--yellow-dark,var(--yellowdark,#8C6D00));}
    #page-asistente .as-chip.ok{background:var(--mint-light,#DDF1EC);color:var(--mint-dark,var(--mintdark,#3D7E73));}
    #page-asistente .as-sec-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;}
    #page-asistente .as-fila{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-top:1px solid var(--line,#E4E0F0);}
    #page-asistente .as-fila:first-of-type{border-top:none;}
    #page-asistente .as-fila input[type=checkbox],#page-asistente .as-fila input[type=radio]{width:20px;height:20px;margin-top:2px;flex-shrink:0;accent-color:var(--mint-dark,#3D7E73);}
    #page-asistente .as-nom{font-weight:700;font-size:14.5px;color:var(--ink,#2E2A38);}
    #page-asistente .as-cod{font-size:12px;color:var(--ink-soft,var(--soft,#6B6478));font-weight:600;}
    #page-asistente .as-cambio{font-size:13.5px;margin-top:2px;}
    #page-asistente .as-viejo{color:var(--ink-soft,var(--soft,#6B6478));text-decoration:line-through;}
    #page-asistente .as-nuevo{font-weight:800;color:var(--mint-dark,var(--mintdark,#3D7E73));}
    #page-asistente .as-pct{font-size:12px;font-weight:800;border-radius:10px;padding:1px 7px;margin-left:4px;background:var(--purple-light,var(--pl,#EFEDF8));color:var(--purple-dark,var(--pd,#52486C));}
    #page-asistente .as-pct.grande{background:var(--yellow,#FFF0B3);color:var(--yellow-dark,var(--yellowdark,#8C6D00));}
    #page-asistente .as-av{font-size:12.5px;color:var(--yellow-dark,var(--yellowdark,#8C6D00));margin-top:3px;}
    #page-asistente .as-precio{display:flex;gap:6px;align-items:center;margin-top:6px;font-size:13px;}
    #page-asistente .as-precio input{max-width:150px;margin-top:0;padding:7px 10px;font-size:14px;}
    #page-asistente .as-opcion{display:flex;gap:8px;align-items:flex-start;margin-top:6px;font-size:13.5px;cursor:pointer;}
    #page-asistente .as-link{background:none;border:none;color:var(--purple-dark,var(--pd,#52486C));font-weight:800;text-decoration:underline;cursor:pointer;font-family:inherit;font-size:13px;padding:0;}
    #page-asistente .as-pie{font-size:12.5px;color:var(--ink-soft,var(--soft,#6B6478));margin-top:1rem;line-height:1.6;}
    #page-asistente .as-barra{position:sticky;bottom:0;background:var(--bg,#FAF9FD);padding:10px 0 6px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;border-top:1px solid var(--line,#E4E0F0);margin-top:8px;z-index:5;}
    #page-asistente .as-barra .as-det{flex-basis:100%;}
    #page-asistente .as-alerta{background:var(--yellow,#FFF0B3);color:var(--yellow-dark,var(--yellowdark,#8C6D00));border-radius:var(--radius-md,var(--r-md,12px));padding:10px 12px;font-size:13.5px;font-weight:700;margin:10px 0;}
    #page-asistente .as-espera{text-align:center;padding:2.5rem 1rem;color:var(--ink-soft,var(--soft,#6B6478));font-size:15px;}
    #page-asistente .as-solapas{display:flex;gap:6px;background:var(--purple-light,var(--pl,#EFEDF8));border-radius:14px;padding:4px;margin-bottom:14px;max-width:420px;}
    #page-asistente .as-solapa{flex:1;border:none;background:none;padding:9px 10px;border-radius:11px;font-family:inherit;font-size:14.5px;font-weight:800;color:var(--purple-dark,var(--pd,#52486C));cursor:pointer;}
    #page-asistente .as-solapa.activa{background:var(--surface,#fff);box-shadow:0 1px 3px rgba(0,0,0,.08);}
    #page-asistente .as-chat{display:flex;flex-direction:column;gap:10px;min-height:280px;max-height:calc(100vh - 290px);overflow-y:auto;padding:4px 2px 8px;}
    #page-asistente .as-msg{max-width:min(78%,640px);padding:10px 14px;border-radius:16px;font-size:15px;line-height:1.5;white-space:normal;word-wrap:break-word;}
    #page-asistente .as-msg.yo{align-self:flex-end;background:var(--purple-dark,var(--pd,#52486C));color:#fff;border-bottom-right-radius:5px;}
    #page-asistente .as-msg.el{align-self:flex-start;background:var(--surface,#fff);border:1px solid var(--line,#E4E0F0);color:var(--ink,#2E2A38);border-bottom-left-radius:5px;}
    #page-asistente .as-msg.error{border-color:var(--peach,#F7D5C4);color:var(--coral-dark,var(--coraldark,#A8543B));}
    #page-asistente .as-msg ul{margin:4px 0 4px 18px;padding:0;}
    #page-asistente .as-msg .as-hora{display:block;font-size:11px;opacity:.6;margin-top:4px;}
    #page-asistente .as-pensando{align-self:flex-start;color:var(--ink-soft,var(--soft,#6B6478));font-size:14px;padding:6px 4px;}
    #page-asistente .as-pensando span{animation:as-parpadeo 1.2s infinite;}
    #page-asistente .as-pensando span:nth-child(2){animation-delay:.2s;}#page-asistente .as-pensando span:nth-child(3){animation-delay:.4s;}
    @keyframes as-parpadeo{0%,80%,100%{opacity:.2}40%{opacity:1}}
    #page-asistente .as-tarjeta{align-self:flex-start;max-width:min(88%,520px);width:100%;background:var(--surface,#fff);border:1.5px solid var(--yellow-dark,#C9A227);border-radius:16px;padding:12px 14px;box-sizing:border-box;}
    #page-asistente .as-tarjeta.cerrada{border-color:var(--line,#E4E0F0);}
    #page-asistente .as-tarjeta .as-tarj-top{display:flex;gap:10px;align-items:flex-start;}
    #page-asistente .as-tarjeta img{width:54px;height:54px;object-fit:cover;border-radius:10px;flex-shrink:0;}
    #page-asistente .as-tarjeta .as-estado{font-size:13.5px;font-weight:800;margin-top:8px;}
    #page-asistente .as-tarjeta .as-estado.ok{color:var(--mint-dark,var(--mintdark,#3D7E73));}
    #page-asistente .as-tarjeta .as-estado.no{color:var(--ink-soft,var(--soft,#6B6478));}
    #page-asistente .as-ir{align-self:flex-start;}
    #page-asistente .as-escribir{display:flex;gap:8px;align-items:flex-end;margin-top:10px;position:sticky;bottom:0;background:var(--bg,#FAF9FD);padding:8px 0 4px;}
    #page-asistente .as-escribir textarea{flex:1;resize:none;min-height:46px;max-height:140px;padding:11px 14px;font-size:15.5px;border-radius:14px;border:1.5px solid var(--line,#E4E0F0);font-family:inherit;box-sizing:border-box;background:#fff;}
    #page-asistente .as-escribir textarea:focus{outline:none;border-color:var(--purple-dark,var(--pd,#52486C));}
    #page-asistente .as-escribir .as-btn{flex:0 0 auto;min-width:96px;}
    #page-asistente .as-sug{border:1.5px solid var(--line,#E4E0F0);background:var(--surface,#fff);border-radius:20px;padding:8px 14px;font-size:14px;font-family:inherit;color:var(--purple-dark,var(--pd,#52486C));font-weight:700;cursor:pointer;}
    #page-asistente .as-sug:hover{border-color:var(--purple-dark,var(--pd,#52486C));}
    @media (max-width:640px){#page-asistente .as-msg{max-width:88%;}#page-asistente .as-chat{max-height:calc(100vh - 250px);}}
  `;
  document.head.appendChild(css);

  const ICONO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  const ICONO_LISTA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/></svg>';

  // ── Botón en el menú y página ──
  function abrir(botonArriba) {
    if (typeof window.showPage === 'function' && document.querySelector('.page')) {
      window.showPage('asistente', botonArriba || document.getElementById('as-top'));
      if (typeof window.closeSidebar === 'function') window.closeSidebar();
    }
    window.scrollTo(0, 0);
  }

  function montar() {
    if (document.getElementById('page-asistente')) return;
    const sidebar = document.getElementById('sidebar');
    const contenido = document.querySelector('.content') || document.querySelector('.page')?.parentNode;
    if (!sidebar || !contenido) return; // solo para la app actual (menú lateral)
    const pagina = document.createElement('div');
    pagina.id = 'page-asistente';
    pagina.className = 'page';
    contenido.appendChild(pagina);
    const nav = document.querySelector('.topbar-nav');
    if (nav) {
      const b = document.createElement('button');
      b.className = 'topbar-btn';
      b.id = 'as-top';
      b.innerHTML = ICONO + 'Asistente';
      b.addEventListener('click', () => { abrir(b); irA('inicio'); });
      const pend = document.getElementById('pd-top');
      nav.insertBefore(b, pend ? pend.nextSibling : null);
    }
    const seccion = sidebar.querySelector('.sidebar-section');
    if (seccion) {
      const b = document.createElement('button');
      b.className = 'sidebar-item';
      b.innerHTML = ICONO + 'Asistente';
      b.addEventListener('click', () => { abrir(); irA('inicio'); });
      const pend = [...seccion.querySelectorAll('.sidebar-item')].find((x) => /Pendientes/.test(x.textContent));
      const titulo = seccion.querySelector('.sidebar-title');
      seccion.insertBefore(b, pend ? pend.nextSibling : titulo ? titulo.nextSibling : seccion.firstChild);
    }
    pagina.addEventListener('click', alTocar);
    pagina.addEventListener('change', alCambiar);
    pagina.addEventListener('input', alEscribir);
    pagina.addEventListener('keydown', (ev) => {
      // Enter manda; Shift + Enter hace un renglón nuevo
      if (ev.target.id === 'as-texto' && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        enviar(ev.target.value);
      }
    });
    reemplazarBotonesViejos();
  }

  // Los botones de "Catálogo proveedores" pasan por la vista previa en vez de guardar directo
  function reemplazarBotonesViejos() {
    const desde = (idProv, idArchivo, esNuevo) => function () {
      const campo = document.getElementById(idProv);
      const input = document.getElementById(idArchivo);
      const prov = (campo?.value || '').trim();
      const archivo = input?.files?.[0];
      if (!prov || !archivo) return aviso(esNuevo ? 'Ingresá el nombre del proveedor y seleccioná el archivo' : 'Seleccioná proveedor y archivo');
      abrir();
      prepararVista(prov, archivo, false);
      if (input) input.value = '';
    };
    window.uploadProveedorList = desde('upload-proveedor', 'prov-file-input', false);
    window.uploadNuevaListaProveedor = desde('new-prov-name', 'new-prov-file-input', true);
  }

  const pagina = () => document.getElementById('page-asistente');
  function pintar(html, conSolapas = true) {
    const p = pagina();
    if (!p) return;
    const solapas = conSolapas && cfg.clave && cfg.persona ? `<div class="as-solapas">
      <button class="as-solapa ${pantalla === 'chat' ? 'activa' : ''}" data-acc="solapa-chat">Chat</button>
      <button class="as-solapa ${pantalla !== 'chat' ? 'activa' : ''}" data-acc="solapa-acciones">Acciones</button></div>` : '';
    p.innerHTML = '<p class="page-title">Asistente</p>' + solapas + html;
  }

  function irA(p) {
    if (p === 'inicio') p = solapa === 'chat' ? 'chat' : 'acciones';
    if (p === 'chat' || p === 'acciones') { solapa = p; try { localStorage.setItem(SOLAPA_KEY, p); } catch {} }
    pantalla = p;
    if (!cfg.clave || !cfg.persona) return pantallaEntrar();
    if (p === 'chat') pantallaChat();
    else if (p === 'acciones') { pantallaInicio(); cargarUltimas(); }
    else if (p === 'subir') pantallaSubir();
    else if (p === 'vista') pantallaVista();
    else if (p === 'listo') pantallaListo();
  }

  function pantallaEntrar(error) {
    pintar(`<div class="as-card">
      <div class="as-tit">¿Quién está usando la app?</div>
      <div class="as-det">Lo pedimos una sola vez en este dispositivo, para saber quién confirmó cada cambio. Es la misma clave de Pendientes.</div>
      <select id="as-persona">${PERSONAS.map((p) => `<option ${cfg.persona === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
      <input type="password" id="as-clave" placeholder="Clave de la app" value="${esc(cfg.clave || '')}">
      ${error ? `<div class="as-det" style="color:var(--bad,#A8543B);margin-top:8px;">${esc(error)}</div>` : ''}
      <div class="as-btns"><button class="as-btn as-si" data-acc="entrar">Entrar</button></div>
    </div>`, false);
  }

  function pie() {
    return `<div class="as-pie">Estás como <b>${esc(cfg.persona)}</b> · <button class="as-link" data-acc="salir">Cambiar de persona</button></div>`;
  }

  function pantallaInicio() {
    const filas = ultimas.map((c) => {
      const estado = { aplicado: 'Guardada', deshecho: 'Deshecha', error: 'Guardada en parte' }[c.estado] || c.estado;
      return `<div class="as-fila"><div style="flex:1;min-width:0;">
        <div class="as-nom">${esc(c.titulo)}</div>
        <div class="as-cod">${esc(estado)} · ${esc(c.resuelto_por || '')} ${esc(cuando(c.resuelto_at))}</div>
      </div>${['aplicado', 'error'].includes(c.estado) ? `<button class="as-link" data-acc="deshacer" data-id="${esc(c.id)}">Deshacer</button>` : ''}</div>`;
    }).join('');
    pintar(`
      <div class="as-det" style="margin-bottom:12px;">¿En qué te ayudo? Nada se guarda sin que lo confirmes.</div>
      <button class="as-accion" data-acc="ir-subir">
        <span class="as-ico">${ICONO_LISTA}</span>
        <span><span class="as-tit" style="display:block;">Subir la lista de un proveedor</span>
        <span class="as-det">Te muestro qué productos son nuevos, cuáles cambian de precio y cuáles tengo dudas, y recién ahí guardás.</span></span>
      </button>
      <div class="as-det" style="margin:4px 2px 16px;">Para preguntas sobre ventas, gastos, stock o precios, o para cambiar el precio de un producto, usá la solapa <button class="as-link" data-acc="solapa-chat">Chat</button>. Más adelante: cargar mercadería que llegó y publicar en Tienda Nube.</div>
      ${ultimas.length ? `<div class="as-card"><div class="as-tit">Últimas listas cargadas</div>${filas}</div>` : ''}
      ${pie()}`);
  }

  async function cargarUltimas() {
    try {
      const d = await api('/listas');
      ultimas = d.cargas || [];
      if (pantalla === 'acciones') pantallaInicio();
    } catch (e) { if (e.clave) pantallaEntrar(e.message); }
  }

  let proveedores = [];
  async function pantallaSubir(error) {
    pintar(`<div class="as-card">
      <div class="as-tit">Subir la lista de un proveedor</div>
      <label class="as-campo">Proveedor
        <input type="text" id="as-prov" list="as-provs" placeholder="Escribí o elegí el proveedor" autocomplete="off">
        <datalist id="as-provs">${proveedores.map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
      </label>
      <label class="as-campo">Archivo de la lista (Excel)
        <input type="file" id="as-archivo" accept=".xlsx,.xls,.xlsm,.csv,.ods">
      </label>
      <label class="as-opcion" style="margin-top:12px;"><input type="checkbox" id="as-stock"> <span>Si la lista trae stock, actualizar también el stock del local (y de Tienda Nube)</span></label>
      ${error ? `<div class="as-alerta">${esc(error)}</div>` : ''}
      <div class="as-btns">
        <button class="as-btn as-si" data-acc="ver">Ver qué cambia</button>
        <button class="as-btn as-gris" data-acc="ir-inicio">Volver</button>
      </div>
    </div>${pie()}`);
    if (!proveedores.length) {
      try {
        const d = await api('/proveedores/list');
        proveedores = d.proveedores || [];
        const dl = document.getElementById('as-provs');
        if (dl) dl.innerHTML = proveedores.map((p) => `<option value="${esc(p)}">`).join('');
      } catch {}
    }
  }

  async function prepararVista(proveedor, archivo, conStock) {
    if (!cfg.clave || !cfg.persona) { pantalla = 'subir'; return pantallaEntrar('Primero elegí quién sos y la clave; después volvé a subir la lista.'); }
    if (ocupado) return;
    ocupado = true;
    pantalla = 'cargando';
    pintar(`<div class="as-card as-espera">Estoy leyendo la lista de <b>${esc(proveedor)}</b> y comparándola con el catálogo…<br><br>Puede tardar unos segundos.</div>`);
    try {
      const form = new FormData();
      form.append('file', archivo);
      form.append('proveedor', proveedor);
      form.append('persona', cfg.persona || '');
      form.append('stock', conStock ? 'si' : 'no');
      const d = await api('/listas/vista-previa', { metodo: 'POST', form });
      empezarVista(d.carga);
    } catch (e) {
      pantalla = 'subir';
      if (e.clave) pantallaEntrar(e.message);
      else { await pantallaSubir(e.message); const c = document.getElementById('as-prov'); if (c) c.value = proveedor; }
    } finally { ocupado = false; }
  }

  function empezarVista(c) {
    carga = c;
    abiertas = {};
    elecciones = {};
    for (const it of c.items) {
      if (it.accion === 'actualizar') elecciones[it.i] = { incluir: true };
      else if (it.accion === 'nuevo') elecciones[it.i] = { incluir: !!it.datos.publico };
      else if (it.accion === 'dudoso') elecciones[it.i] = { como: 'saltear' };
      else elecciones[it.i] = {};
    }
    irA('vista');
  }

  // Cuántas cosas se van a guardar con lo elegido
  function contarElegidos() {
    let nuevos = 0, actualizar = 0;
    for (const it of carga.items) {
      const e = elecciones[it.i] || {};
      const precio = leerPrecio(e.precio);
      if (it.accion === 'nuevo' && e.incluir && (it.datos.publico || precio)) nuevos++;
      if (it.accion === 'actualizar' && e.incluir) actualizar++;
      if (it.accion === 'sin_cambios' && precio) actualizar++;
      if (it.accion === 'dudoso' && e.como === 'nuevo' && (it.datos.publico || precio)) nuevos++;
      if (it.accion === 'dudoso' && e.como === 'mismo' && e.producto_id) actualizar++;
    }
    return { nuevos, actualizar, total: nuevos + actualizar };
  }

  function lineaCambio(nombre, antes, despues, pct, grande) {
    return `<div class="as-cambio">${esc(nombre)}: <span class="as-viejo">${esc(pesos(antes))}</span> → <span class="as-nuevo">${esc(pesos(despues))}</span>${pct !== null && pct !== undefined ? `<span class="as-pct ${grande ? 'grande' : ''}">${pct > 0 ? '+' : ''}${esc(String(pct).replace('.', ','))}%</span>` : ''}</div>`;
  }

  function campoPrecio(it, texto) {
    const e = elecciones[it.i] || {};
    return `<div class="as-precio">${esc(texto)} <input type="text" inputmode="decimal" data-precio="${it.i}" value="${esc(e.precio || '')}" placeholder="$"></div>`;
  }

  function filaActualizar(it) {
    const e = elecciones[it.i] || {};
    const c = it.campos || {}, a = it.antes || {}, act = it.actual || {};
    const lineas = [];
    if ('precio_venta' in c) lineas.push(lineaCambio('Venta', a.precio_venta, c.precio_venta, it.variacion, it.grande));
    if ('precio_costo' in c) lineas.push(lineaCambio('Costo', a.precio_costo, c.precio_costo, null));
    if ('stock' in c) lineas.push(`<div class="as-cambio">Stock: <span class="as-viejo">${esc(a.stock ?? '—')}</span> → <span class="as-nuevo">${esc(c.stock)}</span></div>`);
    if ('descripcion' in c) lineas.push('<div class="as-cambio">Se agrega la descripción de la lista</div>');
    const sinPublico = !it.datos.publico;
    return `<div class="as-fila">
      <input type="checkbox" data-incluir="${it.i}" ${e.incluir ? 'checked' : ''} ${it.accion === 'sin_cambios' ? 'style="visibility:hidden"' : ''}>
      <div style="flex:1;min-width:0;">
        <div class="as-nom">${esc(act.nombre || it.datos.nombre)}</div>
        <div class="as-cod">${act.codigo ? `Código ${esc(act.codigo)} · ` : ''}fila ${esc(it.fila)} de la lista</div>
        ${lineas.join('')}
        ${sinPublico ? `<div class="as-cambio">Venta: queda ${esc(pesos(act.precio_venta))}</div>${campoPrecio(it, 'Precio de venta nuevo (opcional):')}` : ''}
        ${(it.avisos || []).filter((x) => !/no trae precio público/.test(x)).map((x) => `<div class="as-av">${esc(x)}</div>`).join('')}
      </div></div>`;
  }

  function filaNuevo(it) {
    const e = elecciones[it.i] || {};
    const d = it.datos;
    return `<div class="as-fila">
      <input type="checkbox" data-incluir="${it.i}" ${e.incluir ? 'checked' : ''} ${d.publico ? '' : 'disabled'}>
      <div style="flex:1;min-width:0;">
        <div class="as-nom">${esc(d.nombre)}</div>
        <div class="as-cod">${d.codigo ? `Código ${esc(d.codigo)} · ` : ''}fila ${esc(it.fila)} de la lista</div>
        <div class="as-cambio">Venta: <span class="as-nuevo">${esc(pesos(d.publico))}</span>${d.costo ? ` · Costo: ${esc(pesos(d.costo))}` : ''}${d.stock !== null && d.stock !== undefined && carga.con_stock ? ` · Stock: ${esc(d.stock)}` : ''}</div>
        ${d.publico ? '' : campoPrecio(it, 'La lista no trae precio público. Precio de venta:')}
        ${(it.avisos || []).filter((x) => !/no trae precio público/.test(x)).map((x) => `<div class="as-av">${esc(x)}</div>`).join('')}
      </div></div>`;
  }

  function filaDudoso(it) {
    const e = elecciones[it.i] || {};
    const d = it.datos;
    const nombreRadio = `como-${it.i}`;
    const opciones = (it.candidatos || []).map((cand) => `
      <label class="as-opcion"><input type="radio" name="${nombreRadio}" data-como="mismo" data-i="${it.i}" data-pid="${esc(cand.id)}" ${e.como === 'mismo' && e.producto_id === cand.id ? 'checked' : ''}>
      <span>Es el mismo que <b>${esc(cand.nombre)}</b>${cand.codigo ? ` (código ${esc(cand.codigo)})` : ''}, hoy a ${esc(pesos(cand.precio_venta))}</span></label>`).join('');
    return `<div class="as-fila" style="display:block;">
      <div class="as-nom">${esc(d.nombre)}</div>
      <div class="as-cod">${d.codigo ? `Código ${esc(d.codigo)} · ` : ''}fila ${esc(it.fila)} de la lista · Venta ${esc(pesos(d.publico))}${d.costo ? ` · Costo ${esc(pesos(d.costo))}` : ''}</div>
      <div class="as-av">${esc(it.motivo || '')}</div>
      ${opciones}
      <label class="as-opcion"><input type="radio" name="${nombreRadio}" data-como="nuevo" data-i="${it.i}" ${e.como === 'nuevo' ? 'checked' : ''}><span>Es un producto nuevo: cargarlo</span></label>
      <label class="as-opcion"><input type="radio" name="${nombreRadio}" data-como="saltear" data-i="${it.i}" ${e.como === 'saltear' ? 'checked' : ''}><span>Saltearlo por ahora</span></label>
      ${e.como === 'nuevo' && !d.publico ? campoPrecio(it, 'Precio de venta:') : ''}
    </div>`;
  }

  function seccion(clave, titulo, detalle, items, filaFn, conMarcar) {
    if (!items.length) return '';
    const todos = abiertas[clave];
    const visibles = todos ? items : items.slice(0, MOSTRAR_DE_A);
    const resto = items.length - visibles.length;
    return `<div class="as-card">
      <div class="as-sec-head"><div class="as-tit">${esc(titulo)} (${items.length})</div>
        ${conMarcar ? `<div><button class="as-link" data-acc="marcar" data-sec="${clave}" data-valor="1">Todos</button> · <button class="as-link" data-acc="marcar" data-sec="${clave}" data-valor="0">Ninguno</button></div>` : ''}</div>
      ${detalle ? `<div class="as-det" style="margin-bottom:6px;">${esc(detalle)}</div>` : ''}
      ${visibles.map(filaFn).join('')}
      ${resto > 0 ? `<button class="as-link" data-acc="ver-todos" data-sec="${clave}">Ver los ${resto} restantes</button>` : ''}
    </div>`;
  }

  function grupos() {
    const items = carga.items;
    return {
      dudosos: items.filter((x) => x.accion === 'dudoso'),
      grandes: items.filter((x) => x.accion === 'actualizar' && x.grande),
      cambios: items.filter((x) => x.accion === 'actualizar' && !x.grande),
      nuevos: items.filter((x) => x.accion === 'nuevo'),
      sin_publico: items.filter((x) => x.accion === 'sin_cambios' && !x.datos.publico),
    };
  }

  function pantallaVista() {
    const c = carga;
    const g = grupos();
    const cu = c.cuenta || {};
    const col = c.columnas || {};
    const columnas = [`el nombre en "${col.nombre}"`, col.codigo && `el código en "${col.codigo}"`, col.costo && `el costo en "${col.costo}"`, col.publico && `el precio público en "${col.publico}"`, col.stock && `el stock en "${col.stock}"`].filter(Boolean).join(', ');
    const n = contarElegidos();
    const sinCambios = c.items.filter((x) => x.accion === 'sin_cambios').length - g.sin_publico.length;
    pintar(`
      <div class="as-card">
        <div class="as-tit">Lista de ${esc(c.proveedor)}${c.proveedor_nuevo ? ' (proveedor nuevo)' : ''}</div>
        <div class="as-det">${esc(c.archivo)} · hoja ${esc(c.hoja)}. Leí ${esc(c.leidos)} productos: ${esc(columnas)}.</div>
        ${c.mapping?.confianza !== 'alto' ? '<div class="as-alerta">No sé bien qué columna es cada precio. Mirá algunos precios antes de guardar.</div>' : ''}
        ${!col.publico ? '<div class="as-alerta">Esta lista no trae precio público. Los precios de venta quedan como están, salvo que escribas uno.</div>' : ''}
        ${c.stock_en_lista && !c.con_stock ? '<div class="as-det" style="margin-top:6px;">La lista trae una columna de stock, pero no la uso porque no se pidió actualizar el stock.</div>' : ''}
        <div class="as-chips">
          <span class="as-chip ok">${esc(cu.nuevos || 0)} nuevos</span>
          <span class="as-chip">${esc(cu.precio || 0)} cambian de precio</span>
          ${cu.grandes ? `<span class="as-chip warn">${esc(cu.grandes)} cambian más de 30%</span>` : ''}
          ${cu.dudosos ? `<span class="as-chip warn">${esc(cu.dudosos)} con dudas</span>` : ''}
          <span class="as-chip">${esc(cu.sin_cambios || 0)} sin cambios</span>
        </div>
      </div>
      ${seccion('dudosos', 'Tengo dudas', 'Elegí qué es cada uno. Si no elegís, se saltean.', g.dudosos, filaDudoso, false)}
      ${seccion('grandes', 'Cambian más de 30%', 'Revisá que el precio esté bien leído antes de guardar.', g.grandes, filaActualizar, true)}
      ${seccion('cambios', 'Cambian de precio', '', g.cambios, filaActualizar, true)}
      ${seccion('nuevos', 'Productos nuevos', '', g.nuevos, filaNuevo, true)}
      ${seccion('sin_publico', 'Sin precio público en la lista', 'No cambian. Si querés, escribí un precio de venta nuevo.', g.sin_publico, filaActualizar, false)}
      <div class="as-det" style="margin:4px 2px 10px;">${sinCambios > 0 ? `${sinCambios} productos están igual que en el catálogo. ` : ''}${cu.repetidas ? `${cu.repetidas} filas estaban repetidas en la lista. ` : ''}${c.ignoradas?.length ? `${c.ignoradas.length} filas no tenían precio y no las tomé.` : ''}</div>
      <div class="as-barra">
        <div class="as-det" id="as-resumen">${resumenTexto(n)}</div>
        <button class="as-btn as-si" data-acc="guardar" ${n.total ? '' : 'disabled'}>Guardar</button>
        <button class="as-btn as-gris" data-acc="cancelar">Cancelar</button>
      </div>`);
  }

  function resumenTexto(n) {
    if (!n.total) return 'No hay nada elegido para guardar.';
    return `Se van a guardar <b>${n.actualizar}</b> productos actualizados y <b>${n.nuevos}</b> nuevos. Se puede deshacer.`;
  }
  function refrescarResumen() {
    const n = contarElegidos();
    const r = document.getElementById('as-resumen');
    if (r) r.innerHTML = resumenTexto(n);
    const b = document.querySelector('#page-asistente [data-acc="guardar"]');
    if (b) b.disabled = !n.total;
  }

  function pantallaListo() {
    const r = resultado || {};
    pintar(`<div class="as-card">
      <div class="as-tit">Listo, se guardó la lista de ${esc(carga?.proveedor || '')}</div>
      <div class="as-det">${esc(r.actualizados || 0)} productos actualizados y ${esc(r.nuevos || 0)} nuevos. Quedó en el Historial de Pendientes con tu nombre.</div>
      <div class="as-btns">
        <button class="as-btn as-gris" data-acc="ir-inicio">Volver al Asistente</button>
        <button class="as-btn as-no" data-acc="deshacer" data-id="${esc(carga?.id || '')}">Deshacer esta carga</button>
      </div>
    </div>`);
  }


  // ── Chat ──
  // Texto del asistente: se escapa todo y solo se permite **negrita**, renglones y listas con "- "
  function textoAHtml(t) {
    const lineas = esc(t).split(/\n/);
    let html = '', enLista = false;
    for (const l of lineas) {
      const m = l.match(/^\s*[-•]\s+(.*)$/);
      if (m) { if (!enLista) { html += '<ul>'; enLista = true; } html += `<li>${m[1]}</li>`; continue; }
      if (enLista) { html += '</ul>'; enLista = false; }
      html += l.trim() ? `${l}<br>` : '<br>';
    }
    if (enLista) html += '</ul>';
    return html.replace(/(<br>)+$/, '').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  }
  const horaDe = (iso) => (iso ? new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '');
  const valorLegible = (campo, v) => (v === null || v === undefined || v === '' ? '—' : /precio/.test(campo) ? pesos(v) : String(v));

  function htmlTarjeta(t, nMsg, nAcc) {
    const prod = t.producto || {};
    const cambios = (t.cambios || []).map((c) => /descripcion|tags/.test(c.campo)
      ? `<div class="as-cambio">${esc(c.etiqueta)}: <span class="as-nuevo">${esc(String(c.despues).slice(0, 200))}</span></div>`
      : `<div class="as-cambio">${esc(c.etiqueta)}: <span class="as-viejo">${esc(valorLegible(c.campo, c.antes))}</span> → <span class="as-nuevo">${esc(valorLegible(c.campo, c.despues))}</span></div>`).join('');
    const abierta = t.estado === 'pendiente' || t.estado === 'pospuesto';
    let pieT = '';
    if (abierta) {
      pieT = `<div class="as-btns" style="margin-top:10px;">
        <button class="as-btn as-si" data-acc="tarj-si" data-m="${nMsg}" data-a="${nAcc}" ${t.ocupada ? 'disabled' : ''}>${t.ocupada ? 'Guardando…' : 'Sí, cambiar'}</button>
        <button class="as-btn as-gris" data-acc="tarj-no" data-m="${nMsg}" data-a="${nAcc}" ${t.ocupada ? 'disabled' : ''}>No</button></div>
        <div class="as-det" style="margin-top:6px;">Si no respondés acá, queda en Pendientes.</div>`;
    } else if (t.estado === 'aplicado') {
      pieT = `<div class="as-estado ok">Hecho${t.resuelto_por ? ` · lo confirmó ${esc(t.resuelto_por)}` : ''}</div>
        <button class="as-link" data-acc="tarj-deshacer" data-m="${nMsg}" data-a="${nAcc}">Deshacer</button>`;
    } else if (t.estado === 'rechazado') pieT = `<div class="as-estado no">No se cambió${t.resuelto_por ? ` (${esc(t.resuelto_por)})` : ''}</div>`;
    else if (t.estado === 'deshecho') pieT = '<div class="as-estado no">Se deshizo: volvió a como estaba</div>';
    else if (t.estado === 'error') pieT = '<div class="as-estado no">No se pudo aplicar. Mirá el Historial de Pendientes.</div>';
    return `<div class="as-tarjeta ${abierta ? '' : 'cerrada'}">
      <div class="as-tarj-top">${t.imagen ? `<img src="${esc(t.imagen)}" alt="">` : ''}<div style="flex:1;min-width:0;">
        <div class="as-det" style="font-weight:800;">${abierta ? '¿Confirmás este cambio?' : 'Cambio de producto'}</div>
        <div class="as-nom">${esc(prod.nombre || '')}</div>
        <div class="as-cod">${esc(prod.proveedor || '')}${prod.codigo ? ` · código ${esc(prod.codigo)}` : ''}</div>
        ${cambios}
      </div></div>${pieT}</div>`;
  }

  function htmlMensajes() {
    if (!conversacion.length) {
      return `<div class="as-msg el">Hola${cfg.persona ? ` ${esc(cfg.persona.split(' ')[0])}` : ''}, escribime lo que necesites: ventas, gastos, stock, precios de un producto o un proveedor. Si me pedís un cambio, te dejo una tarjeta para que lo confirmes; nada se cambia solo.</div>
        <div class="as-chips">${SUGERENCIAS.map((x) => `<button class="as-sug" data-acc="sugerencia" data-texto="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
    }
    return conversacion.map((m, i) => {
      if (m.role === 'user') return `<div class="as-msg yo">${esc(m.content).replace(/\n/g, '<br>')}<span class="as-hora">${esc(horaDe(m.at))}</span></div>`;
      const acciones = (m.acciones || []).map((a, j) => {
        if (a.tipo === 'confirmar') return htmlTarjeta(a, i, j);
        if (a.tipo === 'ir' && a.destino === 'subir_lista') return `<button class="as-btn as-si as-ir" data-acc="chat-subir" data-prov="${esc(a.proveedor || '')}">Subir la lista${a.proveedor ? ` de ${esc(a.proveedor)}` : ''}</button>`;
        if (a.tipo === 'ir' && a.destino === 'pendientes') return '<button class="as-btn as-gris as-ir" data-acc="chat-pendientes">Ir a Pendientes</button>';
        return '';
      }).join('');
      return `<div class="as-msg el ${m.error ? 'error' : ''}">${textoAHtml(m.content)}<span class="as-hora">${esc(horaDe(m.at))}</span>
        ${m.error && i === conversacion.length - 1 ? ' <button class="as-link" data-acc="reintentar">Probar de nuevo</button>' : ''}</div>${acciones}`;
    }).join('') + (esperando ? '<div class="as-pensando">Pensando<span>.</span><span>.</span><span>.</span></div>' : '');
  }

  function pantallaChat() {
    pintar(`<div class="as-chat" id="as-chat">${htmlMensajes()}</div>
      <div class="as-escribir">
        <textarea id="as-texto" rows="1" placeholder="Escribí acá, por ejemplo: ¿cuánto vendimos ayer?">${esc(borrador)}</textarea>
        <button class="as-btn as-si" data-acc="enviar" ${esperando ? 'disabled' : ''}>Enviar</button>
      </div>
      <div class="as-pie">Estás como <b>${esc(cfg.persona)}</b> · <button class="as-link" data-acc="salir">Cambiar de persona</button>${conversacion.length ? ' · <button class="as-link" data-acc="chat-nuevo">Empezar de nuevo</button>' : ''}</div>`);
    bajarChat();
    if (!tarjetasAlDia) refrescarTarjetas();
  }
  function bajarChat() { const c = document.getElementById('as-chat'); if (c) c.scrollTop = c.scrollHeight; }
  function repintarChat() {
    const c = document.getElementById('as-chat');
    if (!c || pantalla !== 'chat') return;
    const abajo = c.scrollHeight - c.scrollTop - c.clientHeight < 80;
    c.innerHTML = htmlMensajes();
    if (abajo) bajarChat();
    const b = pagina()?.querySelector('[data-acc="enviar"]');
    if (b) b.disabled = esperando;
  }

  // Las tarjetas se pueden haber respondido desde Pendientes: se trae cómo están ahora
  async function refrescarTarjetas() {
    const ids = [];
    conversacion.forEach((m) => (m.acciones || []).forEach((a) => { if (a.tipo === 'confirmar' && a.id) ids.push(a.id); }));
    tarjetasAlDia = true;
    if (!ids.length) return;
    try {
      const d = await api(`/asistente/tarjetas?ids=${ids.slice(-50).join(',')}`);
      const porId = Object.fromEntries((d.tarjetas || []).map((t) => [t.id, t]));
      conversacion.forEach((m) => { m.acciones = (m.acciones || []).map((a) => (a.tipo === 'confirmar' && porId[a.id] ? porId[a.id] : a)); });
      guardarChat();
      repintarChat();
    } catch (e) { if (e.clave) pantallaEntrar(e.message); }
  }

  async function enviar(texto) {
    texto = String(texto || '').trim();
    if (!texto || esperando) return;
    conversacion.push({ role: 'user', content: texto.slice(0, 4000), at: new Date().toISOString() });
    borrador = '';
    const campo = document.getElementById('as-texto');
    if (campo) { campo.value = ''; campo.style.height = ''; }
    await pedirRespuesta();
  }
  async function pedirRespuesta() {
    esperando = true;
    guardarChat();
    repintarChat();
    bajarChat();
    try {
      const mensajes = conversacion.filter((m) => !m.error).slice(-20).map((m) => ({ role: m.role, content: m.content }));
      const d = await api('/asistente/chat', { metodo: 'POST', body: { persona: cfg.persona, mensajes } });
      conversacion.push({ role: 'assistant', content: d.texto || 'Listo.', acciones: d.acciones || [], at: new Date().toISOString() });
    } catch (e) {
      if (e.clave) { esperando = false; guardarChat(); return pantallaEntrar(e.message); }
      conversacion.push({ role: 'assistant', content: e.message, error: true, at: new Date().toISOString() });
    } finally {
      esperando = false;
      guardarChat();
      repintarChat();
      bajarChat();
    }
  }

  async function responderTarjeta(el, accion) {
    const m = conversacion[Number(el.dataset.m)];
    const t = m?.acciones?.[Number(el.dataset.a)];
    if (!t || t.ocupada) return;
    if (accion === 'deshacer' && !confirm(`¿Deshacer el cambio de ${t.producto?.nombre || 'este producto'}? Vuelve a como estaba.`)) return;
    t.ocupada = true;
    repintarChat();
    try {
      const ruta = { si: 'si', no: 'no', deshacer: 'deshacer' }[accion];
      const r = await api(`/pendientes/${t.id}/${ruta}`, { metodo: 'POST', body: { persona: cfg.persona } });
      t.estado = r.estado || (accion === 'si' ? 'aplicado' : accion === 'no' ? 'rechazado' : 'deshecho');
      if (accion !== 'deshacer') t.resuelto_por = cfg.persona;
      if (accion === 'si') aviso('Listo, se cambió. Quedó en el Historial de Pendientes.');
    } catch (e) {
      aviso(e.message);
    } finally {
      delete t.ocupada;
      tarjetasAlDia = false;
      guardarChat();
      refrescarTarjetas();
      repintarChat();
    }
  }

  // ── Eventos ──
  function alCambiar(ev) {
    const t = ev.target;
    if (t.dataset.incluir !== undefined) {
      const i = Number(t.dataset.incluir);
      elecciones[i] = { ...(elecciones[i] || {}), incluir: t.checked };
      refrescarResumen();
    } else if (t.dataset.como) {
      const i = Number(t.dataset.i);
      elecciones[i] = { ...(elecciones[i] || {}), como: t.dataset.como, producto_id: t.dataset.pid || null };
      const it = carga?.items?.find((x) => x.i === i);
      if (it && !it.datos.publico) pantallaVistaConScroll(); // muestra u oculta el campo de precio
      else refrescarResumen();
    }
  }
  function alEscribir(ev) {
    const t = ev.target;
    if (t.id === 'as-texto') {
      borrador = t.value;
      t.style.height = '';
      t.style.height = Math.min(t.scrollHeight, 140) + 'px';
      return;
    }
    if (t.dataset.precio === undefined) return;
    const i = Number(t.dataset.precio);
    const it = carga?.items?.find((x) => x.i === i);
    const precio = leerPrecio(t.value);
    elecciones[i] = { ...(elecciones[i] || {}), precio: t.value };
    if (it?.accion === 'nuevo') {
      elecciones[i].incluir = !!precio;
      const caja = pagina().querySelector(`[data-incluir="${i}"]`);
      if (caja) { caja.disabled = !precio; caja.checked = !!precio; }
    }
    refrescarResumen();
  }
  function pantallaVistaConScroll() { const y = window.scrollY; pantallaVista(); window.scrollTo(0, y); }

  async function alTocar(ev) {
    const el = ev.target.closest('[data-acc]');
    if (!el) return;
    const acc = el.dataset.acc;
    if (acc === 'entrar') {
      cfg = { ...cfg, persona: document.getElementById('as-persona').value, clave: document.getElementById('as-clave').value.trim() };
      guardarCfg(cfg);
      return irA(pantalla === 'subir' ? 'subir' : 'inicio');
    }
    if (acc === 'solapa-chat') return irA('chat');
    if (acc === 'solapa-acciones') return irA('acciones');
    if (acc === 'enviar') return enviar(document.getElementById('as-texto')?.value);
    if (acc === 'sugerencia') {
      if (/subir la lista/i.test(el.dataset.texto)) return irA('subir');
      return enviar(el.dataset.texto);
    }
    if (acc === 'reintentar') {
      if (conversacion[conversacion.length - 1]?.error) conversacion.pop();
      return pedirRespuesta();
    }
    if (acc === 'chat-nuevo') {
      if (!confirm('¿Empezar una conversación nueva? Se borra lo que está escrito acá (los cambios confirmados quedan en el Historial de Pendientes).')) return;
      conversacion = [];
      guardarChat();
      return pantallaChat();
    }
    if (acc === 'tarj-si') return responderTarjeta(el, 'si');
    if (acc === 'tarj-no') return responderTarjeta(el, 'no');
    if (acc === 'tarj-deshacer') return responderTarjeta(el, 'deshacer');
    if (acc === 'chat-subir') {
      irA('subir');
      const c = document.getElementById('as-prov');
      if (c && el.dataset.prov) c.value = el.dataset.prov;
      return;
    }
    if (acc === 'chat-pendientes') {
      const b = document.getElementById('pd-top') || [...document.querySelectorAll('#sidebar .sidebar-item')].find((x) => /Pendientes/.test(x.textContent));
      if (b) b.click();
      return;
    }
    if (acc === 'salir') { cfg = { persona: cfg.persona }; guardarCfg(cfg); return pantallaEntrar(); }
    if (acc === 'ir-inicio') return irA('acciones');
    if (acc === 'ir-subir') return irA('subir');
    if (acc === 'ver') {
      const prov = (document.getElementById('as-prov')?.value || '').trim();
      const archivo = document.getElementById('as-archivo')?.files?.[0];
      if (!prov) return aviso('Escribí o elegí el proveedor');
      if (!archivo) return aviso('Elegí el archivo de la lista');
      return prepararVista(prov, archivo, document.getElementById('as-stock')?.checked);
    }
    if (acc === 'ver-todos') { abiertas[el.dataset.sec] = true; return pantallaVistaConScroll(); }
    if (acc === 'marcar') {
      const g = grupos()[el.dataset.sec] || [];
      const valor = el.dataset.valor === '1';
      for (const it of g) {
        if (it.accion === 'nuevo' && !it.datos.publico && !leerPrecio(elecciones[it.i]?.precio)) continue;
        elecciones[it.i] = { ...(elecciones[it.i] || {}), incluir: valor };
      }
      return pantallaVistaConScroll();
    }
    if (acc === 'cancelar') {
      if (!confirm('¿Cancelar? No se guarda nada de esta lista.')) return;
      try { await api(`/listas/${carga.id}/descartar`, { metodo: 'POST', body: { persona: cfg.persona } }); } catch {}
      carga = null;
      return irA('acciones');
    }
    if (acc === 'guardar') {
      const n = contarElegidos();
      if (!n.total) return;
      if (!confirm(`¿Guardar la lista de ${carga.proveedor}? Se actualizan ${n.actualizar} productos y se cargan ${n.nuevos} nuevos. Después se puede deshacer.`)) return;
      if (ocupado) return;
      ocupado = true;
      el.disabled = true;
      el.textContent = 'Guardando…';
      try {
        const r = await api(`/listas/${carga.id}/confirmar`, { metodo: 'POST', body: { persona: cfg.persona, elecciones } });
        resultado = r;
        irA('listo');
      } catch (e) {
        aviso(e.message);
        el.disabled = false;
        el.textContent = 'Guardar';
      } finally { ocupado = false; }
      return;
    }
    if (acc === 'deshacer') {
      const id = el.dataset.id;
      if (!id) return;
      if (!confirm('¿Deshacer la lista entera? Los precios vuelven a como estaban y se sacan los productos nuevos que nadie usó todavía.')) return;
      if (ocupado) return;
      ocupado = true;
      try {
        const r = await api(`/listas/${id}/deshacer`, { metodo: 'POST', body: { persona: cfg.persona } });
        aviso(r.respuesta || 'Listo, se deshizo la carga');
        irA('acciones');
      } catch (e) { aviso(e.message); }
      finally { ocupado = false; }
    }
  }

  function iniciar() {
    montar();
    if (pagina()) irA('inicio');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
