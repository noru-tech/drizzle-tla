// Loaded into tla-ts's process before it starts. It makes a replaced file read as a re-export of its model.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";

const replacements = new Map<string, string>(JSON.parse(process.env.DRIZZLE_TLA_REPLACE ?? "[]"));
const readFileSync = fs.readFileSync;

fs.readFileSync = ((path: fs.PathOrFileDescriptor, options?: BufferEncoding | { encoding?: BufferEncoding | null }) => {
  const model = typeof path === "string" ? replacements.get(path) : undefined;
  if (model === undefined) return readFileSync(path, options as { encoding: BufferEncoding });
  const target = JSON.stringify(pathToFileURL(model).href);
  const hasDefault = /\bexport\s+default\b/.test(readFileSync(model, "utf8"));
  const text = `export * from ${target};\n${hasDefault ? `export { default } from ${target};\n` : ""}`;
  const encoding = typeof options === "string" ? options : options?.encoding;
  return encoding == null ? Buffer.from(text) : text;
}) as typeof readFileSync;
syncBuiltinESMExports();
