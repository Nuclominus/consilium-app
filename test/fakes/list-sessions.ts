import { SessionManager } from "../../src/server/sessions.js";

// A separate Consilium process: renames its sessions and lists all of them after each change.
const [root, name, ...ids] = process.argv.slice(2) as [string, string, ...string[]];
const sessions = new SessionManager({ sessionsDir: root, createAgent: () => Promise.reject(new Error("no agents here")) as never, ledger: null });
for (let i = 0; i < 20; i++) {
  for (const id of ids) await sessions.update(id, { title: `${name}${i}` });
  const list = await sessions.list();
  if (list.length !== 12) throw new Error(`${list.length} sessions in the list`);
  for (const id of ids) if (list.find((s) => s.id === id)?.title !== `${name}${i}`) throw new Error(`a stale title of ${id}`);
}
