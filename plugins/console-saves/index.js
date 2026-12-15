// Moves console saves into Ascendara and back. Each supported game has a
// converter, downloaded on first use and checked against its SHA-256. To add a
// game, add an entry to GAMES and give it actions in actionsFor(). Windows only.
const CERTUTIL = "C:\\Windows\\System32\\certutil.exe";
const EXEC_TIMEOUT = 10 * 60 * 1000;

const GAMES = {
  "gta-vi": {
    name: "GTA VI",
    titles: ["grandtheftautovi", "grandtheftauto6", "gtavi", "gta6"],
    executables: ["game_scarlett_master.exe"],
    // GTA6 Save to Anything by Noamb15, MIT
    tool: {
      name: "GTA6 Save to Anything",
      version: "3.4.1",
      file: "gta6save.exe",
      url: "https://github.com/Noamb15/gta6-save-to-anything/releases/download/v3.4.1/gta6save.exe",
      sha256: "8ded95f98093e0603f25e14d17e78cf449b4bf306600e4b7a2b02c30e8cdd92b",
    },
  },
};

const EMULATORS = {
  vodka: "VODKA",
  "vodka-rdna": "vodka-rdna",
  larpcity: "LarpCity",
  minixs: "MiniXS",
  "larp-amd": "larp-amd",
  "revictory-rdna3": "ReVictory-RDNA3",
  "victory-bogdy": "victory-bogdy",
  "victory-xmem": "VIctory-xmem",
  "victory-rx580": "victory-rx580",
  revictory: "ReVIctory",
  justcity: "JustCity",
  darner: "Darner",
  "kestrel-next": "kestrel-next",
  leila: "Leila",
  revive: "ReVive",
  darlinglucia: "DarlingLucia",
  gimmzy: "Gimmzy",
};

