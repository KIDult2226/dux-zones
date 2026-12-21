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

    // Visual order after the plan: 1, 3, 2. The order is fixed by
    // move-column-to-first walked in reverse, so the focused ids are 2, 3, 1.
    const moved = [];
    for (let i = 0; i < actions.length; i++) {
        if (actions[i] === "move-column-to-first")
            moved.push(actions[i - 1]);
    }
    assert.deepEqual(moved, [
        "focus-window --id 2",
        "focus-window --id 3",
        "focus-window --id 1"
    ]);
    // The second slot is fed with 50% height in its column.
    assert.ok(actions.some(a => a.startsWith("set-window-height --id 3")));
});

test("snapping clamps to the last available column and row", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1)];
    const plan = E.planSnapToZone(windows, 2, E.findPreset("ide"), { col: 2, row: 2 }, {
        sparseZonesPolicy: "tile"
    });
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

test("off disables the overlay, selector shows it while dragging", () => {
    const area = { areaW: 1000, areaH: 800 };

    const off = E.newDragState({ mode: "off" });
    E.updateDrag(off, { ...area, x: 10, y: 10 });
    assert.equal(off.visible, false);
    assert.equal(off.selector, null);

    const layouts = [
        { id: "dual", name: "Dual", zones: E.zoneRects(E.findPreset("dual"), { gap: 0 }) },
        { id: "quad", name: "Quad", zones: E.zoneRects(E.findPreset("quad"), { gap: 0 }) }
    ];
    const state = E.newDragState({ mode: "selector", showGrid: true, layouts, defaultLayoutId: "dual" });
    E.updateDrag(state, { ...area, x: 500, y: 400 });
    assert.equal(state.visible, true);
    assert.equal(state.active, true);
    assert.equal(state.activeLayoutId, "dual");
    assert.ok(state.zone);
    assert.equal(state.zone.col, 0);
});

test("strip visibility alone does not activate Dux Zones", () => {
    const area = { areaW: 1280, areaH: 800 };
    const layouts = [
        { id: "dual", name: "Dual", zones: E.zoneRects(E.findPreset("dual"), { gap: 0 }) },
        { id: "quad", name: "Quad", zones: E.zoneRects(E.findPreset("quad"), { gap: 0 }) }
    ];
    const state = E.newDragState({ mode: "selector", showGrid: false, layouts, defaultLayoutId: "dual" });

    // Pointer over the workspace: strip is visible as an affordance, but niri
    // should keep its native arrangement.
    E.updateDrag(state, { ...area, x: 300, y: 400 });
    assert.equal(state.visible, true);
    assert.equal(state.active, false);
    assert.equal(state.zone, null);

    const rect = E.selectorRect(area.areaW, layouts.length);
    // Inside the strip's outer padding activates Dux Zones even though it is
    // not on a thumbnail cell.
    E.updateDrag(state, { ...area, x: rect.x + 2, y: rect.y + 2 });
    assert.equal(state.active, true);
    assert.equal(state.zone, null);
    assert.equal(state.selectorHover, -1);

    // Moving back out deactivates it again.
    E.updateDrag(state, { ...area, x: 300, y: 400 });
    assert.equal(state.active, false);
    assert.equal(state.zone, null);

    // A mini cell activates both the strip and a snap target.
    const cell = E.selectorCellRect(rect, 1, layouts[1].zones[0]);
    E.updateDrag(state, { ...area, x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 });
    assert.equal(state.active, true);
    assert.deepEqual(state.selectorZone, { col: 0, row: 0 });
    assert.ok(state.zone);

    E.cancelDrag(state);
    assert.equal(state.active, false);
    assert.equal(state.zone, null);
    assert.equal(state.visible, false);
});

test("selectorContains matches the visible strip bounds", () => {
    const rect = E.selectorRect(1000, 5);
    assert.equal(E.selectorContains(rect, rect.x, rect.y), true);
    assert.equal(E.selectorContains(rect, rect.x + rect.w, rect.y + rect.h), true);
    assert.equal(E.selectorContains(rect, rect.x - 1, rect.y), false);
    assert.equal(E.selectorContains(rect, rect.x, rect.y + rect.h + 1), false);
    assert.equal(E.selectorContains(null, 0, 0), false);
});

