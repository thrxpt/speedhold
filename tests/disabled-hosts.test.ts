import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createDisabledHostSet,
  extractHostFromUrl,
  isHostDisabled,
  normalizeDisabledHosts,
  normalizeHost,
  setHostDisabled,
} from "../utils/disabled-hosts";

describe("normalizeHost", () => {
  test("lowercases and trims hostnames", () => {
    assert.equal(normalizeHost("  YouTube.COM  "), "youtube.com");
  });

  test("returns null for empty, whitespace, null, and undefined values", () => {
    assert.equal(normalizeHost(""), null);
    assert.equal(normalizeHost("   "), null);
    assert.equal(normalizeHost(null), null);
    assert.equal(normalizeHost(undefined), null);
  });
});

describe("extractHostFromUrl", () => {
  test("extracts normalized hostnames from http and https URLs", () => {
    assert.equal(extractHostFromUrl("https://YouTube.COM/watch?v=abc"), "youtube.com");
    assert.equal(
      extractHostFromUrl("http://Docs.Example.ORG:8080/path?q=1#top"),
      "docs.example.org",
    );
    assert.equal(extractHostFromUrl("http://[::1]:8080/player"), "[::1]");
  });

  test("returns null for non-web and invalid URLs", () => {
    const rejected = [
      "chrome://extensions",
      "about:blank",
      "file:///video.mp4",
      "moz-extension://id/page",
      "chrome-extension://id/popup.html",
      "edge://settings",
      "data:text/html,hi",
      "not a url",
      "",
      null,
      undefined,
    ];

    for (const url of rejected) {
      assert.equal(extractHostFromUrl(url), null, `expected null for ${String(url)}`);
    }
  });
});

describe("normalizeDisabledHosts", () => {
  test("normalizes, drops blanks, and deduplicates preserving first-seen order", () => {
    assert.deepEqual(
      normalizeDisabledHosts([" Example.COM ", "", "sub.example.com", "example.com", "   "]),
      ["example.com", "sub.example.com"],
    );
  });
});

describe("isHostDisabled", () => {
  test("matches hostnames case-insensitively and tolerates unnormalized entries", () => {
    assert.equal(isHostDisabled([" YouTube.COM "], "youtube.com"), true);
    assert.equal(isHostDisabled(["youtube.com"], "  YOUTUBE.COM "), true);
    assert.equal(isHostDisabled(["youtube.com"], "vimeo.com"), false);
  });

  test("returns false for empty or null hostnames", () => {
    assert.equal(isHostDisabled(["youtube.com"], ""), false);
    assert.equal(isHostDisabled(["youtube.com"], "   "), false);
    assert.equal(isHostDisabled(["youtube.com"], null), false);
    assert.equal(isHostDisabled(["youtube.com"], undefined), false);
  });

  test("supports O(1) Set-backed lookups via createDisabledHostSet", () => {
    const hostSet = createDisabledHostSet([" YouTube.COM ", "", "   ", "example.com"]);
    assert.equal(hostSet.size, 2);
    assert.equal(isHostDisabled(hostSet, "youtube.com"), true);
    assert.equal(isHostDisabled(hostSet, "  YOUTUBE.COM "), true);
    assert.equal(isHostDisabled(hostSet, "example.com"), true);
    assert.equal(isHostDisabled(hostSet, "vimeo.com"), false);
    assert.equal(isHostDisabled(hostSet, ""), false);
    assert.equal(isHostDisabled(hostSet, null), false);
  });
});

describe("setHostDisabled", () => {
  test("adds a normalized host and stays idempotent when disabled twice", () => {
    const initial = ["vimeo.com"];
    const once = setHostDisabled(initial, "YouTube.com", true);
    const twice = setHostDisabled(once, "YOUTUBE.COM", true);

    assert.deepEqual(initial, ["vimeo.com"]);
    assert.deepEqual(once, ["vimeo.com", "youtube.com"]);
    assert.deepEqual(twice, ["vimeo.com", "youtube.com"]);
  });

  test("removes duplicate and mixed-case entries and stays idempotent when absent", () => {
    const initial = [" VIMEO.COM ", "youtube.com", "YouTube.COM"];
    const once = setHostDisabled(initial, "YOUTUBE.COM", false);
    const twice = setHostDisabled(once, "youtube.com", false);

    assert.deepEqual(initial, [" VIMEO.COM ", "youtube.com", "YouTube.COM"]);
    assert.deepEqual(once, ["vimeo.com"]);
    assert.deepEqual(twice, ["vimeo.com"]);
  });

  test("ignores blank hostnames while returning a normalized copy", () => {
    const initial = ["Example.COM", "example.com", " "];
    assert.deepEqual(setHostDisabled(initial, "   ", true), ["example.com"]);
    assert.deepEqual(setHostDisabled(initial, "", false), ["example.com"]);
  });
});
