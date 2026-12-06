import { describe, expect, it } from "vitest";
import { DEFAULT_CHAT_FONT_SIZE, DEFAULT_COMPOSER_FONT_SIZE } from "./lib/fontSize";
import { BUILT_IN_FONT_VALUE } from "./lib/fonts";
import { createChatState, createDefaultSettings } from "./types";

describe("createChatState", () => {
  it("starts with nothing known about a session", () => {
    const state = createChatState();
    expect(state.entries).toEqual([]);
    expect(state.streaming).toBe("");
    expect(state.sessionId).toBeNull();
    expect(state.cwd).toBeNull();
    expect(state.model).toBeNull();
    expect(state.catalogue).toBeNull();
    expect(state.contextUsage).toBeNull();
  });

  it("starts idle, with nothing to report", () => {
    const state = createChatState();
    expect(state.busy).toBe(false);
    expect(state.compacting).toBe(false);
    expect(state.thinkingTokens).toBe(0);
    expect(state.costUsd).toBeNull();
    expect(state.suggestion).toBeNull();
  });

  it("starts asking for permission", () => {
    expect(createChatState().permissionMode).toBe("default");
  });

  it("starts with fast mode off, and no reason for it", () => {
    const state = createChatState();
    expect(state.fastMode).toBe("off");
    expect(state.fastModeReason).toBeNull();
  });

  it("starts with nothing loaded", () => {
    const state = createChatState();
    expect(state.mcpServers).toEqual([]);
    expect(state.plugins).toEqual([]);
    expect(state.skills).toEqual([]);
  });

  it("gives every state its own collections, so one session cannot change another", () => {
    const first = createChatState();
    const second = createChatState();

    first.entries.push({ id: "x", role: "user", text: "hi" });
    first.skills.push("code-review");

    expect(second.entries).toEqual([]);
    expect(second.skills).toEqual([]);
  });
});

describe("createDefaultSettings", () => {
  it("sends on Enter, starts dark, and draws at the sizes the app was designed at", () => {
    expect(createDefaultSettings()).toEqual({
      enterBehaviour: "send",
      theme: "dark",
      defaultBackend: "ask",
      composerFontSize: DEFAULT_COMPOSER_FONT_SIZE,
      chatFontSize: DEFAULT_CHAT_FONT_SIZE,
      fontFamily: BUILT_IN_FONT_VALUE,
      appFontFamily: BUILT_IN_FONT_VALUE,
      voiceEnabled: false,
      diffSideBySide: true,
      nodeVersionManager: true,
      inputCostPerMillion: 0,
      outputCostPerMillion: 0,
      cacheReadCostPerMillion: 0,
      cacheWriteCostPerMillion: 0,
    });
  });

  /// No rates rather than free: a model the CLI cannot price is reported as
  /// unpriceable until the reader says what they are charged for it.
  it("starts with no rates for a model the CLI cannot price", () => {
    expect(createDefaultSettings().inputCostPerMillion).toBe(0);
    expect(createDefaultSettings().outputCostPerMillion).toBe(0);
  });

  /// It changes what the space bar does, so it has to be asked for.
  it("leaves dictation off", () => {
    expect(createDefaultSettings().voiceEnabled).toBe(false);
  });

  it("starts on the built-in font stacks rather than on a family that may be missing", () => {
    expect(createDefaultSettings().fontFamily).toBe("");
    expect(createDefaultSettings().appFontFamily).toBe("");
  });

  it("returns a fresh object each time", () => {
    expect(createDefaultSettings()).not.toBe(createDefaultSettings());
  });
});