test("hovering a thumbnail switches the layout and clears the zone", () => {
    const area = { areaW: 1000, areaH: 800 };
    const layouts = [
        { id: "dual", name: "Dual", zones: E.zoneRects(E.findPreset("dual"), { gap: 0 }) },
        { id: "quad", name: "Quad", zones: E.zoneRects(E.findPreset("quad"), { gap: 0 }) }
    ];
    const state = E.newDragState({ mode: "selector", showGrid: true, layouts, defaultLayoutId: "dual" });
    E.updateDrag(state, { ...area, x: 500, y: 400 });

    const rect = E.selectorRect(area.areaW, layouts.length);
    const second = rect.thumbs[1];
    E.updateDrag(state, { ...area, x: second.x + 1, y: second.y + 1 });
    assert.equal(state.selectorHover, 1);
    assert.equal(state.activeLayoutId, "quad");
    assert.equal(state.zone, null, "thumbnail padding is not a zone");

    // Back over the full-screen grid: now hit-tested against the quad layout.
    E.updateDrag(state, { ...area, x: 100, y: 400 });
    assert.ok(state.zone);
    assert.equal(state.zone.col, 0);

    const zone = E.endDrag(state);
    assert.ok(zone);
    assert.equal(state.visible, false);
});

test("selector geometry is centred, uses thumbnails, and misses the padding", () => {
    const rect = E.selectorRect(1000, 5);
    assert.equal(rect.w, 5 * 64 + 4 * 8 + 20);
    assert.equal(rect.h, 68);
    assert.equal(rect.x, Math.round((1000 - rect.w) / 2));
    assert.equal(rect.thumbs.length, 5);
    assert.equal(E.hitSelector(rect, rect.x + 2, rect.y + 2), -1);
    assert.equal(E.hitSelector(rect, 999, 999), -1);
    assert.equal(E.hitSelector(null, 0, 0), -1);
    assert.equal(E.selectorRect(0, 5), null);
    assert.equal(E.selectorRect(1000, 0), null);
    assert.equal(E.selectorRect(1000, -1), null);
    assert.equal(rect.thumbs[0].x, rect.x + rect.pad);
    assert.equal(rect.thumbs[1].x, rect.thumbs[0].x + rect.thumbW + rect.gap);
});

test("a mini cell in the strip picks layout and zone in one move", () => {
    const area = { areaW: 1280, areaH: 800 };
    const layouts = [
        { id: "dual", name: "Dual", zones: E.zoneRects(E.findPreset("dual"), { gap: 0 }) },
        { id: "quad", name: "Quad", zones: E.zoneRects(E.findPreset("quad"), { gap: 0 }) }
    ];
    const rect = E.selectorRect(area.areaW, layouts.length);
    const quadZones = layouts[1].zones;
    const target = quadZones.find(zone => zone.col === 1 && zone.row === 1);
    const cell = E.selectorCellRect(rect, 1, target);
    const state = E.newDragState({ mode: "selector", showGrid: false, layouts, defaultLayoutId: "dual" });

    E.updateDrag(state, { ...area, x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 });
    assert.equal(state.activeLayoutId, "quad");
    assert.deepEqual(state.selectorZone, { col: 1, row: 1 });
    assert.ok(state.zone);

    const zone = E.endDrag(state);
    assert.equal(zone.col, 1);
    assert.equal(zone.row, 1);
});

