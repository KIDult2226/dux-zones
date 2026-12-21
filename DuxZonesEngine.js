// Dux Zones engine.
//
// Pure JavaScript with no QML or compositor dependency, so the geometry, the
// snap plans and the drag-trigger state machine are all unit-testable with
// plain `node --test`.
//
// A layout is a list of columns with a width percentage, and each column holds
// one or more rows with a height percentage:
//
//   { id: "main-stack", columns: [
//       { widthPct: 66.67, rows: [100] },
//       { widthPct: 33.33, rows: [50, 50] },
//   ] }
//
// Niri is a scrolling tiling compositor, so a "zone" is not a free rectangle:
// it maps onto (column index, window index inside the column). Widths use
// `set-column-width`, rows use `set-window-height`, and the window structure
// itself is reshaped with consume/expel plus window reordering.

var PRESETS = [
    {
        id: "dual",
        name: "双列",
        code: "2",
        orientation: "landscape",
        columns: [
            { widthPct: 50, rows: [100] },
            { widthPct: 50, rows: [100] }
        ]
    },
    {
        id: "triple",
        name: "三列",
        code: "3",
        orientation: "landscape",
        columns: [
            { widthPct: 33.33, rows: [100] },
            { widthPct: 33.33, rows: [100] },
            { widthPct: 33.33, rows: [100] }
        ]
    },
    {
        id: "left-main",
        name: "左主栏",
        code: "L",
        orientation: "landscape",
        columns: [
            { widthPct: 66.67, rows: [100] },
            { widthPct: 33.33, rows: [100] }
        ]
    },
    {
        id: "right-main",
        name: "右主栏",
        code: "R",
        orientation: "landscape",
        columns: [
            { widthPct: 33.33, rows: [100] },
            { widthPct: 66.67, rows: [100] }
        ]
    },
    {
        id: "main-stack",
        name: "主栏 + 堆叠",
        code: "MS",
        orientation: "landscape",
        columns: [
            { widthPct: 66.67, rows: [100] },
            { widthPct: 33.33, rows: [50, 50] }
        ]
    },
    {
        id: "ide",
        name: "IDE",
        code: "IDE",
        orientation: "landscape",
        columns: [
            { widthPct: 50, rows: [100] },
            { widthPct: 25, rows: [100] },
            { widthPct: 25, rows: [100] }
        ]
    },
    {
        id: "quad",
        name: "四宫格",
        code: "4",
        orientation: "landscape",
        columns: [
            { widthPct: 50, rows: [50, 50] },
            { widthPct: 50, rows: [50, 50] }
        ]
    },
    {
        id: "focus",
        name: "居中专注",
        code: "F",
        orientation: "landscape",
        center: true,
        columns: [{ widthPct: 50, rows: [100] }]
    },
    {
        id: "portrait-split",
        name: "竖屏上下",
        code: "P2",
        orientation: "portrait",
        columns: [{ widthPct: 100, rows: [50, 50] }]
    },
    {
        id: "portrait-primary",
        name: "竖屏主区",
        code: "P65",
        orientation: "portrait",
        columns: [{ widthPct: 100, rows: [65, 35] }]
    }
];

function clone(layout) {
    return {
        id: layout.id,
        name: layout.name,
        code: layout.code,
        orientation: layout.orientation,
        center: !!layout.center,
        columns: layout.columns.map(function (column) {
            return {
                widthPct: Number(column.widthPct),
                rows: column.rows.map(function (row) {
                    return Number(row);
                })
            };
        })
    };
}

function findPreset(id) {
    for (var i = 0; i < PRESETS.length; i++) {
        if (PRESETS[i].id === id)
            return PRESETS[i];
    }
    return null;
}

function allLayouts(config) {
    var layouts = PRESETS.map(clone);
    var custom = (config && config.customLayouts) || [];
    for (var i = 0; i < custom.length; i++)
        layouts.push(clone(custom[i]));
    return layouts;
}

function layoutById(config, id) {
    var layouts = allLayouts(config);
    for (var i = 0; i < layouts.length; i++) {
        if (layouts[i].id === id)
            return layouts[i];
    }
    return null;
}

// Rounds a percentage for niri's KDL/IPC arguments ("66.67%").
function percent(value) {
    return (Math.round(Number(value) * 100) / 100).toFixed(2) + "%";
}

// Column widths of a layout, normalized to 100% over the columns that exist.
function normalizedWidths(columns) {
    var widths = columns.map(function (column) {
        return Math.max(0.01, Number(column.widthPct) || 0);
    });
    var total = 0;
    for (var i = 0; i < widths.length; i++)
        total += widths[i];
    if (total <= 0)
        return widths.map(function () {
            return 100 / widths.length;
        });
    return widths.map(function (width) {
        return width * 100 / total;
    });
}

