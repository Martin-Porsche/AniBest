import assert from "node:assert/strict";
import test from "node:test";
import {
  PROFILE_BIO_LIMIT, normalizePrivateBio, normalizePrivateAvatar, prepareProfileAvatar,
} from "../src/profile-data.js";

// A synthetic 16 × 16 flat-color JPEG, not a person's photo.
const jpeg = "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDQooor648M/9k=";
const header = "data:image/jpeg;base64,";
const jpegUrl = header + jpeg;
const jpegBytes = Buffer.from(jpeg, "base64");

function replaceGlobal(key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  return () => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  };
}

test("plain-text bio trims, preserves LF/tabs and counts Unicode code points", () => {
  assert.equal(PROFILE_BIO_LIMIT, 160);
  assert.equal(normalizePrivateBio("  Anime\r\n\tfan <3  "), "Anime\n\tfan <3");
  assert.equal(normalizePrivateBio(" "), "");
  assert.equal(normalizePrivateBio("🌙".repeat(160)), "🌙".repeat(160));
  assert.throws(() => normalizePrivateBio("🌙".repeat(161)), RangeError);
  for (const invalid of [42, {}, null, "line\rbreak", "bad\u0000", "\u000bbad", "bad\u0085", "\u202efake", "bad\uD800"]) {
    assert.throws(() => normalizePrivateBio(invalid), TypeError);
  }
});

test("saved avatar accepts only bounded canonical JPEG data URLs or a null", () => {
  assert.equal(normalizePrivateAvatar(null), null);
  assert.equal(normalizePrivateAvatar(undefined), null);
  assert.equal(normalizePrivateAvatar(jpegUrl), jpegUrl);
  const markerOnly = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
  const noEndMarker = jpegBytes.subarray(0, -2).toString("base64");
  for (const invalid of [
    "", false, "https://example.invalid/a.jpg", "blob:https://example.invalid/abc",
    "data:image/svg+xml;base64,PHN2Zy8+", "data:image/png;base64," + jpeg,
    header + markerOnly, header + noEndMarker, jpegUrl + "=", jpegUrl.replace("4AAQ", "4 AAQ"),
    header + jpeg + "A".repeat(65_536),
  ]) {
    assert.throws(() => normalizePrivateAvatar(invalid), TypeError);
  }
});

test("pre-decode rejects URL imports, vectors, oversized files and dimensions", async () => {
  const oversizedHeader = Buffer.from(jpegBytes);
  const sof = oversizedHeader.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(sof >= 0);
  oversizedHeader.writeUInt16BE(8193, sof + 7);
  let attemptedDecode = 0;
  const restore = replaceGlobal("createImageBitmap", () => { attemptedDecode++; });
  try {
    for (const invalid of [
      "https://example.invalid/a.jpg", new Blob([], { type: "image/jpeg" }),
      new Blob(["<svg xmlns='http://www.w3.org/2000/svg'><title>Test</title></svg>"], { type: "image/jpeg" }),
      new Blob([Buffer.alloc(8 * 1024 * 1024 + 1)], { type: "image/png" }),
      new Blob([oversizedHeader], { type: "image/jpeg" }),
    ]) await assert.rejects(prepareProfileAvatar(invalid), TypeError);
    assert.equal(attemptedDecode, 0);
  } finally { restore(); }
});

test("re-encoding centers its crop, keeps quality/size fallback and closes the bitmap", async () => {
  let closeCount = 0;
  let fillCount = 0;
  const draws = [];
  const attempts = [];
  const restoreBitmap = replaceGlobal("createImageBitmap", async (blob) => {
    assert.equal(blob.type, "image/jpeg");
    return { width: 40, height: 24, close: () => { closeCount++; } };
  });
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      fillRect: () => { fillCount++; },
      drawImage: (...args) => draws.push(args.slice(1)),
    }),
    toBlob(done, mime, quality) {
      attempts.push({ side: this.width, quality });
      assert.equal(this.width, this.height);
      assert.equal(mime, "image/jpeg");
      done(this.width === 256
        ? new Blob([Buffer.alloc(49_153)], { type: mime })
        : new Blob([jpegBytes], { type: mime }));
    },
  };
  const restoreDocument = replaceGlobal("document", { createElement: (name) => {
    assert.equal(name, "canvas");
    return canvas;
  } });
  try {
    assert.equal(await prepareProfileAvatar(new Blob([jpegBytes], { type: "application/octet-stream" })), jpegUrl);
    assert.deepEqual(draws, [[8, 0, 24, 24, 0, 0, 256, 256], [8, 0, 24, 24, 0, 0, 224, 224]]);
    assert.equal(attempts.length, 5);
    assert.ok(attempts[0].quality > attempts[1].quality);
    assert.equal(fillCount, 2);
    assert.equal(closeCount, 1);
  } finally {
    restoreBitmap();
    restoreDocument();
  }
});

test("decode or canvas failure is surfaced, and failing canvas still closes the bitmap", async () => {
  const input = new Blob([jpegBytes], { type: "image/jpeg" });
  const decodeError = new Error("Decoder rejected data");
  let restore = replaceGlobal("createImageBitmap", () => Promise.reject(decodeError));
  try { await assert.rejects(prepareProfileAvatar(input), decodeError); } finally { restore(); }
  let closeCount = 0;
  restore = replaceGlobal("createImageBitmap", async () => ({ width: 16, height: 16, close: () => { closeCount++; } }));
  const restoreDocument = replaceGlobal("document", { createElement: () => ({ getContext: () => null }) });
  try {
    await assert.rejects(prepareProfileAvatar(input), /Could not prepare/);
    assert.equal(closeCount, 1);
  } finally {
    restore();
    restoreDocument();
  }
});
