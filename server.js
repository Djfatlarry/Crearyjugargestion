const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const XLSX = require('xlsx');
const registrarReconciliacionTiendanube = require('./tiendanube-reconciliacion');
const registrarAuthTiendanube = require('./auth-tiendanube');
const registrarInstagramAgente = require('./instagram-agente');
const registrarPedidosTiendanube = require('./tiendanube-pedidos');
const registrarEstudio = require('./estudio');
const registrarPendientes = require('./pendientes');
const registrarListas = require('./listas');
const registrarChat = require('./chat');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } }); // 40MB, algunas listas traen imágenes incrustadas

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

// ─── CLAVE EN TODAS LAS RUTAS ─────────────────────────────────────────────────
// Todas las rutas piden la clave de admin (header x-admin-key, la misma IG_ADMIN_KEY
// que ya usan Instagram, el Estudio y Pendientes). Quedan abiertas solo estas:
const RUTAS_ABIERTAS = [
  ['GET', '/health'],                    // chequeo de "Online" de la app y de Render
  ['GET', '/pendientes/tab.js'],         // código de la pestaña, no trae datos
  ['POST', '/webhooks/tiendanube'],      // avisos de Tienda Nube: se verifican con su firma (HMAC)
  ['GET', '/auth/tiendanube/install'],   // autorización de Tienda Nube: la abre el navegador
  ['GET', '/auth/tiendanube/callback'],
];
function rutaAbierta(req) {
  if (req.method === 'OPTIONS') return true; // pedido previo del navegador (CORS), sin datos
  const metodo = req.method === 'HEAD' ? 'GET' : req.method;
  return RUTAS_ABIERTAS.some(([m, p]) => m === metodo && req.path === p);
}
function claveValida(enviada) {
  const clave = process.env.IG_ADMIN_KEY;
  if (!clave) return null;
  const a = Buffer.from(String(enviada || ''));
  const b = Buffer.from(clave);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Período de prueba: con MODO_CLAVE = 'registrar' el servidor NO rechaza nada; solo anota en el
// registro de Render cada pedido que llega sin clave (de qué página viene, qué ruta y con qué
// navegador), una vez por hora por combinación. Así se ve si alguna otra página usa el servidor.
// Cuando el registro quede limpio, se cambia a 'exigir' y ahí sí rechaza los pedidos sin clave.
const MODO_CLAVE = 'exigir';
const yaAnotados = new Map();
function anotarSinClave(req, motivo) {
  const origen = req.get('origin') || req.get('referer') || 'sin origen';
  const clave = `${motivo}|${origen}|${req.method}|${req.path}`;
  const ahora = Date.now();
  if (ahora - (yaAnotados.get(clave) || 0) < 3600e3) return;
  yaAnotados.set(clave, ahora);
  if (yaAnotados.size > 2000) yaAnotados.clear();
  console.log(`[clave] pedido ${motivo}: ${req.method} ${req.path} desde ${origen} (${String(req.get('user-agent') || '').slice(0, 120)})`);
}
app.use((req, res, next) => {
  if (rutaAbierta(req)) return next();
  const valida = claveValida(req.get('x-admin-key'));
  if (valida === true) return next();
  const motivo = req.get('x-admin-key') ? 'con clave incorrecta' : 'sin clave';
  if (MODO_CLAVE !== 'exigir') { anotarSinClave(req, motivo); return next(); }
  if (valida === null) return res.status(503).json({ ok: false, error: 'Falta configurar IG_ADMIN_KEY en el servidor' });
  return res.status(401).json({ ok: false, error: 'Falta la clave de la app o no es correcta' });
});

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

async function sb(method, table, opts = {}) {
  let url = `${SUPABASE_URL}/rest/v1/${table}`;
  const headers = {
    'apikey': SUPABASE_KEY,
    'Authorization': `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    'Prefer': opts.prefer || '',
    'Range-Unit': 'items',
    'Range': `0-${opts.limit || 9999}`,
  };
  if (opts.select) url += `?select=${opts.select}`;
  if (opts.filter) url += (url.includes('?') ? '&' : '?') + opts.filter;
  if (opts.order) url += (url.includes('?') ? '&' : '?') + `order=${opts.order}`;
  const res = await fetch(url, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (!res.ok && res.status !== 206) { const t = await res.text(); throw new Error(`Supabase ${method} ${table}: ${res.status} ${t}`); }
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function ok(res, data) { res.json({ ok: true, ...data }); }
function err(res, msg, status = 500) { res.status(status).json({ ok: false, error: msg }); }

app.get('/health', (_, res) => res.json({ ok: true, version: '3.0.0', storage: 'supabase' }));

// VENTAS
app.get('/ventas', async (_, res) => {
  try { const d = await sb('GET', 'ventas', { order: 'fecha.asc' }); ok(res, { ventas: d || [] }); }
  catch (e) { err(res, e.message); }
});
app.post('/ventas', async (req, res) => {
  const v = req.body;
  if (!v?.id || !v?.fecha) return err(res, 'Datos inválidos', 400);
  try { await sb('POST', 'ventas', { body: v, prefer: 'resolution=ignore-duplicates,return=minimal' }); ok(res, { id: v.id }); }
  catch (e) { err(res, e.message); }
});
app.post('/ventas/bulk', async (req, res) => {
  const { ventas } = req.body;
  if (!Array.isArray(ventas)) return err(res, 'array esperado', 400);
  try {
    const normalized = ventas.map(v => ({
      ...v,
      items: typeof v.items === 'string' ? v.items : JSON.stringify(v.items)
    }));
    let imported = 0;
    for (let i = 0; i < normalized.length; i += 100) {
      await sb('POST', 'ventas', { body: normalized.slice(i, i+100), prefer: 'resolution=ignore-duplicates,return=minimal' });
      imported += Math.min(100, normalized.length - i);
    }
    ok(res, { imported });
  } catch (e) { err(res, e.message); }
});
app.delete('/ventas/:id', async (req, res) => {
  try { await sb('DELETE', `ventas?id=eq.${req.params.id}`); ok(res, {}); }
  catch (e) { err(res, e.message); }
});

// GASTOS
app.get('/gastos', async (req, res) => {
  try {
    let filter = req.query.mes ? `mes=eq.${req.query.mes}` : '';
    const d = await sb('GET', 'gastos', { order: 'fecha.asc', filter });
    ok(res, { gastos: d || [] });
  } catch (e) { err(res, e.message); }
});
app.post('/gastos', async (req, res) => {
  const g = req.body;
  if (!g?.id || !g?.fecha) return err(res, 'Datos inválidos', 400);
  try { await sb('POST', 'gastos', { body: g, prefer: 'resolution=ignore-duplicates,return=minimal' }); ok(res, { id: g.id }); }
  catch (e) { err(res, e.message); }
});
app.post('/gastos/bulk', async (req, res) => {
  const { gastos } = req.body;
  if (!Array.isArray(gastos)) return err(res, 'array esperado', 400);
  try {
    let imported = 0;
    for (let i = 0; i < gastos.length; i += 100) {
      await sb('POST', 'gastos', { body: gastos.slice(i, i+100), prefer: 'resolution=ignore-duplicates,return=minimal' });
      imported += Math.min(100, gastos.length - i);
    }
    ok(res, { imported });
  } catch (e) { err(res, e.message); }
});
app.patch('/gastos/:id', async (req, res) => {
  try { await sb('PATCH', `gastos?id=eq.${req.params.id}`, { body: req.body, prefer: 'return=minimal' }); ok(res, {}); }
  catch (e) { err(res, e.message); }
});
app.delete('/gastos/:id', async (req, res) => {
  try { await sb('DELETE', `gastos?id=eq.${req.params.id}`); ok(res, {}); }
  catch (e) { err(res, e.message); }
});

// CONFIG
app.get('/config', async (_, res) => {
  try {
    const d = await sb('GET', 'config');
    const config = {};
    (d || []).forEach(r => { config[r.key] = r.value; });
    ok(res, { config });
  } catch (e) { err(res, e.message); }
});
app.post('/config', async (req, res) => {
  const { key, value } = req.body;
  if (!key) return err(res, 'key requerido', 400);
  try { await sb('POST', 'config', { body: { key, value, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' }); ok(res, { key }); }
  catch (e) { err(res, e.message); }
});
app.post('/config/bulk', async (req, res) => {
  const { config: inc } = req.body;
  if (!inc) return err(res, 'config requerido', 400);
  try {
    const now = new Date().toISOString();
    const rows = Object.entries(inc).map(([key, value]) => ({ key, value, updated_at: now }));
    await sb('POST', 'config', { body: rows, prefer: 'resolution=merge-duplicates,return=minimal' });
    ok(res, { saved: rows.length });
  } catch (e) { err(res, e.message); }
});

// PROVEEDORES
app.get('/proveedores', async (req, res) => {
  try {
    let filter = '';
    if (req.query.proveedor) filter += `proveedor=eq.${req.query.proveedor}&`;
    if (req.query.validado !== undefined) filter += `validado=eq.${req.query.validado}&`;
    if (req.query.q) filter += `nombre=ilike.*${encodeURIComponent(req.query.q)}*&`;
    if (filter.endsWith('&')) filter = filter.slice(0,-1);
    const d = await sb('GET', 'proveedores', { order: 'proveedor.asc,nombre.asc', filter, limit: req.query.limit || 200 });
    const all = await sb('GET', 'proveedores', { select: 'id' });
    ok(res, { productos: d || [], total: (all || []).length });
  } catch (e) { err(res, e.message); }
});
app.get('/proveedores/list', async (_, res) => {
  try {
    const d = await sb('GET', 'proveedores', { select: 'proveedor', limit: 5000 });
    const provs = [...new Set((d || []).map(p => p.proveedor))].filter(Boolean).sort();
    ok(res, { proveedores: provs });
  } catch (e) { err(res, e.message); }
});

// Elimina TODOS los productos de un proveedor (una lista completa)
app.delete('/proveedores/lista/:proveedor', async (req, res) => {
  try {
    const proveedorNombre = decodeURIComponent(req.params.proveedor);
    if (!proveedorNombre) return err(res, 'Falta el nombre del proveedor', 400);
    const existentes = await sb('GET', 'proveedores', { filter: `proveedor=eq.${encodeURIComponent(proveedorNombre)}`, select: 'id' });
    const cantidad = (existentes || []).length;
    if (!cantidad) return ok(res, { eliminados: 0, mensaje: 'No se encontraron productos de ese proveedor' });
    await sb('DELETE', `proveedores?proveedor=eq.${encodeURIComponent(proveedorNombre)}`);
    ok(res, { eliminados: cantidad, proveedor: proveedorNombre });
  } catch (e) { err(res, e.message); }
});
app.patch('/proveedores/:id', async (req, res) => {
  const { id } = req.params;
  try {
    // Para el envío automático de stock a Tiendanube: ver cómo estaba el producto antes de este cambio
    let previo = null;
    if (req.body.stock !== undefined || req.body.tiendanube_product_id !== undefined) {
      const ex0 = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'stock,tiendanube_product_id' });
      previo = ex0?.[0] || null;
    }
    if (req.body.precio_venta !== undefined) {
      const ex = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'nombre,precio_venta' });
      const prev = ex?.[0];
      if (prev && req.body.precio_venta !== prev.precio_venta) {
        await sb('POST', 'precio_log', { body: { producto_id: id, nombre: prev.nombre, precio_anterior: prev.precio_venta, precio_nuevo: req.body.precio_venta } });
      }
    }
    await sb('PATCH', `proveedores?id=eq.${id}`, { body: { ...req.body, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
    ok(res, {});
    // Después de responder (la app no espera a Tiendanube): si el producto está vinculado y cambió su stock, o se acaba de vincular, se envía el stock a la tienda
    const stockNuevo = req.body.stock;
    const cambioStock = stockNuevo !== undefined && stockNuevo !== null && stockNuevo !== '' &&
      (previo?.stock === null || previo?.stock === undefined || Number(stockNuevo) !== Number(previo.stock));
    const seVinculo = !!req.body.tiendanube_product_id && Number(req.body.tiendanube_product_id) !== Number(previo?.tiendanube_product_id);
    const estaVinculado = !!(req.body.tiendanube_product_id || previo?.tiendanube_product_id);
    if (estaVinculado && (cambioStock || seVinculo)) {
      empujarStockTn(id).catch(e => console.error(`[stock-tn] ${id}: no se pudo enviar el stock: ${e.message}`));
    }
  } catch (e) { err(res, e.message); }
});
app.post('/proveedores/bulk', async (req, res) => {
  const { productos } = req.body;
  if (!Array.isArray(productos)) return err(res, 'array esperado', 400);
  try {
    let imported = 0;
    for (let i = 0; i < productos.length; i += 100) {
      await sb('POST', 'proveedores', { body: productos.slice(i, i+100), prefer: 'resolution=ignore-duplicates,return=minimal' });
      imported += Math.min(100, productos.length - i);
    }
    ok(res, { imported });
  } catch (e) { err(res, e.message); }
});
app.post('/proveedores/upsert', async (req, res) => {
  const { productos } = req.body;
  if (!Array.isArray(productos)) return err(res, 'array esperado', 400);
  try {
    let upserted = 0;
    for (let i = 0; i < productos.length; i += 100) {
      const batch = productos.slice(i, i+100).map(p => ({ ...p, updated_at: new Date().toISOString() }));
      await sb('POST', 'proveedores', { body: batch, prefer: 'resolution=merge-duplicates,return=minimal' });
      upserted += batch.length;
    }
    ok(res, { upserted });
  } catch (e) { err(res, e.message); }
});
app.get('/proveedores/precio-log', async (_, res) => {
  try { const d = await sb('GET', 'precio_log', { order: 'fecha.desc', limit: 200 }); ok(res, { log: d || [] }); }
  catch (e) { err(res, e.message); }
});

// ─── PUBLICAR PRODUCTOS EN TIENDANUBE DESDE LA APP ───────────────────────────
const TIENDANUBE_ACCESS_TOKEN = process.env.TIENDANUBE_ACCESS_TOKEN;
const TIENDANUBE_STORE_ID = process.env.TIENDANUBE_STORE_ID;

async function tn(method, path, body) {
  const res = await fetch(`https://api.tiendanube.com/v1/${TIENDANUBE_STORE_ID}${path}`, {
    method,
    headers: {
      'Authentication': `bearer ${TIENDANUBE_ACCESS_TOKEN}`,
      'User-Agent': 'CrearYJugarGestion (contacto@crearyjugar.com.ar)',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`Tiendanube ${method} ${path}: ${res.status} ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  return data;
}

// Envía a Tiendanube el stock actual de un producto vinculado (el de la app manda).
// - Stock vacío ("sin cargar"): no se toca nada en la tienda.
// - Stock 0: la tienda queda con stock 0 y la publicación INACTIVA (oculta). No se borra ni se pierde el vínculo.
// - Si vuelve a haber stock: se reactiva, solo si fue este sistema el que la desactivó.
async function empujarStockTn(id) {
  if (!TIENDANUBE_ACCESS_TOKEN || !TIENDANUBE_STORE_ID) return;
  // Se lee el stock vigente en la base (no el del pedido), así si hubo varios cambios seguidos queda el último
  const filas = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'nombre,stock,tiendanube_product_id,tiendanube_variant_id,tn_inactivo_por_stock,discontinuado' });
  const p = filas?.[0];
  if (!p || !p.tiendanube_product_id) return;
  if (p.stock === null || p.stock === undefined) return;
  const stock = Math.max(0, Math.floor(Number(p.stock)));
  if (!Number.isFinite(stock)) return;

  const intentar = async () => {
    let variantId = p.tiendanube_variant_id;
    if (!variantId) {
      const prod = await tn('GET', `/products/${p.tiendanube_product_id}`);
      variantId = prod?.variants?.[0]?.id;
      if (!variantId) throw new Error('el producto no tiene variante en Tiendanube');
      await sb('PATCH', `proveedores?id=eq.${id}`, { body: { tiendanube_variant_id: variantId }, prefer: 'return=minimal' });
    }
    await tn('PUT', `/products/${p.tiendanube_product_id}/variants/${variantId}`, { stock });
    if (stock === 0) {
      const prodTn = await tn('GET', `/products/${p.tiendanube_product_id}`);
      if (prodTn && prodTn.published !== false) {
        await tn('PUT', `/products/${p.tiendanube_product_id}`, { published: false });
        await sb('PATCH', `proveedores?id=eq.${id}`, { body: { tn_inactivo_por_stock: true }, prefer: 'return=minimal' });
      }
    } else if (p.tn_inactivo_por_stock && !p.discontinuado) {
      // Un producto que ya no se trabaja (Pendientes) no se vuelve a mostrar solo aunque haya stock
      await tn('PUT', `/products/${p.tiendanube_product_id}`, { published: true });
      await sb('PATCH', `proveedores?id=eq.${id}`, { body: { tn_inactivo_por_stock: false }, prefer: 'return=minimal' });
    }
  };
  try { await intentar(); }
  catch (e) {
    if (/: 429 /.test(e.message)) { await new Promise(r => setTimeout(r, 1500)); await intentar(); }
    else if (/: 404 /.test(e.message)) {
      // La publicación ya no existe en la tienda: se limpia el vínculo
      await sb('PATCH', `proveedores?id=eq.${id}`, { body: { tiendanube_product_id: null, tiendanube_variant_id: null }, prefer: 'return=minimal' });
      console.log(`[stock-tn] ${p.nombre}: ya no existe en Tiendanube, se limpió el vínculo`);
      return;
    } else throw e;
  }
  console.log(`[stock-tn] ${p.nombre}: stock ${stock} enviado a Tiendanube`);
}

// Trae las categorías reales de la tienda, para el desplegable
app.get('/tiendanube/categorias', async (_, res) => {
  try {
    if (!TIENDANUBE_ACCESS_TOKEN || !TIENDANUBE_STORE_ID) return err(res, 'Falta configurar TIENDANUBE_ACCESS_TOKEN o TIENDANUBE_STORE_ID en el servidor', 500);
    const cats = await tn('GET', '/categories?per_page=200');
    const simplificadas = (cats || []).map(c => ({
      id: c.id,
      nombre: c.name?.es || c.name || `Categoría ${c.id}`,
      padre: c.parent || null,
    }));
    ok(res, { categorias: simplificadas });
  } catch (e) { err(res, e.message); }
});

// ─── HELPERS: CATEGORÍAS Y DESCRIPCIONES ─────────────────────────────────────
const CATEGORIA_PADRE_EDAD = 'Por edad';
const GRUPOS_EDAD = { '0-2': '0 a 2 años', '3-5': '3 a 5 años', '6-8': '6 a 8 años', '9-12': '9 a 12 años', 'adolescentes': 'Adolescentes' };
const nombreCategoriaTn = (c) => (c && c.name && (c.name.es || Object.values(c.name)[0])) || (typeof c?.name === 'string' ? c.name : '') || '';
const normTxt = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const NOMBRES_EDAD_NORM = [CATEGORIA_PADRE_EDAD, ...Object.values(GRUPOS_EDAD)].map(normTxt);

// Ids de las categorías de edad que existen en Tiendanube para los grupos pedidos
function idsCategoriasEdad(cats, grupos) {
  const ids = [], faltantes = [];
  for (const g of (grupos || [])) {
    const nombre = GRUPOS_EDAD[g];
    if (!nombre) continue;
    const cat = cats.find(x => normTxt(nombreCategoriaTn(x)) === normTxt(nombre));
    if (cat) ids.push(cat.id); else faltantes.push(nombre);
  }
  return { ids, faltantes };
}
// Id de una categoría "principal" a partir de su nombre (Educativos, Construcción, etc.)
function idCategoriaPorNombre(cats, nombre) {
  if (!nombre) return null;
  const cat = cats.find(x => normTxt(nombreCategoriaTn(x)) === normTxt(nombre) && !NOMBRES_EDAD_NORM.includes(normTxt(nombreCategoriaTn(x))));
  return cat ? cat.id : null;
}
// La descripción se guarda como texto con líneas "- " (o como HTML si se editó con formato). Tiendanube quiere HTML.
function descripcionAHtml(texto) {
  const t = String(texto || '').trim();
  if (!t) return '';
  if (/<\/?(p|ul|ol|li|b|strong|i|em|br|div|span)\b/i.test(t)) return t; // ya es HTML
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return t.split(/\n\s*\n/).map(bloque => {
    const lineas = bloque.split('\n').map(l => l.trim()).filter(Boolean);
    const items = lineas.filter(l => l.startsWith('- '));
    if (items.length && items.length === lineas.length) return '<ul>' + items.map(l => '<li>' + esc(l.slice(2)) + '</li>').join('') + '</ul>';
    return '<p>' + lineas.map(esc).join('<br>') + '</p>';
  }).join('');
}

// Publica un producto del catálogo como producto nuevo en Tiendanube
app.post('/proveedores/:id/publicar-tiendanube', async (req, res) => {
  try {
    if (!TIENDANUBE_ACCESS_TOKEN || !TIENDANUBE_STORE_ID) return err(res, 'Falta configurar TIENDANUBE_ACCESS_TOKEN o TIENDANUBE_STORE_ID en el servidor', 500);
    const { id } = req.params;
    const { categoria_id, categoria, stock, descripcion, peso, ancho, alto, profundidad, tags, edad_min, edad_max, edad_grupos } = req.body;
    if (!categoria_id && !categoria) return err(res, 'Falta elegir la categoría', 400);
    if (stock === undefined || stock === null || stock === '') return err(res, 'Falta el stock inicial', 400);
    if (!descripcion || !descripcion.trim()) return err(res, 'Falta la descripción', 400);

    const prodRes = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'id,nombre,precio_venta,imagenes,tiendanube_product_id' });
    const prod = prodRes?.[0];
    if (!prod) return err(res, 'Producto no encontrado', 404);
    if (prod.tiendanube_product_id) return err(res, 'Este producto ya está publicado en Tiendanube', 400);
    if (!prod.precio_venta) return err(res, 'El producto no tiene precio de venta cargado', 400);
    if (!prod.imagenes || !prod.imagenes.length) return err(res, 'Falta cargar al menos una foto', 400);

    const variant = {
      price: String(prod.precio_venta),
      stock: Number(stock),
      stock_management: true,
    };
    // Peso y medidas son opcionales, pero ayudan a que el cálculo de envío sea correcto
    if (peso !== undefined && peso !== null && peso !== '') variant.weight = String(peso);
    if (ancho !== undefined && ancho !== null && ancho !== '') variant.width = String(ancho);
    if (alto !== undefined && alto !== null && alto !== '') variant.height = String(alto);
    if (profundidad !== undefined && profundidad !== null && profundidad !== '') variant.depth = String(profundidad);

    // Categorías: la principal (por id o por nombre) + las de edad (si existen en Tiendanube)
    const catsTn = (await tn('GET', '/categories?per_page=200')) || [];
    const idPrincipal = categoria_id ? Number(categoria_id) : idCategoriaPorNombre(catsTn, categoria);
    if (!idPrincipal) return err(res, `La categoría "${categoria}" no existe en Tiendanube`, 400);
    const categoriasIds = [idPrincipal];
    let edadesSinCategoria = [];
    const gruposEdad = Array.isArray(edad_grupos) ? edad_grupos : [];
    if (gruposEdad.length) {
      const { ids, faltantes } = idsCategoriasEdad(catsTn, gruposEdad);
      ids.forEach(i => { if (!categoriasIds.includes(i)) categoriasIds.push(i); });
      edadesSinCategoria = faltantes;
    }

    const payload = {
      name: { es: prod.nombre },
      categories: categoriasIds,
      description: { es: descripcion },
      variants: [variant],
    };
    if (tags && tags.trim()) {
      payload.tags = tags.trim();
    }

    const creado = await tn('POST', '/products', payload);

    // Sube TODAS las fotos cargadas, no solo la primera
    let fotosError = null;
    let fotosSubidas = 0;
    if (prod.imagenes && prod.imagenes.length) {
      for (const url of prod.imagenes) {
        try {
          await tn('POST', `/products/${creado.id}/images`, { src: url });
          fotosSubidas++;
        } catch (imgErr) {
          if (!fotosError) fotosError = imgErr.message; // guardamos el primer error, seguimos con las demás
        }
      }
    }

    const varianteId = creado.variants && creado.variants[0] ? creado.variants[0].id : null;
    const cambiosLocales = { tiendanube_product_id: creado.id, tiendanube_variant_id: varianteId, updated_at: new Date().toISOString() };
    if (edad_min !== undefined && edad_min !== null && edad_min !== '') cambiosLocales.edad_min = Number(edad_min);
    if (edad_max !== undefined && edad_max !== null && edad_max !== '') cambiosLocales.edad_max = Number(edad_max);
    if (gruposEdad.length) cambiosLocales.edad_grupos = gruposEdad;
    // Guardamos en la app lo mismo que se publicó, para que ambos lados queden iguales
    cambiosLocales.descripcion = descripcion;
    cambiosLocales.stock = Number(stock);
    cambiosLocales.tn_pendiente_texto = false;
    if (categoria) cambiosLocales.categoria_sugerida = categoria;
    if (tags && tags.trim()) cambiosLocales.tags = tags.trim();
    if (peso !== undefined && peso !== null && peso !== '') cambiosLocales.peso = Number(peso);
    if (ancho !== undefined && ancho !== null && ancho !== '') cambiosLocales.ancho = Number(ancho);
    if (alto !== undefined && alto !== null && alto !== '') cambiosLocales.alto = Number(alto);
    if (profundidad !== undefined && profundidad !== null && profundidad !== '') cambiosLocales.profundidad = Number(profundidad);
    await sb('PATCH', `proveedores?id=eq.${id}`, { body: cambiosLocales, prefer: 'return=minimal' });

    ok(res, { tiendanube_product_id: creado.id, fotos_subidas: fotosSubidas, fotos_total: (prod.imagenes||[]).length, foto_error: fotosError, edades_sin_categoria: edadesSinCategoria });
  } catch (e) { err(res, e.message); }
});

// Da de baja un producto publicado: lo borra de Tiendanube y limpia el vínculo en la app
app.delete('/proveedores/:id/publicar-tiendanube', async (req, res) => {
  try {
    if (!TIENDANUBE_ACCESS_TOKEN || !TIENDANUBE_STORE_ID) return err(res, 'Falta configurar TIENDANUBE_ACCESS_TOKEN o TIENDANUBE_STORE_ID en el servidor', 500);
    const { id } = req.params;

    const prodRes = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'id,tiendanube_product_id' });
    const prod = prodRes?.[0];
    if (!prod) return err(res, 'Producto no encontrado', 404);
    if (!prod.tiendanube_product_id) return err(res, 'Este producto no está publicado en Tiendanube', 400);

    try {
      await tn('DELETE', `/products/${prod.tiendanube_product_id}`);
    } catch (tnErr) {
      // Si ya no existe en Tiendanube (por ej. lo borraron a mano antes), igual limpiamos el vínculo local
      if (!/404/.test(tnErr.message)) throw tnErr;
    }

    await sb('PATCH', `proveedores?id=eq.${id}`, { body: { tiendanube_product_id: null, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });

    ok(res, {});
  } catch (e) { err(res, e.message); }
});

// Empuja TODAS las fotos actuales de la app hacia Tiendanube,
// reemplazando las que tenga publicadas ahí. Solo sirve para productos ya publicados.
app.post('/proveedores/:id/sync-foto-tiendanube', async (req, res) => {
  try {
    if (!TIENDANUBE_ACCESS_TOKEN || !TIENDANUBE_STORE_ID) return err(res, 'Falta configurar TIENDANUBE_ACCESS_TOKEN o TIENDANUBE_STORE_ID en el servidor', 500);
    const { id } = req.params;

    const prodRes = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'id,imagenes,tiendanube_product_id' });
    const prod = prodRes?.[0];
    if (!prod) return err(res, 'Producto no encontrado', 404);
    if (!prod.tiendanube_product_id) return err(res, 'Este producto no está publicado en Tiendanube', 400);
    if (!prod.imagenes || !prod.imagenes.length) return err(res, 'El producto no tiene fotos cargadas', 400);

    // Borra las fotos actuales en Tiendanube
    const actuales = await tn('GET', `/products/${prod.tiendanube_product_id}/images`);
    for (const img of (actuales || [])) {
      try { await tn('DELETE', `/products/${prod.tiendanube_product_id}/images/${img.id}`); }
      catch (delErr) { /* si ya no existe, seguimos igual */ }
    }

    // Sube TODAS las fotos actuales de la app
    let fotosSubidas = 0;
    for (const url of prod.imagenes) {
      try { await tn('POST', `/products/${prod.tiendanube_product_id}/images`, { src: url }); fotosSubidas++; }
      catch (imgErr) { /* seguimos con las demás aunque una falle */ }
    }

    ok(res, { fotos_subidas: fotosSubidas, fotos_total: prod.imagenes.length });
  } catch (e) { err(res, e.message); }
});

// ─── ACTUALIZAR TIENDANUBE (todo lo que cambió en la app) ────────────────────
// Lista de ids de productos publicados (el navegador los procesa de a tandas chicas).
app.get('/tiendanube/publicados-ids', async (_, res) => {
  try {
    const d = await sb('GET', 'proveedores', { filter: 'tiendanube_product_id=not.is.null', select: 'id', order: 'id.asc', limit: 5000 });
    ok(res, { ids: (d || []).map(x => x.id) });
  } catch (e) { err(res, e.message); }
});

const iguales = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

// Compara un producto de la app contra Tiendanube y (si dryRun es false) aplica las diferencias.
// - Precio, stock, medidas y categorías: siempre.
// - Nombre y descripción: solo si se editaron en la app (tn_pendiente_texto), para no pisar los textos que ya tenés en la tienda.
// - Sin stock (0): la publicación queda con stock 0 e INACTIVA (oculta). No se borra ni se pierde el vínculo.
//   Al reponer, se reactiva sola, pero solo si fue este sistema el que la desactivó (no si la ocultaste vos a mano).
async function actualizarProductoTn(p, catsTn, dryRun) {
  const out = { id: p.id, nombre: p.nombre, cambios: [], sospechoso: [], baja: false, error: null };

  const stockSinCargar = (p.stock === null || p.stock === undefined);
  const sinStock = !stockSinCargar && Number(p.stock) <= 0;

  if (sinStock) {
    let prodS;
    try { prodS = await tn('GET', `/products/${p.tiendanube_product_id}`); }
    catch (e) {
      if (/: 404 /.test(e.message)) {
        out.error = 'ya no existe en Tiendanube (se limpia el vínculo)';
        if (!dryRun) await sb('PATCH', `proveedores?id=eq.${p.id}`, { body: { tiendanube_product_id: null, tiendanube_variant_id: null }, prefer: 'return=minimal' });
        return out;
      }
      throw e;
    }
    const varS = prodS?.variants?.[0];
    if (!varS) { out.error = 'el producto no tiene variante en Tiendanube'; return out; }
    const stockCambia = varS.stock === null || varS.stock === undefined || Number(varS.stock) !== 0;
    const estabaActivo = prodS.published !== false;
    if (stockCambia) out.cambios.push(`stock ${varS.stock ?? 'sin límite'} → 0`);
    if (estabaActivo) out.cambios.push('desactivar publicación (sin stock; no se borra)');
    if (!dryRun) {
      if (stockCambia) await tn('PUT', `/products/${p.tiendanube_product_id}/variants/${varS.id}`, { stock: 0 });
      if (estabaActivo) await tn('PUT', `/products/${p.tiendanube_product_id}`, { published: false });
      const localS = { updated_at: new Date().toISOString() };
      if (!p.tiendanube_variant_id) localS.tiendanube_variant_id = varS.id;
      if (estabaActivo && !p.discontinuado) localS.tn_inactivo_por_stock = true;
      await sb('PATCH', `proveedores?id=eq.${p.id}`, { body: localS, prefer: 'return=minimal' });
    }
    return out;
  }

  let prod;
  try { prod = await tn('GET', `/products/${p.tiendanube_product_id}`); }
  catch (e) {
    if (/404/.test(e.message)) {
      out.error = 'ya no existe en Tiendanube (se limpia el vínculo)';
      if (!dryRun) await sb('PATCH', `proveedores?id=eq.${p.id}`, { body: { tiendanube_product_id: null, tiendanube_variant_id: null }, prefer: 'return=minimal' });
      return out;
    }
    throw e;
  }
  const variante = prod?.variants?.[0];
  if (!variante) { out.error = 'el producto no tiene variante en Tiendanube'; return out; }

  // Variante: precio, stock, medidas
  const cambioVariante = {};
  const precioApp = Number(p.precio_venta), precioTn = Number(variante.price);
  if (precioApp > 0 && !iguales(precioApp, precioTn)) {
    const ratio = precioTn > 0 ? precioApp / precioTn : 1;
    if (ratio < 0.5 || ratio > 2) out.sospechoso.push(`precio: app $${precioApp} vs Tiendanube $${precioTn} (no se cambió, revisalo)`);
    else { cambioVariante.price = String(precioApp); out.cambios.push(`precio $${precioTn} → $${precioApp}`); }
  }
  if (stockSinCargar) {
    out.sospechoso.push('stock sin cargar en la app: no se toca el stock en Tiendanube');
  } else if (variante.stock === null || variante.stock === undefined || Number(variante.stock) !== Number(p.stock)) {
    cambioVariante.stock = Number(p.stock); out.cambios.push(`stock ${variante.stock ?? 'sin límite'} → ${p.stock}`);
  }
  for (const [campoApp, campoTn, etiqueta] of [['peso', 'weight', 'peso'], ['ancho', 'width', 'ancho'], ['alto', 'height', 'alto'], ['profundidad', 'depth', 'profundidad']]) {
    if (p[campoApp] !== null && p[campoApp] !== undefined && Number(p[campoApp]) > 0 && !iguales(p[campoApp], variante[campoTn] || 0)) {
      cambioVariante[campoTn] = String(p[campoApp]); out.cambios.push(`${etiqueta} ${variante[campoTn] || '—'} → ${p[campoApp]}`);
    }
  }

  // Producto: categorías, tags y (si se editaron en la app) nombre y descripción
  const cambioProducto = {};
  const existentes = (prod.categories || []).map(x => (typeof x === 'object' ? x.id : x));
  const idsEdadTodos = new Set(catsTn.filter(x => NOMBRES_EDAD_NORM.includes(normTxt(nombreCategoriaTn(x)))).map(x => x.id));
  const idPrincipal = idCategoriaPorNombre(catsTn, p.categoria_sugerida);
  if (p.categoria_sugerida && !idPrincipal) out.sospechoso.push(`categoría "${p.categoria_sugerida}" no existe en Tiendanube (no se cambió)`);
  const grupos = Array.isArray(p.edad_grupos) ? p.edad_grupos : [];
  const { ids: idsEdad } = idsCategoriasEdad(catsTn, grupos);
  const finales = [
    ...(idPrincipal ? [idPrincipal] : existentes.filter(id => !idsEdadTodos.has(id))),
    ...(idsEdad.length ? idsEdad : existentes.filter(id => idsEdadTodos.has(id))),
  ];
  const finalesUnicos = [...new Set(finales)];
  if (finalesUnicos.length && (finalesUnicos.length !== existentes.length || finalesUnicos.some(id => !existentes.includes(id)))) {
    cambioProducto.categories = finalesUnicos;
    const nombreDe = (id) => nombreCategoriaTn(catsTn.find(x => x.id === id)) || id;
    out.cambios.push(`categorías: ${existentes.map(nombreDe).join(', ') || '—'} → ${finalesUnicos.map(nombreDe).join(', ')}`);
  }
  if (p.tags && p.tags.trim()) {
    const norm = (s) => String(s || '').split(',').map(x => x.trim()).filter(Boolean).sort().join(',');
    if (norm(p.tags) !== norm(prod.tags)) { cambioProducto.tags = p.tags.trim(); out.cambios.push('tags'); }
  }
  if (p.tn_pendiente_texto) {
    const nombreTn = prod.name?.es || '';
    if (p.nombre && p.nombre.trim() !== nombreTn.trim()) { cambioProducto.name = { es: p.nombre.trim() }; out.cambios.push(`nombre → "${p.nombre.trim()}"`); }
    const html = descripcionAHtml(p.descripcion);
    if (html && html.trim() !== (prod.description?.es || '').trim()) { cambioProducto.description = { es: html }; out.cambios.push('descripción'); }
  }

  // Si el sistema la había desactivado por falta de stock y ahora hay stock: se reactiva
  let reactivada = false;
  if (!stockSinCargar && p.tn_inactivo_por_stock && !p.discontinuado) {
    if (prod.published === false) { cambioProducto.published = true; out.cambios.push('reactivar publicación (hay stock)'); reactivada = true; }
  }

  if (!dryRun) {
    if (Object.keys(cambioVariante).length) await tn('PUT', `/products/${p.tiendanube_product_id}/variants/${variante.id}`, cambioVariante);
    if (Object.keys(cambioProducto).length) await tn('PUT', `/products/${p.tiendanube_product_id}`, cambioProducto);
    const local = { updated_at: new Date().toISOString() };
    if (!stockSinCargar && p.tn_inactivo_por_stock && (reactivada || prod.published !== false)) local.tn_inactivo_por_stock = false;
    if (!p.tiendanube_variant_id) local.tiendanube_variant_id = variante.id;
    if (p.tn_pendiente_texto) local.tn_pendiente_texto = false;
    await sb('PATCH', `proveedores?id=eq.${p.id}`, { body: local, prefer: 'return=minimal' });
  }
  return out;
}

// Body: { ids: [...], dry_run: true|false }. Con dry_run solo informa qué cambiaría, sin tocar la tienda.
app.post('/tiendanube/actualizar-productos', async (req, res) => {
  try {
    if (!TIENDANUBE_ACCESS_TOKEN || !TIENDANUBE_STORE_ID) return err(res, 'Falta configurar TIENDANUBE_ACCESS_TOKEN o TIENDANUBE_STORE_ID en el servidor', 500);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 40) : [];
    const dryRun = !!req.body?.dry_run;
    if (!ids.length) return ok(res, { resultados: [] });

    const catsTn = (await tn('GET', '/categories?per_page=200')) || [];
    const filas = await sb('GET', 'proveedores', {
      filter: `id=in.(${ids.map(i => `"${i}"`).join(',')})&tiendanube_product_id=not.is.null`,
      select: '*',
      limit: 100,
    });
    const resultados = [];
    for (const p of (filas || [])) {
      try { resultados.push(await actualizarProductoTn(p, catsTn, dryRun)); }
      catch (e) { resultados.push({ id: p.id, nombre: p.nombre, cambios: [], sospechoso: [], baja: false, error: e.message }); }
    }
    ok(res, { resultados, dry_run: dryRun });
  } catch (e) { err(res, e.message); }
});

// Subir una o varias fotos de un producto puntual a Supabase Storage
app.post('/proveedores/:id/foto', upload.array('fotos', 10), async (req, res) => {
  try {
    if (!req.files || !req.files.length) return err(res, 'No se recibió ninguna foto', 400);
    const { id } = req.params;

    const urlsSubidas = [];
    for (const file of req.files) {
      const extMatch = (file.originalname || '').match(/\.([a-zA-Z0-9]+)$/);
      const ext = (extMatch ? extMatch[1] : 'jpg').toLowerCase();
      const filePath = `${id}-${Date.now()}-${Math.random().toString(36).slice(2,8)}.${ext}`;

      const uploadRes = await fetch(`${SUPABASE_URL}/storage/v1/object/fotos-productos/${filePath}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': file.mimetype || 'application/octet-stream',
        },
        body: file.buffer,
      });
      if (!uploadRes.ok) {
        const t = await uploadRes.text();
        return err(res, `Error subiendo una foto: ${uploadRes.status} ${t}`);
      }
      urlsSubidas.push(`${SUPABASE_URL}/storage/v1/object/public/fotos-productos/${filePath}`);
    }

    const existing = await sb('GET', 'proveedores', { filter: `id=eq.${id}`, select: 'imagenes' });
    const prevImgs = (existing?.[0]?.imagenes) || [];
    const nuevasImagenes = [...prevImgs, ...urlsSubidas];

    await sb('PATCH', `proveedores?id=eq.${id}`, { body: { imagenes: nuevasImagenes, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });

    ok(res, { urls: urlsSubidas, imagenes: nuevasImagenes });
  } catch (e) { err(res, e.message); }
});

