import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Alerta } from '@/core/domain/alerta';
import type { Deps, FiltroSuscripcionRango } from '@/core/ports';
import { DepsProvider } from './deps-context';
import { useAlertasRangoEnVivo, type ConsultaRangoEnVivo } from './use-alertas-rango-en-vivo';

type Resultado = { alertas: Alerta[]; truncado: boolean };

const resultado = (...ids: string[]): Resultado => ({ alertas: ids.map((id) => ({ id }) as Alerta), truncado: false });

/** Repositorio falso: guarda cada suscripción para poder emitir datos o errores a mano. */
function repositorioFalso() {
  const suscripciones: {
    filtro: FiltroSuscripcionRango;
    emitir: (r: Resultado) => void;
    fallar: (e: Error) => void;
    off: ReturnType<typeof vi.fn>;
  }[] = [];
  const suscribirPorRango = vi.fn(
    (filtro: FiltroSuscripcionRango, cb: (r: Resultado) => void, onError: (e: Error) => void) => {
      const off = vi.fn();
      suscripciones.push({ filtro, emitir: cb, fallar: onError, off });
      return off;
    },
  );
  const deps = { alertas: { suscribirPorRango } } as unknown as Deps;
  const wrapper = ({ children }: { children: ReactNode }) => <DepsProvider deps={deps}>{children}</DepsProvider>;
  return { suscripciones, suscribirPorRango, wrapper };
}

const DESDE = new Date(2026, 10, 1);
const consulta = (parcial: Partial<ConsultaRangoEnVivo> = {}): ConsultaRangoEnVivo => ({
  clave: '7',
  rango: () => ({ desde: DESDE }),
  incluirLegado: false,
  ...parcial,
});

