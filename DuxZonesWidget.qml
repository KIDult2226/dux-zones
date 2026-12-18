pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import qs.Common
import qs.DCommon.Widgets
import qs.Services
import qs.Widgets
import qs.Modules.Plugins
import "DuxZonesEngine.js" as Engine

// Optional bar pill: shows the layout that applies to the focused output and
// applies any preset to the focused workspace in one tap.
PluginComponent {
    id: root

    readonly property var log: Log.scoped("duxZones")
    readonly property var config: ({
        customLayouts: pluginData.customLayouts || [],
        landscapeLayoutId: pluginData.landscapeLayoutId || "main-stack",
        portraitLayoutId: pluginData.portraitLayoutId || "portrait-split",
        landscapePresets: pluginData.landscapePresets || [],
        portraitPresets: pluginData.portraitPresets || [],
        floatingPolicy: pluginData.floatingPolicy || "tile",
        displayLayouts: pluginData.displayLayouts || {}
    })

    readonly property bool niriAvailable: CompositorService.isNiri && NiriService.socketPath !== ""

    readonly property var focusedWorkspace: {
        const workspaces = NiriService.allWorkspaces || [];
        for (let i = 0; i < workspaces.length; i++) {
            if (workspaces[i].is_focused)
                return workspaces[i];
        }
        return null;
    }

    readonly property string outputName: focusedWorkspace ? String(focusedWorkspace.output || "") : ""

    function portraitFor(name) {
        const screens = Quickshell.screens;
        for (let i = 0; i < screens.length; i++) {
            if (screens[i].name === name)
                return screens[i].height > screens[i].width;
        }
        return false;
    }

    readonly property var activeLayout: root.outputName
        ? Engine.layoutForOutput(root.config, root.outputName, root.portraitFor(root.outputName))
        : Engine.findPreset("main-stack")

    function windowsForWorkspace(workspaceId) {
        return (NiriService.windows || []).filter(window => window.workspace_id === workspaceId);
    }

    function screenFor(name) {
        const screens = Quickshell.screens;
        for (let i = 0; i < screens.length; i++) {
            if (screens[i].name === name)
                return screens[i];
        }
        return null;
    }

    function focusedWindowOn(windows) {
        for (let i = 0; i < windows.length; i++) {
            if (windows[i].is_focused)
                return windows[i];
        }
        return null;
    }

    function applyLayout(layout) {
        if (!root.focusedWorkspace) {
            root.log.warn("no focused workspace");
            return;
        }
        const windows = root.windowsForWorkspace(root.focusedWorkspace.id);
        const focused = root.focusedWindowOn(windows);
        const hasTiled = windows.some(window => !window.is_floating && !window.is_minimized);
        // A floating target has to be named explicitly, otherwise the engine
        // has no reason to pull it into the tiled layout.
        const targetWindowId = focused && (focused.is_floating || !hasTiled) ? focused.id : undefined;
        const screen = root.screenFor(root.outputName);
        const plan = Engine.planApplyPreset(windows, layout, {
            floatingPolicy: root.config.floatingPolicy,
            targetWindowId: targetWindowId,
            areaW: screen ? screen.width : 0,
            areaH: screen ? screen.height : 0
        });
        if (plan.error) {
            root.log.warn("layout rejected:", plan.error);
            return;
        }
        Quickshell.execDetached(["bash", "-c", Engine.buildScript(plan)]);
    }

    pillIcon: "grid_view"
    pillText: root.activeLayout ? root.activeLayout.code : ""
    pillActive: root.niriAvailable
    pillClickAction: () => root.applyLayout(root.activeLayout)
    pillRightClickAction: () => root.applyLayout(Engine.findPreset("focus"))
    popoutWidth: 520

    popoutContent: Component {
        PopoutComponent {
            Column {
                width: parent.width
                spacing: Theme.spacingM

                Row {
                    width: parent.width
                    spacing: Theme.spacingS

                    DIcon {
                        name: "grid_view"
                        size: Theme.iconSize - 2
                        color: Theme.primary
                        anchors.verticalCenter: parent.verticalCenter
                    }

                    StyledText {
                        text: I18n.trFor("duxZones", "Dux Zones")
                        color: Theme.surfaceText
                        font.pixelSize: Theme.fontSizeLarge
                        font.weight: Font.DemiBold
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }

                StyledText {
                    width: parent.width
                    text: root.outputName
                        ? I18n.trFor("duxZones", "Drag a titlebar to a zone, or apply a layout to") + " " + root.outputName
                        : I18n.trFor("duxZones", "No focused niri workspace")
                    color: Theme.surfaceVariantText
                    font.pixelSize: Theme.fontSizeSmall
                    wrapMode: Text.WordWrap
                }

                Flow {
                    width: parent.width
                    spacing: Theme.spacingM

                    Repeater {
                        model: Engine.allLayouts(root.config)

                        delegate: Column {
                            id: layoutCard

                            required property var modelData

                            spacing: Theme.spacingXS
                            width: 150

                            StyledText {
                                width: layoutCard.width
                                text: layoutCard.modelData.name
                                color: Theme.surfaceVariantText
                                font.pixelSize: Theme.fontSizeSmall
                                elide: Text.ElideRight
                            }

                            Rectangle {
                                id: layoutThumb

                                width: layoutCard.width
                                height: 84
                                radius: Theme.cornerRadius
                                color: cardArea.containsMouse
                                    ? Qt.alpha(Theme.primary, 0.18)
                                    : Qt.alpha(Theme.surfaceContainerHigh, 0.9)
                                border.width: 1
                                border.color: Qt.alpha(Theme.outline, 0.3)

                                Repeater {
                                    model: Engine.zoneRects(layoutCard.modelData, { gap: 0.02 })

                                    delegate: Rectangle {
                                        required property var modelData

                                        x: modelData.x * layoutThumb.width + 3
                                        y: modelData.y * layoutThumb.height + 3
                                        width: Math.max(6, modelData.w * layoutThumb.width - 6)
                                        height: Math.max(6, modelData.h * layoutThumb.height - 6)
                                        radius: Math.max(2, Theme.cornerRadius * 0.4)
                                        color: Qt.alpha(Theme.primary, 0.3)
                                    }
                                }

                                MouseArea {
                                    id: cardArea

                                    anchors.fill: parent
                                    hoverEnabled: true
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        root.applyLayout(layoutCard.modelData);
                                        root.closePopout();
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
