import { describe, expect, it, vi } from 'vitest';
import type { Ambulancia } from '@/core/domain/ambulancia';
import type { Alerta } from '@/core/domain/alerta';
import type { EventoAlerta } from '@/core/domain/evento';
import type { Personal } from '@/core/domain/personal';
import type { Ubicacion } from '@/core/domain/ubicacion';
import { ApiError } from '../api/api-client';
import { InMemoryAlertaRepository } from './in-memory-repositories';
import { estadistica } from './mock-kpi';
import { createMockDeps } from './mock-deps';
import { crearSeed } from './seed';
import { Store } from './store';

const AHORA = new Date('2026-11-20T15:00:00Z');
const deps = () => createMockDeps({ movimiento: false, ahora: AHORA });
const primero = <T>(sub: (cb: (x: T) => void) => () => void): T => {
  let v!: T;
  sub((x) => (v = x))();
  return v;
};

describe('seed', () => {
  const s = crearSeed(AHORA);
  it('cubre los casos límite que la web debe manejar', () => {
    expect(s.ambulancias.some((a) => a.enTurno && s.ubicaciones.find((u) => u.ambulanciaId === a.id)?.actualizadoAt && AHORA.getTime() - s.ubicaciones.find((u) => u.ambulanciaId === a.id)!.actualizadoAt!.getTime() > 600_000)).toBe(true); // turno colgado
    expect(s.ubicaciones.some((u) => s.ambulancias.find((a) => a.id === u.ambulanciaId)?.enTurno === false)).toBe(true); // ubicación de unidad fuera de turno
    expect(s.alertas.some((a) => a.createdAtServer === null)).toBe(true); // alerta antigua
    expect(s.alertas.some((a) => a.simulada)).toBe(true);
    expect(new Set(s.alertas.map((a) => a.estado))).toEqual(new Set(['activa', 'enProceso', 'atendida']));
  });
});

