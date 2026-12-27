// ─── SUBIR LISTAS DE PROVEEDORES CON CONFIRMACIÓN ───────────────────────────────
// Lo usa la pestaña Asistente ("Subir lista"). Nada se guarda en el catálogo hasta que alguien
// toca Confirmar en la vista previa.
//
//   POST /listas/vista-previa   lee el Excel, lo compara con lo cargado y arma la vista previa
//   GET  /listas/:id            vuelve a mostrar una vista previa
//   POST /listas/:id/confirmar  guarda lo elegido
//   POST /listas/:id/descartar  descarta la vista previa sin guardar nada
//   POST /listas/:id/deshacer   vuelve la carga entera atrás
//   GET  /listas                últimas cargas
//
// Cada carga es una fila de la tabla `pendientes` con tipo 'carga_lista' (no hace falta una tabla nueva):
//   estado 'borrador' mientras es vista previa (no aparece en Pendientes),
//   'aplicado' cuando se confirma (aparece en el Historial de Pendientes con quién confirmó),
//   'deshecho' si se volvió atrás y 'descartado' si se canceló.
//   cambio.items guarda la vista previa y valor_actual cómo estaba cada producto antes, para deshacer.
//
// Reglas (decisiones de Pablo, 26 de diciembre):
//   - Se usa el precio público de la lista como precio de venta. Si la lista no lo trae, no se calcula:
//     se avisa y se puede escribir a mano o dejar el precio que ya tenía.
//   - Los cambios de precio de más de 30% se marcan para revisar.
//   - El stock solo se toca si quien sube la lista lo pide (la columna del proveedor no siempre es el stock del local).

const crypto = require('crypto');
const multer = require('multer');

const LIMITE_GRANDE = 0.30;      // cambio de precio que se marca para revisar
const BORRADOR_VALIDO_HORAS = 48; // una vista previa más vieja hay que volver a armarla
const SIMILITUD_DUDOSO = 0.6;    // nombre parecido: se pregunta si es el mismo

