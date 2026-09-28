import type { StellaQuickReplySet, StellaQuickReply } from "../types/quick-reply";

/** ST: 활성 세트의 정확한 라벨 우선, 다음은 첫 점으로 나눈 세트.라벨. 숨김도 대상. */
export function findQrCall(
  name: string,
  sets: StellaQuickReplySet[],
  activeIds: string[]
): { set: StellaQuickReplySet; qr: StellaQuickReply } | undefined {
  for (const id of activeIds) {
    const set = sets.find(item => item.meta.id === id);
    const qr = set?.qrList.find(item => item.label === name);
    if (set && qr) return { set, qr };
  }
  const dot = name.indexOf(".");
  if (dot < 0) return undefined;
  const set = sets.find(item => item.name === name.slice(0, dot));
  const qr = set?.qrList.find(item => item.label === name.slice(dot + 1));
  return set && qr ? { set, qr } : undefined;
}
