// The README and the documentation in the npm package. Run by "prepack" in packages/meltor; the copies are git-ignored.
// npm shows the README outside the repository, so all its links are absolute. In the documentation, links to files that are
// in the package too stay relative. The repository has no version tags, so links to GitHub go to main.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url), to = new URL("packages/meltor/", root), at = "illescasDaniel/meltor";
const DOCS = ["docs/reference.md", "docs/plugins.md", "docs/craft.md", "docs/example.ts"], shipped = new Set(["README.md", "LICENSE", ...DOCS]);

/** Where a link in `file` leads from inside the package. Stops when it leads nowhere. */
function target(file, link) {
  const url = new URL(link, new URL(file, root)), path = url.pathname.slice(root.pathname.length), kind = statSync(url).isDirectory() ? "tree" : "blob";
  return file !== "README.md" && shipped.has(path) ? link : `https://github.com/${at}/${kind}/main/${path}${url.hash}`;
}
mkdirSync(new URL("docs/", to), { recursive: true });
for (const file of ["README.md", ...DOCS]) {
  const text = readFileSync(new URL(file, root), "utf8");
  writeFileSync(new URL(file, to), !file.endsWith(".md") ? text : text
    .replace(/(src=")(?!https?:)/g, `$1https://raw.githubusercontent.com/${at}/main/`)
    .replace(/(href="|\]\()(?!https?:|#)([^)"]+)/g, (_, before, link) => before + target(file, link)));
}
