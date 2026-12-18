> [!IMPORTANT]
> **Y900 / 8E (SM8750) fork modifications** — maintained by [KIDult2226](https://github.com/KIDult2226) · part of the [Y900 / TB522FU Linux porting hub](https://github.com/KIDult2226/y900-porting).
>
> **通用 / Universal**
> - Proportional window zones for niri: drag preview follows the active output, only a normal release commits, cancel/window-vanish cleanup, old drag end does not clear a new drag.
>
> **Y900 / 8E (SM8750) 专用 / specific**
> - Y900 3x touch drag and Dux Shell desktop integration; plugin package `dux-plugin-zones-0.0.0.r14.gef1a594a-1-aarch64`.
>
> **Branch**: `integration/desktop` · **Release**: [`y900-20261218`](https://github.com/KIDult2226/dux-zones/releases/tag/y900-20261218) · Own Dux plugin repository.

---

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
* niri with `SsdZonePickerRequested` / `InteractiveMove` events.
