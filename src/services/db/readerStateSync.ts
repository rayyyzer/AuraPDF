import type { TabState, ViewMode } from "../../types"
import { db } from "./index"

export interface ReaderStateSnapshot {
  page: number
  zoom: number
  rotation: number
  viewMode: ViewMode
  bookmarks: TabState["bookmarks"]
}

interface PendingSessionSnapshot {
  activeTabIdx: number
  tabs: { doc_id: string }[]
}

let readerStateSaveTimer: ReturnType<typeof setTimeout> | undefined
const pendingReaderStates = new Map<string, ReaderStateSnapshot>()
let readerStateFlushPromise: Promise<void> = Promise.resolve()

let sessionSaveTimer: ReturnType<typeof setTimeout> | undefined
let pendingSession: PendingSessionSnapshot | null = null
let sessionFlushPromise: Promise<void> = Promise.resolve()

export function queueReaderStateSave(
  docId: string,
  state: ReaderStateSnapshot,
): void {
  pendingReaderStates.set(docId, state)
  if (readerStateSaveTimer) clearTimeout(readerStateSaveTimer)
  readerStateSaveTimer = setTimeout(() => {
    readerStateSaveTimer = undefined
    void flushReaderStateSaves()
  }, 500)
}

function flushReaderStateSaves(): Promise<void> {
  if (readerStateSaveTimer) {
    clearTimeout(readerStateSaveTimer)
    readerStateSaveTimer = undefined
  }
  if (pendingReaderStates.size === 0) {
    return readerStateFlushPromise
  }

  const batch = [...pendingReaderStates.entries()]
  pendingReaderStates.clear()

  readerStateFlushPromise = readerStateFlushPromise
    .then(async () => {
      await Promise.all(
        batch.map(([id, snapshot]) =>
          db.saveReaderState(id, snapshot).catch((error) =>
            console.warn("Failed to save reader state", error),
          ),
        ),
      )
    })
    .catch((error) => {
      console.warn("Failed to flush reader state batch", error)
    })

  return readerStateFlushPromise
}

export function cancelPendingReaderStateForDoc(docId: string): void {
  pendingReaderStates.delete(docId)
  if (pendingReaderStates.size === 0 && readerStateSaveTimer) {
    clearTimeout(readerStateSaveTimer)
    readerStateSaveTimer = undefined
  }
}

export function cancelPendingSessionSave(): void {
  pendingSession = null
  if (sessionSaveTimer) {
    clearTimeout(sessionSaveTimer)
    sessionSaveTimer = undefined
  }
}

export function flushReaderStateForDoc(docId: string): Promise<void> {
  const snapshot = pendingReaderStates.get(docId)
  if (!snapshot) {
    return readerStateFlushPromise
  }
  pendingReaderStates.delete(docId)
  if (pendingReaderStates.size === 0 && readerStateSaveTimer) {
    clearTimeout(readerStateSaveTimer)
    readerStateSaveTimer = undefined
  }

  readerStateFlushPromise = readerStateFlushPromise
    .then(async () => {
      await db.saveReaderState(docId, snapshot).catch((error) =>
        console.warn("Failed to save reader state", error),
      )
    })
    .catch((error) => {
      console.warn("Failed to flush reader state for document", error)
    })

  return readerStateFlushPromise
}

export function queueSessionSave(
  activeTabIdx: number,
  tabs: { doc_id: string }[],
): void {
  pendingSession = { activeTabIdx, tabs }
  if (sessionSaveTimer) clearTimeout(sessionSaveTimer)
  sessionSaveTimer = setTimeout(() => {
    sessionSaveTimer = undefined
    void flushSessionSave()
  }, 300)
}

function flushSessionSave(): Promise<void> {
  if (sessionSaveTimer) {
    clearTimeout(sessionSaveTimer)
    sessionSaveTimer = undefined
  }
  if (!pendingSession) {
    return sessionFlushPromise
  }

  const snapshot = pendingSession
  pendingSession = null

  sessionFlushPromise = sessionFlushPromise
    .then(async () => {
      await db.saveSession(snapshot.activeTabIdx, snapshot.tabs).catch((e) => {
        console.warn("Failed to save session", e)
      })
    })
    .catch((error) => {
      console.warn("Failed to flush session save", error)
    })

  return sessionFlushPromise
}

export async function flushAllPendingWorkspaceWrites(): Promise<void> {
  await Promise.all([flushReaderStateSaves(), flushSessionSave()])
}
