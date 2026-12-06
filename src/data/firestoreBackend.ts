/**
 * Firestore implementation of the sync engine's RemoteBackend. Loaded lazily together with the
 * Firebase SDK (see sync.ts / firebase.ts).
 */
import type { DocumentData, Firestore } from 'firebase/firestore';
import type { FirebaseHandles } from './firebase';
import type { RemoteBackend, RemoteCollection, WriteOp } from './sync';
import type { WireChunkDoc } from './wire';

/** Field holding the record id in each collection's documents. */
const ID_FIELD: Record<RemoteCollection, string> = { songs: 'id', progress: 'songId', sessions: 'id' };

export function createFirestoreBackend(h: FirebaseHandles): RemoteBackend {
  const fs = h.fsMod;
  const db: Firestore = h.db;

  /** Firestore Bytes -> Uint8Array for top-level fields (all binary fields are top-level). */
  const fromFs = (data: DocumentData | undefined): Record<string, unknown> | null => {
    if (!data) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) out[k] = v instanceof fs.Bytes ? v.toUint8Array() : v;
    return out;
  };

  /** Uint8Array -> Firestore Bytes; drop undefined values. */
  const toFs = (data: Record<string, unknown>): DocumentData => {
    const out: DocumentData = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      out[k] = v instanceof Uint8Array ? fs.Bytes.fromUint8Array(v) : v;
    }
    return out;
  };

  const col = (uid: string, name: RemoteCollection) => fs.collection(db, 'users', uid, name);
  const chunkCol = (uid: string, songDocId: string) => fs.collection(db, 'users', uid, 'songs', songDocId, 'chunks');

  return {
    listenCollection(uid, name, onSnapshot, onError) {
      return fs.onSnapshot(
        col(uid, name),
        { includeMetadataChanges: true },
        (snap) => {
          const changes = snap.docChanges().map((ch) => ({
            docId: ch.doc.id,
            data: ch.type === 'removed' ? null : fromFs(ch.doc.data()),
            pendingWrite: ch.doc.metadata.hasPendingWrites,
          }));
          onSnapshot({
            changes,
            fromCache: snap.metadata.fromCache,
            allIds: () =>
              snap.docs.map((d) => {
                const v = d.get(ID_FIELD[name]) as unknown;
                return typeof v === 'string' ? v : d.id;
              }),
          });
        },
        onError,
      );
    },

    listenUser(uid, onSnapshot, onError) {
      return fs.onSnapshot(
        fs.doc(db, 'users', uid),
        { includeMetadataChanges: true },
        (snap) =>
          onSnapshot(snap.exists() ? fromFs(snap.data()) : null, {
            fromCache: snap.metadata.fromCache,
            pendingWrite: snap.metadata.hasPendingWrites,
          }),
        onError,
      );
    },

    async getDoc(uid, name, docId) {
      const snap = await fs.getDoc(fs.doc(db, 'users', uid, name, docId));
      return snap.exists() ? fromFs(snap.data()) : null;
    },

    async getChunks(uid, songDocId) {
      const snap = await fs.getDocs(chunkCol(uid, songDocId));
      const out: WireChunkDoc[] = [];
      for (const d of snap.docs) {
        const data = fromFs(d.data());
        if (data && typeof data.n === 'number' && typeof data.rev === 'string' && data.data instanceof Uint8Array) {
          out.push({ n: data.n, rev: data.rev, data: data.data });
        }
      }
      return out;
    },

    async commit(uid, ops: WriteOp[]) {
      if (ops.length === 0) return;
      const batch = fs.writeBatch(db);
      for (const op of ops) {
        switch (op.type) {
          case 'set':
            batch.set(fs.doc(db, 'users', uid, op.col, op.docId), toFs(op.data));
            break;
          case 'setChunk':
            batch.set(fs.doc(chunkCol(uid, op.songDocId), String(op.n)), toFs({ n: op.data.n, rev: op.data.rev, data: op.data.data }));
            break;
          case 'deleteChunk':
            batch.delete(fs.doc(chunkCol(uid, op.songDocId), String(op.n)));
            break;
          case 'mergeUser':
            batch.set(fs.doc(db, 'users', uid), toFs(op.data), { merge: true });
            break;
        }
      }
      await batch.commit();
    },
  };
}
