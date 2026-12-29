/* Pestaña "Pendientes" de la app de gestión de Crear y Jugar.
 *
 * Se suma a la app con una sola línea, antes de </body> en el index.html de Netlify:
 *   <script src="https://crearyjugargestion.onrender.com/pendientes/tab.js"></script>
 *
 * Agrega el botón "Pendientes" arriba y en el menú lateral, y su página. La primera vez pide quién es
 * (María Elena, Carlos o Pablo) y la clave (la misma del Estudio). Todo se guarda en este dispositivo.
 */
(function () {
  if (window.__cyjPendientes) return;
  window.__cyjPendientes = true;

  const PERSONAS = ['María Elena', 'Carlos', 'Pablo'];
  // Tarjetas de un producto donde se puede contestar "Ya no se trabaja" (igual que en pendientes.js)
  const TIPOS_CON_DISCONTINUAR = ['tiendanube_vinculo', 'foto', 'cambio_producto', 'pregunta', 'aviso'];
  const CFG_KEY = 'cyj_pendientes_cfg_v1';
  const ORIGEN_SCRIPT = (() => {
    try { return new URL(document.currentScript.src).origin; } catch { return ''; }
  })();

  const leerCfg = () => { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; } };
  const guardarCfg = (c) => { try { localStorage.setItem(CFG_KEY, JSON.stringify(c)); } catch {} };
  let cfg = leerCfg();
  let vista = 'abiertos';
  let datos = null;
  let ocupado = false;

  const servidor = () => (localStorage.getItem('cyj_backend_url_v2') || localStorage.getItem('cyj_backend_url_v1') || ORIGEN_SCRIPT || '').replace(/\/$/, '');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const urlSegura = (u) => (/^https:\/\//.test(String(u || '')) ? esc(u) : '');
  const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
  const cuando = (iso) => iso ? new Date(iso).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

  const NOMBRES_CAMPO = {
    precio_venta: 'Precio de venta', precio_costo: 'Precio de costo', stock: 'Stock', peso: 'Peso', ancho: 'Ancho',
    alto: 'Alto', profundidad: 'Profundidad', edad_min: 'Edad desde', edad_max: 'Edad hasta', descripcion: 'Descripción',
    categoria: 'Categoría', categoria_grande: 'Categoría general', tags: 'Etiquetas',
  };
  const mostrarValor = (campo, v) => {
    if (v === null || v === undefined || v === '') return '(vacío)';
    if (campo === 'precio_venta' || campo === 'precio_costo') return pesos(v);
    return String(v);
  };

  async function api(ruta, { metodo = 'GET', body, form } = {}) {
    const headers = { 'x-admin-key': cfg.clave || '' };
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch(servidor() + ruta, { method: metodo, headers, body: form || (body ? JSON.stringify(body) : undefined) });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) throw new Error('La clave no es correcta. Tocá "Cambiar de persona" para revisarla.');
    if (!r.ok || data.ok === false) throw new Error(data.error || 'No pude conectarme con el servidor. Probá de nuevo en un rato.');
    return data;
  }

  function aviso(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
    else alert(msg);
  }

  // ── Estilos (usan los colores de la app, con valores por si faltan) ──
  const css = document.createElement('style');
  css.textContent = `
    #page-pendientes .pd-card{background:var(--surface,#fff);border:1px solid var(--line,#E4E0F0);border-radius:var(--radius-lg,var(--r-lg,18px));padding:1.1rem 1.2rem;margin-bottom:12px;box-shadow:var(--shadow-card,var(--shadow,none));}
    #page-pendientes .pd-top{display:flex;gap:12px;align-items:flex-start;}
    #page-pendientes .pd-img{width:72px;height:72px;border-radius:12px;object-fit:cover;flex-shrink:0;background:var(--purple-pale,var(--ppale,#F7F6FC));}
    #page-pendientes .pd-tit{font-weight:800;font-size:15.5px;color:var(--purple-dark,var(--pd,#52486C));margin-bottom:4px;}
    #page-pendientes .pd-det{font-size:13.5px;color:var(--ink-soft,var(--soft,#6B6478));line-height:1.5;}
    #page-pendientes .pd-tag{display:inline-block;font-size:11px;font-weight:800;letter-spacing:.02em;color:var(--purple-dark,var(--pd,#52486C));background:var(--purple-light,var(--pl,#EFEDF8));border-radius:20px;padding:2px 9px;margin-bottom:6px;}
    #page-pendientes .pd-cambios{margin-top:10px;font-size:14px;}
    #page-pendientes .pd-cambios div{display:flex;gap:6px;flex-wrap:wrap;padding:3px 0;}
    #page-pendientes .pd-viejo{color:var(--ink-soft,var(--soft,#6B6478));text-decoration:line-through;}
    #page-pendientes .pd-nuevo{font-weight:800;color:var(--mint-dark,var(--mintdark,#3D7E73));}
    #page-pendientes .pd-acc{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;}
    #page-pendientes .pd-btn{flex:1;min-width:92px;padding:12px 10px;font-size:15px;font-weight:800;border:none;border-radius:var(--radius-md,var(--r-md,12px));cursor:pointer;font-family:inherit;}
    #page-pendientes .pd-si{background:var(--mint-dark,var(--mintdark,#3D7E73));color:#fff;}
    #page-pendientes .pd-no{background:var(--peach,#F7D5C4);color:var(--coral-dark,var(--coraldark,#A8543B));}
    #page-pendientes .pd-desp{background:var(--purple-light,var(--pl,#EFEDF8));color:var(--purple-dark,var(--pd,#52486C));}
    #page-pendientes .pd-btn:disabled,#page-pendientes .pd-sec:disabled{opacity:.5;cursor:default;}
    #page-pendientes .pd-otras{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;}
    #page-pendientes .pd-sec{padding:7px 12px;font-size:13px;font-weight:700;border-radius:20px;border:1.5px solid var(--line,#E4E0F0);background:#fff;color:var(--purple-dark,var(--pd,#52486C));cursor:pointer;font-family:inherit;}
    #page-pendientes .pd-panel{margin-top:10px;padding:10px 12px;border-radius:var(--radius-md,var(--r-md,12px));background:var(--purple-pale,var(--ppale,#F7F6FC));}
    #page-pendientes .pd-casilla{display:flex;gap:8px;align-items:flex-start;margin-top:8px;font-size:13.5px;color:var(--ink,#2E2A3A);cursor:pointer;line-height:1.4;}
    #page-pendientes .pd-casilla input{margin-top:2px;width:18px;height:18px;flex-shrink:0;}
    #page-pendientes .pd-nota{margin-top:10px;font-size:13px;line-height:1.5;color:var(--ink,#2E2A3A);background:var(--yellow,#FFF0B3);border-radius:10px;padding:7px 10px;}
    #page-pendientes .pd-nota span{color:var(--ink-soft,var(--soft,#6B6478));}
    #page-pendientes textarea,#page-pendientes input[type=password],#page-pendientes select{width:100%;padding:10px 12px;font-size:14.5px;border-radius:var(--radius-md,var(--r-md,12px));border:1.5px solid var(--line,#E4E0F0);font-family:inherit;margin-top:10px;}
    #page-pendientes .pd-barra{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:14px;}
    #page-pendientes .pd-chip{padding:8px 14px;border-radius:20px;border:1.5px solid var(--line,#E4E0F0);background:#fff;font-weight:700;font-size:13px;cursor:pointer;font-family:inherit;color:var(--purple-dark,var(--pd,#52486C));}
    #page-pendientes .pd-chip.on{background:var(--purple-dark,var(--pd,#52486C));color:#fff;border-color:var(--purple-dark,var(--pd,#52486C));}
    #page-pendientes .pd-vacio{text-align:center;padding:2rem 1rem;color:var(--ink-soft,var(--soft,#6B6478));font-size:14.5px;}
    #page-pendientes .pd-pie{font-size:12.5px;color:var(--ink-soft,var(--soft,#6B6478));margin-top:1rem;line-height:1.6;}
    #page-pendientes .pd-link{background:none;border:none;color:var(--purple-dark,var(--pd,#52486C));font-weight:800;text-decoration:underline;cursor:pointer;font-family:inherit;font-size:12.5px;padding:0;}
    #page-pendientes .pd-pausa{background:var(--yellow,#FFF0B3);color:var(--yellow-dark,var(--yellowdark,#8C6D00));border-radius:var(--radius-md,var(--r-md,12px));padding:10px 12px;font-size:13.5px;font-weight:700;margin-bottom:12px;}
    .pd-badge{background:var(--coral,#F4A896);color:#fff;border-radius:10px;font-size:11px;font-weight:800;padding:1px 6px;margin-left:2px;}
  `;
  document.head.appendChild(css);

  // ── Botón en el menú y página vacía ──
  // Sirve para la app actual (menú lateral + barra de arriba, función showPage) y para la versión vieja (barra .topnav).
  const ICONO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
  const BADGE = '<span class="pd-badge" style="display:none"></span>';

  function abrir(botonArriba) {
    const pagina = document.getElementById('page-pendientes');
    if (typeof window.showPage === 'function' && document.querySelector('.page')) {
      window.showPage('pendientes', botonArriba || document.getElementById('pd-top'));
      if (typeof window.closeSidebar === 'function') window.closeSidebar();
    } else {
      document.querySelectorAll('.navtab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
      if (botonArriba) botonArriba.classList.add('active');
      pagina.classList.add('active');
    }
    window.scrollTo(0, 0);
    cargar();
  }

  function montar() {
    if (document.getElementById('page-pendientes')) return;
    const sidebar = document.getElementById('sidebar');
    const contenido = document.querySelector('.content') || document.querySelector('.page')?.parentNode;
    const barraVieja = document.querySelector('.topnav');
    const pagina = document.createElement('div');
    pagina.id = 'page-pendientes';

    if (sidebar && contenido) {
      // App actual: una página más, un botón arriba (en compu) y uno en el menú lateral (en el celular también)
      pagina.className = 'page';
      contenido.appendChild(pagina);
      const nav = document.querySelector('.topbar-nav');
      if (nav) {
        const b = document.createElement('button');
        b.className = 'topbar-btn';
        b.id = 'pd-top';
        b.innerHTML = ICONO + 'Pendientes' + BADGE;
        b.addEventListener('click', () => abrir(b));
        nav.appendChild(b);
      }
      const seccion = sidebar.querySelector('.sidebar-section');
      if (seccion) {
        const b = document.createElement('button');
        b.className = 'sidebar-item';
        b.innerHTML = ICONO + 'Pendientes' + BADGE;
        b.addEventListener('click', () => abrir());
        const titulo = seccion.querySelector('.sidebar-title');
        seccion.insertBefore(b, titulo ? titulo.nextSibling : seccion.firstChild);
      }
    } else if (barraVieja) {
      // Versión vieja de la app
      const vistaPrevia = document.querySelector('.view:last-of-type') || document.querySelector('.view');
      if (!vistaPrevia) return;
      pagina.className = 'view';
      vistaPrevia.parentNode.insertBefore(pagina, vistaPrevia.nextSibling);
      const b = document.createElement('button');
      b.className = 'navtab';
      b.innerHTML = ICONO + '<span>Pendientes</span>' + BADGE;
      b.addEventListener('click', () => abrir(b));
      const config = [...barraVieja.querySelectorAll('.navtab')].find((x) => /config/i.test(x.textContent));
      barraVieja.insertBefore(b, config || null);
    } else {
      return;
    }
    pagina.addEventListener('click', alTocar);
    if (cfg.clave && cfg.persona) cargar(true);
  }

  function ponerBadge(n) {
    document.querySelectorAll('.pd-badge').forEach((b) => {
      b.textContent = n;
      b.style.display = n > 0 ? '' : 'none';
    });
  }

  // ── Pantallas ──
  function pintar(html) { document.getElementById('page-pendientes').innerHTML = '<p class="page-title">Pendientes</p>' + html; }

  function pantallaInicio(error) {
    pintar(`
      <div class="pd-card">
        <div class="pd-tit">¿Quién está usando la app?</div>
        <div class="pd-det">Lo pedimos una sola vez en este dispositivo, para saber quién respondió cada pendiente.</div>
        <select id="pd-persona">${PERSONAS.map((p) => `<option ${cfg.persona === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
        <input type="password" id="pd-clave" placeholder="Clave (la misma del Estudio)" value="${esc(cfg.clave || '')}">
        ${error ? `<div class="pd-det" style="color:var(--bad,#A8543B);margin-top:8px;">${esc(error)}</div>` : ''}
        <div class="pd-acc"><button class="pd-btn pd-si" data-acc="entrar">Entrar</button></div>
      </div>`);
  }

  function tarjeta(p) {
    const prod = p.producto;
    const foto = urlSegura(p.imagen_url) || urlSegura(prod?.foto);
    const img = foto ? `<img class="pd-img" src="${foto}" alt="" loading="lazy">` : '';
    const etiqueta = { costos_fijos: 'Gastos', tiendanube_vinculo: 'Tienda Nube', venta_doble: 'Ventas', foto: 'Fotos', cambio_producto: 'Producto', discontinuar: 'Producto', pregunta: 'Pregunta', aviso: 'Aviso' }[p.tipo] || 'Pendiente';
    let extra = '';
    let acciones = '';
    const despues = `<button class="pd-btn pd-desp" data-acc="despues" data-id="${p.id}">Después</button>`;

    if (p.tipo === 'cambio_producto') {
      const campos = p.cambio?.campos || {};
      extra = `<div class="pd-cambios">${prod ? `<div><b>${esc(prod.nombre)}</b></div>` : ''}${Object.entries(campos).map(([c, v]) => {
        const antes = prod && c in prod ? prod[c] : undefined;
        return `<div>${esc(NOMBRES_CAMPO[c] || c)}: ${antes !== undefined ? `<span class="pd-viejo">${esc(mostrarValor(c, antes))}</span> →` : ''} <span class="pd-nuevo">${esc(mostrarValor(c, v))}</span></div>`;
      }).join('')}</div>`;
      acciones = `<button class="pd-btn pd-si" data-acc="si" data-id="${p.id}">Sí</button><button class="pd-btn pd-no" data-acc="no" data-id="${p.id}">No</button>${despues}`;
    } else if (p.tipo === 'tiendanube_vinculo') {
      acciones = `<button class="pd-btn pd-si" data-acc="si" data-id="${p.id}">Sí, es el mismo</button><button class="pd-btn pd-no" data-acc="no-motivo" data-motivo="otro" data-id="${p.id}">Es otro producto</button>${despues}`;
    } else if (p.tipo === 'venta_doble') {
      acciones = `<button class="pd-btn pd-si" data-acc="si" data-id="${p.id}">Sí, está repetida</button><button class="pd-btn pd-no" data-acc="no" data-id="${p.id}">No</button>${despues}`;
    } else if (p.tipo === 'foto') {
      extra = `<input type="file" accept="image/*" capture="environment" id="pd-file-${p.id}" data-foto="${p.id}" style="display:none">`;
      acciones = `<button class="pd-btn pd-si" data-acc="elegir-foto" data-id="${p.id}">Subir foto</button><button class="pd-btn pd-no" data-acc="no" data-id="${p.id}">No hace falta</button>${despues}`;
    } else if (p.tipo === 'costos_fijos' || p.tipo === 'pregunta') {
      extra = `<textarea id="pd-resp-${p.id}" rows="2" placeholder="${p.tipo === 'costos_fijos' ? 'Ej.: alquiler 450.000, luz 38.000…' : 'Escribí la respuesta'}"></textarea>`;
      acciones = `<button class="pd-btn pd-si" data-acc="responder" data-id="${p.id}">Responder</button>${p.tipo === 'costos_fijos' ? `<button class="pd-btn pd-no" data-acc="si" data-id="${p.id}">Ya los cargué</button>` : ''}${despues}`;
    } else if (p.tipo === 'discontinuar') {
      // Propuesta del asistente (por algo que escribieron en "Otra cosa")
      if (prod?.en_tienda_nube) extra = casillaTn(p.id, 'Ocultarlo también en Tienda Nube (no se borra y se puede volver a mostrar)');
      acciones = `<button class="pd-btn pd-si" data-acc="si-disc" data-id="${p.id}">Sí, ya no se trabaja</button><button class="pd-btn pd-no" data-acc="no" data-id="${p.id}">No</button>${despues}`;
    } else {
      acciones = `<button class="pd-btn pd-si" data-acc="si" data-id="${p.id}">Listo</button>${despues}`;
    }

    // Respuestas propias de cada tarjeta, en una segunda fila más chica
    const otras = [];
    if (p.tipo === 'tiendanube_vinculo') otras.push(`<button class="pd-sec" data-acc="no-motivo" data-motivo="no_en_tn" data-id="${p.id}">No está en Tienda Nube</button>`);
    const puedeDiscontinuar = p.producto_id && prod && !prod.discontinuado && TIPOS_CON_DISCONTINUAR.includes(p.tipo);
    if (puedeDiscontinuar) otras.push(`<button class="pd-sec" data-acc="disc-abrir" data-id="${p.id}">Ya no se trabaja</button>`);
    const conOtraCosa = !['costos_fijos', 'pregunta'].includes(p.tipo);
    if (conOtraCosa) otras.push(`<button class="pd-sec" data-acc="otra-abrir" data-id="${p.id}">Otra cosa…</button>`);

    let paneles = '';
    if (puedeDiscontinuar) {
      const tnTexto = p.tipo === 'tiendanube_vinculo'
        ? (prod.en_tienda_nube ? 'Ocultar también sus publicaciones en Tienda Nube (no se borran y se pueden volver a mostrar)' : 'Ocultar también la publicación de Tienda Nube de esta tarjeta (no se borra y se puede volver a mostrar)')
        : prod.en_tienda_nube ? 'Ocultarlo también en Tienda Nube (no se borra y se puede volver a mostrar)' : '';
      paneles += `<div class="pd-panel" id="pd-disc-${p.id}" style="display:none">
        <div class="pd-det">Vas a marcar <b>${esc(prod.nombre)}</b> como que ya no se trabaja. Deja de aparecer en Pendientes y en los controles. Se puede deshacer desde Historial.</div>
        ${tnTexto ? casillaTn(p.id, tnTexto) : ''}
        <div class="pd-acc"><button class="pd-btn pd-si" data-acc="disc-si" data-id="${p.id}">Sí, ya no se trabaja</button><button class="pd-btn pd-desp" data-acc="cerrar-panel" data-id="${p.id}">Volver</button></div>
      </div>`;
    }
    if (conOtraCosa) {
      paneles += `<div class="pd-panel" id="pd-otra-${p.id}" style="display:none">
        <textarea id="pd-otra-txt-${p.id}" rows="2" maxlength="1000" placeholder="Contá qué pasa con esto. Ej.: el precio nuevo es 12.500 · ese ya no viene más · lo veo con Carlos"></textarea>
        <div class="pd-acc"><button class="pd-btn pd-si" data-acc="otra-enviar" data-id="${p.id}">Enviar</button><button class="pd-btn pd-desp" data-acc="cerrar-panel" data-id="${p.id}">Volver</button></div>
      </div>`;
    }

    const notas = (p.ref?.notas || []).map((n) => `<div class="pd-nota"><b>${esc(n.persona || 'Alguien')}</b> escribió: ${esc(n.texto)}${n.nota ? `<br><span>${esc(n.nota)}</span>` : ''}</div>`).join('');

    return `<div class="pd-card" id="pd-${p.id}">
      <div class="pd-top">${img}<div style="flex:1;min-width:0;">
        <span class="pd-tag">${esc(etiqueta)}</span>
        <div class="pd-tit">${esc(p.titulo)}</div>
        ${p.detalle ? `<div class="pd-det">${esc(p.detalle)}</div>` : ''}
      </div></div>
      ${notas}
      ${extra}
      <div class="pd-acc">${acciones}</div>
      ${otras.length ? `<div class="pd-otras">${otras.join('')}</div>` : ''}
      ${paneles}
    </div>`;
  }

  function casillaTn(id, texto) {
    return `<label class="pd-casilla"><input type="checkbox" id="pd-tn-${id}" checked> ${esc(texto)}</label>`;
  }

  function filaHistorial(p) {
    const estado = { aplicado: 'Hecho', resuelto: 'Respondido', rechazado: 'No', error: 'No se pudo', deshecho: 'Deshecho' }[p.estado] || p.estado;
    const puedeDeshacer = (['cambio_producto', 'discontinuar'].includes(p.tipo) && p.estado === 'aplicado') || (p.tipo === 'carga_lista' && ['aplicado', 'error'].includes(p.estado));
    return `<div class="pd-card" style="padding:.85rem 1rem;">
      <div class="pd-tit" style="font-size:14px;">${esc(p.titulo)}</div>
      <div class="pd-det"><b>${esc(estado)}</b>${p.respuesta ? `: ${esc(p.respuesta)}` : ''}${p.error ? ` (${esc(p.error)})` : ''}</div>
      <div class="pd-det" style="font-size:12px;">${esc(p.resuelto_por || '')} ${esc(cuando(p.resuelto_at))}</div>
      ${puedeDeshacer ? `<div class="pd-acc"><button class="pd-btn pd-desp" style="flex:0;min-width:120px;padding:8px 12px;font-size:13px;" data-acc="deshacer" data-id="${p.id}" data-tipo="${esc(p.tipo)}">${p.tipo === 'carga_lista' ? 'Deshacer la carga' : p.tipo === 'discontinuar' ? 'Se vuelve a trabajar' : 'Deshacer'}</button></div>` : ''}
    </div>`;
  }

  function pantallaLista() {
    const d = datos || { pendientes: [] };
    const lista = d.pendientes || [];
    let cuerpo;
    if (vista === 'historial') {
      cuerpo = lista.length ? lista.map(filaHistorial).join('') : '<div class="pd-vacio">Todavía no hay nada resuelto.</div>';
    } else {
      cuerpo = lista.length ? lista.map(tarjeta).join('')
        : `<div class="pd-vacio">No hay nada pendiente. ¡Todo al día!${d.pospuestos ? `<br>${d.pospuestos} quedaron para después.` : ''}</div>`;
    }
    pintar(`
      ${d.pausado ? '<div class="pd-pausa">El agente está en pausa: no aparecen pendientes nuevos.</div>' : ''}
      <div class="pd-barra">
        <button class="pd-chip ${vista === 'abiertos' ? 'on' : ''}" data-acc="ver-abiertos">Para responder</button>
        <button class="pd-chip ${vista === 'historial' ? 'on' : ''}" data-acc="ver-historial">Historial</button>
      </div>
      ${cuerpo}
      <div class="pd-pie">
        Estás como <b>${esc(cfg.persona)}</b> · <button class="pd-link" data-acc="salir">Cambiar de persona</button><br>
        Nada cambia sin un "Sí". ${d.ultimo_control_at ? `Última revisión: ${esc(cuando(d.ultimo_control_at))}.` : ''}<br>
        <button class="pd-link" data-acc="pausa">${d.pausado ? 'Reanudar el agente' : 'Pausar el agente'}</button>
      </div>`);
  }

  async function cargar(soloBadge) {
    if (!cfg.clave || !cfg.persona) { if (!soloBadge) pantallaInicio(); return; }
    try {
      const d = await api(`/pendientes?vista=${vista}`);
      if (vista === 'abiertos') ponerBadge((d.pendientes || []).length);
      if (soloBadge) return;
      datos = d;
      pantallaLista();
    } catch (e) {
      if (soloBadge) return;
      if (/clave/i.test(e.message)) pantallaInicio(e.message);
      else pintar(`<div class="pd-vacio">${esc(e.message)}<br><br><button class="pd-chip" data-acc="reintentar">Probar de nuevo</button></div>`);
    }
  }

  async function accion(ruta, body, form) {
    if (ocupado) return;
    ocupado = true;
    document.querySelectorAll('#page-pendientes .pd-btn, #page-pendientes .pd-sec').forEach((b) => (b.disabled = true));
    try {
      const data = await api(ruta, { metodo: 'POST', body, form });
      await cargar();
      if (data?.mensaje) aviso(data.mensaje);
      if (data?.error_tn) aviso(`${data.error_tn}. Quedó anotado en el Historial.`);
      return data;
    } catch (e) {
      aviso(e.message);
      document.querySelectorAll('#page-pendientes .pd-btn, #page-pendientes .pd-sec').forEach((b) => (b.disabled = false));
    } finally {
      ocupado = false;
    }
  }

  async function alTocar(ev) {
    const el = ev.target.closest('[data-acc]');
    if (!el) return;
    const acc = el.dataset.acc;
    const id = el.dataset.id;
    const persona = cfg.persona;

    if (acc === 'entrar') {
      cfg = { persona: document.getElementById('pd-persona').value, clave: document.getElementById('pd-clave').value.trim() };
      guardarCfg(cfg);
      return cargar();
    }
    if (acc === 'salir') { cfg = { persona: cfg.persona }; guardarCfg(cfg); ponerBadge(0); return pantallaInicio(); }
    if (acc === 'reintentar') return cargar();
    if (acc === 'ver-abiertos' || acc === 'ver-historial') { vista = acc === 'ver-abiertos' ? 'abiertos' : 'historial'; return cargar(); }
    if (acc === 'pausa') {
      const pausar = !datos?.pausado;
      if (pausar && !confirm('¿Pausar el agente? No van a aparecer pendientes nuevos hasta que lo reanudes.')) return;
      return accion('/pendientes/pausa', { pausado: pausar, persona });
    }
    if (acc === 'si' || acc === 'no' || acc === 'despues') return accion(`/pendientes/${id}/${acc}`, { persona });
    if (acc === 'no-motivo') return accion(`/pendientes/${id}/no`, { persona, motivo: el.dataset.motivo });
    if (acc === 'disc-abrir' || acc === 'otra-abrir') {
      document.querySelectorAll(`#pd-${id} .pd-panel`).forEach((x) => (x.style.display = 'none'));
      const panel = document.getElementById(acc === 'disc-abrir' ? `pd-disc-${id}` : `pd-otra-${id}`);
      if (panel) panel.style.display = '';
      if (acc === 'otra-abrir') document.getElementById(`pd-otra-txt-${id}`)?.focus();
      return;
    }
    if (acc === 'cerrar-panel') { document.querySelectorAll(`#pd-${id} .pd-panel`).forEach((x) => (x.style.display = 'none')); return; }
    if (acc === 'disc-si') {
      const casilla = document.getElementById(`pd-tn-${id}`);
      return accion(`/pendientes/${id}/discontinuar`, { persona, ocultar_tn: !!casilla?.checked });
    }
    if (acc === 'si-disc') {
      const casilla = document.getElementById(`pd-tn-${id}`);
      return accion(`/pendientes/${id}/si`, { persona, ocultar_tn: casilla ? casilla.checked : false });
    }
    if (acc === 'otra-enviar') {
      const texto = (document.getElementById(`pd-otra-txt-${id}`)?.value || '').trim();
      if (!texto) return aviso('Escribí qué pasa antes de enviar');
      el.textContent = 'Leyendo…';
      const r = await accion(`/pendientes/${id}/otra`, { persona, texto });
      if (!r) el.textContent = 'Enviar';
      return r;
    }
    if (acc === 'responder') {
      const texto = (document.getElementById(`pd-resp-${id}`)?.value || '').trim();
      if (!texto) return aviso('Escribí la respuesta antes de enviar');
      return accion(`/pendientes/${id}/responder`, { persona, texto });
    }
    if (acc === 'deshacer') {
      const pregunta = el.dataset.tipo === 'carga_lista'
        ? '¿Deshacer la lista entera? Los precios vuelven a como estaban y se sacan los productos nuevos que nadie usó todavía.'
        : el.dataset.tipo === 'discontinuar'
          ? '¿Se vuelve a trabajar este producto? Vuelve a aparecer en los controles y, si se había ocultado en Tienda Nube, se vuelve a mostrar.'
          : '¿Volver este producto a como estaba antes?';
      if (!confirm(pregunta)) return;
      return accion(`/pendientes/${id}/deshacer`, { persona });
    }
    if (acc === 'elegir-foto') {
      const input = document.getElementById(`pd-file-${id}`);
      if (!input) return;
      input.onchange = () => {
        if (!input.files?.length) return;
        const form = new FormData();
        form.append('persona', persona || '');
        for (const f of input.files) form.append('fotos', f);
        accion(`/pendientes/${id}/foto`, null, form);
      };
      input.click();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar);
  else montar();
  // Refresca el número de la pestaña cada 10 minutos
  setInterval(() => { if (!document.getElementById('page-pendientes')?.classList.contains('active')) cargar(true); }, 10 * 60e3);
})();
