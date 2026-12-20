# Dux Zones

Proportional window zones for [niri](https://github.com/YaLTeR/niri) in
Dux Shell, wired to the compositor instead of to `/dev/input`.

* **⊞ picker** — click the snap button of a Dux SSD titlebar and a zone grid
  opens anchored under it. Tap any cell to snap the window into that zone.
* **Drag to zone** — drag a window by its titlebar and a FancyZones-style
  layout strip animates in at the top centre of that output. Each thumbnail
  draws its layout's cells; moving the pointer onto a mini cell picks that
  layout *and* that zone in one move, and releasing snaps there. The
  full-screen zone grid is optional (off by default) — when it is enabled the
  strip stays and cells can also be picked from the grid. Everything follows
  the compositor's `InteractiveMove` coordinates, so no pointer events are
  taken from the drag. Crossing displays switches the selector to the new
  display. A cancelled drag or closed window clears it without snapping.
* **Bar pill** (optional) — shows the current layout code; click applies the
  layout to the focused workspace, right-click centres a single column.

Everything is driven by `SsdZonePickerRequested` and `InteractiveMove` from
niri's IPC, so mouse and single-finger touch drags behave identically and no
device sniffing is needed.

## One window arrangement at a time

Dux Zones and niri's native drag arrangement must never both act on the same
release. While Dux Zones' drag mode is active (`mode: "selector"`, the
default), the daemon tells niri
`set-native-window-arrangement --enabled false`: dragging still follows the
pointer and emits `InteractiveMove`, but niri's insert hints and edge
scrolling are off and releasing restores the window to where it was picked up.
Dux Zones then places it in the selected zone. Releasing outside a zone is a
pure cancel.

Choosing `mode: "off"` (niri native arrangement) turns niri's native drop back
on and leaves only the SSD `⊞` picker here. Unloading the plugin also restores
niri's native arrangement; it is re-applied when niri's event stream
reconnects after a compositor restart. If the running niri predates
`set-native-window-arrangement`, the plugin logs a warning once and keeps
working with niri's native drop.

A zone on another output is still reachable: after niri restores the window
to its origin output, the daemon moves it to the drop output's active
workspace (`move-window-to-monitor`) and re-reads the layout before planning.

## Layouts

A layout is a list of columns with a width percentage, each holding one or
more rows with a height percentage:

```js
{ columns: [
    { widthPct: 66.67, rows: [100] },
    { widthPct: 33.33, rows: [50, 50] },
] }
```

Built-in presets: `dual`, `triple`, `left-main`, `right-main`, `main-stack`,
`ide`, `quad`, `focus`, `portrait-split`, `portrait-primary`. Custom layouts
are edited visually in the plugin settings, with per-display and
per-orientation defaults.

## Floating windows

The `floatingPolicy` setting decides what a snap or a preset does with a
window that is floating:

* `tile` (default) — the window joins the tiling layout. Each floating window
  in the plan is focused and `move-window-to-tiling`-ed before any column is
  reshaped. A floating target is included even when the workspace also has
  tiled windows; a workspace with only floating windows is laid out entirely.
* `keep-floating` — nothing is tiled. The window is resized to the zone and
  moved with explicit pixel geometry (`set-window-width`,
  `set-window-height`, `move-floating-window`), computed from the output work
  area. Applying a preset this way only places the focused/target floating
  window into the first zone; other floating windows keep their size and
  position. With no target window the plan is empty and reports why.

## How a snap is executed

niri has columns and stacks rather than free rectangles, so a zone maps onto
(column, row). The engine produces a deterministic action plan and runs it
with `niri msg action`. The plan is pure data and fully unit-tested.

Ordering is explicit, because `expel-window-from-column` expels the *bottom*
window of a column and `consume-window-into-column` only merges the column to
the right. Merging first therefore leaves a window that was already rightmost
exactly where it was. Instead the plan

1. splits every column: it visits every window in its current layout order —
   rightmost column first, bottom to top within a column — and calls
   `expel-window-from-column`. Each visit expels the visited window, so all
   columns end up holding a single window regardless of their starting shape;
2. walks the requested order from right to left, calling `focus-window` and
   `move-column-to-first`, which leaves the columns exactly in the requested
   order wherever they started;
3. only then re-groups windows into the layout's multi-row columns (including
   the first one), sets the column widths and the per-row window heights, and
   restores focus.

Column widths come from the layout's own ratios for the columns that actually
exist: a lone window snapped to the left half of a 50/50 layout gets a 50%
column (left-aligned at x=0), not a stretched 100% column.

## Tests

```sh
node --test tests/*.test.mjs
```

## Requirements

* Dux Shell with the `ssd-titlebar` compositor support (`window-rule {
  ssd-titlebar true }`).
* niri with `SsdZonePickerRequested` / `InteractiveMove` events and the
  `set-native-window-arrangement` action (Dux Zones disables native
  arrangement while its drag mode is active).
