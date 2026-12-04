import type { ProjectState } from './types';
import { migrateProject } from './project';

/** IndexedDB 工程存取：一个库一张 projects 表，整份 ProjectState 作为记录体。 */

const DB_NAME = 'load3d';
const STORE = 'projects';
const LAST_KEY = 'load3d:last-project-id';

export interface ProjectMeta {
  id: string;
  name: string;
  updatedAt: string;
}

interface SavedProject extends ProjectMeta {
  state: ProjectState;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 操作失败'));
  });
}

export async function listProjects(): Promise<ProjectMeta[]> {
  const db = await openDb();
  try {
    const all = await tx(db, 'readonly', (s) => s.getAll() as IDBRequest<SavedProject[]>);
    return all
      .map(({ id, name, updatedAt }) => ({ id, name, updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } finally {
    db.close();
  }
}

export async function loadProject(id: string): Promise<ProjectState | null> {
  const db = await openDb();
  try {
    const rec = await tx(db, 'readonly', (s) => s.get(id) as IDBRequest<SavedProject | undefined>);
    return rec ? migrateProject(rec.state) : null;
  } finally {
    db.close();
  }
}

export async function saveProject(id: string, state: ProjectState): Promise<void> {
  const db = await openDb();
  try {
    const rec: SavedProject = { id, name: state.name, updatedAt: new Date().toISOString(), state };
    await tx(db, 'readwrite', (s) => s.put(rec));
  } finally {
    db.close();
  }
}

export async function deleteProject(id: string): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'readwrite', (s) => s.delete(id));
  } finally {
    db.close();
  }
}

export function getLastProjectId(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

export function setLastProjectId(id: string): void {
  try {
    localStorage.setItem(LAST_KEY, id);
  } catch {
    /* 忽略 */
  }
}

export function newProjectId(): string {
  return `p-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
