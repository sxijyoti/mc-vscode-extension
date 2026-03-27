import * as vscode from "vscode";
import * as path from "path";

type JsonValue = null | boolean | number | string | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue };

interface FunctionSignature {
  name: string;
  requiredArgs: number;
}

interface SymbolsCache {
  outputPath: string;
  mtime?: number;
  symbols: string[];
  signaturesByLang: Record<string, Map<string, FunctionSignature>>;
}

const symbolsCache: SymbolsCache = {
  outputPath: "",
  symbols: [],
  signaturesByLang: {},
};

function getParserOutputPath(workspacePath: string): string {
  return path.join(workspacePath, ".metacall", "polygot-parser-output.json");
}

async function readParserOutput(outputPath: string): Promise<JsonObject | undefined> {

  try {
    const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(outputPath));
    const text = Buffer.from(bytes).toString("utf8");
    const parsed = JSON.parse(text);

    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as JsonObject;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function collectSymbols(value: JsonValue, symbols: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSymbols(item, symbols);
    }
    return;
  }

  if (typeof value !== "object" || value === null) {
    return;
  }

  const edgeLike = value as { [key: string]: JsonValue };
  const symbolName = edgeLike["to"];
  const symbolKind = edgeLike["to_kind"];

  if (typeof symbolName === "string" && typeof symbolKind === "string" && symbolKind === "symbol") {
    symbols.add(symbolName);
  }

  for (const nested of Object.values(edgeLike)) {
    collectSymbols(nested, symbols);
  }
}

