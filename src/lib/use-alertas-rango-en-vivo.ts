import { useEffect, useEffectEvent, useState } from 'react';
import type { Alerta } from '@/core/domain/alerta';
import { useDeps } from './deps-context';
import type { EstadoCarga } from './use-carga';

export interface ConsultaRangoEnVivo {
  /** Identifica el rango (p. ej. "30d" o "2026-11-01|2026-11-10"): al cambiar, se vuelve a suscribir. */
  clave: string;
  /**
   * Se evalúa al suscribirse, así "hoy" y "últimos N días" se calculan en ese momento.
   * Sin `hasta` no hay límite superior: las alertas creadas después entran en vivo.
   */
  rango: () => { desde: Date; hasta?: Date };
  incluirLegado: boolean;
  limite?: number;
}

type Resultado = { alertas: Alerta[]; truncado: boolean };

/**
 * Alertas de un rango (`createdAtServer`) que se actualizan solas: llegan las nuevas y cambian de estado
 * las existentes. Mismo formato que `useCarga`, pero sin recargar a mano.
 *
 * Al cambiar de rango descarta los datos anteriores (`cargando` vuelve a ser `true`) para no mostrar
 * por un instante la lista de otro rango.
 */
export function useAlertasRangoEnVivo(c: ConsultaRangoEnVivo): EstadoCarga<Resultado> {
  const { alertas } = useDeps();
  const [reintento, setReintento] = useState(0);
  const [res, setRes] = useState<{ clave: string; datos: Resultado | null; error: Error | null } | null>(null);
  const claveActual = `${c.clave}|${c.incluirLegado}|${c.limite ?? ''}#${reintento}`;
  // Lee los valores más recientes al suscribirse sin volver a suscribir cuando solo cambia la identidad de `c`.
  const construirFiltro = useEffectEvent(() => ({ ...c.rango(), incluirLegado: c.incluirLegado, limite: c.limite }));

  useEffect(
    () =>
      alertas.suscribirPorRango(
        construirFiltro(),
        (datos) => setRes({ clave: claveActual, datos, error: null }),
        // Un error no borra lo ya mostrado de esta misma consulta.
        (error) => setRes((s) => ({ clave: claveActual, datos: s?.clave === claveActual ? s.datos : null, error })),
      ),
    [alertas, claveActual],
  );

  const actual = res?.clave === claveActual ? res : null;
  return {
    datos: actual?.datos ?? null,
    error: actual?.error ?? null,
    cargando: actual === null,
    recargar: () => setReintento((n) => n + 1),
  };
}
