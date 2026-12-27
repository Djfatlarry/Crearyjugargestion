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
 */
(function () {
  if (window.__cyjAsistente) return;
  window.__cyjAsistente = true;

  const PERSONAS = ['María Elena', 'Carlos', 'Pablo'];
  const CFG_KEY = 'cyj_pendientes_cfg_v1'; // la misma persona y clave que Pendientes
  const ORIGEN_SCRIPT = (() => { try { return new URL(document.currentScript.src).origin; } catch { return ''; } })();
  const MOSTRAR_DE_A = 40;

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
  function pintar(html) { const p = pagina(); if (p) p.innerHTML = '<p class="page-title">Asistente</p>' + html; }

  function irA(p) {
    pantalla = p;
    if (!cfg.clave || !cfg.persona) return pantallaEntrar();
    if (p === 'inicio') { pantallaInicio(); cargarUltimas(); }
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
    </div>`);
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
      <div class="as-det" style="margin:4px 2px 16px;">Más adelante: cargar mercadería que llegó, publicar en Tienda Nube y preguntas sobre ventas y stock.</div>
      ${ultimas.length ? `<div class="as-card"><div class="as-tit">Últimas listas cargadas</div>${filas}</div>` : ''}
      ${pie()}`);
  }

  async function cargarUltimas() {
    try {
      const d = await api('/listas');
      ultimas = d.cargas || [];
      if (pantalla === 'inicio') pantallaInicio();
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
    if (acc === 'salir') { cfg = { persona: cfg.persona }; guardarCfg(cfg); return pantallaEntrar(); }
    if (acc === 'ir-inicio') return irA('inicio');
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
      return irA('inicio');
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
        irA('inicio');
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
