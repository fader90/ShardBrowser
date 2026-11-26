import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import ts from "typescript";

export const variants = Object.freeze({
  "lan-10": {
    translationUrl: "http://10.0.0.22:8999",
    aiUrl: "http://10.0.0.22:8999",
    syncUrl: "https://browser.88honpay.com",
    hosts: ["http://10.0.0.22/*", "https://browser.88honpay.com/*"],
  },
  "lan-192": {
    translationUrl: "http://192.168.9.22:18999",
    aiUrl: "http://192.168.9.22:18999",
    syncUrl: "https://fjniu.88honpay.com",
    hosts: ["http://192.168.9.22/*", "https://fjniu.88honpay.com/*"],
  },
});

function literalValue(node) {
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
    return ts.isNumericLiteral(node) ? Number(node.text) : node.text;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literalValue);
  if (ts.isObjectLiteralExpression(node)) {
    const result = Object.create(null);
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)
          || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
        throw new Error("Extension defaults must contain literal properties");
      }
      const key = property.name.text;
      if (Object.hasOwn(result, key)) throw new Error("Extension defaults contain duplicate properties");
      result[key] = literalValue(property.initializer);
    }
    return result;
  }
  throw new Error("Extension defaults must contain literal values");
}

/** Parse JSON or JS literal defaults without evaluating code or exposing tokens. */
export async function inspectExtension(directory, variant) {
  const expected = variants[variant];
  if (!expected) throw new Error("Choose an explicit deployment variant: lan-10 or lan-192");
  const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
  const settings = await readFile(path.join(directory, "deployment-settings.js"), "utf8");
  const match = settings.match(/globalThis\.NIUNIU_DEPLOYMENT\s*=\s*Object\.freeze\(\s*(\{[\s\S]*\})\s*\)\s*;?\s*$/);
  if (!match) throw new Error("Extension deployment settings must contain a literal Object.freeze declaration");
  const syntax = ts.createSourceFile("defaults.js", `const defaults = (${match[1]});`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (syntax.parseDiagnostics.length || syntax.statements.length !== 1) throw new Error("Extension deployment defaults have invalid syntax");
  const expression = syntax.statements[0]?.declarationList?.declarations[0]?.initializer;
  if (!expression || !ts.isParenthesizedExpression(expression) || !ts.isObjectLiteralExpression(expression.expression)) {
    throw new Error("Extension defaults must be an object literal");
  }
  const defaults = literalValue(expression.expression);
  for (const field of ["translationUrl", "aiUrl", "syncUrl"]) {
    if (defaults[field] !== expected[field]) throw new Error(`Extension ${field} does not match deployment ${variant}`);
  }
  const hosts = manifest.host_permissions || [];
  for (const host of expected.hosts) {
    if (!hosts.includes(host)) throw new Error(`Extension is missing required site permission for deployment ${variant}`);
  }
  const other = variants[variant === "lan-10" ? "lan-192" : "lan-10"];
  if (other.hosts.some((host) => hosts.includes(host))) throw new Error("Extension mixes site permissions from two deployment variants");
  if (!manifest.version || manifest.manifest_version !== 3) throw new Error("Expected a versioned Manifest V3 extension");
  const files = {};
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile() && /\.(?:css|gif|html|jpe?g|js|json|png|svg|ttf|txt|webp|woff2?)$/i.test(entry.name)) {
      files[entry.name] = createHash("sha256").update(await readFile(path.join(directory, entry.name))).digest("hex");
    }
  }
  // This result deliberately excludes credentials from deployment-settings.js.
  return { variant, extension_version: manifest.version, defaults: { ...expected, hosts: undefined }, files };
}
