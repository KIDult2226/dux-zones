pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Wayland
import qs.Common
import qs.DCommon.Widgets
import qs.Widgets
import "DuxZonesEngine.js" as Engine

// Anchored under the compositor titlebar's snap button.
//
// The request carries the button rectangle in output-local logical pixels, so
// this is a full-output overlay whose card is placed next to that rectangle and
// clamped inside the screen. Each layout is a thumbnail of its zones; tapping a
// zone emits `chosen(layout, zone)`.
Item {
    id: root

    property var targetScreen: null
    property var anchor: ({ x: 0, y: 0, w: 0, h: 0 })
    property var config: ({})
    property bool portrait: false
    property bool shown: false

    signal chosen(var layout, var zone)
    signal cancelled()

    readonly property real margin: 12
    readonly property real cardWidth: Math.min(560, Math.max(280, screenWidth - margin * 2))
    readonly property real cardHeight: Math.min(420, Math.max(200, screenHeight - margin * 2))

    readonly property real screenWidth: targetScreen ? targetScreen.width : 0
    readonly property real screenHeight: targetScreen ? targetScreen.height : 0

    // Configured preset sets for this orientation; falls back to every built-in of
    // that orientation when nothing is configured.
    readonly property var allLayouts: {
        const layouts = Engine.presetsForOrientation(config, portrait);
        return layouts.length > 0 ? layouts : Engine.allLayouts(config);
    }

    // Prefer below the button; flip above when it would overflow, then clamp.
    readonly property real cardX: Math.max(margin, Math.min(screenWidth - cardWidth - margin,
        (anchor.x + anchor.w / 2) - cardWidth / 2))

    readonly property real cardY: {
        const below = anchor.y + anchor.h + 8;
        const above = anchor.y - cardHeight - 8;
        if (below + cardHeight + margin <= screenHeight)
            return below;
        if (above >= margin)
            return above;
        return Math.max(margin, Math.min(screenHeight - cardHeight - margin, below));
    }

    PanelWindow {
        id: window

        screen: root.targetScreen
        visible: root.shown
        color: "transparent"
        WlrLayershell.namespace: "dms:plugin:duxZones:picker"
        WlrLayershell.layer: WlrLayer.Overlay
        WlrLayershell.exclusiveZone: -1
        WlrLayershell.keyboardFocus: root.shown ? WlrKeyboardFocus.Exclusive : WlrKeyboardFocus.None

        anchors {
            top: true
            left: true
            right: true
            bottom: true
        }

        Region {
            id: emptyRegion
        }

        mask: root.shown ? null : emptyRegion

        Rectangle {
            anchors.fill: parent
            focus: root.shown
            Keys.onEscapePressed: root.cancelled()
            color: Qt.rgba(0, 0, 0, 0.28)
            opacity: root.shown ? 1 : 0
            Behavior on opacity {
                NumberAnimation {
                    duration: 120
                    easing.type: Easing.OutCubic
                }
            }

            MouseArea {
                anchors.fill: parent
                onClicked: root.cancelled()
            }
        }

        Rectangle {
            id: card

            x: root.cardX
            y: root.cardY
            width: root.cardWidth
            height: Math.min(root.cardHeight, content.implicitHeight + Theme.spacingL * 2)
            radius: Theme.cornerRadius * 1.5
            color: Qt.alpha(Theme.surfaceContainer, 0.97)
            border.width: 1
            border.color: Qt.alpha(Theme.outline, 0.35)
            opacity: root.shown ? 1 : 0
            scale: root.shown ? 1 : 0.96

            Behavior on opacity {
                NumberAnimation {
                    duration: 140
                    easing.type: Easing.OutCubic
                }
            }
            Behavior on scale {
                NumberAnimation {
                    duration: 180
                    easing.type: Easing.OutCubic
                }
            }

            MouseArea {
                anchors.fill: parent
            }

            Column {
                id: content

                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Theme.spacingL
                spacing: Theme.spacingM

                Row {
                    width: parent.width
                    spacing: Theme.spacingS

                    StyledText {
                        text: "吸附到分屏"
                        font.pixelSize: Theme.fontSizeMedium
                        font.weight: Font.DemiBold
                        color: Theme.surfaceText
                    }

                    Item {
                        width: parent.width - 120
                        height: 1
                    }

                    Rectangle {
                        width: 28
                        height: 28
                        radius: 14
                        color: closeArea.containsMouse ? Qt.alpha(Theme.primary, 0.2) : "transparent"

                        StyledText {
                            anchors.centerIn: parent
                            text: "✕"
                            color: Theme.surfaceVariantText
                        }

                        MouseArea {
                            id: closeArea

                            anchors.fill: parent
                            hoverEnabled: true
                            onClicked: root.cancelled()
                        }
                    }
                }

                Flickable {
                    width: parent.width
                    height: Math.min(320, Math.max(120, root.cardHeight - Theme.spacingL * 2 - 40))
                    contentWidth: width
                    contentHeight: grid.implicitHeight
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds

                    Flow {
                        id: grid

                        width: parent.width
                        spacing: Theme.spacingM

                        Repeater {
                            model: root.allLayouts

                            delegate: Column {
                                id: layoutCard

                                required property var modelData
                                readonly property var layoutRef: modelData

                                spacing: Theme.spacingXS
                                width: 168

                                StyledText {
                                    text: layoutCard.modelData.name + "  " + (layoutCard.modelData.code || "")
                                    font.pixelSize: Theme.fontSizeSmall
                                    color: Theme.surfaceVariantText
                                    elide: Text.ElideRight
                                    width: layoutCard.width
                                }

                                Rectangle {
                                    id: layoutThumb

                                    width: layoutCard.width
                                    height: 96
                                    radius: Theme.cornerRadius
                                    color: Qt.alpha(Theme.surface, 0.85)
                                    border.width: 1
                                    border.color: Qt.alpha(Theme.outline, 0.25)
                                    clip: true

                                    Repeater {
                                        model: Engine.zoneRects(layoutCard.modelData, { gap: 0.02 })

                                        delegate: Rectangle {
                                            required property var modelData

                                            x: modelData.x * layoutThumb.width + 3
                                            y: modelData.y * layoutThumb.height + 3
                                            width: Math.max(8, modelData.w * layoutThumb.width - 6)
                                            height: Math.max(8, modelData.h * layoutThumb.height - 6)
                                            radius: Math.max(3, Theme.cornerRadius * 0.5)
                                            color: zoneArea.containsMouse ? Qt.alpha(Theme.primary, 0.85) : Qt.alpha(Theme.primary, 0.28)
                                            border.width: zoneArea.containsMouse ? 1.5 : 1
                                            border.color: Qt.alpha(Theme.primary, 0.9)

                                            Behavior on color {
                                                ColorAnimation {
                                                    duration: 90
                                                }
                                            }

                                            MouseArea {
                                                id: zoneArea

                                                anchors.fill: parent
                                                hoverEnabled: true
                                                onClicked: root.chosen(layoutCard.layoutRef, modelData)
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
    }
}
