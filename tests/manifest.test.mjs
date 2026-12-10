import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));

test("manifest is the composite daemon + widget plugin", () => {
    assert.equal(manifest.id, "duxZones");
    assert.equal(manifest.name, "Dux Zones");
    assert.equal(manifest.type, "composite");
    assert.deepEqual(Object.keys(manifest.components).sort(), ["daemon", "widget"]);
    assert.ok(manifest.capabilities.includes("daemon"));
    assert.ok(manifest.compositors.includes("niri"));
});

test("every manifest path exists", () => {
    for (const [surface, relative] of Object.entries(manifest.components))
        assert.ok(existsSync(join(root, relative)), `${surface}: ${relative}`);
    assert.ok(existsSync(join(root, manifest.settings)));
    assert.ok(existsSync(join(root, "translations/zh_CN.json")));
});

test("daemon works without a bar pill", () => {
    // The requirement: the SSD picker and drag overlay must answered by the
    // daemon alone; the widget surface only adds an optional pill.
    const daemon = readFileSync(join(root, manifest.components.daemon), "utf8");
    assert.match(daemon, /onSsdZonePickerRequested/);
    assert.match(daemon, /onInteractiveMove/);
    assert.match(daemon, /Engine\.buildScript/);
    const widget = readFileSync(join(root, manifest.components.widget), "utf8");
    assert.match(widget, /pluginService|popoutContent/);
});

test("translations file is valid JSON with the plugin name", () => {
    const translations = JSON.parse(readFileSync(join(root, "translations/zh_CN.json"), "utf8"));
    assert.ok(translations["Dux Zones"]);
});