test("with the full-screen grid off, only strip cells can snap", () => {
    const area = { areaW: 1280, areaH: 800 };
    const layouts = [
        { id: "dual", name: "Dual", zones: E.zoneRects(E.findPreset("dual"), { gap: 0 }) }
    ];
    const off = E.newDragState({ mode: "selector", showGrid: false, layouts, defaultLayoutId: "dual" });
    E.updateDrag(off, { ...area, x: 300, y: 400 });
    assert.equal(off.visible, true, "the strip stays available during the drag");
    assert.equal(off.active, false, "workspace pointer leaves niri in charge");
    assert.equal(off.zone, null);
    assert.equal(E.endDrag(off), null);

    const on = E.newDragState({ mode: "selector", showGrid: true, layouts, defaultLayoutId: "dual" });
    E.updateDrag(on, { ...area, x: 300, y: 400 });
    assert.ok(on.zone);
    assert.equal(on.zone.col, 0);
    assert.equal(on.active, true);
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

const floatingWin = (id, col, row) => ({
    id,
    is_floating: true,
    is_minimized: false,
    layout: { pos_in_scrolling_layout: [col, row] }
});

test("plan widths keep the preset ratios for the columns that exist", () => {
    assert.deepEqual(E.planWidths(E.findPreset("dual"), 1), [50]);
    assert.deepEqual(E.planWidths(E.findPreset("main-stack"), 2).map(Math.round), [67, 33]);
    // A sloppy preset is renormalised over its own columns, not over the plan.
    assert.deepEqual(E.planWidths({ columns: [{ widthPct: 70 }, { widthPct: 20 }] }, 2).map(Math.round), [78, 22]);
    assert.deepEqual(E.planWidths({ columns: [] }, 2), [100, 100]);
});

test("snapping a floating window tiles it before reshaping the columns", () => {
    const windows = [win(1, 0, 0), floatingWin(2, 0, 1)];
    const plan = E.planSnapToZone(windows, 2, E.findPreset("dual"), { col: 1, row: 0 }, {
        floatingPolicy: "tile"
    });

    assert.equal(plan.error, "");
    const actions = plan.actions.map(a => a.join(" "));
    assert.equal(actions[0], "focus-window --id 2");
    assert.equal(actions[1], "move-window-to-tiling --id 2");
    assert.ok(actions.indexOf("expel-window-from-column") > 1, actions.join("\n"));
    assert.ok(actions.indexOf("move-window-to-tiling --id 2") < actions.indexOf("set-column-width 50.00%"));
    // The floating window was pulled into the plan, so both columns exist.
    assert.deepEqual(plan.counts, [1, 1]);
    assert.equal(actions[actions.length - 1], "focus-window --id 2");
});

test("a floating-only workspace can still apply a preset in tile mode", () => {
    const plan = E.planApplyPreset([floatingWin(7, 0, 0)], E.findPreset("dual"), {
        floatingPolicy: "tile"
    });

    assert.equal(plan.error, "");
    const actions = plan.actions.map(a => a.join(" "));
    assert.equal(actions[0], "focus-window --id 7");
    assert.equal(actions[1], "move-window-to-tiling --id 7");
    assert.ok(actions.includes("set-column-width 50.00%"), actions.join("\n"));
    assert.equal(actions[actions.length - 1], "focus-window --id 7");
});

test("apply-layout names the floating target so tile mode includes it", () => {
    const windows = [win(1, 0, 0), floatingWin(2, 0, 1)];
    const plan = E.planApplyPreset(windows, E.findPreset("dual"), {
        floatingPolicy: "tile",
        targetWindowId: 2
    });

    const actions = plan.actions.map(a => a.join(" "));
    assert.equal(actions[0], "focus-window --id 2");
    assert.equal(actions[1], "move-window-to-tiling --id 2");
    assert.ok(actions.includes("set-column-width 50.00%"), actions.join("\n"));
});

test("keep-floating snaps size and move the window with pixel geometry", () => {
    const layout = E.findPreset("dual");
    const windows = [floatingWin(4, 0, 0)];

    const left = E.planSnapToZone(windows, 4, layout, { col: 0, row: 0 }, {
        floatingPolicy: "keep-floating",
        areaW: 1920,
        areaH: 1080
    });
    assert.equal(left.error, "");
    assert.deepEqual(left.actions.map(a => a.join(" ")), [
        "focus-window --id 4",
        "set-window-width --id 4 960",
        "set-window-height --id 4 1080",
        "move-floating-window --id 4 -x 0 -y 0"
    ]);

    const right = E.planSnapToZone(windows, 4, layout, { col: 1, row: 0 }, {
        floatingPolicy: "keep-floating",
        areaW: 1920,
        areaH: 1080
    });
    const actions = right.actions.map(a => a.join(" "));
    assert.deepEqual(actions, [
        "focus-window --id 4",
        "set-window-width --id 4 960",
        "set-window-height --id 4 1080",
        "move-floating-window --id 4 -x 960 -y 0"
    ]);
    assert.ok(!actions.includes("move-window-to-tiling --id 4"));
});

test("keep-floating preset places only the target floating window", () => {
    const windows = [floatingWin(1, 0, 0), floatingWin(2, 0, 1)];
    const plan = E.planApplyPreset(windows, E.findPreset("dual"), {
        floatingPolicy: "keep-floating",
        targetWindowId: 2,
        areaW: 1920,
        areaH: 1080
    });

    assert.equal(plan.error, "");
    const actions = plan.actions.map(a => a.join(" "));
    assert.deepEqual(actions, [
        "focus-window --id 2",
        "set-window-width --id 2 960",
        "set-window-height --id 2 1080",
        "move-floating-window --id 2 -x 0 -y 0"
    ]);
    // The other floating window keeps its size and position: no action names it.
    assert.ok(actions.every(action => !action.includes("--id 1")), actions.join("\n"));

    // With a single floating window it is an implicit target.
    const single = E.planApplyPreset([floatingWin(5, 0, 0)], E.findPreset("dual"), {
        floatingPolicy: "keep-floating",
        areaW: 1920,
        areaH: 1080
    });
    assert.equal(single.actions.length, 4);

    // Two floaters and no target: genuinely nothing to do.
    const none = E.planApplyPreset(windows, E.findPreset("dual"), {
        floatingPolicy: "keep-floating",
        areaW: 1920,
        areaH: 1080
    });
    assert.deepEqual(none.actions, []);
    assert.match(none.error, /浮动/);
});

test("snapping the rightmost window to column 0 reorders with move-column-to-first", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1), win(3, 1, 0)];
    const plan = E.planSnapToZone(windows, 3, E.findPreset("main-stack"), { col: 0, row: 0 });

    assert.equal(plan.error, "");
    assert.deepEqual(plan.counts, [1, 2]);
    const actions = plan.actions.map(a => a.join(" "));

    // Expel every window into a single-window column (starting from the
    // current rightmost/bottom-most one), then pull columns left in reverse.
    assert.deepEqual(actions.slice(0, 12), [
        "focus-window --id 3",
        "expel-window-from-column",
        "focus-window --id 2",
        "expel-window-from-column",
        "focus-window --id 1",
        "expel-window-from-column",
        "focus-window --id 2",
        "move-column-to-first",
        "focus-window --id 1",
        "move-column-to-first",
        "focus-window --id 3",
        "move-column-to-first"
    ]);

    // Merging into multi-row columns happens only after the order is fixed.
    const lastMove = actions.lastIndexOf("move-column-to-first");
    const firstConsume = actions.indexOf("consume-window-into-column");
    assert.ok(firstConsume > lastMove, actions.join("\n"));

    assert.ok(actions.includes("set-column-width 66.67%"), actions.join("\n"));
    assert.equal(actions[actions.length - 1], "focus-window --id 3");
});

