// build-css.mjs — gera tw.css sem a CLI (usa só o pacote "tailwindcss" v4).
// Uso: node build-css.mjs
// (Com a CLI oficial: npm run build:css — o resultado é equivalente.)
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const twDir = path.dirname(require.resolve("tailwindcss/package.json"));
const { compile } = await import(pathToFileURL(path.join(twDir, "dist/lib.mjs")).href);

const INPUT = "tailwind.input.css", OUTPUT = "tw.css", SOURCES = ["index.html", "script.js"];

// Resolve "@import 'tailwindcss'" a partir do pacote instalado
const loadStylesheet = async (id, base) => {
  const map = { tailwindcss: "index.css", "tailwindcss/index.css": "index.css", "tailwindcss/preflight.css": "preflight.css",
                "tailwindcss/theme.css": "theme.css", "tailwindcss/utilities.css": "utilities.css" };
  if (!(id in map)) throw new Error("Import não suportado: " + id);
  const file = path.join(twDir, map[id]);
  return { path: file, base: twDir, content: readFileSync(file, "utf8") };
};

// Candidatos = qualquer "palavra" dos arquivos (o Tailwind descarta o que não for classe)
const candidates = new Set();
for (const f of SOURCES) {
  for (const raw of readFileSync(f, "utf8").split(/[\s"'`<>{}\\;=]+/)) {
    if (!raw) continue;
    candidates.add(raw);
    candidates.add(raw.replace(/^[(\[,.]+|[),.\]]+$/g, ""));
  }
}

const compiler = await compile(readFileSync(INPUT, "utf8"), { base: process.cwd(), loadStylesheet });
let css = compiler.build([...candidates].filter(Boolean));

// Minificação simples e segura (não mexe em seletores nem em strings)
css = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s*\n\s*/g, " ").replace(/\s*([{};])\s*/g, "$1").replace(/;}/g, "}").trim();
writeFileSync(OUTPUT, css);
console.log(`${OUTPUT}: ${(css.length / 1024).toFixed(1)} KB`);
