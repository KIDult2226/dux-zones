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
    property var selector: null
    property var selectorZone: null
    property var selectorItems: []
    property bool showGrid: false
    // The strip keeps rendering while it scales/fades out.
    property bool selectorVisible: false
    property real surfaceAlpha: 0.16

    onShownChanged: {
        if (root.shown) {
            root.selectorVisible = true;
        } else {
            selectorExit.restart();
        }
    }

    Timer {
        id: selectorExit

        interval: 150
        onTriggered: if (!root.shown) root.selectorVisible = false
    }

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
            color: Qt.rgba(0, 0, 0, root.shown && root.showGrid ? 0.18 : 0)
            opacity: root.shown && root.showGrid ? 1 : 0
            Behavior on opacity {
                NumberAnimation {
                    duration: 120
                    easing.type: Easing.OutCubic
                }
            }
        }

        Repeater {
            model: root.shown && root.showGrid ? root.zones : []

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

        // FancyZones-style layout picker: appears at the top centre only while
        // a window is being dragged. The pointer is tracked through the
        // compositor's InteractiveMove events, so these thumbnails never steal
        // input and work even though the drag owns the pointer.
        Rectangle {
            id: selectorStrip

            visible: root.selectorVisible && root.selector !== null
            opacity: root.selectorVisible ? 1 : 0
            scale: root.selectorVisible ? 1 : 0.86
            Behavior on opacity {
                NumberAnimation {
                    duration: 140
                    easing.type: Easing.OutCubic
                }
            }
            Behavior on scale {
                NumberAnimation {
                    duration: 180
                    easing.type: Easing.OutBack
                    easing.overshoot: 1.15
                }
            }
            x: root.selector ? root.selector.x : 0
            y: root.selector ? root.selector.y : 0
            width: root.selector ? root.selector.w : 0
            height: root.selector ? root.selector.h : 0
            radius: 10
            color: Qt.alpha(Theme.surfaceContainer, 0.95)
            border.width: 1
            border.color: Qt.alpha(Theme.outline, 0.45)

            Repeater {
                model: root.selector ? root.selectorItems : []

                delegate: Item {
                    id: thumb

                    required property var modelData
                    required property int index
                    readonly property real inset: 3

                    readonly property var strip: root.selector

                    x: strip ? strip.pad + index * (strip.thumbW + strip.gap) : 0
                    y: strip ? strip.pad : 0
                    width: strip ? strip.thumbW : 0
                    height: strip ? strip.thumbH : 0

                    Rectangle {
                        anchors.fill: parent
                        radius: 6
                        color: thumb.modelData.active
                            ? Theme.primary
                            : Qt.alpha(Theme.surfaceText, 0.08)
                        border.width: thumb.modelData.active ? 0 : 1
                        border.color: Qt.alpha(Theme.outline, 0.35)

                        Behavior on color {
                            ColorAnimation {
                                duration: 80
                            }
                        }
                    }

                    Repeater {
                        model: thumb.modelData.zones

                        delegate: Rectangle {
                            required property var modelData

                            x: thumb.inset + modelData.x * (thumb.width - thumb.inset * 2)
                            y: thumb.inset + modelData.y * (thumb.height - thumb.inset * 2)
                            width: Math.max(2, modelData.w * (thumb.width - thumb.inset * 2) - 1)
                            height: Math.max(2, modelData.h * (thumb.height - thumb.inset * 2) - 1)
                            readonly property bool chosen: thumb.modelData.active
                                && root.selectorZone !== null
                                && root.selectorZone.col === modelData.col
                                && root.selectorZone.row === modelData.row

                            radius: 2
                            color: chosen
                                ? Theme.primaryText
                                : thumb.modelData.active
                                    ? Qt.alpha(Theme.primaryText, 0.4)
                                    : Qt.alpha(Theme.surfaceText, 0.35)

                            Behavior on color {
                                ColorAnimation {
                                    duration: 80
                                }
                            }
                        }
                    }
                }
            }
        }

        // Corner hint keeps the gesture discoverable without a tutorial.
        Rectangle {
            visible: root.shown && root.showGrid && root.layoutName !== ""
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
