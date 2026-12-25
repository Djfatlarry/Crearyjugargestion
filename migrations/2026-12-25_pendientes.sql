-- Pestaña "Pendientes": avisos y propuestas que el agente o los controles del servidor
-- dejan para que María Elena, Carlos o Pablo respondan con Sí / No / Después.
-- El servidor entra con la clave de servicio, así que la tabla queda con RLS prendido y sin políticas
-- (nadie más que el servidor puede leerla ni escribirla).

create table if not exists public.pendientes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- costos_fijos | tiendanube_vinculo | venta_doble | foto | cambio_producto | pregunta | aviso
  tipo text not null,
  titulo text not null,
  detalle text,
  origen text not null default 'control',          -- control (chequeos del servidor) | agente
  clave_unica text,                                -- para no repetir el mismo aviso

  producto_id text,                                -- proveedores.id, si el aviso es de un producto
  imagen_url text,
  cambio jsonb,                                    -- solo cambio_producto: {"campos": {"precio_venta": 12500}}
  valor_actual jsonb,                              -- cómo estaba antes de aplicar (para deshacer)
  ref jsonb,                                       -- datos extra (id del vínculo de Tienda Nube, ids de ventas, mes)

  -- pendiente | pospuesto | aplicado | resuelto | rechazado | error | deshecho
  estado text not null default 'pendiente',
  posponer_hasta timestamptz,
  respuesta text,
  resuelto_por text,
  resuelto_at timestamptz,
  error text
);

-- Un mismo aviso no puede estar abierto dos veces
create unique index if not exists pendientes_clave_abierta
  on public.pendientes (clave_unica)
  where estado in ('pendiente', 'pospuesto');

create index if not exists pendientes_estado_idx on public.pendientes (estado, created_at desc);

alter table public.pendientes enable row level security;
