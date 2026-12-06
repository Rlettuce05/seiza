import { describe, expect, it } from "vitest";
import { EditorState } from "../src/editor/editor-state";
import { pointToSegmentDistance, visiblePolylines } from "../src/editor/hit-test";
import { ConstellationIndex } from "../src/shared/constellation-matcher";
import { normalizeGraph } from "../src/shared/graph";
import { MAX_EDGES, MAX_UNDO_STEPS, type Edge, type ExistingConstellationDef, type StarID } from "../src/shared/types";

describe("EditorState & ConstellationMatcher", () => {
  it("only exposes visible line and illustration polylines to hit tests", () => {
    expect(visiblePolylines(["line"], ["illustration"], false, false)).toEqual([]);
    expect(visiblePolylines(["line"], ["illustration"], true, false)).toEqual(["line"]);
    expect(visiblePolylines(["line"], ["illustration"], false, true)).toEqual(["illustration"]);
    expect(visiblePolylines(["line"], ["illustration"], true, true)).toEqual(["line", "illustration"]);
  });
  it("enforces connect mode, duplicate rejection, self-loop rejection, and undo clearing startStar", () => {
    const editor = new EditorState();
    expect(editor.getMode()).toBe("connect");

    expect(editor.selectStarForConnect("hip:100").action).toBe("set_start");
    expect(editor.getStartStarId()).toBe("hip:100");

    // Selecting start star again clears selection
    expect(editor.selectStarForConnect("hip:100").action).toBe("cleared_start");
    expect(editor.getStartStarId()).toBeNull();

    // Connect 100 -> 200 -> 300
    editor.selectStarForConnect("hip:100");
    expect(editor.selectStarForConnect("hip:200").action).toBe("added_edge");
    expect(editor.getStartStarId()).toBe("hip:200");
    expect(editor.selectStarForConnect("hip:300").action).toBe("added_edge");
    expect(editor.getEdges().length).toBe(2);

    // Duplicate edge (300 -> 200) does not add edge, only updates startStarId
    expect(editor.selectStarForConnect("hip:200").action).toBe("moved_start_existing_edge");
    expect(editor.getEdges().length).toBe(2);
    expect(editor.getStartStarId()).toBe("hip:200");

    // Undo restores previous graph AND clears startStarId
    expect(editor.undo()).toBe(true);
    expect(editor.getEdges().length).toBe(1);
    expect(editor.getStartStarId()).toBeNull();

    // Reset + Undo restores
    expect(editor.resetEdges()).toBe(true);
    expect(editor.getEdges().length).toBe(0);
    expect(editor.undo()).toBe(true);
    expect(editor.getEdges().length).toBe(1);
  });

  it("enforces MAX_EDGES=512 and MAX_UNDO_STEPS=100", () => {
    const editor = new EditorState();
    editor.selectStarForConnect("hip:1");
    for (let i = 2; i <= MAX_EDGES + 10; i++) {
      const res = editor.selectStarForConnect(`hip:${i}` as StarID);
      if (i <= MAX_EDGES + 1) {
        expect(res.action).toBe("added_edge");
      } else {
        expect(res.action).toBe("limit_reached");
      }
    }
    expect(editor.getEdges().length).toBe(MAX_EDGES);
    expect(editor.getUndoDepth()).toBe(MAX_UNDO_STEPS);

    // Delete mode still works at limit
    editor.setMode("delete");
    expect(editor.getStartStarId()).toBeNull();
    expect(editor.deleteEdge(editor.getEdges()[0]!)).toBe(true);
    expect(editor.getEdges().length).toBe(MAX_EDGES - 1);
  });

  it("matches 0-edge empty, 1-edge Canis Minor, and order-independent existing constellations", () => {
    const defs: ExistingConstellationDef[] = [
      {
        abbr: "Zzz",
        name: "テスト座Z",
        motif: "テスト",
        stars: ["hip:1", "hip:2", "hip:3"],
        edges: [
          ["hip:1", "hip:2"],
          ["hip:2", "hip:3"],
        ],
      },
      {
        abbr: "Aaa",
        name: "テスト座A",
        motif: "テスト",
        stars: ["hip:1", "hip:2", "hip:3"],
        edges: [
          ["hip:1", "hip:2"],
          ["hip:2", "hip:3"],
        ],
      },
    ];
    const index = new ConstellationIndex(defs);

    expect(index.match([]).kind).toBe("empty");
    expect(index.match([["hip:1", "hip:999"]]).kind).toBe("canis_minor");

    // Reversed vertices and edge order still match, and tie-breaks to "Aaa"
    const inputEdges: Edge[] = [
      ["hip:3", "hip:2"],
      ["hip:2", "hip:1"],
    ];
    const norm = normalizeGraph(inputEdges);
    const res = index.match(norm.edges);
    expect(res.kind).toBe("existing");
    if (res.kind === "existing") {
      expect(res.def.abbr).toBe("Aaa");
    }

    expect(
      index.match([
        ["hip:1", "hip:2"],
        ["hip:2", "hip:4"],
      ]).kind
    ).toBe("unknown");
  });

  it("computes pointToSegmentDistance accurately", () => {
    expect(pointToSegmentDistance(5, 3, 0, 0, 10, 0)).toBeCloseTo(3, 6);
    expect(pointToSegmentDistance(-3, 4, 0, 0, 10, 0)).toBeCloseTo(5, 6);
  });
});
