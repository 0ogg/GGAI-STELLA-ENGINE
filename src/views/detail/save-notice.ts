import { Notice } from "obsidian";

/**
 * 설정 저장이 실패하면 사용자에게 알린다. 설정 줄은 결과를 기다리지 않고 저장을 던지므로(`void …`),
 * 저장을 부르는 공용 자리에서 이것으로 감싸야 실패가 묻히지 않는다. 오류는 그대로 다시 던진다 —
 * 저장된 뒤에 할 일(알림·다시 그리기)이 실패 뒤에 이어지지 않게.
 */
export async function withSaveNotice<T>(
  save: Promise<T>,
  message = "설정을 저장하지 못했습니다."
): Promise<T> {
  try {
    return await save;
  } catch (err) {
    console.warn("[GGAI Stella] 설정 저장 실패:", err);
    new Notice(message);
    throw err;
  }
}
