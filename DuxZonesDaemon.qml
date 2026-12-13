pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Io
import qs.Common
import qs.Services
import qs.Modules.Plugins
import "DuxZonesEngine.js" as Engine
import "snap-flow.js" as SnapFlow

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

    // A drop is only as good as the window list it is planned from.
    //
    // niri emits the new layout and InteractiveMove end as two events. On
    // newer niri the layout update is delivered first, so the post-drop list
    // is already in NiriService.windows when end arrives and the plan can be
    // built immediately. On older niri end arrives first and the list is
    // still pre-drop.
    //
    // At drag begin we record a signature of the dragged window's workspace;
    // at drop time we compare it. A changed signature means the layout has
    // landed (run now). An unchanged one means either an event still in
    // flight or a drop that did not change the layout: we wait for the next
    // window update and use a bounded cap as the fallback, so an event that
    // never comes cannot strand the snap and a fixed delay is not the
    // mechanism.
    property var pendingSnap: null
    property string snapBaseSignature: ""
    property bool snapBaseKnown: false
    property int snapGeneration: 0
    property var snapWaitConnection: null
    property bool snapWaiting: false

    Timer {
        id: snapCap

        interval: 120
        repeat: false
        onTriggered: root.runPendingSnap(root.snapGeneration)
    }

    function cancelSnapWait() {
        if (root.snapWaitConnection) {
            root.snapWaitConnection.disconnect();
            root.snapWaitConnection = null;
        }
        snapCap.stop();
        root.snapWaiting = false;
    }

    function snap(windowId, output, layout, zone) {
        root.cancelSnapWait();
        const gen = ++root.snapGeneration;
        root.pendingSnap = {
            windowId: windowId,
            output: output,
            layoutId: layout ? layout.id : "",
            layout: layout,
            zone: zone
        };

        const base = root.snapBaseKnown ? root.snapBaseSignature : null;
        // The baseline is consumed by this drop regardless of outcome.
        root.snapBaseKnown = false;
        const current = SnapFlow.signatureForWindow(NiriService.windows || [], windowId);
        const decision = SnapFlow.decide(base, current);
        if (decision === "cancel") {
            root.pendingSnap = null;
            root.snapBaseSignature = "";
            return;
        }
        if (decision === "run") {
            root.snapBaseSignature = "";
            root.runPendingSnap(gen);
            return;
        }
        root.snapBaseSignature = base;
        root.waitForLayout(gen);
    }

    function waitForLayout(gen) {
        root.snapWaiting = true;
        root.snapWaitConnection = NiriService.windowsChanged.connect(function () {
            if (gen !== root.snapGeneration || !root.pendingSnap)
                return;
            const pending = root.pendingSnap;
            const current = SnapFlow.signatureForWindow(NiriService.windows || [], pending.windowId);
            const decision = SnapFlow.decide(root.snapBaseSignature, current);
            if (decision === "cancel") {
                root.pendingSnap = null;
                root.snapBaseSignature = "";
                root.cancelSnapWait();
                return;
            }
            if (decision === "run")
                root.runPendingSnap(gen);
            // "wait": an unrelated window update, or the drop did not change
            // the layout. The cap timer still delivers the snap.
        });
        snapCap.restart();
    }

    function runPendingSnap(gen) {
        if (gen !== undefined && gen !== root.snapGeneration)
            return;
        root.cancelSnapWait();
        const pending = root.pendingSnap;
        root.pendingSnap = null;
        root.snapBaseSignature = "";
        if (!pending)
            return;
        // The window can be closed mid-drag; planning for a vanished window
        // would only produce a rejected plan.
        if (SnapFlow.signatureForWindow(NiriService.windows || [], pending.windowId) === null)
            return;
        const layout = Engine.layoutById(root.config, pending.layoutId) || pending.layout;
        if (!layout)
            return;
        const workspaceId = root.workspaceIdForWindow(pending.windowId) ?? root.activeWorkspaceForOutput(pending.output);
        const windows = root.windowsForWorkspace(workspaceId);
        const screen = root.screenByName(pending.output);
        const plan = Engine.planSnapToZone(windows, pending.windowId, layout, pending.zone, {
            floatingPolicy: root.config.floatingPolicy,
            sparseZonesPolicy: root.config.sparseZonesPolicy,
            zoneGapPx: root.config.zoneGapPx,
            areaW: screen ? screen.width : 0,
            areaH: screen ? screen.height : 0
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
            root.snap(root.pickerWindowId, root.pickerScreen, layout, zone);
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

    function handleMove(payload) {
        const output = String(payload.output || "");
        if (!output || !root.niriAvailable)
            return;
        root.hideOtherOutputs(output);

        const screen = root.screenByName(output);
        const layouts = root.selectorLayouts(output);
        const defaultLayout = root.layoutFor(output);
        const phase = String(payload.phase || "update");

        if (phase === "begin" && Number(payload.window_id) >= 0) {
            const signature = SnapFlow.signatureForWindow(NiriService.windows || [], payload.window_id);
            root.snapBaseSignature = signature === null ? "" : signature;
            root.snapBaseKnown = signature !== null;
        }

        let state = root.dragEngines[output];
        if (!state || phase === "begin") {
            state = Engine.newDragState({
                mode: root.mode,
                showGrid: root.showGrid,
                layouts: layouts,
                defaultLayoutId: defaultLayout ? defaultLayout.id : ""
            });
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
                root.snap(payload.window_id, output, layout, zone);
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
