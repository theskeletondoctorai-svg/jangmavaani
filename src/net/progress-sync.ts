import { fetchMe, saveUserMemory, type UserMemoryData } from "./comms-api";
const identityKey = "jv.memory.identity";
let busy = false;
let timer = 0;
export function setProgressUser(id: string | null) {
  if (id) localStorage.setItem(identityKey, id);
  else localStorage.removeItem(identityKey);
  if (id) schedule();
}
function schedule() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void flush(), 500);
}
async function flush() {
  const id = localStorage.getItem(identityKey);
  if (!navigator.onLine || !id || busy) return;
  const prefix = "jv.pending." + id + ".";
  const keys = Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .sort();
  if (!keys.length) return;
  busy = true;
  try {
    const me = await fetchMe();
    if (me.user?.id !== id) return;
    const patch: Partial<UserMemoryData> = {};
    for (const key of keys) {
      const data = JSON.parse(
        localStorage.getItem(key) ?? "{}",
      ) as Partial<UserMemoryData>;
      for (const section of ["german", "chess"] as const)
        if (data[section])
          patch[section] = { ...patch[section], ...data[section] };
    }
    await saveUserMemory(patch, id);
    for (const key of keys) localStorage.removeItem(key);
    schedule();
  } catch {
    /* Entries are retained for the next connection. */
  } finally {
    busy = false;
  }
}
document.addEventListener("jv:memory-dirty", (e) => {
  const id = localStorage.getItem(identityKey);
  const { section, data } = (e as CustomEvent).detail ?? {};
  if (!id || !["german", "chess"].includes(section) || !data) return;
  const key =
    "jv.pending." +
    id +
    "." +
    Date.now() +
    "." +
    performance.now().toFixed(3) +
    "." +
    crypto.randomUUID();
  localStorage.setItem(key, JSON.stringify({ [section]: data }));
  schedule();
});
window.addEventListener("online", schedule);
