pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Wayland
import qs.Common
import qs.Widgets

// Translucent zone grid shown while a window is dragged by its titlebar.
//
// Input goes straight through: the compositor owns the drag, and the daemon
// only needs the InteractiveMove events to know where the pointer is.
Item {
    id: root

    property var targetScreen: null
    property bool shown: false
    property var zones: []
    property var activeZone: null
    property string layoutName: ""
    property real surfaceAlpha: 0.16

    PanelWindow {
        id: window

        screen: root.targetScreen
        visible: root.shown
        color: "transparent"
        WlrLayershell.namespace: "dms:plugin:duxZones:zones"
        WlrLayershell.layer: WlrLayer.Overlay
        WlrLayershell.exclusiveZone: -1
        WlrLayershell.keyboardFocus: WlrKeyboardFocus.None

        anchors {
            top: true
            left: true
            right: true
            bottom: true
        }

        Region {
            id: emptyRegion
        }

        mask: emptyRegion

        Rectangle {
            anchors.fill: parent
            color: Qt.rgba(0, 0, 0, root.shown ? 0.18 : 0)
            opacity: root.shown ? 1 : 0
            Behavior on opacity {
                NumberAnimation {
                    duration: 120
                    easing.type: Easing.OutCubic
                }
            }
        }

        Repeater {
            model: root.shown ? root.zones : []

            delegate: Rectangle {
                required property var modelData

                readonly property bool active: root.activeZone !== null
                    && root.activeZone.col === modelData.col
                    && root.activeZone.row === modelData.row

                x: modelData.x * window.width + 6
                y: modelData.y * window.height + 6
                width: Math.max(12, modelData.w * window.width - 12)
                height: Math.max(12, modelData.h * window.height - 12)
                radius: Theme.cornerRadius * 1.2
                color: active
                    ? Qt.alpha(Theme.primary, 0.32)
                    : Qt.alpha(Theme.surfaceContainer, root.surfaceAlpha)
                border.width: active ? 2.5 : 1
                border.color: active ? Theme.primary : Qt.alpha(Theme.outline, 0.35)

                Behavior on color {
                    ColorAnimation {
                        duration: 90
                    }
                }
                Behavior on border.width {
                    NumberAnimation {
                        duration: 90
                    }
                }

                StyledText {
                    anchors.centerIn: parent
                    width: parent.width - 16
                    text: parent.modelData.label
                    visible: parent.active
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.WordWrap
                    font.pixelSize: Theme.fontSizeLarge
                    font.weight: Font.DemiBold
                    color: Theme.surfaceText
                }
            }
        }

        // Corner hint keeps the gesture discoverable without a tutorial.
        Rectangle {
            visible: root.shown && root.layoutName !== ""
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.bottom: parent.bottom
            anchors.bottomMargin: 24
            width: hint.implicitWidth + Theme.spacingL * 2
            height: hint.implicitHeight + Theme.spacingS * 2
            radius: height / 2
            color: Qt.alpha(Theme.surfaceContainer, 0.92)
            border.width: 1
            border.color: Qt.alpha(Theme.outline, 0.3)

            StyledText {
                id: hint

                anchors.centerIn: parent
                text: root.activeZone ? root.layoutName + " · " + root.activeZone.label : root.layoutName + " · 松开以吸附"
                font.pixelSize: Theme.fontSizeSmall
                color: Theme.surfaceVariantText
            }
        }
    }
}