test("a single window snapped to a half-width zone keeps the preset width", () => {
    const layout = E.findPreset("dual");

    const left = E.planSnapToZone([win(1, 0, 0)], 1, layout, { col: 0, row: 0 });
    assert.equal(left.error, "");
    const leftActions = left.actions.map(a => a.join(" "));
    assert.ok(leftActions.includes("set-column-width 50.00%"), leftActions.join("\n"));
    assert.ok(!leftActions.includes("set-column-width 100.00%"));
    assert.deepEqual(left.widths, [50]);
    assert.deepEqual(left.counts, [1]);

    // The right half of a two-column layout needs an empty column to its left,
    // which niri cannot express; the sparse policy floats it into place.
    const right = E.planSnapToZone([win(1, 0, 0)], 1, layout, { col: 1, row: 0 }, {
        zoneGapPx: 4
    });
    const rightActions = right.actions.map(a => a.join(" "));
    assert.equal(right.floating, true);
    assert.ok(rightActions.includes("move-floating-window --id 1 -x 50.00% -y 0.00%"));
    assert.ok(rightActions.includes("set-window-width --id 1 50.00%"));
    assert.ok(rightActions.includes("move-floating-window --id 1 -x +4 -y +4"));
});

test("keep-floating reports instead of emitting invalid actions", () => {
    const tiled = E.planSnapToZone([win(1, 0, 0)], 1, E.findPreset("dual"), { col: 0, row: 0 }, {
        floatingPolicy: "keep-floating",
        areaW: 1920,
        areaH: 1080
    });
    assert.deepEqual(tiled.actions, []);
    assert.match(tiled.error, /浮动窗口/);

    const noArea = E.planSnapToZone([floatingWin(4, 0, 0)], 4, E.findPreset("dual"), { col: 0, row: 0 }, {
        floatingPolicy: "keep-floating"
    });
    assert.deepEqual(noArea.actions, []);
    assert.match(noArea.error, /尺寸/);
});

