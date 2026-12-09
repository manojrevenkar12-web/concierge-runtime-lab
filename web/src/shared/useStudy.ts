import { useCallback, useEffect, useState } from "react";
import type { StudyResult } from "./types";

export type Load<T> = { state: "loading" } | { state: "error"; message: string; retry: () => void } | { state: "empty" } | { state: "ready"; data: T };

export function useStudy(split: "dev" | "heldout"): Load<StudyResult> {
  const [load, setLoad] = useState<Load<StudyResult>>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    fetch(`${import.meta.env.BASE_URL}data/${split}.json`)
      .then(async (res) => {
        if (res.status === 404) return live && setLoad({ state: "empty" });
        if (!res.ok) throw new Error(`The results file answered ${res.status}.`);
        const data = (await res.json()) as StudyResult;
        if (live) setLoad(data.designs.length ? { state: "ready", data } : { state: "empty" });
      })
      .catch((e: Error) => live && setLoad({ state: "error", message: e.message || "The results could not be read.", retry }));
    return () => {
      live = false;
    };
  }, [split, attempt, retry]);
  return load;
}
