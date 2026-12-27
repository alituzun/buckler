import { build } from "esbuild"; import { readFileSync as r, writeFileSync as w, mkdirSync } from "node:fs";
const out = await build({ entryPoints: ["src/app.js"], bundle: true, minify: true, format: "esm", target: "es2022", write: false, legalComments: "none", charset: "utf8" });
const dir = "node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-";
const face = (n, u) => `@font-face{font-family:"Bricolage Grotesque Variable";font-weight:200 800;font-display:swap;src:url(data:font/woff2;base64,${r(`${dir}${n}-wght-normal.woff2`).toString("base64")}) format("woff2");unicode-range:${u}}`;
const fonts = face("latin", "U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+20AC,U+2192") + face("latin-ext", "U+0100-0130,U+0132-0151,U+0154-02BA");
const js = out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
mkdirSync("dist", { recursive: true });
w("dist/index.html", r("src/index.html", "utf8").replace("/*FONTS*/", () => fonts).replace("/*APP*/", () => js));
console.log("dist/index.html", Math.round(r("dist/index.html").length / 1024) + " KB");