test("splitting visits the current columns bottom-up, not the requested order", () => {
    // One column, top to bottom: 3, 4, 2, 1. `expel-window-from-column`
    // expels the column's bottom window, so the visited window must be the
    // bottom one at that moment: 1, 2, 4, 3.
    const windows = [win(3, 0, 0), win(4, 0, 1), win(2, 0, 2), win(1, 0, 3)];
    const plan = E.planSnapToZone(windows, 1, E.findPreset("main-stack"), { col: 0, row: 0 });

    const actions = plan.actions.map(a => a.join(" "));
    const expels = [];
    for (let i = 0; i < actions.length; i++) {
        if (actions[i] === "expel-window-from-column")
            expels.push(actions[i - 1]);
    }
    assert.deepEqual(expels, [
        "focus-window --id 1",
        "focus-window --id 2",
        "focus-window --id 4",
        "focus-window --id 3"
    ]);
    assert.equal(actions[actions.length - 1], "focus-window --id 1");
});

test("the first column group is merged after the split too", () => {
    // quad with three windows gives counts [2, 1]; the first group must be
    // merged explicitly now that step 1 split every column.
    const plan = E.planSnapToZone([win(1, 0, 0), win(2, 0, 1), win(3, 0, 2)], 3, E.findPreset("quad"), { col: 0, row: 1 });
    assert.deepEqual(plan.counts, [2, 1]);

    const actions = plan.actions.map(a => a.join(" "));
    const consume = actions.indexOf("consume-window-into-column");
    assert.ok(consume > 0, actions.join("\n"));
    assert.equal(actions[consume - 1], "focus-window --id 1");
    assert.ok(consume < actions.indexOf("set-column-width 50.00%"));
    // The two windows of the first column get 50% heights each.
    assert.ok(actions.includes("set-window-height --id 1 50.00%"));
    assert.ok(actions.includes("set-window-height --id 3 50.00%"));
});

test("widths are applied after every structural move (niri's drop width loses)", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1), win(3, 0, 2)];
    const layout = E.findPreset("quad");
    const plan = E.planSnapToZone(windows, 3, layout, { col: 1, row: 1 }, {
        sparseZonesPolicy: "tile"
    });
    const actions = plan.actions;
    const lastStructural = actions.reduce((last, action, index) => {
        const name = action[0];
        return ["expel-window-from-column", "move-column-to-first", "consume-window-into-column", "move-window-to-tiling"].includes(name)
            ? index
            : last;
    }, -1);
    const lastWidth = actions.reduce((last, action, index) => action[0] === "set-column-width" ? index : last, -1);
    assert.ok(lastWidth > lastStructural, "set-column-width must run after the drop's structural moves");
});

test("a lone window dragged to a right column is floated into that exact zone", () => {
    const windows = [win(1, 0, 0)];
    const plan = E.planSnapToZone(windows, 1, E.findPreset("right-main"), { col: 1, row: 0 }, {
        zoneGapPx: 4
    });
    assert.equal(plan.floating, true);
    const actions = plan.actions.map(a => a.join(" "));
    assert.ok(actions.some(a => a.startsWith("move-window-to-floating")));
    // Right-main proportions, then niri's native outer gap (4px) as pixel
    // adjustments, exactly like a lone native tile.
    assert.ok(actions.includes("move-floating-window --id 1 -x 33.33% -y 0.00%"));
    assert.ok(actions.includes("set-window-width --id 1 66.67%"));
    assert.ok(actions.includes("set-window-height --id 1 100.00%"));
    assert.ok(actions.includes("move-floating-window --id 1 -x +4 -y +4"));
    assert.ok(actions.includes("set-window-width --id 1 -8"));
    assert.ok(actions.includes("set-window-height --id 1 -8"));
});

