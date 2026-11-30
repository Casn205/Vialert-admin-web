import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Suscribir } from './use-suscripcion';
import { useSuscripcionClave } from './use-suscripcion-clave';

/** Suscripción falsa: guarda cada suscripción para poder emitir datos o errores a mano. */
function falsa<T>() {
  const suscripciones: { emitir: (d: T) => void; fallar: (e: Error) => void; off: ReturnType<typeof vi.fn> }[] = [];
  const suscribir: Suscribir<T> = vi.fn((cb, onError) => {
    const off = vi.fn();
    suscripciones.push({ emitir: cb, fallar: onError, off });
    return off;
  });
  return { suscripciones, suscribir };
}

describe('useSuscripcionClave', () => {
  it('empieza cargando, entrega los datos y se desuscribe al desmontar', () => {
    const f = falsa<string[]>();
    const { result, unmount } = renderHook(() => useSuscripcionClave(f.suscribir, 'a'));
    expect(result.current).toMatchObject({ cargando: true, datos: null, error: null });

    act(() => f.suscripciones[0]!.emitir(['x']));
    expect(result.current).toMatchObject({ cargando: false, datos: ['x'] });

    unmount();
    expect(f.suscripciones[0]!.off).toHaveBeenCalledOnce();
  });

  it('`null` es un resultado válido (p. ej. "no existe"), no un estado de carga', () => {
    const f = falsa<string | null>();
    const { result } = renderHook(() => useSuscripcionClave(f.suscribir, 'a'));
    act(() => f.suscripciones[0]!.emitir(null));
    expect(result.current).toMatchObject({ cargando: false, datos: null, error: null });
  });

  it('se actualiza en cada emisión sin volver a suscribirse', () => {
    const f = falsa<number>();
    const { result } = renderHook(() => useSuscripcionClave(f.suscribir, 'a'));
    act(() => f.suscripciones[0]!.emitir(1));
    act(() => f.suscripciones[0]!.emitir(2));
    expect(result.current.datos).toBe(2);
    expect(f.suscribir).toHaveBeenCalledOnce();
  });

  it('al cambiar la clave cancela la anterior, vuelve a cargar y no muestra los datos previos', () => {
    const f = falsa<string>();
    const { result, rerender } = renderHook(({ k }) => useSuscripcionClave(f.suscribir, k), { initialProps: { k: 'alerta:1' } });
    act(() => f.suscripciones[0]!.emitir('de la alerta 1'));

    rerender({ k: 'alerta:2' });

    expect(f.suscripciones[0]!.off).toHaveBeenCalledOnce();
    expect(f.suscripciones).toHaveLength(2);
    expect(result.current).toMatchObject({ cargando: true, datos: null }); // sin lo de la alerta 1

    act(() => f.suscripciones[1]!.emitir('de la alerta 2'));
    expect(result.current.datos).toBe('de la alerta 2');
  });

  it('ignora lo que llega tarde de una clave anterior', () => {
    const f = falsa<string>();
    const { result, rerender } = renderHook(({ k }) => useSuscripcionClave(f.suscribir, k), { initialProps: { k: 'a' } });
    rerender({ k: 'b' });

    act(() => f.suscripciones[0]!.emitir('rezagado'));

    expect(result.current).toMatchObject({ cargando: true, datos: null });
  });

  it('no vuelve a suscribirse si solo cambia la identidad de `suscribir`', () => {
    const f = falsa<string>();
    const { rerender } = renderHook(({ fn }) => useSuscripcionClave(fn, 'a'), {
      initialProps: { fn: ((cb, err) => f.suscribir(cb, err)) as Suscribir<string> },
    });
    rerender({ fn: (cb, err) => f.suscribir(cb, err) }); // función nueva, misma clave
    rerender({ fn: (cb, err) => f.suscribir(cb, err) });
    expect(f.suscribir).toHaveBeenCalledOnce();
  });

  it('informa el error y conserva el último dato de esa clave', () => {
    const f = falsa<string>();
    const { result } = renderHook(() => useSuscripcionClave(f.suscribir, 'a'));
    act(() => f.suscripciones[0]!.emitir('ok'));
    act(() => f.suscripciones[0]!.fallar(new Error('sin permiso')));
    expect(result.current.error?.message).toBe('sin permiso');
    expect(result.current.datos).toBe('ok');
  });

  it('un error antes del primer dato deja de estar "cargando"', () => {
    const f = falsa<string>();
    const { result } = renderHook(() => useSuscripcionClave(f.suscribir, 'a'));
    act(() => f.suscripciones[0]!.fallar(new Error('x')));
    expect(result.current).toMatchObject({ cargando: false, datos: null });
  });

  it('el error de una clave no contamina a la siguiente', () => {
    const f = falsa<string>();
    const { result, rerender } = renderHook(({ k }) => useSuscripcionClave(f.suscribir, k), { initialProps: { k: 'a' } });
    act(() => f.suscripciones[0]!.emitir('ok'));
    act(() => f.suscripciones[0]!.fallar(new Error('falló')));
    rerender({ k: 'b' });
    expect(result.current).toMatchObject({ cargando: true, datos: null, error: null });
  });

  it('recargar cancela y vuelve a suscribirse', () => {
    const f = falsa<string>();
    const { result } = renderHook(() => useSuscripcionClave(f.suscribir, 'a'));
    act(() => f.suscripciones[0]!.fallar(new Error('falló')));

    act(() => result.current.recargar());

    expect(f.suscripciones[0]!.off).toHaveBeenCalledOnce();
    expect(f.suscripciones).toHaveLength(2);
    expect(result.current).toMatchObject({ cargando: true, error: null });

    act(() => f.suscripciones[1]!.emitir('ya'));
    expect(result.current.datos).toBe('ya');
  });
});