// Column widths for the columns a plan actually uses. The preset is
// normalized over all of its own columns first, then cut down to the columns
// that exist: a missing trailing column never stretches its neighbours, which
// is what keeps a lone window in a half-width zone at 50% instead of 100%.
function planWidths(layout, columnCount) {
    var widths = normalizedWidths((layout && layout.columns) || []);
    var count = Math.max(1, columnCount | 0);
    while (widths.length < count) {
        var last = widths.length ? widths[widths.length - 1] : 100;
        widths.push(last);
    }
    return widths.slice(0, count);
}

// Row heights of one column, normalized to 100%.
function normalizedRows(rows) {
    var heights = rows.map(function (row) {
        return Math.max(0.01, Number(row) || 0);
    });
    var total = 0;
    for (var i = 0; i < heights.length; i++)
        total += heights[i];
    if (total <= 0)
        return heights.map(function () {
            return 100 / heights.length;
        });
    return heights.map(function (height) {
        return height * 100 / total;
    });
}

// Zone rectangles as fractions of the work area, plus a small preview gap so
// the picker reads as separate cells rather than one block.
function zoneRects(layout, options) {
    options = options || {};
    var gap = options.gap === undefined ? 0.012 : options.gap;
    var widths = normalizedWidths(layout.columns);
    var count = layout.columns.length;
    var available = 1 - gap * Math.max(0, count - 1);
    var zones = [];
    var x = 0;

    for (var col = 0; col < count; col++) {
        var column = layout.columns[col];
        var columnW = available * widths[col] / 100;
        var heights = normalizedRows(column.rows);
        var rows = column.rows.length;
        var rowsAvailable = 1 - gap * Math.max(0, rows - 1);
        var y = 0;

        for (var row = 0; row < rows; row++) {
            var cellH = rowsAvailable * heights[row] / 100;
            zones.push({
                col: col,
                row: row,
                x: x,
                y: y,
                w: columnW,
                h: cellH,
                columnPct: widths[col],
                rowPct: heights[row],
                label: zoneLabel(col, row, count, rows, widths[col], heights[row])
            });
            y += cellH + gap;
        }

        x += columnW + gap;
    }

    return zones;
}

function zoneLabel(col, row, columnCount, rowCount, columnPct, rowPct) {
    var columnName = columnCount === 1 ? "全宽" : "第" + (col + 1) + "列";
    var size = Math.round(columnPct) + "%";
    if (rowCount > 1)
        size += " × " + Math.round(rowPct) + "%";
    if (row === 0)
        return columnName + " " + size;
    return columnName + " " + (row + 1) + " " + size;
}

// Topmost zone containing (x, y), where x/y are fractions of the work area in
// [0, 1]. Used by the overlay and by the picker's hit testing.
function hitTest(zones, x, y) {
    for (var i = 0; i < zones.length; i++) {
        var zone = zones[i];
        if (x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h)
            return zone;
    }
    return null;
}

// Zone under a pointer in output-local logical pixels.
function hitTestPixels(zones, x, y, areaW, areaH) {
    if (areaW <= 0 || areaH <= 0)
        return null;
    return hitTest(zones, x / areaW, y / areaH);
}

// How many windows each column should hold for `n` windows: start from the
// layout's own row counts, then drop or add rows at the end so the total
// matches. Columns never end up empty while windows remain.
function slotCounts(layout, n) {
    n = Math.max(0, n | 0);
    var desired = layout.columns.map(function (column) {
        return column.rows.length;
    });
    if (n === 0)
        return desired.map(function () {
            return 0;
        });

    var total = 0;
    for (var i = 0; i < desired.length; i++)
        total += desired[i];

    while (total > n) {
        var dropped = false;
        for (var j = desired.length - 1; j >= 0; j--) {
            if (desired[j] > 1) {
                desired[j]--;
                total--;
                dropped = true;
                break;
            }
        }
        if (!dropped) {
            desired.pop();
            total--;
        }
        if (desired.length === 0) {
            desired = [0];
            total = 0;
        }
    }

    while (total < n) {
        desired[desired.length - 1]++;
        total++;
    }

    return desired;
}

function cancelDrag(state) {
    if (!state)
        return;
    state.visible = false;
    state.active = false;
    state.zone = null;
    state.selector = null;
    state.selectorHover = -1;
    state.selectorZone = null;
}

// niri sends the phase lower-case. Older builds only used begin/update/end;
// `cancel` is a terminal state (pointer grab cancelled, Escape, touch cancel)
// and must never produce a snap.
function normalizePhase(phase) {
    var value = String(phase || "").toLowerCase();
    if (value === "begin" || value === "update" || value === "end" || value === "cancel")
        return value;
    return "update";
}

// A delayed update/end for a different window than the drag this output is
// tracking belongs to an operation that was already replaced or cancelled.
function isStaleUpdate(state, windowId) {
    if (!state || state.windowId === undefined || state.windowId === null)
        return false;
    var current = Number(state.windowId);
    var incoming = Number(windowId);
    if (!isFinite(current) || !isFinite(incoming) || current < 0 || incoming < 0)
        return false;
    return current !== incoming;
}

