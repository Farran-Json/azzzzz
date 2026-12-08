// NOTE: DayZ logs positions as pos=<X, north, height>. Map Z is the SECOND number; the third is height.
// Base-building / placement lines from the DayZ admin log (needs adminLogBuildActions=1 and adminLogPlacement=1 on the server), e.g.
//   10:15:32 | Player "Survivor" (id=XXXX pos=<3605.9, 2296.0, 6.0>) built Fence with Shovel
//   10:16:02 | Player "Survivor"(id=XXXX, pos=<3605.9, 2296.0, 6.0>) placed Fireplace
import crypto from "node:crypto";
const ACTIONS = "built|dismantled|destroyed|placed|folded|packed|repaired|mounted|unmounted|raised|lowered|opened|closed|locked|unlocked";
const LINE = new RegExp(`^\\s*(\\d\\d:\\d\\d:\\d\\d)\\s*\\|\\s*Player\\s+"([^"]*)"\\s*\\(id=([^\\s,)]*)[,\\s]+pos=<([^>]*)>\\)\\s*(${ACTIONS})\\s+(.+?)\\s*$`, "i");
export const BUILD_ACTIONS = ACTIONS.split("|");
export function parseBuilds(text, fileName = "ADM") {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(LINE); if (!m) continue;
    const pos = m[4].split(",").map(Number); if (pos.length < 2 || !Number.isFinite(pos[0])) continue;
    let what = m[6], tool = "";
    const w = what.match(/^(.*?)\s+with\s+(.+)$/i); if (w) { what = w[1]; tool = w[2]; }
    out.push({ id: crypto.createHash("sha1").update(`${fileName}|${line.trim()}`).digest("hex").slice(0, 16), time: m[1], player: m[2].trim(), action: m[5].toLowerCase(), item: what.trim(), tool: tool.trim(), x: pos[0], z: pos[1] });
  }
  return out;
}
