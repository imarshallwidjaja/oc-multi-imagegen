import { describe, expect, test } from "bun:test"
import path from "node:path"
import { findReferenceEdit, readToolCalls } from "../e2e/tool-events"

const WORKDIR = "/work"
const REFERENCES = ["character.png", "character-v2.png"]
const TARGET = "together.png"

// One OpenCode 2.6.6 `opencode run --format json` completed tool event, shaped as packages/cli/src/run/noninteractive.ts
// writes it: `part.tool` is the tool name, and `part.state.metadata` wraps the tool's own metadata with the host's
// content and provider records.
function toolEvent(tool: string, input: Record<string, unknown>, metadata?: Record<string, unknown>): string {
  const state = {
    status: "completed",
    input,
    output: "Generated image saved.",
    title: tool,
    metadata: {
      metadata,
      content: [{ type: "text", text: "Generated image saved." }],
      providerCall: { executed: false, state: {} },
      providerResult: { executed: false, state: {} },
    },
    time: { start: 1, end: 2 },
  }
  return JSON.stringify({
    type: "tool_use",
    timestamp: 2,
    sessionID: "ses_1",
    part: { partID: "prt_1", sessionID: "ses_1", messageID: "msg_1", type: "tool", id: "call_1", tool, state },
  })
}

function editEvent(images: string[], requested: string, saved?: string): string {
  return toolEvent(
    "image_imageedit",
    { prompt: "combine", out: requested, images },
    saved === undefined ? undefined : { out: saved, versioned: saved !== requested },
  )
}

function find(lines: string[]) {
  return findReferenceEdit(readToolCalls(lines.join("\n")), REFERENCES, TARGET, WORKDIR)
}

describe("findReferenceEdit", () => {
  test.each([
    ["absolute", "/work/together.png"],
    ["relative", "together.png"],
  ])("returns the edit that passed both references and saved the target (%s saved path)", (_, saved) => {
    const result = find([editEvent(["./character.png", "/work/character-v2.png"], TARGET, saved)])

    expect(result.call.tool).toBe("image_imageedit")
    expect(result.out).toBe(path.join(WORKDIR, TARGET))
  })

  test("skips an earlier draft edit and returns the edit that saved the target", () => {
    const result = find([editEvent(REFERENCES, "draft.png", "/work/draft.png"), editEvent(REFERENCES, TARGET, TARGET)])

    expect(result.call.metadata.out).toBe(TARGET)
    expect(result.out).toBe(path.join(WORKDIR, TARGET))
  })

  test.each([
    [
      "a generation that wrote the target",
      [toolEvent("image_imagegen", { prompt: "two", out: TARGET }, { out: TARGET })],
    ],
    ["an edit that passed only one reference", [editEvent(["character.png"], TARGET, "/work/together.png")]],
    ["an edit that reports no saved path", [editEvent(REFERENCES, TARGET)]],
    [
      // The requested out names the target, but the tool versioned the save because another tool wrote it first.
      "an edit whose save was versioned away from the target",
      [
        toolEvent("image_imagegen", { prompt: "two", out: TARGET }, { out: "/work/together.png" }),
        editEvent(REFERENCES, TARGET, "/work/together-v2.png"),
      ],
    ],
    [
      // The saved path sits under part.state.metadata.metadata on OpenCode 2, not directly in part.state.metadata.
      "an edit whose saved path is only in the outer state metadata",
      [
        JSON.stringify({
          type: "tool_use",
          part: {
            type: "tool",
            tool: "image_imageedit",
            state: {
              status: "completed",
              input: { prompt: "c", out: TARGET, images: REFERENCES },
              metadata: { out: TARGET },
            },
          },
        }),
      ],
    ],
    [
      "an edit under the bare tool name",
      [toolEvent("imageedit", { prompt: "c", out: TARGET, images: REFERENCES }, { out: TARGET })],
    ],
  ])("rejects %s", (_, lines) => {
    expect(() => find(lines)).toThrow("no completed image_imageedit call with references")
  })
})
