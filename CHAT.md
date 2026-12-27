# Asistente: solapa Chat

La pestaña **Asistente** tiene dos solapas: **Chat** (se abre primero) y **Acciones** (Subir lista, como antes).
Llega a la app junto con Pendientes (`/pendientes/tab.js`), así que no hace falta tocar el `index.html` de Netlify.

## Qué hace

- Responde preguntas con los datos de la app: ventas de un día o un período (total, medios de pago, más vendidos, unidades de un producto), gastos y pagos a proveedores, datos de un proveedor, productos con poco o nada de stock, lo que espera en Pendientes y precios de un producto.
- Si piden un cambio de un producto (precio, costo, stock, medidas, edades, descripción, categoría, etiquetas), deja una **tarjeta** con Sí / No. Nada cambia hasta el Sí.
- "Subí la lista de…" muestra un botón que abre Subir lista con el proveedor puesto (la vista previa de siempre).
- Puede redactar textos (por ejemplo un mail a un proveedor). No manda nada, no borra nada y no registra ventas ni gastos.

## La tarjeta

Es un pendiente de tipo `cambio_producto` (origen `agente`, `ref.desde = 'chat'`). El Sí de la tarjeta llama a `POST /pendientes/:id/si`, el mismo de la pestaña Pendientes: aplica el cambio por `PATCH /proveedores/:id` (queda en `precio_log` y el stock va a Tienda Nube), guarda quién lo confirmó y se puede deshacer desde el chat o desde el Historial. Si nadie responde en el chat, la tarjeta queda en Pendientes. Con el agente en pausa no se arman tarjetas.

## Rutas (todas con la clave `x-admin-key`)

- `POST /asistente/chat` `{ persona, mensajes: [{ role, content }] }` → `{ texto, acciones }`
- `GET /asistente/tarjetas?ids=…` estado actual de las tarjetas
- `GET /asistente/estado` gasto de IA del mes y el tope

## IA y gasto

- Modelo: Claude Haiku 5.5 (`ASISTENTE_MODELO` para cambiarlo), esfuerzo bajo, hasta 6 idas y vueltas con herramientas por mensaje y los últimos 20 mensajes de la conversación.
- Tope: `ASISTENTE_TOPE_USD` (5 dólares por mes si no se configura). El gasto se anota en `config` (clave `asistente_chat`); pasado el tope, el chat avisa y no llama a la IA hasta el mes siguiente.
- La conversación se guarda en cada dispositivo (`localStorage`), no en el servidor.

## Volver atrás

Revertir el commit del chat en `main` (o volver a desplegar el anterior en Render). No hay cambios de esquema en Supabase.
