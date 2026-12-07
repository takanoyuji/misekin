import { z } from "zod";

const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "営業日はYYYY-MM-DD形式で指定してください");

const timeStr = z
  .string()
  .regex(/^([01]\d|2[0-3]):(00|30)$/, "時刻は30分単位で選んでください");

/**
 * キャストの「入れる時間」の提出（期間ぶんをまとめて）。
 * days に並べた日は、start/end があれば「入れる」、両方空なら「入れない」で保存する。
 */
export const timeAvailabilitySubmitSchema = z.object({
  storeId: z.string().cuid(),
  days: z
    .array(
      z.object({
        businessDate: dateStr,
        start: timeStr.nullable(),
        end: timeStr.nullable(),
        note: z.string().max(200).optional().nullable(),
      })
    )
    .min(1)
    .max(62),
});

/** お店（管理者）がキャストの入れる時間を直す（締め切り後も）。両方 null で「入れない」 */
export const timeAvailabilityAdminSchema = z.object({
  storeId: z.string().cuid(),
  staffId: z.string().cuid(),
  businessDate: dateStr,
  start: timeStr.nullable(),
  end: timeStr.nullable(),
});

/** 管理者が在店予定を作る・直す（1キャスト・1営業日・1区間） */
export const timeShiftUpsertSchema = z.object({
  storeId: z.string().cuid(),
  staffId: z.string().cuid(),
  businessDate: dateStr,
  start: timeStr,
  end: timeStr,
  note: z.string().max(300).optional().nullable(),
});

/** 期間の一括操作（提出どおりに作る・公開） */
export const timeShiftRangeSchema = z
  .object({
    storeId: z.string().cuid(),
    from: dateStr,
    to: dateStr,
  })
  .refine((v) => v.from <= v.to, { message: "期間が正しくありません" });

export type TimeAvailabilitySubmitInput = z.infer<typeof timeAvailabilitySubmitSchema>;
export type TimeAvailabilityAdminInput = z.infer<typeof timeAvailabilityAdminSchema>;
export type TimeShiftUpsertInput = z.infer<typeof timeShiftUpsertSchema>;
export type TimeShiftRangeInput = z.infer<typeof timeShiftRangeSchema>;