// PRODUCTOS PENDIENTES (manuales)
app.get('/productos-pendientes', async (_, res) => {
  try { const d = await sb('GET', 'productos_pendientes', { order: 'created_at.desc' }); ok(res, { productos: d || [] }); }
  catch (e) { err(res, e.message); }
});
app.post('/productos-pendientes', async (req, res) => {
  const p = req.body;
  if (!p?.id || !p?.nombre) return err(res, 'Datos inválidos', 400);
  try { await sb('POST', 'productos_pendientes', { body: p, prefer: 'resolution=ignore-duplicates,return=minimal' }); ok(res, { id: p.id }); }
  catch (e) { err(res, e.message); }
});
app.patch('/productos-pendientes/:id', async (req, res) => {
  try { await sb('PATCH', `productos_pendientes?id=eq.${req.params.id}`, { body: req.body, prefer: 'return=minimal' }); ok(res, {}); }
  catch (e) { err(res, e.message); }
});

// ─── CARGA INTELIGENTE DE LISTA DE PROVEEDOR (con IA) ────────────────────────
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

// Llamada a la API de Anthropic, compartida con los módulos (ej. instagram-agente.js).
// `entrada` puede ser un texto, una lista de bloques (texto + imágenes) o una conversación completa
// ([{ role, content }, ...]). Devuelve el texto de la respuesta; tira error si la API falla.
async function llamarClaude(entrada, { maxTokens = 500, model = 'claude-sonnet-4-6', system, effort, fallback = false } = {}) {
  const messages = Array.isArray(entrada) && entrada[0]?.role ? entrada : [{ role: 'user', content: entrada }];
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': ANTHROPIC_API_KEY,
    'anthropic-version': '2023-06-01',
  };
  const body = { model, max_tokens: maxTokens, messages };
  if (system) body.system = system;
  if (effort) body.output_config = { effort };
  // Si el modelo declina el pedido por sus filtros de seguridad, la API lo reintenta con otro modelo
  if (fallback) { headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; body.fallbacks = 'default'; }
  const aiRes = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body) });
  if (!aiRes.ok) {
    const t = await aiRes.text();
    throw new Error(`Error llamando a la IA: ${aiRes.status} ${t}`);
  }
  const aiData = await aiRes.json();
  if (aiData.stop_reason === 'refusal') throw new Error('La IA no pudo procesar este pedido; probá reformularlo');
  return (aiData.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

app.post('/proveedores/upload-excel', (req, res, next) => {
  upload.single('file')(req, res, (uploadErr) => {
    if (uploadErr) {
      if (uploadErr.code === 'LIMIT_FILE_SIZE') {
        return err(res, 'El archivo es demasiado grande (máximo 40MB). Si tiene fotos incrustadas, probá guardarlo como "Excel sin macros" o sacar imágenes innecesarias.', 400);
      }
      return err(res, 'Error recibiendo el archivo: ' + uploadErr.message, 400);
    }
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file) return err(res, 'No se recibió ningún archivo', 400);
    const proveedorNombre = req.body.proveedor;
    if (!proveedorNombre) return err(res, 'Falta el nombre del proveedor', 400);
    if (!ANTHROPIC_API_KEY) return err(res, 'Falta configurar ANTHROPIC_API_KEY en el servidor', 500);

    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    let bestRows = [];
    let bestSheet = workbook.SheetNames[0];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      const nonEmpty = rows.filter(r => r.some(c => c !== '' && c !== null));
      if (nonEmpty.length > bestRows.length) {
        bestRows = nonEmpty;
        bestSheet = sheetName;
      }
    }
    const rows = bestRows;
    console.log(`Usando hoja: ${bestSheet} (${rows.length} filas con datos)`);

    if (!rows.length) return err(res, 'El archivo está vacío', 400);

    const nonEmptyRows = rows;

    const HEADER_KEYWORDS = ['codigo','cód','sku','art','artículo','articulo','nombre','producto','descripcion','descripción','detalle','titulo','título','precio','costo','público','publico','pvp','neto','lista','cantidad','stock','isbn'];
    function puntuarComoHeader(row) {
      let puntos = 0;
      for (const cell of row) {
        if (typeof cell !== 'string') continue;
        const c = cell.toLowerCase().trim();
        if (c.length > 0 && c.length < 40 && HEADER_KEYWORDS.some(k => c.includes(k))) puntos++;
      }
      return puntos;
    }
    let mejorFilaHeader = 0, mejorPuntaje = 0;
    nonEmptyRows.slice(0, 80).forEach((row, idx) => {
      const p = puntuarComoHeader(row);
      if (p > mejorPuntaje) { mejorPuntaje = p; mejorFilaHeader = idx; }
    });

    const inicioMuestra = mejorPuntaje >= 2 ? Math.max(0, mejorFilaHeader - 2) : 0;
    const sampleRows = nonEmptyRows.slice(inicioMuestra, inicioMuestra + 30);
    const sampleText = sampleRows.map((r, i) => `Fila ${inicioMuestra + i}: ${JSON.stringify(r)}`).join('\n');
    const pistaHeader = mejorPuntaje >= 2
      ? `\n\nPISTA: la fila ${mejorFilaHeader} parece contener los encabezados reales de la tabla (palabras como código/producto/precio). Es muy probable que fila_inicio sea ${mejorFilaHeader + 1} o muy cercano, salvo que veas evidencia clara de lo contrario.`
      : '';

    const prompt = `Sos un asistente experto en listas de precios de proveedores de jugueterías en Argentina. Analizá estas filas de un archivo Excel e identificá las columnas clave.

Filas del archivo (array de celdas, indexadas desde columna 0; el índice de fila es el real dentro del archivo, no empieza necesariamente en 0):
${sampleText}${pistaHeader}

REGLAS para identificar cada columna:
- NOMBRE del producto: buscá headers como "Descripción", "Artículo", "Producto", "Detalle", "Nombre", "Art.". Es la columna con TEXTO DESCRIPTIVO del juguete/producto. Suele ser la más larga en contenido.
- PRECIO COSTO (precio del proveedor, sin margen): buscá "Neto", "Precio Lista", "P. Costo", "Costo", "Precio s/IVA", "Lista", "Precio Neto", "P/Mayor", "Mayorista". Es el número MÁS BAJO entre las columnas de precios.
- PRECIO PÚBLICO (precio sugerido al consumidor): buscá "P. Público", "Público", "PVP", "Precio Público", "Precio Venta", "P.P.", "Precio Sugerido", "Minorista", "Consumidor Final". Es el número MÁS ALTO, generalmente entre 1.5x y 3x el precio de costo.
- CÓDIGO/SKU: buscá "Código", "Cód", "SKU", "Art.", "Ref", "Artículo" cuando hay OTRA columna separada con el nombre del producto. Si el código y el artículo están en la misma columna, devolvé null para código.
- fila_inicio: número de la primera fila con datos REALES de productos (saltando títulos, logos, headers vacíos, etc.). Contá desde 0.

IMPORTANTE: Si hay solo UNA columna de precios, es el precio público (los proveedores a veces solo informan precio público). Si hay DOS columnas numéricas similares, la menor es costo y la mayor es público.

Respondé ÚNICAMENTE con un JSON válido, sin texto adicional ni explicaciones:
{"fila_inicio": 0, "col_nombre": 0, "col_codigo": null, "col_costo": 0, "col_publico": null, "confianza": "alto"}`;

    let aiText;
    try { aiText = await llamarClaude(prompt, { maxTokens: 500 }); }
    catch (e) { return err(res, e.message); }
    let mapping;
    try {
      let jsonStr = aiText.trim();
      const jsonMatch = aiText.match(/\{[\s\S]*?\}/);
      if (jsonMatch) jsonStr = jsonMatch[0];
      jsonStr = jsonStr.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
      try {
        mapping = JSON.parse(jsonStr);
      } catch(parseErr) {
        return err(res, `No se pudo parsear respuesta de IA. Respuesta recibida: ${aiText.slice(0,300)}`);
      }
    } catch (e) {
      return err(res, 'No se pudo interpretar la respuesta de la IA: ' + e.message);
    }

    const { fila_inicio, col_nombre, col_codigo, col_costo, col_publico, confianza } = mapping;
    const necesitaRevision = confianza !== 'alto';

    // Limpia texto de celdas: saca saltos de línea/espacios de más que quedan cuando
    // el proveedor usa celdas con texto en varias líneas (muy común en listas con fotos/logos).
    const limpiarTexto = (s) => String(s || '').replace(/\s+/g, ' ').trim();

    // Si la celda de nombre trae un salto de línea (título en la primera línea, descripción
    // después), separamos en nombre + descripción ANTES de colapsar los espacios, para no
    // perder ese límite. Si no hay salto de línea, queda todo como nombre (sin descripción).
    const separarNombreDescripcion = (raw) => {
      const s = String(raw || '');
      const partes = s.split(/[\r\n]+/).map(p => p.trim()).filter(p => p.length > 0);
      if (partes.length <= 1) return { nombre: limpiarTexto(s), descripcion: '' };
      return { nombre: partes[0], descripcion: limpiarTexto(partes.slice(1).join(' ')) };
    };

    const productos = [];
    let ultimoNombreVisto = '';
    let ultimaDescripcionVista = '';
    for (let i = fila_inicio; i < nonEmptyRows.length; i++) {
      const row = nonEmptyRows[i];
      const celdaNombre = col_nombre !== null ? row[col_nombre] : '';
      let { nombre, descripcion } = celdaNombre ? separarNombreDescripcion(celdaNombre) : { nombre: '', descripcion: '' };
      const parseNum = (v) => {
        if (v === null || v === undefined || v === '') return null;
        if (typeof v === 'number') return v;
        const s = String(v).replace(/[^0-9.,]/g, '').replace(',', '.');
        const n = parseFloat(s);
        return isNaN(n) ? null : n;
      };
      const costo = col_costo !== null ? parseNum(row[col_costo]) : null;
      const publico = col_publico !== null ? parseNum(row[col_publico]) : null;
      if (!costo && !publico) continue;

      if (!nombre || nombre.length < 2) {
        if (!ultimoNombreVisto) continue;
        nombre = ultimoNombreVisto;
        descripcion = ultimaDescripcionVista;
      } else {
        ultimoNombreVisto = nombre;
        ultimaDescripcionVista = descripcion;
      }

      productos.push({
        proveedor: proveedorNombre,
        codigo: col_codigo !== null ? limpiarTexto(row[col_codigo]) : '',
        nombre,
        descripcion,
        precio_costo: costo,
        precio_publico: publico || (costo ? Math.round(costo * 2.2) : null),
        precio_venta: publico || (costo ? Math.round(costo * 2.2) : null),
        categoria: '',
      });
    }

    if (!productos.length) {
      return err(res, 'No se pudieron extraer productos. Revisá el formato del archivo o probá con otra hoja.');
    }

    const precios = productos.map(p => p.precio_publico || p.precio_costo || 0).filter(p => p > 0 && p < 10000);
    if (precios.length > 0) {
      const sorted = [...precios].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      if (median < 500) {
        console.log(`Precios en miles detectados (mediana: ${median}), multiplicando x1000`);
        productos.forEach(p => {
          if (p.precio_costo && p.precio_costo < 2000) p.precio_costo = Math.round(p.precio_costo * 1000);
          if (p.precio_publico && p.precio_publico < 2000) p.precio_publico = Math.round(p.precio_publico * 1000);
          if (p.precio_venta && p.precio_venta < 2000) p.precio_venta = Math.round(p.precio_venta * 1000);
        });
      }
    }

    const normalizar = (s) => (s || '')
      .toString()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

    const existing = await sb('GET', 'proveedores', { filter: `proveedor=eq.${encodeURIComponent(proveedorNombre)}`, select: 'id,nombre,codigo', limit: 5000 });
    const existingPorCodigo = {};
    const existingPorNombre = {};
    (existing || []).forEach(p => {
      if (p.codigo && p.codigo.trim()) existingPorCodigo[p.codigo.trim().toLowerCase()] = p.id;
      existingPorNombre[normalizar(p.nombre)] = p.id;
    });

    let added = 0, updated = 0;
    const toInsert = [];
    const toUpdate = [];
    productos.forEach(p => {
      const codigoKey = p.codigo && p.codigo.trim() ? p.codigo.trim().toLowerCase() : null;
      const nombreKey = normalizar(p.nombre);
      const idExistente = codigoKey ? existingPorCodigo[codigoKey] : existingPorNombre[nombreKey];
      if (idExistente) {
        const { descripcion: descNueva, ...pSinDescripcion } = p;
        const cambios = descNueva ? p : pSinDescripcion; // no pisar una descripción ya guardada con una vacía
        toUpdate.push({ id: idExistente, ...cambios, validado: necesitaRevision ? false : undefined, updated_at: new Date().toISOString() });
        updated++;
      } else {
        toInsert.push({ id: `PROV-${Date.now()}-${Math.random().toString(36).slice(2,8)}`, ...p, validado: false, manual: false, updated_at: new Date().toISOString() });
        added++;
      }
    });

    if (toInsert.length) {
      for (let i = 0; i < toInsert.length; i += 100) {
        await sb('POST', 'proveedores', { body: toInsert.slice(i, i+100), prefer: 'resolution=ignore-duplicates,return=minimal' });
      }
    }

    let actualizadosOk = 0;
    const erroresActualizacion = [];
    const LOTE_ACTUALIZACION = 20;

    async function ejecutarLote(lote) {
      const resultados = await Promise.allSettled(lote.map(u => {
        const { id, ...changes } = u;
        return sb('PATCH', `proveedores?id=eq.${id}`, { body: changes, prefer: 'return=minimal' })
          .then(() => ({ id, nombre: changes.nombre }));
      }));
      const fallidas = [];
      resultados.forEach((r, idx) => {
        if (r.status === 'fulfilled') actualizadosOk++;
        else fallidas.push(lote[idx]);
      });
      return fallidas;
    }

    let pendientesReintento = [];
    for (let i = 0; i < toUpdate.length; i += LOTE_ACTUALIZACION) {
      const lote = toUpdate.slice(i, i + LOTE_ACTUALIZACION);
      const fallidas = await ejecutarLote(lote);
      pendientesReintento.push(...fallidas);
    }
    if (pendientesReintento.length) {
      await new Promise(r => setTimeout(r, 800));
      const siguenFallando = await ejecutarLote(pendientesReintento);
      siguenFallando.forEach(u => erroresActualizacion.push({ id: u.id, nombre: u.nombre, error: 'Falló incluso después de reintentar' }));
    }

    ok(res, {
      added, updated, actualizados_ok: actualizadosOk,
      errores_actualizacion: erroresActualizacion,
      total: productos.length,
      confianza, necesita_revision: necesitaRevision,
      mapping_usado: mapping,
    });
  } catch (e) {
    err(res, 'Error procesando archivo: ' + e.message);
  }
});


