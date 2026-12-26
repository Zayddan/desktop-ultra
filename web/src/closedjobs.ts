// The finished jobs whose message was closed: they don't show again when the
// window, or the page, opens again.
const KEY = "desktop-ultra.closedJobs";

/** how long the message of a job that went well stays */
export const DONE_FOR = 5000;

function read(): string[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

export const jobClosed = (id: string) => read().includes(id);

export function closeJob(id: string) {
  if (!jobClosed(id)) localStorage.setItem(KEY, JSON.stringify([...read(), id].slice(-50)));
}