const normalize = text => String(text || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const baseName = file => String(file || "").split(/[\\/]/).pop().toLowerCase();

// The game's entry in GAMES, matched by title (any part of "A / B") or executable
function gameKey(game) {
  if (!game) return null;
  const titles = String(game.game || game.name || "")
    .split("/")
    .map(normalize)
    .concat(normalize(game.game || game.name));
  const executable = baseName(game.executable);
  for (const [key, entry] of Object.entries(GAMES)) {
    if (titles.some(title => entry.titles.includes(title))) return key;
    if (executable && entry.executables.includes(executable)) return key;
  }
  return null;
}

const STYLE = `
.console-saves-overlay {
  position: fixed; inset: 0; z-index: 9999; display: flex; align-items: center;
  justify-content: center; background: rgb(0 0 0 / 0.55); backdrop-filter: blur(2px);
}
.console-saves-dialog {
  width: min(520px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto;
  padding: 24px; border-radius: 12px; border: 1px solid rgb(var(--color-border));
  background: rgb(var(--color-background)); color: rgb(var(--color-foreground));
  box-shadow: 0 20px 50px rgb(0 0 0 / 0.35); font-size: 14px; line-height: 1.5;
}
.console-saves-dialog h2 { margin: 0 0 12px; font-size: 18px; font-weight: 600; }
.console-saves-dialog ol { margin: 0 0 12px; padding-left: 20px; list-style: decimal; }
.console-saves-dialog ol li { margin-bottom: 4px; }
.console-saves-dialog p { margin: 0 0 12px; color: rgb(var(--color-muted-foreground)); }
.console-saves-warning {
  margin: 0 0 12px; padding: 10px 12px; border-radius: 8px; font-size: 13px;
  background: rgb(234 179 8 / 0.12); border: 1px solid rgb(234 179 8 / 0.35);
}
.console-saves-error {
  margin: 0 0 12px; padding: 10px 12px; border-radius: 8px; white-space: pre-wrap;
  background: rgb(239 68 68 / 0.12); border: 1px solid rgb(239 68 68 / 0.35);
}
.console-saves-output {
  margin: 0 0 12px; padding: 10px 12px; border-radius: 8px; max-height: 220px; overflow: auto;
  white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 12px;
  background: rgb(var(--color-muted) / 0.5); color: rgb(var(--color-foreground));
}
.console-saves-dialog details summary { cursor: pointer; margin-bottom: 8px; font-size: 13px; }
.console-saves-busy { display: flex; align-items: center; gap: 10px; margin: 8px 0 4px; }
.console-saves-spinner {
  width: 18px; height: 18px; border-radius: 50%; border: 2px solid rgb(var(--color-primary) / 0.3);
  border-top-color: rgb(var(--color-primary)); animation: console-saves-spin 0.8s linear infinite;
}
@keyframes console-saves-spin { to { transform: rotate(360deg); } }
.console-saves-buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.console-saves-buttons button {
  padding: 8px 14px; border-radius: 8px; font-weight: 500; font-size: 14px; cursor: pointer;
  border: 1px solid rgb(var(--color-border)); background: transparent; color: rgb(var(--color-foreground));
}
.console-saves-buttons button.primary {
  border-color: transparent; background: rgb(var(--color-primary)); color: rgb(var(--color-secondary));
}
.console-saves-buttons button.danger { border-color: transparent; background: rgb(220 38 38); color: white; }
.console-saves-buttons button:hover { filter: brightness(1.1); }
`;

module.exports = {
  start(ascendara) {
    if (ascendara.platform !== "win32") return;
    ascendara.addStyle(STYLE);

    const data = relative => `${ascendara.dataPath}\\${relative.replace(/\//g, "\\")}`;
    const emulator = () => {
      const value = ascendara.settings.get("emulator");
      return EMULATORS[value] ? value : "vodka";
    };
    const emulatorName = () => EMULATORS[emulator()];

    //=========================================================================
    // Dialog
    //=========================================================================

    let open = null;
    const close = () => {
      open?.remove();
      open = null;
    };
    ascendara.onCleanup(close);

    const element = (tag, props = {}, children = []) => {
      const node = Object.assign(document.createElement(tag), props);
      for (const child of [].concat(children)) if (child) node.append(child);
      return node;
    };

    // Shows a dialog. `buttons`: [{ label, kind, value }]. Resolves to the
    // value of the button pressed, or null when dismissed.
    function show({ title, intro, steps, warning, error, output, busy, buttons = [] }) {
      close();
      return new Promise(resolve => {
        const finish = value => {
          close();
          resolve(value);
        };
        const content = [element("h2", { textContent: title })];
        if (intro) content.push(element("p", { textContent: intro }));
        if (steps?.length)
          content.push(
            element(
              "ol",
              {},
              steps.map(step => element("li", { textContent: step }))
            )
          );
        if (warning)
          content.push(element("div", { className: "console-saves-warning", textContent: warning }));
        if (error)
          content.push(element("div", { className: "console-saves-error", textContent: error }));
        if (output)
          content.push(
            element("details", {}, [
              element("summary", { textContent: "Details" }),
              element("div", { className: "console-saves-output", textContent: output }),
            ])
          );
        if (busy)
          content.push(
            element("div", { className: "console-saves-busy" }, [
              element("div", { className: "console-saves-spinner" }),
              element("span", { textContent: busy }),
            ])
          );
        if (buttons.length)
          content.push(
            element(
              "div",
              { className: "console-saves-buttons" },
              buttons.map(button =>
                element("button", {
                  type: "button",
                  className: button.kind || "",
                  textContent: button.label,
                  onclick: () => finish(button.value),
                })
              )
            )
          );
        const dialog = element("div", { className: "console-saves-dialog" }, content);
        const overlay = element("div", { className: "console-saves-overlay" }, dialog);
        // Can't be dismissed while working
        if (!busy) {
          overlay.onclick = event => event.target === overlay && finish(null);
          overlay.tabIndex = -1;
          overlay.onkeydown = event => event.key === "Escape" && finish(null);
        }
        open = overlay;
        document.body.append(overlay);
        overlay.focus();
      });
    }

    const confirm = (options, label, kind = "primary") =>
      show({
        ...options,
        buttons: [
          { label: "Cancel", value: false },
          { label, kind, value: true },
        ],
      }).then(Boolean);

    //=========================================================================
    // Converter
    //=========================================================================

    async function sha256(relative) {
      const result = await ascendara.exec(CERTUTIL, ["-hashfile", data(relative), "SHA256"]);
      if (result.code !== 0) throw new Error("Couldn't check the converter's download");
      // Second line is the hash, spaced out on older Windows
      return (result.stdout.split(/\r?\n/)[1] || "").replace(/\s/g, "").toLowerCase();
    }

    // Downloads the game's converter once, and only runs a copy whose hash matches
    async function ensureTool(tool) {
      const file = `tools/${tool.version}/${tool.file}`;
      const verified = ascendara.storage.get("verified", {});
      if (verified[file] && (await ascendara.files.exists(file))) return file;
      if (!(await ascendara.files.exists(file)))
        await ascendara.download(tool.url, file);
      if ((await sha256(file)) !== tool.sha256) {
        await ascendara.files.remove(file);
        throw new Error(
          `The downloaded ${tool.name} doesn't match the expected file, so it was deleted. Try again later.`
        );
      }
      ascendara.storage.set("verified", { [file]: true });
      return file;
    }

    // Runs the converter with a progress dialog, then shows how it went.
    // Resolves to true when it worked.
    async function convert({ key, title, busy, args, done, extraButton }) {
      const { tool } = GAMES[key];
      show({ title, busy: `Getting ${tool.name} ready...` });
      let output = "";
      let error = "";
      try {
        const program = await ensureTool(tool);
        show({ title, busy });
        const result = await ascendara.exec(program, args, { timeout: EXEC_TIMEOUT });
        output = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trim();
        if (result.code !== 0) {
          const match = output.match(/ERROR:\s*([\s\S]*)$/);
          error = match ? match[1].trim() : output || `${tool.name} stopped (code ${result.code})`;
        }
      } catch (caught) {
        error = caught.message;
      }
      ascendara.log(output);
      if (error) {
        await show({
          title: `${title} didn't work`,
          error,
          output: output !== error ? output : "",
          buttons: [{ label: "Close", kind: "primary", value: true }],
        });
        return false;
      }
      const buttons = [{ label: "Done", kind: "primary", value: "done" }];
      if (extraButton) buttons.unshift({ label: extraButton.label, value: "extra" });
      const choice = await show({ title: done.title, steps: done.steps, output, buttons });
      if (choice === "extra") await extraButton.onClick();
      return true;
    }

    //=========================================================================
    // GTA VI
    //=========================================================================

    const XBOX_RISK =
      "Beta: this uses Xbox Live in a way Microsoft doesn't officially support. Use it at your own risk.";
    const xboxBackups = "xbox-backups";
    const ps5Exports = "ps5-saves";

    const gtaActions = [
      {
        label: "Get saves from Xbox",
        async onClick(game) {
          const name = emulatorName();
          const ok = await confirm(
            {
              title: "Get your saves from your Xbox",
              intro: `Your GTA VI story saves are downloaded from your Xbox cloud saves and put into ${name}.`,
              steps: [
                "On your Xbox, save, quit GTA VI and wait a minute so the cloud saves sync.",
                "On this PC, sign in to the Xbox app with the account you play GTA VI on.",
                `Close GTA VI here. ${name}'s current saves are backed up, then replaced.`,
              ],
              warning: XBOX_RISK,
            },
            "Get saves"
          );
          if (!ok) return;
          await ascendara.files.write(`${xboxBackups}/.keep`, "");
          await convert({
            key: "gta-vi",
            title: "Get saves from Xbox",
            busy: "Downloading your Xbox cloud saves. This can take a minute...",
            args: ["xbox", emulator(), data(xboxBackups)],
            done: {
              title: "Your Xbox saves are ready",
              steps: [
                `Start ${gameName(game)} and load your save.`,
                "A copy of your Xbox cloud saves is kept in this plugin's folder.",
              ],
            },
          });
        },
      },
      {
        label: "Send saves to Xbox",
        async onClick() {
          const name = emulatorName();
          const ok = await confirm(
            {
              title: "Send your saves to your Xbox",
              intro: `Your ${name} story saves replace the same save slots in your Xbox cloud saves.`,
              steps: [
                "Quit GTA VI on your Xbox.",
                "Your Xbox needs a save in every slot you bring over. Make one in-game first if a slot is empty.",
                "On this PC, sign in to the Xbox app with the account you play GTA VI on.",
                "All your Xbox cloud saves are backed up into this plugin's folder first.",
              ],
              warning: `${XBOX_RISK} Sending changes the saves on your Xbox.`,
            },
            "Send to Xbox",
            "danger"
          );
          if (!ok) return;
          await ascendara.files.write(`${xboxBackups}/.keep`, "");
          await convert({
            key: "gta-vi",
            title: "Send saves to Xbox",
            busy: "Backing up your Xbox cloud saves and sending yours...",
            args: [emulator(), "xbox", "-", data(xboxBackups)],
            done: {
              title: "Your saves were sent to your Xbox",
              steps: [
                "Start GTA VI on your Xbox and let it sync the cloud saves.",
                "Load your save.",
              ],
            },
          });
        },
      },
      {
        label: "Import a PS5 save",
        async onClick(game) {
          const name = emulatorName();
          const ok = await confirm(
            {
              title: "Import your PS5 save",
              intro: `Your GTA VI story saves from a decrypted PS5 save are put into ${name}.`,
              steps: [
                "Jailbroken PS5: in Garlic Save Manager, open GTA VI (PPSA38500), then ⋮ › Export All Decrypted. Not \"Export All Saves\".",
                "Not jailbroken: decrypt your save on garlicsaves.com and download the zip.",
                "Don't unzip it. Choose the zip next.",
                `Close GTA VI here. ${name}'s current saves are backed up, then replaced.`,
              ],
            },
            "Choose the zip"
          );
          if (!ok) return;
          const zip = await ascendara.pickFile({
            title: "Choose your decrypted PS5 save zip",
            extensions: ["zip"],
          });
          if (!zip) return;
          await convert({
            key: "gta-vi",
            title: "Import a PS5 save",
            busy: `Putting your PS5 saves into ${name}...`,
            args: ["ps5", emulator(), zip],
            done: {
              title: "Your PS5 saves are ready",
              steps: [`Start ${gameName(game)} and load your save.`],
            },
          });
        },
      },
      {
        label: "Make a save for PS5",
        async onClick() {
          const name = emulatorName();
          const normal = ascendara.settings.get("ps5") === "normal";
          const ok = await confirm(
            {
              title: "Make a save for your PS5",
              intro: `Your ${name} story saves are turned into a save you import on your PS5. Nothing on your PS5 changes until you import it.`,
              steps: [
                "Export a fresh decrypted save from YOUR PS5 right now. It's the template, so it must come from your own console.",
                normal
                  ? "Not jailbroken: decrypt your save on garlicsaves.com and download the zip."
                  : "In Garlic Save Manager, open GTA VI (PPSA38500), then ⋮ › Export All Decrypted.",
                "Keep a copy of it as a backup. Choose the zip next.",
              ],
            },
            "Choose the zip"
          );
          if (!ok) return;
          const zip = await ascendara.pickFile({
            title: "Choose a decrypted PS5 save zip from your PS5",
            extensions: ["zip"],
          });
          if (!zip) return;
          const folder = `${ps5Exports}/${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
          await ascendara.files.write(`${folder}/.keep`, "");
          await ascendara.files.remove(`${folder}/.keep`);
          await convert({
            key: "gta-vi",
            title: "Make a save for PS5",
            busy: "Making your PS5 save...",
            args: [emulator(), "ps5", zip, "-", data(folder), ...(normal ? ["--normal-ps5"] : [])],
            done: {
              title: "Your PS5 save is ready",
              steps: normal
                ? [
                    "Open the folder. It has one zip per save and a how-to file.",
                    "On garlicsaves.com, choose Encrypt and upload each zip with your PS5 account ID.",
                    "Put the encrypted saves on your PS5 the way garlicsaves.com shows.",
                  ]
                : [
                    "Open the folder and unzip the zip inside.",
                    "Open the PPSA38500 folder, select every folder in it, and drag them onto Garlic Save Manager's IMPORT tab.",
                    "Start GTA VI on your PS5 and load your save.",
                  ],
            },
            extraButton: {
              label: "Open folder",
              onClick: () => ascendara.openFolder(data(folder)),
            },
          });
        },
      },
      {
        label: "Open Xbox save backups",
        when: () => ascendara.storage.get("hasBackups", false),
        onClick: () => ascendara.openFolder(data(xboxBackups)),
      },
    ];

    const gameName = game => game?.game || game?.name || "the game";

    for (const action of gtaActions) {
      ascendara.gameScreen.addAction({
        label: action.label,
        when: game => gameKey(game) === "gta-vi" && (!action.when || action.when(game)),
        async onClick(game) {
          await action.onClick(game);
          // Xbox transfers leave a backup behind, even ones that fail part way
          if (await ascendara.files.list(xboxBackups).then(list => list.some(entry => entry.name !== ".keep")))
            ascendara.storage.set("hasBackups", true);
        },
      });
    }
  },
};
