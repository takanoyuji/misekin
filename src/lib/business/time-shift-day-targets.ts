/**
 * 日ごとの目標の在店人数（Store.timeShiftDayTargets。星狼。2026-12-27 透「1日ごとに出勤人数をこのくらいにしたい」）。
 * 表で「在店 3 / 4人」と比べるだけ。予約や提出には効かない
 */

/** 目標の人数の上限（打ち間違いで桁が増えるのを止める） */
export const MAX_DAY_TARGET = 30;

/** {"YYYY-MM-DD": 人数} だけを残す（壊れた値・範囲外は捨てる） */
export function parseDayTargets(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(k) && Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_DAY_TARGET) out[k] = v as number;
  }
  return out;
}