// Only begin creates a grab. Update, end and cancel can arrive on an output
// that never received begin, including an output used by an earlier grab.
function routeDrag(state, phase, windowId, output) {
    if (phase === "begin")
        return "begin";
    if (!state || isStaleUpdate(state, windowId))
        return "ignore";
    if (phase === "cancel")
        return "cancel";
    return state.output === output ? "continue" : "cross";
}

function sortedWindows(windows) {
    var sorted = (windows || []).slice();
    sorted.sort(function (a, b) {
        var pa = (a.layout && a.layout.pos_in_scrolling_layout) || [0, 0];
        var pb = (b.layout && b.layout.pos_in_scrolling_layout) || [0, 0];
        return pa[0] - pb[0] || pa[1] - pb[1];
    });
    return sorted;
}

// Locate the dragged window in an authoritative `niri msg --json windows`
// snapshot and return the workspace it landed in, sorted for this engine.
// Returns null when the window is gone (dropped between drag and snapshot) or
// the snapshot is unusable, so the caller can skip the snap instead of
// planning against a stale or partial list.
function snapshotWorkspace(snapshot, windowId) {
    var list = snapshot || [];
    var target = null;
    for (var i = 0; i < list.length; i++) {
        if (list[i] && sameWindowId(list[i].id, windowId)) {
            target = list[i];
            break;
        }
    }
    if (!target || target.workspace_id === undefined || target.workspace_id === null)
        return null;

    var workspaceId = target.workspace_id;
    var windows = [];
    for (var j = 0; j < list.length; j++) {
        if (list[j] && String(list[j].workspace_id) === String(workspaceId))
            windows.push(list[j]);
    }
    if (windows.length === 0)
        return null;
    return {
        workspaceId: workspaceId,
        windows: sortedWindows(windows)
    };
}

var FLOATING_POLICIES = ["tile", "keep-floating"];
// What to do when the requested zone needs more columns/rows than there are
// windows: niri packs columns from the left and has no empty columns, so a
// lone window can never tile at the right edge. "float" places it exactly in
// the zone; "tile" keeps the old best-effort tiling (left-packed).
var SPARSE_POLICIES = ["float", "tile"];

// What a plan does with floating windows. `tile` (the default) lets them join
// the tiling layout, `keep-floating` leaves them floating and moves them by
// explicit pixel geometry instead.
function floatingPolicy(options) {
    options = options || {};
    return options.floatingPolicy === "keep-floating" ? "keep-floating" : "tile";
}

function sparsePolicy(options) {
    options = options || {};
    return options.sparseZonesPolicy === "tile" ? "tile" : "float";
}

function sameWindowId(a, b) {
    return a === b || String(a) === String(b);
}

function activeWindows(windows) {
    return sortedWindows(windows).filter(function (window) {
        return window && !window.is_minimized;
    });
}

function tiledWindows(windows) {
    return activeWindows(windows).filter(function (window) {
        return !window.is_floating;
    });
}

// Windows a plan restructures. Floating windows only join the plan when the
// policy tiles them: either the workspace has nothing tiled at all, or the
// floating window is the explicit target of the plan (a snap, or the widget's
// apply-layout when the focused window is floating).
function planWindows(windows, options) {
    options = options || {};
    var active = activeWindows(windows);
    var tiled = active.filter(function (window) {
        return !window.is_floating;
    });
    if (floatingPolicy(options) !== "tile")
        return tiled;
    if (tiled.length === 0)
        return active;

    var targetId = options.targetWindowId;
    if (targetId === undefined || targetId === null)
        return tiled;

    var selected = tiled.slice();
    for (var i = 0; i < active.length; i++) {
        if (active[i].is_floating && sameWindowId(active[i].id, targetId)) {
            selected.push(active[i]);
            break;
        }
    }
    return selected.length === tiled.length ? tiled : sortedWindows(selected);
}

function indexOfWindow(windows, id) {
    for (var i = 0; i < windows.length; i++) {
        if (sameWindowId(windows[i].id, id))
            return i;
    }
    return -1;
}

