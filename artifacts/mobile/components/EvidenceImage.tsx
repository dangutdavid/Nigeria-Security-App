import React, { useEffect, useState } from "react";
import { Image, type ImageProps } from "react-native";

import type { EvidenceItem } from "@/context/IncidentContext";
import { signedFileUrl } from "@/services/agencyRecordRepository";

/**
 * Where to load an evidence photo from. A photo that has been uploaded
 * (`remote`) is shown from the server so colleagues on other devices see it;
 * the copy on this device, if there is one, is used until the link arrives and
 * whenever the server cannot be reached.
 */
export function useEvidenceUri(item: Pick<EvidenceItem, "uri" | "remote">): string | undefined {
  const [signed, setSigned] = useState<{ remote: string; url: string } | null>(null);
  const { remote } = item;

  useEffect(() => {
    if (!remote) return;
    let cancelled = false;
    void signedFileUrl(remote).then((url) => {
      if (url && !cancelled) setSigned({ remote, url });
    });
    return () => {
      cancelled = true;
    };
  }, [remote]);

  if (remote && signed?.remote === remote) return signed.url;
  return item.uri || undefined;
}

export function EvidenceImage({
  item,
  ...props
}: { item: Pick<EvidenceItem, "uri" | "remote"> } & Omit<ImageProps, "source">) {
  const uri = useEvidenceUri(item);
  return <Image {...props} source={uri ? { uri } : undefined} />;
}
