// ─── PESTAÑA PENDIENTES ──────────────────────────────────────────────────────
// Avisos y propuestas para que María Elena, Carlos o Pablo respondan con Sí / No / Después.
//
// De dónde salen:
//   - Controles fijos del servidor (sin IA), una vez por día después de las 20:30 (hora de Buenos Aires).
//   - El agente, por POST /pendientes (con clave). El agente solo propone: el cambio se aplica
//     recién cuando alguien toca "Sí" en la pestaña.
//
// Qué se aplica con el "Sí":
//   - cambio_producto: solo los campos de CAMPOS_PERMITIDOS, por la misma ruta que usa la app
//     (PATCH /proveedores/:id), así queda en precio_log y el stock se manda a Tienda Nube.
//   - tiendanube_vinculo: confirma el vínculo con la ruta de reconciliación que ya existe.
//   - foto: se sube la foto con la ruta de fotos que ya existe.
//   - discontinuar: marca el producto como que "ya no se trabaja" (deja de aparecer en los controles)
//     y, si la persona deja tildada la casilla, oculta su publicación en Tienda Nube (no la borra).
//   - El resto (preguntas y avisos) solo queda registrado como resuelto, con la respuesta.
// Desde acá no se borra nada.
//
// Además de Sí / No / Después, cada tarjeta tiene respuestas propias según su tipo:
//   - "Ya no se trabaja" (POST /pendientes/:id/discontinuar): se confirma en la misma tarjeta.
//   - En un vínculo con Tienda Nube: "Es otro producto" y "No está en Tienda Nube" (POST /no con motivo).
//   - "Otra cosa" (POST /pendientes/:id/otra): texto libre que lee el asistente (chat.js). Queda en el
//     Historial y, si implica un cambio, el asistente deja una tarjeta nueva para confirmar.
//
// Todas las rutas piden la clave de admin (header x-admin-key, la misma IG_ADMIN_KEY del Estudio),
// salvo /pendientes/tab.js, que es solo el código de la pestaña.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const ZONA = 'America/Argentina/Buenos_Aires';
const HORA_CONTROL = 20.5;            // 20:30, después del cierre
const MAX_ABIERTOS_POR_TIPO = { tiendanube_vinculo: 5, foto: 10, venta_doble: 5 };
const NO_REPETIR_DIAS = 30;           // un aviso ya resuelto no vuelve a aparecer en este plazo

const TIPOS = ['costos_fijos', 'tiendanube_vinculo', 'venta_doble', 'foto', 'cambio_producto', 'discontinuar', 'pregunta', 'aviso'];
const TIPOS_DEL_AGENTE = ['cambio_producto', 'discontinuar', 'pregunta', 'aviso'];
// Tarjetas de un producto donde se puede contestar "Ya no se trabaja"
const TIPOS_CON_DISCONTINUAR = ['tiendanube_vinculo', 'foto', 'cambio_producto', 'pregunta', 'aviso'];
// Respuestas propias del "No", según el tipo de tarjeta
const RESPUESTAS_NO = {
  tiendanube_vinculo: { otro: 'Es otro producto', no_en_tn: 'No está en Tienda Nube' },
};

// Campos de producto que el agente puede proponer cambiar (y que la pestaña puede aplicar)
const CAMPOS_PERMITIDOS = {
  precio_venta: 'numero', precio_costo: 'numero', stock: 'entero',
  peso: 'numero', ancho: 'numero', alto: 'numero', profundidad: 'numero',
  edad_min: 'numero', edad_max: 'numero',
  descripcion: 'texto', categoria: 'texto', categoria_grande: 'texto', tags: 'texto',
};

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function ok(res, data) { res.json({ ok: true, ...data }); }
function err(res, msg, status = 500) { res.status(status).json({ ok: false, error: msg }); }

// Fecha y hora de Buenos Aires
function ahoraAR() {
  const partes = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return {
    fecha: `${partes.year}-${partes.month}-${partes.day}`,
    anio: Number(partes.year), mes: Number(partes.month), dia: Number(partes.day),
    hora: Number(partes.hour) + Number(partes.minute) / 60,
  };
}

// Mañana a las 9:00 de Buenos Aires (UTC-3), para "Después"
function mananaALas9() {
  const { anio, mes, dia } = ahoraAR();
  return new Date(Date.UTC(anio, mes - 1, dia + 1, 12, 0, 0)).toISOString();
}

function primeraFoto(imagenes) {
  return Array.isArray(imagenes) && imagenes.length ? String(imagenes[0]) : null;
}

function pesos(n) {
  return '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
}