// Builds the niri action list that reflows every tiled window into `layout`.
//
// `options.order` (array of window ids, same length as `windows`) overrides the
// visual order, which is how snapping puts one particular window into a zone.
function planApply(windows, layout, options) {
    options = options || {};
    var wins = planWindows(windows, options);
    var n = wins.length;
    var empty = { actions: [], counts: [], widths: [], heights: [], error: "" };

    if (n === 0) {
        empty.error = "没有可平铺的窗口";
        return empty;
    }

    var order = options.order;
    if (order && order.length === n) {
        var byId = {};
        for (var i = 0; i < n; i++)
            byId[wins[i].id] = wins[i];
        var reordered = [];
        for (var j = 0; j < order.length; j++) {
            if (byId[order[j]]) {
                reordered.push(byId[order[j]]);
                delete byId[order[j]];
            }
        }
        for (var k = 0; k < n; k++) {
            if (byId[wins[k].id])
                reordered.push(wins[k]);
        }
        wins = reordered;
    }

    var counts = slotCounts(layout, n);
    if (options.counts)
        counts = options.counts;

    var columnCount = counts.length;
    var columns = layout.columns.slice(0, columnCount);
    while (columns.length < columnCount) {
        var last = columns[columns.length - 1];
        columns.push({ widthPct: last ? last.widthPct : 100, rows: [100] });
    }

    var widths = planWidths(layout, columnCount);
    var actions = [];

    function act() {
        actions.push(Array.prototype.slice.call(arguments));
    }

    function focusId(id) {
        act("focus-window", "--id", String(id));
    }

    // 0. Floating windows the policy tiles must join the tiling layout before
    //    any column is restructured; niri only reshapes tiled columns.
    for (var f = 0; f < n; f++) {
        if (!wins[f].is_floating)
            continue;
        focusId(wins[f].id);
        act("move-window-to-tiling", "--id", String(wins[f].id));
    }

    // 1. Split every multi-window column. `expel-window-from-column` expels
    //    the *bottom* window of the focused column, not the focused window, so
    //    visit the windows in their current layout order from the
    //    rightmost/bottom-most one: each visit then expels the visited window
    //    itself, whatever its row, and every column ends up with one window.
    var splitOrder = sortedWindows(wins).reverse();
    for (var s = 0; s < splitOrder.length; s++) {
        focusId(splitOrder[s].id);
        act("expel-window-from-column");
    }

    // 2. Left-to-right order. `move-column-to-first` always moves the focused
    //    column to the far left, so walking right to left leaves exactly
    //    [wins[0], wins[1], ..., wins[n-1]].
    for (var o = n - 1; o >= 0; o--) {
        focusId(wins[o].id);
        act("move-column-to-first");
    }

    // 3. Merge groups of single-window columns. The first group needs this
    //    too now that step 1 split every column.
    var start = 0;
    for (var g = 0; g < counts.length; g++) {
        if (counts[g] > 1) {
            focusId(wins[start].id);
            for (var m = 0; m < counts[g] - 1; m++)
                act("consume-window-into-column");
        }
        start += counts[g];
    }

    // 4. Per column: width, display state, and the row heights inside it.
    start = 0;
    var heights = [];
    for (var col = 0; col < counts.length; col++) {
        var columnWindows = wins.slice(start, start + counts[col]);
        if (columnWindows.length === 0) {
            start += counts[col];
            continue;
        }

        focusId(columnWindows[0].id);
        // Toggling maximize twice clears the state regardless of the current one.
        act("maximize-column");
        act("maximize-column");
        act("set-column-width", percent(widths[col]));

        var rows = counts[col] === 1 ? [100] : normalizedRows(rowHeights(columns[col], counts[col]));
        heights.push(rows);
        for (var r = 0; r < columnWindows.length; r++) {
            focusId(columnWindows[r].id);
            if (counts[col] === 1 || rows.length <= 1) {
                act("reset-window-height", "--id", String(columnWindows[r].id));
            } else {
                act("set-window-height", "--id", String(columnWindows[r].id), percent(rows[r]));
            }
        }

        start += counts[col];
    }

    if (layout.center && counts.length === 1)
        act("center-column");

    var focusId = options.focusWindowId !== undefined && options.focusWindowId !== null
        ? options.focusWindowId
        : wins[0].id;
    act("focus-window", "--id", String(focusId));

    return {
        actions: actions,
        counts: counts,
        widths: widths,
        heights: heights,
        error: ""
    };
}

// Row proportions for a column that holds `count` windows: the layout's rows
// when they fit, otherwise the last row keeps the remainder.
function rowHeights(column, count) {
    var rows = normalizedRows(column.rows);
    if (rows.length === count)
        return rows;
    if (rows.length > count) {
        var kept = rows.slice(0, count - 1);
        var rest = 0;
        for (var i = count - 1; i < rows.length; i++)
            rest += rows[i];
        kept.push(rest);
        return kept;
    }
    // More windows than configured rows: split the column evenly rather than
    // carrying the preset's proportions into an unbounded remainder.
    return Array.from({ length: count }, function () {
        return 100 / count;
    });
}

// Zone under (col, row) as fractions of the work area, without the preview
// gap: a half-width zone starts at exactly 0.5 of the work area.
function zoneRectFor(layout, zone) {
    var columns = (layout && layout.columns) || [];
    var rects = zoneRects(layout, { gap: 0 });
    if (rects.length === 0)
        return { col: 0, row: 0, x: 0, y: 0, w: 1, h: 1 };

    var col = Math.max(0, Math.min((zone && zone.col) | 0, Math.max(0, columns.length - 1)));
    var rowCount = columns.length ? columns[col].rows.length : 1;
    var row = Math.max(0, Math.min((zone && zone.row) | 0, Math.max(0, rowCount - 1)));

    for (var i = 0; i < rects.length; i++) {
        if (rects[i].col === col && rects[i].row === row)
            return rects[i];
    }
    return rects[0];
}