describe('useAlertasRangoEnVivo', () => {
  it('empieza cargando, entrega los datos y se desuscribe al desmontar', () => {
    const r = repositorioFalso();
    const { result, unmount } = renderHook(() => useAlertasRangoEnVivo(consulta()), { wrapper: r.wrapper });
    expect(result.current).toMatchObject({ cargando: true, datos: null, error: null });

    act(() => r.suscripciones[0]!.emitir(resultado('a', 'b')));
    expect(result.current.cargando).toBe(false);
    expect(result.current.datos?.alertas.map((a) => a.id)).toEqual(['a', 'b']);

    unmount();
    expect(r.suscripciones[0]!.off).toHaveBeenCalledOnce();
  });

  it('se actualiza en cada emisión sin volver a suscribirse', () => {
    const r = repositorioFalso();
    const { result } = renderHook(() => useAlertasRangoEnVivo(consulta()), { wrapper: r.wrapper });
    act(() => r.suscripciones[0]!.emitir(resultado('a')));
    act(() => r.suscripciones[0]!.emitir(resultado('nueva', 'a')));

    expect(result.current.datos?.alertas.map((a) => a.id)).toEqual(['nueva', 'a']);
    expect(r.suscribirPorRango).toHaveBeenCalledOnce();
  });

  it('pasa el filtro tal cual: sin `hasta` en los rangos abiertos', () => {
    const r = repositorioFalso();
    renderHook(() => useAlertasRangoEnVivo(consulta({ incluirLegado: true, limite: 50 })), { wrapper: r.wrapper });

    const filtro = r.suscripciones[0]!.filtro;
    expect(filtro.desde).toEqual(DESDE);
    expect(filtro.hasta).toBeUndefined();
    expect(filtro).toMatchObject({ incluirLegado: true, limite: 50 });
  });

  it('con un rango cerrado conserva el `hasta`', () => {
    const r = repositorioFalso();
    const hasta = new Date(2026, 10, 10, 23, 59);
    renderHook(() => useAlertasRangoEnVivo(consulta({ clave: 'a|b', rango: () => ({ desde: DESDE, hasta }) })), { wrapper: r.wrapper });
    expect(r.suscripciones[0]!.filtro.hasta).toEqual(hasta);
  });

  it('al cambiar de rango cancela la anterior, vuelve a cargar y no muestra los datos del rango previo', () => {
    const r = repositorioFalso();
    const { result, rerender } = renderHook(({ c }) => useAlertasRangoEnVivo(c), {
      wrapper: r.wrapper,
      initialProps: { c: consulta({ clave: '7' }) },
    });
    act(() => r.suscripciones[0]!.emitir(resultado('de-7-dias')));
    expect(result.current.datos).not.toBeNull();

    rerender({ c: consulta({ clave: '30' }) });

    expect(r.suscripciones[0]!.off).toHaveBeenCalledOnce();
    expect(r.suscripciones).toHaveLength(2);
    expect(result.current).toMatchObject({ cargando: true, datos: null }); // sin lista vieja

    act(() => r.suscripciones[1]!.emitir(resultado('de-30-dias')));
    expect(result.current.datos?.alertas.map((a) => a.id)).toEqual(['de-30-dias']);
  });

  it('ignora lo que llega tarde de una consulta anterior', () => {
    const r = repositorioFalso();
    const { result, rerender } = renderHook(({ c }) => useAlertasRangoEnVivo(c), {
      wrapper: r.wrapper,
      initialProps: { c: consulta({ clave: '7' }) },
    });
    rerender({ c: consulta({ clave: '30' }) });

    act(() => r.suscripciones[0]!.emitir(resultado('rezagada')));

    expect(result.current).toMatchObject({ cargando: true, datos: null });
  });

  it('no vuelve a suscribirse si solo cambia la identidad de la consulta', () => {
    const r = repositorioFalso();
    const { rerender } = renderHook(({ c }) => useAlertasRangoEnVivo(c), {
      wrapper: r.wrapper,
      initialProps: { c: consulta() },
    });
    rerender({ c: consulta() }); // objeto y función nuevos, misma clave
    rerender({ c: consulta() });
    expect(r.suscribirPorRango).toHaveBeenCalledOnce();
  });

  it('cambiar `incluirLegado` o el límite sí vuelve a suscribirse', () => {
    const r = repositorioFalso();
    const { rerender } = renderHook(({ c }) => useAlertasRangoEnVivo(c), {
      wrapper: r.wrapper,
      initialProps: { c: consulta() },
    });
    rerender({ c: consulta({ incluirLegado: true }) });
    rerender({ c: consulta({ incluirLegado: true, limite: 10 }) });
    expect(r.suscribirPorRango).toHaveBeenCalledTimes(3);
  });

  it('informa el error y conserva el último dato de esa consulta', () => {
    const r = repositorioFalso();
    const { result } = renderHook(() => useAlertasRangoEnVivo(consulta()), { wrapper: r.wrapper });
    act(() => r.suscripciones[0]!.emitir(resultado('a')));
    act(() => r.suscripciones[0]!.fallar(new Error('sin permiso')));

    expect(result.current.error?.message).toBe('sin permiso');
    expect(result.current.datos?.alertas).toHaveLength(1);
  });

  it('un error antes del primer dato deja de estar "cargando"', () => {
    const r = repositorioFalso();
    const { result } = renderHook(() => useAlertasRangoEnVivo(consulta()), { wrapper: r.wrapper });
    act(() => r.suscripciones[0]!.fallar(new Error('x')));
    expect(result.current).toMatchObject({ cargando: false, datos: null });
    expect(result.current.error?.message).toBe('x');
  });

  it('el error de una consulta no contamina a la siguiente', () => {
    const r = repositorioFalso();
    const { result, rerender } = renderHook(({ c }) => useAlertasRangoEnVivo(c), {
      wrapper: r.wrapper,
      initialProps: { c: consulta({ clave: '7' }) },
    });
    act(() => r.suscripciones[0]!.emitir(resultado('a')));
    act(() => r.suscripciones[0]!.fallar(new Error('falló')));
    rerender({ c: consulta({ clave: '30' }) });

    expect(result.current).toMatchObject({ cargando: true, datos: null, error: null });
  });

  it('recargar cancela y vuelve a suscribirse', () => {
    const r = repositorioFalso();
    const { result } = renderHook(() => useAlertasRangoEnVivo(consulta()), { wrapper: r.wrapper });
    act(() => r.suscripciones[0]!.fallar(new Error('falló')));

    act(() => result.current.recargar());

    expect(r.suscripciones[0]!.off).toHaveBeenCalledOnce();
    expect(r.suscripciones).toHaveLength(2);
    expect(result.current).toMatchObject({ cargando: true, error: null });

    act(() => r.suscripciones[1]!.emitir(resultado('ok')));
    expect(result.current.datos?.alertas.map((a) => a.id)).toEqual(['ok']);
  });
});
