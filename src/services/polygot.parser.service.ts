import * as vscode from "vscode";
import * as path from "path";
import * as child_process from "child_process";
import { promisify } from "util";
import { extVars } from "../statics/extension.variables";

const execFileAsync = promisify(child_process.execFile);

type JsonValue = null | boolean | number | string | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue };

export interface ParseWorkspaceResult {
  executablePath: string;
  output: JsonObject;
  outputPath: string;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getConfiguredParserPath(): string | undefined {
  const config = vscode.workspace.getConfiguration("metacall");
  const configuredPath = config.get<string>("polygotParserPath");
  if (configuredPath && configuredPath.trim().length > 0) {
    return configuredPath.trim();
  }
  return undefined;
}

async function pathExists(fsPath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(vscode.Uri.file(fsPath));
    return true;
  } catch {
    return false;
  }
}

async function resolveParserExecutable(workspaceFsPath: string): Promise<string> {
  const configuredPath = getConfiguredParserPath();
  if (configuredPath) {
    return configuredPath;
  }

  const binaryName = process.platform === "win32" ? "polygot_parser.exe" : "polygot_parser";

  const extensionRootPath = extVars.context?.extensionPath;
  const candidatePaths = [
    path.join(workspaceFsPath, "polygot-parser", "build", binaryName),
    path.join(workspaceFsPath, "build", binaryName),
  ];

  if (extensionRootPath) {
    candidatePaths.push(path.join(extensionRootPath, "polygot-parser", "build", binaryName));
    candidatePaths.push(path.join(extensionRootPath, "build", binaryName));
  }

  for (const candidatePath of candidatePaths) {
    if (await pathExists(candidatePath)) {
      return candidatePath;
    }
  }

  return binaryName;
}

export async function parseCurrentWorkspace(): Promise<ParseWorkspaceResult> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new Error("Please open a workspace folder first.");
  }

  const workspaceFsPath = folder.uri.fsPath;
  const executablePath = await resolveParserExecutable(workspaceFsPath);

  const parserDir = path.join(workspaceFsPath, ".metacall");
  const parserOutputPath = path.join(parserDir, "polygot-parser-output.json");

  await vscode.workspace.fs.createDirectory(vscode.Uri.file(parserDir));

  const { stderr } = await execFileAsync(executablePath, ["-d", workspaceFsPath, "-o", parserOutputPath], {
    cwd: workspaceFsPath,
    maxBuffer: 20 * 1024 * 1024,
  });

  if (stderr && stderr.trim().length > 0) {
    console.log(stderr);
  }

  const outputBytes = await vscode.workspace.fs.readFile(vscode.Uri.file(parserOutputPath));
  const outputText = Buffer.from(outputBytes).toString("utf8");

  let parsedOutput: unknown;
  try {
    parsedOutput = JSON.parse(outputText);
  } catch {
    throw new Error("Parser output is not valid JSON.");
  }

  if (!isJsonObject(parsedOutput)) {
    throw new Error("Parser output is not a JSON object.");
  }

  await vscode.workspace.fs.writeFile(
    vscode.Uri.file(parserOutputPath),
    new Uint8Array(Buffer.from(JSON.stringify(parsedOutput, null, 2), "utf8"))
  );

  return {
    executablePath,
    output: parsedOutput,
    outputPath: parserOutputPath,
  };
}
