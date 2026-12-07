"use client";

/** 入れる時間の提出の締め切り（Store.timeAvailabilityDeadlines）。時刻で組む在店予定の店だけに出す */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Clock, Loader2 } from "lucide-react";

import { updateTimeAvailabilityDeadlines } from "@/actions/time-shift";

interface Props {
  organizationId: string;
  storeId: string;
  /** 「1-15: 前月25日」を1行1組にした表示用の初期値 */
  initialText: string;
}

export function AvailabilityDeadlinesForm({ organizationId, storeId, initialText }: Props) {
  const router = useRouter();
  const [text, setText] = useState(initialText);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    startTransition(async () => {
      const r = await updateTimeAvailabilityDeadlines(organizationId, storeId, text);
      if (r.error) {
        setMessage({ kind: "error", text: r.error });
        return;
      }
      setMessage({ kind: "ok", text: text.trim() ? "締め切りを保存しました" : "締め切りをなくしました" });
      router.refresh();
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="flex items-center gap-2">
        <Clock className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold">入れる時間の締め切り</h2>
      </div>
      <p className="text-xs text-muted-foreground">
        「1-15: 前月25日」は、毎月1〜15日の分を前の月の25日24時までに出す、という意味です。1行に1つ書きます（月末までは「16-31」）。締め切りを過ぎた日は、キャストは自分で変えられません（お店はこのあとも在店予定の表から直せます）。空にすると締め切りなしです。
      </p>
      <textarea
        aria-label="入れる時間の締め切り"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder={"1-15: 前月25日\n16-31: 前月28日"}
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
