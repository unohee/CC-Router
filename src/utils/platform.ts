export type Platform = "macos" | "linux" | "windows";

export function detectPlatform(raw: NodeJS.Platform = process.platform): Platform {
  switch (raw) {
    case "darwin": return "macos";
    case "win32":  return "windows";
    default:       return "linux";
  }
}

export function isWindows(raw: NodeJS.Platform = process.platform): boolean {
  return raw === "win32";
}

export function isMacos(raw: NodeJS.Platform = process.platform): boolean {
  return raw === "darwin";
}
