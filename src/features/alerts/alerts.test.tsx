import { act, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { Alerta } from '@/core/domain/alerta';
import type { EventoAlerta } from '@/core/domain/evento';
import type { Deps } from '@/core/ports';
import { InMemoryAlertaRepository } from '@/infrastructure/mock/in-memory-repositories';
import { createMockDeps } from '@/infrastructure/mock/mock-deps';
import { crearSeed } from '@/infrastructure/mock/seed';
import { Store } from '@/infrastructure/mock/store';
import { renderConDeps } from '@/test/render';
import AlertDetailPage from './pages/AlertDetailPage';
import AlertsListPage from './pages/AlertsListPage';

const filasDeLaTabla = () => screen.getAllByRole('row').slice(1);
const textoFilas = () => filasDeLaTabla().map((r) => r.textContent ?? '');

async function abrirLista(deps = createMockDeps({ movimiento: false })) {
  const r = renderConDeps(<AlertsListPage />, { deps });
  await waitFor(() => expect(screen.getByText(/^\d+ alertas?$/)).toBeInTheDocument());
  return r;
}

/** Reemplaza la suscripción por rango de la lista por un resultado fijo. */
function fijarRango(deps: Deps, resultado: { alertas: Alerta[]; truncado: boolean }) {
  deps.alertas.suscribirPorRango = vi.fn().mockImplementation((_f, cb: (r: typeof resultado) => void) => {
    cb(resultado);
    return () => {};
  });
}

/** Abre la lista sobre un repositorio cuyo almacén se puede modificar para simular cambios en vivo. */
async function abrirListaEnVivo() {
  const seed = crearSeed();
  const store = new Store<Alerta[]>(seed.alertas);
  const deps = createMockDeps({ movimiento: false });
  deps.alertas = new InMemoryAlertaRepository(store, seed.eventos);
  const r = await abrirLista(deps);
  return { ...r, store, seed };
}

/** Reemplaza la suscripción a una alerta por un resultado fijo. */
function fijarAlerta(deps: Deps, alerta: Alerta | null) {
  deps.alertas.suscribirPorId = vi.fn().mockImplementation((_id, cb: (a: Alerta | null) => void) => {
    cb(alerta);
    return () => {};
  });
}

/** Abre el detalle sobre repositorios cuyos almacenes (alertas y eventos) se pueden modificar en vivo. */
function abrirDetalleEnVivo(id: string) {
  const seed = crearSeed();
  const alertas = new Store<Alerta[]>(seed.alertas);
  const eventos = new Store<Record<string, EventoAlerta[]>>(seed.eventos);
  const deps = createMockDeps({ movimiento: false });
  deps.alertas = new InMemoryAlertaRepository(alertas, eventos);
  const r = renderConDeps(
    <Routes>
      <Route path="/alertas/:id" element={<AlertDetailPage />} />
    </Routes>,
    { deps, ruta: `/alertas/${id}` },
  );
  return { ...r, alertas, eventos };
}

function abrirDetalle(id: string, deps = createMockDeps({ movimiento: false })) {
  return renderConDeps(
    <Routes>
      <Route path="/alertas/:id" element={<AlertDetailPage />} />
    </Routes>,
    { deps, ruta: `/alertas/${id}` },
  );
}

describe('AlertsListPage', () => {
  it('lista las alertas de los últimos 7 días, sin las simuladas ni las antiguas, de más reciente a más antigua', async () => {
    await abrirLista();
    expect(screen.getByText('6 alertas')).toBeInTheDocument(); // 8 en total − 1 simulada − 1 antigua sin hora del servidor
    const filas = textoFilas();
    expect(filas[0]).toContain('Accidente'); // al-1, la de hace 4 min
    expect(filas[0]).toContain('Crítica');
    expect(filas.some((f) => f.includes('Simulada'))).toBe(false);
  });

  it('el botón de orden invierte la lista', async () => {
    const { user } = await abrirLista();
    const primera = textoFilas()[0];
    await user.click(screen.getByRole('button', { name: /Ordenar por fecha/ }));
    expect(textoFilas()[0]).not.toBe(primera);
    expect(textoFilas().at(-1)).toBe(primera);
  });

  it('filtra por estado, tipo y prioridad (incluida "sin prioridad")', async () => {
    const { user } = await abrirLista();
    await user.selectOptions(screen.getByLabelText('Estado'), 'enProceso');
    expect(screen.getByText('1 alerta')).toBeInTheDocument();
    expect(textoFilas()[0]).toContain('Emergencia médica');
    await user.selectOptions(screen.getByLabelText('Estado'), '');

    await user.selectOptions(screen.getByLabelText('Tipo'), 'Incendio');
    expect(textoFilas().every((f) => f.includes('Incendio'))).toBe(true);
    await user.selectOptions(screen.getByLabelText('Tipo'), '');

    await user.selectOptions(screen.getByLabelText('Prioridad'), 'critica');
    expect(screen.getByText('1 alerta')).toBeInTheDocument();
  });

  it('las opciones de tipo incluyen los 4 conocidos y los que aparecen en los datos', async () => {
    const seed = crearSeed();
    const deps = createMockDeps({ movimiento: false });
    const rara: Alerta = { ...seed.alertas[0]!, id: 'x', type: 'Rescate animal' };
    fijarRango(deps, { alertas: [rara], truncado: false });
    await abrirLista(deps);
    const opciones = within(screen.getByLabelText('Tipo')).getAllByRole('option').map((o) => o.textContent);
    expect(opciones).toEqual(['Todos', 'Accidente', 'Emergencia médica', 'Incendio', 'Otro', 'Rescate animal']);
  });

  it('"incluir simuladas" suma la alerta de prueba', async () => {
    const { user } = await abrirLista();
    await user.click(screen.getByLabelText('Incluir alertas simuladas'));
    expect(screen.getByText('7 alertas')).toBeInTheDocument();
    expect(textoFilas().some((f) => f.includes('Simulada'))).toBe(true);
  });

  it('las alertas antiguas (sin createdAtServer) solo aparecen si se pide y el rango las cubre', async () => {
    const { user } = await abrirLista();
    await user.selectOptions(screen.getByLabelText('Rango'), '30');
    await user.click(screen.getByLabelText(/Incluir alertas antiguas/));
    await waitFor(() => expect(screen.getByText('7 alertas')).toBeInTheDocument());
    const antigua = filasDeLaTabla().find((f) => f.textContent?.includes('Alerta anterior'))!;
    expect(antigua).toHaveTextContent('Hora del teléfono');
    expect(antigua).toHaveTextContent('Sin prioridad');
    expect(antigua).toHaveTextContent('Sin dato'); // sin tiempos
  });

  it('muestra la respuesta calculada con las duraciones del dominio', async () => {
    await abrirLista();
    const fila = filasDeLaTabla().find((f) => f.textContent?.includes('Accidente') && f.textContent.includes('Media'))!;
    expect(fila).toHaveTextContent('7 min'); // al-3: llegada a 420 s
  });

  it('un rango personalizado inválido avisa y no lista nada', async () => {
    const { user } = await abrirLista();
    await user.selectOptions(screen.getByLabelText('Rango'), 'personalizado');
    const desde = screen.getByLabelText('Desde');
    await user.clear(desde);
    await user.type(desde, '2026-12-31');
    // max={hasta} no impide escribir: el esquema lo valida
    expect(await screen.findByRole('alert')).toHaveTextContent('El rango no es válido');
    expect(screen.getByText('No hay alertas con estos filtros.')).toBeInTheDocument();
  });

  it('avisa si el resultado se truncó', async () => {
    const deps = createMockDeps({ movimiento: false });
    const base = (await deps.alertas.listarPorRango({ desde: new Date(0), hasta: new Date(9e12) })).alertas;
    fijarRango(deps, { alertas: base, truncado: true });
    await abrirLista(deps);
    expect(screen.getByRole('status')).toHaveTextContent('Hay más alertas en este rango');
  });

  it('pagina de 25 en 25 y vuelve a la primera página al filtrar', async () => {
    const seed = crearSeed();
    const muchas: Alerta[] = Array.from({ length: 60 }, (_, i) => ({
      ...seed.alertas[0]!,
      id: `m-${i}`,
      createdAtServer: new Date(Date.now() - i * 60_000),
      type: i % 2 ? 'Incendio' : 'Accidente',
    }));
    const deps = createMockDeps({ movimiento: false });
    fijarRango(deps, { alertas: muchas, truncado: false });
    const { user } = await abrirLista(deps);
    expect(filasDeLaTabla()).toHaveLength(25);
    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByText('Página 3 de 3')).toBeInTheDocument();
    expect(filasDeLaTabla()).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Tipo'), 'Incendio');
    expect(screen.getByText('Página 1 de 2')).toBeInTheDocument();
  });

  it('una alerta creada con la página abierta aparece sin recargar', async () => {
    const { store, seed } = await abrirListaEnVivo();
    expect(screen.getByText('6 alertas')).toBeInTheDocument();

    const ahora = new Date(); // posterior al momento en que se abrió la lista
    const nueva: Alerta = { ...seed.alertas[0]!, id: 'al-nueva', type: 'Incendio', description: 'Recién creada', createdAt: ahora, createdAtServer: ahora, estado: 'activa', prioridad: 'alta', simulada: false };
    act(() => store.update((l) => [nueva, ...l]));

    expect(await screen.findByText('7 alertas')).toBeInTheDocument();
    expect(textoFilas()[0]).toContain('Recién creada'); // la más reciente va arriba
  });

  it('una alerta que cambia de estado se actualiza en su fila', async () => {
    const { store } = await abrirListaEnVivo();
    const fila = () => filasDeLaTabla().find((f) => f.textContent?.includes('Choque entre dos vehículos'))!;
    expect(fila()).toHaveTextContent('Activa');

    act(() => store.update((l) => l.map((a) => (a.id === 'al-1' ? { ...a, estado: 'atendida' as const } : a))));

    await waitFor(() => expect(fila()).toHaveTextContent('Atendida'));
    expect(screen.getByText('6 alertas')).toBeInTheDocument(); // cambia la fila, no la cantidad
  });

  it('los filtros se aplican también a lo que llega en vivo', async () => {
    const { user, store } = await abrirListaEnVivo();
    await user.selectOptions(screen.getByLabelText('Estado'), 'enProceso');
    expect(screen.getByText('1 alerta')).toBeInTheDocument();

    act(() => store.update((l) => l.map((a) => (a.id === 'al-1' ? { ...a, estado: 'enProceso' as const } : a))));

    expect(await screen.findByText('2 alertas')).toBeInTheDocument();
    expect(textoFilas().every((f) => f.includes('En proceso'))).toBe(true);
  });

  it('cada fila enlaza a su detalle', async () => {
    await abrirLista();
    const enlaces = screen.getAllByRole('link', { name: /Ver detalle/ });
    expect(enlaces[0]!.getAttribute('href')).toMatch(/^\/alertas\/al-/);
  });
});

