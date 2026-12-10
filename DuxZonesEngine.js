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

function sortedWindows(windows) {
    var sorted = (windows || []).slice();
    sorted.sort(function (a, b) {
        var pa = (a.layout && a.layout.pos_in_scrolling_layout) || [0, 0];
        var pb = (b.layout && b.layout.pos_in_scrolling_layout) || [0, 0];
        return pa[0] - pb[0] || pa[1] - pb[1];
    });
    return sorted;
}

function tiledWindows(windows) {
    return sortedWindows(windows).filter(function (window) {
        return window && !window.is_floating && !window.is_minimized;
    });
}

function indexOfWindow(windows, id) {
    for (var i = 0; i < windows.length; i++) {
        if (windows[i].id === id)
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
    var wins = tiledWindows(windows);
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

    var widths = normalizedWidths(columns);
    var actions = [];

    function act() {
        actions.push(Array.prototype.slice.call(arguments));
    }

    function focusId(id) {
        act("focus-window", "--id", String(id));
    }

    // 1. Merge everything into the first column, in visual order.
    focusId(wins[0].id);
    for (var c = 0; c < n - 1; c++)
        act("consume-window-into-column");

    // 2. Expel the rows beyond the first column; each expel appends a
    //    single-window column in order.
    for (var e = 0; e < n - counts[0]; e++)
        act("expel-window-from-column");

    // 3. Merge groups of single-window columns.
    var start = counts[0];
    for (var g = 1; g < counts.length; g++) {
        focusId(wins[start].id);
        for (var m = 0; m < counts[g] - 1; m++)
            act("consume-window-into-column");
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

// Snaps one window into the zone at (col, row): the requested window takes
// that slot, the others keep their relative order around it.
function planSnapToZone(windows, windowId, layout, zone, options) {
    options = options || {};
    var wins = tiledWindows(windows);
    var n = wins.length;
    if (n === 0)
        return { actions: [], error: "没有可平铺的窗口" };

    var targetIndex = indexOfWindow(wins, windowId);
    if (targetIndex < 0)
        return { actions: [], error: "目标窗口不在当前工作区" };

    var counts = slotCounts(layout, n);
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
        if (wins[j].id !== windowId)
            others.push(wins[j].id);
    }
    for (var k = 0; k < n; k++)
        order.push(k === slot ? windowId : others.shift());

    var plan = planApply(wins, layout, {
        counts: counts,
        order: order,
        focusWindowId: options.restoreFocus === true ? options.previousWindowId : windowId
    });

    plan.zone = { col: col, row: row, slot: slot };
    return plan;
}

// One-shot apply of a preset to the whole workspace.
function planApplyPreset(windows, layout, options) {
    return planApply(windows, layout, options || {});
}

// ---------------------------------------------------------------------------
// Drag-trigger state machine for the overlay.
// ---------------------------------------------------------------------------

var TRIGGER_MODES = ["top-trigger", "always", "off"];

function defaultDragConfig() {
    return {
        mode: "top-trigger",
        topBandPx: 90,
        edgeMarginPx: 12,
        showDelayMs: 0
    };
}

function newDragState(config) {
    return {
        config: Object.assign(defaultDragConfig(), config || {}),
        visible: false,
        zone: null,
        bandEnteredAt: null
    };
}

// Feeds an interactive-move sample. `area` is the output's work area in
// logical pixels, `(x, y)` the pointer inside that output.
function updateDrag(state, sample) {
    var config = state.config;
    if (config.mode === "off") {
        state.visible = false;
        state.zone = null;
        return state;
    }

    var inBand = config.mode === "always" || sample.y <= config.topBandPx;
    if (!inBand) {
        state.visible = false;
        state.zone = null;
        state.bandEnteredAt = null;
        return state;
    }

    var now = sample.time || 0;
    if (state.bandEnteredAt === null)
        state.bandEnteredAt = now;
    state.visible = now - state.bandEnteredAt >= (config.showDelayMs || 0);
    state.zone = state.visible ? hitTestPixels(sample.zones || [], sample.x, sample.y, sample.areaW, sample.areaH) : null;
    return state;
}

function endDrag(state) {
    var zone = state.zone;
    state.visible = false;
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
        clone: clone,
        findPreset: findPreset,
        allLayouts: allLayouts,
        layoutById: layoutById,
        percent: percent,
        normalizedWidths: normalizedWidths,
        normalizedRows: normalizedRows,
        zoneRects: zoneRects,
        hitTest: hitTest,
        hitTestPixels: hitTestPixels,
        slotCounts: slotCounts,
        sortedWindows: sortedWindows,
        tiledWindows: tiledWindows,
        planApply: planApply,
        planApplyPreset: planApplyPreset,
        planSnapToZone: planSnapToZone,
        shellQuote: shellQuote,
        buildScript: buildScript,
        defaultDragConfig: defaultDragConfig,
        newDragState: newDragState,
        updateDrag: updateDrag,
        endDrag: endDrag,
        layoutForOutput: layoutForOutput,
        presetsForOrientation: presetsForOrientation
    };
}
