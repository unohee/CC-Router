// Windows has no POSIX mode bits: `stat` there reports 0o666 for a file created
// with 0o600 and 0o777 for a directory created with 0o700.
import { statSync } from "node:fs";

/** Whether a platform reports the POSIX mode bits an owner-only file is asserted by. */
export function hasPosixModes(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/** The permission bits a stat reports, for the platforms that have them. */
export function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}
