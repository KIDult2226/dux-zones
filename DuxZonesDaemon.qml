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

    // Dux Zones and niri's native drag arrangement must never both act on the
    // same release. The selector strip stays visible during a drag, but Dux
    // Zones only takes ownership while the pointer is inside its strip (or a
    // visible full-screen grid cell); outside it niri keeps native dragging.
    // "off" disables the drag overlay and leaves only the ⊞ picker.
    readonly property bool dragModeEnabled: Engine.arrangementActiveForMode(root.mode)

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

    // niri has one move grab. A monitor crossing changes the geometry, not the grab.
    property var drag: null
    property var dragStates: ({})
    property string pickerScreen: ""
    property var pickerAnchor: ({ x: 0, y: 0, w: 0, h: 0 })
    property int pickerWindowId: -1
    property bool pickerShown: false

    readonly property bool niriAvailable: CompositorService.isNiri && NiriService.socketPath !== ""

    property bool _nativeArrangementSynced: false
    property bool _nativeArrangementDisabled: false
    property bool _nativeArrangementTouched: false
    property bool _nativeArrangementWarned: false
    property bool _nativeArrangementInFlight: false
    property bool _nativeArrangementQueued: false
    property bool _nativeArrangementQueuedDisable: false
    property bool _nativeArrangementQueuedForce: false
    property int _nativeArrangementGeneration: 0

    onModeChanged: {
        if (!root.dragModeEnabled)
            root.clearDrag();
        root.syncNativeArrangement(false, true);
    }
    onNiriAvailableChanged: {
        if (root.niriAvailable)
            root.syncNativeArrangement(root.drag ? root.drag.active === true : false, true);
    }
    Component.onCompleted: Qt.callLater(function () {
        root.syncNativeArrangement(false, true);
    })
    Component.onDestruction: {
        // Leaving Dux Zones must hand window arrangement back to niri. Only
        // restore if this daemon ever touched it; re-enabling is harmless.
        if (root._nativeArrangementTouched && root.niriAvailable)
            Quickshell.execDetached(Engine.nativeArrangementCommand(false));
    }

    // disableNative = true means Dux Zones owns the current drop and niri's
    // native interactive-move arrangement must be disabled. False restores
    // native niri behavior for ordinary window dragging. Only one niri action
    // runs at a time; pointer updates arriving while it is in flight coalesce
    // into the latest desired state instead of spawning a command per frame.
    function syncNativeArrangement(disableNative, force) {
        if (!root.niriAvailable) {
            root._nativeArrangementSynced = false;
            return;
        }
        disableNative = !!disableNative;
        if (root._nativeArrangementInFlight) {
            if (force || root._nativeArrangementQueued || root._nativeArrangementDisabled !== disableNative) {
                root._nativeArrangementQueued = true;
                root._nativeArrangementQueuedDisable = disableNative;
                root._nativeArrangementQueuedForce = !!root._nativeArrangementQueuedForce || !!force;
            }
            return;
        }
        if (!force && root._nativeArrangementSynced && root._nativeArrangementDisabled === disableNative)
            return;
        root._nativeArrangementTouched = true;
        root._nativeArrangementInFlight = true;
        const gen = ++root._nativeArrangementGeneration;
        const id = "duxZones.nativeArrangement." + gen;
        Proc.runCommand(id, Engine.nativeArrangementCommand(disableNative), function (stdout, exitCode) {
            Qt.callLater(function () {
                Proc.release(id);
            });
            if (gen !== root._nativeArrangementGeneration)
                return;
            root._nativeArrangementInFlight = false;
            if (exitCode === 0) {
                root._nativeArrangementSynced = true;
                root._nativeArrangementDisabled = disableNative;
                root._nativeArrangementWarned = false;
            } else {
                root._nativeArrangementSynced = false;
                if (!root._nativeArrangementWarned) {
                    root._nativeArrangementWarned = true;
                    root.log.warn("niri rejected set-native-window-arrangement; upgrade niri so Dux Zones can own window drops");
                }
            }
            if (root._nativeArrangementQueued) {
                const wantDisabled = root._nativeArrangementQueuedDisable;
                const wantForce = root._nativeArrangementQueuedForce;
                root._nativeArrangementQueued = false;
                root._nativeArrangementQueuedDisable = false;
                root._nativeArrangementQueuedForce = false;
                root.syncNativeArrangement(wantDisabled, wantForce
                    || !root._nativeArrangementSynced
                    || root._nativeArrangementDisabled !== wantDisabled);
            }
        }, 0, 1500, root);
    }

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
    property int snapFetchSeq: 0

    function outputForWorkspace(workspaceId) {
        const workspaces = NiriService.allWorkspaces || [];
        for (let i = 0; i < workspaces.length; i++) {
            if (String(workspaces[i].id) === String(workspaceId))
                return workspaces[i].output;
        }
        return "";
    }

    function fetchSnapSnapshot(gen) {
        const id = "duxZones.snap." + gen + "." + (++root.snapFetchSeq);
        Proc.runCommand(id, ["niri", "msg", "--json", "windows"], function (stdout, exitCode) {
            Qt.callLater(function () {
                Proc.release(id);
            });
            root.applySnapSnapshot(gen, stdout, exitCode);
        }, 0, 1500, root);
    }

    function requestSnap(windowId, output, layout, zone) {
        const gen = ++root.snapGeneration;
        root.pendingSnap = {
            windowId: windowId,
            output: output,
            layoutId: layout ? layout.id : "",
            layout: layout,
            zone: zone,
            movedToOutput: false
        };
        root.fetchSnapSnapshot(gen);
    }

    function applySnapSnapshot(gen, stdout, exitCode) {
        if (gen !== root.snapGeneration)
            return;
        const pending = root.pendingSnap;
        if (!pending)
            return;
        if (exitCode !== 0) {
            root.pendingSnap = null;
            return;
        }
        let snapshot = null;
        try {
            snapshot = JSON.parse(stdout);
        } catch (e) {
            root.pendingSnap = null;
            return;
        }
        if (!Array.isArray(snapshot)) {
            root.pendingSnap = null;
            return;
        }
        const affected = Engine.snapshotWorkspace(snapshot, pending.windowId);
        if (!affected) {
            root.pendingSnap = null;
            return;
        }
        // The end event uses the committed output. Never apply its geometry to
        // another monitor if the window moved again while the query was in flight.
        const output = root.outputForWorkspace(affected.workspaceId);
        if (!output) {
            root.pendingSnap = null;
            return;
        }
        if (output !== pending.output) {
            // Niri restores a dragged window to its origin output when native
            // arrangement is off. If the zone belongs to another output, move
            // the window there first and read the authoritative layout again.
            // A second mismatch is a real cross-output failure, not a retry loop.
            if (!pending.movedToOutput) {
                pending.movedToOutput = true;
                const moveId = "duxZones.snapMove." + gen;
                Proc.runCommand(moveId, Engine.moveWindowToMonitorCommand(pending.windowId, pending.output), function (_, moveExit) {
                    Qt.callLater(function () {
                        Proc.release(moveId);
                    });
                    if (gen !== root.snapGeneration)
                        return;
                    if (moveExit !== 0) {
                        root.pendingSnap = null;
                        return;
                    }
                    root.fetchSnapSnapshot(gen);
                }, 0, 1500, root);
                return;
            }
            root.pendingSnap = null;
            return;
        }
        root.pendingSnap = null;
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
        const next = {};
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
                // Only highlight a layout once the pointer is actually inside
                // Dux Zones' activation region.
                active: state.active === true && item.id === state.activeLayoutId
            }))
        };
        root.dragStates = next;
    }

    function clearDrag() {
        root.drag = null;
        root.dragStates = {};
        root.syncNativeArrangement(false, false);
    }

    function windowStillExists(windowId) {
        const windows = NiriService.windows || [];
        for (let i = 0; i < windows.length; i++) {
            if (String(windows[i].id) === String(windowId))
                return true;
        }
        return false;
    }

    // A destroyed window has no terminal move event.
    function cleanupClosedDrags() {
        if (root.drag && root.drag.windowId >= 0 && !root.windowStillExists(root.drag.windowId))
            root.clearDrag();
        if (root.pendingSnap && !root.windowStillExists(root.pendingSnap.windowId)) {
            root.pendingSnap = null;
            root.snapGeneration++;
        }
    }

    function handleMove(payload) {
        const output = String(payload.output || "");
        if (!output || !root.niriAvailable)
            return;

        const phase = Engine.normalizePhase(payload.phase);
        let state = root.drag;
        const route = Engine.routeDrag(state, phase, payload.window_id, output);
        if (route === "ignore")
            return;
        if (route === "cancel") {
            Engine.cancelDrag(state);
            root.clearDrag();
            return;
        }
        if (route === "begin") {
            root.snapGeneration++;
            root.pendingSnap = null;
        }
        if (route === "begin" || route === "cross") {
            const layouts = root.selectorLayouts(output);
            const defaultLayout = root.layoutFor(output);
            state = Engine.newDragState({
                mode: root.mode,
                showGrid: root.showGrid,
                layouts: layouts,
                defaultLayoutId: defaultLayout ? defaultLayout.id : ""
            });
            state.output = output;
            state.windowId = payload.window_id;
            root.drag = state;
        }

        const screen = root.screenByName(output);
        Engine.updateDrag(state, {
            x: Number(payload.x) || 0,
            y: Number(payload.y) || 0,
            areaW: screen ? screen.width : 0,
            areaH: screen ? screen.height : 0
        });

        const ownsDrop = state.active === true;
        const layouts = state.config.layouts;
        const activeId = state.activeLayoutId;
        const active = layouts.find(item => item.id === activeId) || layouts[0] || null;
        const zones = active ? active.zones : [];
        const layout = Engine.layoutById(root.config, activeId) || root.layoutFor(output);
        if (phase === "end") {
            const zone = Engine.endDrag(state);
            // Only hand the drop to Dux Zones when it owned the grab at
            // release. Outside the activation region niri already handled the
            // release natively; snapping too would move the window twice.
            if (ownsDrop && zone && Number(payload.window_id) >= 0)
                root.requestSnap(payload.window_id, output, layout, zone);
            root.clearDrag();
        } else {
            root.syncNativeArrangement(ownsDrop, false);
            root.publish(output, state, layout, zones, state.zone);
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

        function arrangement(): string {
            return JSON.stringify({
                active: root.drag ? root.drag.active === true : false,
                nativeDisabled: root._nativeArrangementDisabled,
                synced: root._nativeArrangementSynced
            });
        }

        function zoneGap(): string {
            return String(root.zoneGapPxResolved);
        }
    }
}
