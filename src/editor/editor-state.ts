import { edgeKey, normalizeEdge } from "../shared/graph";
import { MAX_EDGES, MAX_UNDO_STEPS, type Edge, type StarID } from "../shared/types";

export type EditorMode = "connect" | "delete";

export interface ConnectResult {
  action: "set_start" | "cleared_start" | "added_edge" | "moved_start_existing_edge" | "limit_reached";
  edge?: Edge;
}

export class EditorState {
  private mode: EditorMode = "connect";
  private edges: Edge[] = [];
  private startStarId: StarID | null = null;
  private undoStack: Edge[][] = [];

  getMode(): EditorMode {
    return this.mode;
  }

  getEdges(): readonly Edge[] {
    return this.edges;
  }

  getStartStarId(): StarID | null {
    return this.startStarId;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  getUndoDepth(): number {
    return this.undoStack.length;
  }

  isAtEdgeLimit(): boolean {
    return this.edges.length >= MAX_EDGES;
  }

  setMode(nextMode: EditorMode): void {
    if (this.mode === nextMode) return;
    this.mode = nextMode;
    if (nextMode === "delete") {
      this.startStarId = null;
    }
  }

  clearSelection(): void {
    this.startStarId = null;
  }

  selectStarForConnect(starId: StarID): ConnectResult {
    if (this.startStarId === null) {
      this.startStarId = starId;
      return { action: "set_start" };
    }
    if (this.startStarId === starId) {
      this.startStarId = null;
      return { action: "cleared_start" };
    }

    const candidate = normalizeEdge(this.startStarId, starId);
    const key = edgeKey(candidate[0], candidate[1]);
    const alreadyExists = this.edges.some((e) => edgeKey(e[0], e[1]) === key);
    if (alreadyExists) {
      this.startStarId = starId;
      return { action: "moved_start_existing_edge", edge: candidate };
    }

    if (this.edges.length >= MAX_EDGES) {
      return { action: "limit_reached" };
    }

    this.pushUndoSnapshot();
    this.edges = [...this.edges, candidate];
    this.startStarId = starId;
    return { action: "added_edge", edge: candidate };
  }

  deleteEdge(target: Edge): boolean {
    const key = edgeKey(target[0], target[1]);
    const idx = this.edges.findIndex((e) => edgeKey(e[0], e[1]) === key);
    if (idx < 0) return false;

    this.pushUndoSnapshot();
    this.edges = this.edges.filter((_, i) => i !== idx);
    // Keep startStarId if present (spec 4.3)
    return true;
  }

  resetEdges(): boolean {
    const hadEdges = this.edges.length > 0;
    if (hadEdges) {
      this.pushUndoSnapshot();
      this.edges = [];
    }
    this.startStarId = null;
    return hadEdges;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.edges = prev;
    // Clear startStarId on undo (spec 4.4)
    this.startStarId = null;
    return true;
  }

  loadEdges(rawEdges: readonly Edge[]): void {
    const seen = new Set<string>();
    const next: Edge[] = [];
    for (const [u, v] of rawEdges) {
      if (u === v) continue;
      const norm = normalizeEdge(u, v);
      const k = edgeKey(norm[0], norm[1]);
      if (seen.has(k)) continue;
      seen.add(k);
      next.push(norm);
      if (next.length >= MAX_EDGES) break;
    }
    this.edges = next;
    this.startStarId = null;
    this.undoStack = [];
    this.mode = "connect";
  }

  clearAfterGeneration(): void {
    this.edges = [];
    this.startStarId = null;
    this.undoStack = [];
    this.mode = "connect";
  }

  private pushUndoSnapshot(): void {
    this.undoStack.push(this.edges.map((e) => [e[0], e[1]]));
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
  }
}
