# Pestaña Pendientes

Avisos y propuestas para que María Elena, Carlos o Pablo respondan con **Sí / No / Después** desde la app de gestión.

## Qué hay

- `migrations/2026-12-25_pendientes.sql`: tabla `pendientes` (RLS prendido, sin políticas: solo entra el servidor).
- `pendientes.js`: rutas `/pendientes/*` (piden la clave `x-admin-key`, la misma `IG_ADMIN_KEY` del Estudio) y los controles diarios.
- `pendientes-tab.js`: la pestaña. El servidor la sirve en `/pendientes/tab.js`.

## Controles diarios (sin IA)

Corren una vez por día después de las 20:30 (hora de Buenos Aires), o cuando alguien abre la pestaña si el servidor estuvo dormido:

1. Costos fijos del mes anterior sin cargar.
2. Vínculos con Tienda Nube por confirmar (máximo 5 abiertos a la vez).
3. Ventas que parecen cargadas dos veces en los últimos 7 días (mismo total, medio y productos, con menos de 3 minutos de diferencia).
4. Productos con stock, sin foto y sin publicar (10 por semana).

Los productos que ya no se trabajan no entran en los controles. En los vínculos hay una sola tarjeta abierta por producto y no se pregunta por un producto que ya está vinculado a esa misma publicación.

Un aviso ya respondido no vuelve a aparecer por 30 días.

## Qué hace cada "Sí"

- **Cambio de producto** (lo propone el agente): aplica solo precio, costo, stock, medidas, edades, descripción, categoría o etiquetas, por `PATCH /proveedores/:id`. Queda en `precio_log` y el stock se manda a Tienda Nube. Se puede deshacer desde Historial.
- **Tienda Nube**: confirma o rechaza el vínculo con las rutas de reconciliación que ya existían.
- **Foto**: sube la foto con la ruta de fotos que ya existía.
- **Preguntas y avisos**: queda registrada la respuesta, quién y cuándo.
- **Ya no se trabaja** (propuesta del asistente): marca el producto como discontinuado y, si la casilla queda tildada, oculta su publicación en Tienda Nube.

## Respuestas propias de cada tarjeta

Además de Sí / No / Después:

- **Vínculo con Tienda Nube**: "Es otro producto" y "No está en Tienda Nube" (rechazan el vínculo y queda anotada la respuesta).
- **Ya no se trabaja** (tarjetas de un producto: vínculo, foto, cambio de producto, preguntas y avisos con producto): se confirma en la misma tarjeta. El producto queda con `discontinuado = true`: deja de aparecer en los controles, en el emparejamiento con Tienda Nube y en "stock bajo" del chat, y el servidor no lo vuelve a mostrar solo en Tienda Nube aunque tenga stock. Si la casilla queda tildada, se ocultan (no se borran) su publicación y, en un vínculo, la publicación de la tarjeta. Se cierran las otras tarjetas abiertas del producto. En Historial queda "Ya no se trabaja: …" con el botón **Se vuelve a trabajar**, que lo desmarca y vuelve a mostrar solo lo que se ocultó en ese paso.
- **Otra cosa…**: texto libre (`POST /pendientes/:id/otra`). Lo lee el asistente (Haiku, mismo tope mensual que el chat). Si pide un cambio con valor concreto o dice que el producto ya no se trabaja, deja una tarjeta nueva para confirmar; si no contesta la tarjeta ("lo veo con Carlos"), queda como nota y la tarjeta sigue abierta; si no, la tarjeta se cierra con el texto en Historial. Si la IA no está disponible, el texto queda como nota y la tarjeta sigue abierta.

Necesita la migración `migrations/2026-12-29_discontinuado.sql`.

Desde la pestaña no se borra nada. Hay un botón para pausar al agente (frena los controles y las propuestas nuevas).

## Cómo deja propuestas el agente

```
POST /pendientes
x-admin-key: <IG_ADMIN_KEY>
{ "tipo": "cambio_producto", "titulo": "Lista nueva de Plan Z: precio nuevo",
  "producto_id": "PROV-01904", "cambio": { "campos": { "precio_venta": 81500 } },
  "clave_unica": "planz-2027-01:PROV-01904" }
```

`tipo` puede ser `cambio_producto`, `discontinuar` (con `producto_id`), `pregunta` o `aviso`. Si el agente está en pausa, responde 423.

## Cómo se publica

1. Aplicar `migrations/2026-12-25_pendientes.sql` en Supabase.
2. Hacer merge de la rama a `main` (Render despliega solo).
3. En el `index.html` de Netlify (sitio crearyjugar), agregar antes de `</body>`:
   ```html
   <script src="https://crearyjugargestion.onrender.com/pendientes/tab.js"></script>
   ```
   y volver a subirlo.
4. La primera vez, cada uno elige quién es y escribe la clave del Estudio.
