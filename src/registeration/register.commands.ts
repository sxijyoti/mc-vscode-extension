import { TWITTER_URL, LINKEDIN_URL } from "./../statics/urls";
import * as vscode from "vscode";
import {
  multipleInputs,
  createNewTask,
  InstallCheck,
  showInputBox,
  isValidUrl,
  isValidProjectName,
} from "../utils/utilities";
import { OpenUrlTreeItem } from "../views/tree.views/OpenUrlTreeItem";
import { parseCurrentWorkspace } from "../services/polygot.parser.service";
import { getParserSymbols } from "../services/parser.intellisense.service";

export const registerCommands = (context: vscode.ExtensionContext) => {

  const checkInstallCommand = vscode.commands.registerCommand(
    "metacall.checkInstall",
    async () => {
      try {
        InstallCheck.checkInstall();
      } catch (error) {
        console.log(error);
      }
    }
  );

  const helpCommand = vscode.commands.registerCommand(
    "metacall.help",
    async () => {
      const helpTask: vscode.Task = createNewTask(
        "shell.Help",
        "Help Terminal",
        "metacall.help",
        "metacall-deploy --help"
      );

      try {
        await vscode.tasks.executeTask(helpTask);
      } catch (error) {
        console.log(error);
      }
    }
  );

  const deployCommand = vscode.commands.registerCommand(
    "metacall.deploy",
    async () => {
      let workspaceName = vscode.workspace.name?.toLocaleLowerCase().trim();
      workspaceName = workspaceName?.split(" ").join("-");
      if (!workspaceName) {
        vscode.window.showErrorMessage(
          "Please open a folder or workspace first."
        );
        return;
      }

      const choice = await multipleInputs(
        `Enter the Project Name`,
        `Use the Default Name (${workspaceName})`,
        "Enter New Name"
      );

      if (!choice) {
        return;
      }
      let projectName: string | undefined = workspaceName;
      if (choice === "Enter New Name") {
        projectName = await showInputBox(
          `Please enter a project name`,
          "Not Valid Name. The input must be lowercase, without spaces, and can include numbers and dashes, but not at the end.",
          isValidProjectName
        );
      }

      // checking if the user cancels the operation
      if (projectName) {
        const deployTask: vscode.Task = createNewTask(
          "shell.Deploy",
          "Deploy Terminal",
          "metacall.deploy",
          `metacall-deploy --projectName=${projectName}`
        );

        try {
          await vscode.tasks.executeTask(deployTask);
        } catch (error) {
          console.log(error);
        }
      } else {
        console.log("Not Valid Name");
      }
    }
  );

  const logoutCommand = vscode.commands.registerCommand(
    "metacall.logout",
    async () => {
      const logoutTask: vscode.Task = createNewTask(
        "shell.Logout",
        "Logout Terminal",
        "metacall.logout",
        "metacall-deploy --logout"
      );

      try {
        await vscode.tasks.executeTask(logoutTask);
      } catch (error) {
        console.log(error);
      }
    }
  );

  const installMetacallCLICommand = vscode.commands.registerCommand(
    "metacall.installCLI",
    async () => {
      const installMetacallCLITask: vscode.Task = createNewTask(
        "shell.InstallCLI",
        "Install Metacall Deploy CLI Terminal",
        "metacall.installCLI",
        "npm i -g @metacall/deploy"
      );

      try {
        await vscode.tasks.executeTask(installMetacallCLITask);
      } catch (error) {
        console.log(error);
      }
    }
  );

  const openTwitterCommand = vscode.commands.registerCommand(
    "metacall.openTwitter",
    async () => {
      await vscode.env.openExternal(vscode.Uri.parse(TWITTER_URL));
    }
  );

  const openLinkedInCommand = vscode.commands.registerCommand(
    "metacall.openLinkedIn",
    async () => {
      await vscode.env.openExternal(vscode.Uri.parse(LINKEDIN_URL));
    }
  );

  const openUrlCommand = vscode.commands.registerCommand(
    "metacall.openUrl",
    async (item: OpenUrlTreeItem) => {
      await item.openUrl();
    }
  );

  const deployWithUrlCommand = vscode.commands.registerCommand(
    "metacall.deployWithRepoUrl",
    async (item: vscode.TreeItem) => {
      const url: string | undefined = await showInputBox(
        "Enter the Repo URL",
        "Not valid URL",
        isValidUrl
      );

      if (url) {
        const deployWithUrlTask: vscode.Task = createNewTask(
          "shell.DeployWithUrl",
          "Deploy With Repo URL Terminal",
          "metacall.deployWithRepoUrl",
          `metacall-deploy --addrepo=${url}`
        );
        try {
          await vscode.tasks.executeTask(deployWithUrlTask);
        } catch (error) {
          console.log(error);
        }
      } else {
        console.log("Not a valid URL");
      }
    }
  );

  const inspectCommand = vscode.commands.registerCommand(
    "metacall.inspect",
    async () => {
      const inspectFormat = await multipleInputs(
        "Choose Format",
        "Table",
        "Raw",
        "OpenAPIv3"
      );
      if (inspectFormat) {
        const inspectTask: vscode.Task = createNewTask(
          "shell.Inspect",
          "Inspect Terminal",
          "metacall.inspect",
          `metacall-deploy --inspect=${inspectFormat}`
        );
        try {
          // table format hang the terminal
          // should make the name of the terminal dynamic with the formats
          await vscode.tasks.executeTask(inspectTask);
        } catch (error) {
          console.log(error);
        }
      } else {
        return;
      }
    }
  );

  const deleteCommand = vscode.commands.registerCommand(
    "metacall.deleteDeployment",
    async (item: vscode.TreeItem) => {
      const deleteTask: vscode.Task = createNewTask(
        "shell.Delete",
        "Delete Deployment Terminal",
        "metacall.deleteDeployment",
        `metacall-deploy --delete`
      );
      try {
        await vscode.tasks.executeTask(deleteTask);
      } catch (error) {
        console.log(error);
      }
    }
  );

  const parseWorkspaceCommand = vscode.commands.registerCommand(
    "metacall.parseWorkspace",
    async () => {
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "Parsing workspace with polygot-parser",
            cancellable: false,
          },
          async () => {
            const result = await parseCurrentWorkspace();
            await vscode.commands.executeCommand("metacall.refreshParserDiagnostics");
            const document = await vscode.workspace.openTextDocument(
              vscode.Uri.file(result.outputPath)
            );
            await vscode.window.showTextDocument(document, { preview: false });
            vscode.window.showInformationMessage(
              `Multi-language parse complete using ${result.executablePath}`
            );
          }
        );
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Failed to parse workspace with polygot-parser.";
        vscode.window.showErrorMessage(
          `${message} Configure 'metacall.polygotParserPath' or build polygot-parser in polygot-parser/build.`
        );
      }
    }
  );

  const showParserSymbolsCommand = vscode.commands.registerCommand(
    "metacall.showParserSymbols",
    async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        vscode.window.showErrorMessage("Please open a workspace folder first.");
        return;
      }

      const symbols = await getParserSymbols(folder.uri.fsPath);
      if (symbols.length === 0) {
        vscode.window.showWarningMessage(
          "No parser symbols found. Run 'MetaCall: Parse Workspace (PoC)' first."
        );
        return;
      }

      const selected = await vscode.window.showQuickPick(symbols, {
        title: `MetaCall parser symbols (${symbols.length})`,
        placeHolder: "Select a symbol to insert",
      });

      if (!selected) {
        return;
      }

      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }

      await editor.edit((editBuilder) => {
        editBuilder.insert(editor.selection.active, selected);
      });
    }
  );

  context.subscriptions.push(
    checkInstallCommand,
    helpCommand,
    deployCommand,
    logoutCommand,
    installMetacallCLICommand,
    openUrlCommand,
    deployWithUrlCommand,
    inspectCommand,
    openTwitterCommand,
    openLinkedInCommand,
    deleteCommand,
    parseWorkspaceCommand,
    showParserSymbolsCommand
  );
};
