"use client";

/** 入れる時間の「時間の型」（Store.timeShiftPresets）。時刻で組む在店予定の店だけに出す */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Clock, Loader2 } from "lucide-react";

import { updateTimeShiftPresets } from "@/actions/time-shift";

interface Props {
  organizationId: string;
  storeId: string;
  /** 「18:00-23:00, 翌2:00」のような表示用の初期値 */
  initialText: string;
}

export function TimePresetsForm({ organizationId, storeId, initialText }: Props) {
  const router = useRouter();
  const [text, setText] = useState(initialText);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    startTransition(async () => {
      const r = await updateTimeShiftPresets(organizationId, storeId, text);
      if (r.error) {
        setMessage({ kind: "error", text: r.error });
        return;
      }
      setMessage({ kind: "ok", text: "時間の型を保存しました" });
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="flex items-center gap-2">
        <Clock className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold">入れる時間の型</h2>
      </div>
      <p className="text-xs text-muted-foreground">
        キャストは日ごとにこの中から1つ選びます（合わなければ「その他」で30分単位、または「入れない」）。カンマか改行で区切ります。日付が変わったあとは「翌2:00」か「2:00」と書きます。
      </p>
      <textarea
        aria-label="入れる時間の型"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder={"18:00-23:00\n18:00-22:00\n19:00-23:00"}
        className="w-full rounded-md border border-input bg-background px-3 py-2 font-numeric text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {message && (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          className={`text-sm ${message.kind === "error" ? "text-destructive" : "text-green-700"}`}
        >
          {message.text}
        </p>
      )}
      <button
        type="submit"
        disabled={isPending}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-60"
      >
        {isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        保存する
      </button>
    </form>
  );
}