describe('AlertDetailPage', () => {
  it('muestra datos, duraciones del vector de la sección 8, personal, hospital y fotos', async () => {
    abrirDetalle('al-5');
    expect(await screen.findByRole('heading', { level: 1, name: 'Emergencia médica' })).toBeInTheDocument();
    const dur = within(screen.getByRole('region', { name: 'Duraciones' }));
    expect(dur.getByText('Asignación').nextSibling).toHaveTextContent('35 s'); // tomada a 30 + 5·1 s
    expect(dur.getByText('Viaje').nextSibling).toHaveTextContent('7 min 10 s'); // ETA 390 s + 40 s
    expect(dur.getByText('Error del ETA inicial').nextSibling).toHaveTextContent('+10,3 %');
    const atencion = within(screen.getByRole('region', { name: 'Atención' }));
    expect(await atencion.findByText('TKV201')).toBeInTheDocument(); // placa de amb-1
    expect(atencion.getByText('CLINICA SANTA ISABEL')).toBeInTheDocument();
    expect(atencion.getByText('Laura Pérez')).toBeInTheDocument();
    expect(atencion.getByText('Camila Duarte')).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: /Foto \d de la alerta/ })).toHaveLength(2);
  });

  it('con el vector de prueba del plan (sección 8) las duraciones salen exactas', async () => {
    const seed = crearSeed();
    const t = (hms: string) => new Date(`2026-11-20T${hms}-05:00`);
    const vector: Alerta = {
      ...seed.alertas[0]!,
      id: 'vector',
      createdAtServer: t('10:00:00'),
      tomadaAt: t('10:00:40'),
      rutaIniciadaAt: t('10:01:00'),
      llegadaAt: t('10:09:00'),
      atendidaAt: t('10:09:01'),
      trasladoIniciadoAt: t('10:10:30'),
      trasladoFinalizadoAt: t('10:25:00'),
      etaInicialSeg: 420,
    };
    const deps = createMockDeps({ movimiento: false });
    fijarAlerta(deps, vector);
    abrirDetalle('vector', deps);
    const dur = within(await screen.findByRole('region', { name: 'Duraciones' }));
    const valor = (e: string) => dur.getByText(e).nextSibling?.textContent;
    expect(valor('Asignación')).toBe('40 s');
    expect(valor('Respuesta')).toBe('9 min');
    expect(valor('Viaje')).toBe('8 min');
    expect(valor('Permanencia en escena')).toBe('1 min 30 s');
    expect(valor('Traslado')).toBe('14 min 30 s');
    expect(valor('Ciclo total')).toBe('25 min');
    expect(valor('Error del ETA inicial')).toBe('+14,3 %');
  });

  it('la línea de tiempo lista los eventos en orden con su hora y el origen de la llegada', async () => {
    abrirDetalle('al-5');
    const linea = within(await screen.findByRole('region', { name: 'Línea de tiempo' }));
    const items = await linea.findAllByRole('listitem');
    expect(items.map((i) => i.querySelector('p')!.textContent)).toEqual([
      'Alerta creada',
      'Tomada por una ambulancia',
      'Ruta iniciada',
      'Llegada al lugar',
      'Marcada como atendida',
      'Traslado iniciado',
      'Traslado finalizado',
    ]);
    expect(items[3]).toHaveTextContent(/Registrada (por temporizador|manualmente)/);
    expect(items[6]).toHaveTextContent('Registrada manualmente');
    expect(items[1]).toHaveTextContent('Unidad: TKV201');
    expect(items[1]).toHaveTextContent(/\+35 s desde la creación/);
    expect(items[2]).not.toHaveTextContent('Registrada');
  });

  it('una alerta antigua dice "Sin dato", sin duraciones ni eventos', async () => {
    abrirDetalle('al-8');
    expect(await screen.findByText(/anterior a la medición de tiempos: no tiene hora del servidor/)).toBeInTheDocument();
    expect(await screen.findByText(/no tiene eventos registrados/)).toBeInTheDocument();
    const datos = within(screen.getByRole('region', { name: 'Datos de la alerta' }));
    expect(datos.getByText('Creada (hora del servidor)').nextSibling).toHaveTextContent('Sin dato');
    expect(screen.getByText('El ciudadano no adjuntó fotos.')).toBeInTheDocument();
    expect(screen.getByText('Sin prioridad')).toBeInTheDocument();
  });

  it('una alerta activa sin atender no inventa datos de la atención', async () => {
    abrirDetalle('al-1');
    const atencion = within(await screen.findByRole('region', { name: 'Atención' }));
    expect(atencion.getAllByText('Sin dato')).toHaveLength(4);
    const dur = within(screen.getByRole('region', { name: 'Duraciones' }));
    expect(dur.getAllByText('Sin dato').length).toBe(7);
  });

  it('un identificador inexistente muestra "Alerta no encontrada"', async () => {
    abrirDetalle('no-existe');
    expect(await screen.findByText('Alerta no encontrada')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Volver a las alertas/ })).toHaveAttribute('href', '/alertas');
  });

  it('si falla la carga, ofrece reintentar', async () => {
    const deps = createMockDeps({ movimiento: false });
    let intento = 0;
    deps.alertas.suscribirPorId = vi.fn().mockImplementation((_id, cb: (a: Alerta | null) => void, onError: (e: Error) => void) => {
      intento += 1;
      if (intento === 1) onError(new Error('sin conexión'));
      else cb(null);
      return () => {};
    });
    const { user } = abrirDetalle('al-1', deps);
    expect(await screen.findByText('sin conexión')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Alerta no encontrada')).toBeInTheDocument();
  });

  it('el personal o la unidad que ya no existen se muestran como "(eliminado)"', async () => {
    const seed = crearSeed();
    const deps = createMockDeps({ movimiento: false });
    fijarAlerta(deps, { ...seed.alertas[0]!, ambulanciaAsignada: 'fantasma', conductorId: 'c-99', paramedicoId: null });
    abrirDetalle('al-1', deps);
    const atencion = within(await screen.findByRole('region', { name: 'Atención' }));
    await waitFor(() => expect(atencion.getAllByText('(eliminado)')).toHaveLength(2));
  });

  it('un evento nuevo aparece en la línea de tiempo sin recargar', async () => {
    const { eventos } = abrirDetalleEnVivo('al-2');
    const linea = within(await screen.findByRole('region', { name: 'Línea de tiempo' }));
    expect(await linea.findAllByRole('listitem')).toHaveLength(3); // creada, tomada, ruta iniciada

    const llegada: EventoAlerta = { id: 'al-2-e99', tipo: 'llegada', ts: new Date(), ambulanciaId: 'amb-2', meta: { origen: 'temporizador' } };
    act(() => eventos.update((e) => ({ ...e, 'al-2': [...(e['al-2'] ?? []), llegada] })));

    await waitFor(() => expect(linea.getAllByRole('listitem')).toHaveLength(4));
    expect(linea.getAllByRole('listitem').at(-1)).toHaveTextContent('Llegada al lugar'); // al final, en orden
  });

  it('el estado y las duraciones se actualizan junto con la alerta', async () => {
    const { alertas } = abrirDetalleEnVivo('al-1');
    const dur = within(await screen.findByRole('region', { name: 'Duraciones' }));
    expect(screen.getByText('Activa')).toBeInTheDocument();
    expect(dur.getByText('Asignación').nextSibling).toHaveTextContent('Sin dato');

    act(() =>
      alertas.update((l) =>
        l.map((a) => (a.id === 'al-1' ? { ...a, estado: 'enProceso' as const, tomadaAt: new Date(a.createdAtServer!.getTime() + 40_000) } : a)),
      ),
    );

    expect(await screen.findByText('En proceso')).toBeInTheDocument();
    expect(screen.queryByText('Activa')).not.toBeInTheDocument();
    expect(dur.getByText('Asignación').nextSibling).toHaveTextContent('40 s');
  });

  it('si la alerta se elimina mientras se observa, avisa que no existe', async () => {
    const { alertas } = abrirDetalleEnVivo('al-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Accidente' })).toBeInTheDocument();

    act(() => alertas.update((l) => l.filter((a) => a.id !== 'al-1')));

    expect(await screen.findByText('Alerta no encontrada')).toBeInTheDocument();
  });

  it('con una foto, al hacer clic se amplía', async () => {
    const { user } = abrirDetalle('al-3');
    await user.click(await screen.findByRole('button', { name: 'Ampliar la foto 1' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByAltText('Foto 1 de la alerta, ampliada')).toBeInTheDocument();
  });
});
