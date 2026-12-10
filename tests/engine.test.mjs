import assert from "node:assert/strict";
import test from "node:test";

import * as E from "../DuxZonesEngine.js";

const win = (id, col, row) => ({
    id,
    is_floating: false,
    is_minimized: false,
    layout: { pos_in_scrolling_layout: [col, row] }
});

const ids = plan => plan.actions.filter(a => a[0] === "focus-window").map(a => Number(a[2]));

test("presets expose the documented zone shapes", () => {
    const shapes = Object.fromEntries(E.PRESETS.map(p => [p.id, p.columns.map(c => [c.widthPct, c.rows])]));
    assert.deepEqual(shapes.dual, [[50, [100]], [50, [100]]]);
    assert.deepEqual(shapes.triple, [[33.33, [100]], [33.33, [100]], [33.33, [100]]]);
    assert.deepEqual(shapes["main-stack"], [[66.67, [100]], [33.33, [50, 50]]]);
    assert.deepEqual(shapes.ide, [[50, [100]], [25, [100]], [25, [100]]]);
    assert.deepEqual(shapes.quad, [[50, [50, 50]], [50, [50, 50]]]);
    assert.deepEqual(shapes["portrait-primary"], [[100, [65, 35]]]);
    assert.equal(E.PRESETS.filter(p => p.orientation === "portrait").length, 2);
});

test("zone rectangles tile the work area without overlapping", () => {
    for (const preset of E.PRESETS) {
        const zones = E.zoneRects(preset, { gap: 0 });
        assert.equal(zones.length, preset.columns.reduce((n, c) => n + c.rows.length, 0), preset.id);
        for (const zone of zones) {
            assert.ok(zone.x >= -1e-9 && zone.x + zone.w <= 1 + 1e-9, preset.id);
            assert.ok(zone.y >= -1e-9 && zone.y + zone.h <= 1 + 1e-9, preset.id);
        }
        // A point inside each zone hits exactly that zone.
        for (const zone of zones) {
            const hit = E.hitTest(zones, zone.x + zone.w / 2, zone.y + zone.h / 2);
            assert.equal(hit.col, zone.col, preset.id);
            assert.equal(hit.row, zone.row, preset.id);
        }
    }
});

test("zone widths follow the preset ratios", () => {
    const zones = E.zoneRects(E.findPreset("main-stack"), { gap: 0 });
    const main = zones.find(z => z.col === 0);
    const stack = zones.find(z => z.col === 1 && z.row === 0);
    assert.ok(Math.abs(main.w - 0.6667) < 1e-3);
    assert.ok(Math.abs(stack.w - 0.3333) < 1e-3);
    assert.ok(Math.abs(stack.h - 0.5) < 1e-9);
});

test("hit testing maps pixels through the output size", () => {
    const zones = E.zoneRects(E.findPreset("quad"), { gap: 0 });
    // Bottom-right quadrant of a 1920x1080 output.
    const hit = E.hitTestPixels(zones, 1700, 900, 1920, 1080);
    assert.deepEqual([hit.col, hit.row], [1, 1]);
    // Top-left.
    assert.deepEqual([E.hitTestPixels(zones, 10, 10, 1920, 1080).col, E.hitTestPixels(zones, 10, 10, 1920, 1080).row], [0, 0]);
    assert.equal(E.hitTestPixels(zones, 10, 10, 0, 0), null);
});

test("portrait presets split vertically only", () => {
    const zones = E.zoneRects(E.findPreset("portrait-primary"), { gap: 0 });
    assert.equal(zones.length, 2);
    assert.equal(zones[0].w, 1);
    assert.ok(Math.abs(zones[0].h - 0.65) < 1e-9);
    assert.ok(Math.abs(zones[1].h - 0.35) < 1e-9);
});