// `keep-floating` snap: never tile. Size the window to the zone and move it
// there with explicit pixel geometry derived from the output work area.
function planKeepFloatingSnap(windows, windowId, layout, zone, options) {
    var empty = { actions: [], counts: [], widths: [], heights: [], error: "" };
    var target = null;
    var active = activeWindows(windows);
    for (var i = 0; i < active.length; i++) {
        if (sameWindowId(active[i].id, windowId)) {
            target = active[i];
            break;
        }
    }
    if (!target) {
        empty.error = "目标窗口不在当前工作区";
        return empty;
    }
    if (!target.is_floating) {
        // keep-floating only knows how to place floating windows; sizing and
        // move-floating-window would be rejected by niri on a tiled window.
        empty.error = "目标窗口不是浮动窗口";
        return empty;
    }

    var areaW = Number(options.areaW);
    var areaH = Number(options.areaH);
    if (!(areaW > 0) || !(areaH > 0)) {
        empty.error = "缺少输出尺寸，无法保持浮动";
        return empty;
    }

    var rect = zoneRectFor(layout, zone);
    var id = String(target.id);
    var x = Math.round(rect.x * areaW);
    var y = Math.round(rect.y * areaH);
    var w = Math.round(rect.w * areaW);
    var h = Math.round(rect.h * areaH);

    return {
        actions: [
            ["focus-window", "--id", id],
            ["set-window-width", "--id", id, String(w)],
            ["set-window-height", "--id", id, String(h)],
            ["move-floating-window", "--id", id, "-x", String(x), "-y", String(y)]
        ],
        counts: [],
        widths: [],
        heights: [],
        error: "",
        floating: true,
        zone: { col: rect.col, row: rect.row }
    };
}

// Exact placement for zones the tiling layout cannot express (the requested
// column/row needs more windows than exist). The window is floated and moved
// to the zone's pixel rectangle, so a single window dragged to the right half
// actually stays on the right half.
function planFloatSnapToZone(windows, windowId, layout, zone, options) {
    var empty = { actions: [], counts: [], widths: [], heights: [], error: "" };

    var target = null;
    var active = activeWindows(windows);
    for (var i = 0; i < active.length; i++) {
        if (sameWindowId(active[i].id, windowId)) {
            target = active[i];
            break;
        }
    }
    if (!target) {
        empty.error = "目标窗口不在当前工作区";
        return empty;
    }

    var rect = zoneRectFor(layout, zone);
    var id = String(target.id);

    // Match native tiling spacing exactly: niri lays a lone window out with
    // one full gap against every working-area edge. Percentages are resolved
    // by niri against the working area; the gaps are then applied as pixel
    // adjustments, so no output size or exclusive-zone math is needed here.
    var gap = options.zoneGapPx === undefined ? 12 : Math.max(0, Math.round(Number(options.zoneGapPx) || 0));

    var actions = [["focus-window", "--id", id]];
    if (!target.is_floating)
        actions.push(["move-window-to-floating", "--id", id]);
    actions.push(["move-floating-window", "--id", id, "-x", percent(rect.x * 100), "-y", percent(rect.y * 100)]);
    actions.push(["set-window-width", "--id", id, percent(rect.w * 100)]);
    actions.push(["set-window-height", "--id", id, percent(rect.h * 100)]);
    if (gap > 0) {
        actions.push(["move-floating-window", "--id", id, "-x", "+" + gap, "-y", "+" + gap]);
        actions.push(["set-window-width", "--id", id, "-" + gap * 2]);
        actions.push(["set-window-height", "--id", id, "-" + gap * 2]);
    }
    actions.push(["focus-window", "--id", String(options.restoreFocus === true && options.previousWindowId !== undefined ? options.previousWindowId : id)]);

    return {
        actions: actions,
        counts: [],
        widths: [rect.w * 100],
        heights: [rect.h * 100],
        error: "",
        floating: true,
        zone: { col: rect.col, row: rect.row }
    };
}