function isJsonObject(value: JsonValue | unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFunctionSignatures(parsed: JsonObject): Record<string, Map<string, FunctionSignature>> {
  const signaturesByLang: Record<string, Map<string, FunctionSignature>> = {};
  const languages = parsed["languages"];

  if (!isJsonObject(languages)) {
    return signaturesByLang;
  }

  for (const [lang, langData] of Object.entries(languages)) {
    if (!isJsonObject(langData)) {
      continue;
    }

    const functions = langData["functions"];
    if (!Array.isArray(functions)) {
      continue;
    }

    const table = new Map<string, FunctionSignature>();
    for (const fn of functions) {
      if (!isJsonObject(fn)) {
        continue;
      }

      const name = fn["name"];
      const args = fn["args"];
      if (typeof name !== "string") {
        continue;
      }

      const requiredArgs = Array.isArray(args) ? args.length : 0;
      table.set(name, { name, requiredArgs });
    }

    signaturesByLang[lang] = table;
  }

  return signaturesByLang;
}

function mapDocumentLanguageToParserLanguage(documentLanguage: string): string | undefined {
  if (
    documentLanguage === "javascript" ||
    documentLanguage === "javascriptreact" ||
    documentLanguage === "typescript" ||
    documentLanguage === "typescriptreact"
  ) {
    return "js";
  }

  if (documentLanguage === "python") {
    return "py";
  }

  if (documentLanguage === "ruby") {
    return "rb";
  }

  return undefined;
}

function findMatchingParen(text: string, openParenIndex: number): number {
  let depth = 0;
  let quote: "single" | "double" | "template" | undefined;

  for (let i = openParenIndex; i < text.length; i++) {
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : "";

    if (quote) {
      if (quote === "single" && ch === "'" && prev !== "\\") {
        quote = undefined;
      } else if (quote === "double" && ch === '"' && prev !== "\\") {
        quote = undefined;
      } else if (quote === "template" && ch === "`" && prev !== "\\") {
        quote = undefined;
      }
      continue;
    }

    if (ch === "'") {
      quote = "single";
      continue;
    }

    if (ch === '"') {
      quote = "double";
      continue;
    }

    if (ch === "`") {
      quote = "template";
      continue;
    }

    if (ch === "(") {
      depth += 1;
      continue;
    }

    if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

function countTopLevelArguments(argsText: string): number {
  if (argsText.trim().length === 0) {
    return 0;
  }

  let count = 1;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let quote: "single" | "double" | "template" | undefined;

  for (let i = 0; i < argsText.length; i++) {
    const ch = argsText[i];
    const prev = i > 0 ? argsText[i - 1] : "";

    if (quote) {
      if (quote === "single" && ch === "'" && prev !== "\\") {
        quote = undefined;
      } else if (quote === "double" && ch === '"' && prev !== "\\") {
        quote = undefined;
      } else if (quote === "template" && ch === "`" && prev !== "\\") {
        quote = undefined;
      }
      continue;
    }

    if (ch === "'") {
      quote = "single";
      continue;
    }

    if (ch === '"') {
      quote = "double";
      continue;
    }

    if (ch === "`") {
      quote = "template";
      continue;
    }

    if (ch === "(") paren += 1;
    else if (ch === ")") paren -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket -= 1;
    else if (ch === "{") brace += 1;
    else if (ch === "}") brace -= 1;
    else if (ch === "," && paren === 0 && bracket === 0 && brace === 0) {
      count += 1;
    }
  }

  return count;
}

function looksLikeDefinitionPrefix(prefix: string, languageId: string): boolean {
  const trimmed = prefix.trimEnd();
  if (trimmed.length === 0) {
    return false;
  }

  if (
    languageId === "javascript" ||
    languageId === "javascriptreact" ||
    languageId === "typescript" ||
    languageId === "typescriptreact"
  ) {
    return trimmed.endsWith("function") || trimmed.endsWith("class") || trimmed.endsWith("new");
  }

  if (languageId === "python" || languageId === "ruby") {
    return trimmed.endsWith("def") || trimmed.endsWith("class");
  }

  return false;
}

interface CallSite {
  name: string;
  openParenIndex: number;
  closeParenIndex: number;
  providedArgs: number;
}

interface MemberCallSite {
  objectName: string;
  methodName: string;
  openParenIndex: number;
  closeParenIndex: number;
  providedArgs: number;
}

function findCallSites(document: vscode.TextDocument): CallSite[] {
  const text = document.getText();
  const callSites: CallSite[] = [];
  const callPattern = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;

  let match = callPattern.exec(text);
  while (match) {
    const name = match[1];
    const matchStart = match.index;
    const openParenIndex = matchStart + match[0].length - 1;
    const closeParenIndex = findMatchingParen(text, openParenIndex);

    if (closeParenIndex !== -1) {
      const lineStart = text.lastIndexOf("\n", matchStart - 1) + 1;
      const beforeName = text.slice(lineStart, matchStart);
      if (!looksLikeDefinitionPrefix(beforeName, document.languageId)) {
        const argsText = text.slice(openParenIndex + 1, closeParenIndex);
        callSites.push({
          name,
          openParenIndex,
          closeParenIndex,
          providedArgs: countTopLevelArguments(argsText),
        });
      }
    }

    match = callPattern.exec(text);
  }

  return callSites;
}

function mapModulePathToParserLanguage(modulePath: string): string | undefined {
  const normalized = modulePath.toLowerCase();
  if (normalized.endsWith(".py")) {
    return "py";
  }

  if (normalized.endsWith(".rb")) {
    return "rb";
  }

  if (normalized.endsWith(".js") || normalized.endsWith(".mjs") || normalized.endsWith(".cjs")) {
    return "js";
  }

  return undefined;
}

function extractRequireAliasLangMap(document: vscode.TextDocument): Map<string, string> {
  const aliasToLang = new Map<string, string>();
  const text = document.getText();
  const requirePattern = /\b(?:const|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*require\(\s*["']([^"']+)["']\s*\)/g;

  let match = requirePattern.exec(text);
  while (match) {
    const alias = match[1];
    const modulePath = match[2];
    const parserLang = mapModulePathToParserLanguage(modulePath);
    if (parserLang) {
      aliasToLang.set(alias, parserLang);
    }

    match = requirePattern.exec(text);
  }

  return aliasToLang;
}

function findMemberCallSites(document: vscode.TextDocument): MemberCallSite[] {
  const text = document.getText();
  const callSites: MemberCallSite[] = [];
  const memberCallPattern = /\b([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;

  let match = memberCallPattern.exec(text);
  while (match) {
    const objectName = match[1];
    const methodName = match[2];
    const matchStart = match.index;
    const openParenIndex = matchStart + match[0].length - 1;
    const closeParenIndex = findMatchingParen(text, openParenIndex);

    if (closeParenIndex !== -1) {
      const argsText = text.slice(openParenIndex + 1, closeParenIndex);
      callSites.push({
        objectName,
        methodName,
        openParenIndex,
        closeParenIndex,
        providedArgs: countTopLevelArguments(argsText),
      });
    }

    match = memberCallPattern.exec(text);
  }

  return callSites;
}

async function getSignaturesByLanguage(
  workspacePath: string
): Promise<Record<string, Map<string, FunctionSignature>>> {
  const outputPath = getParserOutputPath(workspacePath);
  const outputUri = vscode.Uri.file(outputPath);

  try {
    const stat = await vscode.workspace.fs.stat(outputUri);
    const mtime = stat.mtime;

    if (symbolsCache.outputPath === outputPath && symbolsCache.mtime === mtime) {
      return symbolsCache.signaturesByLang;
    }

    const parsed = await readParserOutput(outputPath);
    if (!parsed) {
      symbolsCache.outputPath = outputPath;
      symbolsCache.mtime = mtime;
      symbolsCache.symbols = [];
      symbolsCache.signaturesByLang = {};
      return symbolsCache.signaturesByLang;
    }

    const symbols = new Set<string>();
    collectSymbols(parsed, symbols);

    symbolsCache.outputPath = outputPath;
    symbolsCache.mtime = mtime;
    symbolsCache.symbols = Array.from(symbols).sort((left, right) => left.localeCompare(right));
    symbolsCache.signaturesByLang = parseFunctionSignatures(parsed);

    return symbolsCache.signaturesByLang;
  } catch {
    symbolsCache.outputPath = outputPath;
    symbolsCache.mtime = undefined;
    symbolsCache.symbols = [];
    symbolsCache.signaturesByLang = {};
    return symbolsCache.signaturesByLang;
  }
}

async function getSignaturesForLanguage(
  workspacePath: string,
  documentLanguage: string
): Promise<Map<string, FunctionSignature>> {
  const parserLang = mapDocumentLanguageToParserLanguage(documentLanguage);
  if (!parserLang) {
    return new Map<string, FunctionSignature>();
  }

  const signaturesByLang = await getSignaturesByLanguage(workspacePath);
  return signaturesByLang[parserLang] ?? new Map<string, FunctionSignature>();
}

export async function getParserSymbols(workspacePath: string): Promise<string[]> {
  const outputPath = getParserOutputPath(workspacePath);
  const outputUri = vscode.Uri.file(outputPath);

  try {
    const stat = await vscode.workspace.fs.stat(outputUri);
    const mtime = stat.mtime;

    if (
      symbolsCache.outputPath === outputPath &&
      symbolsCache.mtime === mtime &&
      symbolsCache.symbols.length > 0
    ) {
      return symbolsCache.symbols;
    }

    const parsed = await readParserOutput(outputPath);
    if (!parsed) {
      symbolsCache.outputPath = outputPath;
      symbolsCache.mtime = mtime;
      symbolsCache.symbols = [];
      return [];
    }

    const symbols = new Set<string>();
    collectSymbols(parsed, symbols);

    const sortedSymbols = Array.from(symbols).sort((left, right) => left.localeCompare(right));
    symbolsCache.outputPath = outputPath;
    symbolsCache.mtime = mtime;
    symbolsCache.symbols = sortedSymbols;
    symbolsCache.signaturesByLang = parseFunctionSignatures(parsed);
    return sortedSymbols;
  } catch {
    symbolsCache.outputPath = outputPath;
    symbolsCache.mtime = undefined;
    symbolsCache.symbols = [];
    symbolsCache.signaturesByLang = {};
    return [];
  }
}

export function registerParserDiagnostics(context: vscode.ExtensionContext): void {
  const collection = vscode.languages.createDiagnosticCollection("metacall-parser");

  const refreshDiagnostics = async (document: vscode.TextDocument) => {
    const parserLang = mapDocumentLanguageToParserLanguage(document.languageId);
    if (!parserLang || document.uri.scheme !== "file") {
      collection.delete(document.uri);
      return;
    }

    const folder = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      collection.delete(document.uri);
      return;
    }

    const signatures = await getSignaturesForLanguage(folder.uri.fsPath, document.languageId);
    if (signatures.size === 0) {
      collection.delete(document.uri);
      return;
    }

    const diagnostics: vscode.Diagnostic[] = [];
    const callSites = findCallSites(document);
    const signaturesByLang = await getSignaturesByLanguage(folder.uri.fsPath);

    if (
      document.languageId === "javascript" ||
      document.languageId === "javascriptreact" ||
      document.languageId === "typescript" ||
      document.languageId === "typescriptreact"
    ) {
      const aliasToLang = extractRequireAliasLangMap(document);
      const memberCallSites = findMemberCallSites(document);

      for (const memberCall of memberCallSites) {
        const targetLang = aliasToLang.get(memberCall.objectName);
        if (!targetLang) {
          continue;
        }

        const targetSignatures = signaturesByLang[targetLang];
        if (!targetSignatures) {
          continue;
        }

        const signature = targetSignatures.get(memberCall.methodName);
        if (!signature) {
          continue;
        }

        if (memberCall.providedArgs === signature.requiredArgs) {
          continue;
        }

        const range = new vscode.Range(
          document.positionAt(memberCall.openParenIndex),
          document.positionAt(memberCall.closeParenIndex + 1)
        );

        diagnostics.push(
          new vscode.Diagnostic(
            range,
            `Incorrect number of parameters for '${memberCall.objectName}.${memberCall.methodName}': expected ${signature.requiredArgs}, received ${memberCall.providedArgs}.`,
            vscode.DiagnosticSeverity.Error
          )
        );
      }
    }

    for (const call of callSites) {
      const signature = signatures.get(call.name);
      if (!signature) {
        continue;
      }

      if (call.providedArgs === signature.requiredArgs) {
        continue;
      }

      const range = new vscode.Range(
        document.positionAt(call.openParenIndex),
        document.positionAt(call.closeParenIndex + 1)
      );

      diagnostics.push(
        new vscode.Diagnostic(
          range,
          `Incorrect number of parameters for '${call.name}': expected ${signature.requiredArgs}, received ${call.providedArgs}.`,
          vscode.DiagnosticSeverity.Error
        )
      );
    }

    collection.set(document.uri, diagnostics);
  };

  if (vscode.window.activeTextEditor) {
    void refreshDiagnostics(vscode.window.activeTextEditor.document);
  }

  const refreshAllOpenEditors = async () => {
    const documents = vscode.workspace.textDocuments.filter((document) => document.uri.scheme === "file");
    await Promise.all(documents.map((document) => refreshDiagnostics(document)));
  };

  context.subscriptions.push(
    collection,
    vscode.commands.registerCommand("metacall.refreshParserDiagnostics", async () => {
      await refreshAllOpenEditors();
    }),
    vscode.workspace.onDidOpenTextDocument((document) => {
      void refreshDiagnostics(document);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      void refreshDiagnostics(document);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      void refreshDiagnostics(event.document);
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) {
        void refreshDiagnostics(editor.document);
      }
    })
  );
}

export function registerParserIntelliSense(context: vscode.ExtensionContext): void {
  const selector: vscode.DocumentSelector = [
    { scheme: "file", language: "javascript" },
    { scheme: "file", language: "javascriptreact" },
    { scheme: "file", language: "typescript" },
    { scheme: "file", language: "typescriptreact" },
    { scheme: "file", language: "python" },
    { scheme: "file", language: "ruby" },
  ];

  const provider = vscode.languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems() {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
          return [];
        }

        const symbols = await getParserSymbols(folder.uri.fsPath);

        return symbols
          .map((name) => {
            const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Reference);
            item.detail = "MetaCall parser symbol";
            item.sortText = `000_${name}`;
            return item;
          });
      },
    },
    ".",
    "\"",
    "'"
  );

  context.subscriptions.push(provider);
}