describe('InMemoryAlertaRepository', () => {
  it('suscribirActivas solo entrega activa y enProceso', () => {
    const activas = primero<Alerta[]>((cb) => deps().alertas.suscribirActivas(cb, () => {}));
    expect(activas.length).toBeGreaterThan(0);
    expect(activas.every((a) => a.estado !== 'atendida')).toBe(true);
  });
  it('listarPorRango excluye alertas antiguas salvo incluirLegado', async () => {
    const d = deps();
    const rango = { desde: new Date(AHORA.getTime() - 40 * 86_400_000), hasta: AHORA };
    const sin = await d.alertas.listarPorRango(rango);
    const con = await d.alertas.listarPorRango({ ...rango, incluirLegado: true });
    expect(sin.alertas.some((a) => a.createdAtServer === null)).toBe(false);
    expect(con.alertas.some((a) => a.createdAtServer === null)).toBe(true);
    expect(sin.truncado).toBe(false);
  });
  it('respeta el límite e informa truncado', async () => {
    const r = await deps().alertas.listarPorRango({ desde: new Date(0), hasta: AHORA, limite: 2 });
    expect(r.alertas).toHaveLength(2);
    expect(r.truncado).toBe(true);
  });
  describe('suscribirPorRango', () => {
    const DIA = 86_400_000;
    const desde = new Date(AHORA.getTime() - 7 * DIA);
    /** Repositorio sobre un almacén que el test puede modificar para simular cambios en vivo. */
    const conAlmacen = () => {
      const seed = crearSeed(AHORA);
      const store = new Store<Alerta[]>(seed.alertas);
      return { repo: new InMemoryAlertaRepository(store, seed.eventos), store, seed };
    };
    const ids = (r: { alertas: Alerta[] }) => r.alertas.map((a) => a.id);

    it('entrega el resultado enseguida y de nuevo en cada cambio', () => {
      const { repo, store, seed } = conAlmacen();
      const emisiones: string[][] = [];
      const off = repo.suscribirPorRango({ desde }, (r) => emisiones.push(ids(r)), () => {});
      expect(emisiones).toHaveLength(1);

      const nueva: Alerta = { ...seed.alertas[0]!, id: 'al-nueva', createdAtServer: new Date(AHORA.getTime() + 60_000) };
      store.update((l) => [nueva, ...l]);

      expect(emisiones).toHaveLength(2);
      expect(emisiones[1]![0]).toBe('al-nueva'); // la más reciente primero
      off();
    });

    it('sin `hasta` incluye alertas posteriores al momento de suscribirse; con `hasta` no', () => {
      const { repo, store, seed } = conAlmacen();
      const futura: Alerta = { ...seed.alertas[0]!, id: 'al-futura', createdAtServer: new Date(AHORA.getTime() + 3_600_000) };
      store.update((l) => [futura, ...l]);

      let abierta!: string[];
      let cerrada!: string[];
      repo.suscribirPorRango({ desde }, (r) => (abierta = ids(r)), () => {})();
      repo.suscribirPorRango({ desde, hasta: AHORA }, (r) => (cerrada = ids(r)), () => {})();

      expect(abierta).toContain('al-futura');
      expect(cerrada).not.toContain('al-futura');
    });

    it('refleja el cambio de estado de una alerta existente', () => {
      const { repo, store } = conAlmacen();
      let ultimo!: Alerta[];
      repo.suscribirPorRango({ desde }, (r) => (ultimo = r.alertas), () => {});
      expect(ultimo.find((a) => a.id === 'al-1')?.estado).toBe('activa');

      store.update((l) => l.map((a) => (a.id === 'al-1' ? { ...a, estado: 'atendida' as const } : a)));

      expect(ultimo.find((a) => a.id === 'al-1')?.estado).toBe('atendida');
    });

    it('respeta incluirLegado y el límite (con `truncado`)', () => {
      const { repo } = conAlmacen();
      const amplio = { desde: new Date(AHORA.getTime() - 40 * DIA) };
      let sin!: Alerta[];
      let con!: Alerta[];
      let limitado!: { alertas: Alerta[]; truncado: boolean };
      repo.suscribirPorRango(amplio, (r) => (sin = r.alertas), () => {})();
      repo.suscribirPorRango({ ...amplio, incluirLegado: true }, (r) => (con = r.alertas), () => {})();
      repo.suscribirPorRango({ ...amplio, limite: 2 }, (r) => (limitado = r), () => {})();

      expect(sin.some((a) => a.createdAtServer === null)).toBe(false);
      expect(con.some((a) => a.createdAtServer === null)).toBe(true);
      expect(limitado.alertas).toHaveLength(2);
      expect(limitado.truncado).toBe(true);
    });

    it('deja de notificar al desuscribirse', () => {
      const { repo, store, seed } = conAlmacen();
      const cb = vi.fn();
      const off = repo.suscribirPorRango({ desde }, cb, () => {});
      off();
      store.update((l) => [{ ...seed.alertas[0]!, id: 'x' }, ...l]);
      expect(cb).toHaveBeenCalledOnce(); // solo la emisión inicial
      expect(store.cantidadSuscriptores).toBe(0);
    });

    it('da el mismo resultado que listarPorRango para el mismo filtro', async () => {
      const { repo } = conAlmacen();
      for (const f of [
        { desde, hasta: AHORA },
        { desde: new Date(AHORA.getTime() - 40 * DIA), hasta: AHORA, incluirLegado: true },
        { desde: new Date(0), hasta: AHORA, limite: 3 },
      ]) {
        let enVivo!: { alertas: Alerta[]; truncado: boolean };
        repo.suscribirPorRango(f, (r) => (enVivo = r), () => {})();
        expect(enVivo).toEqual(await repo.listarPorRango(f));
      }
    });
  });

  describe('suscribirPorId y suscribirEventos', () => {
    const conAlmacenes = () => {
      const seed = crearSeed(AHORA);
      const alertas = new Store<Alerta[]>(seed.alertas);
      const eventos = new Store<Record<string, EventoAlerta[]>>(seed.eventos);
      return { repo: new InMemoryAlertaRepository(alertas, eventos), alertas, eventos, seed };
    };

    it('suscribirPorId entrega la alerta enseguida y cada vez que cambia', () => {
      const { repo, alertas } = conAlmacenes();
      const vistas: (Alerta | null)[] = [];
      const off = repo.suscribirPorId('al-1', (a) => vistas.push(a), () => {});
      expect(vistas[0]?.id).toBe('al-1');
      expect(vistas[0]?.estado).toBe('activa');

      alertas.update((l) => l.map((a) => (a.id === 'al-1' ? { ...a, estado: 'enProceso' as const } : a)));

      expect(vistas.at(-1)?.estado).toBe('enProceso');
      off();
    });

    it('suscribirPorId entrega null si no existe o si se elimina mientras se observa', () => {
      const { repo, alertas } = conAlmacenes();
      let ultima: Alerta | null | undefined;
      repo.suscribirPorId('no-existe', (a) => (ultima = a), () => {})();
      expect(ultima).toBeNull();

      repo.suscribirPorId('al-1', (a) => (ultima = a), () => {});
      expect(ultima?.id).toBe('al-1');
      alertas.update((l) => l.filter((a) => a.id !== 'al-1'));
      expect(ultima).toBeNull();
    });

    it('suscribirEventos entrega la línea de tiempo en orden y los eventos nuevos al final', () => {
      const { repo, eventos } = conAlmacenes();
      let ultima!: EventoAlerta[];
      repo.suscribirEventos('al-2', (e) => (ultima = e), () => {});
      expect(ultima.map((e) => e.tipo)).toEqual(['creada', 'tomada', 'ruta_iniciada']);

      const llegada: EventoAlerta = { id: 'al-2-e9', tipo: 'llegada', ts: new Date(AHORA.getTime() + 60_000), ambulanciaId: 'amb-2', meta: {} };
      eventos.update((e) => ({ ...e, 'al-2': [...(e['al-2'] ?? []), llegada] }));

      expect(ultima.map((e) => e.tipo)).toEqual(['creada', 'tomada', 'ruta_iniciada', 'llegada']);
    });

    it('suscribirEventos ordena por hora aunque se agreguen desordenados', () => {
      const { repo, eventos } = conAlmacenes();
      let ultima!: EventoAlerta[];
      repo.suscribirEventos('al-2', (e) => (ultima = e), () => {});
      const antiguo: EventoAlerta = { id: 'viejo', tipo: 'liberada', ts: new Date(0), ambulanciaId: null, meta: {} };
      eventos.update((e) => ({ ...e, 'al-2': [...(e['al-2'] ?? []), antiguo] }));
      expect(ultima[0]!.id).toBe('viejo');
    });

    it('suscribirEventos entrega [] para una alerta sin eventos', () => {
      const { repo } = conAlmacenes();
      let ultima: EventoAlerta[] | undefined;
      repo.suscribirEventos('al-8', (e) => (ultima = e), () => {})();
      expect(ultima).toEqual([]);
    });

    it('da el mismo resultado que obtenerPorId y listarEventos', async () => {
      const { repo } = conAlmacenes();
      let alerta: Alerta | null | undefined;
      let eventos: EventoAlerta[] | undefined;
      repo.suscribirPorId('al-5', (a) => (alerta = a), () => {})();
      repo.suscribirEventos('al-5', (e) => (eventos = e), () => {})();
      expect(alerta).toEqual(await repo.obtenerPorId('al-5'));
      expect(eventos).toEqual(await repo.listarEventos('al-5'));
    });

    it('deja de notificar al desuscribirse y no deja suscriptores colgados', () => {
      const { repo, alertas, eventos, seed } = conAlmacenes();
      const cbAlerta = vi.fn();
      const cbEventos = vi.fn();
      const off1 = repo.suscribirPorId('al-1', cbAlerta, () => {});
      const off2 = repo.suscribirEventos('al-2', cbEventos, () => {});
      off1();
      off2();
      alertas.update((l) => [{ ...seed.alertas[0]!, id: 'x' }, ...l]);
      eventos.update((e) => ({ ...e }));
      expect(cbAlerta).toHaveBeenCalledOnce(); // solo la inicial
      expect(cbEventos).toHaveBeenCalledOnce();
      expect(alertas.cantidadSuscriptores).toBe(0);
      expect(eventos.cantidadSuscriptores).toBe(0);
    });

    it('sigue aceptando un objeto simple de eventos (como en createMockDeps)', async () => {
      const seed = crearSeed(AHORA);
      const repo = new InMemoryAlertaRepository(new Store(seed.alertas), seed.eventos);
      let ultima!: EventoAlerta[];
      repo.suscribirEventos('al-5', (e) => (ultima = e), () => {})();
      expect(ultima).toHaveLength(7);
      expect(await repo.listarEventos('al-5')).toHaveLength(7);
    });
  });

  it('lista eventos en orden cronológico', async () => {
    const ev = await deps().alertas.listarEventos('al-2');
    expect(ev[0]?.tipo).toBe('creada');
    expect(ev.map((e) => e.ts!.getTime())).toEqual([...ev.map((e) => e.ts!.getTime())].sort((a, b) => a - b));
  });
});

