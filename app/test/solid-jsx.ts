import { plugin } from "bun";

// Bun transpiles TSX against tsconfig `jsxImportSource`, whereas Solid's compiler normally
// transforms JSX during Vite builds. Under `bun test`, compile JSX against `solid-js/h`.
const transpiler = new Bun.Transpiler({
  loader: "tsx",
  trimUnusedImports: true,
  tsconfig: { compilerOptions: { jsx: "react-jsx", jsxImportSource: "solid-js/h" } },
});

plugin({
  name: "solid-jsx-runtime",
  setup(build) {
    build.onLoad({ filter: /\.[jt]sx$/ }, async (args) => ({
      contents: transpiler.transformSync(await Bun.file(args.path).text()),
      loader: "js",
    }));
  },
});
