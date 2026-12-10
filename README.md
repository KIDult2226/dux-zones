# Dux Zones

Proportional window zones for [niri](https://github.com/YaLTeR/niri) in
Dux Shell, wired to the compositor instead of to `/dev/input`.

* **⊞ picker** — click the snap button of a Dux SSD titlebar and a zone grid
  opens anchored under it. Tap any cell to snap the window into that zone.
* **Drag to zone** — drag a window by its titlebar; the zone overlay appears
  (immediately, or once the pointer reaches the top band) and the zone under
  the pointer highlights. Releasing snaps the window into it.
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

## How a snap is executed

niri has columns and stacks rather than free rectangles, so a zone maps onto
(column, row). The engine produces a deterministic action plan — merge columns,
expel, re-merge, set column widths, set per-window heights, restore focus — and
runs it with `niri msg action`. The plan is pure data and fully unit-tested.

## Tests

```sh
node --test tests/*.test.mjs
```

## Requirements

* Dux Shell with the `ssd-titlebar` compositor support (`window-rule {
  ssd-titlebar true }`).
* niri with `SsdZonePickerRequested` / `InteractiveMove` events.