describe('InMemoryAmbulanciaRepository (imita la API)', () => {
  const nueva = { email: 'nueva@vialert.com', password: '12345678', placa: 'ABC123', codigoInterno: 'AMB-99', entidadId: 'hospital del sur' };

  it('crear normaliza y rechaza correo duplicado con 409', async () => {
    const d = deps();
    const a = await d.ambulancias.crear(nueva);
    expect(a.entidadId).toBe('HOSPITAL DEL SUR');
    await expect(d.ambulancias.crear(nueva)).rejects.toMatchObject({ status: 409 });
  });

  it('crearLote informa fila por fila y un error no detiene las demás', async () => {
    const d = deps();
    const r = await d.ambulancias.crearLote({
      entidadId: 'X', estadoOperativo: 'inactiva', password: '12345678',
      filas: [
        { placa: 'A1', codigoInterno: 'C1', email: 'a@x.com' },
        { placa: 'A2', codigoInterno: 'C2', email: 'a@x.com' }, // duplicado
        { placa: 'A3', codigoInterno: 'C3', email: 'c@x.com' },
      ],
    });
    expect(r.map((x) => x.ok)).toEqual([true, false, true]);
    expect(r[1]?.error).toMatch(/Ya existe/);
  });

  it('deshabilitar falla con 409 si está en turno', async () => {
    await expect(deps().ambulancias.deshabilitar('amb-1')).rejects.toBeInstanceOf(ApiError);
    await expect(deps().ambulancias.deshabilitar('amb-5')).resolves.toBeUndefined();
  });

  it('cerrarTurno libera personal, borra la ubicación y resetea la unidad', async () => {
    const d = deps();
    await d.ambulancias.cerrarTurno('amb-4'); // turno colgado
    const amb = primero<Ambulancia[]>((cb) => d.ambulancias.suscribir(cb, () => {})).find((a) => a.id === 'amb-4')!;
    expect(amb).toMatchObject({ enTurno: false, estadoOperativo: 'habilitada', currentConductorId: null });
    expect(primero<Ubicacion[]>((cb) => d.ubicaciones.suscribir(cb, () => {})).some((u) => u.ambulanciaId === 'amb-4')).toBe(false);
    const c = primero<Personal[]>((cb) => d.personal.suscribir('conductor', cb, () => {})).find((p) => p.id === 'c-4')!;
    expect(c).toMatchObject({ estado: 'disponible', ambulanciaId: null });
  });

  it('cerrarTurno falla con 409 si hay una alerta en curso', async () => {
    await expect(deps().ambulancias.cerrarTurno('amb-2')).rejects.toMatchObject({ status: 409 });
  });
});

