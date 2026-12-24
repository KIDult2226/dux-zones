> [!IMPORTANT]
> **Y900 / 8E (SM8750) fork modifications** — maintained by [KIDult2226](https://github.com/KIDult2226) · part of the [Y900 / TB522FU Linux porting hub](https://github.com/KIDult2226/y900-porting).
>
> **通用 / Universal**
> - Proportional window zones for niri: drag preview follows the active output, only a normal release commits, cancel/window-vanish cleanup, old drag end does not clear a new drag; drag takeover activates only inside the selector strip; layout preview/card widths are output-aware; exclusive with niri native arrangement.
>
> **Y900 / 8E (SM8750) 专用 / specific**
> - Y900 3x touch drag and Dux Shell desktop integration; plugin package `dux-plugin-zones-y900.20261218.r7.g8c16a423-1` (aarch64/x86_64).
>
> **Branch**: `main` (`8c16a42`) · **Release**: [`desktop-2026.12.24.1`](https://github.com/KIDult2226/desktop-env-forks/releases/tag/desktop-2026.12.24.1) · Own Dux plugin repository.

---

## 总览 / Overview

![Y900 Dux Zones 拖动分区条](docs/assets/y900/overview.png)

实机：Lenovo Y900 13"（TB522FU / SM8750）· Arch Linux ARM64 · niri + Dux Shell 2.2.0 · 3840×2560 @120Hz 3× HiDPI · 插件 `dux-plugin-zones-y900.20261218.r7.g8c16a423-1`。

### 一眼看懂有什么改变 / At a glance

| 方面 | 上游原版 | Y900 / 本 fork |
| --- | --- | --- |
| 拖动分区 | 无 | 拖动窗口时顶部出现布局条，移动手指到 mini 分区即选布局+分区，松手吸附；纯 IPC 驱动，不读 `/dev/input` |
| 吸附选择器 | 无 | SSD 标题栏吸附按钮打开分区网格（双列/三列/左主栏/右主栏/主栏+堆叠/IDE/四宫格/居中专注…） |
| 取消清理 | — | 取消拖动、窗口关闭、跨输出自动清理；旧 drag end 不影响新 drag |
| 浮动/比例 | — | `floatingPolicy=tile|keep-floating`，按布局比例设置列宽/行高，gap 跟随 niri |
| 配置与适配 | — | 每显示/横竖屏默认布局、自定义布局、overlay 透明度；Y900 3× 触摸拖拽验证 |

### GIF 演示 / Demos

| 功能 | 演示 |
| --- | --- |
| 标题栏拖拽 → 布局条 → 分区高亮（拖到“左主栏”第 1 列 67%） | ![Drag to zone overlay](docs/assets/y900/demo-drag-zone.gif) |
| 分区吸附选择器（实机截图状态） | ![Zone picker](docs/assets/y900/demo-zone-picker.gif) |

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

## One window arrangement at a time

The layout strip is visible for the whole drag, but Dux Zones only owns the
drop while the pointer is actually inside the strip (or a visible full-screen
grid cell when `showGrid` is enabled). Outside that region niri keeps its
native interactive-move arrangement, so ordinary window dragging works
exactly like stock niri and does not get captured by the zone overlay.

Entering the strip makes the daemon tell niri
`set-native-window-arrangement --enabled false`: dragging still follows the
pointer and emits `InteractiveMove`, but niri's insert hints and edge
scrolling are off and releasing inside the strip restores the window to where
it was picked up. Dux Zones then places it in the selected zone. Moving the
pointer back out of the strip before release re-enables niri's native
arrangement; releasing outside the strip never snaps through Dux Zones.
Leaving the drag, cancelling it, or unloading the plugin also restores niri's
native arrangement. Releasing inside the strip padding without a zone cancels
the Dux Zones drop.

Choosing `mode: "off"` disables the drag strip entirely, always keeps niri's
native drag arrangement enabled, and leaves only the SSD `⊞` picker here.
If the running niri predates `set-native-window-arrangement`, the plugin logs
a warning once and keeps working with niri's native drop.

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
