pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import qs.Common
import qs.DCommon.Widgets
import qs.Widgets
import qs.Modules.Plugins
import "DuxZonesEngine.js" as Engine

PluginSettings {
    id: root

    pluginId: "duxZones"

    property var customLayouts: []
    property int editingIndex: -1
    property var editing: null
    property bool ready: false

    readonly property var layoutOptions: {
        const options = [{ label: "跟随方向默认", value: "" }];
        const layouts = Engine.allLayouts({ customLayouts: root.customLayouts });
        for (let i = 0; i < layouts.length; i++)
            options.push({ label: layouts[i].name, value: layouts[i].id });
        return options;
    }

    readonly property var editingZones: root.editing
        ? Engine.zoneRects(root.editing, { gap: 0.02 })
        : []

    Component.onCompleted: root.loadCustomLayouts()
    onPluginServiceChanged: root.loadCustomLayouts()

    function loadCustomLayouts() {
        if (!root.pluginService) {
            root.ready = true;
            return;
        }
        const stored = root.pluginService.loadPluginData("duxZones", "customLayouts", []);
        root.customLayouts = Array.isArray(stored) ? stored : [];
        root.ready = true;
    }

    function persist() {
        if (root.pluginService)
            root.pluginService.savePluginData("duxZones", "customLayouts", root.customLayouts);
    }

    function newLayout() {
        return {
            id: "custom-" + Date.now().toString(36),
            name: "自定义 " + (root.customLayouts.length + 1),
            code: "C" + (root.customLayouts.length + 1),
            orientation: "landscape",
            columns: [{ widthPct: 50, rows: [100] }, { widthPct: 50, rows: [100] }]
        };
    }

    function addLayout() {
        const layout = root.newLayout();
        root.customLayouts = root.customLayouts.concat([layout]);
        root.editingIndex = root.customLayouts.length - 1;
        root.editing = Engine.clone(layout);
        root.persist();
    }

    function duplicateLayout(index) {
        const source = Engine.clone(root.customLayouts[index]);
        source.id = "custom-" + Date.now().toString(36);
        source.name = source.name + " 副本";
        source.code = source.code + "c";
        root.customLayouts = root.customLayouts.concat([source]);
        root.editingIndex = root.customLayouts.length - 1;
        root.editing = Engine.clone(source);
        root.persist();
    }

    function deleteLayout(index) {
        const next = root.customLayouts.slice();
        next.splice(index, 1);
        root.customLayouts = next;
        if (root.editingIndex === index) {
            root.editingIndex = -1;
            root.editing = null;
        } else if (root.editingIndex > index) {
            root.editingIndex--;
        }
        root.persist();
    }

    function editLayout(index) {
        root.editingIndex = index;
        root.editing = Engine.clone(root.customLayouts[index]);
    }

    // Writes the edited layout back into the store; called after every change.
    function commitEditing() {
        if (!root.editing || root.editingIndex < 0)
            return;
        const next = root.customLayouts.slice();
        next[root.editingIndex] = Engine.clone(root.editing);
        root.customLayouts = next;
        root.persist();
    }

    function normalizeEditing() {
        if (!root.editing)
            return;
        // Nudge percentages so the column widths always add up to 100.
        const widths = Engine.normalizedWidths(root.editing.columns);
        const columns = root.editing.columns.map((column, index) => ({
            widthPct: Math.round(widths[index] * 100) / 100,
            rows: Engine.normalizedRows(column.rows).map(value => Math.round(value * 100) / 100)
        }));
        root.editing = Object.assign(Engine.clone(root.editing), { columns: columns });
        root.commitEditing();
    }

    function setColumnCount(count) {
        if (!root.editing)
            return;
        const columns = root.editing.columns.slice();
        while (columns.length > count)
            columns.pop();
        while (columns.length < count) {
            const even = Math.round(100 / (columns.length + 1) * 100) / 100;
            columns.push({ widthPct: even, rows: [100] });
        }
        const widths = Engine.normalizedWidths(columns);
        root.editing = Object.assign(Engine.clone(root.editing), {
            columns: columns.map((column, index) => ({
                widthPct: Math.round(widths[index] * 100) / 100,
                rows: column.rows
            }))
        });
        root.commitEditing();
    }

    function setRowCount(columnIndex, count) {
        if (!root.editing)
            return;
        const columns = root.editing.columns.map((column, index) => {
            if (index !== columnIndex)
                return column;
            const rows = column.rows.slice();
            while (rows.length > count)
                rows.pop();
            while (rows.length < count)
                rows.push(Math.round(100 / (rows.length + 1) * 100) / 100);
            return { widthPct: column.widthPct, rows: Engine.normalizedRows(rows).map(v => Math.round(v * 100) / 100) };
        });
        root.editing = Object.assign(Engine.clone(root.editing), { columns: columns });
        root.commitEditing();
    }

    function setColumnWidth(columnIndex, value) {
        if (!root.editing)
            return;
        const direct = root.editing.columns.map((column, index) => index === columnIndex
            ? { widthPct: value, rows: column.rows }
            : { widthPct: column.widthPct, rows: column.rows });
        const widths = Engine.normalizedWidths(direct);
        root.editing = Object.assign(Engine.clone(root.editing), {
            columns: direct.map((column, index) => ({
                widthPct: Math.round(widths[index] * 100) / 100,
                rows: column.rows
            }))
        });
        root.commitEditing();
    }

    function setRowHeight(columnIndex, rowIndex, value) {
        if (!root.editing)
            return;
        const columns = root.editing.columns.map((column, index) => {
            if (index !== columnIndex)
                return column;
            const rows = column.rows.slice();
            rows[rowIndex] = value;
            const total = rows.reduce((sum, row) => sum + row, 0) || 1;
            const scaled = rows.map(row => Math.round((row / total) * 100 * 100) / 100);
            return { widthPct: column.widthPct, rows: scaled };
        });
        root.editing = Object.assign(Engine.clone(root.editing), { columns: columns });
        root.commitEditing();
    }

    Column {
        width: parent.width
        spacing: Theme.spacingM

        StyledText {
            text: "Dux Zones"
            font.pixelSize: Theme.fontSizeLarge
            font.weight: Font.Bold
            color: Theme.surfaceText
        }

        StyledText {
            width: parent.width
            text: "用 SSD 标题栏的 ⊞ 按钮选择分屏，或拖动标题栏把窗口吸附到高亮区域。无需读取输入设备。"
            font.pixelSize: Theme.fontSizeSmall
            color: Theme.surfaceVariantText
            wrapMode: Text.WordWrap
        }

        StyledRect {
            width: parent.width
            height: 1
            color: Theme.surfaceVariant
        }

        StyledText {
            text: "拖拽触发"
            font.pixelSize: Theme.fontSizeMedium
            font.weight: Font.DemiBold
            color: Theme.surfaceText
        }

        ToggleSetting {
            settingKey: "showGrid"
            label: "拖动时显示整屏吸附格"
            description: "关闭（默认）时只显示顶部布局选择条：指针直接移到缩略图里的小格上就完成布局+区域选择，松手吸附，不再出现覆盖整屏的格子。打开后额外显示整屏吸附格（旧行为）。"
            defaultValue: false
        }

        SliderSetting {
            settingKey: "zoneGapPx"
            label: "吸附窗口间距"
            description: "浮动精确放置时窗口与工作区边缘的间距（像素）。-1 = 自动跟随 DMS 生成的 niri 窗口间距（本机为 4），也可手动覆盖为任意值。"
            minimum: -1
            maximum: 40
            defaultValue: -1
            unit: "px"
        }

        SelectionSetting {
            settingKey: "sparseZonesPolicy"
            label: "窗口不够填满布局时"
            description: "niri 的平铺列从左边开始排列，也没有空列。若拖动的窗口要放进右侧/下方的格子、但左侧/上方没有足够窗口占位，平铺无法表达该位置。默认“浮动精确放置”会把窗口浮起并放到格子对应的像素区域；选“尽力平铺”则沿用旧行为（按目标列宽度左对齐）。"
            options: [
                { label: "浮动精确放置（推荐）", value: "float" },
                { label: "尽力平铺（左对齐）", value: "tile" }
            ]
            defaultValue: "float"
        }

        SelectionSetting {
            settingKey: "mode"
            label: "窗口拖拽排列方式"
            description: "拖动窗口时布局条会在屏幕上方出现，但只有鼠标进入布局条（或启用全屏网格时的网格区域）才由 Dux Zones 接管松手并暂时停用 niri 原生排列；鼠标在布局条外时仍是 niri 原生窗口拖拽排列。选择“仅用 ⊞ 选择器”则关闭拖动布局条，保留 SSD 标题栏的 ⊞ 分区选择器。"
            options: [
                { label: "Dux Zones（指针进入布局条时接管）", value: "selector" },
                { label: "仅用 ⊞ 选择器（始终 niri 原生拖拽）", value: "off" }
            ]
            defaultValue: "selector"
        }

        SliderSetting {
            settingKey: "overlayAlpha"
            label: "覆层不透明度"
            minimum: 5
            maximum: 60
            defaultValue: 16
            unit: "%"
        }

        StyledRect {
            width: parent.width
            height: 1
            color: Theme.surfaceVariant
        }

        StyledText {
            text: "浮动窗口"
            font.pixelSize: Theme.fontSizeMedium
            font.weight: Font.DemiBold
            color: Theme.surfaceText
        }

        SelectionSetting {
            settingKey: "floatingPolicy"
            label: "浮动窗口分屏策略"
            description: "转为平铺：吸附时把浮动窗口并入分屏。保持浮动：只调整大小和位置，窗口仍浮动。"
            options: [
                { label: "转为平铺", value: "tile" },
                { label: "保持浮动", value: "keep-floating" }
            ]
            defaultValue: "tile"
        }

        StyledText {
            text: "默认布局"
            font.pixelSize: Theme.fontSizeMedium
            font.weight: Font.DemiBold
            color: Theme.surfaceText
        }

        SelectionSetting {
            settingKey: "landscapeLayoutId"
            label: "横屏默认布局"
            options: root.layoutOptions
            defaultValue: "main-stack"
        }

        SelectionSetting {
            settingKey: "portraitLayoutId"
            label: "竖屏默认布局"
            options: root.layoutOptions
            defaultValue: "portrait-split"
        }

        Repeater {
            model: Quickshell.screens

            delegate: SelectionSetting {
                required property var modelData

                settingKey: "displayLayout_" + modelData.name
                label: modelData.name + " 专用布局"
                description: "为空时跟随横竖屏默认布局。"
                options: root.layoutOptions
                defaultValue: ""
            }
        }

        StyledRect {
            width: parent.width
            height: 1
            color: Theme.surfaceVariant
        }

        Row {
            width: parent.width
            spacing: Theme.spacingM

            StyledText {
                text: "自定义布局"
                font.pixelSize: Theme.fontSizeMedium
                font.weight: Font.DemiBold
                color: Theme.surfaceText
                anchors.verticalCenter: parent.verticalCenter
            }

            Item {
                width: parent.width - 240
                height: 1
            }

            DButton {
                text: "新增"
                onClicked: root.addLayout()
            }
        }

        Repeater {
            model: root.customLayouts

            delegate: Row {
                required property var modelData
                required property int index

                width: parent.width
                spacing: Theme.spacingS

                StyledText {
                    text: modelData.name
                    color: Theme.surfaceText
                    anchors.verticalCenter: parent.verticalCenter
                }

                Item {
                    width: parent.width - 360
                    height: 1
                }

                DButton {
                    text: "编辑"
                    variant: "tonal"
                    onClicked: root.editLayout(index)
                }

                DButton {
                    text: "复制"
                    variant: "text"
                    onClicked: root.duplicateLayout(index)
                }

                DButton {
                    text: "删除"
                    variant: "text"
                    danger: true
                    onClicked: root.deleteLayout(index)
                }
            }
        }

        Rectangle {
            width: parent.width
            height: root.editing ? editorColumn.implicitHeight + Theme.spacingL * 2 : 0
            visible: root.editing !== null
            radius: Theme.cornerRadius
            color: Theme.surfaceContainerHigh
            border.width: 1
            border.color: Qt.alpha(Theme.outline, 0.3)

            Column {
                id: editorColumn

                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Theme.spacingL
                spacing: Theme.spacingM

                DTextField {
                    width: parent.width
                    labelText: "布局名称"
                    text: root.editing ? root.editing.name : ""
                    onEditingFinished: {
                        if (root.editing) {
                            root.editing.name = text;
                            root.commitEditing();
                        }
                    }
                }

                Row {
                    spacing: Theme.spacingS

                    StyledText {
                        text: "列数"
                        color: Theme.surfaceVariantText
                        anchors.verticalCenter: parent.verticalCenter
                    }

                    Repeater {
                        model: [1, 2, 3, 4]

                        delegate: DButton {
                            required property var modelData

                            text: String(modelData)
                            variant: root.editing && root.editing.columns.length === modelData ? "filled" : "tonal"
                            onClicked: root.setColumnCount(modelData)
                        }
                    }
                }

                Repeater {
                    model: root.editing ? root.editing.columns : []

                    delegate: Column {
                        id: columnEditor

                        required property var modelData
                        required property int index
                        readonly property var columnRef: modelData

                        width: editorColumn.width
                        spacing: Theme.spacingXS

                        StyledText {
                            text: "第 " + (columnEditor.index + 1) + " 列"
                            color: Theme.surfaceText
                            font.pixelSize: Theme.fontSizeSmall
                        }

                        StyledText {
                            text: "宽度 " + Math.round(columnEditor.columnRef.widthPct) + "%"
                            color: Theme.surfaceVariantText
                            font.pixelSize: Theme.fontSizeSmall
                        }

                        DSlider {
                            width: parent.width
                            minimum: 10
                            maximum: 90
                            value: Math.round(columnEditor.columnRef.widthPct)
                            unit: "%"
                            onValueChanged: {
                                if (Math.abs(value - Math.round(columnEditor.columnRef.widthPct)) >= 2)
                                    root.setColumnWidth(columnEditor.index, value);
                            }
                        }

                        Row {
                            spacing: Theme.spacingS

                            StyledText {
                                text: "行数"
                                color: Theme.surfaceVariantText
                                anchors.verticalCenter: parent.verticalCenter
                            }

                            Repeater {
                                model: [1, 2, 3]

                                delegate: DButton {
                                    required property var modelData

                                    text: String(modelData)
                                    variant: modelData === columnEditor.columnRef.rows.length ? "filled" : "tonal"
                                    onClicked: root.setRowCount(columnEditor.index, modelData)
                                }
                            }
                        }

                        Repeater {
                            model: columnEditor.columnRef.rows

                            delegate: Column {
                                required property var modelData
                                required property int index

                                width: columnEditor.width
                                spacing: 0

                                StyledText {
                                    text: "第 " + (index + 1) + " 行高度 " + Math.round(modelData) + "%"
                                    color: Theme.surfaceVariantText
                                    font.pixelSize: Theme.fontSizeSmall
                                }

                                DSlider {
                                    width: parent.width
                                    minimum: 10
                                    maximum: 90
                                    value: Math.round(modelData)
                                    unit: "%"
                                    onValueChanged: {
                                        if (Math.abs(value - Math.round(modelData)) >= 2)
                                            root.setRowHeight(columnEditor.index, index, value);
                                    }
                                }
                            }
                        }
                    }
                }

                Rectangle {
                    id: zonePreview

                    width: parent.width
                    height: 120
                    radius: Theme.cornerRadius
                    color: Qt.alpha(Theme.surface, 0.9)
                    border.width: 1
                    border.color: Qt.alpha(Theme.outline, 0.25)

                    Repeater {
                        model: root.editingZones

                        delegate: Rectangle {
                            required property var modelData

                            x: modelData.x * zonePreview.width + 4
                            y: modelData.y * zonePreview.height + 4
                            width: Math.max(8, modelData.w * zonePreview.width - 8)
                            height: Math.max(8, modelData.h * zonePreview.height - 8)
                            radius: Math.max(3, Theme.cornerRadius * 0.5)
                            color: Qt.alpha(Theme.primary, 0.28)
                            border.width: 1
                            border.color: Qt.alpha(Theme.primary, 0.8)
                        }
                    }
                }

                Row {
                    spacing: Theme.spacingS

                    DButton {
                        text: "完成"
                        onClicked: {
                            root.normalizeEditing();
                            root.editingIndex = -1;
                            root.editing = null;
                        }
                    }

                    DButton {
                        text: "放弃修改"
                        variant: "text"
                        onClicked: {
                            root.loadCustomLayouts();
                            root.editingIndex = -1;
                            root.editing = null;
                        }
                    }
                }
            }
        }
    }
}