// ── Números ─────────────────────────────────────────────────────────────────
// Lee precios como los escriben los proveedores argentinos:
//   "12.500,50" → 12500.5   "12.500" → 12500   "$ 8.300" → 8300   "147,11" → 147.11
//   "12,500.50" → 12500.5   "147.11" → 147.11  12500 (número de Excel) → 12500
function leerNumero(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  let s = String(v).trim().replace(/\s+/g, '');
  if (/^-/.test(s)) return null;
  s = s.replace(/[^0-9.,]/g, '');
  if (!s || !/\d/.test(s)) return null;
  const tienePunto = s.includes('.');
  const tieneComa = s.includes(',');
  if (tienePunto && tieneComa) {
    // el que aparece último es el decimal
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (tieneComa) {
    if (/^\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');
    else if ((s.match(/,/g) || []).length === 1) s = s.replace(',', '.');
    else return null;
  } else if (tienePunto) {
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    else if ((s.match(/\./g) || []).length > 1) return null;
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function leerEntero(v) {
  const n = leerNumero(v);
  return n === null ? null : Math.round(n);
}

// ── Textos ──────────────────────────────────────────────────────────────────
const sinAcentos = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const normNombre = (s) => sinAcentos(s).toLowerCase().replace(/[^a-z0-9ñ]+/g, ' ').replace(/\s+/g, ' ').trim();
const normCodigo = (s) => sinAcentos(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const normProveedor = (s) => sinAcentos(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const limpiarTexto = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// Parecido entre dos nombres (0 a 1), por trigramas de letras
function trigramas(s) {
  const t = `  ${normNombre(s)} `;
  const set = new Set();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}
function parecido(a, b) {
  const A = a instanceof Set ? a : trigramas(a);
  const B = b instanceof Set ? b : trigramas(b);
  if (!A.size || !B.size) return 0;
  let comunes = 0;
  for (const x of A) if (B.has(x)) comunes++;
  return (2 * comunes) / (A.size + B.size);
}

// "Caja 22cm" y "Caja 25cm", o "Puzzle 30 pz" y "Puzzle 60 pz", son productos distintos aunque se parezcan
function numerosDistintos(a, b) {
  const nums = (s) => new Set((normNombre(s).match(/\d+/g) || []));
  const A = nums(a), B = nums(b);
  if (!A.size || !B.size) return false;
  if (A.size !== B.size) return true;
  for (const x of A) if (!B.has(x)) return true;
  return false;
}

// Diferencia relativa entre un precio viejo y uno nuevo
function variacion(antes, despues) {
  const a = Number(antes), d = Number(despues);
  if (!Number.isFinite(a) || !Number.isFinite(d) || a <= 0) return null;
  return (d - a) / a;
}

// ── Lectura del Excel ─────────────────────────────────────────────────────
const PALABRAS_ENCABEZADO = ['codigo', 'cod', 'sku', 'art', 'articulo', 'nombre', 'producto', 'descripcion', 'detalle', 'titulo', 'precio', 'costo', 'publico', 'pvp', 'neto', 'lista', 'cantidad', 'stock', 'isbn'];

function elegirHoja(XLSX, workbook) {
  let mejor = { filas: [], hoja: workbook.SheetNames[0] };
  for (const hoja of workbook.SheetNames) {
    const filas = XLSX.utils.sheet_to_json(workbook.Sheets[hoja], { header: 1, defval: '', raw: true });
    const conDatos = filas.filter((r) => r.some((c) => c !== '' && c !== null));
    if (conDatos.length > mejor.filas.length) mejor = { filas: conDatos, hoja };
  }
  return mejor;
}

function buscarFilaEncabezado(filas) {
  let mejorFila = 0, mejorPuntaje = 0;
  filas.slice(0, 80).forEach((fila, idx) => {
    let puntos = 0;
    for (const celda of fila) {
      if (typeof celda !== 'string') continue;
      const c = sinAcentos(celda).toLowerCase().trim();
      if (c.length > 0 && c.length < 40 && PALABRAS_ENCABEZADO.some((k) => c.includes(k))) puntos++;
    }
    if (puntos > mejorPuntaje) { mejorPuntaje = puntos; mejorFila = idx; }
  });
  return { fila: mejorFila, puntaje: mejorPuntaje };
}

function armarPrompt(filas) {
  const enc = buscarFilaEncabezado(filas);
  const inicio = enc.puntaje >= 2 ? Math.max(0, enc.fila - 2) : 0;
  const muestra = filas.slice(inicio, inicio + 30).map((r, i) => `Fila ${inicio + i}: ${JSON.stringify(r)}`).join('\n');
  const pista = enc.puntaje >= 2
    ? `\n\nPISTA: la fila ${enc.fila} parece tener los encabezados (código/producto/precio). Es muy probable que fila_inicio sea ${enc.fila + 1}, salvo evidencia clara de lo contrario.`
    : '';
  return `Sos un asistente experto en listas de precios de proveedores de jugueterías en Argentina. Analizá estas filas de un archivo Excel e identificá las columnas clave.

Filas del archivo (array de celdas, columnas desde 0; el número de fila es el real dentro del archivo):
${muestra}${pista}

REGLAS:
- col_nombre: la columna con el TEXTO que describe el producto ("Descripción", "Artículo", "Producto", "Detalle", "Nombre").
- col_costo: precio del proveedor, sin margen ("Neto", "Precio Lista", "Costo", "Precio s/IVA", "Mayorista"). Es el MÁS BAJO de los precios.
- col_publico: precio sugerido al consumidor ("P. Público", "PVP", "Precio Venta", "Sugerido", "Minorista"). Es el MÁS ALTO, en general entre 1,5 y 3 veces el costo.
- col_codigo: "Código", "Cód", "SKU", "Ref", "ISBN" cuando hay OTRA columna con el nombre. Si no hay, null.
- col_stock: columna de cantidad disponible ("Stock", "Cantidad", "Disponible", "Unidades"). Si no hay, null. No confundir con "unidades por caja" o "bulto".
- fila_inicio: primera fila con datos REALES de productos (saltando títulos, logos y encabezados).
- Si hay UNA sola columna de precios, es col_publico y col_costo va null.

Respondé ÚNICAMENTE con un JSON válido, sin texto adicional:
{"fila_inicio": 0, "col_nombre": 0, "col_codigo": null, "col_costo": null, "col_publico": 0, "col_stock": null, "confianza": "alto"}`;
}

function interpretarMapping(texto) {
  const m = String(texto || '').match(/\{[\s\S]*?\}/);
  if (!m) throw new Error('La IA no devolvió las columnas');
  const j = JSON.parse(m[0].replace(/,\s*}/g, '}'));
  const col = (v) => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null);
  const mapping = {
    fila_inicio: Math.max(0, Number(j.fila_inicio) || 0),
    col_nombre: col(j.col_nombre), col_codigo: col(j.col_codigo),
    col_costo: col(j.col_costo), col_publico: col(j.col_publico), col_stock: col(j.col_stock),
    confianza: ['alto', 'medio', 'bajo'].includes(j.confianza) ? j.confianza : 'bajo',
  };
  if (mapping.col_nombre === null) throw new Error('No encontré la columna con el nombre de los productos');
  if (mapping.col_costo === null && mapping.col_publico === null) throw new Error('No encontré ninguna columna de precios');
  // Si la IA puso la misma columna como costo y público, se toma como público
  if (mapping.col_costo !== null && mapping.col_costo === mapping.col_publico) mapping.col_costo = null;
  return mapping;
}

// Nombres de las columnas usadas, para mostrar "leí el nombre en 'Descripción'"
function nombresColumnas(filas, mapping) {
  const enc = filas[mapping.fila_inicio - 1] || [];
  const nombre = (c) => (c === null ? null : limpiarTexto(enc[c]) || `columna ${String.fromCharCode(65 + (c % 26))}`);
  return { nombre: nombre(mapping.col_nombre), codigo: nombre(mapping.col_codigo), costo: nombre(mapping.col_costo), publico: nombre(mapping.col_publico), stock: nombre(mapping.col_stock) };
}

// Saca los productos de las filas con las columnas elegidas
function extraerFilas(filas, mapping) {
  const salida = [];
  const ignoradas = [];
  let ultimoNombre = '', ultimaDesc = '';
  for (let i = mapping.fila_inicio; i < filas.length; i++) {
    const r = filas[i];
    const crudo = r[mapping.col_nombre];
    const partes = String(crudo ?? '').split(/[\r\n]+/).map((p) => p.trim()).filter(Boolean);
    let nombre = limpiarTexto(partes[0] || '');
    let descripcion = partes.length > 1 ? limpiarTexto(partes.slice(1).join(' ')) : '';
    const costo = mapping.col_costo !== null ? leerNumero(r[mapping.col_costo]) : null;
    const publico = mapping.col_publico !== null ? leerNumero(r[mapping.col_publico]) : null;
    const stock = mapping.col_stock !== null ? leerEntero(r[mapping.col_stock]) : null;
    const codigo = mapping.col_codigo !== null ? limpiarTexto(r[mapping.col_codigo]) : '';
    if (!costo && !publico) {
      if (nombre) ignoradas.push({ fila: i + 1, nombre, motivo: 'sin precio' });
      continue;
    }
    let heredado = false;
    if (!nombre || nombre.length < 2) {
      if (!ultimoNombre) { ignoradas.push({ fila: i + 1, nombre: '', motivo: 'sin nombre' }); continue; }
      nombre = ultimoNombre; descripcion = ultimaDesc; heredado = true;
    } else { ultimoNombre = nombre; ultimaDesc = descripcion; }
    salida.push({ fila: i + 1, codigo, nombre, descripcion, costo: costo || null, publico: publico || null, stock, heredado });
  }
  return { filas: salida, ignoradas };
}

// ── Comparación con el catálogo ─────────────────────────────────────────────
const CAMPOS_PRODUCTO = 'id,proveedor,codigo,nombre,descripcion,precio_costo,precio_publico,precio_venta,stock,tiendanube_product_id,imagenes';

// existentes: productos de ese proveedor. opciones.stock: si se actualiza el stock con la lista.
function comparar(filas, existentes, opciones = {}) {
  const porCodigo = new Map(), porNombre = new Map();
  const add = (m, k, p) => { if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(p); };
  const tri = new Map();
  for (const p of existentes) {
    add(porCodigo, normCodigo(p.codigo), p);
    add(porNombre, normNombre(p.nombre), p);
    tri.set(p.id, trigramas(p.nombre));
  }
  const usados = new Map();      // producto_id → número de item que ya lo tomó
  const vistosEnLista = new Map(); // clave → item anterior de la lista
  const resumen = (p, sim) => ({ id: p.id, nombre: p.nombre, codigo: p.codigo || '', precio_venta: p.precio_venta, precio_costo: p.precio_costo, ...(sim !== undefined ? { parecido: Math.round(sim * 100) } : {}) });

  const items = filas.map((f, idx) => {
    const item = { i: idx, fila: f.fila, datos: { codigo: f.codigo, nombre: f.nombre, descripcion: f.descripcion, costo: f.costo, publico: f.publico, stock: f.stock }, avisos: [] };
    const cod = normCodigo(f.codigo), nom = normNombre(f.nombre);

    // Repetido dentro de la misma lista
    const claveLista = cod ? `c:${cod}` : `n:${nom}`;
    const anterior = vistosEnLista.get(claveLista);
    if (anterior) {
      const mismoPrecio = anterior.datos.costo === f.costo && anterior.datos.publico === f.publico;
      if (mismoPrecio) return { ...item, accion: 'repetida', avisos: [`Repite la fila ${anterior.fila}`] };
      item.accion = 'dudoso';
      item.motivo = `Aparece dos veces en la lista con precios distintos (también en la fila ${anterior.fila})${f.heredado ? '. La fila no tenía nombre y tomó el de arriba' : ''}`;
      item.candidatos = [];
      return item;
    }
    vistosEnLista.set(claveLista, item);

    let encontrado = null, motivo = null, candidatos = null;
    if (cod && porCodigo.has(cod)) {
      const c = porCodigo.get(cod);
      if (c.length === 1) { encontrado = c[0]; motivo = 'codigo'; }
      else { candidatos = c; motivo = 'Hay más de un producto cargado con este código'; }
    }
    if (!encontrado && !candidatos && porNombre.has(nom)) {
      const c = porNombre.get(nom);
      const otroCodigo = (p) => cod && normCodigo(p.codigo) && normCodigo(p.codigo) !== cod;
      if (c.length === 1 && !otroCodigo(c[0])) { encontrado = c[0]; motivo = 'nombre'; }
      else if (c.length === 1) { candidatos = c; motivo = `Mismo nombre que uno cargado, pero con otro código (${c[0].codigo})`; }
      else { candidatos = c; motivo = 'Hay más de un producto cargado con este nombre'; }
    }
    if (!encontrado && !candidatos) {
      const t = trigramas(f.nombre);
      const parecidos = existentes
        .map((p) => ({ p, sim: parecido(t, tri.get(p.id)) }))
        .filter((x) => x.sim >= SIMILITUD_DUDOSO && !(cod && normCodigo(x.p.codigo) && normCodigo(x.p.codigo) !== cod) && !numerosDistintos(f.nombre, x.p.nombre))
        .sort((a, b) => b.sim - a.sim).slice(0, 3);
      if (parecidos.length) {
        item.accion = 'dudoso';
        item.motivo = '¿Es el mismo producto que uno ya cargado?';
        item.candidatos = parecidos.map((x) => resumen(x.p, x.sim));
        return item;
      }
      item.accion = 'nuevo';
      if (!f.publico) item.avisos.push('La lista no trae precio público: escribilo para cargarlo');
      if (f.heredado) item.avisos.push('La fila no tenía nombre y tomó el de la fila de arriba');
      return item;
    }
    if (candidatos) {
      item.accion = 'dudoso';
      item.motivo = motivo;
      item.candidatos = candidatos.slice(0, 5).map((p) => resumen(p));
      return item;
    }
    if (usados.has(encontrado.id)) {
      item.accion = 'dudoso';
      item.motivo = `Otra fila de la lista (la ${filas[usados.get(encontrado.id)].fila}) ya corresponde a "${encontrado.nombre}"`;
      item.candidatos = [resumen(encontrado)];
      return item;
    }
    usados.set(encontrado.id, idx);
    return { ...item, ...cambiosDe(encontrado, f, opciones), producto_id: encontrado.id, por: motivo };
  });
  return items;
}

// Qué cambia en un producto ya cargado
function cambiosDe(p, f, opciones = {}) {
  const campos = {}, antes = {}, avisos = [];
  const distinto = (a, b) => (a === null || a === undefined || a === '' ? b !== null && b !== undefined : Math.abs(Number(a) - Number(b)) > 0.009);
  if (f.costo !== null && f.costo !== undefined && distinto(p.precio_costo, f.costo)) { campos.precio_costo = f.costo; antes.precio_costo = p.precio_costo; }
  if (f.publico) {
    if (distinto(p.precio_publico, f.publico)) { campos.precio_publico = f.publico; antes.precio_publico = p.precio_publico; }
    if (distinto(p.precio_venta, f.publico)) {
      campos.precio_venta = f.publico; antes.precio_venta = p.precio_venta;
      if (p.precio_venta && p.precio_publico && distinto(p.precio_venta, p.precio_publico)) {
        avisos.push(`Tenía un precio de venta propio (${pesos(p.precio_venta)}), distinto del de la lista anterior (${pesos(p.precio_publico)})`);
      }
    }
  } else {
    avisos.push('La lista no trae precio público: queda el precio de venta que tenía, o escribí uno');
  }
  if (f.descripcion && !limpiarTexto(p.descripcion)) { campos.descripcion = f.descripcion; antes.descripcion = p.descripcion ?? null; }
  if (opciones.stock && f.stock !== null && f.stock !== undefined && Number(p.stock) !== f.stock) { campos.stock = f.stock; antes.stock = p.stock; }
  const varVenta = 'precio_venta' in campos ? variacion(antes.precio_venta, campos.precio_venta) : null;
  const varCosto = 'precio_costo' in campos ? variacion(antes.precio_costo, campos.precio_costo) : null;
  const grande = [varVenta, varCosto].some((v) => v !== null && Math.abs(v) > LIMITE_GRANDE);
  if (grande) avisos.push('Cambia más de 30%: revisá que el precio esté bien leído');
  const venta = campos.precio_venta ?? p.precio_venta, costo = campos.precio_costo ?? p.precio_costo;
  if (venta && costo && Number(venta) < Number(costo)) avisos.push('El precio de venta queda por debajo del costo');
  return {
    accion: Object.keys(campos).length ? 'actualizar' : 'sin_cambios',
    campos, antes, avisos, grande,
    variacion: varVenta !== null ? Math.round(varVenta * 1000) / 10 : null,
    actual: { nombre: p.nombre, codigo: p.codigo || '', precio_venta: p.precio_venta, precio_costo: p.precio_costo, stock: p.stock },
  };
}

// Compara valores de la base (los números llegan como texto, "305.00") con los que se guardaron
function mismoValor(a, b) {
  const n = (v) => (v === null || v === undefined || v === '' ? '' : Number.isFinite(Number(v)) ? String(Number(v)) : String(v));
  return n(a) === n(b);
}

function pesos(n) { return n === null || n === undefined ? '(vacío)' : '$' + Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 }); }

function contar(items) {
  const c = { nuevos: 0, nuevos_sin_precio: 0, actualizar: 0, precio: 0, grandes: 0, dudosos: 0, sin_cambios: 0, repetidas: 0, sin_publico: 0 };
  for (const it of items) {
    if (it.accion === 'nuevo') { c.nuevos++; if (!it.datos.publico) c.nuevos_sin_precio++; }
    if (it.accion === 'actualizar') { c.actualizar++; if ('precio_venta' in it.campos || 'precio_costo' in it.campos) c.precio++; if (it.grande) c.grandes++; }
    if (it.accion === 'dudoso') c.dudosos++;
    if (it.accion === 'sin_cambios') c.sin_cambios++;
    if (it.accion === 'repetida') c.repetidas++;
    if ((it.accion === 'actualizar' || it.accion === 'sin_cambios') && !it.datos.publico) c.sin_publico++;
  }
  return c;
}

// Arma lo que se va a guardar a partir de las elecciones de la pantalla.
// elecciones: { [i]: { incluir: bool, como: 'mismo'|'nuevo'|'saltear', producto_id, precio } }
// Devuelve { nuevos: [datos], cambios: [{ producto_id, campos }] , errores: [] }
function planDesdeElecciones(items, elecciones = {}) {
  const nuevos = [], cambios = [], errores = [];
  const tomados = new Set();
  for (const it of items) {
    const e = elecciones[it.i] || {};
    const precioEscrito = e.precio !== undefined && e.precio !== null && e.precio !== '' ? leerNumero(e.precio) : null;
    if (e.precio !== undefined && e.precio !== null && e.precio !== '' && !precioEscrito) { errores.push(`Fila ${it.fila}: el precio escrito no es un número`); continue; }
    if (it.accion === 'nuevo') {
      if (e.incluir === false) continue;
      const publico = it.datos.publico || precioEscrito;
      if (!publico) continue; // sin precio no se carga
      nuevos.push({ ...it.datos, publico, precio_a_mano: !it.datos.publico });
    } else if (it.accion === 'actualizar' || it.accion === 'sin_cambios') {
      if (e.incluir === false) continue;
      const campos = { ...(it.campos || {}) };
      if (precioEscrito && !it.datos.publico) campos.precio_venta = precioEscrito;
      if (!Object.keys(campos).length) continue;
      if (tomados.has(it.producto_id)) continue;
      tomados.add(it.producto_id);
      cambios.push({ producto_id: it.producto_id, campos, fila: it.fila });
    } else if (it.accion === 'dudoso') {
      if (e.como === 'nuevo') {
        const publico = it.datos.publico || precioEscrito;
        if (!publico) { errores.push(`Fila ${it.fila}: para cargarlo como nuevo falta el precio público`); continue; }
        nuevos.push({ ...it.datos, publico, precio_a_mano: !it.datos.publico });
      } else if (e.como === 'mismo') {
        const cand = (it.candidatos || []).find((c) => c.id === e.producto_id);
        if (!cand) { errores.push(`Fila ${it.fila}: elegí con cuál producto es el mismo`); continue; }
        if (tomados.has(cand.id)) { errores.push(`Fila ${it.fila}: "${cand.nombre}" ya se actualiza con otra fila`); continue; }
        tomados.add(cand.id);
        cambios.push({ producto_id: cand.id, desde_dudoso: true, datos: it.datos, precio_a_mano: precioEscrito, fila: it.fila });
      }
    }
  }
  return { nuevos, cambios, errores };
}

module.exports = function registrarListas(app, sb, { puerto, llamarClaude, XLSX } = {}) {
  const subida = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024 } });
  const ok = (res, data) => res.json({ ok: true, ...data });
  const err = (res, msg, status = 500) => res.status(status).json({ ok: false, error: msg });
  const persona = (req) => String(req.body?.persona || '').slice(0, 60) || null;

  const requiereClave = (req, res, next) => {
    const clave = process.env.IG_ADMIN_KEY;
    if (!clave) return err(res, 'Falta configurar IG_ADMIN_KEY en el servidor', 503);
    const a = Buffer.from(String(req.get('x-admin-key') || '')), b = Buffer.from(clave);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return err(res, 'Clave inválida', 401);
    next();
  };

  // Llamada a otra ruta de este servidor (para el stock, que además se manda a Tienda Nube)
  async function interno(metodo, ruta, body) {
    const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, {
      method: metodo, headers: { 'x-admin-key': process.env.IG_ADMIN_KEY || '', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || `Error ${r.status} en ${ruta}`);
    return data;
  }

  async function productosDe(proveedor) {
    const todos = await sb('GET', 'proveedores', { select: CAMPOS_PRODUCTO, limit: 20000 }) || [];
    const clave = normProveedor(proveedor);
    return todos.filter((p) => normProveedor(p.proveedor) === clave);
  }

  async function buscarCarga(id) {
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
    const c = (await sb('GET', 'pendientes', { filter: `id=eq.${id}&tipo=eq.carga_lista` }))?.[0];
    return c || null;
  }
  async function actualizarCarga(id, cambios) {
    await sb('PATCH', `pendientes?id=eq.${id}`, { body: { ...cambios, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
  }
  // Toma la carga para trabajar sobre ella solo si sigue en el estado esperado (evita confirmar dos veces)
  async function tomar(id, desde, hacia) {
    const r = await sb('PATCH', `pendientes?id=eq.${id}&estado=eq.${desde}`, { body: { estado: hacia, updated_at: new Date().toISOString() }, prefer: 'return=representation' });
    return Array.isArray(r) && r.length === 1;
  }

  function paraMostrar(c) {
    return {
      id: c.id, estado: c.estado, titulo: c.titulo, creado: c.created_at, resuelto_por: c.resuelto_por, resuelto_at: c.resuelto_at,
      respuesta: c.respuesta, error: c.error, ...(c.ref || {}), items: c.cambio?.items || [], ignoradas: c.cambio?.ignoradas || [],
    };
  }

  // ── Vista previa ──
  app.post('/listas/vista-previa', requiereClave, (req, res, next) => {
    subida.single('file')(req, res, (e) => {
      if (!e) return next();
      if (e.code === 'LIMIT_FILE_SIZE') return err(res, 'El archivo es demasiado grande (máximo 40 MB).', 400);
      return err(res, 'No pude recibir el archivo: ' + e.message, 400);
    });
  }, async (req, res) => {
    try {
      if (!req.file) return err(res, 'Falta el archivo de la lista', 400);
      const proveedorPedido = limpiarTexto(req.body?.proveedor);
      if (!proveedorPedido) return err(res, 'Falta el nombre del proveedor', 400);
      if (!/\.(xlsx|xls|xlsm|csv|ods)$/i.test(req.file.originalname || '')) return err(res, 'Por ahora el Asistente lee listas en Excel (xlsx, xls o csv). Las listas en PDF o foto vienen en la próxima etapa.', 400);
      const conStock = String(req.body?.stock || '') === 'si';

      let workbook;
      try { workbook = XLSX.read(req.file.buffer, { type: 'buffer' }); }
      catch { return err(res, 'No pude abrir el archivo. ¿Es un Excel?', 400); }
      const { filas, hoja } = elegirHoja(XLSX, workbook);
      if (!filas.length) return err(res, 'El archivo está vacío', 400);

      let mapping;
      try { mapping = interpretarMapping(await llamarClaude(armarPrompt(filas), { maxTokens: 500 })); }
      catch (e) { return err(res, 'No pude entender las columnas de la lista: ' + e.message); }

      const { filas: productos, ignoradas } = extraerFilas(filas, mapping);
      if (!productos.length) return err(res, 'No encontré productos con precio en la lista. Revisá que sea la hoja correcta.', 400);

      // Proveedor: si ya existe con otra forma de escribirlo ("planz" / "Plan Z"), se usa el que tiene más productos
      const existentes = await productosDe(proveedorPedido);
      const formas = {};
      for (const p of existentes) formas[p.proveedor] = (formas[p.proveedor] || 0) + 1;
      const proveedor = Object.entries(formas).sort((a, b) => b[1] - a[1])[0]?.[0] || proveedorPedido;

      const items = comparar(productos, existentes, { stock: conStock && mapping.col_stock !== null });
      const cuenta = contar(items);

      // Se descartan vistas previas viejas sin confirmar de este proveedor
      await sb('PATCH', `pendientes?tipo=eq.carga_lista&estado=eq.borrador&ref->>proveedor=eq.${encodeURIComponent(proveedor)}`, { body: { estado: 'descartado', updated_at: new Date().toISOString() }, prefer: 'return=minimal' });

      const titulo = `Lista de ${proveedor}: ${cuenta.nuevos} nuevos, ${cuenta.precio} cambian de precio`;
      const fila = {
        tipo: 'carga_lista', origen: 'asistente', estado: 'borrador', titulo: titulo.slice(0, 200),
        detalle: `Archivo ${limpiarTexto(req.file.originalname).slice(0, 120)}, hoja ${hoja}. ${productos.length} productos leídos.`,
        ref: {
          proveedor, proveedor_nuevo: !existentes.length, archivo: limpiarTexto(req.file.originalname).slice(0, 200), hoja,
          mapping, columnas: nombresColumnas(filas, mapping), con_stock: conStock && mapping.col_stock !== null,
          stock_en_lista: mapping.col_stock !== null, cuenta, leidos: productos.length, subido_por: persona(req),
        },
        cambio: { items, ignoradas: ignoradas.slice(0, 200) },
      };
      const creado = await sb('POST', 'pendientes', { body: fila, prefer: 'return=representation' });
      ok(res, { carga: paraMostrar(creado[0]) });
    } catch (e) { err(res, 'No pude preparar la vista previa: ' + e.message); }
  });

  app.get('/listas', requiereClave, async (_, res) => {
    try {
      const d = await sb('GET', 'pendientes', {
        select: 'id,estado,titulo,created_at,resuelto_por,resuelto_at,respuesta,error,ref',
        filter: 'tipo=eq.carga_lista&estado=in.(aplicado,deshecho,error)', order: 'resuelto_at.desc.nullslast', limit: 10,
      }) || [];
      ok(res, { cargas: d.map((c) => ({ id: c.id, estado: c.estado, titulo: c.titulo, proveedor: c.ref?.proveedor, resuelto_por: c.resuelto_por, resuelto_at: c.resuelto_at, respuesta: c.respuesta, error: c.error })) });
    } catch (e) { err(res, e.message); }
  });

  app.get('/listas/:id', requiereClave, async (req, res) => {
    try {
      const c = await buscarCarga(req.params.id);
      if (!c) return err(res, 'No encontré esa carga', 404);
      ok(res, { carga: paraMostrar(c) });
    } catch (e) { err(res, e.message); }
  });

  app.post('/listas/:id/descartar', requiereClave, async (req, res) => {
    try {
      const c = await buscarCarga(req.params.id);
      if (!c) return err(res, 'No encontré esa carga', 404);
      if (c.estado !== 'borrador') return err(res, 'Esta carga ya no es una vista previa', 409);
      await actualizarCarga(c.id, { estado: 'descartado', resuelto_por: persona(req), resuelto_at: new Date().toISOString() });
      ok(res, { estado: 'descartado' });
    } catch (e) { err(res, e.message); }
  });

  // ── Confirmar ──
  app.post('/listas/:id/confirmar', requiereClave, async (req, res) => {
    const quien = persona(req);
    let c;
    try {
      c = await buscarCarga(req.params.id);
      if (!c) return err(res, 'No encontré esa carga', 404);
      if (c.estado !== 'borrador') return err(res, c.estado === 'aplicado' ? 'Esta lista ya se guardó' : 'Esta vista previa ya no está disponible', 409);
      if (Date.now() - new Date(c.created_at) > BORRADOR_VALIDO_HORAS * 3600e3) return err(res, 'Esta vista previa es de hace más de dos días. Volvé a subir la lista para ver los datos de hoy.', 409);
      const items = c.cambio?.items || [];
      const plan = planDesdeElecciones(items, req.body?.elecciones || {});
      if (plan.errores.length) return err(res, plan.errores.slice(0, 3).join('. '), 400);
      if (!plan.nuevos.length && !plan.cambios.length) return err(res, 'No hay nada elegido para guardar', 400);
      if (!(await tomar(c.id, 'borrador', 'guardando'))) return err(res, 'Esta lista ya se está guardando', 409);
    } catch (e) { return err(res, e.message); }

    const ref = c.ref || {};
    const registro = { productos: {}, creados: [], despues: {} };
    const ahora = () => new Date().toISOString();
    let error = null;
    try {
      const plan = planDesdeElecciones(c.cambio.items, req.body?.elecciones || {});
      const ids = plan.cambios.map((x) => x.producto_id);
      const actuales = {};
      for (let i = 0; i < ids.length; i += 150) {
        const lote = ids.slice(i, i + 150);
        const d = await sb('GET', 'proveedores', { select: CAMPOS_PRODUCTO, filter: `id=in.(${lote.map((x) => `"${String(x).replace(/"/g, '')}"`).join(',')})`, limit: lote.length }) || [];
        d.forEach((p) => { actuales[p.id] = p; });
      }

      // 1. Cambios en productos que ya existen (se recalculan contra cómo está el producto ahora)
      const logPrecios = [];
      const conStock = [];
      for (const x of plan.cambios) {
        const p = actuales[x.producto_id];
        if (!p) continue; // lo borraron entre la vista previa y la confirmación
        let campos = x.campos;
        if (x.desde_dudoso) campos = cambiosDe(p, x.datos, { stock: ref.con_stock }).campos;
        if (x.precio_a_mano) campos = { ...campos, precio_venta: x.precio_a_mano };
        const { stock, ...resto } = campos;
        if (!Object.keys(campos).length) continue;
        registro.productos[p.id] = Object.fromEntries(Object.keys(campos).map((k) => [k, p[k] ?? null]));
        registro.despues[p.id] = campos;
        if (Object.keys(resto).length) {
          await sb('PATCH', `proveedores?id=eq.${encodeURIComponent(p.id)}`, { body: { ...resto, updated_at: ahora() }, prefer: 'return=minimal' });
          if ('precio_venta' in resto && Number(resto.precio_venta) !== Number(p.precio_venta)) {
            logPrecios.push({ producto_id: p.id, nombre: p.nombre, precio_anterior: p.precio_venta, precio_nuevo: resto.precio_venta, usuario: quien || 'lista' });
          }
        }
        if (stock !== undefined) conStock.push({ id: p.id, stock });
      }
      for (let i = 0; i < logPrecios.length; i += 100) await sb('POST', 'precio_log', { body: logPrecios.slice(i, i + 100), prefer: 'return=minimal' });
      // El stock va por la ruta de la app, que además lo manda a Tienda Nube
      for (const s of conStock) await interno('PATCH', `/proveedores/${encodeURIComponent(s.id)}`, { stock: s.stock });

      // 2. Productos nuevos
      const filasNuevas = plan.nuevos.map((d) => ({
        id: `PROV-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
        proveedor: ref.proveedor, codigo: d.codigo || '', nombre: d.nombre, descripcion: d.descripcion || '',
        precio_costo: d.costo, precio_publico: d.precio_a_mano ? null : d.publico, precio_venta: d.publico,
        stock: ref.con_stock && d.stock !== null && d.stock !== undefined ? d.stock : null,
        categoria: '', validado: false, manual: false, updated_at: ahora(),
      }));
      for (let i = 0; i < filasNuevas.length; i += 100) {
        const lote = filasNuevas.slice(i, i + 100);
        await sb('POST', 'proveedores', { body: lote, prefer: 'return=minimal' });
        registro.creados.push(...lote.map((x) => x.id));
      }
    } catch (e) { error = e.message; }

    const nCambios = Object.keys(registro.productos).length, nNuevos = registro.creados.length;
    const respuesta = `${nNuevos} productos nuevos y ${nCambios} actualizados`;
    await actualizarCarga(c.id, {
      estado: error ? 'error' : 'aplicado', valor_actual: registro, respuesta, resuelto_por: quien, resuelto_at: ahora(),
      error: error ? `Se cortó a mitad de camino: ${error}. Lo que se guardó se puede deshacer.` : null,
      titulo: `Lista de ${ref.proveedor}: ${respuesta}`.slice(0, 200),
    }).catch((e) => console.error('[listas] no pude registrar la carga', c.id, e.message));
    if (error) return err(res, `Se guardó una parte (${respuesta}) y después falló: ${error}. Desde el historial se puede deshacer lo guardado.`);
    ok(res, { estado: 'aplicado', nuevos: nNuevos, actualizados: nCambios });
  });

  // ── Deshacer la carga entera ──
  async function deshacer(id, quien) {
    const c = await buscarCarga(id);
    if (!c) return { status: 404, error: 'No encontré esa carga' };
    if (!['aplicado', 'error'].includes(c.estado) || !c.valor_actual) return { status: 409, error: 'Esta carga no se puede deshacer' };
    if (!(await tomar(c.id, c.estado, 'deshaciendo'))) return { status: 409, error: 'Esta carga ya se está deshaciendo' };
    const reg = c.valor_actual;
    const noVueltos = [], noBorrados = [];
    let vueltos = 0, borrados = 0;
    try {
      const ids = [...Object.keys(reg.productos || {}), ...(reg.creados || [])];
      const actuales = {};
      for (let i = 0; i < ids.length; i += 150) {
        const lote = ids.slice(i, i + 150);
        const d = await sb('GET', 'proveedores', { select: CAMPOS_PRODUCTO, filter: `id=in.(${lote.map((x) => `"${String(x).replace(/"/g, '')}"`).join(',')})`, limit: lote.length }) || [];
        d.forEach((p) => { actuales[p.id] = p; });
      }
      const logPrecios = [];
      for (const [pid, antes] of Object.entries(reg.productos || {})) {
        const p = actuales[pid];
        if (!p) continue;
        const despues = reg.despues?.[pid] || {};
        // Solo se vuelve atrás lo que sigue como lo dejó la carga (si alguien lo cambió después, se respeta)
        const volver = {};
        for (const [k, v] of Object.entries(antes)) {
          if (k in despues && mismoValor(p[k], despues[k])) volver[k] = v;
        }
        if (!Object.keys(volver).length) { noVueltos.push(p.nombre); continue; }
        const { stock, ...resto } = volver;
        if (Object.keys(resto).length) await sb('PATCH', `proveedores?id=eq.${encodeURIComponent(pid)}`, { body: { ...resto, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
        if ('precio_venta' in resto) logPrecios.push({ producto_id: pid, nombre: p.nombre, precio_anterior: p.precio_venta, precio_nuevo: resto.precio_venta, usuario: quien || 'deshacer' });
        if (stock !== undefined && stock !== null) await interno('PATCH', `/proveedores/${encodeURIComponent(pid)}`, { stock });
        if (Object.keys(volver).length < Object.keys(antes).length) noVueltos.push(p.nombre);
        vueltos++;
      }
      for (let i = 0; i < logPrecios.length; i += 100) await sb('POST', 'precio_log', { body: logPrecios.slice(i, i + 100), prefer: 'return=minimal' });

      // Productos que creó la carga: se borran solo si nadie los usó todavía
      const creados = (reg.creados || []).filter((x) => actuales[x]);
      const conVentas = new Set();
      if (creados.length) {
        const desde = new Date(new Date(c.resuelto_at || c.created_at) - 864e5).toISOString();
        const ventas = await sb('GET', 'ventas', { select: 'items', filter: `fecha=gte.${desde}`, limit: 5000 }) || [];
        for (const v of ventas) for (const it of v.items || []) if (it?.producto_id) conVentas.add(it.producto_id);
      }
      for (const pid of creados) {
        const p = actuales[pid];
        const usado = conVentas.has(pid) || p.tiendanube_product_id || (Number(p.stock) > 0 && !(c.ref?.con_stock)) || (Array.isArray(p.imagenes) && p.imagenes.length);
        if (usado) { noBorrados.push(p.nombre); continue; }
        await sb('DELETE', `proveedores?id=eq.${encodeURIComponent(pid)}`);
        borrados++;
      }
    } catch (e) {
      await actualizarCarga(c.id, { estado: c.estado, error: `No se pudo deshacer del todo: ${e.message}` }).catch(() => {});
      return { status: 500, error: `No se pudo deshacer del todo: ${e.message}` };
    }
    const n = (k, uno, varios) => `${k} ${k === 1 ? uno : varios}`;
    const partes = [n(vueltos, 'producto volvió a como estaba', 'productos volvieron a como estaban'), n(borrados, 'nuevo se sacó', 'nuevos se sacaron')];
    if (noBorrados.length) partes.push(`${n(noBorrados.length, 'nuevo quedó', 'nuevos quedaron')} porque ya tiene venta, foto, stock o está en Tienda Nube`);
    if (noVueltos.length) partes.push(`en ${n(noVueltos.length, 'producto se respetó un cambio', 'productos se respetaron cambios')} hecho después de la carga`);
    const respuesta = `Deshecho por ${quien || 'alguien'}: ${partes.join(', ')}`;
    await actualizarCarga(c.id, { estado: 'deshecho', respuesta: `${c.respuesta || ''}. ${respuesta}`.slice(0, 2000) });
    return { ok: true, vueltos, borrados, no_borrados: noBorrados, no_vueltos: noVueltos, respuesta };
  }

  app.post('/listas/:id/deshacer', requiereClave, async (req, res) => {
    try {
      const r = await deshacer(req.params.id, persona(req));
      if (r.error) return err(res, r.error, r.status);
      ok(res, r);
    } catch (e) { err(res, e.message); }
  });

  return { deshacer };
};

module.exports.leerNumero = leerNumero;
module.exports.comparar = comparar;
module.exports.cambiosDe = cambiosDe;
module.exports.extraerFilas = extraerFilas;
module.exports.interpretarMapping = interpretarMapping;
module.exports.planDesdeElecciones = planDesdeElecciones;
module.exports.contar = contar;
module.exports.normProveedor = normProveedor;