test("slot counts match the window count and never drop the first column", () => {
    assert.deepEqual(E.slotCounts(E.findPreset("quad"), 4), [2, 2]);
    assert.deepEqual(E.slotCounts(E.findPreset("quad"), 3), [2, 1]);
    assert.deepEqual(E.slotCounts(E.findPreset("quad"), 2), [1, 1]);
    assert.deepEqual(E.slotCounts(E.findPreset("quad"), 1), [1]);
    assert.deepEqual(E.slotCounts(E.findPreset("quad"), 5), [2, 3]);
    assert.deepEqual(E.slotCounts(E.findPreset("triple"), 5), [1, 1, 3]);
});

test("applying a preset reflows structure, widths and row heights", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1), win(3, 0, 2), win(4, 0, 3), win(5, 0, 4)];
    const plan = E.planApplyPreset(windows, E.findPreset("main-stack"));
    assert.equal(plan.error, "");
    assert.deepEqual(plan.counts, [1, 4]);

    const actions = plan.actions.map(a => a.join(" "));
    assert.ok(actions.includes("set-column-width 66.67%"), actions.join("\n"));
    assert.ok(actions.includes("set-column-width 33.33%"));
    // The stack column is split into four rows of 25%.
    assert.ok(actions.includes("focus-window --id 2"));
    assert.ok(actions.includes("set-window-height --id 2 25.00%"));
    assert.ok(actions.includes("set-window-height --id 3 25.00%"));
    // Single-row columns drop manual heights instead.
    assert.ok(actions.includes("reset-window-height --id 1"));
    // Focus ends on the first window.
    assert.equal(actions[actions.length - 1], "focus-window --id 1");
});

test("focus preset centers its single column", () => {
    const plan = E.planApplyPreset([win(1, 0, 0)], E.findPreset("focus"));
    const actions = plan.actions.map(a => a.join(" "));
    assert.ok(actions.includes("center-column"));
});

test("snapping a window puts it in the requested zone slot", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1), win(3, 0, 2)];
    const layout = E.findPreset("quad"); // 2x2
    // Snap window 3 to column 0, row 1 (second slot).
    const plan = E.planSnapToZone(windows, 3, layout, { col: 0, row: 1 });
    assert.equal(plan.error, "");
    assert.deepEqual(plan.zone, { col: 0, row: 1, slot: 1 });

    const actions = plan.actions.map(a => a.join(" "));
    // Window 3 must be focused last (the snapped window keeps focus).
    assert.equal(actions[actions.length - 1], "focus-window --id 3");

    // Visual order after the plan: 1, 3, 2 — recover it from the first column
    // focus and the consume sequence.
    assert.equal(actions[0], "focus-window --id 1");
    // The second slot is fed with 50% height in its column.
    assert.ok(actions.some(a => a.startsWith("set-window-height --id 3")));
});

test("snapping clamps to the last available column and row", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1)];
    const plan = E.planSnapToZone(windows, 2, E.findPreset("ide"), { col: 2, row: 2 });
    assert.equal(plan.error, "");
    assert.ok(plan.zone.col <= 1);
    assert.ok(plan.zone.row <= 1);
});

test("snapping reports when the window is not on the workspace", () => {
    const plan = E.planSnapToZone([win(1, 0, 0)], 99, E.findPreset("dual"), { col: 0, row: 0 });
    assert.equal(plan.actions.length, 0);
    assert.match(plan.error, /目标窗口/);
});

test("snapping can restore the previous focus instead", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1)];
    const plan = E.planSnapToZone(windows, 2, E.findPreset("dual"), { col: 1, row: 0 }, {
        restoreFocus: true,
        previousWindowId: 1
    });
    const actions = plan.actions.map(a => a.join(" "));
    assert.equal(actions[actions.length - 1], "focus-window --id 1");
});

