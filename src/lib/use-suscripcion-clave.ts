import { useEffect, useEffectEvent, useState } from 'react';
import type { EstadoCarga } from './use-carga';
import type { Suscribir } from './use-suscripcion';

/**
 * Como `useSuscripcion`, pero con `clave` (describe los parámetros: p. ej. `alerta:${id}`) y la misma forma de
 * retorno que `useCarga`. Sirve para algo que se pedía una sola vez y ahora debe actualizarse solo.
 *
 * - Al cambiar `clave` se cancela la suscripción anterior, se vuelve a `cargando` y se descartan los datos
 *   (y los avisos tardíos) de la anterior, para no mostrar por un instante lo de otro recurso.
 * - `recargar` cancela y vuelve a suscribirse (útil tras un error, que termina la suscripción).
 * - `suscribir` puede cambiar de identidad sin volver a suscribirse: solo cuenta `clave`.
 */
export function useSuscripcionClave<T>(suscribir: Suscribir<T>, clave: string): EstadoCarga<T> {
  const [reintento, setReintento] = useState(0);
  const [res, setRes] = useState<{ clave: string; datos: T | null; error: Error | null } | null>(null);
  const claveActual = `${clave}#${reintento}`;
  const iniciar = useEffectEvent(suscribir);

  useEffect(
    () =>
      iniciar(
        (datos) => setRes({ clave: claveActual, datos, error: null }),
        // Un error no borra lo ya mostrado de esta misma consulta.
        (error) => setRes((s) => ({ clave: claveActual, datos: s?.clave === claveActual ? s.datos : null, error })),
      ),
    [claveActual],
  );

  const actual = res?.clave === claveActual ? res : null;
  return {
    datos: actual?.datos ?? null,
    error: actual?.error ?? null,
    cargando: actual === null,
    recargar: () => setReintento((n) => n + 1),
  };
}
