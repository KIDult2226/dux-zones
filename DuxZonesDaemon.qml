pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Io
import qs.Common
import qs.Services
import qs.Modules.Plugins
import "DuxZonesEngine.js" as Engine

// Background half of Dux Zones.
//
// This plugin is a `composite` daemon: DMS instantiates it whether or not a
// bar pill is configured, so the SSD snap button and the interactive-move drop
// overlay keep working with a bare bar. There is deliberately no input-device
// reading here; everything comes from the compositor's own events.
PluginComponent {
    id: root

    readonly property var log: Log.scoped("duxZones")

    readonly property string mode: pluginData.mode !== undefined ? pluginData.mode : "selector"
    // Off by default: the pointer selects a layout cell directly in the strip,
    // so the full-screen grid is optional rather than mandatory.
    readonly property bool showGrid: pluginData.showGrid === true
    // Floating snaps must use niri's own window gap to match native tiling.
    // -1 (default) follows DMS's generated layout.kdl; an explicit setting
    // wins, and 12 is the fallback when DMS does not manage gaps.
    readonly property int dmsGapPx: {
        if (typeof SettingsData === "undefined")
            return -1;
        const value = SettingsData.niriLayoutGapsOverride;
        // -2: DMS leaves gaps to the user's own niri config, so we cannot
        // derive them. Otherwise mirror NiriService's generated layout.kdl:
        // explicit override, else the bar spacing with a 4px floor.
        if (value === -2)
            return -1;
        if (value !== undefined && value !== null && value >= 0)
            return value;
        const bar = SettingsData.getPrimaryBarConfig ? SettingsData.getPrimaryBarConfig() : null;
        const spacing = bar && bar.spacing !== undefined ? Number(bar.spacing) : 4;
        return Math.max(4, isFinite(spacing) ? spacing : 4);
    }
    readonly property int zoneGapPxResolved: {
        const raw = pluginData.zoneGapPx;
        if (raw !== undefined && Number(raw) >= 0)
            return Number(raw);
        return root.dmsGapPx >= 0 ? root.dmsGapPx : 12;
    }
    readonly property real overlayAlpha: {
        const raw = pluginData.overlayAlpha;
        if (raw === undefined)
            return 0.16;
        const value = Number(raw);
        return value > 1 ? value / 100 : value;
    }

    readonly property var config: ({
        customLayouts: pluginData.customLayouts || [],
        landscapeLayoutId: pluginData.landscapeLayoutId || "main-stack",
        portraitLayoutId: pluginData.portraitLayoutId || "portrait-split",
        landscapePresets: pluginData.landscapePresets || [],
        portraitPresets: pluginData.portraitPresets || [],
        floatingPolicy: pluginData.floatingPolicy || "tile",
        sparseZonesPolicy: pluginData.sparseZonesPolicy || "float",
        zoneGapPx: root.zoneGapPxResolved,
        displayLayouts: root.displayLayouts()
    })

    // Per-output drag state and overlay visuals, kept in one place so the
    // Repeater delegates stay dumb. The engine state is separate: it is not
    // bound to any delegate, so publishing it would re-evaluate the overlay
    // with a half-built object and log spurious undefined warnings.
    property var dragStates: ({})
    property var dragEngines: ({})
    // Outputs whose current drag ended in `cancel`. Late update/end events are
    // ignored until a fresh `begin` re-arms the output.
    property var cancelledOutputs: ({})
    property string pickerScreen: ""
    property var pickerAnchor: ({ x: 0, y: 0, w: 0, h: 0 })
    property int pickerWindowId: -1
    property bool pickerShown: false

    readonly property bool niriAvailable: CompositorService.isNiri && NiriService.socketPath !== ""

    // Per-display layouts come from `displayLayout_<name>` settings written by the
    // settings page; an explicit map is also accepted.
    function displayLayouts() {
        const map = Object.assign({}, pluginData.displayLayouts || {});
        const prefix = "displayLayout_";
        for (const key in pluginData) {
            if (key.indexOf(prefix) === 0 && pluginData[key])
                map[key.slice(prefix.length)] = pluginData[key];
        }
        return map;
    }

    function screenByName(name) {
        const screens = Quickshell.screens;
        for (let i = 0; i < screens.length; i++) {
            if (screens[i].name === name)
                return screens[i];
        }
        return null;
    }

    function portraitFor(name) {
        const screen = screenByName(name);
        return screen ? screen.height > screen.width : false;
    }

    function layoutFor(name) {
        return Engine.layoutForOutput(root.config, name, root.portraitFor(name));
    }

    function windowsForWorkspace(workspaceId) {
        if (workspaceId === undefined || workspaceId === null)
            return [];
        return (NiriService.windows || []).filter(window => window.workspace_id === workspaceId);
    }

    function workspaceIdForWindow(windowId) {
        const windows = NiriService.windows || [];
        for (let i = 0; i < windows.length; i++) {
            if (windows[i].id === windowId)
                return windows[i].workspace_id;
        }
        return null;
    }

    function activeWorkspaceForOutput(name) {
        const workspaces = NiriService.allWorkspaces || [];
        for (let i = 0; i < workspaces.length; i++) {
            if (workspaces[i].output === name && workspaces[i].is_active)
                return workspaces[i].id;
        }
        return null;
    }

    function execute(plan) {
        if (!plan || !plan.actions || plan.actions.length === 0) {
            if (plan && plan.error)
                root.log.warn("plan rejected:", plan.error);
            return;
        }
        Quickshell.execDetached(["bash", "-c", Engine.buildScript(plan)]);
        root.log.info("applied", plan.actions.length, "niri actions");
    }

    // A drop must be planned from the window list *after* niri applied it.
    //
    // Newer niri updates the layout before it emits InteractiveMove end; older
    // niri emits end first. Rather than guess which version is running, or
    // wait for a change we cannot observe, each drop makes exactly one
    // asynchronous query for the authoritative snapshot (`niri msg --json
    // windows`) and plans from its response. There is no timer, no signature
    // and no polling: one request per drop, or none.
    //
    // Starting a new drag bumps the generation, so a response that belongs to
    // the previous drag is dropped no matter how late it arrives. Two windows
    // can never apply competing plans.
    property var pendingSnap: null
    property int snapGeneration: 0

    function outputForWorkspace(workspaceId) {
        const workspaces = NiriService.allWorkspaces || [];
        for (let i = 0; i < workspaces.length; i++) {
            if (String(workspaces[i].id) === String(workspaceId))
                return workspaces[i].output;
        }
        return "";
    }

    function requestSnap(windowId, output, layout, zone) {
        const gen = ++root.snapGeneration;
        const id = "duxZones.snap." + gen;
        root.pendingSnap = {
            windowId: windowId,
            output: output,
            layoutId: layout ? layout.id : "",
            layout: layout,
            zone: zone
        };
        Proc.runCommand(id, ["niri", "msg", "--json", "windows"], function (stdout, exitCode) {
            Qt.callLater(function () {
                Proc.release(id);
            });
            root.applySnapSnapshot(gen, stdout, exitCode);
        }, 0, 1500, root);
    }

    function applySnapSnapshot(gen, stdout, exitCode) {
        if (gen !== root.snapGeneration)
            return;
        const pending = root.pendingSnap;
        root.pendingSnap = null;
        if (!pending || exitCode !== 0)
            return;
        let snapshot = null;
        try {
            snapshot = JSON.parse(stdout);
        } catch (e) {
            return;
        }
        if (!Array.isArray(snapshot))
            return;
        const affected = Engine.snapshotWorkspace(snapshot, pending.windowId);
        if (!affected)
            return;
        // The window can cross outputs during the drag. Trust the snapshot's
        // workspace -> output mapping, not the output the drag started on.
        const output = root.outputForWorkspace(affected.workspaceId);
        if (!output)
            return;
        const screen = root.screenByName(output);
        if (!screen)
            return;
        const layout = Engine.layoutById(root.config, pending.layoutId) || pending.layout;
        if (!layout)
            return;
        const plan = Engine.planSnapToZone(affected.windows, pending.windowId, layout, pending.zone, {
            floatingPolicy: root.config.floatingPolicy,
            sparseZonesPolicy: root.config.sparseZonesPolicy,
            zoneGapPx: root.config.zoneGapPx,
            areaW: screen.width,
            areaH: screen.height
        });
        root.execute(plan);
    }

    // ------------------------------------------------------------------
    // Snap picker (SSD ⊞ button)
    // ------------------------------------------------------------------

    function openPicker(payload) {
        const output = String(payload.output || "");
        if (!output)
            return;
        root.pickerScreen = output;
        root.pickerAnchor = {
            x: Number(payload.anchor_x) || 0,
            y: Number(payload.anchor_y) || 0,
            w: Number(payload.anchor_w) || 0,
            h: Number(payload.anchor_h) || 0
        };
        root.pickerWindowId = payload.window_id;
        root.pickerShown = true;
    }

    function closePicker() {
        root.pickerShown = false;
        root.pickerWindowId = -1;
    }

    function pickZone(layout, zone) {
        if (root.pickerWindowId >= 0)
            root.requestSnap(root.pickerWindowId, root.pickerScreen, layout, zone);
        root.closePicker();
    }

    // ------------------------------------------------------------------
    // Interactive move → drop zones
    // ------------------------------------------------------------------

    function stateFor(output) {
        return root.dragStates[output] || {
            shown: false,
            zones: [],
            activeZone: null,
            layoutName: "",
            selector: null,
            selectorZone: null,
            selectorItems: []
        };
    }

    // Every layout offered on this output during a drag, with its zones
    // precomputed so hovering a thumbnail is just an index lookup.
    function selectorLayouts(output) {
        const portrait = root.portraitFor(output);
        return Engine.presetsForOrientation(root.config, portrait).map(layout => ({
            id: layout.id,
            name: layout.name,
            zones: Engine.zoneRects(layout, {
                gap: 0.012
            })
        }));
    }

    function publish(output, state, layout, zones, activeZone) {
        const next = Object.assign({}, root.dragStates);
        const layouts = (state.config && state.config.layouts) || [];
        next[output] = {
            shown: state.visible,
            zones: zones,
            activeZone: activeZone,
            layoutName: layout ? layout.name : "",
            selector: state.selector,
            selectorZone: state.selectorZone,
            selectorItems: layouts.map((item, index) => ({
                id: item.id,
                name: item.name,
                zones: item.zones,
                hovered: index === state.selectorHover,
                active: item.id === state.activeLayoutId
            }))
        };
        root.dragStates = next;
    }

    // Only the output the pointer is currently over may show a selector /
    // zone overlay. Without this, dragging across outputs left the old
    // output's overlay on screen forever (no further events arrive for it).
    function hideOtherOutputs(currentOutput) {
        let changed = false;
        const next = Object.assign({}, root.dragStates);
        for (const name in next) {
            if (name === currentOutput || !next[name].shown)
                continue;
            next[name] = Object.assign({}, next[name], {
                shown: false,
                zones: [],
                activeZone: null,
                selectorZone: null
            });
            changed = true;
        }
        if (changed)
            root.dragStates = next;
    }

    function clearOutputState(output) {
        const engines = Object.assign({}, root.dragEngines);
        delete engines[output];
        root.dragEngines = engines;
        const states = Object.assign({}, root.dragStates);
        delete states[output];
        root.dragStates = states;
    }

    function invalidatePendingSnap(windowId, output) {
        const pending = root.pendingSnap;
        if (!pending)
            return;
        const hasWindow = windowId !== undefined && windowId !== null && Number(windowId) >= 0;
        if (hasWindow && String(pending.windowId) !== String(windowId))
            return;
        if (!hasWindow && output !== undefined && pending.output !== output)
            return;
        root.pendingSnap = null;
        root.snapGeneration++;
    }

    // `cancel` is a terminal state (Escape, grab loss, touch cancel). Hide the
    // overlay, forget the engine, mark the output so a late update/end cannot
    // revive it, and drop only the snapshot request that belongs to this drag.
    function cancelDrag(output, windowId) {
        const state = root.dragEngines[output];
        if (state)
            Engine.cancelDrag(state);
        root.clearOutputState(output);

        const marks = Object.assign({}, root.cancelledOutputs);
        marks[output] = true;
        root.cancelledOutputs = marks;

        root.invalidatePendingSnap(windowId, output);
    }

    function windowStillExists(windowId) {
        const windows = NiriService.windows || [];
        for (let i = 0; i < windows.length; i++) {
            if (String(windows[i].id) === String(windowId))
                return true;
        }
        return false;
    }

    // WindowClosed during a drag: niri sends no InteractiveMove end for that
    // window, so without this the overlay would stay until the next drag.
    function cleanupClosedDrags() {
        const outputs = Object.keys(root.dragEngines);
        for (let i = 0; i < outputs.length; i++) {
            const state = root.dragEngines[outputs[i]];
            if (!state || state.windowId === undefined || state.windowId === null)
                continue;
            if (Number(state.windowId) >= 0 && !root.windowStillExists(state.windowId))
                root.cancelDrag(outputs[i], state.windowId);
        }
        const pending = root.pendingSnap;
        if (pending && pending.windowId !== undefined && pending.windowId !== null
                && !root.windowStillExists(pending.windowId))
            root.invalidatePendingSnap(pending.windowId);
    }

    function handleMove(payload) {
        const output = String(payload.output || "");
        if (!output || !root.niriAvailable)
            return;

        const phase = Engine.normalizePhase(payload.phase);

        // A cancel never plans a snap and never asks for a snapshot. Handled
        // before any state creation so no overlay can flash.
        if (phase === "cancel") {
            root.cancelDrag(output, payload.window_id);
            return;
        }

        // A late update/end after a cancel must not recreate the overlay for
        // the cancelled drag. Only a fresh begin re-arms the output.
        if (phase !== "begin" && root.cancelledOutputs[output] && !root.dragEngines[output])
            return;

        root.hideOtherOutputs(output);

        const screen = root.screenByName(output);
        const layouts = root.selectorLayouts(output);
        const defaultLayout = root.layoutFor(output);

        let state = root.dragEngines[output];
        if (phase !== "begin" && state && Engine.isStaleUpdate(state, payload.window_id))
            return;

        if (phase === "begin") {
            const marks = Object.assign({}, root.cancelledOutputs);
            delete marks[output];
            root.cancelledOutputs = marks;
            // A new drag supersedes any drop still waiting for its snapshot.
            root.snapGeneration++;
            root.pendingSnap = null;
        }

        if (phase === "begin" || !state) {
            state = Engine.newDragState({
                mode: root.mode,
                showGrid: root.showGrid,
                layouts: layouts,
                defaultLayoutId: defaultLayout ? defaultLayout.id : ""
            });
            state.windowId = Number(payload.window_id) >= 0 ? payload.window_id : -1;
        }

        Engine.updateDrag(state, {
            x: Number(payload.x) || 0,
            y: Number(payload.y) || 0,
            areaW: screen ? screen.width : 0,
            areaH: screen ? screen.height : 0
        });

        const activeId = state.activeLayoutId;
        const active = layouts.find(item => item.id === activeId) || layouts[0] || null;
        const zones = active ? active.zones : [];
        const layout = Engine.layoutById(root.config, activeId) || defaultLayout;

        const engines = Object.assign({}, root.dragEngines);
        engines[output] = state;
        root.dragEngines = engines;
        root.publish(output, state, layout, zones, state.zone);

        if (phase === "end") {
            const zone = Engine.endDrag(state);
            if (zone && Number(payload.window_id) >= 0)
                root.requestSnap(payload.window_id, output, layout, zone);
            root.publish(output, state, layout, zones, null);
            const cleared = Object.assign({}, root.dragEngines);
            delete cleared[output];
            root.dragEngines = cleared;
        }
    }

    Connections {
        target: NiriService

        function onSsdZonePickerRequested(payload) {
            root.openPicker(payload);
        }

        function onInteractiveMove(payload) {
            root.handleMove(payload);
        }

        // WindowClosed has no dedicated signal; the window list is the
        // consumer-visible boundary. A drag whose window vanished is cleaned
        // up here, as is a pending snapshot for a closed window.
        function onWindowsChanged() {
            root.cleanupClosedDrags();
        }
    }

    Repeater {
        model: Quickshell.screens

        delegate: Item {
            id: screenHost

            required property var modelData
            readonly property string screenName: modelData.name
            readonly property var overlayState: root.stateFor(screenName)

            SnapPickerPopout {
                targetScreen: screenHost.modelData
                config: root.config
                portrait: root.portraitFor(screenHost.screenName)
                anchor: root.pickerAnchor
                shown: root.pickerShown && root.pickerScreen === screenHost.screenName
                onChosen: (layout, zone) => root.pickZone(layout, zone)
                onCancelled: root.closePicker()
            }

            DragZonesOverlay {
                targetScreen: screenHost.modelData
                shown: screenHost.overlayState.shown
                zones: screenHost.overlayState.zones
                activeZone: screenHost.overlayState.activeZone
                layoutName: screenHost.overlayState.layoutName
                selector: screenHost.overlayState.selector
                selectorZone: screenHost.overlayState.selectorZone
                selectorItems: screenHost.overlayState.selectorItems
                showGrid: root.showGrid
                surfaceAlpha: root.overlayAlpha
            }
        }
    }

    // Test/debug hook: feed a synthetic interactive-move sample so the
    // selector can be inspected without dragging a real window.
    IpcHandler {
        target: "duxZones"

        function simulateDrag(x: int, y: int, phase: string, output: string): string {
            output = output || NiriService.currentOutput || (Quickshell.screens[0] ? Quickshell.screens[0].name : "");
            if (!output)
                return "NO_OUTPUT";
            root.handleMove({
                output: output,
                x: x,
                y: y,
                phase: phase || "update",
                window_id: -1
            });
            return "OK";
        }

        function state(): string {
            return JSON.stringify(root.dragStates);
        }

        function zoneGap(): string {
            return String(root.zoneGapPxResolved);
        }
    }
}