test("drag overlay honours off / always / top-trigger", () => {
    const zones = E.zoneRects(E.findPreset("dual"), { gap: 0 });
    const area = { areaW: 1000, areaH: 800 };

    const off = E.newDragState({ mode: "off" });
    E.updateDrag(off, { ...area, x: 10, y: 10, zones, time: 0 });
    assert.equal(off.visible, false);

    const always = E.newDragState({ mode: "always" });
    E.updateDrag(always, { ...area, x: 10, y: 400, zones, time: 0 });
    assert.equal(always.visible, true);
    assert.equal(always.zone.col, 0);

    const top = E.newDragState({ mode: "top-trigger", topBandPx: 100 });
    E.updateDrag(top, { ...area, x: 10, y: 400, zones, time: 0 });
    assert.equal(top.visible, false);
    E.updateDrag(top, { ...area, x: 10, y: 40, zones, time: 10 });
    assert.equal(top.visible, true);
    assert.equal(top.zone.col, 0);

    const zone = E.endDrag(top);
    assert.equal(zone.col, 0);
    assert.equal(top.visible, false);
    assert.equal(top.zone, null);
});

test("top-trigger delay only shows after the delay elapses", () => {
    const zones = E.zoneRects(E.findPreset("dual"), { gap: 0 });
    const state = E.newDragState({ mode: "top-trigger", topBandPx: 100, showDelayMs: 120 });
    E.updateDrag(state, { areaW: 1000, areaH: 800, x: 10, y: 40, zones, time: 1000 });
    assert.equal(state.visible, false);
    E.updateDrag(state, { areaW: 1000, areaH: 800, x: 10, y: 40, zones, time: 1300 });
    assert.equal(state.visible, true);
});

test("default layout selection follows display, then orientation", () => {
    const config = {
        landscapeLayoutId: "ide",
        portraitLayoutId: "portrait-primary",
        displayLayouts: { "DP-1": "quad" },
        customLayouts: []
    };
    assert.equal(E.layoutForOutput(config, "DP-1", false).id, "quad");
    assert.equal(E.layoutForOutput(config, "eDP-1", false).id, "ide");
    assert.equal(E.layoutForOutput(config, "eDP-1", true).id, "portrait-primary");
    assert.equal(E.layoutForOutput({}, "eDP-1", false).id, "main-stack");
    assert.equal(E.layoutForOutput({}, "eDP-1", true).id, "portrait-split");
});

test("orientation preset sets filter by orientation and accept custom ids", () => {
    const config = {
        landscapePresets: ["dual", "mine"],
        portraitPresets: [],
        customLayouts: [{
            id: "mine",
            name: "自定义",
            code: "C",
            orientation: "landscape",
            columns: [{ widthPct: 100, rows: [100] }]
        }]
    };
    assert.deepEqual(E.presetsForOrientation(config, false).map(p => p.id), ["dual", "mine"]);
    assert.ok(E.presetsForOrientation(config, true).every(p => p.orientation === "portrait"));
});

test("build script quotes every argument and stops on the first failure", () => {
    const plan = { actions: [["focus-window", "--id", "12"], ["set-column-width", "66.67%"], ["spawn-sh", "echo hi"]] };
    const script = E.buildScript(plan);
    assert.equal(script, [
        "set -e",
        "niri msg action focus-window --id 12",
        "niri msg action set-column-width 66.67%",
        "niri msg action spawn-sh 'echo hi'"
    ].join("\n"));
    assert.equal(E.shellQuote("a'b"), "'a'\\''b'");
    assert.equal(E.buildScript({ actions: [] }), "set -e");
});

test("percent formatting keeps two decimals for niri", () => {
    assert.equal(E.percent(66.666), "66.67%");
    assert.equal(E.percent(100), "100.00%");
});

test("layout clamps and normalization tolerate sloppy custom layouts", () => {
    const widths = E.normalizedWidths([{ widthPct: 2 }, { widthPct: 1 }]);
    assert.ok(Math.abs(widths[0] - 66.6667) < 1e-3);
    const rows = E.normalizedRows([0, 0]);
    assert.deepEqual(rows, [50, 50]);
    assert.equal(E.layoutById({ customLayouts: [] }, "nope"), null);
});
