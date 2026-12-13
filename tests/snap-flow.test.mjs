import test from "node:test";
import assert from "node:assert/strict";
import SnapFlow from "../snap-flow.js";

function win(id, workspace, x, y, w, h, floating = false) {
    return {
        id,
        workspace_id: workspace,
        is_floating: floating,
        layout: {
            tile_pos_in_workspace_view: [x, y],
            window_size: [w, h]
        }
    };
}

test("signature is stable while nothing changes", () => {
    const windows = [win(1, 10, 0, 0, 640, 360), win(2, 10, 640, 0, 640, 360)];
    const a = SnapFlow.signatureForWindow(windows, 1);
    const b = SnapFlow.signatureForWindow(windows.slice(), 1);
    assert.notEqual(a, null);
    assert.equal(a, b);
});

test("signature changes when a neighbour moves", () => {
    const before = [win(1, 10, 0, 0, 640, 360), win(2, 10, 640, 0, 640, 360)];
    const after = [win(1, 10, 0, 0, 640, 360), win(2, 10, 0, 360, 640, 360)];
    assert.notEqual(SnapFlow.signatureForWindow(before, 1), SnapFlow.signatureForWindow(after, 1));
});

test("signature changes when the dragged window crosses outputs", () => {
    const before = [win(1, 10, 0, 0, 640, 360)];
    const after = [win(1, 11, 0, 0, 640, 360)];
    assert.notEqual(SnapFlow.signatureForWindow(before, 1), SnapFlow.signatureForWindow(after, 1));
});

test("signature changes when a window becomes floating in place", () => {
    const before = [win(1, 10, 0, 0, 640, 360)];
    const after = [win(1, 10, 0, 0, 640, 360, true)];
    assert.notEqual(SnapFlow.signatureForWindow(before, 1), SnapFlow.signatureForWindow(after, 1));
});

test("a vanished window has no signature", () => {
    assert.equal(SnapFlow.signatureForWindow([win(2, 10, 0, 0, 640, 360)], 1), null);
});

test("decision: post-drop layout already applied runs immediately", () => {
    assert.equal(SnapFlow.decide("pre", "post"), "run");
});

test("decision: unchanged layout waits for an event or the cap", () => {
    assert.equal(SnapFlow.decide("same", "same"), "wait");
});

test("decision: no baseline (missed begin) runs with what we have", () => {
    assert.equal(SnapFlow.decide("", "anything"), "run");
    assert.equal(SnapFlow.decide(null, "anything"), "run");
});

test("decision: a closed window cancels instead of planning", () => {
    assert.equal(SnapFlow.decide("same", null), "cancel");
    assert.equal(SnapFlow.decide(null, null), "cancel");
});

test("old niri: stale list waits, then the layout event releases it", () => {
    const pre = [win(1, 10, 0, 0, 640, 360)];
    const post = [win(1, 10, 320, 0, 640, 360), win(2, 10, 960, 0, 640, 360)];
    const base = SnapFlow.signatureForWindow(pre, 1);
    assert.equal(SnapFlow.decide(base, SnapFlow.signatureForWindow(pre, 1)), "wait");
    assert.equal(SnapFlow.decide(base, SnapFlow.signatureForWindow(post, 1)), "run");
});
