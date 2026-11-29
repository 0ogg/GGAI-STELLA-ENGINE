import type { StellaLorebook } from "../types/lorebook";
import { allocateLorebookEntryIds } from "../export/to-sillytavern-worldinfo";

interface WorldInfoStore {
  getLorebooks(): Promise<{ lorebookFile: string; lorebook: StellaLorebook }[]>;
  saveLorebook(file: string, book: StellaLorebook): Promise<void>;
}

/** ST /setentryfield의 content·disable 지원. UID를 순번으로 추측하지 않는다. */
export async function setQrEntryField(
  store: WorldInfoStore,
  file: string,
  uid: string,
  field: string,
  value: string
): Promise<string | null> {
  if (field !== "content" && field !== "disable") {
    return `/setentryfield: 아직 지원하지 않는 필드입니다: ${field}`;
  }
  const matches = (await store.getLorebooks()).filter(item => item.lorebook.meta.name === file);
  if (matches.length !== 1) {
    return matches.length ? `/setentryfield: 같은 이름의 로어북이 여러 개입니다: ${file}`
      : `/setentryfield: 로어북을 찾을 수 없습니다: ${file}`;
  }
  const { lorebookFile, lorebook } = matches[0];
  // /wi-list-entries 가 보여 준 번호(ST 월드인포로 내보낼 때의 번호 배정)와 저장된 uid 둘 다로 찾는다 —
  // Stella 에서 만든 항목은 uid 가 UUID 라 목록 번호와 직접 비교하면 영영 일치하지 않는다.
  const listed = allocateLorebookEntryIds(lorebook.entries);
  const entries = lorebook.entries.filter((entry, i) => entry.uid === uid || String(listed[i]) === uid.trim());
  if (entries.length !== 1) return `/setentryfield: 로어북 UID를 확인해 주세요: ${uid}`;
  const entry = entries[0];
  const text = value.replace(/\\([{}|])/g, "$1");
  const replacement = field === "disable"
    ? { ...entry, enabled: !["true", "1", "on"].includes(text.toLowerCase().trim()) }
    : { ...entry, content: text };
  await store.saveLorebook(lorebookFile, {
    ...lorebook,
    entries: lorebook.entries.map(item => item === entry ? replacement : item),
  });
  return null;
}
