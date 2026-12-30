import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

for (const root of ["", "/app"]) {
  test(`extrait les ressources autorisées d'une image ext2 (racine ${root || "/"})`, () => {
    const directory = mkdtempSync(join(tmpdir(), "railsbox-extraction-"));
    try {
      const source = join(directory, "source");
      const files = {
        "public/assets/vendor/widget.js": "export const value = 42;\n",
        "public/assets/vendor/icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>\n",
        "public/assets/page.XHTML": "<html>Document actif</html>\n",
        "public/robots.txt": "User-agent: *\n",
        "public/404.html": "<html>Page absente</html>\n",
        "public/main.js": "// Réservé à la coquille\n",
      };
      for (const [file, content] of Object.entries(files)) {
        const path = join(source, root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }

      const image = join(directory, "app.ext2");
      execFileSync("mke2fs", ["-q", "-t", "ext2", "-d", source, image, "4096"]);
      const output = join(directory, "disks");
      execFileSync("sh", ["tools/extract-assets.sh", image, join(output, "assets"), root]);

      assert.equal(
        readFileSync(join(output, "assets/vendor/widget.js"), "utf8"),
        files["public/assets/vendor/widget.js"],
      );
      assert.equal(
        readFileSync(join(output, "appstatic/robots.txt"), "utf8"),
        files["public/robots.txt"],
      );
      assert.deepEqual(
        JSON.parse(readFileSync(join(output, "appstatic/railsbox-index.json"), "utf8")),
        {
          files: ["404.html", "robots.txt"],
        },
      );
      for (const file of [
        "assets/vendor/icon.svg",
        "assets/page.XHTML",
        "appstatic/404.html",
        "appstatic/main.js",
      ]) {
        assert.equal(existsSync(join(output, file)), false, file);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
