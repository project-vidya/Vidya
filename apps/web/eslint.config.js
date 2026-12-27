import js from "@eslint/js";
import hooks from "eslint-plugin-react-hooks";
import ts from "typescript-eslint";

export default ts.config(
  // components/ui comes from shadcn and is updated by its own tool
  { ignores: ["dist", "metro.config.js", "android", "ios", ".expo", "src/components/ui"] },
  js.configs.recommended,
  ...ts.configs.recommended,
  hooks.configs.flat["recommended-latest"] ?? hooks.configs["recommended-latest"],
);
