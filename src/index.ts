import type { Plugin } from "@opencode/plugin"
import { setup } from "./v2"

export default {
  id: "oc-multi-imagegen",
  setup,
} satisfies Plugin.Plugin
