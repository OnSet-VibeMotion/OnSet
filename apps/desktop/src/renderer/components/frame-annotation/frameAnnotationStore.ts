import {
  type FrameAnnotationAction,
  type FrameAnnotationState,
  frameAnnotationReducer,
  initialAnnotationState,
} from './frameAnnotationState';

export type AnnotationStoreScope = 'scene' | 'final';

const DEFAULT_PROJECT_KEY = '__default__';
const EMPTY_STATE: FrameAnnotationState = Object.freeze(initialAnnotationState());

interface ProjectStore {
  projectKey: string;
  scopes: Record<AnnotationStoreScope, FrameAnnotationState>;
  nextId: number;
}

let store: ProjectStore = {
  projectKey: DEFAULT_PROJECT_KEY,
  scopes: {
    scene: initialAnnotationState(),
    final: initialAnnotationState(),
  },
  nextId: 1,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function normalizeProjectKey(projectPath?: string): string {
  return projectPath && projectPath.trim() !== '' ? projectPath : DEFAULT_PROJECT_KEY;
}

/** Ensure the store is bound to the active project; switching to another project clears old project annotations. */
export function ensureAnnotationStoreProject(projectPath?: string): void {
  const key = normalizeProjectKey(projectPath);
  if (store.projectKey === key) return;
  store = {
    projectKey: key,
    scopes: {
      scene: initialAnnotationState(),
      final: initialAnnotationState(),
    },
    nextId: 1,
  };
  emit();
}

export function getAnnotationSnapshot(scope: AnnotationStoreScope, projectPath?: string): FrameAnnotationState {
  const key = normalizeProjectKey(projectPath);
  if (store.projectKey !== key) return EMPTY_STATE;
  return store.scopes[scope];
}

export function dispatchAnnotationAction(
  scope: AnnotationStoreScope,
  action: FrameAnnotationAction,
  projectPath?: string,
): void {
  const key = normalizeProjectKey(projectPath);
  if (store.projectKey !== key) {
    store = {
      projectKey: key,
      scopes: {
        scene: initialAnnotationState(),
        final: initialAnnotationState(),
      },
      nextId: 1,
    };
  }
  const prev = store.scopes[scope];
  const next = frameAnnotationReducer(prev, action);
  if (next === prev) return;
  store = {
    ...store,
    scopes: {
      ...store.scopes,
      [scope]: next,
    },
  };
  emit();
}

export function allocateAnnotationId(projectPath?: string): string {
  const key = normalizeProjectKey(projectPath);
  if (store.projectKey !== key) ensureAnnotationStoreProject(projectPath);
  const id = `annot-${store.nextId}`;
  store = { ...store, nextId: store.nextId + 1 };
  return id;
}

export function subscribeAnnotationStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset all module-level annotation store state (used by unit tests for isolation). */
export function resetAnnotationStore(): void {
  store = {
    projectKey: DEFAULT_PROJECT_KEY,
    scopes: {
      scene: initialAnnotationState(),
      final: initialAnnotationState(),
    },
    nextId: 1,
  };
  emit();
}
