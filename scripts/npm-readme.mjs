// npm shows the README outside the repository: copy it with absolute links. Run by "prepack" in packages/meltor.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url), at = "illescasDaniel/meltor";
const text = readFileSync(new URL("README.md", root), "utf8")
  .replace(/(src=")(?!https?:)/g, `$1https://raw.githubusercontent.com/${at}/main/`)
  .replace(/(href="|\]\()(?!https?:|#)/g, `$1https://github.com/${at}/blob/main/`);
writeFileSync(new URL("packages/meltor/README.md", root), text);
