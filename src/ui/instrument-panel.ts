export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(label: string, action: () => void) {
  const node = element("button", label);
  node.type = "button";
  node.className = "btn-glass";
  node.onclick = action;
  return node;
}
export function panel(title: string) {
  const dialog = element("dialog");
  dialog.className = "instrument-panel";
  dialog.setAttribute("aria-label", title);
  const header = element("header");
  header.append(
    element("h2", title),
    button("Close", () => dialog.close()),
  );
  dialog.append(header);
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  return dialog;
}
export function field(label: string, control: HTMLElement) {
  const wrap = element("label", label);
  wrap.append(control);
  return wrap;
}
export function select(entries: string[]) {
  const node = element("select");
  for (const entry of entries) node.add(new Option(entry, entry));
  return node;
}
