import { plugin } from "bun";
import ts from "typescript";
// @ts-expect-error @babel/core has no bundled types
import { transformSync } from "@babel/core";
// @ts-expect-error babel-preset-solid has no bundled types
import solidPreset from "babel-preset-solid";

plugin({
  name: "solid-jsx-runtime",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const source = await Bun.file(args.path).text();
      const stripped = ts.transpileModule(source, {
        fileName: args.path,
        compilerOptions: {
          jsx: ts.JsxEmit.Preserve,
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
      });
      const out = transformSync(stripped.outputText, {
        filename: args.path,
        presets: [[solidPreset, { generate: "dom", hydratable: false }]],
      });
      return { contents: out?.code ?? "", loader: "js" };
    });
  },
});
