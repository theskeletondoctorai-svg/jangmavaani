import { synth } from "../audio/synth";
export interface QuickCommand {
  label: string;
  hint: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

function fuzzy(query: string, label: string) {
  let index = 0;
  for (const letter of label.toLowerCase())
    if (letter === query[index]) index++;
  return index === query.length;
}
export function makePalette(
  availableCommands: () => QuickCommand[],
  toast: (s: string) => void,
) {
  const cmdDialog = document.getElementById(
    "commandDialog",
  ) as HTMLDialogElement | null;
  const cmdSearch = document.getElementById(
    "cmdSearch",
  ) as HTMLInputElement | null;
  const cmdList = document.getElementById("cmdList") as HTMLUListElement | null;
  let cmdSelectedIdx = 0;

  function renderCommands(): void {
    if (!cmdList || !cmdSearch) return;
    const q = cmdSearch.value.trim().toLowerCase();
    const filtered = availableCommands().filter(
      (c) => fuzzy(q, c.label) || fuzzy(q, c.hint),
    );
    if (cmdSelectedIdx >= filtered.length) cmdSelectedIdx = 0;

    cmdList.replaceChildren(
      ...filtered.map((cmd, idx) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `cmd-item${idx === cmdSelectedIdx ? " is-selected" : ""}`;
        const left = document.createElement("div");
        const strong = document.createElement("div");
        strong.style.fontWeight = "600";
        strong.textContent = cmd.label;
        const small = document.createElement("small");
        small.textContent = cmd.hint;
        left.append(strong, small);
        btn.appendChild(left);
        if (cmd.shortcut) {
          const kbd = document.createElement("kbd");
          kbd.textContent = cmd.shortcut;
          btn.appendChild(kbd);
        }
        btn.addEventListener("click", () => {
          synth.tap();
          cmdDialog?.close();
          void Promise.resolve()
            .then(cmd.run)
            .catch(() => toast("Command could not be completed."));
        });
        li.appendChild(btn);
        return li;
      }),
    );
  }

  function toggleCommandPalette(): void {
    if (!cmdDialog || !cmdSearch) return;
    if (cmdDialog.open) {
      cmdDialog.close();
      return;
    }
    cmdSearch.value = "";
    cmdSelectedIdx = 0;
    renderCommands();
    cmdDialog.showModal();
    cmdSearch.focus();
  }

  cmdSearch?.addEventListener("input", () => {
    cmdSelectedIdx = 0;
    renderCommands();
  });
  cmdSearch?.addEventListener("keydown", (e) => {
    const buttons =
      cmdList?.querySelectorAll<HTMLButtonElement>(".cmd-item") ?? [];
    if (!buttons.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      cmdSelectedIdx = (cmdSelectedIdx + 1) % buttons.length;
      renderCommands();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      cmdSelectedIdx = (cmdSelectedIdx - 1 + buttons.length) % buttons.length;
      renderCommands();
    } else if (e.key === "Enter") {
      e.preventDefault();
      buttons[cmdSelectedIdx]?.click();
    }
  });
  return toggleCommandPalette;
}