// Valida y normaliza los campos de un cambio propuesto. Devuelve { campos } o { error }.
function validarCampos(campos) {
  if (!campos || typeof campos !== 'object' || Array.isArray(campos)) return { error: 'Falta "campos" con los valores nuevos' };
  const limpios = {};
  for (const [campo, valor] of Object.entries(campos)) {
    const tipo = CAMPOS_PERMITIDOS[campo];
    if (!tipo) return { error: `El campo "${campo}" no se puede cambiar desde Pendientes` };
    if (tipo === 'texto') {
      if (valor !== null && typeof valor !== 'string') return { error: `"${campo}" tiene que ser texto` };
      limpios[campo] = valor;
    } else {
      const n = Number(valor);
      if (valor === null || valor === '' || !Number.isFinite(n) || n < 0) return { error: `"${campo}" tiene que ser un número válido` };
      if (tipo === 'entero' && !Number.isInteger(n)) return { error: `"${campo}" tiene que ser un número entero` };
      limpios[campo] = n;
    }
  }
  if (!Object.keys(limpios).length) return { error: 'El cambio no trae ningún campo' };
  return { campos: limpios };
}

module.exports = function registrarPendientes(app, sb, { puerto, tn } = {}) {
  const subida = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

  const requiereClave = (req, res, next) => {
    const clave = process.env.IG_ADMIN_KEY;
    if (!clave) return err(res, 'Falta configurar IG_ADMIN_KEY en el servidor', 503);
    const enviada = Buffer.from(String(req.get('x-admin-key') || ''));
    const esperada = Buffer.from(clave);
    if (enviada.length !== esperada.length || !crypto.timingSafeEqual(enviada, esperada)) return err(res, 'Clave inválida', 401);
    next();
  };

  // Llamada a otra ruta de este mismo servidor (para reusar lo que ya hace la app)
  async function interno(metodo, ruta, { body, form } = {}) {
    const headers = { 'x-admin-key': process.env.IG_ADMIN_KEY || '' };
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, {
      method: metodo, headers, body: form || (body ? JSON.stringify(body) : undefined),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Error ${r.status} en ${ruta}`);
    return data;
  }

  // ── Configuración (pausa y último control) en la tabla config ──
  async function leerConfig() {
    const filas = await sb('GET', 'config', { filter: 'key=eq.pendientes' });
    return filas?.[0]?.value || {};
  }
  async function guardarConfig(cambios) {
    const actual = await leerConfig();
    const value = { ...actual, ...cambios };
    await sb('POST', 'config', {
      body: { key: 'pendientes', value, updated_at: new Date().toISOString() },
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
    return value;
  }

  async function buscar(id) {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
    return (await sb('GET', 'pendientes', { filter: `id=eq.${id}` }))?.[0] || null;
  }

  async function actualizar(id, cambios) {
    await sb('PATCH', `pendientes?id=eq.${id}`, { body: { ...cambios, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
  }

  // Crea un pendiente si no hay uno igual abierto ni resuelto hace poco. Devuelve true si lo creó.
  async function crear(p, clavesUsadas) {
    if (p.clave_unica && clavesUsadas?.has(p.clave_unica)) return false;
    try {
      await sb('POST', 'pendientes', { body: p, prefer: 'return=minimal' });
      if (p.clave_unica) clavesUsadas?.add(p.clave_unica);
      return true;
    } catch (e) {
      if (/23505|duplicate key/i.test(e.message)) return false; // ya estaba abierto
      throw e;
    }
  }

  // ── CONTROLES FIJOS (sin IA) ──────────────────────────────────────────────
  async function correrControles() {
    const desde = new Date(Date.now() - NO_REPETIR_DIAS * 864e5).toISOString();
    const recientes = await sb('GET', 'pendientes', {
      select: 'clave_unica,tipo,estado,created_at',
      filter: `or=(estado.in.(pendiente,pospuesto),created_at.gte.${desde})`,
      limit: 5000,
    }) || [];
    const claves = new Set(recientes.map((r) => r.clave_unica).filter(Boolean));
    const abiertos = (tipo) => recientes.filter((r) => r.tipo === tipo && ['pendiente', 'pospuesto'].includes(r.estado)).length;
    const creados = { costos_fijos: 0, tiendanube_vinculo: 0, venta_doble: 0, foto: 0 };

    // 1. Costos fijos del mes anterior sin cargar
    const hoy = ahoraAR();
    const anterior = new Date(Date.UTC(hoy.anio, hoy.mes - 2, 1));
    const mesAnt = `${anterior.getUTCFullYear()}-${String(anterior.getUTCMonth() + 1).padStart(2, '0')}`;
    const fijos = await sb('GET', 'gastos', { select: 'id', filter: `mes=eq.${mesAnt}&fijo=eq.true&or=(historico.is.null,historico.eq.false)`, limit: 1 });
    if (!(fijos || []).length) {
      const nombreMes = MESES[anterior.getUTCMonth()];
      if (await crear({
        tipo: 'costos_fijos', clave_unica: `costos_fijos:${mesAnt}`,
        titulo: `Faltan los costos fijos de ${nombreMes}`,
        detalle: `No hay ningún costo fijo cargado para ${nombreMes}. Se pueden cargar en Config; acá pueden contestar cuándo los cargan o anotar los montos.`,
        ref: { mes: mesAnt },
      }, claves)) creados.costos_fijos++;
    }

    // 2. Vínculos con Tienda Nube por confirmar (de a 5)
    let lugar = MAX_ABIERTOS_POR_TIPO.tiendanube_vinculo - abiertos('tiendanube_vinculo');
    if (lugar > 0) {
      const matches = await sb('GET', 'tiendanube_matches_pendientes', {
        select: 'id,proveedor_id,tiendanube_product_id,tiendanube_nombre,proveedor_nombre,confianza,tiendanube_data',
        filter: 'estado=eq.pendiente', order: 'confianza.desc', limit: 200,
      }) || [];
      // Se saltean: productos que ya no se trabajan, productos que ya están vinculados a esa misma
      // publicación, y productos que ya tienen una tarjeta de vínculo abierta
      const idsProv = [...new Set(matches.map((m) => m.proveedor_id).filter(Boolean))];
      const provs = idsProv.length ? await sb('GET', 'proveedores', {
        select: 'id,tiendanube_product_id,discontinuado',
        filter: `id=in.(${idsProv.map((i) => `"${String(i).replace(/"/g, '')}"`).join(',')})`, limit: idsProv.length,
      }) || [] : [];
      const provPorId = Object.fromEntries(provs.map((p) => [p.id, p]));
      const abiertasVinculo = await sb('GET', 'pendientes', {
        select: 'producto_id', filter: 'tipo=eq.tiendanube_vinculo&estado=in.(pendiente,pospuesto)', limit: 200,
      }) || [];
      const pares = new Set(abiertasVinculo.map((a) => a.producto_id)); // una tarjeta abierta por producto
      for (const m of matches) {
        if (lugar <= 0) break;
        const prov = provPorId[m.proveedor_id];
        if (!prov || prov.discontinuado) continue;
        if (prov.tiendanube_product_id && Number(prov.tiendanube_product_id) === Number(m.tiendanube_product_id)) continue;
        const par = m.proveedor_id;
        if (pares.has(par)) continue;
        const fotoTn = m.tiendanube_data?.images?.[0]?.src || null;
        if (await crear({
          tipo: 'tiendanube_vinculo', clave_unica: `tn_match:${m.id}`,
          titulo: '¿Son el mismo producto?',
          detalle: `En la app: "${m.proveedor_nombre}". En Tienda Nube: "${m.tiendanube_nombre}".`,
          producto_id: m.proveedor_id, imagen_url: fotoTn,
          ref: { match_id: m.id, confianza: m.confianza, tiendanube_product_id: m.tiendanube_product_id },
        }, claves)) { creados.tiendanube_vinculo++; lugar--; pares.add(par); }
      }
    }

    // 3. Posibles ventas cargadas dos veces (últimos 7 días: mismo total, mismo medio y mismos productos con menos de 3 minutos de diferencia)
    lugar = MAX_ABIERTOS_POR_TIPO.venta_doble - abiertos('venta_doble');
    if (lugar > 0) {
      const desdeVentas = new Date(Date.now() - 7 * 864e5).toISOString();
      const ventas = await sb('GET', 'ventas', { select: 'id,fecha,total,medio_pago,items', filter: `fecha=gte.${desdeVentas}`, order: 'fecha.asc', limit: 3000 }) || [];
      const firma = (v) => `${v.total}|${v.medio_pago}|${JSON.stringify((v.items || []).map((i) => [i.producto_id || i.nombre, i.cantidad]))}`;
      for (let i = 1; i < ventas.length && lugar > 0; i++) {
        const a = ventas[i - 1], b = ventas[i];
        if (firma(a) !== firma(b)) continue;
        if (Math.abs(new Date(b.fecha) - new Date(a.fecha)) > 3 * 60e3) continue;
        const hora = new Date(a.fecha).toLocaleString('es-AR', { timeZone: ZONA, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
        if (await crear({
          tipo: 'venta_doble', clave_unica: `venta_doble:${[a.id, b.id].sort().join(',')}`,
          titulo: '¿Esta venta se cargó dos veces?',
          detalle: `Hay dos ventas iguales de ${pesos(a.total)} en ${a.medio_pago || 'sin medio de pago'}, el ${hora}. Si está repetida, se borra una desde Historial.`,
          ref: { ventas: [a.id, b.id] },
        }, claves)) { creados.venta_doble++; lugar--; }
      }
    }

    // 4. Productos con stock, sin foto y sin publicar (de a 10 por semana)
    const fotoReciente = recientes.some((r) => r.tipo === 'foto' && new Date(r.created_at) > new Date(Date.now() - 7 * 864e5));
    lugar = MAX_ABIERTOS_POR_TIPO.foto - abiertos('foto');
    if (lugar > 0 && !fotoReciente) {
      const sinFoto = await sb('GET', 'proveedores', {
        select: 'id,nombre,proveedor,stock,imagenes',
        filter: 'stock=gt.0&tiendanube_product_id=is.null&discontinuado=is.false', order: 'stock.desc', limit: 2000,
      }) || [];
      for (const p of sinFoto) {
        if (lugar <= 0) break;
        if (primeraFoto(p.imagenes)) continue;
        if (await crear({
          tipo: 'foto', clave_unica: `foto:${p.id}`,
          titulo: `Falta la foto de ${p.nombre}`,
          detalle: `Hay ${p.stock} en stock (${p.proveedor || 'sin proveedor'}). Con una foto ya se puede publicar en Tienda Nube.`,
          producto_id: p.id,
        }, claves)) { creados.foto++; lugar--; }
      }
    }

    await guardarConfig({ ultimo_control: ahoraAR().fecha, ultimo_control_at: new Date().toISOString(), ultimo_resultado: creados });
    return creados;
  }

  // Corre los controles una vez por día, después de las 20:30. Se llama cada 15 minutos y también
  // cuando alguien abre la pestaña (por si el servidor estuvo dormido a esa hora).
  let corriendo = false;
  async function controlSiCorresponde() {
    if (corriendo) return;
    corriendo = true;
    try {
      const cfg = await leerConfig();
      if (cfg.pausado) return;
      const hoy = ahoraAR();
      const yaCorrioHoy = cfg.ultimo_control === hoy.fecha;
      const ultimo = cfg.ultimo_control_at ? new Date(cfg.ultimo_control_at) : null;
      const haceMasDeUnDia = !ultimo || Date.now() - ultimo > 24 * 3600e3;
      if ((hoy.hora >= HORA_CONTROL && !yaCorrioHoy) || haceMasDeUnDia) {
        const r = await correrControles();
        console.log('[pendientes] control diario:', JSON.stringify(r));
      }
    } catch (e) {
      console.error('[pendientes] no se pudo correr el control:', e.message);
    } finally {
      corriendo = false;
    }
  }
  setInterval(controlSiCorresponde, 15 * 60e3).unref();

  // Suma la foto y el nombre del producto a cada pendiente, para la tarjeta
  async function conProducto(lista) {
    const ids = [...new Set(lista.map((p) => p.producto_id).filter(Boolean))];
    if (!ids.length) return lista;
    const prods = await sb('GET', 'proveedores', {
      select: 'id,nombre,imagenes,precio_venta,stock,tiendanube_product_id,discontinuado',
      filter: `id=in.(${ids.map((i) => `"${String(i).replace(/"/g, '')}"`).join(',')})`, limit: ids.length,
    }) || [];
    const porId = Object.fromEntries(prods.map((p) => [p.id, p]));
    return lista.map((p) => {
      const prod = porId[p.producto_id];
      return {
        ...p,
        producto: prod ? {
          nombre: prod.nombre, foto: primeraFoto(prod.imagenes), precio_venta: prod.precio_venta, stock: prod.stock,
          en_tienda_nube: !!prod.tiendanube_product_id, discontinuado: !!prod.discontinuado,
        } : null,
      };
    });
  }

  // ── "YA NO SE TRABAJA" ────────────────────────────────────────────────────
  // Publicaciones de Tienda Nube que se ocultarían: la vinculada al producto y, en una tarjeta de
  // vínculo, la publicación que se está comparando.
  async function publicacionesDe(p, prod) {
    const ids = new Set();
    if (prod.tiendanube_product_id) ids.add(Number(prod.tiendanube_product_id));
    if (p?.tipo === 'tiendanube_vinculo' && p.ref?.match_id) {
      const m = (await sb('GET', 'tiendanube_matches_pendientes', { select: 'tiendanube_product_id', filter: `id=eq.${encodeURIComponent(p.ref.match_id)}` }))?.[0];
      if (m?.tiendanube_product_id) ids.add(Number(m.tiendanube_product_id));
    }
    return [...ids].filter((x) => Number.isFinite(x) && x > 0);
  }

  // Marca el producto como discontinuado y, si se pidió, oculta sus publicaciones (published: false).
  // Devuelve lo necesario para deshacer: qué publicaciones ocultó este paso y cuáles ya estaban ocultas.
  async function discontinuarProducto(prod, tnIds, ocultarTn) {
    await sb('PATCH', `proveedores?id=eq.${encodeURIComponent(prod.id)}`, {
      body: { discontinuado: true, discontinuado_at: new Date().toISOString() }, prefer: 'return=minimal',
    });
    const antes = { discontinuado: false, ocultadas: [], ya_ocultas: [] };
    const errores = [];
    if (ocultarTn && tnIds.length) {
      if (!tn) errores.push('el servidor no tiene acceso a Tienda Nube');
      else {
        for (const id of tnIds) {
          try {
            const t = await tn('GET', `/products/${id}`);
            if (t && t.published === false) antes.ya_ocultas.push(id);
            else { await tn('PUT', `/products/${id}`, { published: false }); antes.ocultadas.push(id); }
          } catch (e) {
            if (/: 404 /.test(e.message)) continue; // la publicación ya no existe
            errores.push(e.message);
          }
        }
      }
    }
    return { antes, errores };
  }

  function respuestaDiscontinuar(antes, errores, ocultarTn, tnIds) {
    if (errores.length) return 'Ya no se trabaja. No se pudo ocultar en Tienda Nube';
    if (antes.ocultadas.length) return 'Ya no se trabaja. Se ocultó en Tienda Nube';
    if (antes.ya_ocultas.length) return 'Ya no se trabaja. En Tienda Nube ya estaba oculto';
    if (tnIds.length && !ocultarTn) return 'Ya no se trabaja. Sigue visible en Tienda Nube';
    return 'Ya no se trabaja';
  }

  // Cierra las otras tarjetas abiertas de un producto que ya no se trabaja
  async function cerrarTarjetasDelProducto(productoId, excepto, persona) {
    const abiertas = await sb('GET', 'pendientes', {
      select: 'id,tipo,ref', filter: `producto_id=eq.${encodeURIComponent(productoId)}&estado=in.(pendiente,pospuesto)`, limit: 50,
    }) || [];
    for (const a of abiertas) {
      if (excepto.includes(a.id)) continue;
      if (a.tipo === 'tiendanube_vinculo' && a.ref?.match_id) {
        await interno('POST', `/api/tiendanube/pendientes/${encodeURIComponent(a.ref.match_id)}/rechazar`).catch(() => {});
      }
      await actualizar(a.id, { estado: 'resuelto', respuesta: 'Ya no se trabaja este producto', resuelto_por: persona, resuelto_at: new Date().toISOString(), posponer_hasta: null });
    }
  }

  async function productoParaDiscontinuar(id) {
    return (await sb('GET', 'proveedores', { select: 'id,nombre,tiendanube_product_id,discontinuado', filter: `id=eq.${encodeURIComponent(id)}` }))?.[0] || null;
  }

  // ── RUTAS ────────────────────────────────────────────────────────────────

  // El código de la pestaña, para sumarla a la app con una sola línea (<script src=".../pendientes/tab.js">)
  app.get('/pendientes/tab.js', (_, res) => {
    res.type('application/javascript');
    res.set('Cache-Control', 'no-cache');
    // Junto con Pendientes va la pestaña Asistente, así la app la toma sin cambiar el index.html de Netlify
    const pestanas = ['pendientes-tab.js', 'asistente-tab.js']
      .filter((f) => fs.existsSync(path.join(__dirname, f)))
      .map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8'));
    res.send(pestanas.join('\n;\n'));
  });

  // Lista: abiertos (para responder) o historial (lo resuelto)
  app.get('/pendientes', requiereClave, async (req, res) => {
    try {
      controlSiCorresponde(); // no esperamos: si corresponde, los nuevos aparecen la próxima vez
      const cfg = await leerConfig();
      let lista;
      if (req.query.vista === 'historial') {
        lista = await sb('GET', 'pendientes', { filter: 'estado=in.(aplicado,resuelto,rechazado,error,deshecho)', order: 'resuelto_at.desc.nullslast', limit: 50 }) || [];
      } else {
        const ahora = new Date().toISOString();
        lista = await sb('GET', 'pendientes', {
          filter: `or=(estado.eq.pendiente,and(estado.eq.pospuesto,posponer_hasta.lte.${ahora}))`,
          order: 'created_at.asc', limit: 100,
        }) || [];
      }
      const pospuestos = await sb('GET', 'pendientes', { select: 'id', filter: `estado=eq.pospuesto&posponer_hasta=gt.${new Date().toISOString()}`, limit: 500 }) || [];
      ok(res, { pendientes: await conProducto(lista), pospuestos: pospuestos.length, pausado: !!cfg.pausado, ultimo_control_at: cfg.ultimo_control_at || null });
    } catch (e) { err(res, e.message); }
  });

  // El agente deja una propuesta (solo propone: no cambia nada hasta el "Sí")
  app.post('/pendientes', requiereClave, async (req, res) => {
    try {
      const cfg = await leerConfig();
      if (cfg.pausado) return err(res, 'El agente está en pausa desde la pestaña Pendientes', 423);
      const { tipo, titulo, detalle, producto_id, imagen_url, clave_unica } = req.body || {};
      if (!TIPOS_DEL_AGENTE.includes(tipo)) return err(res, `tipo tiene que ser uno de: ${TIPOS_DEL_AGENTE.join(', ')}`, 400);
      if (!titulo || typeof titulo !== 'string') return err(res, 'Falta el título', 400);
      const nuevo = {
        tipo, titulo: titulo.slice(0, 200), detalle: detalle ? String(detalle).slice(0, 2000) : null,
        origen: 'agente', clave_unica: clave_unica ? String(clave_unica).slice(0, 200) : null,
        imagen_url: imagen_url && /^https:\/\//.test(imagen_url) ? imagen_url : null,
      };
      if (tipo === 'cambio_producto') {
        if (!producto_id) return err(res, 'Un cambio de producto necesita producto_id', 400);
        const prod = (await sb('GET', 'proveedores', { filter: `id=eq.${encodeURIComponent(producto_id)}`, select: 'id' }))?.[0];
        if (!prod) return err(res, 'No existe ese producto', 404);
        const v = validarCampos(req.body.cambio?.campos);
        if (v.error) return err(res, v.error, 400);
        nuevo.producto_id = prod.id;
        nuevo.cambio = { campos: v.campos };
      } else if (tipo === 'discontinuar') {
        if (!producto_id) return err(res, 'Para proponer que un producto ya no se trabaja hace falta producto_id', 400);
        const prod = await productoParaDiscontinuar(producto_id);
        if (!prod) return err(res, 'No existe ese producto', 404);
        if (prod.discontinuado) return err(res, 'Ese producto ya está marcado como que no se trabaja', 409);
        nuevo.producto_id = prod.id;
      } else if (producto_id) {
        nuevo.producto_id = String(producto_id);
      }
      const creado = await crear(nuevo);
      ok(res, { creado });
    } catch (e) { err(res, e.message); }
  });

  // "Sí"
  app.post('/pendientes/:id/si', requiereClave, async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      const cierre = { resuelto_por: persona, resuelto_at: new Date().toISOString(), posponer_hasta: null };

      if (p.tipo === 'cambio_producto') {
        const v = validarCampos(p.cambio?.campos);
        if (v.error) { await actualizar(p.id, { ...cierre, estado: 'error', error: v.error }); return err(res, v.error, 400); }
        const prod = (await sb('GET', 'proveedores', { filter: `id=eq.${encodeURIComponent(p.producto_id)}`, select: Object.keys(v.campos).join(',') }))?.[0];
        if (!prod) { await actualizar(p.id, { ...cierre, estado: 'error', error: 'El producto ya no existe' }); return err(res, 'El producto ya no existe', 404); }
        try {
          await interno('PATCH', `/proveedores/${encodeURIComponent(p.producto_id)}`, { body: v.campos });
        } catch (e) {
          await actualizar(p.id, { ...cierre, estado: 'error', error: e.message });
          return err(res, `No se pudo aplicar: ${e.message}`);
        }
        await actualizar(p.id, { ...cierre, estado: 'aplicado', valor_actual: prod });
        return ok(res, { estado: 'aplicado' });
      }

      if (p.tipo === 'tiendanube_vinculo') {
        await interno('POST', `/api/tiendanube/pendientes/${encodeURIComponent(p.ref?.match_id)}/confirmar`);
        await actualizar(p.id, { ...cierre, estado: 'aplicado', respuesta: 'Sí, es el mismo' });
        return ok(res, { estado: 'aplicado' });
      }

      if (p.tipo === 'discontinuar') {
        // Propuesta del asistente: con el Sí se marca el producto y, si queda tildado, se oculta en Tienda Nube
        const prod = await productoParaDiscontinuar(p.producto_id);
        if (!prod) { await actualizar(p.id, { ...cierre, estado: 'error', error: 'El producto ya no existe' }); return err(res, 'El producto ya no existe', 404); }
        if (prod.discontinuado) { await actualizar(p.id, { ...cierre, estado: 'resuelto', respuesta: 'Ya estaba marcado como que no se trabaja' }); return ok(res, { estado: 'resuelto' }); }
        const ocultarTn = req.body?.ocultar_tn !== false;
        const tnIds = await publicacionesDe(p, prod);
        const { antes, errores } = await discontinuarProducto(prod, tnIds, ocultarTn);
        await actualizar(p.id, {
          ...cierre, estado: 'aplicado', valor_actual: antes,
          respuesta: respuestaDiscontinuar(antes, errores, ocultarTn, tnIds), error: errores.length ? errores.join(' · ').slice(0, 500) : null,
        });
        await cerrarTarjetasDelProducto(prod.id, [p.id], persona);
        return ok(res, { estado: 'aplicado', ocultadas: antes.ocultadas.length, error_tn: errores.length ? 'No se pudo ocultar en Tienda Nube' : null });
      }

      if (p.tipo === 'foto') return err(res, 'Para este pendiente hay que subir la foto', 400);

      const respuesta = p.tipo === 'venta_doble' ? 'Sí, está repetida' : 'Sí';
      await actualizar(p.id, { ...cierre, estado: 'resuelto', respuesta });
      ok(res, { estado: 'resuelto' });
    } catch (e) { err(res, e.message); }
  });

  // "No"
  app.post('/pendientes/:id/no', requiereClave, async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      if (p.tipo === 'tiendanube_vinculo' && p.ref?.match_id) {
        await interno('POST', `/api/tiendanube/pendientes/${encodeURIComponent(p.ref.match_id)}/rechazar`);
      }
      const propia = RESPUESTAS_NO[p.tipo]?.[req.body?.motivo];
      const respuesta = propia || (p.tipo === 'venta_doble' ? 'No, son dos ventas distintas' : p.tipo === 'tiendanube_vinculo' ? 'Es otro producto' : 'No');
      await actualizar(p.id, { estado: 'rechazado', respuesta, resuelto_por: persona, resuelto_at: new Date().toISOString(), posponer_hasta: null });
      ok(res, { estado: 'rechazado' });
    } catch (e) { err(res, e.message); }
  });

  // "Después": vuelve mañana a las 9
  app.post('/pendientes/:id/despues', requiereClave, async (req, res) => {
    try {
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      const hasta = mananaALas9();
      await actualizar(p.id, { estado: 'pospuesto', posponer_hasta: hasta });
      ok(res, { estado: 'pospuesto', posponer_hasta: hasta });
    } catch (e) { err(res, e.message); }
  });

  // Respuesta escrita (preguntas, costos fijos)
  app.post('/pendientes/:id/responder', requiereClave, async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const texto = String(req.body?.texto || '').trim().slice(0, 2000);
      if (!texto) return err(res, 'Falta la respuesta', 400);
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      await actualizar(p.id, { estado: 'resuelto', respuesta: texto, resuelto_por: persona, resuelto_at: new Date().toISOString(), posponer_hasta: null });
      ok(res, { estado: 'resuelto' });
    } catch (e) { err(res, e.message); }
  });

  // "Ya no se trabaja", desde cualquier tarjeta de un producto. Se confirma en la misma tarjeta (ese es
  // el Sí); con ocultar_tn se oculta también su publicación en Tienda Nube. Queda en el Historial como
  // una fila "Ya no se trabaja" que se puede deshacer.
  app.post('/pendientes/:id/discontinuar', requiereClave, async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      if (!TIPOS_CON_DISCONTINUAR.includes(p.tipo) || !p.producto_id) return err(res, 'Esta tarjeta no es de un producto', 400);
      const prod = await productoParaDiscontinuar(p.producto_id);
      if (!prod) return err(res, 'El producto ya no existe', 404);
      const ahora = new Date().toISOString();
      if (prod.discontinuado) {
        await actualizar(p.id, { estado: 'resuelto', respuesta: 'Ya no se trabaja este producto', resuelto_por: persona, resuelto_at: ahora, posponer_hasta: null });
        return ok(res, { estado: 'resuelto' });
      }
      const ocultarTn = req.body?.ocultar_tn === true;
      const tnIds = await publicacionesDe(p, prod);
      const { antes, errores } = await discontinuarProducto(prod, tnIds, ocultarTn);
      if (p.tipo === 'tiendanube_vinculo' && p.ref?.match_id) {
        // El vínculo queda descartado para que no vuelva a preguntarse
        await interno('POST', `/api/tiendanube/pendientes/${encodeURIComponent(p.ref.match_id)}/rechazar`).catch((e) => errores.push(e.message));
      }
      const respuesta = respuestaDiscontinuar(antes, errores, ocultarTn, tnIds);
      await actualizar(p.id, { estado: 'resuelto', respuesta, resuelto_por: persona, resuelto_at: ahora, posponer_hasta: null });
      await sb('POST', 'pendientes', {
        body: {
          tipo: 'discontinuar', origen: 'persona', titulo: `Ya no se trabaja: ${String(prod.nombre || '').slice(0, 150)}`,
          detalle: `Respondido en la tarjeta "${String(p.titulo || '').slice(0, 150)}".`,
          producto_id: prod.id, estado: 'aplicado', valor_actual: antes, respuesta,
          error: errores.length ? errores.join(' · ').slice(0, 500) : null,
          ref: { desde_pendiente: p.id }, resuelto_por: persona, resuelto_at: ahora,
        },
        prefer: 'return=minimal',
      });
      await cerrarTarjetasDelProducto(prod.id, [p.id], persona);
      ok(res, { estado: 'resuelto', ocultadas: antes.ocultadas.length, error_tn: errores.length ? 'No se pudo ocultar en Tienda Nube' : null });
    } catch (e) { err(res, e.message); }
  });

  // "Otra cosa": texto libre. Lo lee el asistente (chat.js, app.locals.leerOtraCosa): lo anota y, si
  // implica un cambio, deja una tarjeta nueva para confirmar. Si el asistente no puede leerlo ahora,
  // el texto queda anotado en la tarjeta y la tarjeta sigue abierta.
  app.post('/pendientes/:id/otra', requiereClave, async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const texto = String(req.body?.texto || '').trim().slice(0, 1000);
      if (!texto) return err(res, 'Escribí qué pasa antes de enviar', 400);
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      const ahora = new Date().toISOString();
      let lectura = null;
      let problema = null;
      if (typeof app.locals.leerOtraCosa === 'function') {
        try {
          const [conProd] = await conProducto([p]);
          lectura = await app.locals.leerOtraCosa({ pendiente: conProd, texto, persona });
        } catch (e) {
          problema = e.message;
          console.error(`[pendientes] no se pudo leer "Otra cosa" de ${p.id}: ${e.message}`);
        }
      } else problema = 'el asistente no está disponible';

      const nota = { persona, texto, at: ahora, ...(lectura?.nota ? { nota: lectura.nota } : {}) };
      const ref = { ...(p.ref || {}), notas: [...((p.ref && p.ref.notas) || []), nota].slice(-10) };
      if (!lectura || lectura.dejar_abierta) {
        await actualizar(p.id, { ref });
        return ok(res, {
          estado: p.estado, tarjetas_nuevas: lectura?.tarjetas_nuevas || 0,
          mensaje: lectura ? (lectura.nota || 'Lo anoté. La tarjeta sigue para responder.') : 'Lo anoté en la tarjeta. Ahora no pude leerlo con el asistente, así que la tarjeta sigue para responder.',
          problema,
        });
      }
      const respuesta = `Otra cosa: "${texto}"${lectura.nota ? ` · ${lectura.nota}` : ''}`.slice(0, 2000);
      await actualizar(p.id, { estado: 'resuelto', respuesta, ref, resuelto_por: persona, resuelto_at: ahora, posponer_hasta: null });
      ok(res, {
        estado: 'resuelto', tarjetas_nuevas: lectura.tarjetas_nuevas || 0,
        mensaje: lectura.tarjetas_nuevas ? 'Listo. Te dejé una tarjeta nueva para confirmar el cambio.' : (lectura.nota || 'Listo, quedó anotado en el Historial.'),
      });
    } catch (e) { err(res, e.message); }
  });

  // Subir la foto que pide un pendiente de tipo "foto"
  app.post('/pendientes/:id/foto', requiereClave, subida.array('fotos', 5), async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (p.tipo !== 'foto' || !p.producto_id) return err(res, 'Este pendiente no pide una foto', 400);
      if (!['pendiente', 'pospuesto'].includes(p.estado)) return err(res, 'Este pendiente ya se resolvió', 409);
      if (!req.files?.length) return err(res, 'No llegó ninguna foto', 400);
      const form = new FormData();
      for (const f of req.files) form.append('fotos', new Blob([f.buffer], { type: f.mimetype || 'image/jpeg' }), f.originalname || 'foto.jpg');
      const r = await interno('POST', `/proveedores/${encodeURIComponent(p.producto_id)}/foto`, { form });
      await actualizar(p.id, { estado: 'aplicado', respuesta: `Foto subida (${req.files.length})`, resuelto_por: persona, resuelto_at: new Date().toISOString(), posponer_hasta: null });
      ok(res, { estado: 'aplicado', imagenes: r.imagenes });
    } catch (e) { err(res, e.message); }
  });

  // Deshacer un cambio de producto ya aplicado (vuelve a los valores de antes)
  app.post('/pendientes/:id/deshacer', requiereClave, async (req, res) => {
    try {
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      const p = await buscar(req.params.id);
      if (!p) return err(res, 'No encontré ese pendiente', 404);
      if (p.tipo === 'carga_lista' && app.locals.deshacerCargaLista) {
        // Una lista entera subida desde el Asistente: se deshace con la lógica de listas.js
        const r = await app.locals.deshacerCargaLista(p.id, persona);
        if (r.error) return err(res, r.error, r.status);
        return ok(res, { estado: 'deshecho', respuesta: r.respuesta });
      }
      if (p.tipo === 'discontinuar') {
        // Vuelve a trabajarse: se desmarca y se vuelven a mostrar solo las publicaciones que ocultó este paso
        if (p.estado !== 'aplicado') return err(res, 'Esto ya se deshizo o no se llegó a aplicar', 400);
        await sb('PATCH', `proveedores?id=eq.${encodeURIComponent(p.producto_id)}`, { body: { discontinuado: false, discontinuado_at: null }, prefer: 'return=minimal' });
        const errores = [];
        for (const id of (p.valor_actual?.ocultadas || [])) {
          try { if (tn) await tn('PUT', `/products/${id}`, { published: true }); }
          catch (e) { if (!/: 404 /.test(e.message)) errores.push(e.message); }
        }
        const respuesta = `Deshecho por ${persona || 'alguien'}: se vuelve a trabajar${(p.valor_actual?.ocultadas || []).length ? (errores.length ? '. No se pudo volver a mostrar en Tienda Nube' : ' y se volvió a mostrar en Tienda Nube') : ''}`;
        await actualizar(p.id, { estado: 'deshecho', respuesta, error: errores.length ? errores.join(' · ').slice(0, 500) : p.error || null });
        return ok(res, { estado: 'deshecho', error_tn: errores.length ? 'No se pudo volver a mostrar en Tienda Nube' : null });
      }
      if (p.tipo !== 'cambio_producto' || p.estado !== 'aplicado' || !p.valor_actual) return err(res, 'Solo se pueden deshacer cambios de producto ya aplicados', 400);
      const previo = {};
      for (const campo of Object.keys(p.cambio?.campos || {})) {
        if (CAMPOS_PERMITIDOS[campo] && campo in p.valor_actual) previo[campo] = p.valor_actual[campo];
      }
      if (!Object.keys(previo).length) return err(res, 'No tengo los valores de antes para volver atrás', 400);
      await interno('PATCH', `/proveedores/${encodeURIComponent(p.producto_id)}`, { body: previo });
      await actualizar(p.id, { estado: 'deshecho', respuesta: `Deshecho por ${persona || 'alguien'}` });
      ok(res, { estado: 'deshecho' });
    } catch (e) { err(res, e.message); }
  });

  // Pausar o reanudar al agente (y los controles diarios)
  app.post('/pendientes/pausa', requiereClave, async (req, res) => {
    try {
      const pausado = !!req.body?.pausado;
      const persona = String(req.body?.persona || '').slice(0, 60) || null;
      await guardarConfig({ pausado, pausa_por: persona, pausa_at: new Date().toISOString() });
      ok(res, { pausado });
    } catch (e) { err(res, e.message); }
  });

  // Correr los controles ahora (para probar)
  app.post('/pendientes/controles/correr', requiereClave, async (_, res) => {
    try {
      const cfg = await leerConfig();
      if (cfg.pausado) return err(res, 'El agente está en pausa', 423);
      ok(res, { creados: await correrControles() });
    } catch (e) { err(res, e.message); }
  });
};

module.exports.validarCampos = validarCampos;
module.exports.TIPOS = TIPOS;
