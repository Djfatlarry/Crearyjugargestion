# Pestaña Asistente: subir listas de proveedores

La pestaña **Asistente** llega a la app junto con Pendientes: el servidor sirve `pendientes-tab.js` y `asistente-tab.js` juntos en `/pendientes/tab.js`, así que no hace falta tocar el `index.html` de Netlify.

## Cómo funciona

1. Asistente → **Subir la lista de un proveedor**: se elige el proveedor y el Excel (xlsx, xls o csv).
2. `POST /listas/vista-previa` lee el archivo (Claude detecta las columnas, como antes), lo compara con el catálogo y guarda una vista previa. **No toca el catálogo.**
3. La pantalla muestra: con dudas, cambios de más de 30%, cambios de precio, productos nuevos y los que no traen precio público.
4. **Guardar** (`POST /listas/:id/confirmar`) guarda solo lo tildado. Queda en el Historial de Pendientes con quién confirmó.
5. **Deshacer la carga** (desde el Asistente o el Historial de Pendientes) vuelve todo atrás.

Los botones viejos de *Catálogo proveedores* ("Subir y actualizar" y "Cargar nueva lista") ahora abren esta misma vista previa. La ruta vieja `/proveedores/upload-excel` sigue en el servidor pero la app ya no la usa.

## Reglas

- Precios argentinos: "12.500,50" es 12.500,5; "12.500" es 12.500. Ya no se multiplica por mil.
- Se busca cada fila por código; si no, por nombre exacto (sin acentos ni mayúsculas); si no, por nombre parecido, y en ese caso se pregunta. Nombres con números distintos ("30 pz" y "60 pz") se toman como productos distintos.
- Precio de venta = precio público de la lista. Si la lista no lo trae, no se calcula: queda el que tenía o se escribe a mano. Un producto nuevo sin precio no se carga hasta escribirle uno.
- Si un producto tenía un precio de venta propio, se avisa en la fila.
- Cambios de más de 30% se muestran aparte para revisar.
- El stock solo se toca si se tilda la opción al subir. Va por `PATCH /proveedores/:id`, que lo manda a Tienda Nube.
- Una vista previa vale 48 horas.

## Deshacer

- Vuelve cada campo a su valor de antes, salvo que alguien lo haya cambiado después de la carga (eso se respeta).
- Saca los productos nuevos que creó la carga, salvo los que ya tienen venta, foto, stock o están en Tienda Nube.

## Dónde se guarda

Sin tablas nuevas: cada carga es una fila de `pendientes` con `tipo = 'carga_lista'`.
Estados: `borrador` (vista previa, no aparece en Pendientes), `guardando`, `aplicado`, `error` (se cortó a mitad; se puede deshacer), `deshaciendo`, `deshecho`, `descartado`.