test("sparseZonesPolicy=tile keeps the old best-effort tiling", () => {
    const windows = [win(1, 0, 0)];
    const plan = E.planSnapToZone(windows, 1, E.findPreset("right-main"), { col: 1, row: 0 }, {
        areaW: 1280,
        areaH: 800,
        sparseZonesPolicy: "tile"
    });
    assert.notEqual(plan.floating, true);
    const names = plan.actions.map(a => a[0]);
    assert.ok(names.includes("set-column-width"));
    assert.ok(!names.includes("move-window-to-floating"));
    assert.equal(plan.widths[0], 33.33);
});

test("with enough windows the right column still tiles normally", () => {
    const windows = [win(1, 0, 0), win(2, 0, 1)];
    const plan = E.planSnapToZone(windows, 2, E.findPreset("right-main"), { col: 1, row: 0 }, {
        areaW: 1280,
        areaH: 800
    });
    assert.notEqual(plan.floating, true);
    const setWidth = plan.actions.filter(a => a[0] === "set-column-width").map(a => a[1]);
    assert.deepEqual(setWidth, ["33.33%", "66.67%"]);
});

// --- authoritative drop snapshot -------------------------------------------

function snapWin(id, workspace, col, row, floating = false) {
    return {
        id,
        workspace_id: workspace,
        is_floating: floating,
        is_minimized: false,
        layout: { pos_in_scrolling_layout: [col, row] }
    };
}

test("snapshotWorkspace locates the window and its post-drop workspace", () => {
    const snapshot = [
        snapWin(1, 10, 2, 0),
        snapWin(2, 10, 0, 0),
        snapWin(3, 11, 0, 0)
    ];
    const found = E.snapshotWorkspace(snapshot, 1);
    assert.equal(found.workspaceId, 10);
    assert.deepEqual(found.windows.map(w => w.id), [2, 1]);
});

test("snapshotWorkspace tolerates string ids from JSON", () => {
    const snapshot = [snapWin(7, 10, 0, 0)];
    assert.equal(E.snapshotWorkspace(snapshot, "7").workspaceId, 10);
});

test("snapshotWorkspace returns null when the window disappeared", () => {
    assert.equal(E.snapshotWorkspace([snapWin(2, 10, 0, 0)], 1), null);
    assert.equal(E.snapshotWorkspace([], 1), null);
    assert.equal(E.snapshotWorkspace(null, 1), null);
});

test("snapshotWorkspace follows a window that crossed outputs", () => {
    const snapshot = [
        snapWin(1, 20, 0, 0),
        snapWin(5, 20, 1, 0),
        snapWin(9, 10, 0, 0)
    ];
    const found = E.snapshotWorkspace(snapshot, 1);
    assert.equal(found.workspaceId, 20);
    assert.deepEqual(found.windows.map(w => w.id), [1, 5]);
});

test("snapshotWorkspace never leaks windows from another workspace", () => {
    const snapshot = [snapWin(1, 10, 0, 0), snapWin(2, 10, 1, 0), snapWin(3, 11, 0, 0)];
    const found = E.snapshotWorkspace(snapshot, 1);
    assert.equal(found.windows.length, 2);
    assert.ok(found.windows.every(w => w.workspace_id === 10));
});

// --- cancel is a terminal state --------------------------------------------

test("normalizePhase lowercases cancel and keeps the known phases", () => {
    assert.equal(E.normalizePhase("cancel"), "cancel");
    assert.equal(E.normalizePhase("CANCEL"), "cancel");
    assert.equal(E.normalizePhase("begin"), "begin");
    assert.equal(E.normalizePhase("end"), "end");
    assert.equal(E.normalizePhase(undefined), "update");
    assert.equal(E.normalizePhase("something-else"), "update");
});

test("cancelDrag hides every overlay field and nothing else", () => {
    const state = E.newDragState({ mode: "selector", showGrid: true });
    state.visible = true;
    state.zone = { col: 1, row: 0 };
    state.selector = { x: 10, y: 10, w: 100, h: 100 };
    state.selectorHover = 2;
    state.selectorZone = { col: 0, row: 0 };
    state.activeLayoutId = "right-main";

    E.cancelDrag(state);

    assert.equal(state.visible, false);
    assert.equal(state.zone, null);
    assert.equal(state.selector, null);
    assert.equal(state.selectorHover, -1);
    assert.equal(state.selectorZone, null);
    // The drag configuration is reused by the next drag; cancel must not wipe it.
    assert.equal(state.activeLayoutId, "right-main");
    assert.ok(state.config);
    assert.equal(E.cancelDrag(null), undefined);
});

