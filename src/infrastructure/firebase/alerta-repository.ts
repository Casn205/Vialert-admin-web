import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
  where,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { fechaCreacion, type Alerta } from '@/core/domain/alerta';
import { LIMITE_ALERTAS_DEFAULT } from '@/core/domain/constants';
import type { EventoAlerta } from '@/core/domain/evento';
import { mapAlerta } from '@/core/mappers/alerta';
import { mapEvento } from '@/core/mappers/evento';
import type { AlertaRepository, FiltroAlertasRango, FiltroSuscripcionRango, OnError, Unsubscribe } from '@/core/ports';

const aAlertas = (docs: QueryDocumentSnapshot[]): Alerta[] =>
  docs.map((d) => mapAlerta(d.id, d.data())).filter((a): a is Alerta => a !== null);

export class FirestoreAlertaRepository implements AlertaRepository {
  constructor(private readonly db: Firestore) {}

  suscribirActivas(cb: (a: Alerta[]) => void, onError: OnError): Unsubscribe {
    const q = query(collection(this.db, 'alertas'), where('estado', 'in', ['activa', 'enProceso']));
    return onSnapshot(q, (snap) => cb(aAlertas(snap.docs)), onError);
  }

  async listarPorRango(f: FiltroAlertasRango): Promise<{ alertas: Alerta[]; truncado: boolean }> {
    const tope = f.limite ?? LIMITE_ALERTAS_DEFAULT;
    const col = collection(this.db, 'alertas');

    // Pedimos uno de más para saber si se alcanzó el límite.
    const principal = await getDocs(
      query(
        col,
        where('createdAtServer', '>=', Timestamp.fromDate(f.desde)),
        where('createdAtServer', '<=', Timestamp.fromDate(f.hasta)),
        orderBy('createdAtServer', 'desc'),
        limit(tope + 1),
      ),
    );
    let truncado = principal.docs.length > tope;
    const alertas = aAlertas(principal.docs.slice(0, tope));

    if (f.incluirLegado) {
      // Alertas antiguas sin `createdAtServer`: se buscan por `createdAt` (texto ISO, ordenable).
      const legado = await getDocs(
        query(
          col,
          where('createdAt', '>=', f.desde.toISOString()),
          where('createdAt', '<=', f.hasta.toISOString()),
          orderBy('createdAt', 'desc'),
          limit(tope + 1),
        ),
      );
      truncado = truncado || legado.docs.length > tope;
      const vistos = new Set(alertas.map((a) => a.id));
      for (const a of aAlertas(legado.docs.slice(0, tope))) {
        if (!vistos.has(a.id) && a.createdAtServer === null) alertas.push(a);
      }
      alertas.sort((a, b) => (fechaCreacion(b)?.getTime() ?? 0) - (fechaCreacion(a)?.getTime() ?? 0));
    }
    return { alertas, truncado };
  }

  suscribirPorRango(
    f: FiltroSuscripcionRango,
    cb: (r: { alertas: Alerta[]; truncado: boolean }) => void,
    onError: OnError,
  ): Unsubscribe {
    const tope = f.limite ?? LIMITE_ALERTAS_DEFAULT;
    const col = collection(this.db, 'alertas');
    const ordenDesc = (a: Alerta, b: Alerta) => (fechaCreacion(b)?.getTime() ?? 0) - (fechaCreacion(a)?.getTime() ?? 0);

    // Sin `hasta` la consulta no tiene tope superior: así entran las alertas creadas después de suscribirse.
    // Pedimos uno de más para saber si se alcanzó el límite (igual que `listarPorRango`).
    const consultaPrincipal = query(
      col,
      where('createdAtServer', '>=', Timestamp.fromDate(f.desde)),
      ...(f.hasta ? [where('createdAtServer', '<=', Timestamp.fromDate(f.hasta))] : []),
      orderBy('createdAtServer', 'desc'),
      limit(tope + 1),
    );

    type Parcial = { alertas: Alerta[]; truncado: boolean };
    let principal: Parcial | null = null;
    // Sin `incluirLegado` no hay segunda consulta: se da por recibida y vacía.
    let legado: Parcial | null = f.incluirLegado ? null : { alertas: [], truncado: false };

    const emitir = () => {
      if (!principal || !legado) return; // espera a que lleguen las dos consultas
      const vistos = new Set(principal.alertas.map((a) => a.id));
      const antiguas = legado.alertas.filter((a) => !vistos.has(a.id) && a.createdAtServer === null);
      cb({
        alertas: [...principal.alertas, ...antiguas].sort(ordenDesc),
        truncado: principal.truncado || legado.truncado,
      });
    };

    const desuscribir: Unsubscribe[] = [
      onSnapshot(
        consultaPrincipal,
        (snap) => {
          principal = { alertas: aAlertas(snap.docs.slice(0, tope)), truncado: snap.docs.length > tope };
          emitir();
        },
        onError,
      ),
    ];

    if (f.incluirLegado) {
      // Las alertas antiguas (sin `createdAtServer`) ya existían: toda alerta nueva trae hora del servidor.
      // Por eso el tope superior es el momento de suscribirse y esta consulta no se entera de las nuevas.
      const hastaLegado = f.hasta ?? new Date();
      const consultaLegado = query(
        col,
        where('createdAt', '>=', f.desde.toISOString()),
        where('createdAt', '<=', hastaLegado.toISOString()),
        orderBy('createdAt', 'desc'),
        limit(tope + 1),
      );
      desuscribir.push(
        onSnapshot(
          consultaLegado,
          (snap) => {
            legado = { alertas: aAlertas(snap.docs.slice(0, tope)), truncado: snap.docs.length > tope };
            emitir();
          },
          onError,
        ),
      );
    }

    return () => {
      for (const off of desuscribir) off();
    };
  }

  async obtenerPorId(id: string): Promise<Alerta | null> {
    const snap = await getDoc(doc(this.db, 'alertas', id));
    return snap.exists() ? mapAlerta(snap.id, snap.data()) : null;
  }

  async listarEventos(alertaId: string): Promise<EventoAlerta[]> {
    const snap = await getDocs(
      query(collection(this.db, 'alertas', alertaId, 'eventos'), orderBy('ts', 'asc')),
    );
    return snap.docs.map((d) => mapEvento(d.id, d.data())).filter((e): e is EventoAlerta => e !== null);
  }

  suscribirPorId(id: string, cb: (a: Alerta | null) => void, onError: OnError): Unsubscribe {
    // Si el documento no existe (o se elimina mientras se observa), entrega `null`.
    return onSnapshot(doc(this.db, 'alertas', id), (snap) => cb(snap.exists() ? mapAlerta(snap.id, snap.data()) : null), onError);
  }

  suscribirEventos(alertaId: string, cb: (e: EventoAlerta[]) => void, onError: OnError): Unsubscribe {
    // Los eventos son una subcolección: Firestore no avisa de ellos al observar el documento de la alerta.
    const q = query(collection(this.db, 'alertas', alertaId, 'eventos'), orderBy('ts', 'asc'));
    return onSnapshot(
      q,
      (snap) => cb(snap.docs.map((d) => mapEvento(d.id, d.data())).filter((e): e is EventoAlerta => e !== null)),
      onError,
    );
  }
}
