/**
 * Reading a repository text file from a test.
 *
 * A test that reads `README.md` or a shell script and matches a regex across a
 * sentence is asserting what the file says, not which byte ends its lines. The
 * checkout can put either there: `core.autocrlf` is `true` by default on Git
 * for Windows, so a Windows CI job sees CRLF and a Linux job sees LF for the
 * same commit, and `/…paceDeficitPerHour…/` stops matching at the `\r`.
 *
 * `.gitattributes` pins `eol=lf` for the repository's own checkouts, but a test
 * must not depend on the checker having honoured it — a stale clone, an older
 * git, or `git -c core.eol=crlf` would all reintroduce the difference. So repo
 * text is read through here, which normalises the one difference that is not
 * about content. Files where a CR byte *is* the content (a fixture that tests
 * CRLF handling itself) use `readFileSync` directly and say so.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The file's text with CRLF and lone CR normalised to LF. */
export function readRepoText(url: URL | string): string {
  const path = typeof url === "string" ? url : fileURLToPath(url);
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}
