import { useRef, useState } from "preact/hooks";
import { api } from "../api";
import { host } from "../host";
import { t, tn } from "../i18n";

/** What the browser hands over: either bytes to upload, or (desktop shell, typed text) a path or URL. */
export interface ContextItem {
  key: string;
  kind: "file" | "folder" | "url" | "path";
  /** File or folder name as uploaded, the URL, or the path. */
  name: string;
  bytes: number;
  files: number;
  uploaded: number;
  status: "uploading" | "ready" | "error";
  error?: string;
}

export interface ContextState {
  items: ContextItem[];
  busy: boolean;
  request: () => { files: string[]; urls: string[]; upload?: string };
}

const MAX_BYTES = 50 * 1024 * 1024;
const SKIP = new Set([".git", "node_modules", ".venv", "__pycache__", ".DS_Store", "dist", "build"]);
const isUrl = (v: string) => /^https?:\/\/\S+$/i.test(v);
const isPath = (v: string) => /^(\/|~\/|[a-zA-Z]:[\\/]|\\\\)/.test(v);

interface Picked {
  rel: string;
  file: File;
}

export function useContextItems(): ContextState & {
  addFiles: (picked: Picked[]) => void;
  addText: (value: string) => string | null;
  addPaths: (paths: string[]) => void;
  remove: (key: string) => void;
  /** After a launch: the uploaded files belong to that session now, so nothing is deleted. */
  forget: () => void;
} {
  const [items, setItems] = useState<ContextItem[]>([]);
  const upload = useRef<Promise<string> | null>(null);
  const uploadId = useRef<string | undefined>(undefined);
  const latest = useRef(items);
  latest.current = items;

  const patch = (key: string, p: Partial<ContextItem> | ((i: ContextItem) => Partial<ContextItem>)) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...(typeof p === "function" ? p(i) : p) } : i)));

  const ensureUpload = () => {
    upload.current ??= api.newUpload().then(({ id }) => (uploadId.current = id));
    return upload.current;
  };

  const uniqueName = (name: string, taken: Set<string>) => {
    if (!taken.has(name)) return name;
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 2; ; n++) if (!taken.has(`${stem} (${n})${ext}`)) return `${stem} (${n})${ext}`;
  };

  const addFiles = (picked: Picked[]) => {
    const keep = picked.filter((p) => !p.rel.split("/").some((seg) => SKIP.has(seg)));
    // Group by the top-level name: a dropped folder is one item in the list.
    const groups = new Map<string, Picked[]>();
    for (const p of keep) {
      const top = p.rel.split("/")[0]!;
      groups.set(top, [...(groups.get(top) ?? []), p]);
    }
    const taken = new Set(latest.current.filter((i) => i.kind === "file" || i.kind === "folder").map((i) => i.name));
    let budget = MAX_BYTES - latest.current.filter((i) => i.status !== "error" && (i.kind === "file" || i.kind === "folder")).reduce((s, i) => s + i.bytes, 0);
    const added: ContextItem[] = [];
    const jobs: { item: ContextItem; files: Picked[]; top: string }[] = [];
    for (const [top, files] of groups) {
      const name = uniqueName(top, taken);
      taken.add(name);
      const bytes = files.reduce((s, f) => s + f.file.size, 0);
      const folder = files.length > 1 || files[0]!.rel.includes("/");
      const item: ContextItem = { key: `u:${name}`, kind: folder ? "folder" : "file", name, bytes, files: files.length, uploaded: 0, status: "uploading" };
      if (bytes > budget) {
        item.status = "error";
        item.error = "over 50 MB in total";
      } else budget -= bytes;
      added.push(item);
      if (item.status === "uploading") jobs.push({ item, files, top });
    }
    setItems((list) => [...list, ...added]);
    for (const { item, files, top } of jobs) {
      void (async () => {
        try {
          const id = await ensureUpload();
          for (const f of files) {
            if (!latest.current.some((i) => i.key === item.key)) return; // removed meanwhile
            await api.uploadFile(id, item.name + f.rel.slice(top.length), f.file);
            patch(item.key, (i) => ({ uploaded: i.uploaded + 1 }));
          }
          patch(item.key, { status: "ready" });
        } catch (err) {
          patch(item.key, { status: "error", error: (err as Error).message });
        }
      })();
    }
  };

  const addEntry = (kind: "url" | "path", value: string) =>
    setItems((list) =>
      list.some((i) => i.kind === kind && i.name === value) ? list : [...list, { key: `${kind}:${value}`, kind, name: value, bytes: 0, files: 0, uploaded: 0, status: "ready" }],
    );

  return {
    items,
    busy: items.some((i) => i.status === "uploading"),
    addFiles,
    addPaths: (paths) => paths.forEach((p) => addEntry("path", p)),
    addText: (raw) => {
      const v = raw.trim();
      if (!v) return null;
      if (isUrl(v)) addEntry("url", v);
      else if (isPath(v)) addEntry("path", v);
      else return t("Paste a https://… link or the full path to a file or folder.");
      return null;
    },
    remove: (key) => {
      const item = latest.current.find((i) => i.key === key);
      setItems((list) => list.filter((i) => i.key !== key));
      if (item && (item.kind === "file" || item.kind === "folder") && uploadId.current) void api.removeUpload(uploadId.current, item.name);
    },
    forget: () => {
      setItems([]);
      upload.current = null;
      uploadId.current = undefined;
    },
    request: () => {
      const ready = items.filter((i) => i.status === "ready");
      return {
        files: ready.filter((i) => i.kind === "path").map((i) => i.name),
        urls: ready.filter((i) => i.kind === "url").map((i) => i.name),
        ...(ready.some((i) => i.kind === "file" || i.kind === "folder") && uploadId.current ? { upload: uploadId.current } : {}),
      };
    },
  };
}

