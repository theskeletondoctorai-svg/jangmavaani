import { sendDmMessage, uploadDmImage } from "../net/comms-api";
import { button, element, field, panel } from "./instrument-panel";
export function sendPrint(blob: Blob) {
  const dialog = panel("Send thermal strip");
  const name = element("input");
  name.placeholder = "@username";
  name.maxLength = 21;
  const status = element("p");
  status.setAttribute("role", "status");
  const send = button("Send photo", async () => {
    const username = name.value.trim().replace(/^@/, "");
    if (!username) {
      name.focus();
      return;
    }
    send.disabled = true;
    try {
      const key = await uploadDmImage(
        new File([blob], "strip.png", { type: blob.type }),
      );
      await sendDmMessage(username, { kind: "image", mediaKey: key });
      status.textContent = "Sent to @" + username;
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : "Send failed.";
      send.disabled = false;
    }
  });
  dialog.append(field("Recipient", name), send, status);
  dialog.showModal();
}
