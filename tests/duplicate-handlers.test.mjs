import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// QML rejects a second handler for the same signal in one object at load time
// ("Property value set multiple times"), which makes the whole component
// unavailable and can leave the shell without its dock. qmllint does not flag
// this, so the tree is scanned directly.
const root = fileURLToPath(new URL("../", import.meta.url));

// Blank comments and string bodies while keeping every newline, so braces inside
// them cannot move the nesting depth and reported line numbers stay real.
function stripNonCode(source) {
    let out = "";
    let i = 0;
    let state = null;
    while (i < source.length) {
        const c = source[i];
        if (state === null) {
            if (source.startsWith("//", i)) { state = "line"; out += "  "; i += 2; continue; }
            if (source.startsWith("/*", i)) { state = "block"; out += "  "; i += 2; continue; }
            if (c === '"' || c === "'" || c === "`") { state = c; out += " "; i++; continue; }
            out += c;
            i++;
            continue;
        }
        if (state === "line") {
            if (c === "\n") { state = null; out += c; } else out += " ";
            i++;
            continue;
        }
        if (state === "block") {
            if (source.startsWith("*/", i)) { state = null; out += "  "; i += 2; continue; }
            out += c === "\n" ? "\n" : " ";
            i++;
            continue;
        }
        if (c === "\\") { out += "  "; i += 2; continue; }
        if (c === state) { state = null; out += " "; i++; continue; }
        out += c === "\n" ? "\n" : " ";
        i++;
    }
    return out;
}

// A type instantiation line, e.g. `Timer {`, `qs.Common.Foo {`. Handlers and JS
// blocks follow a colon, so they never match.
const objectStart = /^\s*(?:[A-Za-z_][\w.]*|default\s+property\s+\w+\s+\w+\s*:\s*[A-Za-z_][\w.]*)\s*\{/;

export function duplicateHandlers(source) {
    const lines = stripNonCode(source).split("\n");
    const duplicates = [];
    const stack = [];
    let depth = 0;

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (objectStart.test(line))
            stack.push({ line: index + 1, depth, handlers: new Map() });

        const current = stack.length > 0 ? stack[stack.length - 1] : null;
        if (current && depth === current.depth + 1) {
            // Attached handlers (`Component.onCompleted`, `Keys.onPressed`) are plain
            // members of the same object, so a second one is just as fatal as a
            // duplicated `onFooChanged`.
            const match = line.match(/^\s*((?:[A-Z]\w*\.)?on[A-Z]\w*)\s*:/);
            if (match) {
                const name = match[1];
                if (current.handlers.has(name))
                    duplicates.push(`${name} at lines ${current.handlers.get(name)} and ${index + 1} (object starts at ${current.line})`);
                else
                    current.handlers.set(name, index + 1);
            }
        }

        for (const c of line) {
            if (c === "{") {
                depth++;
            } else if (c === "}") {
                depth--;
                while (stack.length > 0 && depth === stack[stack.length - 1].depth)
                    stack.pop();
            }
        }
    }
    return duplicates;
}

function qmlFiles(directory) {
    const files = [];
    for (const entry of readdirSync(directory)) {
        const path = join(directory, entry);
        // tests/ carries fixtures whose purpose is to be malformed
        if (entry === "tests" || entry === "node_modules" || entry.startsWith("."))
            continue;
        if (statSync(path).isDirectory())
            files.push(...qmlFiles(path));
        else if (entry.endsWith(".qml"))
            files.push(path);
    }
    return files;
}

test("no QML object declares one signal handler twice", () => {
    const files = readdirSync(root).filter(name => name.endsWith(".qml"));
    assert.ok(files.length >= 5, "expected the plugin QML files");
    const failures = [];
    for (const name of files) {
        const source = readFileSync(join(root, name), "utf8");
        for (const duplicate of duplicateHandlers(source))
            failures.push(`${name}: ${duplicate}`);
    }
    assert.deepEqual(failures, []);
});

test("scanner reports duplicated attached handlers", () => {
    const duplicates = duplicateHandlers(
        "Item {\n    Component.onCompleted: a()\n    Component.onCompleted: b()\n}\n"
    );
    assert.equal(duplicates.length, 1);
    assert.match(duplicates[0], /Component\.onCompleted/);
});

test("scanner reports a duplicated handler instead of passing it", () => {
    const duplicates = duplicateHandlers("Item {\n    onFooChanged: {}\n    onFooChanged: {}\n}\n");
    assert.equal(duplicates.length, 1);
    assert.match(duplicates[0], /onFooChanged/);
});

test("scanner ignores braces inside comments, strings and sibling objects", () => {
    const source = [
        "Item {",
        "    // }",
        "    property string s: \"}\"",
        "    onFooChanged: {}",
        "    Item {",
        "        onFooChanged: {}",
        "    }",
        "}"
    ].join("\n");
    assert.deepEqual(duplicateHandlers(source), []);
});