/** Reads dropped files and whole folders (DataTransferItem entries). */
export async function droppedFiles(dt: DataTransfer): Promise<Picked[]> {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  if (entries.length === 0) return [...dt.files].map((file) => ({ rel: file.name, file }));
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (SKIP.has(entry.name)) return;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ rel, file });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries returns the folder in batches until an empty one.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child, rel);
      }
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}

export const size = (b: number) => (b < 1024 ? t("{n} B", { n: b }) : b < 1024 * 1024 ? t("{n} KB", { n: Math.round(b / 1024) }) : t("{n} MB", { n: (b / 1024 / 1024).toFixed(1) }));

/** Chips above the input line: what the participants will read. */
export function ContextChips({ ctx }: { ctx: ReturnType<typeof useContextItems> }) {
  return (
    <>
      {ctx.items.map((i) => {
        const kind = t({ file: "File", folder: "Folder", url: "Link", path: "Path" }[i.kind]);
        const label = i.kind === "path" ? (i.name.split(/[\\/]/).filter(Boolean).pop() ?? i.name) : i.name;
        const note =
          i.status === "error"
            ? t("Not added: {error}", { error: t(i.error ?? "") })
            : i.status === "uploading"
              ? i.files > 1
                ? t("uploading {n} of {total}", { n: i.uploaded, total: i.files })
                : t("uploading…")
              : i.kind === "folder"
                ? `${t("folder")} · ${tn(i.files, "{n} file", "{n} files")} · ${size(i.bytes)}`
                : i.kind === "file"
                  ? size(i.bytes)
                  : i.name;
        return (
          <span key={i.key} class={`ctx-chip enter ${i.status}`} title={note}>
            <span class="kind">{i.status === "error" ? t("Error") : kind}</span>
            <span class="label">
              {label}
              {i.status === "uploading" ? ` · ${i.files > 1 ? `${i.uploaded}/${i.files}` : "…"}` : ""}
            </span>
            <button type="button" aria-label={t("Remove {role}", { role: i.name })} onClick={() => ctx.remove(i.key)}>
              ×
            </button>
          </span>
        );
      })}
    </>
  );
}

/** Drop files and folders on the input box. In the desktop app they are read in place, no upload. */
export function dropHandlers(ctx: ReturnType<typeof useContextItems>, setDrag: (on: boolean) => void) {
  let depth = 0;
  return {
    onDragEnter: (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      depth++;
      setDrag(true);
    },
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    },
    onDragLeave: () => {
      if (--depth <= 0) {
        depth = 0;
        setDrag(false);
      }
    },
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      depth = 0;
      setDrag(false);
      const dt = e.dataTransfer;
      const paths = host.pathForFile ? [...dt.files].map((f) => host.pathForFile!(f)).filter((p): p is string => !!p) : [];
      if (paths.length) ctx.addPaths(paths);
      else void droppedFiles(dt).then(ctx.addFiles);
    },
  };
}