// Snaps one window into the zone at (col, row): the requested window takes
// that slot, the others keep their relative order around it.
function planSnapToZone(windows, windowId, layout, zone, options) {
    options = options || {};

    if (floatingPolicy(options) === "keep-floating")
        return planKeepFloatingSnap(windows, windowId, layout, zone, options);

    var wins = planWindows(windows, { targetWindowId: windowId, floatingPolicy: "tile" });
    var n = wins.length;
    if (n === 0)
        return { actions: [], error: "没有可平铺的窗口" };

    var targetIndex = indexOfWindow(wins, windowId);
    if (targetIndex < 0)
        return { actions: [], error: "目标窗口不在当前工作区" };

    var counts = slotCounts(layout, n);
    var wantedCol = Math.max(0, Math.min(zone.col | 0, layout.columns.length - 1));
    var wantedRow = Math.max(0, zone.row | 0);
    var reachable = wantedCol < counts.length && wantedRow < counts[wantedCol];
    if (!reachable && sparsePolicy(options) === "float")
        return planFloatSnapToZone(windows, windowId, layout, { col: wantedCol, row: wantedRow }, options);

    var col = Math.max(0, Math.min(zone.col, counts.length - 1));
    var row = Math.max(0, Math.min(zone.row, counts[col] - 1));

    var slot = 0;
    for (var i = 0; i < col; i++)
        slot += counts[i];
    slot += row;

    // Order: the target at `slot`, everything else in its original order.
    var order = [];
    var others = [];
    for (var j = 0; j < wins.length; j++) {
        if (!sameWindowId(wins[j].id, windowId))
            others.push(wins[j].id);
    }
    for (var k = 0; k < n; k++)
        order.push(k === slot ? windowId : others.shift());

    var plan = planApply(windows, layout, {
        floatingPolicy: "tile",
        targetWindowId: windowId,
        counts: counts,
        order: order,
        focusWindowId: options.restoreFocus === true ? options.previousWindowId : windowId
    });

    plan.zone = { col: col, row: row, slot: slot };
    return plan;
}

// The floating window a `keep-floating` preset should place: an explicit
// target, the focused window, or the only floating window on the workspace.
function keepFloatingTargetId(windows, options) {
    var floating = activeWindows(windows).filter(function (window) {
        return window.is_floating;
    });
    if (floating.length === 0)
        return null;

    var candidates = [options.targetWindowId, options.focusWindowId];
    for (var c = 0; c < candidates.length; c++) {
        if (candidates[c] === undefined || candidates[c] === null)
            continue;
        for (var i = 0; i < floating.length; i++) {
            if (sameWindowId(floating[i].id, candidates[c]))
                return floating[i].id;
        }
    }

    return floating.length === 1 ? floating[0].id : null;
}

// One-shot apply of a preset to the whole workspace.
function planApplyPreset(windows, layout, options) {
    options = options || {};

    if (floatingPolicy(options) === "keep-floating") {
        var targetId = keepFloatingTargetId(windows, options);
        if (targetId === null) {
            return {
                actions: [],
                counts: [],
                widths: [],
                heights: [],
                error: "没有可放置的浮动窗口"
            };
        }
        // The preset's first zone is where the floating window goes; other
        // floating windows keep their size and position untouched.
        return planSnapToZone(windows, targetId, layout, { col: 0, row: 0 }, options);
    }

    return planApply(windows, layout, options);
}

// ---------------------------------------------------------------------------
// Drag-trigger state machine for the overlay.
// ---------------------------------------------------------------------------

var TRIGGER_MODES = ["selector", "off"];

// Geometry shared by the drag selector strip, the daemon and the tests: the
// strip is centred on the output, one thumbnail per offered layout.
var SELECTOR = {
    thumbW: 64,
    thumbH: 48,
    gap: 8,
    pad: 10,
    top: 12,
    radius: 10,
    // Inset of the mini zone grid inside a thumbnail; shared with the QML so
    // the pointer hit-test and the drawing agree pixel for pixel.
    thumbInset: 4
};

function defaultDragConfig() {
    return {
        mode: "selector",
        // Full-screen zone grid while dragging. Off by default: the layout
        // selector is the primary surface and choosing a cell there is enough.
        showGrid: false,
        layouts: [],
        defaultLayoutId: ""
    };
}

function newDragState(config) {
    return {
        config: Object.assign(defaultDragConfig(), config || {}),
        visible: false,
        // True only while the pointer is inside Dux Zones' selector strip (or
        // a visible full-screen grid cell). Outside it niri keeps native drag
        // arrangement, even though the strip stays visible during the drag.
        active: false,
        zone: null,
        activeLayoutId: "",
        selectorHover: -1,
        selectorZone: null,
        selector: null
    };
}

// Rectangles of the selector strip and every thumbnail, in output-local
// logical pixels. `(x, y)` of the strip is the top-left corner.
function selectorRect(areaW, count, options) {
    var geometry = Object.assign({}, SELECTOR, options || {});
    var width = Number(areaW);
    var total = Number(count);
    if (!isFinite(width) || width <= 0 || !isFinite(total) || total <= 0)
        return null;

    var stripW = total * geometry.thumbW + (total - 1) * geometry.gap + geometry.pad * 2;
    var stripH = geometry.thumbH + geometry.pad * 2;
    var x = Math.max(8, Math.round((width - stripW) / 2));
    var y = geometry.top;
    var thumbs = [];
    for (var i = 0; i < total; i++) {
        thumbs.push({
            x: x + geometry.pad + i * (geometry.thumbW + geometry.gap),
            y: y + geometry.pad,
            w: geometry.thumbW,
            h: geometry.thumbH
        });
    }
    return {
        x: x,
        y: y,
        w: stripW,
        h: stripH,
        thumbW: geometry.thumbW,
        thumbH: geometry.thumbH,
        gap: geometry.gap,
        pad: geometry.pad,
        thumbs: thumbs
    };
}

