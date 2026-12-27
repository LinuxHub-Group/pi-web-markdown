import type { DraftAsset } from "./attachments";

// IndexedDB is private to this profile + origin, not part of the notes directory.
// A fresh key per open tab prevents two windows editing the same file from
// overwriting each other's recovery records. Transactions execute in issue order.
export interface Draft {
  key: string;
  root: string;
  abs: string;
  version: string;
  content: string;
  assets?: DraftAsset[];
  time: number;
}

const lifetime = 30 * 24 * 60 * 60 * 1000;
const budget = 64 * 1024 * 1024;
let database: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("pi-md-recovery", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("meta", { keyPath: "key" });
        request.result.createObjectStore("drafts", { keyPath: "key" }).createIndex("root", "root");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return database;
}

// Metadata is separate so a keystroke doesn't read the text of every other note.
// Never evict a recent draft on quota pressure; preserve the last good snapshot.
async function transact(root?: string, put?: Draft, remove?: string): Promise<Draft[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["meta", "drafts"], "readwrite");
    const meta = tx.objectStore("meta");
    const drafts = tx.objectStore("drafts");
    let result: Draft[] = [];
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("Draft storage full"));
    const all = meta.getAll();
    all.onsuccess = () => {
      const cutoff = Date.now() - lifetime;
      let used = 0;
      for (const item of all.result) {
        if (item.time < cutoff || item.key === remove) {
          meta.delete(item.key);
          drafts.delete(item.key);
        } else if (item.key !== put?.key) {
          used += item.bytes;
        }
      }
      if (put) {
        const bytes = new TextEncoder().encode(put.content).byteLength
          + (put.assets?.reduce((sum, asset) => sum + asset.blob.size, 0) ?? 0);
        if (used + bytes > budget) { tx.abort(); return; }
        meta.put({ key: put.key, time: put.time, bytes });
        drafts.put(put);
      }
      if (root) {
        const read = drafts.index("root").getAll(root);
        read.onsuccess = () => { result = read.result.sort((a, b) => b.time - a.time); };
      }
    };
  });
}

export const listDrafts = (root: string) => transact(root);
export const storeDraft = (draft: Draft) => transact(undefined, draft);
export const discardDraft = (key: string) => transact(undefined, undefined, key);
