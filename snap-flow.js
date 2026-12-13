// Deciding when a drop can be planned.
//
// niri's InteractiveMove end and the layout update it causes are two separate
// IPC events. Newer niri applies the layout first and emits end afterwards, so
// by the time the shell sees end the window list (NiriService.windows) already
// contains the post-drop layout. Older niri emits end first; the layout event
// lands a moment later.
//
// We therefore compare a signature of the affected workspace taken when the
// drag began with the signature at drop time:
//
//   cancel - the dragged window disappeared
//   run    - the list changed (new niri), or there was no baseline
//   wait   - the list is still the pre-drop one; wait for the next window
//            update (bounded by the caller, never indefinitely)
//
// The signature includes the whole workspace, not just the dragged window:
// dropping a window can move its neighbours without moving its own tile.

function sameId(a, b) {
    return String(a) === String(b);
}

function workspaceIdForWindow(windows, windowId) {
    for (var i = 0; i < windows.length; i++) {
        if (sameId(windows[i].id, windowId))
            return windows[i].workspace_id;
    }
    return null;
}

function windowEntry(window) {
    var layout = window.layout || {};
    return [
        window.id,
        window.is_floating === true,
        layout.tile_pos_in_workspace_view || null,
        layout.window_size || null
    ];
}

function workspaceSignature(windows, workspaceId) {
    var rows = [];
    for (var i = 0; i < windows.length; i++) {
        if (sameId(windows[i].workspace_id, workspaceId))
            rows.push(windowEntry(windows[i]));
    }
    return JSON.stringify([workspaceId, rows]);
}

// Signature of the workspace the window currently sits in, or null when the
// window is no longer in niri's list.
function signatureForWindow(windows, windowId) {
    windows = windows || [];
    var workspaceId = workspaceIdForWindow(windows, windowId);
    if (workspaceId === null)
        return null;
    return workspaceSignature(windows, workspaceId);
}

function decide(baseSignature, currentSignature) {
    if (currentSignature === null || currentSignature === undefined)
        return "cancel";
    if (baseSignature === null || baseSignature === undefined || baseSignature === "")
        return "run";
    return baseSignature === currentSignature ? "wait" : "run";
}

module.exports = {
    workspaceIdForWindow,
    workspaceSignature,
    signatureForWindow,
    decide
};