// Whether the pointer is inside the visible selector strip rectangle,
// including its padding and gaps between thumbnails. This is the region that
// gives Dux Zones ownership of the drag; outside it niri keeps native
// interactive-move arrangement.
function selectorContains(rect, px, py) {
    if (!rect)
        return false;
    return px >= rect.x && px <= rect.x + rect.w
        && py >= rect.y && py <= rect.y + rect.h;
}

// Thumbnail index under the pointer, or -1.
function hitSelector(rect, px, py) {
    if (!rect)
        return -1;
    for (var i = 0; i < rect.thumbs.length; i++) {
        var thumb = rect.thumbs[i];
        if (px >= thumb.x && px <= thumb.x + thumb.w && py >= thumb.y && py <= thumb.y + thumb.h)
            return i;
    }
    return -1;
}

// Pixel rectangle of one zone cell inside a thumbnail, in output coordinates.
function selectorCellRect(rect, layoutIndex, zone) {
    if (!rect || !zone || layoutIndex < 0 || layoutIndex >= rect.thumbs.length)
        return null;
    var thumb = rect.thumbs[layoutIndex];
    var inset = SELECTOR.thumbInset;
    var innerW = thumb.w - inset * 2;
    var innerH = thumb.h - inset * 2;
    return {
        x: thumb.x + inset + zone.x * innerW,
        y: thumb.y + inset + zone.y * innerH,
        w: Math.max(1, zone.w * innerW),
        h: Math.max(1, zone.h * innerH)
    };
}

// Zone under the pointer inside a thumbnail, or null. This is what makes a
// single move onto a mini cell enough to pick both layout and zone.
function selectorCellAt(rect, layouts, layoutIndex, px, py) {
    if (!rect || !layouts || layoutIndex < 0 || layoutIndex >= layouts.length)
        return null;
    var zones = layouts[layoutIndex].zones || [];
    for (var i = 0; i < zones.length; i++) {
        var cell = selectorCellRect(rect, layoutIndex, zones[i]);
        if (!cell)
            continue;
        if (px >= cell.x && px <= cell.x + cell.w && py >= cell.y && py <= cell.y + cell.h)
            return zones[i];
    }
    return null;
}

function activeLayout(state) {
    var layouts = (state.config && state.config.layouts) || [];
    var id = state.activeLayoutId || (state.config && state.config.defaultLayoutId) || "";
    for (var i = 0; i < layouts.length; i++) {
        if (layouts[i].id === id)
            return layouts[i];
    }
    return layouts.length > 0 ? layouts[0] : null;
}

// Feeds an interactive-move sample. `areaW/areaH` are the output size in
// logical pixels, `(x, y)` the pointer inside that output. Hovering a
// thumbnail switches the active layout immediately, exactly like FancyZones'
// layout picker; the zone under the pointer is reported so the overlay can
// highlight it and endDrag can snap.
function updateDrag(state, sample) {
    var config = state.config;
    if (config.mode === "off") {
        state.visible = false;
        state.active = false;
        state.zone = null;
        state.selector = null;
        state.selectorHover = -1;
        state.selectorZone = null;
        return state;
    }

    var layouts = config.layouts || [];
    var rect = selectorRect(sample.areaW, layouts.length);
    state.selector = rect;
    if (!state.activeLayoutId)
        state.activeLayoutId = config.defaultLayoutId || (layouts[0] ? layouts[0].id : "");

    var inSelector = selectorContains(rect, sample.x, sample.y);
    var hover = inSelector ? hitSelector(rect, sample.x, sample.y) : -1;
    state.selectorHover = hover;
    state.selectorZone = null;
    if (hover >= 0) {
        state.active = true;
        state.activeLayoutId = layouts[hover].id;
        state.visible = true;
        var cell = selectorCellAt(rect, layouts, hover, sample.x, sample.y);
        if (cell) {
            state.selectorZone = { col: cell.col, row: cell.row };
            state.zone = cell;
        } else {
            state.zone = null;
        }
        return state;
    }

    if (!config.showGrid) {
        // The strip stays visible as an affordance, but Dux Zones only takes
        // over the drop while the pointer is inside it.
        state.visible = true;
        state.active = inSelector;
        state.zone = null;
        return state;
    }

    var layout = activeLayout(state);
    var zones = layout ? layout.zones : (sample.zones || []);
    state.visible = true;
    var gridZone = hitTestPixels(zones, sample.x, sample.y, sample.areaW, sample.areaH);
    state.zone = gridZone;
    state.active = inSelector || gridZone !== null;
    return state;
}