app.get('/admin/summary', async (_, res) => {
  try {
    const [v, g, p, pend] = await Promise.all([
      sb('GET', 'ventas', { select: 'id,historico' }),
      sb('GET', 'gastos', { select: 'id' }),
      sb('GET', 'proveedores', { select: 'id,validado' }),
      sb('GET', 'productos_pendientes', { select: 'id,confirmado' }),
    ]);
    ok(res, {
      ventas: { total: (v||[]).length, historicas: (v||[]).filter(x=>x.historico).length, nuevas: (v||[]).filter(x=>!x.historico).length },
      gastos: { total: (g||[]).length },
      proveedores: { total: (p||[]).length, validados: (p||[]).filter(x=>x.validado).length, pendientes: (p||[]).filter(x=>!x.validado).length },
      productos_pendientes: { total: (pend||[]).length },
    });
  } catch (e) { err(res, e.message); }
});

app.post('/admin/reload-catalog', async (_, res) => {
  try {
    const SRC = path.join(__dirname, 'proveedores_catalogo.json');
    if (!fs.existsSync(SRC)) return err(res, 'proveedores_catalogo.json no encontrado');
    const raw = JSON.parse(fs.readFileSync(SRC, 'utf8'));
    const withMeta = raw.map((p, i) => ({
      id: `PROV-${String(i+1).padStart(5,'0')}`,
      ...p, validado: false, precio_venta: p.precio_publico,
      updated_at: new Date().toISOString()
    }));
    let loaded = 0;
    for (let i = 0; i < withMeta.length; i += 100) {
      await sb('POST', 'proveedores', { body: withMeta.slice(i, i+100), prefer: 'resolution=ignore-duplicates,return=minimal' });
      loaded += Math.min(100, withMeta.length - i);
    }
    ok(res, { reloaded: loaded });
  } catch (e) { err(res, e.message); }
});

registrarReconciliacionTiendanube(app, sb);
registrarInstagramAgente(app, sb, llamarClaude);
registrarEstudio(app, sb, { puerto: process.env.PORT || 3001 });
registrarPendientes(app, sb, { puerto: process.env.PORT || 3001, tn });
const listas = registrarListas(app, sb, { puerto: process.env.PORT || 3001, llamarClaude, XLSX });
app.locals.deshacerCargaLista = listas.deshacer;
registrarChat(app, sb, { puerto: process.env.PORT || 3001 });
registrarAuthTiendanube(app);
registrarPedidosTiendanube(app, { sb, tn, empujarStockTn });

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`CYJ backend v3.0 (Supabase) en puerto ${PORT}`));
