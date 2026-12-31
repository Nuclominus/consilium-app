import { useRef } from "preact/hooks";
import type { LaunchBody } from "./api";
import type { Moderator } from "./types";

type Choices = Omit<LaunchBody, "previous" | "moderator" | "space"> & {
  previous: { id: string }[];
  /** Null = as the panel says. */
  moderator: Moderator | null;
  /** The space the new chat belongs to. */
  space: string | null;
};

/** The request of every field that starts a consilium. The moderator and the space are required here, so no field can forget them. */
export function launchRequest({ question, previous, moderator, space, ...choices }: Choices): LaunchBody {
  return {
    ...choices,
    question: question.trim(),
    ...(previous.length ? { previous: previous.map((p) => p.id) } : {}),
    ...(moderator ? { moderator } : {}),
    ...(space ? { space } : {}),
  };
}

/** Runs one launch at a time, whatever the last render showed. After a launch that worked (`true`) it stays shut: the page is being left. */
export function useSingleLaunch(): (launch: () => Promise<boolean>) => Promise<void> {
  const running = useRef(false);
  return async (launch) => {
    if (running.current) return;
    running.current = true;
    let left = false;
    try {
      left = await launch();
    } finally {
      running.current = left;
    }
  };
}