function endDrag(state) {
    var zone = state.zone;
    state.visible = false;
    state.active = false;
    state.zone = null;
    return zone;
}

// Quotes one argv element for `bash -c`.
function shellQuote(value) {
    value = String(value);
    if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value))
        return value;
    return "'" + value.replace(/'/g, "'\\''") + "'";
}

// One shell script per plan: `set -e` so a failed step stops instead of
// applying a half-moved layout.
function buildScript(plan) {
    var lines = ["set -e"];
    var actions = (plan && plan.actions) || [];
    for (var i = 0; i < actions.length; i++) {
        var args = actions[i].map(shellQuote).join(" ");
        lines.push("niri msg action " + args);
    }
    return lines.join("\n");
}

// Dux Zones' drag selector can take over window-drop arrangement only while
// the pointer is inside its strip or grid. "off" disables the drag overlay
// entirely and leaves only the SSD picker.
function arrangementActiveForMode(mode) {
    return mode !== "off";
}

// While the pointer is inside Dux Zones, niri must not also apply its own
// native drag arrangement: the two would fight over the same release.
// `duxActive` true disables native arrangement; false restores it.
function nativeArrangementCommand(duxActive) {
    return ["niri", "msg", "action", "set-native-window-arrangement", "--enabled", duxActive ? "false" : "true"];
}

// When niri restores a dragged window to its origin output, a drop on a zone
// of another output first moves it there; the snap plan is read after the move.
function moveWindowToMonitorCommand(windowId, output) {
    return ["niri", "msg", "action", "move-window-to-monitor", "--id", String(windowId), String(output)];
}

// Picks the default layout for an output: explicit display mapping first, then
// the orientation default, then a preset.
function layoutForOutput(config, outputName, portrait) {
    config = config || {};
    var perDisplay = (config.displayLayouts || {})[outputName];
    var candidateId = perDisplay || (portrait ? config.portraitLayoutId : config.landscapeLayoutId);
    if (candidateId) {
        var chosen = layoutById(config, candidateId);
        if (chosen)
            return chosen;
    }
    return clone(portrait ? findPreset("portrait-split") : findPreset("main-stack"));
}

// The preset ids that should be offered for an orientation.
function presetsForOrientation(config, portrait) {
    var ids = (portrait ? config.portraitPresets : config.landscapePresets);
    var source = ids && ids.length ? ids : PRESETS.filter(function (preset) {
        return preset.orientation === (portrait ? "portrait" : "landscape");
    }).map(function (preset) {
        return preset.id;
    });

    var result = [];
    for (var i = 0; i < source.length; i++) {
        var layout = layoutById(config, source[i]);
        if (layout)
            result.push(layout);
    }
    return result;
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        PRESETS: PRESETS,
        TRIGGER_MODES: TRIGGER_MODES,
        FLOATING_POLICIES: FLOATING_POLICIES,
        SPARSE_POLICIES: SPARSE_POLICIES,
        sparsePolicy: sparsePolicy,
        planFloatSnapToZone: planFloatSnapToZone,
        clone: clone,
        findPreset: findPreset,
        allLayouts: allLayouts,
        layoutById: layoutById,
        percent: percent,
        normalizedWidths: normalizedWidths,
        planWidths: planWidths,
        normalizedRows: normalizedRows,
        zoneRects: zoneRects,
        hitTest: hitTest,
        hitTestPixels: hitTestPixels,
        slotCounts: slotCounts,
        sortedWindows: sortedWindows,
        snapshotWorkspace: snapshotWorkspace,
        cancelDrag: cancelDrag,
        normalizePhase: normalizePhase,
        isStaleUpdate: isStaleUpdate,
        routeDrag: routeDrag,
        tiledWindows: tiledWindows,
        floatingPolicy: floatingPolicy,
        planWindows: planWindows,
        zoneRectFor: zoneRectFor,
        planApply: planApply,
        planApplyPreset: planApplyPreset,
        planSnapToZone: planSnapToZone,
        shellQuote: shellQuote,
        buildScript: buildScript,
        arrangementActiveForMode: arrangementActiveForMode,
        nativeArrangementCommand: nativeArrangementCommand,
        moveWindowToMonitorCommand: moveWindowToMonitorCommand,
        SELECTOR: SELECTOR,
        selectorRect: selectorRect,
        selectorContains: selectorContains,
        hitSelector: hitSelector,
        selectorCellRect: selectorCellRect,
        selectorCellAt: selectorCellAt,
        activeLayout: activeLayout,
        defaultDragConfig: defaultDragConfig,
        newDragState: newDragState,
        updateDrag: updateDrag,
        endDrag: endDrag,
        layoutForOutput: layoutForOutput,
        presetsForOrientation: presetsForOrientation
    };
}
