import { describe, expect, it } from "vitest";
import { buildSyntheticCanvas } from "./perf.seed";
import { SpatialIndex } from "../src/canvas/spatialIndex";
import { buildSearchIndex } from "../src/components/SearchPalette";

describe("1,200-item stress benchmark & search index", () => {
  it("keeps viewport culling and search indexing fast on 1,200 mixed elements", () => {
    const doc = buildSyntheticCanvas(1200);
    const spatial = new SpatialIndex();

    const syncStart = performance.now();
    spatial.sync(doc.elements);
    const syncMs = performance.now() - syncStart;

    const queryStart = performance.now();
    let totalHits = 0;
    for (let step = 0; step < 60; step += 1) {
      const hits = spatial.queryRect({
        x: step * 100,
        y: step * 60,
        width: 1440,
        height: 900,
      });
      totalHits += hits.length;
    }
    const avgQueryMs = (performance.now() - queryStart) / 60;

    const searchStart = performance.now();
    const searchItems = buildSearchIndex(doc.elements);
    const match = searchItems.filter((item) => item.searchText.includes("alpha-502"));
    const searchMs = performance.now() - searchStart;

    expect(totalHits).toBeGreaterThan(0);
    expect(match).toHaveLength(1);
    expect(syncMs).toBeLessThan(200);
    expect(avgQueryMs).toBeLessThan(2);
    expect(searchMs).toBeLessThan(100);
  });
});
