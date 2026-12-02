import { useEffect, useState } from "react";
import { sessionRegistry } from "../lib/sessionRegistry";

/** Re-render whenever any session status changes. */
export function useSessionStatusVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => sessionRegistry.subscribe(() => setVersion((v) => v + 1)), []);
  return version;
}
