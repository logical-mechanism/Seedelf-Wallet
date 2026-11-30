// Seedelf Messaging's offscreen document (chunk 56's 56c; joint-security.md §4.4): it's the spending side's, since
// Chrome gives it chrome.runtime, enough to be served as a wallet page and to hear the pages' own requests. So it runs
// a bare relay and nothing else. These are its rules, each read from the source and the build's configuration.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** The relay's code, its comments taken out, so a rule is read off what runs. */
const code = read("src/messaging/document.ts")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

describe("the offscreen document runs the relay alone", () => {
  test("it imports nothing", () => {
    expect(code).not.toMatch(/\bimport\b/);
    expect(code).not.toMatch(/\brequire\s*\(/);
  });

  test("it touches no extension API and registers no chrome.runtime listener", () => {
    expect(code).not.toMatch(/\bchrome\b/);
    expect(code).not.toMatch(/\bbrowser\b/);
  });

  test("it opens no frame, tab or window, and writes no page", () => {
    for (const opener of [/\bopen\s*\(/, /createElement/, /\biframe\b/i, /innerHTML/, /document\.write/, /location\s*=/, /importScripts/]) {
      expect(code).not.toMatch(opener);
    }
  });

  test("it passes messages as they came: no spread, merge or parse of what it passes", () => {
    expect(code).not.toMatch(/\.\.\./);
    expect(code).not.toMatch(/Object\.(assign|entries|keys|values|fromEntries)/);
    expect(code).not.toMatch(/JSON\./);
    // The worker's messages go to the service worker untouched.
    expect(code).toMatch(/worker\.onmessage = \(from: MessageEvent<unknown>\) => void toService\(from\.data\)/);
  });

  test("it starts only the worker script, as a module, one a network", () => {
    expect(code).toMatch(/const WORKER = "messaging-worker\.js";/);
    expect(code.match(/new Worker\(/g)).toHaveLength(1);
    expect(code).toMatch(/new Worker\(WORKER, \{ type: "module", name: network \}\)/);
  });

  test("its page loads the relay's own file and nothing else", () => {
    const html = read("public/offscreen.html");
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
    expect(scripts).toEqual([' src="offscreen.js"']);
    expect(html).not.toMatch(/<(iframe|link|img|form)\b/i);
  });

  test("the build makes the relay one file with nothing imported, never a chunk of the main build", () => {
    const config = read("vite.config.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(config).toMatch(/offscreen: "src\/messaging\/document\.ts"/);
    // Not an input of the main build, whose chunks import the shared bundle.
    const inputs = config.slice(config.indexOf("input: {"), config.indexOf("output: {"));
    expect(inputs).not.toMatch(/document\.ts|offscreen/);
    expect(inputs).toMatch(/"messaging-worker": /);
  });
});