test("isStaleUpdate rejects an event for another window", () => {
    const state = E.newDragState({});
    state.windowId = 5;
    assert.equal(E.isStaleUpdate(state, 6), true);
    assert.equal(E.isStaleUpdate(state, "6"), true);
    assert.equal(E.isStaleUpdate(state, 5), false);
    assert.equal(E.isStaleUpdate(state, "5"), false);
    assert.equal(E.isStaleUpdate(state, -1), false);
    assert.equal(E.isStaleUpdate(E.newDragState({}), 6), false);
    assert.equal(E.isStaleUpdate(null, 6), false);
});

test("a cancelled drag's state cannot be turned into a snap plan", () => {
    const state = E.newDragState({ mode: "selector", showGrid: true });
    state.visible = true;
    state.zone = { col: 1, row: 0 };
    state.windowId = 5;
    E.cancelDrag(state);
    assert.equal(E.endDrag(state), null);
    assert.equal(state.visible, false);
});

test("moves follow the grabbed window across displays, not the last occupant of a display", () => {
    const old = { windowId: 23, output: "DSI-1" };
    assert.equal(E.routeDrag(old, "begin", 41, "DP-1"), "begin");
    const current = { windowId: 41, output: "DP-1" };
    assert.equal(E.routeDrag(current, "cancel", 23, "DP-1"), "ignore");
    assert.equal(E.routeDrag(current, "update", 41, "DSI-1"), "cross");
    assert.equal(E.routeDrag(current, "end", 41, "DSI-1"), "cross");
    assert.equal(E.routeDrag(current, "cancel", 41, "DSI-1"), "cancel");
    assert.equal(E.routeDrag(null, "update", 41, "DP-1"), "ignore");
    assert.equal(E.routeDrag(null, "end", 41, "DSI-1"), "ignore");
});


test("Dux Zones turns niri native arrangement off while its drag mode is active", () => {
    assert.deepEqual(
        E.nativeArrangementCommand(true),
        ["niri", "msg", "action", "set-native-window-arrangement", "--enabled", "false"]
    );
    assert.deepEqual(
        E.nativeArrangementCommand(false),
        ["niri", "msg", "action", "set-native-window-arrangement", "--enabled", "true"]
    );
});

test("a restored window dropped on another output is moved there before planning", () => {
    assert.deepEqual(
        E.moveWindowToMonitorCommand(42, "eDP-1"),
        ["niri", "msg", "action", "move-window-to-monitor", "--id", "42", "eDP-1"]
    );
});

test("Dux Zones only owns niri's arrangement while the pointer is in its region", () => {
    const area = { areaW: 1280, areaH: 800 };
    const layouts = [
        { id: "dual", name: "Dual", zones: E.zoneRects(E.findPreset("dual"), { gap: 0 }) }
    ];
    const state = E.newDragState({ mode: "selector", showGrid: false, layouts, defaultLayoutId: "dual" });
    const rect = E.selectorRect(area.areaW, layouts.length);

    E.updateDrag(state, { ...area, x: 100, y: 400 });
    assert.equal(state.active, false);
    assert.deepEqual(
        E.nativeArrangementCommand(state.active),
        ["niri", "msg", "action", "set-native-window-arrangement", "--enabled", "true"]
    );

    E.updateDrag(state, { ...area, x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
    assert.equal(state.active, true);
    assert.deepEqual(
        E.nativeArrangementCommand(state.active),
        ["niri", "msg", "action", "set-native-window-arrangement", "--enabled", "false"]
    );

    E.endDrag(state);
    assert.equal(state.active, false);
    assert.equal(E.arrangementActiveForMode("selector"), true);
    assert.equal(E.arrangementActiveForMode(undefined), true);
    assert.equal(E.arrangementActiveForMode("off"), false);
    assert.deepEqual(
        E.nativeArrangementCommand(E.arrangementActiveForMode("off")),
        ["niri", "msg", "action", "set-native-window-arrangement", "--enabled", "true"]
    );
});