describe('InMemoryPersonalRepository', () => {
  it('crea personal disponible y sin ambulancia', async () => {
    const d = deps();
    const id = await d.personal.crear({ tipo: 'paramedico', nombre: 'Ana', apellido: 'Gil', cedula: '1', entidadId: 'X', telefono: '300' });
    const p = primero<Personal[]>((cb) => d.personal.suscribir('paramedico', cb, () => {})).find((x) => x.id === id)!;
    expect(p).toMatchObject({ estado: 'disponible', ambulanciaId: null, telefono: '300' });
  });
  it('no elimina personal ocupado', async () => {
    const d = deps();
    await expect(d.personal.eliminar('conductor', 'c-1')).rejects.toThrow(/asignado/);
    await expect(d.personal.eliminar('conductor', 'c-5')).resolves.toBeUndefined();
  });
  it('actualizar no toca estado ni ambulanciaId', async () => {
    const d = deps();
    await d.personal.actualizar('conductor', 'c-1', { nombre: 'Nuevo' });
    const p = primero<Personal[]>((cb) => d.personal.suscribir('conductor', cb, () => {})).find((x) => x.id === 'c-1')!;
    expect(p).toMatchObject({ nombre: 'Nuevo', estado: 'ocupado', ambulanciaId: 'amb-1' });
  });
});

describe('KPIs simulados', () => {
  it('estadistica usa nearest-rank y null sin datos', () => {
    expect(estadistica([])).toEqual({ n: 0, media: null, mediana: null, p90: null });
    expect(estadistica([null, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100])).toEqual({ n: 10, media: 55, mediana: 50, p90: 90 });
  });
  it('el resumen excluye simuladas y alertas sin createdAtServer', async () => {
    const r = await deps().kpis.resumen({ desde: new Date(0), hasta: AHORA });
    expect(r.totalAlertas).toBe(6);
    expect(r.descartadas.simuladas).toBe(1);
    expect(r.descartadas.sinDato.createdAtServer).toBe(1);
    expect(r.tiempos.respuesta.n).toBeGreaterThan(0);
  });
});
