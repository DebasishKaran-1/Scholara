import { useCallback, useEffect, useState } from "react";
import { cloud, type Me } from "@/lib/store/cloud-client";

/**
 * Who is signed in, shared by the sidebar's profile row and anything else that cares (M-OAuth). `refresh` is also
 * called by AccountDialog after sign-in, sign-up, sign-out and delete, so this stays in step with it.
 */
export function useAccount() {
  const [me, setMe] = useState<Me | null>(null);
  const refresh = useCallback(async () => {
    const r = await cloud.me();
    setMe(r.ok ? r.value : { backend: false, account: null });
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the signed-in account once on mount (and again if refresh ever changes identity).
    void refresh();
  }, [refresh]);
  return { me, refresh };
}
