-- "Ya no se trabaja" desde la pestaña Pendientes: el producto queda marcado como discontinuado.
-- Deja de aparecer en los controles (fotos, vínculos con Tienda Nube) y el servidor no lo vuelve a
-- mostrar solo en Tienda Nube aunque tenga stock. Se desmarca con "Se vuelve a trabajar" en Historial.
alter table public.proveedores
  add column if not exists discontinuado boolean not null default false,
  add column if not exists discontinuado_at timestamptz;

-- Para volver atrás (primero volver el servidor a la versión anterior):
--   alter table public.proveedores drop column if exists discontinuado, drop column if exists discontinuado_at;
