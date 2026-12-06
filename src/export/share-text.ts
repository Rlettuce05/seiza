import { vec3ToRaDec } from "../shared/projection";
import type { ConstellationRecord, Vec3 } from "../shared/types";

export function buildShareUrl(record: ConstellationRecord, origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  if (record.share_state === "PUBLISHED" && record.share_id) {
    return `${cleanOrigin}/s/${record.share_id}`;
  }
  return `${cleanOrigin}/`;
}

export function buildPostText(record: ConstellationRecord, origin: string): string {
  const url = buildShareUrl(record, origin);
  return `星を繋いだら「${record.name}」になりました。\n\n#星むすび\n${url}`;
}

export function formatRaDec(center: Vec3): string {
  const { ra, dec } = vec3ToRaDec(center);
  const raHoursTotal = ra / 15;
  let h = Math.floor(raHoursTotal);
  let m = Math.round((raHoursTotal - h) * 60);
  if (m >= 60) {
    m = 0;
    h = (h + 1) % 24;
  }
  const decSign = dec >= 0 ? "+" : "-";
  const decStr = Math.abs(dec).toFixed(1);
  return `赤経 ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m / 赤緯 ${decSign}${decStr}°`;
}

export interface SnsShareUrls {
  x: string;
  threads: string;
  facebook: string;
}

export function buildSnsShareUrls(postText: string, shareUrl: string): SnsShareUrls {
  return {
    x: `https://x.com/intent/post?text=${encodeURIComponent(postText)}`,
    threads: `https://www.threads.net/intent/post?text=${encodeURIComponent(postText)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}&quote=${encodeURIComponent(postText)}`,
  };
}
