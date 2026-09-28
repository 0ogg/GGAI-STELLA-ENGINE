import type StellaEnginePlugin from "../main";
import type { StellaSession } from "../types/session";
import { buildChatMessages } from "../util/chat-messages";
import { lorebookToSillyTavern } from "../export/to-sillytavern-worldinfo";
import { resolveActiveLorebooks } from "../util/resolve-active-lorebooks";

export const QR_DATA_COMMANDS = new Set(["message-get", "message-list", "char-get", "group-get", "wi-list-books", "wi-list-entries"]);
const serialize = (value: unknown): string => value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);

/** 읽기 전용 ST 어댑터. 활성 분기와 저장 서비스가 가진 엔티티만 조회한다. */
export async function runQrDataCommand(
  plugin: StellaEnginePlugin, file: string | null, name: string, input: string, args: Record<string, string>,
): Promise<string> {
  const store = plugin.store;
  const session: StellaSession | null = file ? await store.getSession(file) : null;
  const scenarios = await store.getScenarios();
  const current = scenarios.find(item => item.scenario.data.extensions?.stella?.id === session?.meta.scenarioId);
  const chars = scenarios.map(item => ({ ...item.scenario.data, data: item.scenario.data,
    // Stella에는 ST의 avatar 파일 식별자가 없다. 안정적인 시나리오 UUID를 사용한다.
    avatar: item.scenario.data.extensions?.stella?.id,
  }));
  const on = (key: string) => args[key] !== undefined && ["", "true", "on", "1"].includes(args[key].toLowerCase());
  if (name === "char-get") {
    const character = input ? chars.find(char => char.name.toLowerCase() === input.toLowerCase() || char.avatar === input)
      : chars.find(char => char.avatar === session?.meta.scenarioId);
    return serialize(args.index ? character?.[args.index as keyof typeof character] : character);
  }
  if (name === "group-get") {
    const groups = await store.getGroups();
    const group = input ? groups.find(item => item.group.name === input)?.group
      : groups.find(item => item.group.id === session?.meta.groupId)?.group;
    if (!group) return "";
    const result = { ...group, members: group.members.map(member => on("chars")
      ? chars.find(char => char.avatar === member.scenarioId) ?? null : member.scenarioId),
      disabled_members: group.members.filter(member => member.muted).map(member => member.scenarioId),
    };
    return serialize(args.index ? result[args.index as keyof typeof result] : result);
  }
  if (name === "message-get" || name === "message-list") {
    if (!file || !session) return name === "message-list" ? "[]" : "";
    // 편집 중인 본문을 읽는 명령도 생성/미리보기와 같은 flush를 거친다.
    await plugin.flushSessionEdits(file);
    const fresh = await store.getSession(file);
    if (!fresh) return name === "message-list" ? "[]" : "";
    const meta = await store.getSessionNodeMeta(file);
    const user = (await plugin.resolveActiveUserProfile()).profile?.name ?? "User";
    const messages = buildChatMessages(fresh).map(message => {
      const node = fresh.nodes[message.nodeId];
      const character = chars.find(char => char.avatar === node?.speaker);
      return { name: meta.nodes[message.nodeId]?.speakerName ?? (message.role === "user" ? user : character?.name ?? current?.scenario.data.name ?? "Character"),
        is_user: message.role === "user", is_system: meta.nodes[message.nodeId]?.hidden === true,
        mes: message.text.trim(), send_date: node?.createdAt, extra: {},
      };
    });
    if (name === "message-get") {
      let index = parseInt(input, 10);
      if (index < 0) index += messages.length;
      return serialize(messages[index]);
    }
    const range = /^(-?\d+)(?:(-)(-?\d+)?)?$/.exec(input || "0--1");
    if (!range) throw new Error(`/message-list: 범위가 올바르지 않습니다: ${input}`);
    const start = Number(range[1]);
    const end = range[2] ? range[3] === undefined || range[3] === "-1" ? undefined : Number(range[3]) + 1
      : start === -1 ? undefined : start + 1;
    return JSON.stringify(messages.map((message, id) => ({ id, ...message })).slice(start, end));
  }
  const all = (await store.getLorebooks()).map(item => item.lorebook);
  const active = await resolveActiveLorebooks(store, current?.scenario ?? null, session);
  // 그룹의 멤버 카드에 연결된 책도 현재 컨텍스트와 같은 집합으로 읽는다.
  if (session?.meta.groupId) {
    const group = (await store.getGroupById(session.meta.groupId))?.group;
    for (const member of group?.members ?? []) {
      const scenario = scenarios.find(item => item.scenario.data.extensions?.stella?.id === member.scenarioId)?.scenario;
      for (const book of await resolveActiveLorebooks(store, scenario ?? null, session)) {
        if (!active.some(item => item.meta.id === book.meta.id)) active.push(book);
      }
    }
  }
  if (name === "wi-list-books") {
    if (on("source")) throw new Error("/wi-list-books source=: Stella의 여러 세션 로어북을 ST의 단일 chat 필드로 표현할 수 없습니다.");
    return JSON.stringify((on("all") ? all : active).map(book => book.meta.name));
  }
  const books = input ? all.filter(book => book.meta.name === input.trim()) : active;
  if (input && books.length !== 1) throw new Error(`/wi-list-entries: 로어북 이름이 없거나 중복됩니다: ${input}`);
  const result: Record<string, unknown> = Object.create(null);
  const flat: unknown[] = [];
  for (const book of books) {
    if (Object.prototype.hasOwnProperty.call(result, book.meta.name)) throw new Error(`/wi-list-entries: 로어북 이름이 중복됩니다: ${book.meta.name}`);
    const exported = lorebookToSillyTavern(book);
    const entries = Object.values(exported.entries as Record<string, Record<string, unknown>>).map(entry => ({ ...entry, book: book.meta.name }));
    result[book.meta.name] = { ...exported, entries, book: book.meta.name };
    flat.push(...entries);
  }
  return JSON.stringify(input || on("flat") ? flat : result);
}
