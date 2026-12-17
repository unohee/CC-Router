// Git for Windows defaults core.autocrlf to true, so a Windows checkout of the
// same commit gets CRLF where a Linux checkout gets LF.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The file's text with CRLF and lone CR normalised to LF. */
export function readRepoText(url: URL | string): string {
  const path = typeof url === "string" ? url : fileURLToPath(url);
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}
