import { describe, expect, it } from "vitest";
import type { ChildProcess } from "node:child_process";
import { hasPosixModes, modeOf } from "./helpers/file-mode.js";
import { signalStop, stopSignal } from "./helpers/router-process.js";
import { detectPlatform, isMacos, isWindows } from "../utils/platform.js";
import { readRepoText } from "./helpers/repo-text.js";

/** A ChildProcess stand-in that records the signal it was sent. */
function recordingChild(): { child: ChildProcess; signals: string[] } {
  const signals: string[] = [];
  const child = {
    kill(signal: string) { signals.push(signal); return true; },
  } as unknown as ChildProcess;
  return { child, signals };
}

describe("hasPosixModes", () => {
  it("reports the mode bits only where the platform has them", () => {
    expect(hasPosixModes("linux")).toBe(true);
    expect(hasPosixModes("darwin")).toBe(true);
    expect(hasPosixModes("win32")).toBe(false);
  });

  it("reads a file's permission bits on a platform that has them", () => {
    if (!hasPosixModes()) return;
    expect(modeOf("package.json")).toBe(0o644);
  });
});

describe("stopSignal", () => {
  // Windows cannot be run here, so the branch is exercised by naming the
  // platform rather than by being on it. SIGBREAK is the only signal Node raises
  // on Windows that another process can send; `stopDaemon` sends it for the same
  // reason, which is what keeps `cc-router stop` from killing the router without
  // draining it.
  it("sends SIGBREAK on Windows, where SIGTERM is a plain terminate", () => {
    expect(stopSignal("win32")).toBe("SIGBREAK");
  });

  it("keeps SIGTERM everywhere else", () => {
    expect(stopSignal("linux")).toBe("SIGTERM");
    expect(stopSignal("darwin")).toBe("SIGTERM");
  });

  it("sends the chosen signal to the child", () => {
    for (const [platform, expected] of [["win32", "SIGBREAK"], ["linux", "SIGTERM"]] as const) {
      const { child, signals } = recordingChild();
      signalStop(child, platform);
      expect(signals).toEqual([expected]);
    }
  });
});

describe("platform detection", () => {
  it("names the three platforms the router claims", () => {
    expect(detectPlatform("darwin")).toBe("macos");
    expect(detectPlatform("linux")).toBe("linux");
    expect(detectPlatform("win32")).toBe("windows");
  });

  it("isWindows is the one branch the stop path and the mode assertions key on", () => {
    expect(isWindows("win32")).toBe(true);
    expect(isWindows("linux")).toBe(false);
    expect(isWindows("darwin")).toBe(false);
  });

  it("isMacos answers only for darwin", () => {
    expect(isMacos("darwin")).toBe(true);
    expect(isMacos("win32")).toBe(false);
  });
});

describe("the router's Windows stop path", () => {
  // Linux cannot deliver SIGBREAK (`process.kill(pid, "SIGBREAK")` throws
  // ERR_UNKNOWN_SIGNAL), so its effect on the drain cannot be watched from here.
  // What can be asserted is that both processes install the handler at all: without
  // it, a Windows stop finds no listener and takes the default action, which is to
  // terminate without draining. The files are read rather than imported because
  // importing server.ts or supervisor.ts would start a router.
  it("installs a SIGBREAK handler in the router and in the supervisor", () => {
    const server = readRepoText(new URL("../proxy/server.ts", import.meta.url));
    const supervisor = readRepoText(new URL("../daemon/supervisor.ts", import.meta.url));
    expect(server).toContain('process.on("SIGBREAK"');
    expect(supervisor).toContain('process.on("SIGBREAK"');
  });

  it("has stopDaemon send SIGBREAK on win32", () => {
    const launcher = readRepoText(new URL("../daemon/launcher.ts", import.meta.url));
    expect(launcher).toContain('"SIGBREAK" : "SIGTERM"');
  });
});

describe("no assertion depends on a mode bit Windows cannot report", () => {
  // Every `expect(mode(...))` in the suite must sit behind hasPosixModes(), or the
  // Windows job goes red again the next time one is added. This reads the test
  // sources because the property is about them, not about a module they import.
  it("guards every mode assertion, on win32 and elsewhere", () => {
    const files = ["usage-store.test.ts", "quota-history.test.ts", "incident-history.test.ts",
      "cooldown-persistence.test.ts", "usage-history-http.test.ts", "live-router.test.ts"];
    for (const name of files) {
      const lines = readRepoText(new URL(`./${name}`, import.meta.url)).split("\n");
      lines.forEach((line, i) => {
        if (!/expect\(mode(Of)?\(/.test(line)) return;
        const guarded = line.includes("hasPosixModes()") || (lines[i - 1] ?? "").includes("hasPosixModes()");
        expect(guarded, `${name}:${i + 1} asserts a mode without hasPosixModes()`).toBe(true);
      });
    }
  });
});
